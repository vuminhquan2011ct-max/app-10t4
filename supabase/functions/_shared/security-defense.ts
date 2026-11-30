/**
 * 5-Layer Active Defense Engine for Class 10T4 Supabase Edge Functions.
 *
 * Capabilities:
 * 1. Spoofing-resistant trusted IP extraction (`extractTrustedClientIp`) + privacy-safe `hashClientIp`.
 * 2. Persistent active ban enforcement (`checkActiveBan`, `banEntity`) against `private.security_bans`.
 * 3. Persistent cross-isolate DB lockouts (`readDbLockout`, `writeDbLockout`, `clearDbLockout`)
 *    against `private.security_lockouts` with bounded isolate-memory fallback.
 * 4. Immutable security audit logging (`recordSecurityEvent`) into `private.security_audit_logs`
 *    plus non-blocking 4s-timeout critical webhook alerts (`SECURITY_ALERT_WEBHOOK_URL`).
 * 5. Active kill-switch (`blockAndRevokeUser`): bans user + IP, marks `public.profiles.status = 'blocked'`,
 *    revokes all Supabase Auth JWT sessions globally (`auth.admin.signOut`), and logs critical alert.
 *
 * Uses strictly Web Standards + structural client interfaces (no `esm.sh` runtime import) so it
 * executes identically in Supabase Deno Edge Runtime, single-file bundles, and Node unit tests.
 */

import { sha256Hex } from './crypto.ts';

export type SecuritySeverity = 'info' | 'warn' | 'critical';
export type BanType = 'ip' | 'user' | 'device';

export interface DbLockoutRecord {
  failedAttempts: number;
  lockoutCount: number;
  lockedUntilMs: number;
  updatedAtMs: number;
}

export type ActiveBanResult =
  | {
      banned: true;
      banKey: string;
      reason: string;
      bannedUntilMs: number | null;
      permanent: boolean;
    }
  | { banned: false };

export interface SecurityEventInput {
  severity: SecuritySeverity;
  eventType: string;
  endpoint: string;
  ipHash?: string | null;
  userId?: string | null;
  loginId?: string | null;
  detail?: Record<string, unknown>;
}

/** Structural subset of `SupabaseClient` (`db: { schema: 'private' }`). */
export interface SecurityPrivateClient {
  from: (table: string) => any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** Structural subset of `SupabaseClient` (`service_role`, default `public` schema). */
export interface SecurityAdminClient {
  from: (table: string) => any; // eslint-disable-line @typescript-eslint/no-explicit-any
  auth: {
    admin: {
      signOut: (jwt: string, scope?: 'global' | 'local' | 'others') => Promise<unknown>;
      updateUserById?: (
        uid: string,
        attributes: { ban_duration?: string },
      ) => Promise<unknown>;
    };
  };
}

const DEFAULT_BAN_DURATION_MS = 24 * 60 * 60 * 1000; // 24 hours
const WEBHOOK_TIMEOUT_MS = 4_000;
const MAX_MEM_ENTRIES = 2_000;

const IPV4_REGEX =
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const IPV6_REGEX = /^[0-9a-f:]{2,45}$/i;

type MemBanRecord = {
  banKey: string;
  reason: string;
  strikeCount: number;
  bannedUntilMs: number | null;
  permanent: boolean;
  updatedAtMs: number;
};

const memLockouts = new Map<string, DbLockoutRecord>();
const memBans = new Map<string, MemBanRecord>();

function readEnvVar(key: string): string | undefined {
  const denoEnv = (
    globalThis as { Deno?: { env?: { get?: (k: string) => string | undefined } } }
  ).Deno?.env;
  if (denoEnv && typeof denoEnv.get === 'function') {
    return denoEnv.get(key);
  }
  const nodeEnv = (
    globalThis as { process?: { env?: Record<string, string | undefined> } }
  ).process?.env;
  return nodeEnv?.[key];
}

function normalizeValidIp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let candidate = raw.trim();
  if (!candidate || candidate.length > 64) return null;

  // Strip optional brackets and IPv4 port suffix (e.g. "[::1]:443" or "203.0.113.5:54321")
  if (candidate.startsWith('[')) {
    const endBracket = candidate.indexOf(']');
    if (endBracket > 1) {
      candidate = candidate.slice(1, endBracket);
    }
  } else if (candidate.includes('.') && candidate.includes(':')) {
    const lastColon = candidate.lastIndexOf(':');
    const maybePort = candidate.slice(lastColon + 1);
    if (/^\d{1,5}$/.test(maybePort)) {
      candidate = candidate.slice(0, lastColon);
    }
  }

  if (IPV4_REGEX.test(candidate)) return candidate;
  if (candidate.includes(':') && IPV6_REGEX.test(candidate)) {
    return candidate.toLowerCase();
  }
  return null;
}

/**
 * Spoofing-resistant trusted client IP extractor:
 * 1. `cf-connecting-ip` (Cloudflare / Supabase Edge ingress — client cannot spoof)
 * 2. `x-real-ip` (trusted reverse proxy single-hop IP)
 * 3. LAST valid IP in `x-forwarded-for` (proxies append true peer IP at the tail;
 *    attackers spoof leading values like `X-Forwarded-For: 1.2.3.4, <real-ip>`)
 */
export function extractTrustedClientIp(req: Request): string {
  const cfIp = normalizeValidIp(req.headers.get('cf-connecting-ip'));
  if (cfIp) return cfIp;

  const realIp = normalizeValidIp(req.headers.get('x-real-ip'));
  if (realIp) return realIp;

  const xff = req.headers.get('x-forwarded-for');
  if (xff) {
    const parts = xff.split(',');
    for (let i = parts.length - 1; i >= 0; i -= 1) {
      const valid = normalizeValidIp(parts[i]);
      if (valid) return valid;
    }
  }

  return 'unknown-ip';
}

/** Deterministic privacy-safe SHA-256 hash of client IP for ban & lockout keys. */
export async function hashClientIp(ip: string): Promise<string> {
  return sha256Hex(`class10t4-ip:${ip.trim().toLowerCase() || 'unknown-ip'}`);
}

function pruneMapIfNeeded<T extends { updatedAtMs: number }>(map: Map<string, T>): void {
  if (map.size <= MAX_MEM_ENTRIES) return;
  const cutoff = Date.now() - 3_600_000;
  for (const [k, v] of map.entries()) {
    if (v.updatedAtMs < cutoff) {
      map.delete(k);
    }
  }
}

/**
 * Query `private.security_bans` (with isolate-memory mirror) for any active ban
 * across `banKeys` (e.g. `['ip:<hash>', 'user:<uuid>']`). Gracefully degrades if table absent.
 */
export async function checkActiveBan(
  privateClient: SecurityPrivateClient | null,
  banKeys: readonly string[],
): Promise<ActiveBanResult> {
  const cleanKeys = Array.from(
    new Set(banKeys.map((k) => k.trim()).filter((k) => k.length > 0)),
  );
  if (cleanKeys.length === 0) return { banned: false };

  const nowMs = Date.now();

  // Fast isolate-memory check
  for (const key of cleanKeys) {
    const cached = memBans.get(key);
    if (!cached) continue;
    if (cached.permanent || (cached.bannedUntilMs !== null && cached.bannedUntilMs > nowMs)) {
      return {
        banned: true,
        banKey: cached.banKey,
        reason: cached.reason,
        bannedUntilMs: cached.bannedUntilMs,
        permanent: cached.permanent,
      };
    }
    memBans.delete(key);
  }

  if (!privateClient) return { banned: false };

  try {
    const { data, error } = await privateClient
      .from('security_bans')
      .select('ban_key, reason, strike_count, banned_until, permanent')
      .in('ban_key', cleanKeys);

    if (error || !Array.isArray(data)) return { banned: false };

    for (const row of data as {
      ban_key?: string;
      reason?: string;
      strike_count?: number;
      banned_until?: string | null;
      permanent?: boolean;
    }[]) {
      const banKey = typeof row.ban_key === 'string' ? row.ban_key : '';
      if (!banKey) continue;
      const permanent = Boolean(row.permanent);
      const bannedUntilMs = row.banned_until ? Date.parse(row.banned_until) || null : null;
      if (permanent || (bannedUntilMs !== null && bannedUntilMs > nowMs)) {
        const reason = typeof row.reason === 'string' && row.reason ? row.reason : 'security_ban';
        pruneMapIfNeeded(memBans);
        memBans.set(banKey, {
          banKey,
          reason,
          strikeCount: typeof row.strike_count === 'number' ? row.strike_count : 1,
          bannedUntilMs,
          permanent,
          updatedAtMs: nowMs,
        });
        return {
          banned: true,
          banKey,
          reason,
          bannedUntilMs,
          permanent,
        };
      }
    }
  } catch {
    // Gracefully degrade if `private.security_bans` migration has not been applied yet.
  }

  return { banned: false };
}

/**
 * Upsert an escalating ban into `private.security_bans` (default 24h duration).
 * Repeat strikes automatically escalate ban duration (`24h -> 72h -> 7d`).
 */
export async function banEntity(
  privateClient: SecurityPrivateClient | null,
  params: {
    banKey: string;
    banType: BanType;
    reason: string;
    durationMs?: number;
    permanent?: boolean;
  },
): Promise<{ bannedUntilMs: number | null; strikeCount: number }> {
  const nowMs = Date.now();
  const baseDuration = params.durationMs ?? DEFAULT_BAN_DURATION_MS;
  let prevStrikes = memBans.get(params.banKey)?.strikeCount ?? 0;

  if (privateClient) {
    try {
      const { data } = await privateClient
        .from('security_bans')
        .select('strike_count')
        .eq('ban_key', params.banKey)
        .maybeSingle();
      if (data && typeof data.strike_count === 'number' && data.strike_count > prevStrikes) {
        prevStrikes = data.strike_count;
      }
    } catch {
      // Ignore if table absent.
    }
  }

  const strikeCount = prevStrikes + 1;
  const multiplier = strikeCount >= 3 ? 7 : strikeCount === 2 ? 3 : 1;
  const permanent = Boolean(params.permanent);
  const bannedUntilMs = permanent ? null : nowMs + baseDuration * multiplier;

  pruneMapIfNeeded(memBans);
  memBans.set(params.banKey, {
    banKey: params.banKey,
    reason: params.reason,
    strikeCount,
    bannedUntilMs,
    permanent,
    updatedAtMs: nowMs,
  });

  if (privateClient) {
    try {
      await privateClient.from('security_bans').upsert(
        {
          ban_key: params.banKey,
          ban_type: params.banType,
          reason: params.reason,
          strike_count: strikeCount,
          banned_until: bannedUntilMs !== null ? new Date(bannedUntilMs).toISOString() : null,
          permanent,
          updated_at: new Date(nowMs).toISOString(),
        },
        { onConflict: 'ban_key' },
      );
    } catch {
      // Isolate memory ban still active when optional table is absent.
    }
  }

  return { bannedUntilMs, strikeCount };
}

/**
 * Record an immutable security audit event into `private.security_audit_logs`.
 * When `severity === 'critical'` and `SECURITY_ALERT_WEBHOOK_URL` is configured,
 * fires a non-blocking 4s-timeout webhook alert.
 */
export async function recordSecurityEvent(
  privateClient: SecurityPrivateClient | null,
  event: SecurityEventInput,
): Promise<void> {
  const timestamp = new Date().toISOString();

  if (privateClient) {
    try {
      await privateClient.from('security_audit_logs').insert({
        severity: event.severity,
        event_type: event.eventType,
        endpoint: event.endpoint,
        ip_hash: event.ipHash ?? null,
        user_id: event.userId ?? null,
        login_id: event.loginId ?? null,
        detail: event.detail ?? {},
      });
    } catch {
      // Never break request handling if audit table is unavailable.
    }
  }

  if (event.severity === 'critical') {
    const webhookUrl = readEnvVar('SECURITY_ALERT_WEBHOOK_URL')?.trim();
    if (webhookUrl && /^https?:\/\//i.test(webhookUrl)) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), WEBHOOK_TIMEOUT_MS);
      const summary = `[10T4 SECURITY CRITICAL] ${event.endpoint} · ${event.eventType} · ip=${event.ipHash?.slice(0, 12) ?? 'n/a'} · user=${event.userId ?? 'n/a'}`;
      void fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          content: summary,
          text: summary,
          timestamp,
          severity: event.severity,
          event_type: event.eventType,
          endpoint: event.endpoint,
          ip_hash: event.ipHash ?? null,
          user_id: event.userId ?? null,
          login_id: event.loginId ?? null,
          detail: event.detail ?? {},
        }),
        signal: controller.signal,
      })
        .catch(() => {})
        .finally(() => {
          clearTimeout(timer);
        });
    }
  }
}

/**
 * Active Kill-Switch for confirmed intrusion/IDOR attempts:
 * 1. Bans `user:<userId>` (and `ip:<ipHash>` if provided) in `private.security_bans`
 * 2. Marks `public.profiles.status = 'blocked'`
 * 3. Revokes all active Supabase Auth JWT sessions globally (`auth.admin.signOut`)
 * 4. Records a `critical` audit log (+ optional webhook alert)
 */
export async function blockAndRevokeUser(
  adminClient: SecurityAdminClient | null,
  privateClient: SecurityPrivateClient | null,
  params: {
    userId: string;
    userJwt?: string | null;
    ipHash?: string | null;
    endpoint: string;
    eventType: string;
    reason: string;
    detail?: Record<string, unknown>;
    banDurationMs?: number;
  },
): Promise<{ bannedUntilMs: number | null }> {
  const userBan = await banEntity(privateClient, {
    banKey: `user:${params.userId}`,
    banType: 'user',
    reason: params.reason,
    durationMs: params.banDurationMs ?? DEFAULT_BAN_DURATION_MS,
  });

  if (params.ipHash) {
    await banEntity(privateClient, {
      banKey: `ip:${params.ipHash}`,
      banType: 'ip',
      reason: params.reason,
      durationMs: params.banDurationMs ?? DEFAULT_BAN_DURATION_MS,
    });
  }

  if (adminClient) {
    try {
      await adminClient
        .from('profiles')
        .update({ status: 'blocked', updated_at: new Date().toISOString() })
        .eq('id', params.userId);
    } catch {
      // Non-fatal if profiles table unavailable.
    }

    if (typeof adminClient.auth.admin.updateUserById === 'function') {
      try {
        const effectiveDurationMs =
          userBan.bannedUntilMs !== null
            ? Math.max(3_600_000, userBan.bannedUntilMs - Date.now())
            : (params.banDurationMs ?? DEFAULT_BAN_DURATION_MS);
        const banHours = Math.max(1, Math.ceil(effectiveDurationMs / 3_600_000));
        await adminClient.auth.admin.updateUserById(params.userId, {
          ban_duration: `${banHours}h`,
        });
      } catch {
        // Non-fatal if Auth admin ban update is unavailable.
      }
    }

    if (params.userJwt) {
      try {
        await adminClient.auth.admin.signOut(params.userJwt, 'global');
      } catch {
        // Non-fatal if user already signed out or JWT revoked.
      }
    }
  }

  await recordSecurityEvent(privateClient, {
    severity: 'critical',
    eventType: params.eventType,
    endpoint: params.endpoint,
    ipHash: params.ipHash ?? null,
    userId: params.userId,
    detail: {
      reason: params.reason,
      bannedUntilMs: userBan.bannedUntilMs,
      strikeCount: userBan.strikeCount,
      ...(params.detail ?? {}),
    },
  });

  return { bannedUntilMs: userBan.bannedUntilMs };
}

/** Read persistent DB lockout from `private.security_lockouts` with isolate-memory fallback. */
export async function readDbLockout(
  privateClient: SecurityPrivateClient | null,
  lockKey: string,
): Promise<DbLockoutRecord> {
  const nowMs = Date.now();
  const mem = memLockouts.get(lockKey);

  if (privateClient) {
    try {
      const { data, error } = await privateClient
        .from('security_lockouts')
        .select('failed_attempts, lockout_count, locked_until, updated_at')
        .eq('lock_key', lockKey)
        .maybeSingle();

      if (!error && data) {
        const dbLockedUntil = data.locked_until ? Date.parse(data.locked_until) || 0 : 0;
        const dbUpdatedAt = data.updated_at ? Date.parse(data.updated_at) || nowMs : nowMs;
        const merged: DbLockoutRecord = {
          failedAttempts: Math.max(data.failed_attempts ?? 0, mem?.failedAttempts ?? 0),
          lockoutCount: Math.max(data.lockout_count ?? 0, mem?.lockoutCount ?? 0),
          lockedUntilMs: Math.max(dbLockedUntil, mem?.lockedUntilMs ?? 0),
          updatedAtMs: Math.max(dbUpdatedAt, mem?.updatedAtMs ?? 0),
        };
        pruneMapIfNeeded(memLockouts);
        memLockouts.set(lockKey, merged);
        return merged;
      }
    } catch {
      // Fall back to isolate memory if `private.security_lockouts` table is absent.
    }
  }

  return (
    mem ?? {
      failedAttempts: 0,
      lockoutCount: 0,
      lockedUntilMs: 0,
      updatedAtMs: 0,
    }
  );
}

/** Persist lockout state into `private.security_lockouts` and isolate memory. */
export async function writeDbLockout(
  privateClient: SecurityPrivateClient | null,
  lockKey: string,
  rec: DbLockoutRecord,
): Promise<void> {
  const nowMs = Date.now();
  const saved: DbLockoutRecord = { ...rec, updatedAtMs: rec.updatedAtMs || nowMs };
  pruneMapIfNeeded(memLockouts);
  memLockouts.set(lockKey, saved);

  if (!privateClient) return;
  try {
    await privateClient.from('security_lockouts').upsert(
      {
        lock_key: lockKey,
        failed_attempts: saved.failedAttempts,
        lockout_count: saved.lockoutCount,
        locked_until: saved.lockedUntilMs > 0 ? new Date(saved.lockedUntilMs).toISOString() : null,
        updated_at: new Date(saved.updatedAtMs).toISOString(),
      },
      { onConflict: 'lock_key' },
    );
  } catch {
    // Isolate memory still protects current instance.
  }
}

/** Clear a lockout entry from both `private.security_lockouts` and isolate memory. */
export async function clearDbLockout(
  privateClient: SecurityPrivateClient | null,
  lockKey: string,
): Promise<void> {
  memLockouts.delete(lockKey);
  if (!privateClient) return;
  try {
    await privateClient.from('security_lockouts').delete().eq('lock_key', lockKey);
  } catch {
    // Ignore optional table cleanup error.
  }
}
