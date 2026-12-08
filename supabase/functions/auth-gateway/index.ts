/**
 * Supabase Edge Function: `auth-gateway` (`P0-1` & `P0-2` Active-Defense Auth Gateway).
 *
 * Security model:
 * - Checks active IP bans (`private.security_bans`) first on every request (`403 banned`).
 * - Persistent DB lockouts (`private.security_lockouts`) across ALL 3 actions:
 *   1. `verify_teacher_invite`: >= 5 failed probes per IP -> automatic 24h IP ban + `critical` log.
 *   2. `login_by_id`: persistent DB lockout (`15s -> 30s -> 60s -> 300s`), auto-ban IP on >= 10
 *      cumulative IP failures, checks `public.profiles.status !== 'blocked'` before minting JWT,
 *      transparently upgrades legacy SHA-256 hashes to PBKDF2-SHA256 (`100_000` iters).
 *   3. `register`: >= 5 registrations per 15min per IP -> automatic 24h IP ban + `critical` log;
 *      requires valid server-side `private.teacher_invite_codes` for teacher accounts.
 * - Mints genuine signed Supabase Auth JWTs (`access_token` + `refresh_token`) via Admin
 *   `generateLink` + `verifyOtp` without overwriting OAuth passwords.
 */

import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';

import {
  handleCorsPreflight,
  jsonCorsResponse,
  rejectDisallowedOrigin,
} from '../_shared/cors.ts';
import {
  derivePbkdf2Sha256Hex,
  hashPasswordV2,
  sha256Hex,
  verifyPasswordHash,
} from '../_shared/crypto.ts';
import {
  applyTarpitDelay,
  checkActiveBan,
  checkGlobalLockdown,
  checkRateLimit,
  clearDbLockout,
  extractClientIdentity,
  generateIncidentId,
  inspectRequestThreat,
  quarantineAttacker,
  readDbLockout,
  recordSecurityEvent,
  safeReadJsonBody,
  upsertSecurityDevice,
  writeDbLockout,
  type ClientIdentity,
} from '../_shared/security-defense.ts';

const LOGIN_MAX_ATTEMPTS = 5;
const LOGIN_IP_AUTOBAN_THRESHOLD = 10;
const LOGIN_BACKOFF_MS = [15_000, 30_000, 60_000, 300_000] as const;

const INVITE_PROBE_AUTOBAN_THRESHOLD = 5;
const REGISTER_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const REGISTER_MAX_PER_WINDOW = 5;

const MIN_REGISTER_PASSWORD_LENGTH = 8;
const AUTH_AUTO_IP_COOLDOWN_MS = 15 * 60 * 1000; // 15 minutes temporary IP cooldown
const AUTH_BRUTEFORCE_IP_COOLDOWN_MS = 30 * 60 * 1000; // 30 minutes temporary IP cooldown
const LOGIN_ID_REGEX = /^[A-Z0-9_-]{1,24}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

type CredentialRow = {
  account_id: string;
  kind: 'student' | 'teacher' | 'subject_teacher';
  login_id: string;
  login_id_key: string;
  email: string | null;
  email_key: string | null;
  auth_user_id: string | null;
  password_hash: string;
  display_name: string;
  subject_name: string | null;
  positions: string[] | null;
  custom_permissions: string[] | null;
};

type TeacherInviteRow = {
  id: string;
  role: 'teacher' | 'subject_teacher';
  max_uses: number;
  used_count: number;
  expires_at: string | null;
  revoked: boolean;
};

function normalizeLoginId(raw: string): string {
  return raw.trim().replace(/\s+/g, '').toUpperCase();
}

function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

function syntheticEmailForAccount(loginIdKey: string): string {
  const safe = loginIdKey.toLowerCase().replace(/[^a-z0-9._-]/g, '-');
  return `${safe}@accounts.class10t4.local`;
}

async function checkTeacherInvite(
  privateClient: SupabaseClient,
  rawCode: string,
  consume: boolean,
): Promise<{ ok: boolean; role?: 'teacher' | 'subject_teacher'; reason?: string }> {
  const cleanCode = rawCode.trim();
  if (cleanCode.length < 6) {
    return { ok: false, reason: 'Mã mời giáo viên không hợp lệ.' };
  }

  const codeHash = await sha256Hex(cleanCode);
  const { data: invite, error } = await privateClient
    .from('teacher_invite_codes')
    .select('id, role, max_uses, used_count, expires_at, revoked')
    .eq('code_hash', codeHash)
    .maybeSingle<TeacherInviteRow>();

  if (error) {
    return {
      ok: false,
      reason: `Không thể truy vấn bảng mã mời giáo viên (${error.message}).`,
    };
  }
  if (!invite) {
    return { ok: false, reason: 'Mã mời giáo viên không chính xác.' };
  }
  if (invite.revoked) {
    return { ok: false, reason: 'Mã mời giáo viên đã bị thu hồi.' };
  }
  if (invite.expires_at && Date.parse(invite.expires_at) < Date.now()) {
    return { ok: false, reason: 'Mã mời giáo viên đã hết hạn.' };
  }
  if (invite.used_count >= invite.max_uses) {
    return { ok: false, reason: 'Mã mời giáo viên đã hết lượt sử dụng.' };
  }

  if (consume) {
    // Atomic CAS guard on `used_count` prevents concurrent registrations exceeding `max_uses`.
    const { data: consumed, error: updErr } = await privateClient
      .from('teacher_invite_codes')
      .update({ used_count: invite.used_count + 1 })
      .eq('id', invite.id)
      .eq('used_count', invite.used_count)
      .select('id')
      .maybeSingle<{ id: string }>();

    if (updErr || !consumed) {
      return { ok: false, reason: 'Mã mời giáo viên vừa hết lượt sử dụng. Hãy thử lại.' };
    }
  }

  return { ok: true, role: invite.role };
}

function isEmailAlreadyRegisteredError(
  err: { message?: string; code?: string } | null | undefined,
): boolean {
  if (!err) return false;
  if (err.code === 'email_exists' || err.code === 'user_already_exists') return true;
  return /already\s+(been\s+)?registered|already\s+exists|email.*exists|duplicate/i.test(
    err.message ?? '',
  );
}

async function findExistingAuthUserByEmail(
  adminClient: SupabaseClient,
  targetEmail: string,
): Promise<{ id: string; email: string } | null> {
  const cleanTarget = targetEmail.trim().toLowerCase();
  if (!cleanTarget) return null;

  const perPage = 1000;
  for (let page = 1; page <= 5; page += 1) {
    const { data, error } = await adminClient.auth.admin.listUsers({ page, perPage });
    if (error || !data?.users?.length) return null;
    const matched = data.users.find(
      (u) => typeof u.email === 'string' && u.email.trim().toLowerCase() === cleanTarget,
    );
    if (matched) {
      return { id: matched.id, email: matched.email ?? cleanTarget };
    }
    if (data.users.length < perPage) return null;
  }
  return null;
}

async function ensureAuthUserAndMintSession(params: {
  adminClient: SupabaseClient;
  anonClient: SupabaseClient;
  privateClient: SupabaseClient;
  account: CredentialRow;
}): Promise<{ access_token: string; refresh_token: string; authUserId: string }> {
  const { adminClient, anonClient, privateClient, account } = params;
  let authUserId = account.auth_user_id;
  let authEmail =
    account.email?.trim().toLowerCase() || syntheticEmailForAccount(account.login_id_key);

  if (authUserId) {
    const { data: existingAuth } = await adminClient.auth.admin.getUserById(authUserId);
    if (existingAuth?.user?.email) {
      authEmail = existingAuth.user.email;
    } else {
      authUserId = null;
    }
  }

  if (!authUserId) {
    const { data: created, error: createErr } = await adminClient.auth.admin.createUser({
      email: authEmail,
      email_confirm: true,
      user_metadata: {
        display_name: account.display_name,
        login_id: account.login_id,
        account_id: account.account_id,
        role: account.kind,
      },
      app_metadata: {
        role: account.kind,
        account_id: account.account_id,
        preapproved: 'true',
      },
    });

    if (created?.user) {
      authUserId = created.user.id;
    } else {
      // Recover cleanly when the email already exists in `auth.users` (e.g. prior Google/GitHub OAuth user).
      const matched = await findExistingAuthUserByEmail(adminClient, authEmail);
      if (!matched) {
        throw new Error(createErr?.message || 'Không thể khởi tạo phiên Supabase Auth.');
      }
      authUserId = matched.id;
      authEmail = matched.email;
    }

    await privateClient
      .from('account_credentials')
      .update({ auth_user_id: authUserId, updated_at: new Date().toISOString() })
      .eq('account_id', account.account_id);
  }

  // Ensure matching approved row exists in `public.profiles` (without overwriting a 'blocked' profile!).
  const { data: existingProf } = await adminClient
    .from('profiles')
    .select('status')
    .eq('id', authUserId)
    .maybeSingle<{ status?: string | null }>();

  if (existingProf?.status === 'blocked' || existingProf?.status === 'rejected') {
    throw new Error('ACCOUNT_BLOCKED');
  }
  if (existingProf?.status === 'pending') {
    throw new Error('ACCOUNT_PENDING');
  }

  // Preserve strict separation: only homeroom `teacher` gets `profiles.role = 'teacher'` (GVCN).
  // `subject_teacher` stays `'subject_teacher'` (fallback `'editor'` if legacy constraint active).
  const profileRole =
    account.kind === 'teacher'
      ? 'teacher'
      : account.kind === 'subject_teacher'
        ? 'subject_teacher'
        : 'student';
  const upsertRes = await adminClient.from('profiles').upsert(
    {
      id: authUserId,
      email: authEmail,
      display_name: account.display_name,
      role: profileRole,
      status: 'approved',
      student_id: account.kind === 'student' ? account.account_id : null,
    },
    { onConflict: 'id' },
  );
  if (upsertRes.error && profileRole === 'subject_teacher') {
    // Graceful fallback if Shield v3 `subject_teacher` constraint migration hasn't run yet:
    // NEVER elevate subject_teacher to GVCN `teacher`; fall back to `editor`.
    await adminClient.from('profiles').upsert(
      {
        id: authUserId,
        email: authEmail,
        display_name: account.display_name,
        role: 'editor',
        status: 'approved',
        student_id: null,
      },
      { onConflict: 'id' },
    );
  }

  // Mint real signed Supabase JWTs without mutating/sending any password or email.
  const { data: linkData, error: linkErr } = await adminClient.auth.admin.generateLink({
    type: 'magiclink',
    email: authEmail,
  });

  const tokenHash = linkData?.properties?.hashed_token;
  if (linkErr || !tokenHash) {
    throw new Error(linkErr?.message || 'Không thể cấp phiên JWT từ Supabase Auth.');
  }

  const { data: otpData, error: otpErr } = await anonClient.auth.verifyOtp({
    token_hash: tokenHash,
    type: 'magiclink',
  });

  const session = otpData?.session;
  if (otpErr || !session?.access_token || !session?.refresh_token) {
    throw new Error(otpErr?.message || 'Xác thực phiên JWT thất bại.');
  }

  return {
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    authUserId,
  };
}

function buildPublicProfile(row: CredentialRow, authUserId: string) {
  return {
    accountId: row.account_id,
    loginId: row.login_id,
    fullName: row.display_name,
    email: row.email,
    role: row.kind,
    subject: row.subject_name,
    positions: row.positions ?? [],
    customPermissions: row.custom_permissions ?? [],
    authUserId,
  };
}

async function recordFailedInviteProbe(
  adminClient: SupabaseClient,
  privateClient: SupabaseClient,
  identity: ClientIdentity,
  endpointAction: string,
): Promise<{ banned: boolean; bannedUntilMs: number | null; permanent?: boolean }> {
  const inviteLockKey = `invite_ip:${identity.ipHash}`;
  const nowMs = Date.now();
  const prev = await readDbLockout(privateClient, inviteLockKey);
  const nextAttempts = prev.failedAttempts + 1;

  await recordSecurityEvent(privateClient, {
    severity: 'warn',
    eventType: 'teacher_invite_probe_failed',
    endpoint: 'auth-gateway',
    ipHash: identity.ipHash,
    detail: { action: endpointAction, attempts: nextAttempts },
  });

  if (nextAttempts >= INVITE_PROBE_AUTOBAN_THRESHOLD) {
    const q = await quarantineAttacker(adminClient, privateClient, {
      identity,
      endpoint: 'auth-gateway',
      eventType: 'teacher_invite_ip_autobanned',
      reason: `teacher_invite_bruteforce (${nextAttempts} failed probes)`,
      durationMs: AUTH_BRUTEFORCE_IP_COOLDOWN_MS,
      skipHeaderDeviceFpBan: true,
      ipCapTemporary: true,
      detail: { action: endpointAction, attempts: nextAttempts },
    });
    await writeDbLockout(privateClient, inviteLockKey, {
      failedAttempts: nextAttempts,
      lockoutCount: prev.lockoutCount + 1,
      lockedUntilMs: q.bannedUntilMs ?? nowMs + AUTH_BRUTEFORCE_IP_COOLDOWN_MS,
      updatedAtMs: nowMs,
    });
    return { banned: true, bannedUntilMs: q.bannedUntilMs, permanent: q.permanent };
  }

  await writeDbLockout(privateClient, inviteLockKey, {
    failedAttempts: nextAttempts,
    lockoutCount: prev.lockoutCount,
    lockedUntilMs: 0,
    updatedAtMs: nowMs,
  });

  return { banned: false, bannedUntilMs: null };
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
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim() ?? '';
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')?.trim() ?? '';

  if (!supabaseUrl || !serviceRoleKey || !anonKey) {
    return jsonCorsResponse(req, 503, {
      ok: false,
      error: 'auth_gateway_not_configured',
      message: 'Thiếu cấu hình SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY / SUPABASE_ANON_KEY.',
    });
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const privateClient = createClient(supabaseUrl, serviceRoleKey, {
    db: { schema: 'private' },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const anonClient = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const bodyRes = await safeReadJsonBody(req, 32_768);
  if (!bodyRes.ok) {
    return jsonCorsResponse(req, bodyRes.status, { ok: false, error: bodyRes.error });
  }
  const body = bodyRes.body;

  // 1. Check active 4D ban (`ip` + `device` + `fp`) on every incoming auth-gateway request.
  //    Shared classroom Wi-Fi safeguard: device/fingerprint bans ALWAYS block immediately;
  //    IP-only bans allow verified GVCN `teacher` credentials to proceed on `login_by_id`
  //    so one student triggering a school-Wi-Fi IP ban can never lock out the GVCN.
  const identity = await extractClientIdentity(req, body);
  const ipHash = identity.ipHash;

  const deviceOnlyKeys = [identity.deviceBanKey, identity.fpBanKey].filter(
    (k): k is string => Boolean(k),
  );
  const [deviceBan, ipOnlyBan, globalLockdown] = await Promise.all([
    checkActiveBan(privateClient, deviceOnlyKeys),
    checkActiveBan(privateClient, [identity.ipBanKey]),
    checkGlobalLockdown(privateClient),
  ]);

  if (deviceBan.banned) {
    await recordSecurityEvent(privateClient, {
      severity: 'warn',
      eventType: 'auth_gateway_banned_attempt',
      endpoint: 'auth-gateway',
      ipHash,
      detail: {
        banKey: deviceBan.banKey,
        reason: deviceBan.reason,
        permanent: deviceBan.permanent,
        bannedUntilMs: deviceBan.bannedUntilMs,
      },
    });
    await applyTarpitDelay(1_600);
    return jsonCorsResponse(req, 403, {
      ok: false,
      error: 'banned',
      category: 'device_quarantine',
      permanent: deviceBan.permanent,
      bannedUntilMs: deviceBan.bannedUntilMs,
      message: 'Thiết bị này đang bị khóa bảo vệ bởi Pháo đài 10T4.',
    });
  }

  const incomingAction = typeof body.action === 'string' ? body.action.trim() : '';
  if (ipOnlyBan.banned && incomingAction !== 'login_by_id') {
    await recordSecurityEvent(privateClient, {
      severity: 'warn',
      eventType: 'auth_gateway_banned_attempt',
      endpoint: 'auth-gateway',
      ipHash,
      detail: {
        banKey: ipOnlyBan.banKey,
        reason: ipOnlyBan.reason,
        permanent: ipOnlyBan.permanent,
        bannedUntilMs: ipOnlyBan.bannedUntilMs,
      },
    });
    await applyTarpitDelay(1_600);
    return jsonCorsResponse(req, 403, {
      ok: false,
      error: 'banned',
      category: 'intrusion_ban',
      permanent: ipOnlyBan.permanent,
      bannedUntilMs: ipOnlyBan.bannedUntilMs,
      message: 'Địa chỉ mạng đang tạm bị khóa do vi phạm bảo mật.',
    });
  }

  // 1b. Burst rate-limit guard against automated bots & credential stuffers (30 req / 60s per IP)
  const rl = await checkRateLimit(privateClient, `rl:auth:${ipHash}`, 30, 60_000);
  if (!rl.allowed) {
    if (rl.count >= 60) {
      const incidentId = generateIncidentId();
      const q = await quarantineAttacker(adminClient, privateClient, {
        identity,
        endpoint: 'auth-gateway',
        eventType: 'auth_burst_flood_autoban',
        reason: 'Automated burst flood on auth-gateway (>= 60 req/min)',
        durationMs: AUTH_AUTO_IP_COOLDOWN_MS,
        skipHeaderDeviceFpBan: true,
        ipCapTemporary: true,
        detail: { incidentId, count: rl.count },
      });
      await applyTarpitDelay(2_000);
      return jsonCorsResponse(req, 403, {
        ok: false,
        error: 'banned',
        incidentId,
        category: 'intrusion_ban',
        permanent: q.permanent,
        bannedUntilMs: q.bannedUntilMs,
        message: 'Phát hiện gửi yêu cầu tự động quá nhanh. Địa chỉ mạng đang tạm bị khóa bảo vệ.',
      });
    }
    return jsonCorsResponse(
      req,
      429,
      {
        ok: false,
        error: 'rate_limited',
        message: `Thao tác quá nhanh. Vui lòng thử lại sau ${rl.retryAfterSec} giây.`,
      },
      { 'Retry-After': String(rl.retryAfterSec) },
    );
  }

  // 1c. Multi-signal AI Bot, Headless Automation, Exploit Scanner, WAF & Honeypot Detection
  const threat = inspectRequestThreat(req, body);
  if (threat.shouldBan) {
    const incidentId = generateIncidentId();
    const q = await quarantineAttacker(adminClient, privateClient, {
      identity,
      endpoint: 'auth-gateway',
      eventType: `blocked_${threat.category}`,
      reason: `Shield v3 (${threat.category}): ${threat.reasons.join(', ')}`,
      durationMs: AUTH_AUTO_IP_COOLDOWN_MS,
      skipHeaderDeviceFpBan: true,
      ipCapTemporary: true,
      detail: {
        incidentId,
        category: threat.category,
        reasons: threat.reasons,
        userAgent: threat.userAgent,
      },
    });
    await applyTarpitDelay(2_200);
    return jsonCorsResponse(req, 403, {
      ok: false,
      error: 'banned',
      incidentId,
      category: threat.category,
      permanent: q.permanent,
      bannedUntilMs: q.bannedUntilMs,
      message: 'Phát hiện công cụ tự động / AI bot hoặc mã độc. Địa chỉ mạng đang tạm bị khóa bảo vệ.',
    });
  }

  const action = typeof body.action === 'string' ? body.action.trim() : '';

  /* ---------- Action 1: verify_teacher_invite ---------- */
  if (action === 'verify_teacher_invite') {
    if (globalLockdown.active) {
      return jsonCorsResponse(req, 403, {
        ok: false,
        error: 'global_lockdown',
        category: 'global_lockdown',
        message: globalLockdown.reason || 'Hệ thống đang trong chế độ Phong tỏa Khẩn cấp.',
      });
    }
    // Action 1: verify_teacher_invite supports optional `consume: true` for atomic 1-use enforcement
    const code = typeof body.code === 'string' ? body.code : '';
    const shouldConsume = body.consume === true;
    const res = await checkTeacherInvite(privateClient, code, shouldConsume);
    if (!res.ok) {
      const probe = await recordFailedInviteProbe(
        adminClient,
        privateClient,
        identity,
        'verify_teacher_invite',
      );
      if (probe.banned) {
        return jsonCorsResponse(req, 403, {
          ok: false,
          error: 'banned',
          category: 'device_quarantine',
          permanent: probe.permanent,
          bannedUntilMs: probe.bannedUntilMs,
          reason: 'Phát hiện dò mã mời giáo viên. Thiết bị truy cập đã bị khóa bảo vệ.',
        });
      }
      return jsonCorsResponse(req, 200, { ok: false, reason: res.reason });
    }
    await clearDbLockout(privateClient, `invite_ip:${ipHash}`);
    return jsonCorsResponse(req, 200, { ok: true, role: res.role });
  }

  /* ---------- Action 2: login_by_id ---------- */
  if (action === 'login_by_id') {
    const rawLoginId = typeof body.loginId === 'string' ? body.loginId.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (!rawLoginId || !password) {
      return jsonCorsResponse(req, 400, {
        ok: false,
        error: 'missing_credentials',
        message: 'Vui lòng nhập đầy đủ Mã ID / Email và mật khẩu.',
      });
    }

    const isEmailLookup = rawLoginId.includes('@');
    const lookupKey = isEmailLookup ? normalizeEmail(rawLoginId) : normalizeLoginId(rawLoginId);
    const loginLockKey = `login:${await sha256Hex(`${ipHash}:${lookupKey}`)}`;
    const ipLoginLockKey = `login_ip:${ipHash}`;
    const nowMs = Date.now();

    const [lockState, ipLoginState] = await Promise.all([
      readDbLockout(privateClient, loginLockKey),
      readDbLockout(privateClient, ipLoginLockKey),
    ]);

    const activeLockUntil = Math.max(
      lockState.lockedUntilMs > nowMs ? lockState.lockedUntilMs : 0,
      ipLoginState.lockedUntilMs > nowMs ? ipLoginState.lockedUntilMs : 0,
    );

    if (activeLockUntil > nowMs) {
      const retrySec = Math.max(1, Math.ceil((activeLockUntil - nowMs) / 1000));
      return jsonCorsResponse(
        req,
        429,
        {
          ok: false,
          error: 'locked',
          lockedUntilMs: activeLockUntil,
          message: `Bạn đã nhập sai quá nhiều lần. Vui lòng thử lại sau ${retrySec} giây.`,
        },
        { 'Retry-After': String(retrySec) },
      );
    }

    const query = privateClient
      .from('account_credentials')
      .select(
        'account_id, kind, login_id, login_id_key, email, email_key, auth_user_id, password_hash, display_name, subject_name, positions, custom_permissions',
      );
    const { data: account, error: lookupErr } = isEmailLookup
      ? await query.eq('email_key', lookupKey).maybeSingle<CredentialRow>()
      : await query.eq('login_id_key', lookupKey).maybeSingle<CredentialRow>();

    if (lookupErr) {
      return jsonCorsResponse(req, 503, {
        ok: false,
        error: 'credentials_store_unavailable',
        message: 'Không thể kết nối kho xác thực bảo mật.',
      });
    }

    // Constant-time anti-enumeration: run dummy PBKDF2 when account does not exist
    // so attackers cannot distinguish valid vs invalid IDs by response latency.
    const verify = account
      ? await verifyPasswordHash(password, account.password_hash)
      : (await derivePbkdf2Sha256Hex(password, 'c10t4-dummy-timing-salt', 100_000),
        { ok: false, needsRehash: false });

    if (!account || !verify.ok) {
      const baseAttempts =
        lockState.lockedUntilMs > 0 && lockState.lockedUntilMs <= nowMs
          ? 0
          : lockState.failedAttempts;
      const nextAttempts = baseAttempts + 1;
      const nextIpTotal = ipLoginState.failedAttempts + 1;

      await recordSecurityEvent(privateClient, {
        severity: 'warn',
        eventType: 'login_failed',
        endpoint: 'auth-gateway',
        ipHash,
        loginId: lookupKey,
        detail: { attempts: nextAttempts, ipTotalFailures: nextIpTotal },
      });

      // Temporary spoof-safe IP cooldown on >= 10 cumulative login failures (never bans headers / never permanent)
      if (nextIpTotal >= LOGIN_IP_AUTOBAN_THRESHOLD) {
        const incidentId = generateIncidentId();
        const q = await quarantineAttacker(adminClient, privateClient, {
          identity,
          endpoint: 'auth-gateway',
          eventType: 'login_ip_autobanned',
          reason: `login_bruteforce (${nextIpTotal} failed attempts)`,
          durationMs: AUTH_BRUTEFORCE_IP_COOLDOWN_MS,
          skipHeaderDeviceFpBan: true,
          ipCapTemporary: true,
          detail: { incidentId, loginId: lookupKey, ipTotalFailures: nextIpTotal },
        });
        await writeDbLockout(privateClient, ipLoginLockKey, {
          failedAttempts: nextIpTotal,
          lockoutCount: ipLoginState.lockoutCount + 1,
          lockedUntilMs: q.bannedUntilMs ?? nowMs + AUTH_BRUTEFORCE_IP_COOLDOWN_MS,
          updatedAtMs: nowMs,
        });
        return jsonCorsResponse(req, 403, {
          ok: false,
          error: 'banned',
          incidentId,
          category: 'intrusion_ban',
          permanent: q.permanent,
          bannedUntilMs: q.bannedUntilMs,
          message: 'Phát hiện đăng nhập sai liên tục. Địa chỉ mạng đang tạm bị khóa bảo vệ.',
        });
      }

      await writeDbLockout(privateClient, ipLoginLockKey, {
        failedAttempts: nextIpTotal,
        lockoutCount: ipLoginState.lockoutCount,
        lockedUntilMs: 0,
        updatedAtMs: nowMs,
      });

      if (nextAttempts >= LOGIN_MAX_ATTEMPTS) {
        const idx = Math.min(lockState.lockoutCount, LOGIN_BACKOFF_MS.length - 1);
        const lockedUntilMs = nowMs + LOGIN_BACKOFF_MS[idx];
        await Promise.all([
          writeDbLockout(privateClient, loginLockKey, {
            failedAttempts: nextAttempts,
            lockoutCount: lockState.lockoutCount + 1,
            lockedUntilMs,
            updatedAtMs: nowMs,
          }),
          recordSecurityEvent(privateClient, {
            severity: 'critical',
            eventType: 'login_lockout',
            endpoint: 'auth-gateway',
            ipHash,
            loginId: lookupKey,
            detail: { attempts: nextAttempts, lockedUntilMs },
          }),
        ]);
        return jsonCorsResponse(req, 401, {
          ok: false,
          error: 'invalid_credentials',
          attemptsRemaining: 0,
          lockedUntilMs,
          message: 'Sai Mã ID hoặc mật khẩu. Tài khoản tạm khóa để bảo vệ an toàn.',
        });
      }

      await writeDbLockout(privateClient, loginLockKey, {
        failedAttempts: nextAttempts,
        lockoutCount: lockState.lockoutCount,
        lockedUntilMs: 0,
        updatedAtMs: nowMs,
      });
      return jsonCorsResponse(req, 401, {
        ok: false,
        error: 'invalid_credentials',
        attemptsRemaining: Math.max(0, LOGIN_MAX_ATTEMPTS - nextAttempts),
        message: 'Mã ID / Email hoặc mật khẩu chưa chính xác.',
      });
    }

    // Shared classroom Wi-Fi safeguard: if the IP was banned, only verified GVCN `teacher`
    // logins (from an unbanned device) can bypass for emergency admin recovery.
    if (ipOnlyBan.banned && account.kind !== 'teacher') {
      await applyTarpitDelay(1_600);
      return jsonCorsResponse(req, 403, {
        ok: false,
        error: 'banned',
        category: 'intrusion_ban',
        permanent: ipOnlyBan.permanent,
        bannedUntilMs: ipOnlyBan.bannedUntilMs,
        message: 'Địa chỉ mạng đang tạm bị khóa do vi phạm bảo mật.',
      });
    }

    // During Global Emergency Lockdown, ONLY verified GVCN homeroom teachers may sign in!
    if (globalLockdown.active && account.kind !== 'teacher') {
      return jsonCorsResponse(req, 403, {
        ok: false,
        error: 'global_lockdown',
        category: 'global_lockdown',
        message:
          globalLockdown.reason ||
          'GVCN đang bật chế độ Phong tỏa Khẩn cấp toàn hệ thống. Chỉ GVCN mới có thể đăng nhập.',
      });
    }

    // Check active user ban & `public.profiles.status === 'blocked'` BEFORE minting session!
    if (account.auth_user_id) {
      const [userBan, profRes] = await Promise.all([
        checkActiveBan(privateClient, [`user:${account.auth_user_id}`]),
        adminClient
          .from('profiles')
          .select('status')
          .eq('id', account.auth_user_id)
          .maybeSingle<{ status?: string | null }>(),
      ]);

      if (profRes.data?.status === 'pending') {
        return jsonCorsResponse(req, 403, {
          ok: false,
          error: 'account_pending',
          message: 'Tài khoản của bạn đang chờ GVCN duyệt trước khi truy cập lớp.',
        });
      }

      if (
        userBan.banned ||
        profRes.data?.status === 'blocked' ||
        profRes.data?.status === 'rejected'
      ) {
        await recordSecurityEvent(privateClient, {
          severity: 'critical',
          eventType: 'blocked_account_login_attempt',
          endpoint: 'auth-gateway',
          ipHash,
          userId: account.auth_user_id,
          loginId: account.login_id,
          detail: {
            profileStatus: profRes.data?.status ?? null,
            userBanned: userBan.banned,
          },
        });
        return jsonCorsResponse(req, 403, {
          ok: false,
          error: 'account_blocked',
          message: 'Tài khoản đã bị khóa do vi phạm bảo mật.',
        });
      }
    }

    // Success -> clear lockouts & transparently upgrade legacy SHA-256 hashes to PBKDF2-SHA256!
    await Promise.all([
      clearDbLockout(privateClient, loginLockKey),
      clearDbLockout(privateClient, ipLoginLockKey),
    ]);

    if (verify.needsRehash) {
      try {
        const upgradedHash = await hashPasswordV2(password);
        await privateClient
          .from('account_credentials')
          .update({ password_hash: upgradedHash, updated_at: new Date().toISOString() })
          .eq('account_id', account.account_id);
      } catch {
        // Non-fatal: login still succeeds and retries upgrade on next sign-in.
      }
    }

    try {
      const minted = await ensureAuthUserAndMintSession({
        adminClient,
        anonClient,
        privateClient,
        account,
      });

      await upsertSecurityDevice(privateClient, {
        identity,
        userId: minted.authUserId,
        loginId: account.login_id,
        displayName: account.display_name,
      });

      return jsonCorsResponse(req, 200, {
        ok: true,
        access_token: minted.access_token,
        refresh_token: minted.refresh_token,
        role: account.kind,
        profile: buildPublicProfile(account, minted.authUserId),
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'ACCOUNT_PENDING') {
        return jsonCorsResponse(req, 403, {
          ok: false,
          error: 'account_pending',
          message: 'Tài khoản của bạn đang chờ GVCN duyệt trước khi truy cập lớp.',
        });
      }
      if (err instanceof Error && err.message === 'ACCOUNT_BLOCKED') {
        await recordSecurityEvent(privateClient, {
          severity: 'critical',
          eventType: 'blocked_account_login_attempt',
          endpoint: 'auth-gateway',
          ipHash,
          userId: account.auth_user_id,
          loginId: account.login_id,
        });
        return jsonCorsResponse(req, 403, {
          ok: false,
          error: 'account_blocked',
          message: 'Tài khoản đã bị khóa do vi phạm bảo mật.',
        });
      }
      return jsonCorsResponse(req, 500, {
        ok: false,
        error: 'session_mint_failed',
        message: err instanceof Error ? err.message : 'Không thể tạo phiên đăng nhập.',
      });
    }
  }

  /* ---------- Action 3: register ---------- */
  if (action === 'register') {
    if (globalLockdown.active) {
      return jsonCorsResponse(req, 403, {
        ok: false,
        error: 'global_lockdown',
        category: 'global_lockdown',
        message:
          globalLockdown.reason ||
          'Hệ thống đang trong chế độ Phong tỏa Khẩn cấp. Tạm dừng đăng ký tài khoản mới.',
      });
    }

    // Persistent DB sliding-window rate-limit (>= 5 registrations / 15min per IP -> 4D quarantine!)
    const regLockKey = `reg_ip:${ipHash}`;
    const nowMs = Date.now();
    const regState = await readDbLockout(privateClient, regLockKey);
    const inCurrentWindow =
      regState.updatedAtMs > 0 && nowMs - regState.updatedAtMs < REGISTER_WINDOW_MS;
    const windowCount = inCurrentWindow ? regState.failedAttempts : 0;

    if (windowCount >= REGISTER_MAX_PER_WINDOW) {
      const incidentId = generateIncidentId();
      const q = await quarantineAttacker(adminClient, privateClient, {
        identity,
        endpoint: 'auth-gateway',
        eventType: 'register_ip_autobanned',
        reason: `register_flood (${windowCount} registrations in 15min)`,
        durationMs: AUTH_AUTO_IP_COOLDOWN_MS,
        skipHeaderDeviceFpBan: true,
        ipCapTemporary: true,
        detail: { incidentId, windowCount },
      });
      return jsonCorsResponse(req, 403, {
        ok: false,
        error: 'banned',
        incidentId,
        category: 'intrusion_ban',
        permanent: q.permanent,
        bannedUntilMs: q.bannedUntilMs,
        message: 'Đăng ký quá nhiều tài khoản liên tục. Địa chỉ mạng đang tạm bị khóa bảo vệ.',
      });
    }

    const role = body.role;
    const rawLoginId = typeof body.loginId === 'string' ? body.loginId : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
    const rawEmail = typeof body.email === 'string' ? body.email.trim() : '';
    const teacherInviteCode =
      typeof body.teacherInviteCode === 'string' ? body.teacherInviteCode : '';

    if (role !== 'student' && role !== 'teacher') {
      return jsonCorsResponse(req, 400, { ok: false, error: 'invalid_role' });
    }

    const loginId = normalizeLoginId(rawLoginId);
    if (!LOGIN_ID_REGEX.test(loginId)) {
      return jsonCorsResponse(req, 400, {
        ok: false,
        error: 'invalid_login_id',
        message: 'Mã ID chỉ được gồm chữ không dấu, số, dấu "-" hoặc "_" (tối đa 24 ký tự).',
      });
    }

    if (fullName.length < 2 || fullName.length > 100) {
      return jsonCorsResponse(req, 400, {
        ok: false,
        error: 'invalid_full_name',
        message: 'Vui lòng nhập họ tên đầy đủ (2–100 ký tự).',
      });
    }

    if (password.length < MIN_REGISTER_PASSWORD_LENGTH || password.length > 128) {
      return jsonCorsResponse(req, 400, {
        ok: false,
        error: 'weak_password',
        message: `Mật khẩu phải có ít nhất ${MIN_REGISTER_PASSWORD_LENGTH} ký tự.`,
      });
    }

    const cleanEmail = rawEmail ? normalizeEmail(rawEmail) : null;
    if (cleanEmail && !EMAIL_REGEX.test(cleanEmail)) {
      return jsonCorsResponse(req, 400, {
        ok: false,
        error: 'invalid_email',
        message: 'Địa chỉ email không đúng định dạng.',
      });
    }

    // Check uniqueness BEFORE consuming a teacher invite code
    const { data: existingId } = await privateClient
      .from('account_credentials')
      .select('account_id')
      .eq('login_id_key', loginId)
      .maybeSingle<{ account_id: string }>();

    if (existingId) {
      return jsonCorsResponse(req, 409, {
        ok: false,
        error: 'login_id_taken',
        message: `Mã ID "${loginId}" đã được đăng ký. Vui lòng chọn Mã ID khác.`,
      });
    }

    if (cleanEmail) {
      const { data: existingEmail } = await privateClient
        .from('account_credentials')
        .select('account_id')
        .eq('email_key', cleanEmail)
        .maybeSingle<{ account_id: string }>();

      if (existingEmail) {
        return jsonCorsResponse(req, 409, {
          ok: false,
          error: 'email_taken',
          message: 'Địa chỉ email này đã được sử dụng cho tài khoản khác.',
        });
      }

      const existingAuthEmail = await findExistingAuthUserByEmail(adminClient, cleanEmail);
      if (existingAuthEmail) {
        return jsonCorsResponse(req, 409, {
          ok: false,
          error: 'email_taken',
          message: 'Địa chỉ email này đã được đăng ký trước đó. Hãy đăng nhập hoặc dùng email khác.',
        });
      }
    }

    // Teacher registration MUST present a valid server-side invite code
    let assignedKind: 'student' | 'teacher' | 'subject_teacher' = 'student';
    if (role === 'teacher') {
      const inviteRes = await checkTeacherInvite(privateClient, teacherInviteCode, true);
      if (!inviteRes.ok) {
        const probe = await recordFailedInviteProbe(
          adminClient,
          privateClient,
          identity,
          'register_teacher',
        );
        if (probe.banned) {
          return jsonCorsResponse(req, 403, {
            ok: false,
            error: 'banned',
            category: 'device_quarantine',
            permanent: probe.permanent,
            bannedUntilMs: probe.bannedUntilMs,
            message: 'Phát hiện dò mã mời giáo viên. Thiết bị truy cập đã bị khóa bảo vệ.',
          });
        }
        return jsonCorsResponse(req, 403, {
          ok: false,
          error: 'invalid_teacher_invite',
          message: inviteRes.reason || 'Mã mời giáo viên không hợp lệ.',
        });
      }
      assignedKind = inviteRes.role ?? 'teacher';
    }

    const nowIso = new Date().toISOString();
    const accountId = `${assignedKind === 'student' ? 'stu' : 'tch'}_${crypto.randomUUID().slice(0, 12)}`;
    const passwordHash = await hashPasswordV2(password);
    const authEmail = cleanEmail || syntheticEmailForAccount(loginId);

    const openStudentReg = Deno.env.get('ALLOW_OPEN_STUDENT_REGISTRATION')?.trim() === '1';
    const requiresGvcnApproval = assignedKind === 'student' && !openStudentReg;

    const { data: createdAuth, error: createAuthErr } = await adminClient.auth.admin.createUser({
      email: authEmail,
      email_confirm: true,
      user_metadata: {
        display_name: fullName,
        login_id: loginId,
        account_id: accountId,
        role: assignedKind,
      },
      app_metadata: {
        role: assignedKind,
        account_id: accountId,
        ...(requiresGvcnApproval ? {} : { preapproved: 'true' }),
      },
    });

    if (createAuthErr || !createdAuth?.user) {
      if (cleanEmail && isEmailAlreadyRegisteredError(createAuthErr)) {
        return jsonCorsResponse(req, 409, {
          ok: false,
          error: 'email_taken',
          message: 'Địa chỉ email này đã được sử dụng cho tài khoản khác.',
        });
      }
      return jsonCorsResponse(req, 500, {
        ok: false,
        error: 'auth_create_failed',
        message: createAuthErr?.message || 'Không thể tạo tài khoản Supabase Auth.',
      });
    }

    const newRow: CredentialRow = {
      account_id: accountId,
      kind: assignedKind,
      login_id: loginId,
      login_id_key: loginId,
      email: cleanEmail,
      email_key: cleanEmail,
      auth_user_id: createdAuth.user.id,
      password_hash: passwordHash,
      display_name: fullName,
      subject_name: null,
      positions: [],
      custom_permissions: [],
    };

    const { error: insertErr } = await privateClient.from('account_credentials').insert({
      ...newRow,
      created_at: nowIso,
      updated_at: nowIso,
    });

    if (insertErr) {
      // Roll back Auth user so no orphan remains on DB conflict/error.
      await adminClient.auth.admin.deleteUser(createdAuth.user.id).catch(() => {});
      return jsonCorsResponse(req, 409, {
        ok: false,
        error: 'register_insert_failed',
        message: 'Không thể lưu tài khoản (có thể Mã ID hoặc Email vừa được đăng ký).',
      });
    }

    // Track IP registration count in 15-min sliding window + audit log
    await Promise.all([
      writeDbLockout(privateClient, regLockKey, {
        failedAttempts: windowCount + 1,
        lockoutCount: regState.lockoutCount,
        lockedUntilMs: 0,
        updatedAtMs: inCurrentWindow ? regState.updatedAtMs : nowMs,
      }),
      recordSecurityEvent(privateClient, {
        severity: 'info',
        eventType: 'account_registered',
        endpoint: 'auth-gateway',
        ipHash,
        userId: createdAuth.user.id,
        loginId,
        detail: { role: assignedKind },
      }),
    ]);

    // Foundational registration gate: self-registered students wait in `pending` for GVCN
    // approval (cannot access `class_state`/`class_photos`/`drive-proxy`) unless open registration
    // is explicitly enabled via `ALLOW_OPEN_STUDENT_REGISTRATION=1`.
    if (requiresGvcnApproval) {
      await adminClient.from('profiles').upsert(
        {
          id: createdAuth.user.id,
          email: authEmail,
          display_name: fullName,
          role: 'student',
          status: 'pending',
          student_id: accountId,
        },
        { onConflict: 'id' },
      );

      return jsonCorsResponse(req, 202, {
        ok: true,
        pendingApproval: true,
        role: newRow.kind,
        profile: buildPublicProfile(newRow, createdAuth.user.id),
        message: 'Đăng ký thành công! Tài khoản đang chờ GVCN duyệt trước khi vào lớp.',
      });
    }

    try {
      const minted = await ensureAuthUserAndMintSession({
        adminClient,
        anonClient,
        privateClient,
        account: newRow,
      });

      await upsertSecurityDevice(privateClient, {
        identity,
        userId: minted.authUserId,
        loginId,
        displayName: fullName,
      });

      return jsonCorsResponse(req, 201, {
        ok: true,
        access_token: minted.access_token,
        refresh_token: minted.refresh_token,
        role: newRow.kind,
        profile: buildPublicProfile(newRow, minted.authUserId),
      });
    } catch (err) {
      return jsonCorsResponse(req, 500, {
        ok: false,
        error: 'session_mint_failed',
        message:
          err instanceof Error
            ? err.message
            : 'Đăng ký thành công nhưng chưa tạo được phiên JWT.',
      });
    }
  }

  return jsonCorsResponse(req, 400, {
    ok: false,
    error: 'unknown_action',
    message: 'Action phải là verify_teacher_invite, login_by_id hoặc register.',
  });
});
