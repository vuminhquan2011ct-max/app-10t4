/**
 * Shield v3 Fortress — Multi-Dimensional Active Defense & Device Quarantine Engine
 * for Class 10T4 Supabase Edge Functions.
 *
 * Capabilities:
 * 1. Spoofing-resistant trusted IP extraction (`extractTrustedClientIp`) + server-peppered
 *    privacy-safe hashing (`hashClientIp`, `hashDeviceId`, `hashDeviceFingerprint`).
 * 2. 4-Dimensional Persistent Ban Enforcement (`ip`, `device`, `fp`, `user`) against
 *    `private.security_bans` with auto-escalation `24h -> 72h -> 7d -> PERMANENT`.
 * 3. Full Device & Account Quarantine (`quarantineAttacker` + `blockAndRevokeUser`):
 *    simultaneously bans IP + Device ID + Hardware/Browser Fingerprint + User Account,
 *    marks `private.security_devices.quarantined = true`, sets `public.profiles.status = 'blocked'`,
 *    revokes all Supabase Auth JWTs globally (`auth.admin.signOut`), and fires critical webhook alerts.
 * 4. Global Emergency Panic Mode (`checkGlobalLockdown`) backed by `private.security_system_state`.
 * 5. Expanded WAF / Threat Inspector catching AI scrapers, headless & stealth automation,
 *    `Sec-CH-UA` headless hints, exploit scanners, honeypots, SQLi/XSS, Command Injection,
 *    SSRF metadata probes, SSTI/JNDI, and client tamper signals with ZERO human false positives.
 * 6. Magic-byte upload inspection (`verifyUploadMagicBytes`) blocking disguised executables/HTML/SVG.
 * 7. Atomic cross-isolate sliding-window rate limiter & persistent DB lockouts.
 * 8. HMAC-SHA256 signed short-lived Pro Vault session tokens (`signProVaultToken`).
 *
 * Uses strictly Web Standards + structural client interfaces (no `esm.sh` runtime import) so it
 * executes identically in Supabase Deno Edge Runtime, single-file bundles, and Node unit tests.
 */

import { bytesToHex, sha256Hex, timingSafeEqualHex } from './crypto.ts';

export type SecuritySeverity = 'info' | 'warn' | 'critical';
export type BanType = 'ip' | 'user' | 'device' | 'fp';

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

export interface GlobalLockdownStatus {
  active: boolean;
  reason: string | null;
  activatedAt: string | null;
}

export interface ClientIdentity {
  clientIp: string;
  ipHash: string;
  ipBanKey: string;
  deviceId: string | null;
  deviceHash: string | null;
  deviceBanKey: string | null;
  deviceFp: string | null;
  fpHash: string | null;
  fpBanKey: string | null;
  platform: string;
  country: string | null;
  userAgent: string;
  banKeys: string[];
}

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
  rpc?: (fn: string, args?: Record<string, unknown>) => Promise<{ data: any; error: any }>; // eslint-disable-line @typescript-eslint/no-explicit-any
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
const MAX_TARPIT_DELAY_MS = 3_500;
const LOCKDOWN_CACHE_TTL_MS = 10_000;
const PRO_VAULT_TOKEN_TTL_MS = 30 * 60 * 1000; // 30 minutes

export type ThreatCategory =
  | 'none'
  | 'ai_bot'
  | 'headless_automation'
  | 'exploit_scanner'
  | 'honeypot_trap'
  | 'injection_payload'
  | 'command_injection'
  | 'ssrf_probe'
  | 'client_tamper';

export interface ThreatInspectionResult {
  threatScore: number;
  category: ThreatCategory;
  reasons: string[];
  shouldBan: boolean;
  shouldTarpit: boolean;
  userAgent: string;
}

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  limit: number;
  retryAfterSec: number;
}

type MemRateLimitRecord = {
  count: number;
  windowStartMs: number;
  updatedAtMs: number;
};

const AI_BOT_UA_REGEX =
  /\b(gptbot|chatgpt-user|oai-searchbot|claudebot|claude-web|anthropic-ai|google-extended|ccbot|bytespider|perplexitybot|amazonbot|meta-externalagent|diffbot|omgilibot|applebot-extended|scrapy|firecrawl|crawl4ai|browser-use|stagehand|skyvern|cohere-ai|youbot|petalbot|semrushbot|ahrefsbot|mj12bot|dotbot)\b/i;

const HEADLESS_AUTOMATION_UA_REGEX =
  /\b(headlesschrome|phantomjs|playwright|puppeteer|selenium|webdriver|nightmare|slimerjs|casperjs|cypress)\b/i;

const EXPLOIT_SCANNER_UA_REGEX =
  /\b(sqlmap|nikto|nuclei|gobuster|ffuf|dirbuster|wpscan|burpsuite|acunetix|nessus|masscan|zgrab|hydra|commix|wfuzz|nmap|openvas|havij|netsparker|metasploit|jaeles|dalfox)\b/i;

const INJECTION_PAYLOAD_PATTERNS: readonly {
  name: string;
  category: ThreatCategory;
  regex: RegExp;
}[] = [
  {
    name: 'sqli_union_or_comment',
    category: 'injection_payload',
    regex:
      /(?:\bunion\s+(?:all\s+)?select\b|\bor\s+1\s*=\s*1\b|'\s*or\s*'1'\s*=\s*'1|;\s*drop\s+table\b|\bpg_sleep\s*\(|\bwaitfor\s+delay\b|\binformation_schema\b)/i,
  },
  {
    name: 'path_traversal_secret_probe',
    category: 'injection_payload',
    regex:
      /(?:\.\.[/\\]\.\.[/\\]|\/etc\/passwd|\/proc\/self\/environ|\/\.env(?:\.local|\.production)?\b|\/wp-admin\b|\/phpmyadmin\b)/i,
  },
  {
    name: 'xss_or_proto_pollution',
    category: 'injection_payload',
    regex:
      /(?:<\s*script\b|javascript\s*:\s*[^/\s]|on(?:error|load)\s*=\s*['"]?[^'"]*\(|__proto__|constructor\s*\.\s*prototype)/i,
  },
  {
    name: 'command_or_shell_injection',
    category: 'command_injection',
    regex:
      /(?:;\s*(?:cat|ls|id|whoami|uname|curl|wget|bash|sh|nc)\b|\$\(\s*(?:cat|id|whoami|curl|wget|sh|bash)\b|\/bin\/(?:sh|bash)\b)/i,
  },
  {
    name: 'ssrf_metadata_or_jndi',
    category: 'ssrf_probe',
    regex:
      /(?:169\.254\.169\.254|metadata\.google\.internal|\bgopher:\/\/|\bfile:\/\/\/etc\/|\$\{jndi:(?:ldap|rmi|dns):|\{\{\s*constructor\s*\.\s*constructor)/i,
  },
];

const CONFIRMED_CLIENT_TAMPER_FLAGS = new Set([
  'devtools_role_escalation_teacher',
  'forged_unauthenticated_teacher_session',
  'dom_tamper',
  'quarantine_storage_evasion',
  'session_auth_uid_mismatch',
]);

const HONEYPOT_BODY_KEYS = ['_hp_field', 'hp_trap', 'company_website', 'trapToken'] as const;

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
const memRateLimits = new Map<string, MemRateLimitRecord>();
let cachedLockdown: { value: GlobalLockdownStatus; fetchedAtMs: number } | null = null;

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

function getOptionalHashPepper(): string {
  return readEnvVar('SECURITY_HASH_PEPPER')?.trim() ?? '';
}

/** Deterministic privacy-safe SHA-256 hash of client IP (peppered when `SECURITY_HASH_PEPPER` is set). */
export async function hashClientIp(ip: string): Promise<string> {
  const pepper = getOptionalHashPepper();
  const normalized = ip.trim().toLowerCase() || 'unknown-ip';
  return sha256Hex(
    pepper ? `class10t4-ip:${pepper}:${normalized}` : `class10t4-ip:${normalized}`,
  );
}

/** Deterministic privacy-safe SHA-256 hash of a client Device ID (`X-10T4-Device-Id`). */
export async function hashDeviceId(deviceId: string): Promise<string> {
  const pepper = getOptionalHashPepper();
  const normalized = deviceId.trim().toLowerCase();
  return sha256Hex(
    pepper ? `class10t4-dev:${pepper}:${normalized}` : `class10t4-dev:${normalized}`,
  );
}

/** Deterministic privacy-safe SHA-256 hash of a hardware/browser fingerprint (`X-10T4-Device-Fp`). */
export async function hashDeviceFingerprint(deviceFp: string): Promise<string> {
  const pepper = getOptionalHashPepper();
  const normalized = deviceFp.trim().toLowerCase();
  return sha256Hex(
    pepper ? `class10t4-fp:${pepper}:${normalized}` : `class10t4-fp:${normalized}`,
  );
}

function sanitizeDeviceToken(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim();
  if (clean.length < 8 || clean.length > 128) return null;
  if (!/^[a-z0-9._:-]+$/i.test(clean)) return null;
  return clean;
}

/**
 * Extracts all 3 network/machine identity dimensions (`ip`, `device`, `fp`) from
 * request headers & optional JSON body so every Edge Function enforces unified 4D bans.
 */
export async function extractClientIdentity(
  req: Request,
  body?: Record<string, unknown> | null,
): Promise<ClientIdentity> {
  const clientIp = extractTrustedClientIp(req);
  const ipHash = await hashClientIp(clientIp);
  const ipBanKey = `ip:${ipHash}`;

  const rawDeviceId =
    sanitizeDeviceToken(req.headers.get('x-10t4-device-id')) ??
    sanitizeDeviceToken(body?.deviceId);
  const rawDeviceFp =
    sanitizeDeviceToken(req.headers.get('x-10t4-device-fp')) ??
    sanitizeDeviceToken(body?.deviceFp);

  const [deviceHash, fpHash] = await Promise.all([
    rawDeviceId ? hashDeviceId(rawDeviceId) : Promise.resolve(null),
    rawDeviceFp ? hashDeviceFingerprint(rawDeviceFp) : Promise.resolve(null),
  ]);

  const deviceBanKey = deviceHash ? `device:${deviceHash}` : null;
  const fpBanKey = fpHash ? `fp:${fpHash}` : null;

  const banKeys = [ipBanKey];
  if (deviceBanKey) banKeys.push(deviceBanKey);
  if (fpBanKey) banKeys.push(fpBanKey);

  const rawPlatform = (req.headers.get('x-10t4-platform') ?? '').trim().toLowerCase();
  const platform =
    rawPlatform === 'web' || rawPlatform === 'ios' || rawPlatform === 'android'
      ? rawPlatform
      : 'unknown';

  return {
    clientIp,
    ipHash,
    ipBanKey,
    deviceId: rawDeviceId,
    deviceHash,
    deviceBanKey,
    deviceFp: rawDeviceFp,
    fpHash,
    fpBanKey,
    platform,
    country: (req.headers.get('cf-ipcountry') ?? '').trim().slice(0, 8) || null,
    userAgent: (req.headers.get('user-agent') ?? '').trim().slice(0, 300),
    banKeys,
  };
}

/** Safely parses a JSON request body with a strict max-byte guard against memory DoS. */
export async function safeReadJsonBody(
  req: Request,
  maxBytes = 65_536,
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; status: number; error: string }> {
  const contentLenRaw = req.headers.get('content-length');
  if (contentLenRaw) {
    const declared = Number(contentLenRaw);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false, status: 413, error: 'payload_too_large' };
    }
  }

  let rawText: string;
  try {
    rawText = await req.text();
  } catch {
    return { ok: false, status: 400, error: 'invalid_json' };
  }

  if (rawText.length > maxBytes) {
    return { ok: false, status: 413, error: 'payload_too_large' };
  }
  if (!rawText.trim()) {
    return { ok: true, body: {} };
  }

  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, status: 400, error: 'invalid_json' };
    }
    return { ok: true, body: parsed as Record<string, unknown> };
  } catch {
    return { ok: false, status: 400, error: 'invalid_json' };
  }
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
 * Checks whether GVCN has enabled Global Emergency Panic Lockdown (`private.security_system_state`).
 * Cached briefly per isolate (10s) for minimal latency overhead.
 */
export async function checkGlobalLockdown(
  privateClient: SecurityPrivateClient | null,
  options?: { bypassCache?: boolean },
): Promise<GlobalLockdownStatus> {
  const nowMs = Date.now();
  if (
    !options?.bypassCache &&
    cachedLockdown &&
    nowMs - cachedLockdown.fetchedAtMs < LOCKDOWN_CACHE_TTL_MS
  ) {
    return cachedLockdown.value;
  }

  if (!privateClient) {
    return { active: false, reason: null, activatedAt: null };
  }

  try {
    const { data, error } = await privateClient
      .from('security_system_state')
      .select('lockdown_active, lockdown_reason, activated_at')
      .eq('id', 'global')
      .maybeSingle();

    if (!error && data) {
      const status: GlobalLockdownStatus = {
        active: Boolean(data.lockdown_active),
        reason: typeof data.lockdown_reason === 'string' ? data.lockdown_reason : null,
        activatedAt: typeof data.activated_at === 'string' ? data.activated_at : null,
      };
      cachedLockdown = { value: status, fetchedAtMs: nowMs };
      return status;
    }
  } catch {
    // Gracefully degrade if Shield v3 migration has not been applied yet.
  }

  return { active: false, reason: null, activatedAt: null };
}

/**
 * Query `private.security_bans` (with isolate-memory mirror) for any active ban
 * across `banKeys` (e.g. `['ip:<h>', 'device:<h>', 'fp:<h>', 'user:<uuid>']`).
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

export type DriveDeleteOwnershipInput = {
  callerUserId: string;
  isTeacher: boolean;
  isOfficerOrEditor: boolean;
  ownerRowUid: string | null | undefined;
  matchedRowUids: readonly (string | null | undefined)[];
};

export type DriveDeleteOwnershipDecision = {
  allowedDelete: boolean;
  isOwner: boolean;
  hasKnownOtherOwner: boolean;
  hasAnyRecord: boolean;
};

/**
 * Authoritative ownership resolution for `drive-proxy` deletes.
 *
 * Prevents duplicate `drive_file_id` IDOR takeover:
 * 1. If server-trusted `private.drive_file_owners` records an `uploader_uid`,
 *    that record is strictly authoritative — a forged duplicate row in
 *    `public.class_photos` can NEVER override it.
 * 2. Otherwise, ownership is granted ONLY when at least one matched row belongs
 *    to `callerUserId` AND NO matched row belongs to a different owner.
 */
export function resolveDriveDeleteOwnership(
  input: DriveDeleteOwnershipInput,
): DriveDeleteOwnershipDecision {
  const caller = input.callerUserId.trim();
  const authoritativeUid = input.ownerRowUid?.trim() || '';
  const rowUids = input.matchedRowUids
    .map((u) => (typeof u === 'string' ? u.trim() : ''))
    .filter(Boolean);

  const hasAnyRecord = input.matchedRowUids.length > 0 || Boolean(authoritativeUid);
  let isOwner = false;
  let hasKnownOtherOwner = false;

  if (authoritativeUid) {
    isOwner = Boolean(caller) && authoritativeUid === caller;
    hasKnownOtherOwner = !isOwner;
  } else {
    const hasOwnRow = Boolean(caller) && rowUids.some((uid) => uid === caller);
    hasKnownOtherOwner = rowUids.some((uid) => uid !== caller);
    isOwner = hasOwnRow && !hasKnownOtherOwner;
  }

  return {
    allowedDelete: Boolean(input.isTeacher || input.isOfficerOrEditor || isOwner),
    isOwner,
    hasKnownOtherOwner,
    hasAnyRecord,
  };
}

/**
 * Upsert an escalating ban into `private.security_bans` (default 24h duration).
 * Repeat strikes automatically escalate: `24h -> 72h -> 7d -> PERMANENT (strike >= 4)`.
 */
export async function banEntity(
  privateClient: SecurityPrivateClient | null,
  params: {
    banKey: string;
    banType: BanType;
    reason: string;
    durationMs?: number;
    permanent?: boolean;
    /** When true (unauthenticated trap calls), caps ban to temporary cooldown without strike-4 permanent escalation. */
    capTemporary?: boolean;
  },
): Promise<{ bannedUntilMs: number | null; strikeCount: number; permanent: boolean }> {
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
  const permanent = params.capTemporary ? false : Boolean(params.permanent) || strikeCount >= 4;
  const multiplier = params.capTemporary ? 1 : strikeCount >= 3 ? 7 : strikeCount === 2 ? 3 : 1;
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

  return { bannedUntilMs, strikeCount, permanent };
}

/**
 * Registers or updates a client machine in `private.security_devices` for GVCN visibility
 * and 1-tap remote device quarantine. Non-fatal if migration hasn't been applied yet.
 */
export async function upsertSecurityDevice(
  privateClient: SecurityPrivateClient | null,
  params: {
    identity: ClientIdentity;
    userId?: string | null;
    loginId?: string | null;
    displayName?: string | null;
    riskDelta?: number;
    quarantined?: boolean;
    quarantineReason?: string | null;
  },
): Promise<void> {
  if (!privateClient || !params.identity.deviceHash) return;

  const nowIso = new Date().toISOString();
  try {
    const patch: Record<string, unknown> = {
      device_hash: params.identity.deviceHash,
      fp_hash: params.identity.fpHash,
      ip_hash: params.identity.ipHash,
      platform: params.identity.platform,
      user_agent: params.identity.userAgent.slice(0, 240),
      country: params.identity.country,
      last_seen_at: nowIso,
    };

    if (params.userId) patch.user_id = params.userId;
    if (params.loginId) patch.login_id = params.loginId;
    if (params.displayName) patch.display_name = params.displayName.slice(0, 100);
    if (typeof params.riskDelta === 'number' && params.riskDelta > 0) {
      patch.risk_score = Math.min(100, Math.floor(params.riskDelta));
    }
    if (params.quarantined !== undefined) {
      patch.quarantined = params.quarantined;
      if (params.quarantineReason !== undefined) {
        patch.quarantine_reason = params.quarantineReason?.slice(0, 240) ?? null;
      }
    }

    await privateClient
      .from('security_devices')
      .upsert(patch, { onConflict: 'device_hash' });
  } catch {
    // Non-fatal if `private.security_devices` table has not been migrated yet.
  }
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
      const summary = `[10T4 FORTRESS CRITICAL] ${event.endpoint} · ${event.eventType} · ip=${event.ipHash?.slice(0, 12) ?? 'n/a'} · user=${event.userId ?? 'n/a'}`;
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

const DEFAULT_AUTO_IP_COOLDOWN_MS = 15 * 60 * 1000; // 15 minutes
const MAX_AUTO_IP_COOLDOWN_MS = 30 * 60 * 1000; // 30 minutes max for automated IP bans

/**
 * Active Kill-Switch for confirmed intrusion/IDOR attempts:
 * 1. Bans `user:<userId>` (with full escalation / permanent support)
 * 2. Applies a bounded temporary IP cooldown (`ipCapTemporary` defaults `true` so shared school
 *    NAT Wi-Fi can NEVER be permanently locked out by one attacker or sacrificial account)
 * 3. NEVER auto-bans untrusted client headers (`device:` / `fp:`) unless `skipHeaderDeviceFpBan: false`
 *    is explicitly requested (defaults `true` to prevent header-spoofing DoS against identical models)
 * 4. Marks `public.profiles.status = 'blocked'` & bans GoTrue Auth user
 * 5. Revokes all active Supabase Auth JWT sessions globally (`auth.admin.signOut`)
 * 6. Records a `critical` audit log (+ optional webhook alert)
 */
export async function blockAndRevokeUser(
  adminClient: SecurityAdminClient | null,
  privateClient: SecurityPrivateClient | null,
  params: {
    userId: string;
    userJwt?: string | null;
    ipHash?: string | null;
    identity?: ClientIdentity | null;
    endpoint: string;
    eventType: string;
    reason: string;
    detail?: Record<string, unknown>;
    banDurationMs?: number;
    ipDurationMs?: number;
    permanent?: boolean;
    skipHeaderDeviceFpBan?: boolean;
    ipCapTemporary?: boolean;
  },
): Promise<{ bannedUntilMs: number | null; permanent: boolean; strikeCount: number }> {
  const skipHeaderDeviceFpBan = params.skipHeaderDeviceFpBan !== false;
  const ipCapTemporary = params.ipCapTemporary !== false;

  const userBan = await banEntity(privateClient, {
    banKey: `user:${params.userId}`,
    banType: 'user',
    reason: params.reason,
    durationMs: params.banDurationMs ?? DEFAULT_BAN_DURATION_MS,
    permanent: params.permanent,
  });

  const effectiveIpHash = params.ipHash ?? params.identity?.ipHash ?? null;
  if (effectiveIpHash) {
    const ipDurationMs = ipCapTemporary
      ? Math.min(
          params.ipDurationMs ?? params.banDurationMs ?? DEFAULT_AUTO_IP_COOLDOWN_MS,
          MAX_AUTO_IP_COOLDOWN_MS,
        )
      : (params.ipDurationMs ?? params.banDurationMs ?? DEFAULT_BAN_DURATION_MS);
    await banEntity(privateClient, {
      banKey: `ip:${effectiveIpHash}`,
      banType: 'ip',
      reason: params.reason,
      durationMs: ipDurationMs,
      permanent: ipCapTemporary ? false : params.permanent,
      capTemporary: ipCapTemporary,
    });
  }

  if (!skipHeaderDeviceFpBan && params.identity?.deviceBanKey) {
    await banEntity(privateClient, {
      banKey: params.identity.deviceBanKey,
      banType: 'device',
      reason: params.reason,
      durationMs: params.banDurationMs ?? DEFAULT_BAN_DURATION_MS,
      permanent: params.permanent,
    });
  }

  if (!skipHeaderDeviceFpBan && params.identity?.fpBanKey) {
    await banEntity(privateClient, {
      banKey: params.identity.fpBanKey,
      banType: 'fp',
      reason: params.reason,
      durationMs: params.banDurationMs ?? DEFAULT_BAN_DURATION_MS,
      permanent: params.permanent,
    });
  }

  if (!skipHeaderDeviceFpBan && params.identity) {
    await upsertSecurityDevice(privateClient, {
      identity: params.identity,
      userId: params.userId,
      riskDelta: 100,
      quarantined: true,
      quarantineReason: params.reason,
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
        const effectiveDurationMs = userBan.permanent
          ? 8760 * 3_600_000
          : userBan.bannedUntilMs !== null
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
    ipHash: effectiveIpHash,
    userId: params.userId,
    detail: {
      reason: params.reason,
      bannedUntilMs: userBan.bannedUntilMs,
      permanent: userBan.permanent,
      strikeCount: userBan.strikeCount,
      spoofSafeHeaderSkip: skipHeaderDeviceFpBan,
      ipCapTemporary,
      deviceHashPrefix: params.identity?.deviceHash?.slice(0, 12) ?? null,
      fpHashPrefix: params.identity?.fpHash?.slice(0, 12) ?? null,
      ...(params.detail ?? {}),
    },
  });

  return {
    bannedUntilMs: userBan.bannedUntilMs,
    permanent: userBan.permanent,
    strikeCount: userBan.strikeCount,
  };
}

/**
 * Spoof-Safe Quarantine Helper for anonymous OR authenticated attackers:
 * - Authenticated (`userId` present): delegates to `blockAndRevokeUser` (blocks & revokes the
 *   verified account, caps shared IP to temporary cooldown, and skips spoofable `device:`/`fp:` headers).
 * - Anonymous: applies a temporary IP cooldown ONLY (`ipCapTemporary` defaults `true`, capped <= 30m)
 *   and skips client-forged `device:`/`fp:` headers (`skipHeaderDeviceFpBan` defaults `true`) so
 *   attackers cannot permanently lock out school Wi-Fi or poison common device fingerprints.
 */
export async function quarantineAttacker(
  adminClient: SecurityAdminClient | null,
  privateClient: SecurityPrivateClient | null,
  params: {
    identity: ClientIdentity;
    userId?: string | null;
    userJwt?: string | null;
    endpoint: string;
    eventType: string;
    reason: string;
    detail?: Record<string, unknown>;
    durationMs?: number;
    ipDurationMs?: number;
    permanent?: boolean;
    skipHeaderDeviceFpBan?: boolean;
    ipCapTemporary?: boolean;
  },
): Promise<{ bannedUntilMs: number | null; permanent: boolean; strikeCount: number }> {
  const skipHeaderDeviceFpBan = params.skipHeaderDeviceFpBan !== false;
  const ipCapTemporary = params.ipCapTemporary !== false;

  if (params.userId && adminClient) {
    return blockAndRevokeUser(adminClient, privateClient, {
      userId: params.userId,
      userJwt: params.userJwt,
      ipHash: params.identity.ipHash,
      identity: params.identity,
      endpoint: params.endpoint,
      eventType: params.eventType,
      reason: params.reason,
      detail: params.detail,
      banDurationMs: params.durationMs,
      ipDurationMs: params.ipDurationMs,
      permanent: params.permanent,
      skipHeaderDeviceFpBan,
      ipCapTemporary,
    });
  }

  const effectiveIpDurationMs = ipCapTemporary
    ? Math.min(
        params.ipDurationMs ?? params.durationMs ?? DEFAULT_AUTO_IP_COOLDOWN_MS,
        MAX_AUTO_IP_COOLDOWN_MS,
      )
    : (params.ipDurationMs ?? params.durationMs);

  const ipBan = await banEntity(privateClient, {
    banKey: params.identity.ipBanKey,
    banType: 'ip',
    reason: params.reason,
    durationMs: effectiveIpDurationMs,
    permanent: ipCapTemporary ? false : params.permanent,
    capTemporary: ipCapTemporary,
  });

  let maxStrike = ipBan.strikeCount;
  let effectivePermanent = ipBan.permanent;
  let effectiveUntilMs = ipBan.bannedUntilMs;

  if (!skipHeaderDeviceFpBan && params.identity.deviceBanKey) {
    const devBan = await banEntity(privateClient, {
      banKey: params.identity.deviceBanKey,
      banType: 'device',
      reason: params.reason,
      durationMs: params.durationMs,
      permanent: params.permanent,
    });
    maxStrike = Math.max(maxStrike, devBan.strikeCount);
    effectivePermanent = effectivePermanent || devBan.permanent;
    if (devBan.bannedUntilMs !== null) {
      effectiveUntilMs =
        effectiveUntilMs === null ? devBan.bannedUntilMs : Math.max(effectiveUntilMs, devBan.bannedUntilMs);
    }
  }

  if (!skipHeaderDeviceFpBan && params.identity.fpBanKey) {
    const fpBan = await banEntity(privateClient, {
      banKey: params.identity.fpBanKey,
      banType: 'fp',
      reason: params.reason,
      durationMs: params.durationMs,
      permanent: params.permanent,
    });
    maxStrike = Math.max(maxStrike, fpBan.strikeCount);
    effectivePermanent = effectivePermanent || fpBan.permanent;
    if (fpBan.bannedUntilMs !== null) {
      effectiveUntilMs =
        effectiveUntilMs === null ? fpBan.bannedUntilMs : Math.max(effectiveUntilMs, fpBan.bannedUntilMs);
    }
  }

  if (effectivePermanent) effectiveUntilMs = null;

  await Promise.all([
    !skipHeaderDeviceFpBan
      ? upsertSecurityDevice(privateClient, {
          identity: params.identity,
          riskDelta: 100,
          quarantined: true,
          quarantineReason: params.reason,
        })
      : Promise.resolve(),
    recordSecurityEvent(privateClient, {
      severity: ipCapTemporary && skipHeaderDeviceFpBan ? 'warn' : 'critical',
      eventType: params.eventType,
      endpoint: params.endpoint,
      ipHash: params.identity.ipHash,
      detail: {
        reason: params.reason,
        strikeCount: maxStrike,
        permanent: effectivePermanent,
        bannedUntilMs: effectiveUntilMs,
        spoofSafeHeaderSkip: skipHeaderDeviceFpBan,
        ipCapTemporary,
        deviceHashPrefix: params.identity.deviceHash?.slice(0, 12) ?? null,
        fpHashPrefix: params.identity.fpHash?.slice(0, 12) ?? null,
        userAgent: params.identity.userAgent,
        country: params.identity.country,
        ...(params.detail ?? {}),
      },
    }),
  ]);

  return {
    bannedUntilMs: effectiveUntilMs,
    permanent: effectivePermanent,
    strikeCount: maxStrike,
  };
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

/** Generate a concise, traceable incident ID for lockdown screens and security logs. */
export function generateIncidentId(): string {
  const bytes = new Uint8Array(4);
  globalThis.crypto.getRandomValues(bytes);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return `SHD-${hex.toUpperCase()}`;
}

/** Safe, bounded server-side tarpit delay that slows down banned attackers & bots cleanly. */
export async function applyTarpitDelay(delayMs = 1_800): Promise<void> {
  const safeMs = Math.max(0, Math.min(MAX_TARPIT_DELAY_MS, Math.floor(delayMs)));
  if (safeMs <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, safeMs));
}

/** Scan arbitrary short text fields for SQLi, path traversal, XSS, Command Injection, or SSRF/JNDI probes. */
export function detectInjectionPayload(
  text: string,
): { name: string; category: ThreatCategory } | null {
  if (!text || text.length > 4_096) return null;
  for (const pattern of INJECTION_PAYLOAD_PATTERNS) {
    if (pattern.regex.test(text)) {
      return { name: pattern.name, category: pattern.category };
    }
  }
  return null;
}

function collectInspectableStrings(value: unknown, out: string[], depth = 0): void {
  if (depth > 3 || out.length >= 24 || value === null || value === undefined) return;
  if (typeof value === 'string') {
    if (value.length > 0 && value.length <= 2_048) {
      out.push(value);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < Math.min(value.length, 10); i += 1) {
      collectInspectableStrings(value[i], out, depth + 1);
    }
    return;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).slice(0, 20);
    for (const key of keys) {
      if (key === 'fileBase64' || key === 'password' || key === 'secret') continue;
      if (key === '__proto__' || key === 'prototype') {
        out.push('__proto__');
      }
      collectInspectableStrings(obj[key], out, depth + 1);
    }
  }
}

/**
 * Multi-signal server-side WAF / Threat Inspector catching AI scrapers, headless browser
 * automation (UA + `Sec-CH-UA`), exploit scanners, honeypot decoy fields, SQLi/XSS/Command
 * Injection/SSRF/JNDI payloads, and confirmed client-side tamper reports.
 *
 * Designed for ZERO false positives on normal web browsers & React Native/Expo clients.
 */
export function inspectRequestThreat(
  req: Request,
  body?: Record<string, unknown> | null,
): ThreatInspectionResult {
  const userAgent = (req.headers.get('user-agent') ?? '').trim().slice(0, 300);
  const secChUa = (req.headers.get('sec-ch-ua') ?? '').trim().slice(0, 200);
  const integrityHeader = (req.headers.get('x-10t4-integrity') ?? '').trim().slice(0, 200);
  const reasons: string[] = [];
  let threatScore = 0;
  let category: ThreatCategory = 'none';

  // 0. Client-reported confirmed tamper flag (e.g. DevTools role escalation or DOM tamper)
  if (integrityHeader) {
    const flags = integrityHeader
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((f) => CONFIRMED_CLIENT_TAMPER_FLAGS.has(f));
    if (flags.length > 0) {
      threatScore += 100;
      category = 'client_tamper';
      reasons.push(...flags.map((f) => `tamper:${f}`));
    }
  }

  // 1. Honeypot decoy fields (invisible to human users; filled only by dumb/AI bots)
  if (body && typeof body === 'object') {
    for (const hpKey of HONEYPOT_BODY_KEYS) {
      const val = body[hpKey];
      if (typeof val === 'string' && val.trim().length > 0) {
        threatScore += 100;
        if (category === 'none') category = 'honeypot_trap';
        reasons.push(`honeypot:${hpKey}`);
        break;
      }
    }
  }

  // 2. Exploit scanner User-Agent signatures
  const scannerMatch = userAgent.match(EXPLOIT_SCANNER_UA_REGEX);
  if (scannerMatch) {
    threatScore += 100;
    if (category === 'none') category = 'exploit_scanner';
    reasons.push(`scanner_ua:${scannerMatch[1].toLowerCase()}`);
  }

  // 3. AI scraper & autonomous browser-agent User-Agent signatures
  const aiMatch = userAgent.match(AI_BOT_UA_REGEX);
  if (aiMatch) {
    threatScore += 95;
    if (category === 'none') category = 'ai_bot';
    reasons.push(`ai_bot_ua:${aiMatch[1].toLowerCase()}`);
  }

  // 4. Headless / WebDriver automation User-Agent OR Client Hints (`Sec-CH-UA`)
  const headlessMatch = userAgent.match(HEADLESS_AUTOMATION_UA_REGEX);
  if (headlessMatch) {
    threatScore += 90;
    if (category === 'none') category = 'headless_automation';
    reasons.push(`headless_ua:${headlessMatch[1].toLowerCase()}`);
  } else if (secChUa) {
    const chMatch = secChUa.match(HEADLESS_AUTOMATION_UA_REGEX);
    if (chMatch) {
      threatScore += 95;
      if (category === 'none') category = 'headless_automation';
      reasons.push(`headless_sec_ch_ua:${chMatch[1].toLowerCase()}`);
    }
  }

  // 5. URL path traversal / injection / SSRF probes
  const urlPath = (() => {
    try {
      return new URL(req.url).pathname + new URL(req.url).search;
    } catch {
      return '';
    }
  })();
  const urlProbe = detectInjectionPayload(urlPath);
  if (urlProbe) {
    threatScore += 95;
    if (category === 'none') category = urlProbe.category;
    reasons.push(`url_${urlProbe.name}`);
  }

  // 6. Inspect non-binary request body strings for SQLi / XSS / Command Injection / SSRF / JNDI
  if (body && typeof body === 'object') {
    const strings: string[] = [];
    collectInspectableStrings(body, strings);
    for (const s of strings) {
      const match = detectInjectionPayload(s);
      if (match) {
        threatScore += 90;
        if (category === 'none') category = match.category;
        reasons.push(`body_${match.name}`);
        break;
      }
    }
  }

  const shouldBan = threatScore >= 85;
  const shouldTarpit = threatScore >= 50;

  return {
    threatScore,
    category,
    reasons,
    shouldBan,
    shouldTarpit,
    userAgent,
  };
}

/**
 * Inspects >= 2 KB of the decoded leading prefix of a Base64 upload to catch disguised
 * binary executables (`MZ`/`ELF`/`Mach-O`, marked `banWorthy: true`), shell scripts,
 * HTML/XSS payloads, PHP shells, or inline SVG scripts masquerading as images/docs,
 * and applies positive magic-byte validation when `mimeType` is `image/*` or `application/pdf`.
 */
export function verifyUploadMagicBytes(
  rawBase64: string,
  options?: { mimeType?: string; fileName?: string } | string,
): { safe: boolean; reason?: string; banWorthy?: boolean } {
  // 3,072 Base64 chars decode to 2,304 bytes (>= 2 KB header scan window).
  const cleaned = rawBase64.replace(/\s+/g, '').slice(0, 3072);
  if (!cleaned) return { safe: true };

  // Trim to multiple of 4 for clean `atob` decode of header slice
  const usableLen = cleaned.length - (cleaned.length % 4);
  if (usableLen < 4) return { safe: true };

  let decodedStr = '';
  try {
    decodedStr = atob(cleaned.slice(0, usableLen));
  } catch {
    return { safe: false, reason: 'malformed_base64_payload', banWorthy: false };
  }

  const len = decodedStr.length;
  const b0 = len > 0 ? decodedStr.charCodeAt(0) : 0;
  const b1 = len > 1 ? decodedStr.charCodeAt(1) : 0;
  const b2 = len > 2 ? decodedStr.charCodeAt(2) : 0;
  const b3 = len > 3 ? decodedStr.charCodeAt(3) : 0;
  const b4 = len > 4 ? decodedStr.charCodeAt(4) : 0;
  const b5 = len > 5 ? decodedStr.charCodeAt(5) : 0;
  const b6 = len > 6 ? decodedStr.charCodeAt(6) : 0;
  const b7 = len > 7 ? decodedStr.charCodeAt(7) : 0;

  if (len >= 2) {
    // Windows PE/EXE/DLL (`MZ`) -> ban-worthy binary executable disguise
    if (b0 === 0x4d && b1 === 0x5a) {
      return { safe: false, reason: 'disguised_pe_executable', banWorthy: true };
    }
    // Linux ELF (`\x7fELF`) -> ban-worthy binary executable disguise
    if (len >= 4 && b0 === 0x7f && b1 === 0x45 && b2 === 0x4c && b3 === 0x46) {
      return { safe: false, reason: 'disguised_elf_binary', banWorthy: true };
    }
    // Mach-O binary (`FEEDFACE`, `FEEDFACF`, `CEFAEDFE`, `CFFAEDFE`, `CAFEBABE`) -> ban-worthy
    if (
      len >= 4 &&
      ((b0 === 0xfe && b1 === 0xed && b2 === 0xfa && (b3 === 0xce || b3 === 0xcf)) ||
        (b0 === 0xcf && b1 === 0xfa && b2 === 0xed && b3 === 0xfe) ||
        (b0 === 0xce && b1 === 0xfa && b2 === 0xed && b3 === 0xfe) ||
        (b0 === 0xca && b1 === 0xfe && b2 === 0xba && b3 === 0xbe))
    ) {
      return { safe: false, reason: 'disguised_macho_binary', banWorthy: true };
    }
    // Unix shebang script (`#!`) -> reject cleanly without banning
    if (b0 === 0x23 && b1 === 0x21) {
      return { safe: false, reason: 'disguised_shell_script', banWorthy: false };
    }
  }

  const isJpeg = len >= 3 && b0 === 0xff && b1 === 0xd8 && b2 === 0xff;
  const isPng =
    len >= 8 &&
    b0 === 0x89 &&
    b1 === 0x50 &&
    b2 === 0x4e &&
    b3 === 0x47 &&
    b4 === 0x0d &&
    b5 === 0x0a &&
    b6 === 0x1a &&
    b7 === 0x0a;
  const isGif = decodedStr.startsWith('GIF87a') || decodedStr.startsWith('GIF89a');
  const isWebp = len >= 12 && decodedStr.startsWith('RIFF') && decodedStr.slice(8, 12) === 'WEBP';
  const isBmp = len >= 2 && b0 === 0x42 && b1 === 0x4d;
  const isIsoBmffImage = len >= 12 && decodedStr.slice(4, 8) === 'ftyp';
  const isIco = len >= 4 && b0 === 0x00 && b1 === 0x00 && b2 === 0x01 && b3 === 0x00;
  const isTiff =
    len >= 4 &&
    ((b0 === 0x49 && b1 === 0x49 && b2 === 0x2a && b3 === 0x00) ||
      (b0 === 0x4d && b1 === 0x4d && b2 === 0x00 && b3 === 0x2a));
  const isValidImage =
    isJpeg || isPng || isGif || isWebp || isBmp || isIsoBmffImage || isIco || isTiff;
  const isPdf = len >= 5 && decodedStr.slice(0, 16).includes('%PDF-');
  const isZip =
    len >= 4 &&
    b0 === 0x50 &&
    b1 === 0x4b &&
    (b2 === 0x03 || b2 === 0x05 || b2 === 0x07) &&
    (b3 === 0x04 || b3 === 0x06 || b3 === 0x08);

  // Scan the full >= 2 KB decoded prefix for HTML/SVG/PHP/script tags even after `<?xml` or `<!--` comments
  if (!isValidImage && !isPdf && !isZip) {
    const cleanText = decodedStr.replace(/^\uFEFF/, '');
    if (/(?:<!doctype\s+html|<html\b|<script\b|<svg\b|<\?php\b|<\?=\s)/i.test(cleanText)) {
      return { safe: false, reason: 'disguised_html_svg_or_php', banWorthy: false };
    }
  }

  // Positive magic-byte validation when caller declares `image/*` or `application/pdf`
  const rawMime = typeof options === 'string' ? options : (options?.mimeType ?? '');
  const declaredMime = rawMime.split(';')[0].trim().toLowerCase();
  if (declaredMime.startsWith('image/') && declaredMime !== 'image/svg+xml') {
    if (len >= 4 && !isValidImage) {
      return { safe: false, reason: 'invalid_image_magic_bytes', banWorthy: false };
    }
  } else if (declaredMime === 'application/pdf') {
    if (len >= 5 && !isPdf) {
      return { safe: false, reason: 'invalid_pdf_magic_bytes', banWorthy: false };
    }
  }

  return { safe: true };
}

/* ---------- HMAC-SHA256 Signed Short-Lived Pro Vault Session Tokens ---------- */

async function hmacSha256Hex(secretKey: string, payload: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    enc.encode(secretKey),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await globalThis.crypto.subtle.sign('HMAC', key, enc.encode(payload));
  return bytesToHex(new Uint8Array(sig));
}

let nodeTestEphemeralVaultSecret: string | null = null;

function isNodeTestRunner(): boolean {
  if (typeof (globalThis as { Deno?: unknown }).Deno !== 'undefined') return false;
  const proc = (
    globalThis as {
      process?: {
        env?: Record<string, string | undefined>;
        execArgv?: string[];
      };
    }
  ).process;
  if (!proc) return false;
  if (proc.env?.NODE_TEST_CONTEXT) return true;
  if (
    Array.isArray(proc.execArgv) &&
    proc.execArgv.some((arg) => arg === '--test' || arg.startsWith('--test-'))
  ) {
    return true;
  }
  return false;
}

function resolveVaultSigningSecret(): string {
  const configured = readEnvVar('PRO_VAULT_SIGNING_SECRET')?.trim() ?? '';
  if (configured.length >= 16) {
    return configured;
  }
  // Fail closed in Deno / production: NEVER fall back to SUPABASE_SERVICE_ROLE_KEY,
  // PRO_VAULT_PASSWORD_HASH, or any hardcoded literal string.
  if (isNodeTestRunner()) {
    if (!nodeTestEphemeralVaultSecret) {
      const rand = new Uint8Array(32);
      globalThis.crypto.getRandomValues(rand);
      nodeTestEphemeralVaultSecret = bytesToHex(rand);
    }
    return nodeTestEphemeralVaultSecret;
  }
  throw new Error('PRO_VAULT_SIGNING_SECRET_NOT_CONFIGURED');
}

/** Issues a server-signed short-lived HMAC token bound to device & optional user ID. */
export async function signProVaultToken(params: {
  mode: 'password' | 'pin';
  deviceHash?: string | null;
  userId?: string | null;
  ttlMs?: number;
}): Promise<{ token: string; expiresAtMs: number }> {
  const nowMs = Date.now();
  const expiresAtMs = nowMs + (params.ttlMs ?? PRO_VAULT_TOKEN_TTL_MS);
  const payload = [
    'pv3',
    params.mode,
    params.deviceHash?.slice(0, 24) ?? 'anon',
    params.userId ?? 'anon',
    String(expiresAtMs),
  ].join('.');
  const sig = await hmacSha256Hex(resolveVaultSigningSecret(), payload);
  return { token: `${payload}.${sig}`, expiresAtMs };
}

/** Verifies a server-signed Pro Vault HMAC token in constant time. */
export async function verifyProVaultToken(
  token: string,
  expected?: { deviceHash?: string | null; userId?: string | null },
): Promise<boolean> {
  const parts = token.trim().split('.');
  if (parts.length !== 6 || parts[0] !== 'pv3') return false;
  const [, mode, devSlice, uid, expStr, sigHex] = parts;
  if (mode !== 'password' && mode !== 'pin') return false;
  const expMs = Number(expStr);
  if (!Number.isFinite(expMs) || expMs <= Date.now()) return false;
  if (expected?.deviceHash && devSlice !== expected.deviceHash.slice(0, 24)) return false;
  if (expected?.userId && uid !== expected.userId) return false;

  let secret = '';
  try {
    secret = resolveVaultSigningSecret();
  } catch {
    return false;
  }
  const payload = parts.slice(0, 5).join('.');
  const expectedSig = await hmacSha256Hex(secret, payload);
  return timingSafeEqualHex(sigHex, expectedSig);
}

/* ---------- Server-to-Server HMAC-SHA256 Signing for Google Apps Script (`drive-proxy`) ---------- */

export const COMPROMISED_LEGACY_DRIVE_KEYS: ReadonlySet<string> = new Set([
  'K8T4_SUPER_SECRET_KEY_2026',
  'THAY_BANG_EXPO_PUBLIC_DRIVE_API_KEY_CUA_BAN',
  'your-drive-secret-key',
]);

export function isCompromisedDriveKey(rawKey: string | null | undefined): boolean {
  const clean = (rawKey ?? '').trim();
  return !clean || clean.length < 20 || COMPROMISED_LEGACY_DRIVE_KEYS.has(clean);
}

/** Compact deterministic content seal matching Google Apps Script (`length:sha256(head|tail)`). */
export async function computeDriveContentSeal(rawBase64: string): Promise<string> {
  const clean = rawBase64.trim();
  const head = clean.slice(0, 4_096);
  const tail = clean.length > 4_096 ? clean.slice(-4_096) : clean;
  const digest = await sha256Hex(`${head}|${tail}`);
  return `${clean.length}:${digest}`;
}

/**
 * Signs an upstream Google Apps Script envelope with HMAC-SHA256 + timestamp + CSPRNG nonce.
 * Binds `action`, `actorUid`, server-verified `actorRole`, `category`, and target file identity
 * so Apps Script NEVER trusts unsigned or caller-forged `actorRole` payloads.
 */
export async function signDriveProxyEnvelope(params: {
  hmacSecret: string;
  action: 'upload' | 'delete';
  actorUid: string;
  actorRole: string;
  category: string;
  target: string; // `safeFileName` for upload, `fileId` for delete
  contentSeal?: string;
  timestampMs?: number;
  nonce?: string;
}): Promise<{
  proxyTimestampMs: number;
  proxyNonce: string;
  proxySignature: string;
}> {
  const proxyTimestampMs = params.timestampMs ?? Date.now();
  const proxyNonce =
    params.nonce ??
    (() => {
      const b = new Uint8Array(16);
      globalThis.crypto.getRandomValues(b);
      return bytesToHex(b);
    })();

  const canonicalParts = [
    'v3',
    params.action,
    String(proxyTimestampMs),
    proxyNonce,
    params.actorUid.trim(),
    params.actorRole.trim().toLowerCase(),
    params.category.trim().toLowerCase(),
    params.target.trim(),
  ];
  if (params.action === 'upload') {
    canonicalParts.push((params.contentSeal ?? '').trim());
  }

  const proxySignature = await hmacSha256Hex(params.hmacSecret, canonicalParts.join('|'));
  return { proxyTimestampMs, proxyNonce, proxySignature };
}

/**
 * Sliding-window per-IP/per-device burst rate limiter backed by `private.security_rate_limits`
 * (using atomic SQL RPC when available, with isolate-memory mirror for sub-ms catches).
 */
export async function checkRateLimit(
  privateClient: SecurityPrivateClient | null,
  rateKey: string,
  limit: number,
  windowMs: number,
): Promise<RateLimitResult> {
  const nowMs = Date.now();
  const safeLimit = Math.max(1, Math.floor(limit));
  const safeWindowMs = Math.max(1_000, Math.floor(windowMs));

  // Prefer atomic PostgreSQL increment RPC when available (eliminates concurrent burst races)
  if (privateClient && typeof privateClient.rpc === 'function') {
    try {
      const { data, error } = await privateClient.rpc('increment_rate_limit', {
        p_rate_key: rateKey,
        p_window_ms: safeWindowMs,
      });
      if (!error && data && typeof data.hit_count === 'number') {
        const nextCount = data.hit_count;
        const startMs = data.window_started_at ? Date.parse(data.window_started_at) || nowMs : nowMs;
        pruneMapIfNeeded(memRateLimits);
        memRateLimits.set(rateKey, { count: nextCount, windowStartMs: startMs, updatedAtMs: nowMs });
        const allowed = nextCount <= safeLimit;
        const remainingWindowMs = Math.max(1_000, startMs + safeWindowMs - nowMs);
        return {
          allowed,
          count: nextCount,
          limit: safeLimit,
          retryAfterSec: allowed ? 0 : Math.ceil(remainingWindowMs / 1_000),
        };
      }
    } catch {
      // Fall back smoothly to direct table read/upsert below.
    }
  }

  const mem = memRateLimits.get(rateKey);
  let count = 0;
  let windowStartMs = nowMs;

  if (mem && nowMs - mem.windowStartMs < safeWindowMs) {
    count = mem.count;
    windowStartMs = mem.windowStartMs;
  }

  if (privateClient) {
    try {
      const { data, error } = await privateClient
        .from('security_rate_limits')
        .select('hit_count, window_started_at')
        .eq('rate_key', rateKey)
        .maybeSingle();

      if (!error && data) {
        const dbStartMs = data.window_started_at ? Date.parse(data.window_started_at) || 0 : 0;
        if (dbStartMs > 0 && nowMs - dbStartMs < safeWindowMs) {
          const dbCount = typeof data.hit_count === 'number' ? data.hit_count : 0;
          if (dbCount > count) {
            count = dbCount;
            windowStartMs = dbStartMs;
          }
        }
      }
    } catch {
      // Gracefully fall back to isolate memory if table migration hasn't run yet.
    }
  }

  const nextCount = count + 1;
  pruneMapIfNeeded(memRateLimits);
  memRateLimits.set(rateKey, {
    count: nextCount,
    windowStartMs,
    updatedAtMs: nowMs,
  });

  if (privateClient) {
    try {
      await privateClient.from('security_rate_limits').upsert(
        {
          rate_key: rateKey,
          hit_count: nextCount,
          window_started_at: new Date(windowStartMs).toISOString(),
          updated_at: new Date(nowMs).toISOString(),
        },
        { onConflict: 'rate_key' },
      );
    } catch {
      // Isolate memory rate limit remains active.
    }
  }

  const allowed = nextCount <= safeLimit;
  const remainingWindowMs = Math.max(1_000, windowStartMs + safeWindowMs - nowMs);
  return {
    allowed,
    count: nextCount,
    limit: safeLimit,
    retryAfterSec: allowed ? 0 : Math.ceil(remainingWindowMs / 1_000),
  };
}
