/**
 * Supabase Edge Function: `pro-vault-verify` (`P0-6` Active-Defense Server-Side Pro Vault).
 *
 * Security model:
 * - Reads `PRO_VAULT_PASSWORD_HASH` & `PRO_VAULT_PIN_HASH` strictly from `Deno.env.get(...)`
 *   (ZERO hardcoded secrets or digests in source).
 * - Checks active IP bans (`private.security_bans`) before processing.
 * - Enforces 2-tier independent DB lockouts (`private.security_lockouts`):
 *   (a) Pure IP lockout `pro_ip:<ipHash>` (immune to `deviceId` spoofing; 5 failures -> escalating
 *       cooldown `20s -> 60s -> 180s`, `>= 8` cumulative failures -> automatic 24h IP ban!).
 *   (b) Global lockout `global:pro-vault` (`>= 15` failures across all IPs -> 5-min global cooldown
 *       + `critical` audit alert!).
 * - Records every failure (`warn`) and lockout/ban (`critical`) in `private.security_audit_logs`.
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
  banEntity,
  checkActiveBan,
  checkRateLimit,
  clearDbLockout,
  extractTrustedClientIp,
  generateIncidentId,
  hashClientIp,
  inspectRequestThreat,
  readDbLockout,
  recordSecurityEvent,
  writeDbLockout,
} from '../_shared/security-defense.ts';

const IP_LOCKOUT_THRESHOLD = 5;
const IP_AUTOBAN_THRESHOLD = 8;
const IP_COOLDOWN_LADDER_MS = [20_000, 60_000, 180_000, 600_000] as const;

const GLOBAL_LOCK_KEY = 'global:pro-vault';
const GLOBAL_FAILURE_THRESHOLD = 15;
const GLOBAL_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes
const GLOBAL_WINDOW_MS = 15 * 60 * 1000; // 15-minute rolling failure window

function getPrivateClient() {
  const url = Deno.env.get('SUPABASE_URL')?.trim();
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim();
  if (!url || !serviceKey) return null;
  return createClient(url, serviceKey, {
    db: { schema: 'private' },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

Deno.serve(async (req: Request) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;

  const originReject = rejectDisallowedOrigin(req);
  if (originReject) return originReject;

  if (req.method !== 'POST') {
    return jsonCorsResponse(req, 405, { ok: false, error: 'method_not_allowed' });
  }

  const privateClient = getPrivateClient();
  const clientIp = extractTrustedClientIp(req);
  const ipHash = await hashClientIp(clientIp);
  const ipBanKey = `ip:${ipHash}`;

  // 1. Reject actively banned IPs immediately (with bounded server tarpit)
  const activeBan = await checkActiveBan(privateClient, [ipBanKey]);
  if (activeBan.banned) {
    await recordSecurityEvent(privateClient, {
      severity: 'warn',
      eventType: 'pro_vault_banned_attempt',
      endpoint: 'pro-vault-verify',
      ipHash,
      detail: { reason: activeBan.reason, bannedUntilMs: activeBan.bannedUntilMs },
    });
    await applyTarpitDelay(1_600);
    return jsonCorsResponse(req, 403, {
      ok: false,
      error: 'banned',
      bannedUntilMs: activeBan.bannedUntilMs,
      message: 'Địa chỉ truy cập đang tạm bị khóa do vi phạm bảo mật.',
    });
  }

  // 1b. Burst rate-limit guard on Pro Vault (20 req / 60s per IP)
  const rl = await checkRateLimit(privateClient, `rl:provault:${ipHash}`, 20, 60_000);
  if (!rl.allowed) {
    if (rl.count >= 40) {
      const incidentId = generateIncidentId();
      const ban = await banEntity(privateClient, {
        banKey: ipBanKey,
        banType: 'ip',
        reason: 'Automated brute-force burst on pro-vault-verify (>= 40 req/min)',
      });
      await recordSecurityEvent(privateClient, {
        severity: 'critical',
        eventType: 'pro_vault_burst_autoban',
        endpoint: 'pro-vault-verify',
        ipHash,
        detail: { incidentId, count: rl.count, bannedUntilMs: ban.bannedUntilMs },
      });
      await applyTarpitDelay(2_000);
      return jsonCorsResponse(req, 403, {
        ok: false,
        error: 'banned',
        incidentId,
        bannedUntilMs: ban.bannedUntilMs,
        message: 'Phát hiện dò mã Pro Vault tự động. Địa chỉ đã bị khóa bảo vệ.',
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

  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return jsonCorsResponse(req, 400, { ok: false, error: 'invalid_json' });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonCorsResponse(req, 400, { ok: false, error: 'invalid_json' });
  }

  // 1c. Multi-signal AI Bot, Headless Automation, Exploit Scanner & Honeypot Detection
  const threat = inspectRequestThreat(req, body);
  if (threat.shouldBan) {
    const incidentId = generateIncidentId();
    const ban = await banEntity(privateClient, {
      banKey: ipBanKey,
      banType: 'ip',
      reason: `Shield v2 (${threat.category}) on pro-vault: ${threat.reasons.join(', ')}`,
    });
    await recordSecurityEvent(privateClient, {
      severity: 'critical',
      eventType: `blocked_${threat.category}`,
      endpoint: 'pro-vault-verify',
      ipHash,
      detail: {
        incidentId,
        category: threat.category,
        reasons: threat.reasons,
        userAgent: threat.userAgent,
        bannedUntilMs: ban.bannedUntilMs,
      },
    });
    await applyTarpitDelay(2_200);
    return jsonCorsResponse(req, 403, {
      ok: false,
      error: 'banned',
      incidentId,
      category: threat.category,
      bannedUntilMs: ban.bannedUntilMs,
      message: 'Phát hiện công cụ tự động / AI bot tại Gói Pro. Phiên truy cập đã bị khóa.',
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

  if (!expectedHash) {
    return jsonCorsResponse(req, 503, {
      ok: false,
      error: 'pro_vault_not_configured',
      message: 'Server chưa cấu hình secret PRO_VAULT_PASSWORD_HASH / PRO_VAULT_PIN_HASH.',
    });
  }

  // 2. Enforce 2-tier independent DB lockout: (a) pure IP AND (b) global Pro Vault
  const ipLockKey = `pro_ip:${ipHash}`;
  const nowMs = Date.now();
  const [ipLock, globalLock] = await Promise.all([
    readDbLockout(privateClient, ipLockKey),
    readDbLockout(privateClient, GLOBAL_LOCK_KEY),
  ]);

  const activeLockedUntil = Math.max(
    ipLock.lockedUntilMs > nowMs ? ipLock.lockedUntilMs : 0,
    globalLock.lockedUntilMs > nowMs ? globalLock.lockedUntilMs : 0,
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
    await Promise.all([
      clearDbLockout(privateClient, ipLockKey),
      recordSecurityEvent(privateClient, {
        severity: 'info',
        eventType: 'pro_vault_unlocked',
        endpoint: 'pro-vault-verify',
        ipHash,
        detail: { mode },
      }),
    ]);
    return jsonCorsResponse(req, 200, {
      ok: true,
      mode,
      verifiedAt: new Date(nowMs).toISOString(),
    });
  }

  // 4. Failure path: update both pure-IP cumulative counter and global Pro Vault counter
  const nextIpCumulative = ipLock.failedAttempts + 1;
  const globalExpiredOrStale =
    (globalLock.lockedUntilMs > 0 && globalLock.lockedUntilMs <= nowMs) ||
    (globalLock.updatedAtMs > 0 && nowMs - globalLock.updatedAtMs > GLOBAL_WINDOW_MS);
  const nextGlobalAttempts = (globalExpiredOrStale ? 0 : globalLock.failedAttempts) + 1;

  let globalLockedUntilMs = 0;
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
        ipHash,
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

  // Log every invalid attempt (`warn`)
  await recordSecurityEvent(privateClient, {
    severity: 'warn',
    eventType: 'pro_vault_invalid_secret',
    endpoint: 'pro-vault-verify',
    ipHash,
    detail: {
      mode,
      ipCumulativeFailures: nextIpCumulative,
      globalFailures: nextGlobalAttempts,
    },
  });

  // Auto-ban IP for 24h at >= 8 cumulative failures
  if (nextIpCumulative >= IP_AUTOBAN_THRESHOLD) {
    const ban = await banEntity(privateClient, {
      banKey: ipBanKey,
      banType: 'ip',
      reason: `pro_vault_bruteforce (${nextIpCumulative} failed attempts)`,
    });
    await Promise.all([
      writeDbLockout(privateClient, ipLockKey, {
        failedAttempts: nextIpCumulative,
        lockoutCount: ipLock.lockoutCount + 1,
        lockedUntilMs: ban.bannedUntilMs ?? nowMs + 24 * 60 * 60 * 1000,
        updatedAtMs: nowMs,
      }),
      recordSecurityEvent(privateClient, {
        severity: 'critical',
        eventType: 'pro_vault_ip_autobanned',
        endpoint: 'pro-vault-verify',
        ipHash,
        detail: {
          mode,
          ipCumulativeFailures: nextIpCumulative,
          bannedUntilMs: ban.bannedUntilMs,
          strikeCount: ban.strikeCount,
        },
      }),
    ]);

    return jsonCorsResponse(req, 403, {
      ok: false,
      error: 'banned',
      bannedUntilMs: ban.bannedUntilMs,
      attemptsRemaining: 0,
      message: 'Phát hiện thử mật khẩu liên tục. Địa chỉ truy cập đã bị khóa 24 giờ.',
    });
  }

  // Trigger IP lockout cooldown at >= 5 failures
  if (nextIpCumulative >= IP_LOCKOUT_THRESHOLD) {
    const cooldownIdx = Math.min(ipLock.lockoutCount, IP_COOLDOWN_LADDER_MS.length - 1);
    const ipLockedUntilMs = nowMs + IP_COOLDOWN_LADDER_MS[cooldownIdx];
    const effectiveLockedUntilMs = Math.max(ipLockedUntilMs, globalLockedUntilMs);

    await Promise.all([
      writeDbLockout(privateClient, ipLockKey, {
        failedAttempts: nextIpCumulative,
        lockoutCount: ipLock.lockoutCount + 1,
        lockedUntilMs: ipLockedUntilMs,
        updatedAtMs: nowMs,
      }),
      recordSecurityEvent(privateClient, {
        severity: 'critical',
        eventType: 'pro_vault_ip_lockout',
        endpoint: 'pro-vault-verify',
        ipHash,
        detail: {
          mode,
          ipCumulativeFailures: nextIpCumulative,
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

  await writeDbLockout(privateClient, ipLockKey, {
    failedAttempts: nextIpCumulative,
    lockoutCount: ipLock.lockoutCount,
    lockedUntilMs: 0,
    updatedAtMs: nowMs,
  });

  return jsonCorsResponse(req, 401, {
    ok: false,
    error: 'invalid_secret',
    attemptsRemaining: Math.max(0, IP_LOCKOUT_THRESHOLD - nextIpCumulative),
    ...(globalLockedUntilMs > 0 ? { lockedUntilMs: globalLockedUntilMs } : {}),
  });
});
