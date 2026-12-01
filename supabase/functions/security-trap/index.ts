/**
 * Supabase Edge Function: `security-trap` (Shield v2 Active Honeypot, Canary & AI-Bot Trap).
 *
 * Security model:
 * - Captures AI scrapers, headless browser automation (`navigator.webdriver` / Playwright /
 *   Puppeteer / Selenium), exploit scanners, invisible honeypot form submissions, and decoy
 *   admin/secret route probes (`/wp-admin`, `/.env`, `/admin`, `/phpmyadmin`, `/api/secret`).
 * - Records full forensic telemetry (`ip_hash`, `user_agent`, `country`, `path`, `trap_type`,
 *   `signals`, `incident_id`) into `private.security_audit_logs` (`severity: 'critical'`).
 * - Persists an escalating ban (`24h -> 72h -> 7d`) in `private.security_bans` across ALL
 *   Class 10T4 Edge Functions (`auth-gateway`, `pro-vault-verify`, `drive-proxy`, `security-trap`).
 * - If the caller also carries a Supabase Bearer JWT, verifies the user and triggers
 *   `blockAndRevokeUser` (marks `profiles.status = 'blocked'` & revokes JWTs globally —
 *   NEVER bans GVCN `teacher` accounts on client decoy signals to guarantee zero self-lockout).
 * - Applies a safe, bounded server-side tarpit delay (`2.2s`) before responding `403 banned`,
 *   stalling automated bots without harming legitimate users or server concurrency.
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
  blockAndRevokeUser,
  checkActiveBan,
  extractTrustedClientIp,
  generateIncidentId,
  hashClientIp,
  inspectRequestThreat,
  recordSecurityEvent,
} from '../_shared/security-defense.ts';

const TRAP_TARPIT_MS = 2_200;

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

  const clientIp = extractTrustedClientIp(req);
  const ipHash = await hashClientIp(clientIp);
  const ipBanKey = `ip:${ipHash}`;
  const country = (req.headers.get('cf-ipcountry') ?? '').trim().slice(0, 8) || null;
  const userAgent = (req.headers.get('user-agent') ?? '').trim().slice(0, 300);

  let body: Record<string, unknown> = {};
  if (req.method === 'POST') {
    try {
      const parsed = await req.json();
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>;
      }
    } catch {
      body = {};
    }
  }

  const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : 'trap';

  // Lightweight read-only ban check so the client Security Lockdown screen stays synced
  if (action === 'check_status') {
    const activeBan = await checkActiveBan(privateClient, [ipBanKey]);
    if (activeBan.banned) {
      await applyTarpitDelay(1_200);
      return jsonCorsResponse(req, 403, {
        ok: false,
        banned: true,
        error: 'banned',
        reason: activeBan.reason,
        bannedUntilMs: activeBan.bannedUntilMs,
      });
    }
    return jsonCorsResponse(req, 200, { ok: true, banned: false });
  }

  // Extract trap metadata (sanitized & strictly bounded)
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

  // Check if caller carries a valid Supabase JWT (never self-ban GVCN homeroom teacher)
  let callerUserId: string | null = null;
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
            .select('role')
            .eq('id', callerUserId)
            .maybeSingle<{ role?: string | null }>();
          callerIsTeacher = prof?.role === 'teacher';
        }
      }
    } catch {
      // Ignore invalid bearer token on trap probes
    }
  }

  const banReason = `Shield v2 Trap (${trapType}): ${allSignals.join(', ') || decoyPath}`.slice(
    0,
    240,
  );

  // Safeguard: never auto-ban GVCN homeroom teacher if they accidentally click a decoy test link
  if (callerIsTeacher) {
    await recordSecurityEvent(privateClient, {
      severity: 'info',
      eventType: 'teacher_trap_test',
      endpoint: 'security-trap',
      ipHash,
      userId: callerUserId,
      detail: {
        incidentId,
        trapType,
        decoyPath,
        signals: allSignals,
        country,
      },
    });
    return jsonCorsResponse(req, 200, {
      ok: true,
      teacherBypass: true,
      incidentId,
      message: 'GVCN test mode: sự kiện đã ghi nhật ký, không tự khoá tài khoản GVCN.',
    });
  }

  let bannedUntilMs: number | null = null;
  if (callerUserId && adminClient) {
    const res = await blockAndRevokeUser(adminClient, privateClient, {
      userId: callerUserId,
      userJwt: token,
      ipHash,
      endpoint: 'security-trap',
      eventType: `trap_${trapType}`,
      reason: banReason,
      detail: {
        incidentId,
        trapType,
        decoyPath,
        signals: allSignals,
        userAgent,
        country,
      },
    });
    bannedUntilMs = res.bannedUntilMs;
  } else {
    const ban = await banEntity(privateClient, {
      banKey: ipBanKey,
      banType: 'ip',
      reason: banReason,
    });
    bannedUntilMs = ban.bannedUntilMs;
    await recordSecurityEvent(privateClient, {
      severity: 'critical',
      eventType: `trap_${trapType}`,
      endpoint: 'security-trap',
      ipHash,
      detail: {
        incidentId,
        trapType,
        decoyPath,
        signals: allSignals,
        userAgent,
        country,
        strikeCount: ban.strikeCount,
        bannedUntilMs: ban.bannedUntilMs,
      },
    });
  }

  // Server-side tarpit stalls bots cleanly without crashing any hardware
  await applyTarpitDelay(TRAP_TARPIT_MS);

  return jsonCorsResponse(req, 403, {
    ok: false,
    trapped: true,
    error: 'banned',
    incidentId,
    category: serverInspection.category !== 'none' ? serverInspection.category : trapType,
    bannedUntilMs,
    message:
      'Hệ thống phòng thủ 10T4 đã phát hiện hành vi truy cập bất thường / tự động hóa và tạm khóa phiên truy cập.',
  });
});
