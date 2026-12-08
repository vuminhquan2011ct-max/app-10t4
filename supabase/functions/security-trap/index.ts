/**
 * Supabase Edge Function: `security-trap` (Shield v3 Fortress — Device Heartbeat,
 * Active Honeypot, Anti-Tamper Quarantine & Global Lockdown Gate).
 *
 * Security model:
 * - `action: 'check_status'`: Authoritative status check across ALL 4 dimensions
 *   (`ip`, `device`, `fp`, `user`) + `public.profiles.status` + `global_lockdown`
 *   state (`private.security_system_state`), plus silent device registration into
 *   `private.security_devices` so GVCN can inspect and 1-tap lock any active machine.
 * - `action: 'trap'`: Captures AI scrapers, headless/stealth browser automation,
 *   DevTools role forgery (`storage_tamper` / `privilege_escalation`), DOM tamper,
 *   quarantine storage evasion, exploit scanners, invisible honeypot form submissions,
 *   and decoy route probes (`/wp-admin`, `/.env`, `/phpmyadmin`, etc.).
 * - Invokes 4-dimensional `quarantineAttacker` banning IP + Device ID + Hardware/Browser
 *   Fingerprint + authenticated User Account (globally revoking JWTs & blocking profile),
 *   escalating `24h -> 72h -> 7d -> PERMANENT`.
 * - NEVER auto-bans verified GVCN `teacher` accounts on client decoy signals (zero self-lockout).
 * - Applies a safe, bounded server-side tarpit delay (`2.2s`) before responding `403 banned`.
 */

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

import {
  handleCorsPreflight,
  jsonCorsResponse,
  rejectDisallowedOrigin,
} from '../_shared/cors.ts';
import {
  applyTarpitDelay,
  banEntity,
  checkActiveBan,
  checkGlobalLockdown,
  checkRateLimit,
  extractClientIdentity,
  generateIncidentId,
  inspectRequestThreat,
  quarantineAttacker,
  recordSecurityEvent,
  safeReadJsonBody,
  upsertSecurityDevice,
} from '../_shared/security-defense.ts';

const TRAP_TARPIT_MS = 2_200;
const ANON_TRAP_COOLDOWN_MS = 15 * 60 * 1000; // 15-min bounded temporary IP cooldown for unauthenticated trap spam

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

  let body: Record<string, unknown> = {};
  if (req.method === 'POST') {
    const parsed = await safeReadJsonBody(req, 32_768);
    if (!parsed.ok) {
      return jsonCorsResponse(req, parsed.status, { ok: false, error: parsed.error });
    }
    body = parsed.body;
  }

  const identity = await extractClientIdentity(req, body);
  const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : 'trap';

  // Resolve optional authenticated Supabase JWT (needed for both `check_status` & GVCN safeguard)
  let callerUserId: string | null = null;
  let callerRole: string | null = null;
  let callerStatus: string | null = null;
  let callerDisplayName: string | null = null;
  let callerIsTeacher = false;
  const token = extractBearerToken(req);
  if (token && supabaseUrl && supabaseAnonKey && token !== supabaseAnonKey) {
    try {
      const authClient = createClient(supabaseUrl, supabaseAnonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data: userData } = await authClient.auth.getUser(token);
      if (userData?.user) {
        callerUserId = userData.user.id;
        if (adminClient) {
          const { data: prof } = await adminClient
            .from('profiles')
            .select('role, status, display_name')
            .eq('id', callerUserId)
            .maybeSingle<{
              role?: string | null;
              status?: string | null;
              display_name?: string | null;
            }>();
          callerRole = prof?.role ?? null;
          callerStatus = prof?.status ?? null;
          callerDisplayName = prof?.display_name ?? null;
          const isApprovedTeacher = prof?.role === 'teacher' && prof?.status === 'approved';
          if (isApprovedTeacher) {
            const teacherUserBan = await checkActiveBan(privateClient, [`user:${callerUserId}`]);
            callerIsTeacher = !teacherUserBan.banned;
          } else {
            callerIsTeacher = false;
          }
        }
      }
    } catch {
      // Ignore invalid bearer token on anonymous probes.
    }
  }

  const allBanKeys = callerUserId
    ? [...identity.banKeys, `user:${callerUserId}`]
    : identity.banKeys;

  /* ---------- Action 1: Authoritative 4D Status Check & Device Heartbeat ---------- */
  if (action === 'check_status') {
    // School-Wi-Fi NAT-safe rate limit: 30/min per user/device + 300/min IP ceiling
    const statusActorKey = callerUserId
      ? `u:${callerUserId}`
      : identity.deviceHash
        ? `d:${identity.deviceHash}`
        : `ip:${identity.ipHash}`;
    const [actorRl, ipRl] = await Promise.all([
      checkRateLimit(privateClient, `rl:status:${statusActorKey}`, 30, 60_000),
      checkRateLimit(privateClient, `rl:status:ip:${identity.ipHash}`, 300, 60_000),
    ]);
    if (!actorRl.allowed || !ipRl.allowed) {
      const retryAfterSec = Math.max(
        actorRl.allowed ? 0 : actorRl.retryAfterSec,
        ipRl.allowed ? 0 : ipRl.retryAfterSec,
        1,
      );
      return jsonCorsResponse(
        req,
        429,
        { ok: false, error: 'rate_limited' },
        { 'Retry-After': String(retryAfterSec) },
      );
    }

    // Verified GVCN homeroom teacher is immune to shared-IP / lockdown blocks,
    // EXCEPT when their own `user:<uid>` account is explicitly banned in `private.security_bans`.
    if (callerIsTeacher && callerUserId) {
      const teacherUserBan = await checkActiveBan(privateClient, [`user:${callerUserId}`]);
      if (teacherUserBan.banned) {
        return jsonCorsResponse(req, 403, {
          ok: false,
          banned: true,
          error: 'account_blocked',
          category: 'intrusion_ban',
          reason: teacherUserBan.reason,
          permanent: teacherUserBan.permanent,
          bannedUntilMs: teacherUserBan.bannedUntilMs,
          message: 'Tài khoản quản trị này đang bị khóa bảo vệ.',
        });
      }
      await upsertSecurityDevice(privateClient, {
        identity,
        userId: callerUserId,
        displayName: callerDisplayName,
      });
      const lockdown = await checkGlobalLockdown(privateClient, { bypassCache: true });
      return jsonCorsResponse(req, 200, {
        ok: true,
        banned: false,
        teacherBypass: true,
        globalLockdown: lockdown.active,
        globalLockdownReason: lockdown.reason,
      });
    }

    const [activeBan, lockdown] = await Promise.all([
      checkActiveBan(privateClient, allBanKeys),
      checkGlobalLockdown(privateClient, { bypassCache: true }),
    ]);

    if (activeBan.banned) {
      await applyTarpitDelay(1_200);
      return jsonCorsResponse(req, 403, {
        ok: false,
        banned: true,
        error: 'banned',
        category: activeBan.banKey.startsWith('device:') || activeBan.banKey.startsWith('fp:')
          ? 'device_quarantine'
          : 'intrusion_ban',
        reason: activeBan.reason,
        permanent: activeBan.permanent,
        bannedUntilMs: activeBan.bannedUntilMs,
        message: activeBan.permanent
          ? 'Thiết bị này đã bị khóa vĩnh viễn khỏi hệ thống Lớp 10T4 do vi phạm bảo mật nghiêm trọng.'
          : 'Thiết bị hoặc tài khoản này đang bị khóa bảo vệ bởi Pháo đài Bảo mật 10T4.',
      });
    }

    if (callerStatus === 'blocked' || callerStatus === 'rejected') {
      return jsonCorsResponse(req, 403, {
        ok: false,
        banned: true,
        error: 'account_blocked',
        category: 'intrusion_ban',
        permanent: true,
        bannedUntilMs: null,
        message: 'Tài khoản của bạn đã bị khóa bởi quản trị bảo mật Lớp 10T4.',
      });
    }

    if (lockdown.active) {
      return jsonCorsResponse(req, 403, {
        ok: false,
        banned: true,
        globalLockdown: true,
        error: 'global_lockdown',
        category: 'global_lockdown',
        permanent: false,
        bannedUntilMs: null,
        message:
          lockdown.reason ||
          'GVCN đã kích hoạt chế độ Phong tỏa Khẩn cấp toàn hệ thống Lớp 10T4. Vui lòng chờ thông báo mở lại.',
      });
    }

    // Register / heartbeat ONLY authenticated devices so anonymous spam cannot flood `private.security_devices`
    if (callerUserId) {
      const loginIdHint = typeof body.loginId === 'string' ? body.loginId.trim().slice(0, 32) : null;
      await upsertSecurityDevice(privateClient, {
        identity,
        userId: callerUserId,
        loginId: loginIdHint,
        displayName: callerDisplayName,
      });
    }

    return jsonCorsResponse(req, 200, {
      ok: true,
      banned: false,
      globalLockdown: false,
    });
  }

  /* ---------- Action 2: Active Trap / Intrusion / Tamper Quarantine ---------- */
  // Strict per-IP rate limit BEFORE any DB write so trap spam cannot flood logs/bans/devices
  const trapRl = await checkRateLimit(privateClient, `rl:trap:${identity.ipHash}`, 8, 60_000);
  if (!trapRl.allowed) {
    return jsonCorsResponse(
      req,
      429,
      {
        ok: false,
        error: 'rate_limited',
        message: 'Quá nhiều yêu cầu bảo mật từ địa chỉ mạng này.',
      },
      { 'Retry-After': String(trapRl.retryAfterSec) },
    );
  }

  // Short-circuit already-banned IPs without writing duplicate ban/log rows (anti-flood)
  if (!callerIsTeacher) {
    const existingIpBan = await checkActiveBan(privateClient, [identity.ipBanKey]);
    if (existingIpBan.banned) {
      return jsonCorsResponse(req, 403, {
        ok: false,
        trapped: true,
        error: 'banned',
        category: 'intrusion_ban',
        permanent: existingIpBan.permanent,
        bannedUntilMs: existingIpBan.bannedUntilMs,
        message: 'Địa chỉ truy cập đang tạm bị khóa bảo vệ.',
      });
    }
  }
  const trapType =
    typeof body.trapType === 'string' && body.trapType.trim()
      ? body.trapType.trim().slice(0, 64)
      : 'canary_probe';
  const decoyPath =
    typeof body.path === 'string' && body.path.trim()
      ? body.path.trim().slice(0, 200)
      : (() => {
          try {
            return new URL(req.url).pathname.slice(0, 200);
          } catch {
            return '/security-trap';
          }
        })();
  const clientSignals = Array.isArray(body.signals)
    ? body.signals
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        .map((s) => s.trim().slice(0, 64))
        .slice(0, 12)
    : [];

  const serverInspection = inspectRequestThreat(req, body);
  const allSignals = Array.from(new Set([...serverInspection.reasons, ...clientSignals])).slice(
    0,
    16,
  );
  const incidentId = generateIncidentId();

  const banReason = `Shield v3 Fortress (${trapType}): ${allSignals.join(', ') || decoyPath}`.slice(
    0,
    240,
  );

  // Safeguard: never auto-ban verified GVCN homeroom teacher if they test a decoy link
  if (callerIsTeacher) {
    await recordSecurityEvent(privateClient, {
      severity: 'info',
      eventType: 'teacher_trap_test',
      endpoint: 'security-trap',
      ipHash: identity.ipHash,
      userId: callerUserId,
      detail: {
        incidentId,
        trapType,
        decoyPath,
        signals: allSignals,
        country: identity.country,
        deviceHashPrefix: identity.deviceHash?.slice(0, 12) ?? null,
      },
    });
    return jsonCorsResponse(req, 200, {
      ok: true,
      teacherBypass: true,
      incidentId,
      message: 'GVCN test mode: sự kiện đã ghi nhật ký, không tự khoá tài khoản GVCN.',
    });
  }

  // Confirmed severe tamper / privilege escalation / repeated DOM tamper escalates straight to 7d+
  const isSevereTamper =
    trapType === 'storage_tamper' ||
    trapType === 'privilege_escalation' ||
    trapType === 'dom_tamper' ||
    trapType === 'quarantine_evasion';

  // Anti-spoof foundation safeguard:
  // Unauthenticated callers can forge arbitrary `X-10T4-Device-Id` / `X-10T4-Device-Fp`
  // headers (e.g. targeting a real student's device or flooding `security_devices`) and
  // share classroom NAT Wi-Fi IPs. Therefore unauthenticated traps NEVER ban `device:`/`fp:`,
  // NEVER write into `private.security_devices`, and cap IP ban to a temporary 15-min cooldown.
  let quarantineRes: { bannedUntilMs: number | null; permanent: boolean; strikeCount: number };
  if (!callerUserId) {
    quarantineRes = await banEntity(privateClient, {
      banKey: identity.ipBanKey,
      banType: 'ip',
      reason: banReason,
      durationMs: ANON_TRAP_COOLDOWN_MS,
      capTemporary: true,
    });
    await recordSecurityEvent(privateClient, {
      severity: 'warn',
      eventType: `anon_trap_${trapType}`,
      endpoint: 'security-trap',
      ipHash: identity.ipHash,
      detail: {
        incidentId,
        trapType,
        decoyPath,
        signals: allSignals,
        userAgent: identity.userAgent,
        country: identity.country,
        spoofSafeIpOnly: true,
      },
    });
  } else {
    // Even for authenticated accounts, NEVER auto-ban forged `device:`/`fp:` headers and NEVER
    // escalate shared school NAT Wi-Fi IPs to permanent — only the verified malicious `user:<uid>`
    // account is permanently/escalatingly blocked & globally signed out.
    quarantineRes = await quarantineAttacker(adminClient, privateClient, {
      identity,
      userId: callerUserId,
      userJwt: token,
      endpoint: 'security-trap',
      eventType: `trap_${trapType}`,
      reason: banReason,
      durationMs: isSevereTamper ? 7 * 24 * 60 * 60 * 1000 : undefined,
      ipDurationMs: ANON_TRAP_COOLDOWN_MS,
      skipHeaderDeviceFpBan: true,
      ipCapTemporary: true,
      detail: {
        incidentId,
        trapType,
        decoyPath,
        signals: allSignals,
        callerRole,
        userAgent: identity.userAgent,
        country: identity.country,
      },
    });
  }

  // Server-side tarpit stalls bots cleanly without harming hardware
  await applyTarpitDelay(TRAP_TARPIT_MS);

  return jsonCorsResponse(req, 403, {
    ok: false,
    trapped: true,
    error: 'banned',
    incidentId,
    category: serverInspection.category !== 'none' ? serverInspection.category : trapType,
    permanent: quarantineRes.permanent,
    bannedUntilMs: quarantineRes.bannedUntilMs,
    message: quarantineRes.permanent
      ? 'Phát hiện tấn công / can thiệp hệ thống nghiêm trọng. Thiết bị và tài khoản đã bị khóa vĩnh viễn.'
      : 'Pháo đài Bảo mật 10T4 đã phát hiện hành vi xâm nhập / tự động hóa và khóa toàn bộ thiết bị này.',
  });
});
