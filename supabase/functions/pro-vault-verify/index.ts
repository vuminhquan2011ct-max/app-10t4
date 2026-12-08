/**
 * Supabase Edge Function: `pro-vault-verify` (Shield v3 Fortress Server-Side Pro Vault).
 *
 * Security model:
 * - Reads `PRO_VAULT_PASSWORD_HASH` & `PRO_VAULT_PIN_HASH` strictly from `Deno.env.get(...)`
 *   (ZERO hardcoded secrets or digests in source).
 * - Checks 4-dimensional bans (`ip`, `device`, `fp`, optional `user`) & Global Emergency
 *   Lockdown before processing.
 * - Enforces 2-tier independent DB lockouts (`private.security_lockouts`):
 *   (a) Pure IP + Device lockout (`pro_ip:<ipHash>` & `pro_dev:<deviceHash>`); 5 failures ->
 *       escalating cooldown `20s -> 60s -> 180s -> 600s`; `>= 8` failures -> full 4D
 *       device + fingerprint + IP (+ authenticated user account!) quarantine!
 *   (b) Global lockout `global:pro-vault` (`>= 15` failures across all IPs -> 5-min global cooldown).
 * - Issues a short-lived HMAC-SHA256 signed server Vault Session Token (`vaultToken`, 30m TTL)
 *   bound to `deviceHash` + `userId` on successful unlock.
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

import {
  handleCorsPreflight,
  jsonCorsResponse,
  rejectDisallowedOrigin,
} from '../_shared/cors.ts';
import { verifyProVaultSecret } from '../_shared/crypto.ts';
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
  signProVaultToken,
  upsertSecurityDevice,
  writeDbLockout,
} from '../_shared/security-defense.ts';

const IP_LOCKOUT_THRESHOLD = 5;
const IP_AUTOBAN_THRESHOLD = 8;
const IP_COOLDOWN_LADDER_MS = [20_000, 60_000, 180_000, 600_000] as const;

const GLOBAL_LOCK_KEY = 'global:pro-vault';
const GLOBAL_FAILURE_THRESHOLD = 15;
const GLOBAL_COOLDOWN_MS = 5 * 60 * 1000;
const GLOBAL_WINDOW_MS = 15 * 60 * 1000;

function extractBearerToken(req: Request): string | null {
  const header = req.headers.get('authorization')?.trim() ?? '';
  if (!header.toLowerCase().startsWith('bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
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

  const adminClient =
    supabaseUrl && serviceRoleKey
      ? createClient(supabaseUrl, serviceRoleKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        })
      : null;
  const privateClient =
    supabaseUrl && serviceRoleKey
      ? createClient(supabaseUrl, serviceRoleKey, {
          db: { schema: 'private' },
          auth: { persistSession: false, autoRefreshToken: false },
        })
      : null;

  const bodyRes = await safeReadJsonBody(req, 16_384);
  if (!bodyRes.ok) {
    return jsonCorsResponse(req, bodyRes.status, { ok: false, error: bodyRes.error });
  }
  const body = bodyRes.body;

  const identity = await extractClientIdentity(req, body);

  // Require an authenticated, approved Supabase user JWT (blocks unauthenticated Global Lockout DoS).
  let callerUserId: string | null = null;
  let callerStatus: string | null = null;
  let callerIsTeacher = false;
  const token = extractBearerToken(req);

  if (!supabaseUrl || !supabaseAnonKey || !adminClient || !privateClient) {
    return jsonCorsResponse(req, 503, {
      ok: false,
      error: 'pro_vault_not_configured',
      message: 'Máy chủ bảo mật chưa sẵn sàng.',
    });
  }

  if (!token || token === supabaseAnonKey) {
    return jsonCorsResponse(req, 401, {
      ok: false,
      error: 'unauthorized',
      message: 'Vui lòng đăng nhập tài khoản lớp trước khi xác thực Gói Pro.',
    });
  }

  try {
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
    callerUserId = userData.user.id;
    const { data: prof } = await adminClient
      .from('profiles')
      .select('role, status')
      .eq('id', callerUserId)
      .maybeSingle<{ role?: string | null; status?: string | null }>();
    callerStatus = prof?.status ?? null;
    callerIsTeacher = prof?.role === 'teacher' && prof?.status === 'approved';
  } catch {
    return jsonCorsResponse(req, 401, {
      ok: false,
      error: 'invalid_token',
      message: 'Không thể xác thực phiên đăng nhập.',
    });
  }

  const allBanKeys = [...identity.banKeys, `user:${callerUserId}`];

  // 1. Always enforce explicit `user:<uid>` ban (even for GVCN accounts) & profile approval status
  const explicitUserBan = await checkActiveBan(privateClient, [`user:${callerUserId}`]);
  if (explicitUserBan.banned) {
    await applyTarpitDelay(1_600);
    return jsonCorsResponse(req, 403, {
      ok: false,
      error: 'banned',
      category: 'intrusion_ban',
      permanent: explicitUserBan.permanent,
      bannedUntilMs: explicitUserBan.bannedUntilMs,
      message: 'Tài khoản này đang bị khóa do vi phạm bảo mật.',
    });
  }

  if (callerStatus === 'blocked' || callerStatus === 'rejected') {
    return jsonCorsResponse(req, 403, {
      ok: false,
      error: 'account_blocked',
      message: 'Tài khoản đã bị khóa do vi phạm bảo mật.',
    });
  }

  if (callerStatus !== 'approved') {
    return jsonCorsResponse(req, 403, {
      ok: false,
      error: 'account_pending',
      message: 'Tài khoản đang chờ GVCN duyệt trước khi mở khóa Gói Pro.',
    });
  }

  if (!callerIsTeacher) {
    const [activeBan, lockdown] = await Promise.all([
      checkActiveBan(privateClient, allBanKeys),
      checkGlobalLockdown(privateClient),
    ]);

    if (activeBan.banned) {
      await recordSecurityEvent(privateClient, {
        severity: 'warn',
        eventType: 'pro_vault_banned_attempt',
        endpoint: 'pro-vault-verify',
        ipHash: identity.ipHash,
        userId: callerUserId,
        detail: {
          banKey: activeBan.banKey,
          reason: activeBan.reason,
          permanent: activeBan.permanent,
          bannedUntilMs: activeBan.bannedUntilMs,
        },
      });
      await applyTarpitDelay(1_600);
      return jsonCorsResponse(req, 403, {
        ok: false,
        error: 'banned',
        category: activeBan.banKey.startsWith('device:') || activeBan.banKey.startsWith('fp:')
          ? 'device_quarantine'
          : 'intrusion_ban',
        permanent: activeBan.permanent,
        bannedUntilMs: activeBan.bannedUntilMs,
        message: 'Thiết bị hoặc địa chỉ truy cập đang bị khóa do vi phạm bảo mật.',
      });
    }

    if (lockdown.active) {
      return jsonCorsResponse(req, 403, {
        ok: false,
        error: 'global_lockdown',
        category: 'global_lockdown',
        message: lockdown.reason || 'Hệ thống đang trong chế độ Phong tỏa Khẩn cấp.',
      });
    }
  }

  // 1b. Burst rate-limit guard on Pro Vault (20 req / 60s per user, 60 req / 60s per IP)
  const [userRl, ipRl] = await Promise.all([
    checkRateLimit(privateClient, `rl:provault:u:${callerUserId}`, 20, 60_000),
    checkRateLimit(privateClient, `rl:provault:ip:${identity.ipHash}`, 60, 60_000),
  ]);
  if (!userRl.allowed || !ipRl.allowed) {
    if ((userRl.count >= 40 || ipRl.count >= 120) && !callerIsTeacher) {
      const incidentId = generateIncidentId();
      const q = await quarantineAttacker(adminClient, privateClient, {
        identity,
        userId: callerUserId,
        userJwt: token,
        endpoint: 'pro-vault-verify',
        eventType: 'pro_vault_burst_autoban',
        reason: 'Automated brute-force burst on pro-vault-verify (>= 40 req/min)',
        durationMs: 15 * 60 * 1000,
        skipHeaderDeviceFpBan: true,
        ipCapTemporary: true,
        detail: { incidentId, userCount: userRl.count, ipCount: ipRl.count },
      });
      await applyTarpitDelay(2_000);
      return jsonCorsResponse(req, 403, {
        ok: false,
        error: 'banned',
        incidentId,
        category: 'device_quarantine',
        permanent: q.permanent,
        bannedUntilMs: q.bannedUntilMs,
        message: 'Phát hiện dò mã Pro Vault tự động. Toàn bộ thiết bị đã bị khóa bảo vệ.',
      });
    }
    const retryAfterSec = Math.max(
      userRl.allowed ? 0 : userRl.retryAfterSec,
      ipRl.allowed ? 0 : ipRl.retryAfterSec,
      1,
    );
    return jsonCorsResponse(
      req,
      429,
      {
        ok: false,
        error: 'rate_limited',
        message: `Thao tác quá nhanh. Vui lòng thử lại sau ${retryAfterSec} giây.`,
      },
      { 'Retry-After': String(retryAfterSec) },
    );
  }

  // 1c. Multi-signal AI Bot, Headless Automation, Exploit Scanner, WAF & Honeypot Detection
  const threat = inspectRequestThreat(req, body);
  if (threat.shouldBan && !callerIsTeacher) {
    const incidentId = generateIncidentId();
    const q = await quarantineAttacker(adminClient, privateClient, {
      identity,
      userId: callerUserId,
      userJwt: token,
      endpoint: 'pro-vault-verify',
      eventType: `blocked_${threat.category}`,
      reason: `Shield v3 (${threat.category}) on pro-vault: ${threat.reasons.join(', ')}`,
      durationMs: 15 * 60 * 1000,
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
      message: 'Phát hiện công cụ tự động / AI bot tại Gói Pro. Thiết bị đã bị khóa bảo vệ.',
    });
  }

  const mode = body.mode;
  const secret = typeof body.secret === 'string' ? body.secret : '';

  if (mode !== 'password' && mode !== 'pin') {
    return jsonCorsResponse(req, 400, { ok: false, error: 'invalid_mode' });
  }
  if (!secret || secret.length > 256) {
    return jsonCorsResponse(req, 400, { ok: false, error: 'invalid_secret_format' });
  }
  if (mode === 'pin' && !/^\d{7}$/.test(secret.trim())) {
    return jsonCorsResponse(req, 400, { ok: false, error: 'invalid_pin_format' });
  }

  const expectedHash =
    mode === 'pin'
      ? Deno.env.get('PRO_VAULT_PIN_HASH')?.trim() ?? ''
      : Deno.env.get('PRO_VAULT_PASSWORD_HASH')?.trim() ?? '';
  const vaultSigningSecret = Deno.env.get('PRO_VAULT_SIGNING_SECRET')?.trim() ?? '';

  if (!expectedHash || vaultSigningSecret.length < 16) {
    return jsonCorsResponse(req, 503, {
      ok: false,
      error: 'pro_vault_not_configured',
      message:
        'Server chưa cấu hình đầy đủ PRO_VAULT_PASSWORD_HASH / PRO_VAULT_PIN_HASH / PRO_VAULT_SIGNING_SECRET.',
    });
  }

  // 2. Enforce independent DB lockout across IP, Device, and Global Pro Vault.
  //    Verified GVCN (`callerIsTeacher`) is strictly EXEMPT from `GLOBAL_LOCK_KEY`
  //    so external attackers or students can never DoS-lock GVCN out of Pro Vault.
  const ipLockKey = `pro_ip:${identity.ipHash}`;
  const devLockKey = identity.deviceHash ? `pro_dev:${identity.deviceHash}` : null;
  const nowMs = Date.now();
  const [ipLock, devLock, globalLock] = await Promise.all([
    readDbLockout(privateClient, ipLockKey),
    devLockKey ? readDbLockout(privateClient, devLockKey) : Promise.resolve(null),
    callerIsTeacher ? Promise.resolve(null) : readDbLockout(privateClient, GLOBAL_LOCK_KEY),
  ]);

  const activeLockedUntil = Math.max(
    ipLock.lockedUntilMs > nowMs ? ipLock.lockedUntilMs : 0,
    devLock && devLock.lockedUntilMs > nowMs ? devLock.lockedUntilMs : 0,
    !callerIsTeacher && globalLock && globalLock.lockedUntilMs > nowMs
      ? globalLock.lockedUntilMs
      : 0,
  );

  if (activeLockedUntil > nowMs) {
    const retryAfterSec = Math.max(1, Math.ceil((activeLockedUntil - nowMs) / 1000));
    return jsonCorsResponse(
      req,
      429,
      {
        ok: false,
        error: 'locked',
        lockedUntilMs: activeLockedUntil,
      },
      { 'Retry-After': String(retryAfterSec) },
    );
  }

  // 3. Constant-time PBKDF2-SHA256 verification
  const normalizedSecret = mode === 'pin' ? secret.trim() : secret;
  const matched = await verifyProVaultSecret(mode, normalizedSecret, expectedHash);

  if (matched) {
    const signed = await signProVaultToken({
      mode,
      deviceHash: identity.deviceHash,
      userId: callerUserId,
    });
    await Promise.all([
      clearDbLockout(privateClient, ipLockKey),
      devLockKey ? clearDbLockout(privateClient, devLockKey) : Promise.resolve(),
      upsertSecurityDevice(privateClient, { identity, userId: callerUserId }),
      recordSecurityEvent(privateClient, {
        severity: 'info',
        eventType: 'pro_vault_unlocked',
        endpoint: 'pro-vault-verify',
        ipHash: identity.ipHash,
        userId: callerUserId,
        detail: { mode, deviceHashPrefix: identity.deviceHash?.slice(0, 12) ?? null },
      }),
    ]);
    return jsonCorsResponse(req, 200, {
      ok: true,
      mode,
      verifiedAt: new Date(nowMs).toISOString(),
      vaultToken: signed.token,
      vaultTokenExpiresAtMs: signed.expiresAtMs,
    });
  }

  // 4. Failure path: update IP, Device, and (for non-GVCN) Global counters
  const nextIpCumulative = ipLock.failedAttempts + 1;
  const nextDevCumulative = (devLock?.failedAttempts ?? 0) + 1;
  const effectiveCumulative = Math.max(nextIpCumulative, nextDevCumulative);

  let nextGlobalAttempts = 0;
  let globalLockedUntilMs = 0;
  if (!callerIsTeacher && globalLock) {
    const globalExpiredOrStale =
      (globalLock.lockedUntilMs > 0 && globalLock.lockedUntilMs <= nowMs) ||
      (globalLock.updatedAtMs > 0 && nowMs - globalLock.updatedAtMs > GLOBAL_WINDOW_MS);
    nextGlobalAttempts = (globalExpiredOrStale ? 0 : globalLock.failedAttempts) + 1;

    if (nextGlobalAttempts >= GLOBAL_FAILURE_THRESHOLD) {
      globalLockedUntilMs = nowMs + GLOBAL_COOLDOWN_MS;
      await Promise.all([
        writeDbLockout(privateClient, GLOBAL_LOCK_KEY, {
          failedAttempts: nextGlobalAttempts,
          lockoutCount: globalLock.lockoutCount + 1,
          lockedUntilMs: globalLockedUntilMs,
          updatedAtMs: nowMs,
        }),
        recordSecurityEvent(privateClient, {
          severity: 'critical',
          eventType: 'pro_vault_global_lockout',
          endpoint: 'pro-vault-verify',
          ipHash: identity.ipHash,
          userId: callerUserId,
          detail: {
            mode,
            globalFailures: nextGlobalAttempts,
            lockedUntilMs: globalLockedUntilMs,
          },
        }),
      ]);
    } else {
      await writeDbLockout(privateClient, GLOBAL_LOCK_KEY, {
        failedAttempts: nextGlobalAttempts,
        lockoutCount: globalLock.lockoutCount,
        lockedUntilMs: 0,
        updatedAtMs: nowMs,
      });
    }
  }

  await recordSecurityEvent(privateClient, {
    severity: 'warn',
    eventType: 'pro_vault_invalid_secret',
    endpoint: 'pro-vault-verify',
    ipHash: identity.ipHash,
    userId: callerUserId,
    detail: {
      mode,
      ipCumulativeFailures: nextIpCumulative,
      deviceCumulativeFailures: nextDevCumulative,
      globalFailures: nextGlobalAttempts,
    },
  });

  // Auto-quarantine Device + Fingerprint + IP (+ Account) at >= 8 cumulative failures
  if (effectiveCumulative >= IP_AUTOBAN_THRESHOLD && !callerIsTeacher) {
    const incidentId = generateIncidentId();
    const q = await quarantineAttacker(adminClient, privateClient, {
      identity,
      userId: callerUserId,
      userJwt: token,
      endpoint: 'pro-vault-verify',
      eventType: 'pro_vault_ip_autobanned',
      reason: `pro_vault_bruteforce (${effectiveCumulative} failed attempts)`,
      durationMs: 30 * 60 * 1000,
      skipHeaderDeviceFpBan: true,
      ipCapTemporary: true,
      detail: { incidentId, mode, effectiveCumulative },
    });
    const untilMs = q.bannedUntilMs ?? nowMs + 24 * 60 * 60 * 1000;
    await Promise.all([
      writeDbLockout(privateClient, ipLockKey, {
        failedAttempts: nextIpCumulative,
        lockoutCount: ipLock.lockoutCount + 1,
        lockedUntilMs: untilMs,
        updatedAtMs: nowMs,
      }),
      devLockKey
        ? writeDbLockout(privateClient, devLockKey, {
            failedAttempts: nextDevCumulative,
            lockoutCount: (devLock?.lockoutCount ?? 0) + 1,
            lockedUntilMs: untilMs,
            updatedAtMs: nowMs,
          })
        : Promise.resolve(),
    ]);

    return jsonCorsResponse(req, 403, {
      ok: false,
      error: 'banned',
      incidentId,
      category: 'device_quarantine',
      permanent: q.permanent,
      bannedUntilMs: q.bannedUntilMs,
      attemptsRemaining: 0,
      message:
        'Phát hiện thử mật khẩu Gói Pro liên tục. Thiết bị và địa chỉ truy cập đã bị khóa bảo vệ.',
    });
  }

  // Trigger lockout cooldown at >= 5 failures
  if (effectiveCumulative >= IP_LOCKOUT_THRESHOLD) {
    const cooldownIdx = Math.min(
      Math.max(ipLock.lockoutCount, devLock?.lockoutCount ?? 0),
      IP_COOLDOWN_LADDER_MS.length - 1,
    );
    const ipLockedUntilMs = nowMs + IP_COOLDOWN_LADDER_MS[cooldownIdx];
    const effectiveLockedUntilMs = Math.max(ipLockedUntilMs, globalLockedUntilMs);

    await Promise.all([
      writeDbLockout(privateClient, ipLockKey, {
        failedAttempts: nextIpCumulative,
        lockoutCount: ipLock.lockoutCount + 1,
        lockedUntilMs: ipLockedUntilMs,
        updatedAtMs: nowMs,
      }),
      devLockKey
        ? writeDbLockout(privateClient, devLockKey, {
            failedAttempts: nextDevCumulative,
            lockoutCount: (devLock?.lockoutCount ?? 0) + 1,
            lockedUntilMs: ipLockedUntilMs,
            updatedAtMs: nowMs,
          })
        : Promise.resolve(),
      recordSecurityEvent(privateClient, {
        severity: 'critical',
        eventType: 'pro_vault_ip_lockout',
        endpoint: 'pro-vault-verify',
        ipHash: identity.ipHash,
        userId: callerUserId,
        detail: {
          mode,
          effectiveCumulative,
          lockedUntilMs: effectiveLockedUntilMs,
        },
      }),
    ]);

    return jsonCorsResponse(req, 401, {
      ok: false,
      error: 'invalid_secret',
      attemptsRemaining: 0,
      lockedUntilMs: effectiveLockedUntilMs,
    });
  }

  await Promise.all([
    writeDbLockout(privateClient, ipLockKey, {
      failedAttempts: nextIpCumulative,
      lockoutCount: ipLock.lockoutCount,
      lockedUntilMs: 0,
      updatedAtMs: nowMs,
    }),
    devLockKey
      ? writeDbLockout(privateClient, devLockKey, {
          failedAttempts: nextDevCumulative,
          lockoutCount: devLock?.lockoutCount ?? 0,
          lockedUntilMs: 0,
          updatedAtMs: nowMs,
        })
      : Promise.resolve(),
  ]);

  return jsonCorsResponse(req, 401, {
    ok: false,
    error: 'invalid_secret',
    attemptsRemaining: Math.max(0, IP_LOCKOUT_THRESHOLD - effectiveCumulative),
    ...(globalLockedUntilMs > 0 ? { lockedUntilMs: globalLockedUntilMs } : {}),
  });
});
