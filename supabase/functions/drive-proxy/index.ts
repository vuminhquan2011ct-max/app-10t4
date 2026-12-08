/**
 * Supabase Edge Function: `drive-proxy` (`P0-3` Active-Defense Google Drive Proxy).
 *
 * Security & Ownership model:
 * - Enforces 4D active bans (`private.security_bans`), Global Panic Lockdown, and `profiles.status`.
 * - Requires a valid Supabase user JWT (`Authorization: Bearer <jwt>`) verified via `supabase.auth.getUser(token)`.
 * - Timetable (`category === 'timetable'` / `[TKB]`) upload is open to ALL authenticated, non-blocked
 *   class members (`student`, `editor`, `subject_teacher`, `teacher`), while still strictly enforcing
 *   image-only extension/MIME, 25 MB cap, and Magic-Byte malware inspection. Replacing a timetable image
 *   atomically purges older files in `ThoiKhoaBieu_Lop` (Apps Script) and older `[TKB]` rows in `class_photos`.
 * - Delete RBAC (`action === 'delete'`): allows GVCN (`teacher`), Ban cán sự / officers (`editor` or
 *   officer position), OR the verified uploader (`class_photos.uploader_uid === user.id` or
 *   `private.drive_file_owners`). Never bans on missing/already-deleted rows or legacy rows; strictly
 *   triggers `blockAndRevokeUser` ONLY when a regular non-officer user attempts IDOR deletion of another
 *   user's existing non-timetable photo.
 * - Atomic Drive + Supabase wipe: deletes `public.class_photos` row(s) server-side via `adminClient`
 *   ONLY AFTER Google Apps Script confirms the Drive file is deleted (or `alreadyGone`).
 * - Keeps `DRIVE_SCRIPT_URL`, `DRIVE_API_KEY`, `DRIVE_HMAC_SECRET`, and `DRIVE_FOLDER_ID` strictly
 *   server-side in `Deno.env`, and signs every upstream call with HMAC-SHA256 + anti-replay nonce.
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

import {
  handleCorsPreflight,
  jsonCorsResponse,
  rejectDisallowedOrigin,
} from '../_shared/cors.ts';
import {
  applyTarpitDelay,
  blockAndRevokeUser,
  checkActiveBan,
  checkGlobalLockdown,
  checkRateLimit,
  computeDriveContentSeal,
  extractClientIdentity,
  generateIncidentId,
  inspectRequestThreat,
  isCompromisedDriveKey,
  quarantineAttacker,
  recordSecurityEvent,
  resolveDriveDeleteOwnership,
  safeReadJsonBody,
  signDriveProxyEnvelope,
  upsertSecurityDevice,
  verifyUploadMagicBytes,
} from '../_shared/security-defense.ts';

const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
const MAX_REQUEST_BODY_BYTES = 18 * 1024 * 1024;
const UPSTREAM_UPLOAD_TIMEOUT_MS = 40_000;
const UPSTREAM_DELETE_TIMEOUT_MS = 20_000;
const VALID_DRIVE_FILE_ID_REGEX = /^[A-Za-z0-9_-]{15,120}$/;

const BLOCKED_EXTENSIONS = new Set([
  'html',
  'htm',
  'svg',
  'js',
  'mjs',
  'exe',
  'bat',
  'cmd',
  'sh',
  'msi',
  'scr',
  'vbs',
  'ps1',
  'php',
  'phtml',
  'hta',
  'apk',
  'xml',
]);

const BLOCKED_MIME_TYPES = new Set([
  'text/html',
  'application/xhtml+xml',
  'image/svg+xml',
  'application/javascript',
  'text/javascript',
  'application/ecmascript',
  'application/x-javascript',
  'application/x-msdownload',
  'application/x-msdos-program',
  'application/x-sh',
  'application/x-bat',
  'application/x-powershell',
  'application/x-httpd-php',
  'text/x-php',
  'application/xml',
  'text/xml',
  'application/vnd.android.package-archive',
]);

const ALLOWED_TIMETABLE_IMAGE_EXTENSIONS = new Set([
  'jpg',
  'jpeg',
  'png',
  'webp',
  'gif',
  'bmp',
  'heic',
  'heif',
  'avif',
]);

const ALLOWED_TIMETABLE_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/bmp',
  'image/heic',
  'image/heif',
  'image/avif',
]);

function isAllowedTimetableImage(fileName: string, mimeType: string): boolean {
  const dotIdx = fileName.lastIndexOf('.');
  const ext = dotIdx > 0 && dotIdx < fileName.length - 1 ? fileName.slice(dotIdx + 1).toLowerCase() : '';
  const cleanMime = mimeType.split(';')[0].trim().toLowerCase();
  if (ext && !ALLOWED_TIMETABLE_IMAGE_EXTENSIONS.has(ext)) {
    return false;
  }
  if (cleanMime && ALLOWED_TIMETABLE_IMAGE_MIMES.has(cleanMime)) {
    return true;
  }
  return Boolean(ext && ALLOWED_TIMETABLE_IMAGE_EXTENSIONS.has(ext));
}

function extractDriveFileIdFromUrl(rawUrl: string): string {
  const input = rawUrl.trim();
  if (!input) return '';
  const patterns = [
    /\/file\/d\/([A-Za-z0-9_-]{15,120})/,
    /\/document\/d\/([A-Za-z0-9_-]{15,120})/,
    /\/spreadsheets\/d\/([A-Za-z0-9_-]{15,120})/,
    /\/presentation\/d\/([A-Za-z0-9_-]{15,120})/,
    /lh3\.googleusercontent\.com\/d\/([A-Za-z0-9_-]{15,120})/i,
    /[?&]id=([A-Za-z0-9_-]{15,120})/,
    /\/d\/([A-Za-z0-9_-]{15,120})/,
  ];
  for (const regex of patterns) {
    const match = input.match(regex);
    if (match?.[1]) return match[1];
  }
  return VALID_DRIVE_FILE_ID_REGEX.test(input) ? input : '';
}

function sanitizeFileName(raw: string): string {
  const cleaned = raw.replace(/[\u0000-\u001F\u007F/\\]/g, '_').trim();
  return cleaned || `file_${Date.now()}`;
}

function isBlockedFile(fileName: string, mimeType: string): boolean {
  const dotIdx = fileName.lastIndexOf('.');
  if (dotIdx > 0 && dotIdx < fileName.length - 1) {
    const ext = fileName.slice(dotIdx + 1).toLowerCase();
    if (BLOCKED_EXTENSIONS.has(ext)) return true;
  }
  const cleanMime = mimeType.split(';')[0].trim().toLowerCase();
  if (cleanMime && BLOCKED_MIME_TYPES.has(cleanMime)) return true;
  return false;
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.get('authorization')?.trim() ?? '';
  if (!header.toLowerCase().startsWith('bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

function isTimetablePhotoMeta(caption?: string | null, category?: string | null): boolean {
  if (category && category.trim().toLowerCase() === 'timetable') return true;
  if (caption && /\[tkb\]/i.test(caption)) return true;
  return false;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC_ID_REGEX = /^\d+$/;

function isPersistableDbRowId(raw: string): boolean {
  const clean = raw.trim();
  if (!clean || /^(local_|tmp_|opt_|drv_|bcast_)/i.test(clean)) return false;
  return UUID_REGEX.test(clean) || NUMERIC_ID_REGEX.test(clean);
}

function isMissingColumnError(err: { message?: string; code?: string } | null | undefined): boolean {
  if (!err) return false;
  if (err.code === '42703' || err.code === 'PGRST204') return true;
  return /column|schema cache|does not exist/i.test(err.message ?? '');
}

function isInvalidInputSyntaxError(
  err: { message?: string; code?: string } | null | undefined,
): boolean {
  if (!err) return false;
  return err.code === '22P02' || /invalid input syntax/i.test(err.message ?? '');
}

type ClassPhotoLookupRow = {
  id: string | number;
  uploader_uid?: string | null;
  caption?: string | null;
  category?: string | null;
  drive_file_id?: string | null;
  drive_url?: string | null;
  image_url?: string | null;
};

type DriveOwnerRecord = {
  drive_file_id: string;
  uploader_uid?: string | null;
  category?: string | null;
};

const PHOTO_SELECT_PROJECTIONS = [
  'id, uploader_uid, caption, category, drive_file_id, drive_url, image_url',
  'id, uploader_uid, caption, drive_file_id, drive_url, image_url',
  'id, caption, drive_file_id, drive_url, image_url',
] as const;

async function selectClassPhotosWithFallback(
  adminClient: ReturnType<typeof createClient>,
  applyFilter: (
    // deno-lint-ignore no-explicit-any
    query: any,
  ) => Promise<{ data: unknown; error: { message?: string; code?: string } | null }>,
): Promise<ClassPhotoLookupRow[]> {
  for (const projection of PHOTO_SELECT_PROJECTIONS) {
    try {
      // deno-lint-ignore no-explicit-any
      const query = (adminClient.from('class_photos') as any).select(projection);
      const res = await applyFilter(query);
      if (!res.error) {
        return Array.isArray(res.data) ? (res.data as ClassPhotoLookupRow[]) : [];
      }
      if (isInvalidInputSyntaxError(res.error)) {
        return [];
      }
      if (!isMissingColumnError(res.error)) {
        return [];
      }
    } catch {
      return [];
    }
  }
  return [];
}

async function lookupClassPhotoRows(
  adminClient: ReturnType<typeof createClient>,
  params: { validPhotoId: string; candidateId: string },
): Promise<ClassPhotoLookupRow[]> {
  const byId = new Map<string, ClassPhotoLookupRow>();
  const addRows = (rows: ClassPhotoLookupRow[]) => {
    for (const row of rows) {
      if (row && row.id !== undefined && row.id !== null) {
        byId.set(String(row.id), row);
      }
    }
  };

  if (params.validPhotoId) {
    const byPhotoId = await selectClassPhotosWithFallback(adminClient, (q) =>
      // deno-lint-ignore no-explicit-any
      (q as any).eq('id', params.validPhotoId).limit(5),
    );
    addRows(byPhotoId);
  }

  let effectiveDriveId = params.candidateId;
  if (!effectiveDriveId && byId.size > 0) {
    const first = Array.from(byId.values())[0];
    effectiveDriveId =
      first.drive_file_id?.trim() ||
      extractDriveFileIdFromUrl(first.drive_url ?? '') ||
      extractDriveFileIdFromUrl(first.image_url ?? '');
  }

  if (VALID_DRIVE_FILE_ID_REGEX.test(effectiveDriveId)) {
    const byDriveId = await selectClassPhotosWithFallback(adminClient, (q) =>
      // deno-lint-ignore no-explicit-any
      (q as any).eq('drive_file_id', effectiveDriveId).limit(20),
    );
    addRows(byDriveId);

    if (byId.size === 0) {
      const byUrl = await selectClassPhotosWithFallback(adminClient, (q) =>
        // deno-lint-ignore no-explicit-any
        (q as any)
          .or(`drive_url.ilike.%${effectiveDriveId}%,image_url.ilike.%${effectiveDriveId}%`)
          .limit(20),
      );
      addRows(byUrl);
    }
  }

  return Array.from(byId.values());
}

async function lookupDriveFileOwner(
  privateClient: ReturnType<typeof createClient>,
  driveFileId: string,
): Promise<DriveOwnerRecord | null> {
  if (!VALID_DRIVE_FILE_ID_REGEX.test(driveFileId)) return null;
  try {
    const { data, error } = await privateClient
      .from('drive_file_owners')
      .select('drive_file_id, uploader_uid, category')
      .eq('drive_file_id', driveFileId)
      .maybeSingle<DriveOwnerRecord>();
    if (!error && data) return data;
  } catch {
    // Non-fatal if `private.drive_file_owners` migration has not been applied yet.
  }
  return null;
}

async function recordDriveFileOwner(
  privateClient: ReturnType<typeof createClient>,
  params: { driveFileId: string; uploaderUid: string; category: string; fileName: string },
): Promise<void> {
  if (!VALID_DRIVE_FILE_ID_REGEX.test(params.driveFileId)) return;
  try {
    await privateClient.from('drive_file_owners').upsert(
      {
        drive_file_id: params.driveFileId,
        uploader_uid: params.uploaderUid,
        category: params.category.slice(0, 40),
        file_name: params.fileName.slice(0, 200),
        created_at: new Date().toISOString(),
      },
      { onConflict: 'drive_file_id' },
    );
  } catch {
    // Non-fatal if `private.drive_file_owners` migration has not been applied yet.
  }
}

async function deleteDriveFileOwners(
  privateClient: ReturnType<typeof createClient>,
  driveFileIds: string[],
): Promise<void> {
  const uniqueIds = Array.from(
    new Set(driveFileIds.map((id) => id.trim()).filter((id) => VALID_DRIVE_FILE_ID_REGEX.test(id))),
  );
  if (uniqueIds.length === 0) return;
  try {
    await privateClient.from('drive_file_owners').delete().in('drive_file_id', uniqueIds);
  } catch {
    // Non-fatal if `private.drive_file_owners` migration has not been applied yet.
  }
}

async function deleteClassPhotoRows(
  adminClient: ReturnType<typeof createClient>,
  params: {
    candidateId: string;
    validPhotoId: string;
    matchedRows: ClassPhotoLookupRow[];
  },
): Promise<{ ok: boolean; deletedCount: number; error?: string }> {
  const deletedIds = new Set<string>();
  let hadError = false;
  let lastError = '';

  if (VALID_DRIVE_FILE_ID_REGEX.test(params.candidateId)) {
    try {
      const { data, error } = await adminClient
        .from('class_photos')
        .delete()
        .eq('drive_file_id', params.candidateId)
        .select('id');
      if (error) {
        hadError = true;
        lastError = error.message;
      } else if (Array.isArray(data)) {
        for (const row of data as { id?: string | number }[]) {
          if (row?.id !== undefined && row?.id !== null) deletedIds.add(String(row.id));
        }
      }
    } catch (err) {
      hadError = true;
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  const remainingMatchedIds = params.matchedRows
    .map((r) => r.id)
    .filter((id) => id !== undefined && id !== null && !deletedIds.has(String(id)));

  if (remainingMatchedIds.length > 0) {
    try {
      const { data, error } = await adminClient
        .from('class_photos')
        .delete()
        .in('id', remainingMatchedIds)
        .select('id');
      if (error) {
        hadError = true;
        lastError = error.message;
      } else if (Array.isArray(data)) {
        for (const row of data as { id?: string | number }[]) {
          if (row?.id !== undefined && row?.id !== null) deletedIds.add(String(row.id));
        }
      }
    } catch (err) {
      hadError = true;
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  if (
    params.validPhotoId &&
    !deletedIds.has(params.validPhotoId) &&
    !params.matchedRows.some((r) => String(r.id) === params.validPhotoId)
  ) {
    try {
      const { data, error } = await adminClient
        .from('class_photos')
        .delete()
        .eq('id', params.validPhotoId)
        .select('id');
      if (error && !isInvalidInputSyntaxError(error)) {
        hadError = true;
        lastError = error.message;
      } else if (Array.isArray(data)) {
        for (const row of data as { id?: string | number }[]) {
          if (row?.id !== undefined && row?.id !== null) deletedIds.add(String(row.id));
        }
      }
    } catch (err) {
      hadError = true;
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    ok: !hadError,
    deletedCount: deletedIds.size,
    ...(lastError ? { error: lastError } : {}),
  };
}

type ReplacedTimetableSnapshot = {
  id: string | number;
  drive_file_id: string | null;
  image_url?: string | null;
  drive_url?: string | null;
  caption?: string | null;
  uploader_uid?: string | null;
  created_at?: string | null;
};

async function cleanupOlderTimetableRows(
  adminClient: ReturnType<typeof createClient>,
  privateClient: ReturnType<typeof createClient>,
  keepDriveFileId: string,
): Promise<{
  replacedCount: number;
  replacedFileIds: string[];
  replacedSnapshots: ReplacedTimetableSnapshot[];
}> {
  try {
    let rows: ReplacedTimetableSnapshot[] = [];
    const primaryRes = await adminClient
      .from('class_photos')
      .select('id, drive_file_id, image_url, drive_url, caption, uploader_uid, created_at')
      .or('category.eq.timetable,caption.ilike.%[tkb]%')
      .limit(50);

    if (!primaryRes.error && Array.isArray(primaryRes.data)) {
      rows = primaryRes.data as ReplacedTimetableSnapshot[];
    } else if (primaryRes.error && isMissingColumnError(primaryRes.error)) {
      const fallbackRes = await adminClient
        .from('class_photos')
        .select('id, drive_file_id, image_url, drive_url, caption, created_at')
        .ilike('caption', '%[tkb]%')
        .limit(50);
      if (!fallbackRes.error && Array.isArray(fallbackRes.data)) {
        rows = fallbackRes.data as ReplacedTimetableSnapshot[];
      }
    }

    const olderRows = rows.filter((r) => (r.drive_file_id?.trim() ?? '') !== keepDriveFileId);
    if (olderRows.length === 0) {
      return { replacedCount: 0, replacedFileIds: [], replacedSnapshots: [] };
    }

    const oldRowIds = olderRows.map((r) => r.id);
    const oldDriveIds = olderRows
      .map((r) => r.drive_file_id?.trim() ?? '')
      .filter((id) => VALID_DRIVE_FILE_ID_REGEX.test(id));

    await adminClient.from('class_photos').delete().in('id', oldRowIds);
    await deleteDriveFileOwners(privateClient, oldDriveIds);

    return {
      replacedCount: oldRowIds.length,
      replacedFileIds: oldDriveIds,
      replacedSnapshots: olderRows.slice(0, 10),
    };
  } catch {
    return { replacedCount: 0, replacedFileIds: [], replacedSnapshots: [] };
  }
}

/**
 * Checks whether an authenticated member holds a verified Ban cán sự officer role in
 * `private.account_credentials` or `public.class_state.students[]`.
 * Used strictly to avoid false-positive account bans when an officer clicks delete on
 * another member's attachment while STILL denying Drive deletion (returning non-banning 403).
 */
async function hasVerifiedClassOfficerPosition(
  adminClient: ReturnType<typeof createClient>,
  privateClient: ReturnType<typeof createClient>,
  userId: string,
  studentId?: string | null,
): Promise<boolean> {
  let resolvedStudentId = studentId?.trim() || '';
  try {
    const { data: cred } = await privateClient
      .from('account_credentials')
      .select('account_id, kind, positions, custom_permissions')
      .eq('auth_user_id', userId)
      .maybeSingle<{
        account_id?: string | null;
        kind?: string | null;
        positions?: string[] | null;
        custom_permissions?: string[] | null;
      }>();

    if (cred) {
      if (cred.kind === 'subject_teacher') return true;
      if (Array.isArray(cred.positions) && cred.positions.some((p) => typeof p === 'string' && p.trim().length > 0)) {
        return true;
      }
      if (
        Array.isArray(cred.custom_permissions) &&
        cred.custom_permissions.some((g) => typeof g === 'string' && g.trim().length > 0)
      ) {
        return true;
      }
      if (!resolvedStudentId && cred.account_id?.trim()) {
        resolvedStudentId = cred.account_id.trim();
      }
    }
  } catch {
    // Fall through to class_state check
  }

  if (!resolvedStudentId) return false;

  try {
    const { data: stateRow } = await adminClient
      .from('class_state')
      .select('data')
      .eq('id', 'class10t4')
      .maybeSingle<{ data?: { students?: unknown[] } | null }>();

    const students = Array.isArray(stateRow?.data?.students) ? stateRow.data.students : [];
    for (const rawStu of students) {
      if (!rawStu || typeof rawStu !== 'object') continue;
      const stu = rawStu as {
        id?: unknown;
        position?: unknown;
        positions?: unknown;
        customPermissions?: unknown;
      };
      if (stu.id !== resolvedStudentId) continue;
      if (typeof stu.position === 'string' && stu.position.trim().length > 0) return true;
      if (
        Array.isArray(stu.positions) &&
        stu.positions.some((p) => typeof p === 'string' && p.trim().length > 0)
      ) {
        return true;
      }
      if (
        Array.isArray(stu.customPermissions) &&
        stu.customPermissions.some((g) => typeof g === 'string' && g.trim().length > 0)
      ) {
        return true;
      }
      break;
    }
  } catch {
    // Non-fatal
  }

  return false;
}

Deno.serve(async (req: Request) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  const originReject = rejectDisallowedOrigin(req);
  if (originReject) return originReject;

  if (req.method !== 'POST') {
    return jsonCorsResponse(req, 405, { ok: false, error: 'method_not_allowed' });
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')?.trim() ?? '';
  const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY')?.trim() ?? '';
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim() ?? '';
  if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
    return jsonCorsResponse(req, 503, { ok: false, error: 'supabase_env_missing' });
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const privateClient = createClient(supabaseUrl, serviceRoleKey, {
    db: { schema: 'private' },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const identity = await extractClientIdentity(req);
  const ipHash = identity.ipHash;

  // 1. Check active device/fingerprint ban immediately (IP ban checked after JWT so GVCN on
  //    shared classroom Wi-Fi is never locked out by a student's IP ban).
  const deviceOnlyKeys = [identity.deviceBanKey, identity.fpBanKey].filter(
    (k): k is string => Boolean(k),
  );
  const deviceBan = await checkActiveBan(privateClient, deviceOnlyKeys);
  if (deviceBan.banned) {
    await applyTarpitDelay(1_600);
    return jsonCorsResponse(req, 403, {
      ok: false,
      error: 'banned',
      category: 'device_quarantine',
      permanent: deviceBan.permanent,
      bannedUntilMs: deviceBan.bannedUntilMs,
      message: 'Thiết bị này đang bị khóa bảo vệ.',
    });
  }

  // 1b. Early AI Bot / Exploit Scanner header screen + burst rate limit (45 req / 60s per IP)
  const headerThreat = inspectRequestThreat(req);
  if (headerThreat.shouldBan) {
    const incidentId = generateIncidentId();
    const q = await quarantineAttacker(adminClient, privateClient, {
      identity,
      endpoint: 'drive-proxy',
      eventType: `blocked_${headerThreat.category}`,
      reason: `Shield v3 (${headerThreat.category}) on drive-proxy: ${headerThreat.reasons.join(', ')}`,
      durationMs: 15 * 60 * 1000,
      skipHeaderDeviceFpBan: true,
      ipCapTemporary: true,
      detail: {
        incidentId,
        category: headerThreat.category,
        reasons: headerThreat.reasons,
        userAgent: headerThreat.userAgent,
      },
    });
    await applyTarpitDelay(2_200);
    return jsonCorsResponse(req, 403, {
      ok: false,
      error: 'banned',
      incidentId,
      category: headerThreat.category,
      permanent: q.permanent,
      bannedUntilMs: q.bannedUntilMs,
      message: 'Phát hiện công cụ tự động / AI bot. Thiết bị đã bị khóa bảo vệ.',
    });
  }

  const ipRl = await checkRateLimit(privateClient, `rl:drive:ip:${ipHash}`, 180, 60_000);
  if (!ipRl.allowed) {
    return jsonCorsResponse(
      req,
      429,
      {
        ok: false,
        error: 'rate_limited',
        message: `Thao tác Drive từ mạng lớp quá nhanh. Vui lòng thử lại sau ${ipRl.retryAfterSec} giây.`,
      },
      { 'Retry-After': String(ipRl.retryAfterSec) },
    );
  }

  // 2. Verify authenticated Supabase JWT
  const token = extractBearerToken(req);
  if (!token) {
    return jsonCorsResponse(req, 401, {
      ok: false,
      error: 'unauthorized',
      message: 'Thiếu mã xác thực phiên đăng nhập (Bearer JWT).',
    });
  }

  const authClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userErr } = await authClient.auth.getUser(token);
  if (userErr || !userData?.user) {
    return jsonCorsResponse(req, 401, {
      ok: false,
      error: 'invalid_token',
      message: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.',
    });
  }

  const callerUser = userData.user;
  const userBanKey = `user:${callerUser.id}`;

  // Per-user Drive rate limit (25 req / 60s) prevents single-user abuse while allowing
  // 40+ classmates on shared school NAT Wi-Fi to upload concurrently under the 180/min IP ceiling.
  const userRl = await checkRateLimit(privateClient, `rl:drive:user:${callerUser.id}`, 25, 60_000);
  if (!userRl.allowed) {
    return jsonCorsResponse(
      req,
      429,
      {
        ok: false,
        error: 'rate_limited',
        message: `Bạn thao tác Drive quá nhanh. Vui lòng thử lại sau ${userRl.retryAfterSec} giây.`,
      },
      { 'Retry-After': String(userRl.retryAfterSec) },
    );
  }

  // 3. Enforce active bans (`user:<uid>` even for GVCN; `ip`/`device`/`fp` for non-GVCN), `profiles.status`, & Global Lockdown
  const [explicitUserBan, userBan, callerProfRes, globalLockdown] = await Promise.all([
    checkActiveBan(privateClient, [userBanKey]),
    checkActiveBan(privateClient, [...identity.banKeys, userBanKey]),
    adminClient
      .from('profiles')
      .select('role, status, student_id')
      .eq('id', callerUser.id)
      .maybeSingle<{ role?: string | null; status?: string | null; student_id?: string | null }>(),
    checkGlobalLockdown(privateClient),
  ]);

  const callerProfile = callerProfRes.data;
  const isVerifiedTeacher =
    callerProfile?.role === 'teacher' &&
    callerProfile?.status === 'approved' &&
    !explicitUserBan.banned;

  if (explicitUserBan.banned || (userBan.banned && !isVerifiedTeacher)) {
    const activeBan = explicitUserBan.banned ? explicitUserBan : userBan;
    await applyTarpitDelay(1_400);
    return jsonCorsResponse(req, 403, {
      ok: false,
      error: 'banned',
      category:
        activeBan.banKey.startsWith('device:') || activeBan.banKey.startsWith('fp:')
          ? 'device_quarantine'
          : 'intrusion_ban',
      permanent: activeBan.permanent,
      bannedUntilMs: activeBan.bannedUntilMs,
      message: 'Tài khoản hoặc địa chỉ truy cập đang bị khóa bảo vệ.',
    });
  }

  if (callerProfile?.status === 'blocked' || callerProfile?.status === 'rejected') {
    await recordSecurityEvent(privateClient, {
      severity: 'warn',
      eventType: 'blocked_user_drive_attempt',
      endpoint: 'drive-proxy',
      ipHash,
      userId: callerUser.id,
      detail: { status: callerProfile.status },
    });
    return jsonCorsResponse(req, 403, {
      ok: false,
      error: 'account_blocked',
      message: 'Tài khoản đã bị khóa do vi phạm bảo mật.',
    });
  }

  if (callerProfile?.status !== 'approved') {
    return jsonCorsResponse(req, 403, {
      ok: false,
      error: 'account_pending',
      message: 'Tài khoản đang chờ GVCN duyệt vào lớp trước khi sử dụng kho Google Drive.',
    });
  }

  if (globalLockdown.active && callerProfile?.role !== 'teacher') {
    return jsonCorsResponse(req, 403, {
      ok: false,
      error: 'global_lockdown',
      category: 'global_lockdown',
      message: globalLockdown.reason || 'Hệ thống đang trong chế độ Phong tỏa Khẩn cấp.',
    });
  }

  await upsertSecurityDevice(privateClient, { identity, userId: callerUser.id });

  // 4. Read server-only Google Drive Apps Script configuration & HMAC signing secret
  const scriptUrl = Deno.env.get('DRIVE_SCRIPT_URL')?.trim() ?? '';
  const apiKey = Deno.env.get('DRIVE_API_KEY')?.trim() ?? '';
  const hmacSecret = Deno.env.get('DRIVE_HMAC_SECRET')?.trim() || apiKey;
  const folderId = Deno.env.get('DRIVE_FOLDER_ID')?.trim() ?? '';
  const folderName = Deno.env.get('DRIVE_FOLDER_NAME')?.trim() || 'K8T4_app';

  if (!scriptUrl || !apiKey || !folderId) {
    return jsonCorsResponse(req, 503, {
      ok: false,
      error: 'drive_proxy_not_configured',
      message: 'Server chưa cấu hình DRIVE_SCRIPT_URL / DRIVE_API_KEY / DRIVE_FOLDER_ID.',
    });
  }

  if (isCompromisedDriveKey(apiKey) || isCompromisedDriveKey(hmacSecret)) {
    return jsonCorsResponse(req, 503, {
      ok: false,
      error: 'drive_key_rotation_required',
      message:
        'Khóa DRIVE_API_KEY / DRIVE_HMAC_SECRET quá ngắn hoặc nằm trong danh sách khóa cũ đã lộ. Hãy xoay sang khóa mới (>= 32 ký tự ngẫu nhiên) trên Supabase Secrets & Google Apps Script.',
    });
  }

  // 5. Parse and validate body (18 MB cap accommodates 12 MB binary in Base64 + JSON envelope)
  const bodyRes = await safeReadJsonBody(req, MAX_REQUEST_BODY_BYTES);
  if (!bodyRes.ok) {
    return jsonCorsResponse(req, bodyRes.status, { ok: false, error: bodyRes.error });
  }
  const body = bodyRes.body as { action?: unknown; payload?: unknown };

  const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
  const payload =
    body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload)
      ? (body.payload as Record<string, unknown>)
      : null;

  if ((action !== 'upload' && action !== 'delete') || !payload) {
    return jsonCorsResponse(req, 400, {
      ok: false,
      error: 'invalid_request',
      message: 'Hành động phải là upload hoặc delete kèm payload hợp lệ.',
    });
  }

  let upstreamBody: Record<string, unknown>;
  let uploadContext: {
    isTimetableUpload: boolean;
    effectiveCategory: string;
    safeName: string;
  } | null = null;
  let deleteContext: {
    candidateId: string;
    validPhotoId: string;
    matchedRows: ClassPhotoLookupRow[];
  } | null = null;

  if (action === 'upload') {
    const rawFileName = typeof payload.fileName === 'string' ? payload.fileName : '';
    const rawBase64 = typeof payload.fileBase64 === 'string' ? payload.fileBase64.trim() : '';
    const mimeType =
      typeof payload.mimeType === 'string' && payload.mimeType.trim()
        ? payload.mimeType.trim()
        : 'application/octet-stream';

    if (!rawFileName.trim() || !rawBase64) {
      return jsonCorsResponse(req, 400, {
        ok: false,
        error: 'missing_upload_fields',
        message: 'Thiếu fileName hoặc fileBase64.',
      });
    }

    const safeName = sanitizeFileName(rawFileName);
    if (isBlockedFile(safeName, mimeType)) {
      return jsonCorsResponse(req, 400, {
        ok: false,
        error: 'forbidden_file_type',
        message: 'Định dạng tệp không được phép tải lên vì lý do bảo mật.',
      });
    }

    // Magic-Byte Inspection (>= 2 KB prefix + positive image/PDF validation):
    // Only ban on binary executable disguises (`MZ`/`ELF`/`Mach-O`); return clean 400
    // without banning for text/HTML/SVG/PHP/malformed-base64/MIME mismatches.
    const magicCheck = verifyUploadMagicBytes(rawBase64, { mimeType, fileName: safeName });
    if (!magicCheck.safe) {
      if (magicCheck.banWorthy && callerProfile?.role !== 'teacher') {
        const incidentId = generateIncidentId();
        const q = await blockAndRevokeUser(adminClient, privateClient, {
          userId: callerUser.id,
          userJwt: token,
          ipHash,
          identity,
          endpoint: 'drive-proxy',
          eventType: 'malicious_file_disguise',
          reason: `Disguised executable upload (${magicCheck.reason ?? 'unknown'}): ${safeName}`,
          skipHeaderDeviceFpBan: true,
          ipCapTemporary: true,
          detail: { incidentId, fileName: safeName, mimeType, magicReason: magicCheck.reason },
        });
        return jsonCorsResponse(req, 403, {
          ok: false,
          error: 'banned',
          incidentId,
          category: 'device_quarantine',
          permanent: q.permanent,
          bannedUntilMs: q.bannedUntilMs,
          message:
            'Phát hiện tệp thực thi nhị phân giả mạo định dạng. Tài khoản và thiết bị đã bị khóa bảo vệ.',
        });
      }

      await recordSecurityEvent(privateClient, {
        severity: 'warn',
        eventType: 'drive_upload_magic_rejected',
        endpoint: 'drive-proxy',
        ipHash,
        userId: callerUser.id,
        detail: {
          fileName: safeName,
          mimeType,
          magicReason: magicCheck.reason ?? 'unknown',
          callerRole: callerProfile?.role ?? null,
        },
      });
      return jsonCorsResponse(req, 400, {
        ok: false,
        error: 'forbidden_file_signature',
        message: `Tệp không hợp lệ hoặc không khớp định dạng khai báo (${magicCheck.reason ?? 'invalid_signature'}).`,
      });
    }

    const estimatedBytes = Math.ceil((rawBase64.length * 3) / 4);
    if (estimatedBytes > MAX_UPLOAD_BYTES + 1024) {
      return jsonCorsResponse(req, 413, {
        ok: false,
        error: 'file_too_large',
        message:
          'Tệp vượt quá giới hạn tải trực tiếp 12 MB. Với tệp lớn hơn, hãy dán liên kết Google Drive trực tiếp.',
      });
    }

    const category =
      typeof payload.category === 'string' ? payload.category.trim().slice(0, 40) : '';
    const isBackupUpload = category.toLowerCase() === 'backup';
    if (isBackupUpload && callerProfile?.role !== 'teacher') {
      return jsonCorsResponse(req, 403, {
        ok: false,
        error: 'forbidden_backup_upload',
        message: 'Chỉ Giáo viên chủ nhiệm mới có quyền tải bản sao lưu dữ liệu lớp.',
      });
    }

    const isTimetableUpload =
      !isBackupUpload && (category.toLowerCase() === 'timetable' || /\[tkb\]/i.test(safeName));

    // Strictly derive uploaderRole server-side (never trust client-spoofed role metadata).
    const effectiveUploaderRole =
      callerProfile?.role === 'teacher'
        ? 'teacher'
        : callerProfile?.role === 'subject_teacher'
          ? 'subject_teacher'
          : callerProfile?.role === 'editor'
            ? 'editor'
            : 'student';

    // Open Timetable (`ThoiKhoaBieu_Lop`) uploads to ALL authenticated non-blocked class members
    // while strictly enforcing image-only file extensions/MIMEs, 25 MB cap, and Magic-Byte WAF!
    if (isTimetableUpload && !isAllowedTimetableImage(safeName, mimeType)) {
      return jsonCorsResponse(req, 400, {
        ok: false,
        error: 'invalid_timetable_file_type',
        message: 'Ảnh Thời khóa biểu chỉ chấp nhận định dạng hình ảnh (JPG, PNG, WEBP, HEIC...).',
      });
    }

    const effectiveCategory = isTimetableUpload ? 'timetable' : category;
    uploadContext = { isTimetableUpload, effectiveCategory, safeName };
    const contentSeal = await computeDriveContentSeal(rawBase64);
    const signed = await signDriveProxyEnvelope({
      hmacSecret,
      action: 'upload',
      actorUid: callerUser.id,
      actorRole: effectiveUploaderRole,
      category: effectiveCategory,
      target: safeName,
      contentSeal,
    });

    upstreamBody = {
      action: 'upload',
      apiKey,
      folderId,
      folderName,
      fileName: safeName,
      mimeType,
      fileBase64: rawBase64,
      uploaderName:
        typeof payload.uploaderName === 'string'
          ? payload.uploaderName.trim().slice(0, 120)
          : '',
      uploaderRole: effectiveUploaderRole,
      actorRole: effectiveUploaderRole,
      actorUid: callerUser.id,
      category: effectiveCategory,
      uploaderAuthUid: callerUser.id,
      contentSeal,
      proxyTimestampMs: signed.proxyTimestampMs,
      proxyNonce: signed.proxyNonce,
      proxySignature: signed.proxySignature,
    };
  } else {
    const rawPhotoId =
      typeof payload.photoId === 'string'
        ? payload.photoId.trim()
        : typeof payload.photoId === 'number' && Number.isFinite(payload.photoId)
          ? String(payload.photoId)
          : '';
    const validPhotoId = isPersistableDbRowId(rawPhotoId) ? rawPhotoId : '';
    const rawFileId = typeof payload.fileId === 'string' ? payload.fileId.trim() : '';
    const rawFileUrl = typeof payload.fileUrl === 'string' ? payload.fileUrl.trim() : '';
    const rawCategory =
      typeof payload.category === 'string' ? payload.category.trim().toLowerCase() : '';
    let candidateId = rawFileId || extractDriveFileIdFromUrl(rawFileUrl);

    if (!VALID_DRIVE_FILE_ID_REGEX.test(candidateId) && !validPhotoId) {
      return jsonCorsResponse(req, 400, {
        ok: false,
        error: 'invalid_file_id',
        message: 'Thiếu hoặc mã Drive fileId không hợp lệ.',
      });
    }

    // 6. Clean Owner / Ban cán sự Officer / GVCN Delete RBAC (Zero False-Positive Bans!)
    const matchedRows = await lookupClassPhotoRows(adminClient, { validPhotoId, candidateId });

    if (!VALID_DRIVE_FILE_ID_REGEX.test(candidateId) && matchedRows.length > 0) {
      const first = matchedRows[0];
      candidateId =
        first.drive_file_id?.trim() ||
        extractDriveFileIdFromUrl(first.drive_url ?? '') ||
        extractDriveFileIdFromUrl(first.image_url ?? '');
    }

    const ownerRow = VALID_DRIVE_FILE_ID_REGEX.test(candidateId)
      ? await lookupDriveFileOwner(privateClient, candidateId)
      : null;

    const isTeacher = callerProfile?.role === 'teacher';
    // Least-privilege alignment with SQL RLS: only GVCN (`teacher`), explicit `editor` role,
    // or the original `uploader_uid` may delete a photo (regular class officers cannot delete
    // arbitrary classmates' photos).
    const isExplicitEditor =
      callerProfile?.role === 'editor' && callerProfile?.status === 'approved';
    const isTimetableRow =
      matchedRows.some((r) => isTimetablePhotoMeta(r.caption, r.category)) ||
      (ownerRow?.category ? isTimetablePhotoMeta(null, ownerRow.category) : false) ||
      isTimetablePhotoMeta(null, rawCategory);
    const ownership = resolveDriveDeleteOwnership({
      callerUserId: callerUser.id,
      isTeacher,
      isOfficerOrEditor: isExplicitEditor,
      ownerRowUid: ownerRow?.uploader_uid,
      matchedRowUids: matchedRows.map((r) => r.uploader_uid),
    });
    const { allowedDelete, hasKnownOtherOwner, hasAnyRecord } = ownership;

    if (!allowedDelete) {
      // NEVER ban a legitimate user when row wasn't found / already deleted, is a legacy unowned row,
      // or is a timetable photo. Trigger `blockAndRevokeUser` ONLY on clear IDOR against another user's
      // existing non-timetable photo!
      if (!hasAnyRecord) {
        await recordSecurityEvent(privateClient, {
          severity: 'warn',
          eventType: 'drive_delete_row_not_found',
          endpoint: 'drive-proxy',
          ipHash,
          userId: callerUser.id,
          detail: {
            driveFileId: candidateId || null,
            photoId: validPhotoId || null,
            callerRole: callerProfile?.role ?? null,
          },
        });
        return jsonCorsResponse(req, 404, {
          ok: false,
          status: 'error',
          deleted: false,
          driveDeleted: false,
          dbDeleted: false,
          error: 'photo_not_found',
          message: 'Ảnh không còn tồn tại trong thư viện hoặc đã được xoá trước đó.',
        });
      }

      if (!hasKnownOtherOwner) {
        await recordSecurityEvent(privateClient, {
          severity: 'warn',
          eventType: 'drive_delete_legacy_denied',
          endpoint: 'drive-proxy',
          ipHash,
          userId: callerUser.id,
          detail: {
            driveFileId: candidateId || null,
            photoId: validPhotoId || null,
            callerRole: callerProfile?.role ?? null,
          },
        });
        return jsonCorsResponse(req, 403, {
          ok: false,
          status: 'error',
          deleted: false,
          driveDeleted: false,
          dbDeleted: false,
          error: 'delete_not_permitted',
          message: 'Ảnh cũ chưa gắn chủ sở hữu chỉ có GVCN hoặc quản trị thư viện mới có quyền xoá.',
        });
      }

      if (isTimetableRow) {
        await recordSecurityEvent(privateClient, {
          severity: 'warn',
          eventType: 'drive_delete_timetable_not_owner',
          endpoint: 'drive-proxy',
          ipHash,
          userId: callerUser.id,
          detail: {
            driveFileId: candidateId || null,
            photoId: validPhotoId || null,
            callerRole: callerProfile?.role ?? null,
          },
        });
        return jsonCorsResponse(req, 403, {
          ok: false,
          status: 'error',
          deleted: false,
          driveDeleted: false,
          dbDeleted: false,
          error: 'delete_not_permitted',
          message:
            'Bạn chỉ có thể xoá ảnh Thời khóa biểu do chính mình đăng (hoặc nhờ GVCN / quản trị thư viện). Để cập nhật TKB mới, bạn có thể bấm Đổi ảnh TKB để đăng trực tiếp.',
        });
      }

      // Verified Ban cán sự officers & subject teachers may legitimately edit posts/tasks
      // containing another member's attachment: deny Drive purge cleanly with non-banning 403.
      const callerIsOfficerOrSubjectTeacher =
        callerProfile?.role === 'subject_teacher' ||
        (await hasVerifiedClassOfficerPosition(
          adminClient,
          privateClient,
          callerUser.id,
          callerProfile?.student_id,
        ));
      if (callerIsOfficerOrSubjectTeacher) {
        await recordSecurityEvent(privateClient, {
          severity: 'warn',
          eventType: 'drive_delete_officer_not_owner',
          endpoint: 'drive-proxy',
          ipHash,
          userId: callerUser.id,
          detail: {
            driveFileId: candidateId || null,
            photoId: validPhotoId || null,
            callerRole: callerProfile?.role ?? null,
          },
        });
        return jsonCorsResponse(req, 403, {
          ok: false,
          status: 'error',
          deleted: false,
          driveDeleted: false,
          dbDeleted: false,
          error: 'delete_not_permitted',
          message:
            'Ban cán sự chỉ có thể xoá tệp Drive do chính mình đăng tải (tệp của thành viên khác do GVCN hoặc quản trị thư viện xử lý).',
        });
      }

      const incidentId = generateIncidentId();
      const firstOtherUid =
        matchedRows.find((r) => r.uploader_uid && r.uploader_uid !== callerUser.id)?.uploader_uid ??
        ownerRow?.uploader_uid ??
        null;
      const q = await blockAndRevokeUser(adminClient, privateClient, {
        userId: callerUser.id,
        userJwt: token,
        ipHash,
        identity,
        endpoint: 'drive-proxy',
        eventType: 'unauthorized_drive_delete',
        reason: 'IDOR attempt: unauthorized delete of Drive file owned by another class member',
        skipHeaderDeviceFpBan: true,
        ipCapTemporary: true,
        detail: {
          incidentId,
          driveFileId: candidateId || null,
          photoId: validPhotoId || null,
          isTimetableRow,
          photoUploaderUid: firstOtherUid,
          callerRole: callerProfile?.role ?? null,
        },
      });
      return jsonCorsResponse(req, 403, {
        ok: false,
        error: 'forbidden_delete',
        incidentId,
        category: 'device_quarantine',
        permanent: q.permanent,
        bannedUntilMs: q.bannedUntilMs,
        message: 'Phát hiện hành vi xóa tệp trái phép. Tài khoản và thiết bị đã bị khóa bảo vệ.',
      });
    }

    // Authorized delete of a DB row that has no valid Google Drive file ID: wipe DB cleanly.
    if (!VALID_DRIVE_FILE_ID_REGEX.test(candidateId)) {
      if (matchedRows.length === 0) {
        return jsonCorsResponse(req, 400, {
          ok: false,
          error: 'invalid_file_id',
          message: 'Thiếu hoặc mã Drive fileId không hợp lệ.',
        });
      }
      const dbRes = await deleteClassPhotoRows(adminClient, {
        candidateId: '',
        validPhotoId,
        matchedRows,
      });
      return jsonCorsResponse(req, dbRes.ok ? 200 : 500, {
        ok: dbRes.ok,
        status: dbRes.ok ? 'success' : 'error',
        deleted: dbRes.ok,
        driveDeleted: false,
        alreadyGone: true,
        permanentlyDeleted: false,
        trashed: false,
        removedFromFolder: false,
        trashedDrive: false,
        dbDeleted: dbRes.ok,
        dbDeletedCount: dbRes.deletedCount,
        removedSheetRows: 0,
        fileId: '',
        ...(dbRes.error ? { error: 'db_delete_failed', message: dbRes.error } : {}),
      });
    }

    deleteContext = { candidateId, validPhotoId, matchedRows };

    const serverActorRole = isTeacher
      ? 'teacher'
      : isExplicitEditor
        ? 'editor'
        : callerProfile?.role === 'subject_teacher'
          ? 'subject_teacher'
          : 'student';

    const deleteCategory = isTimetableRow ? 'timetable' : '';
    const signed = await signDriveProxyEnvelope({
      hmacSecret,
      action: 'delete',
      actorUid: callerUser.id,
      actorRole: serverActorRole,
      category: deleteCategory,
      target: candidateId,
    });

    upstreamBody = {
      action: 'delete',
      apiKey,
      folderId,
      folderName,
      fileId: candidateId,
      fileUrl: rawFileUrl,
      fileName: typeof payload.fileName === 'string' ? payload.fileName.trim().slice(0, 200) : '',
      actorRole: serverActorRole,
      actorUid: callerUser.id,
      category: deleteCategory,
      proxyTimestampMs: signed.proxyTimestampMs,
      proxyNonce: signed.proxyNonce,
      proxySignature: signed.proxySignature,
    };
  }

  // 7. Forward to Google Apps Script with action-tuned AbortController timeout (40s upload / 20s delete)
  const upstreamTimeoutMs =
    action === 'upload' ? UPSTREAM_UPLOAD_TIMEOUT_MS : UPSTREAM_DELETE_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), upstreamTimeoutMs);

  try {
    const upstreamRes = await fetch(scriptUrl, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(upstreamBody),
      signal: controller.signal,
    });

    const rawText = await upstreamRes.text();
    let parsed: Record<string, unknown>;
    try {
      const candidate = JSON.parse(rawText);
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
        throw new Error('non-object');
      }
      parsed = candidate as Record<string, unknown>;
    } catch {
      return jsonCorsResponse(req, 502, {
        ok: false,
        error: 'upstream_invalid_json',
        message: `Google Apps Script trả về phản hồi không hợp lệ (HTTP ${upstreamRes.status}).`,
      });
    }

    if (action === 'delete' && deleteContext) {
      const driveConfirmed =
        upstreamRes.ok &&
        parsed.ok !== false &&
        parsed.status !== 'error' &&
        (parsed.deleted === true ||
          parsed.alreadyGone === true ||
          parsed.trashedDrive === true ||
          parsed.permanentlyDeleted === true ||
          parsed.trashed === true ||
          parsed.removedFromFolder === true ||
          parsed.status === 'deleted' ||
          (parsed.ok === true && parsed.status === 'success'));

      if (!driveConfirmed) {
        const failStatus = upstreamRes.status >= 400 ? upstreamRes.status : 502;
        return jsonCorsResponse(req, failStatus, {
          ok: false,
          status: 'error',
          deleted: false,
          driveDeleted: false,
          alreadyGone: false,
          permanentlyDeleted: false,
          trashed: false,
          removedFromFolder: false,
          trashedDrive: false,
          dbDeleted: false,
          dbDeletedCount: 0,
          removedSheetRows: 0,
          fileId: deleteContext.candidateId,
          error:
            typeof parsed.error === 'string' && parsed.error.trim()
              ? parsed.error.trim()
              : 'drive_delete_failed',
          message:
            typeof parsed.message === 'string' && parsed.message.trim()
              ? parsed.message.trim()
              : 'Google Drive chưa xác nhận xoá được tệp. Vui lòng thử lại.',
        });
      }

      // Google Drive confirmed deletion (or alreadyGone): wipe matching Supabase rows & record
      // `drive_file_deleted` provenance audit event so follow-up `deletedDriveFileIds` sync passes SQL guard!
      const [dbRes] = await Promise.all([
        deleteClassPhotoRows(adminClient, deleteContext),
        deleteDriveFileOwners(privateClient, [deleteContext.candidateId]),
        recordSecurityEvent(privateClient, {
          severity: 'info',
          eventType: 'drive_file_deleted',
          endpoint: 'drive-proxy',
          ipHash,
          userId: callerUser.id,
          detail: {
            driveFileId: deleteContext.candidateId,
            alreadyGone: Boolean(parsed.alreadyGone),
            callerRole: callerProfile?.role ?? null,
          },
        }),
      ]);

      return jsonCorsResponse(req, 200, {
        ok: true,
        status: 'success',
        deleted: true,
        driveDeleted: true,
        alreadyGone: Boolean(parsed.alreadyGone),
        permanentlyDeleted: Boolean(parsed.permanentlyDeleted),
        trashed: Boolean(parsed.trashed),
        removedFromFolder: Boolean(parsed.removedFromFolder),
        trashedDrive: true,
        dbDeleted: dbRes.ok,
        dbDeletedCount: dbRes.deletedCount,
        removedSheetRows:
          typeof parsed.removedSheetRows === 'number' && Number.isFinite(parsed.removedSheetRows)
            ? parsed.removedSheetRows
            : 0,
        fileId: deleteContext.candidateId,
      });
    }

    if (action === 'upload' && uploadContext) {
      const fileInfo =
        parsed.fileInfo && typeof parsed.fileInfo === 'object' && !Array.isArray(parsed.fileInfo)
          ? (parsed.fileInfo as Record<string, unknown>)
          : null;
      const uploadedFileId = typeof fileInfo?.id === 'string' ? fileInfo.id.trim() : '';

      if (upstreamRes.ok && parsed.status === 'success' && uploadedFileId) {
        await recordDriveFileOwner(privateClient, {
          driveFileId: uploadedFileId,
          uploaderUid: callerUser.id,
          category: uploadContext.effectiveCategory,
          fileName: uploadContext.safeName,
        });

        if (uploadContext.isTimetableUpload) {
          const cleaned = await cleanupOlderTimetableRows(
            adminClient,
            privateClient,
            uploadedFileId,
          );
          await recordSecurityEvent(privateClient, {
            severity: 'info',
            eventType: 'timetable_photo_replaced',
            endpoint: 'drive-proxy',
            ipHash,
            userId: callerUser.id,
            detail: {
              callerRole: callerProfile?.role ?? null,
              newDriveFileId: uploadedFileId,
              fileName: uploadContext.safeName,
              replacedCount: cleaned.replacedCount,
              replacedFileIds: cleaned.replacedFileIds,
              replacedSnapshots: cleaned.replacedSnapshots,
            },
          });
          return jsonCorsResponse(req, 200, {
            ...parsed,
            ok: true,
            replacedTimetableCount: cleaned.replacedCount,
            replacedTimetableFileIds: cleaned.replacedFileIds,
          });
        }

        return jsonCorsResponse(req, 200, parsed);
      }

      const upstreamErr = typeof parsed.error === 'string' ? parsed.error : '';
      const isClientValidationErr =
        /Invalid timetable file type|File too large|Forbidden file/i.test(upstreamErr);
      const errStatus =
        upstreamRes.status >= 400 ? upstreamRes.status : isClientValidationErr ? 400 : 502;
      return jsonCorsResponse(req, errStatus, {
        ...parsed,
        ok: false,
      });
    }

    const status = upstreamRes.ok ? 200 : upstreamRes.status >= 400 ? upstreamRes.status : 502;
    return jsonCorsResponse(req, status, parsed);
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    const timeoutSec = Math.round(upstreamTimeoutMs / 1000);
    return jsonCorsResponse(req, isAbort ? 504 : 502, {
      ok: false,
      error: isAbort ? 'upstream_timeout' : 'upstream_network_error',
      message: isAbort
        ? `Kết nối tới Google Drive quá thời gian (${timeoutSec} giây).`
        : 'Không thể kết nối tới cổng Google Drive.',
    });
  } finally {
    clearTimeout(timer);
  }
});
