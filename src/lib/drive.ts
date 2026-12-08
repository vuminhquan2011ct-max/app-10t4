/**
 * Google Drive (`K8T4_app`) upload & media utility layer.
 *
 * All heavy binary data (photos, videos, PDFs, Office docs, archives, backups)
 * is stored directly in the class Google Drive folder `K8T4_app` so the app
 * and Supabase only keep lightweight metadata links.
 */

import { callDriveProxyRemote, isServerSecurityEnabled } from '@/lib/server-security';
import {
  computeJitteredBackoffMs,
  isSupabaseConfigured,
} from '@/lib/supabase';
import type { MemberRole } from '@/types/auth';

export type DriveUploaderRole = MemberRole;

export type DriveMediaKind = 'photo' | 'video' | 'document';

export const DRIVE_CONFIG = {
  folderName: process.env.EXPO_PUBLIC_DRIVE_FOLDER_NAME?.trim() || 'K8T4_app',
  folderId:
    process.env.EXPO_PUBLIC_DRIVE_FOLDER_ID?.trim() || '1mjTLnW1ztWKD2PvKJ0aW8uowiLD5eR_D',
  /** Direct upload through Supabase `drive-proxy` + Google Apps Script safely handles up to 12 MB raw (~16 MB Base64). Larger files should be linked from Google Drive. */
  maxDirectUploadBytes: 12 * 1024 * 1024,
} as const;

export const DRIVE_FOLDER_URL = `https://drive.google.com/drive/folders/${DRIVE_CONFIG.folderId}`;

export interface UploadedDriveFile {
  id: string;
  name: string;
  url: string;
  thumbnailUrl: string | null;
  downloadUrl: string;
  mimeType: string;
  sizeBytes: number;
  kind: DriveMediaKind;
  folderId: string;
  folderName: string;
  createdAt: string;
}

export interface UploadToDriveParams {
  fileName: string;
  mimeType: string;
  base64Content: string;
  sizeBytes?: number;
  uploaderName?: string;
  uploaderRole?: DriveUploaderRole;
  category?: string;
}

const IMAGE_EXT_REGEX = /\.(jpg|jpeg|png|gif|webp|bmp|heic|heif|avif|svg)$/i;
const VIDEO_EXT_REGEX = /\.(mp4|mov|m4v|webm|avi|mkv|3gp)$/i;

export function isDriveUploadConfigured(): boolean {
  // Strictly server-proxied through Supabase Edge Function `drive-proxy` (ZERO client secrets).
  return isServerSecurityEnabled() && isSupabaseConfigured;
}

export function detectDriveMediaKind(fileName: string, mimeType?: string | null): DriveMediaKind {
  const cleanMime = (mimeType ?? '').toLowerCase();
  if (cleanMime.startsWith('image/') || IMAGE_EXT_REGEX.test(fileName)) {
    return 'photo';
  }
  if (cleanMime.startsWith('video/') || VIDEO_EXT_REGEX.test(fileName)) {
    return 'video';
  }
  return 'document';
}

export function buildDriveViewUrl(fileId: string): string {
  return `https://drive.google.com/file/d/${fileId}/view`;
}

/** Fast direct Google image CDN URL (~2x faster & avoids `drive.google.com` redirect hop). */
export function buildDriveThumbnailUrl(fileId: string, width = 800): string {
  return `https://lh3.googleusercontent.com/d/${fileId}=w${width}`;
}

/** Secondary Google Drive thumbnail endpoint used automatically on `<Image onError>`. */
export function buildDriveFallbackThumbnailUrl(fileId: string, width = 800): string {
  return `https://drive.google.com/thumbnail?id=${fileId}&sz=w${width}`;
}

export function buildDriveDownloadUrl(fileId: string): string {
  return `https://drive.google.com/uc?export=download&id=${fileId}`;
}

const LOCAL_PREVIEW_CACHE_MAX = 100;
const localPreviewCache = new Map<string, string>();
const trackedBlobPreviewUris = new Set<string>();

function isUriStillCached(uri: string): boolean {
  for (const cached of localPreviewCache.values()) {
    if (cached === uri) return true;
  }
  return false;
}

/**
 * Safely revoke a Web `blob:` preview URL created via `URL.createObjectURL(...)`
 * so uploaded, failed, evicted, or deleted local previews never leak browser memory.
 */
export function revokeLocalPreviewUri(uri: string | null | undefined): void {
  const clean = uri?.trim();
  if (!clean || !clean.startsWith('blob:')) return;
  trackedBlobPreviewUris.delete(clean);
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    try {
      URL.revokeObjectURL(clean);
    } catch {
      // Ignore already-revoked or unsupported blob URL errors.
    }
  }
}

/**
 * Cache an uploader's local blob/file preview URI for a Drive file ID so the
 * uploaded photo renders instantaneously with zero Google Drive CDN round-trip wait.
 */
export function cacheLocalPreviewUri(driveFileId: string, uri: string): void {
  const id = driveFileId.trim();
  const cleanUri = uri.trim();
  if (!id || !cleanUri) return;

  const previousUri = localPreviewCache.get(id);
  if (previousUri !== undefined) {
    localPreviewCache.delete(id);
  }
  localPreviewCache.set(id, cleanUri);
  if (cleanUri.startsWith('blob:')) {
    trackedBlobPreviewUris.add(cleanUri);
  }

  if (previousUri && previousUri !== cleanUri && !isUriStillCached(previousUri)) {
    revokeLocalPreviewUri(previousUri);
  }

  while (localPreviewCache.size > LOCAL_PREVIEW_CACHE_MAX) {
    const oldestKey = localPreviewCache.keys().next().value;
    if (oldestKey !== undefined) {
      const evictedUri = localPreviewCache.get(oldestKey);
      localPreviewCache.delete(oldestKey);
      if (evictedUri && !isUriStillCached(evictedUri)) {
        revokeLocalPreviewUri(evictedUri);
      }
    } else {
      break;
    }
  }
}

export function getLocalPreviewUri(driveFileId: string): string | null {
  const id = driveFileId.trim();
  if (!id) return null;
  return localPreviewCache.get(id) ?? null;
}

/** Remove a deleted Drive file's local preview URI from cache and revoke its `blob:` URL if unused. */
export function evictLocalPreviewUri(driveFileId: string): void {
  const id = driveFileId.trim();
  if (!id) return;
  const removedUri = localPreviewCache.get(id);
  localPreviewCache.delete(id);
  if (removedUri && !isUriStillCached(removedUri)) {
    revokeLocalPreviewUri(removedUri);
  }
}

/** Revoke all tracked Web `blob:` preview URLs and clear the local preview cache. */
export function revokeAllLocalPreviewUris(): void {
  const uris = new Set<string>(trackedBlobPreviewUris);
  for (const cached of localPreviewCache.values()) {
    if (cached.startsWith('blob:')) uris.add(cached);
  }
  localPreviewCache.clear();
  trackedBlobPreviewUris.clear();
  for (const uri of uris) {
    revokeLocalPreviewUri(uri);
  }
}

/** Extract a Google Drive file ID from any common Drive / `lh3` URL or raw ID. */
export function extractDriveFileIdFromUrl(url: string | null | undefined): string | null {
  const input = (url ?? '').trim();
  if (!input) return null;

  const patterns = [
    /\/file\/d\/([a-zA-Z0-9_-]{10,})/,
    /\/document\/d\/([a-zA-Z0-9_-]{10,})/,
    /\/spreadsheets\/d\/([a-zA-Z0-9_-]{10,})/,
    /\/presentation\/d\/([a-zA-Z0-9_-]{10,})/,
    /lh3\.googleusercontent\.com\/d\/([a-zA-Z0-9_-]{10,})/i,
    /[?&]id=([a-zA-Z0-9_-]{10,})/,
    /\/d\/([a-zA-Z0-9_-]{10,})/,
  ];

  for (const regex of patterns) {
    const match = input.match(regex);
    if (match?.[1]) return match[1];
  }

  // Raw file ID pasted directly
  if (/^[a-zA-Z0-9_-]{20,}$/.test(input)) {
    return input;
  }

  return null;
}

/** Extract a Google Drive file ID from any common Drive sharing URL. */
export function extractDriveFileId(rawUrl: string): string | null {
  return extractDriveFileIdFromUrl(rawUrl);
}

export function isGoogleDriveUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  return /drive\.google\.com|docs\.google\.com|lh3\.googleusercontent\.com/i.test(url);
}

export function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  const digits = idx === 0 ? 0 : idx >= 3 ? 2 : 1;
  return `${value.toFixed(digits)} ${units[idx]}`;
}

export function estimateBytesFromBase64(base64Content: string): number {
  const len = base64Content.length;
  if (len === 0) return 0;
  const padding = base64Content.endsWith('==') ? 2 : base64Content.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((len * 3) / 4) - padding);
}

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Cross-platform UTF-8 string to Base64 encoder (works in Web & React Native Hermes). */
export function utf8ToBase64(text: string): string {
  let bytes: Uint8Array;
  if (typeof TextEncoder !== 'undefined') {
    bytes = new TextEncoder().encode(text);
  } else {
    const utf8 = unescape(encodeURIComponent(text));
    bytes = new Uint8Array(utf8.length);
    for (let i = 0; i < utf8.length; i += 1) {
      bytes[i] = utf8.charCodeAt(i);
    }
  }

  let output = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;

    output += BASE64_CHARS[(triple >> 18) & 63];
    output += BASE64_CHARS[(triple >> 12) & 63];
    output += i + 1 < bytes.length ? BASE64_CHARS[(triple >> 6) & 63] : '=';
    output += i + 2 < bytes.length ? BASE64_CHARS[triple & 63] : '=';
  }
  return output;
}

export function getFileExtension(fileName: string): string {
  const match = fileName.trim().match(/\.([a-zA-Z0-9]{1,8})$/);
  return match ? match[1].toUpperCase() : 'FILE';
}

export function getFileVisualMeta(fileName: string, mimeType?: string | null): {
  icon: 'image' | 'videocam' | 'document-text' | 'easel' | 'grid' | 'archive' | 'musical-notes' | 'document';
  badge: string;
  tone: 'accent' | 'danger' | 'success' | 'warning' | 'purple';
} {
  const kind = detectDriveMediaKind(fileName, mimeType);
  if (kind === 'photo') return { icon: 'image', badge: getFileExtension(fileName) || 'IMG', tone: 'accent' };
  if (kind === 'video') return { icon: 'videocam', badge: getFileExtension(fileName) || 'VIDEO', tone: 'purple' };

  const ext = getFileExtension(fileName).toLowerCase();
  const mime = (mimeType ?? '').toLowerCase();

  if (ext === 'pdf' || mime.includes('pdf')) {
    return { icon: 'document-text', badge: 'PDF', tone: 'danger' };
  }
  if (['doc', 'docx', 'rtf', 'txt', 'md'].includes(ext) || mime.includes('word')) {
    return { icon: 'document-text', badge: ext.toUpperCase() || 'DOC', tone: 'accent' };
  }
  if (['ppt', 'pptx', 'key'].includes(ext) || mime.includes('presentation')) {
    return { icon: 'easel', badge: ext.toUpperCase() || 'PPT', tone: 'warning' };
  }
  if (['xls', 'xlsx', 'csv'].includes(ext) || mime.includes('sheet') || mime.includes('excel')) {
    return { icon: 'grid', badge: ext.toUpperCase() || 'XLS', tone: 'success' };
  }
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext) || mime.includes('zip') || mime.includes('compressed')) {
    return { icon: 'archive', badge: ext.toUpperCase() || 'ZIP', tone: 'purple' };
  }
  if (['mp3', 'wav', 'm4a', 'ogg', 'aac'].includes(ext) || mime.startsWith('audio/')) {
    return { icon: 'musical-notes', badge: ext.toUpperCase() || 'AUDIO', tone: 'purple' };
  }
  return { icon: 'document', badge: ext.toUpperCase() || 'FILE', tone: 'accent' };
}

const DRIVE_UPLOAD_MAX_ATTEMPTS = 2;
const DRIVE_DELETE_MAX_ATTEMPTS = 2;
const DRIVE_RETRY_BACKOFF_MS = 800;

export type DeleteDriveFileResult = {
  ok: boolean;
  trashedDrive: boolean;
  driveDeleted?: boolean;
  permanentlyDeleted?: boolean;
  removedFromFolder?: boolean;
  alreadyGone?: boolean;
  dbDeleted?: boolean;
  dbDeletedCount?: number;
  removedSheetRows: number;
  status?: number;
  code?: string;
  skipped?: boolean;
  error?: string;
};

export type DeleteDriveFileParams = {
  photoId?: string | number | null;
  fileId?: string | null;
  fileUrl?: string | null;
  fileName?: string | null;
  category?: string | null;
  actorRole?: DriveUploaderRole | null;
};

export type DeleteDriveProxyResponseData = {
  ok?: boolean;
  status?: string;
  deleted?: boolean;
  driveDeleted?: boolean;
  alreadyGone?: boolean;
  permanentlyDeleted?: boolean;
  trashed?: boolean;
  trashedDrive?: boolean;
  removedFromFolder?: boolean;
  dbDeleted?: boolean;
  dbDeletedCount?: number;
  removedSheetRows?: number;
  fileId?: string;
  message?: string;
  error?: string;
};

export type DeleteDriveFileDeps = {
  isServerSecurityEnabled?: () => boolean;
  isSupabaseConfigured?: boolean;
  callDriveProxy?: (input: {
    action: 'delete';
    payload: Record<string, unknown>;
  }) => Promise<{
    ok: boolean;
    status: number;
    networkError: boolean;
    data: DeleteDriveProxyResponseData | null;
    error?: string;
  }>;
  retryDelayMs?: number;
};

function isRetryableDeleteStatus(status: number, errorCode?: string): boolean {
  if (errorCode === 'drive_delete_failed') return false;
  return status === 408 || status === 429 || status === 503 || status === 504;
}

function formatDeleteDriveErrorMessage(
  status: number,
  code?: string,
  serverMessage?: string,
  proxyError?: string,
): string {
  const cleanMsg = serverMessage?.trim();
  if (cleanMsg) return cleanMsg;
  if (code === 'delete_not_permitted') {
    return 'Bạn không có quyền xoá ảnh này (chỉ người đăng, quản trị thư viện hoặc GVCN mới được xoá).';
  }
  if (code === 'forbidden_delete') {
    return 'Hành vi xoá ảnh bị từ chối vì không đúng quyền sở hữu.';
  }
  if (code === 'photo_not_found' || status === 404) {
    return 'Không tìm thấy ảnh này trên máy chủ (có thể đã được xoá trước đó).';
  }
  if (code === 'drive_delete_failed') {
    return 'Không thể xoá tệp khỏi Google Drive lúc này. Vui lòng thử lại sau.';
  }
  return proxyError?.trim() || 'Không thể xoá tệp khỏi Google Drive qua cổng bảo mật.';
}

function isRetryableUploadResponse(
  status: number,
  networkError: boolean,
  errorCode?: string,
  errorMessage?: string,
): boolean {
  // Never auto-retry after upstream/client timeouts or invalid upstream JSON:
  // Google Apps Script may have already written the file, so retrying would create duplicate orphans.
  if (errorCode === 'upstream_timeout' || errorCode === 'upstream_invalid_json') return false;
  if (status === 504) return false;
  if (networkError) {
    const msg = (errorMessage ?? '').toLowerCase();
    if (msg.includes('quá thời gian') || msg.includes('timeout') || msg.includes('abort')) {
      return false;
    }
    return true;
  }
  return status === 408 || status === 429 || status === 503 || status === 500;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Upload a Base64-encoded file into Google Drive folder `K8T4_app` strictly through
 * the authenticated Supabase Edge Function `drive-proxy` (zero client secrets,
 * HMAC-SHA256 signed server-to-server upstream call, Magic-Byte WAF, 4D ban check).
 */
export async function uploadFileToDrive(params: UploadToDriveParams): Promise<UploadedDriveFile> {
  const cleanMime = params.mimeType?.trim() || 'application/octet-stream';
  const sizeBytes = params.sizeBytes ?? estimateBytesFromBase64(params.base64Content);

  if (!isServerSecurityEnabled() || !isSupabaseConfigured) {
    throw new Error(
      'Tải tệp Google Drive yêu cầu bật chế độ bảo mật máy chủ (EXPO_PUBLIC_SERVER_SECURITY_MODE=1) và cấu hình Supabase `drive-proxy`.',
    );
  }

  const proxyPayload: Record<string, unknown> = {
    fileName: params.fileName,
    mimeType: cleanMime,
    fileBase64: params.base64Content,
    folderId: DRIVE_CONFIG.folderId,
    folderName: DRIVE_CONFIG.folderName,
    uploaderName: params.uploaderName,
    uploaderRole: params.uploaderRole,
    category: params.category,
  };

  let lastProxyError: Error | null = null;
  for (let attempt = 1; attempt <= DRIVE_UPLOAD_MAX_ATTEMPTS; attempt += 1) {
    const proxyRes = await callDriveProxyRemote<{
      status?: string;
      message?: string;
      error?: string;
      fileInfo?: {
        id?: string;
        name?: string;
        url?: string;
        createdAt?: string;
        size?: number;
        mimeType?: string;
      };
    }>({
      action: 'upload',
      payload: proxyPayload,
    });

    const payload = proxyRes.data;
    const uploadErrCode = typeof payload?.error === 'string' ? payload.error.trim() : undefined;
    if (
      isRetryableUploadResponse(
        proxyRes.status,
        proxyRes.networkError,
        uploadErrCode,
        proxyRes.error,
      ) &&
      attempt < DRIVE_UPLOAD_MAX_ATTEMPTS
    ) {
      lastProxyError = new Error(
        proxyRes.error || `Không thể tải "${params.fileName}" lên Google Drive qua máy chủ bảo mật.`,
      );
      await sleepMs(
        computeJitteredBackoffMs(attempt - 1, { baseMs: DRIVE_RETRY_BACKOFF_MS, maxMs: 8_000 }),
      );
      continue;
    }

    if (!proxyRes.ok || payload?.status !== 'success' || !payload?.fileInfo?.id) {
      throw new Error(
        payload?.message ||
          payload?.error ||
          proxyRes.error ||
          `Không thể tải "${params.fileName}" lên Google Drive ${DRIVE_CONFIG.folderName}.`,
      );
    }

    const info = payload.fileInfo;
    const fileId = String(info.id);
    const finalName = info.name?.trim() || params.fileName;
    const finalMime = info.mimeType?.trim() || cleanMime;
    const kind = detectDriveMediaKind(finalName, finalMime);

    return {
      id: fileId,
      name: finalName,
      url: info.url?.trim() || buildDriveViewUrl(fileId),
      thumbnailUrl: kind === 'photo' ? buildDriveThumbnailUrl(fileId, 800) : null,
      downloadUrl: buildDriveDownloadUrl(fileId),
      mimeType: finalMime,
      sizeBytes: typeof info.size === 'number' && info.size > 0 ? info.size : sizeBytes,
      kind,
      folderId: DRIVE_CONFIG.folderId,
      folderName: DRIVE_CONFIG.folderName,
      createdAt: info.createdAt || new Date().toISOString(),
    };
  }

  throw lastProxyError ?? new Error(`Không thể tải "${params.fileName}" lên Google Drive.`);
}

/**
 * Request Drive deletion strictly through the authenticated Supabase Edge Function
 * `drive-proxy` (server verifies owner / GVCN / explicit editor RBAC, signs the upstream
 * Apps Script request with HMAC-SHA256, purges Google Drive + Sheets, and atomically
 * cleans up `public.class_photos`).
 *
 * IMPORTANT: Callers MUST invoke this BEFORE any client-side `class_photos` delete so
 * `drive-proxy` can verify `class_photos.uploader_uid` accurately!
 */
export async function deleteFileFromDrive(
  params: DeleteDriveFileParams,
  deps?: DeleteDriveFileDeps,
): Promise<DeleteDriveFileResult> {
  const resolvedFileId = params.fileId?.trim() || extractDriveFileIdFromUrl(params.fileUrl) || '';
  const resolvedPhotoId =
    params.photoId !== undefined && params.photoId !== null ? String(params.photoId).trim() : '';
  const resolvedCategory = params.category?.trim().toLowerCase() ?? '';

  if (!resolvedFileId) {
    return {
      ok: false,
      trashedDrive: false,
      driveDeleted: false,
      removedSheetRows: 0,
      skipped: true,
      code: 'missing_file_id',
      error: 'Không xác định được mã tệp Google Drive (fileId) để xoá.',
    };
  }

  const securityOn = deps?.isServerSecurityEnabled
    ? deps.isServerSecurityEnabled()
    : isServerSecurityEnabled();
  const supaReady = deps?.isSupabaseConfigured ?? isSupabaseConfigured;

  if (!securityOn || !supaReady) {
    return {
      ok: false,
      trashedDrive: false,
      driveDeleted: false,
      removedSheetRows: 0,
      skipped: true,
      code: 'server_security_disabled',
      error:
        'Xoá tệp trên Google Drive yêu cầu bật chế độ bảo mật máy chủ (EXPO_PUBLIC_SERVER_SECURITY_MODE=1) và cấu hình Supabase `drive-proxy`.',
    };
  }

  const proxyPayload: Record<string, unknown> = {
    fileId: resolvedFileId,
    fileUrl: params.fileUrl?.trim() ?? '',
    fileName: params.fileName?.trim() ?? '',
    folderId: DRIVE_CONFIG.folderId,
    folderName: DRIVE_CONFIG.folderName,
  };
  if (resolvedPhotoId) {
    proxyPayload.photoId = resolvedPhotoId;
  }
  if (resolvedCategory) {
    proxyPayload.category = resolvedCategory;
  }

  const invokeProxy =
    deps?.callDriveProxy ??
    ((input: { action: 'delete'; payload: Record<string, unknown> }) =>
      callDriveProxyRemote<DeleteDriveProxyResponseData>(input));

  let lastResult: DeleteDriveFileResult | null = null;

  for (let attempt = 1; attempt <= DRIVE_DELETE_MAX_ATTEMPTS; attempt += 1) {
    const proxyRes = await invokeProxy({
      action: 'delete',
      payload: proxyPayload,
    });

    const payload = proxyRes.data;
    const errorCode = typeof payload?.error === 'string' ? payload.error.trim() : undefined;

    if (
      (proxyRes.networkError || isRetryableDeleteStatus(proxyRes.status, errorCode)) &&
      attempt < DRIVE_DELETE_MAX_ATTEMPTS
    ) {
      const waitMs =
        deps?.retryDelayMs ??
        computeJitteredBackoffMs(attempt - 1, { baseMs: DRIVE_RETRY_BACKOFF_MS, maxMs: 5_000 });
      if (waitMs > 0) {
        await sleepMs(waitMs);
      }
      continue;
    }

    const statusText = typeof payload?.status === 'string' ? payload.status.trim().toLowerCase() : '';
    const hasErrorFlag = payload?.ok === false || statusText === 'error';
    const alreadyGone = Boolean(payload?.alreadyGone || statusText === 'already_deleted');
    const permanentlyDeleted = Boolean(payload?.permanentlyDeleted);
    const removedFromFolder = Boolean(payload?.removedFromFolder);
    const trashedDrive = Boolean(
      payload?.trashedDrive ||
        payload?.trashed ||
        permanentlyDeleted ||
        removedFromFolder ||
        alreadyGone,
    );
    const driveDeleted =
      payload?.driveDeleted === false
        ? false
        : Boolean(
            payload?.driveDeleted ||
              payload?.deleted ||
              trashedDrive ||
              permanentlyDeleted ||
              removedFromFolder ||
              alreadyGone,
          );
    const dbDeleted = Boolean(payload?.dbDeleted);
    const dbDeletedCount =
      typeof payload?.dbDeletedCount === 'number' && Number.isFinite(payload.dbDeletedCount)
        ? Math.max(0, Math.round(payload.dbDeletedCount))
        : 0;
    const removedSheetRows =
      typeof payload?.removedSheetRows === 'number' && Number.isFinite(payload.removedSheetRows)
        ? Math.max(0, Math.round(payload.removedSheetRows))
        : 0;

    const statusAccepted =
      payload?.ok === true ||
      payload?.deleted === true ||
      statusText === 'deleted' ||
      statusText === 'success' ||
      statusText === 'already_deleted';

    const confirmedPurge = driveDeleted || alreadyGone;
    const ok = proxyRes.ok && !hasErrorFlag && statusAccepted && confirmedPurge;

    lastResult = {
      ok,
      trashedDrive: ok ? trashedDrive : false,
      driveDeleted: ok ? driveDeleted : false,
      permanentlyDeleted: ok ? permanentlyDeleted : false,
      removedFromFolder: ok ? removedFromFolder : false,
      alreadyGone: ok ? alreadyGone : false,
      dbDeleted: ok ? dbDeleted : false,
      dbDeletedCount: ok ? dbDeletedCount : 0,
      removedSheetRows,
      status: proxyRes.status,
      code: ok ? undefined : errorCode,
      error: ok
        ? undefined
        : formatDeleteDriveErrorMessage(
            proxyRes.status,
            errorCode,
            payload?.message,
            proxyRes.error,
          ),
    };
    return lastResult;
  }

  return (
    lastResult ?? {
      ok: false,
      trashedDrive: false,
      driveDeleted: false,
      removedSheetRows: 0,
      error: 'Không thể xoá tệp khỏi Google Drive qua cổng bảo mật.',
    }
  );
}

/** Upload UTF-8 text (e.g. JSON class backup) straight into Google Drive folder `K8T4_app`. */
export async function uploadTextToDrive(params: {
  fileName: string;
  content: string;
  mimeType?: string;
  uploaderName?: string;
  uploaderRole?: DriveUploaderRole;
  category?: string;
}): Promise<UploadedDriveFile> {
  const base64Content = utf8ToBase64(params.content);
  return uploadFileToDrive({
    fileName: params.fileName,
    mimeType: params.mimeType ?? 'application/json',
    base64Content,
    sizeBytes: estimateBytesFromBase64(base64Content),
    uploaderName: params.uploaderName,
    uploaderRole: params.uploaderRole,
    category: params.category ?? 'backup',
  });
}

export function formatUploaderRoleLabel(
  role: DriveUploaderRole,
  subject?: string | null,
): string {
  const detail = subject?.trim();
  if (role === 'teacher') return 'GV Chủ nhiệm';
  if (role === 'subject_teacher') return detail ? `GV ${detail}` : 'GV Bộ môn';
  if (role === 'editor') return detail ? `Ban cán sự · ${detail}` : 'Ban cán sự';
  return 'Học sinh';
}

/**
 * Format a clean human-readable uploader name when storing into legacy 7-column
 * Supabase `class_photos` tables that don't yet have `uploader_role`.
 */
export function formatFallbackUploaderName(
  displayName: string,
  role: DriveUploaderRole,
  subject?: string | null,
): string {
  const cleanName = displayName.trim() || 'Thành viên 10T4';
  if (role === 'teacher') return `GVCN · ${cleanName}`;
  if (role === 'subject_teacher') {
    return subject ? `GV ${subject} · ${cleanName}` : `GVBM · ${cleanName}`;
  }
  if (role === 'editor') return `Cán sự · ${cleanName}`;
  return `HS · ${cleanName}`;
}

export function parseUploaderMetadata(
  rawName: string,
  explicitRole?: string | null,
  explicitSubject?: string | null,
): {
  displayName: string;
  role: DriveUploaderRole;
  subject: string | null;
} {
  const trimmed = (rawName || 'Thành viên 10T4').trim();

  if (
    explicitRole === 'teacher' ||
    explicitRole === 'subject_teacher' ||
    explicitRole === 'editor' ||
    explicitRole === 'student'
  ) {
    return {
      displayName: trimmed,
      role: explicitRole,
      subject: explicitSubject?.trim() || null,
    };
  }

  const gvcnMatch = trimmed.match(/^(?:GVCN|\[GVCN\])\s*[·:-]\s*(.+)$/i);
  if (gvcnMatch) {
    return { displayName: gvcnMatch[1].trim(), role: 'teacher', subject: null };
  }

  const gvbmSubMatch = trimmed.match(/^(?:GVBM|GV)\s+([^·:-]+)\s*[·:-]\s*(.+)$/i);
  if (gvbmSubMatch) {
    return {
      displayName: gvbmSubMatch[2].trim(),
      role: 'subject_teacher',
      subject: gvbmSubMatch[1].trim(),
    };
  }

  const gvbmMatch = trimmed.match(/^(?:GVBM|\[GVBM\])\s*[·:-]\s*(.+)$/i);
  if (gvbmMatch) {
    return { displayName: gvbmMatch[1].trim(), role: 'subject_teacher', subject: null };
  }

  const editorMatch = trimmed.match(/^(?:Cán sự|CS|\[CS\])\s*[·:-]\s*(.+)$/i);
  if (editorMatch) {
    return { displayName: editorMatch[1].trim(), role: 'editor', subject: null };
  }

  const studentMatch = trimmed.match(/^(?:HS|Học sinh|\[HS\])\s*[·:-]\s*(.+)$/i);
  if (studentMatch) {
    return { displayName: studentMatch[1].trim(), role: 'student', subject: null };
  }

  return { displayName: trimmed, role: 'student', subject: explicitSubject?.trim() || null };
}
