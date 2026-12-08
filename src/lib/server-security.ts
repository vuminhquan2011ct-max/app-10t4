/**
 * Shield v3 Fortress Server Security Edge Function & GVCN Command Center Adapter.
 *
 * - Default (`EXPO_PUBLIC_SERVER_SECURITY_MODE` unset/`0`): keeps legacy app flow 100%
 *   compatible (`isServerSecurityEnabled() === false`).
 * - Enabled (`1` / `true`): routes Pro Vault verification, Google Drive proxy
 *   upload/delete, and Auth Gateway calls to the hardened Supabase Edge Functions
 *   (`pro-vault-verify`, `drive-proxy`, `auth-gateway`, `security-trap`) with:
 *   - Cryptographic Device ID (`X-10T4-Device-Id`) & Hardware/Browser Fingerprint
 *     (`X-10T4-Device-Fp`) headers attached automatically to every request.
 *   - Automatic in-app Fortress Quarantine & Zero-Trace Shredding whenever the server
 *     confirms an active 4D ban, blocked account, or Global Emergency Lockdown.
 *   - GVCN-only Fortress Command Center RPCs (`app_security_overview`,
 *     `app_security_quarantine_device`, `app_security_toggle_lockdown`,
 *     `app_security_unban`, `app_security_ban_manual`).
 */

import { activateShieldLock, type ShieldLockCategory } from '@/lib/client-shield';
import { getDeviceSecurityHeaders } from '@/lib/device-identity';
import { reportNonFatal } from '@/lib/logger';
import { parseWorkChallenge, solveWorkChallenge } from '@/lib/proof-of-work';
import { isSupabaseConfigured, supabase, supabaseAnonKey, supabaseUrl } from '@/lib/supabase';

const DEFAULT_EDGE_TIMEOUT_MS = 15_000;
const DRIVE_UPLOAD_EDGE_TIMEOUT_MS = 50_000;
const DRIVE_DELETE_EDGE_TIMEOUT_MS = 28_000;

const VALID_SHIELD_CATEGORIES: readonly ShieldLockCategory[] = [
  'ai_bot',
  'headless_automation',
  'exploit_scanner',
  'honeypot_trap',
  'injection_payload',
  'intrusion_ban',
  'storage_tamper',
  'dom_tamper',
  'device_quarantine',
  'global_lockdown',
  'session_hijack',
  'privilege_escalation',
];

function normalizeShieldCategory(raw: unknown, fallback: ShieldLockCategory = 'intrusion_ban'): ShieldLockCategory {
  if (typeof raw === 'string' && VALID_SHIELD_CATEGORIES.includes(raw as ShieldLockCategory)) {
    return raw as ShieldLockCategory;
  }
  return fallback;
}

/**
 * Returns `true` ONLY when `EXPO_PUBLIC_SERVER_SECURITY_MODE` is explicitly
 * set to `'1'` or `'true'`. Defaults to `false` for Zero Regression today.
 */
export function isServerSecurityEnabled(): boolean {
  const raw = (process.env.EXPO_PUBLIC_SERVER_SECURITY_MODE ?? '').trim().toLowerCase();
  return raw === '1' || raw === 'true';
}

function resolveSupabaseBaseUrl(): string {
  return (process.env.EXPO_PUBLIC_SUPABASE_URL ?? supabaseUrl ?? '').trim().replace(/\/+$/, '');
}

function resolveSupabaseAnonKey(): string {
  return (process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? supabaseAnonKey ?? '').trim();
}

function resolveEdgeFunctionUrl(functionName: string): string | null {
  const base = resolveSupabaseBaseUrl();
  if (!base) return null;
  return `${base}/functions/v1/${functionName}`;
}

async function resolveSessionAccessToken(): Promise<string | null> {
  if (!isSupabaseConfigured) return null;
  try {
    const { data, error } = await supabase.auth.getSession();
    if (error) {
      reportNonFatal('server-security', error, 'get-session-token');
      return null;
    }
    return data.session?.access_token?.trim() || null;
  } catch (err) {
    reportNonFatal('server-security', err, 'get-session-token');
    return null;
  }
}

type EdgeInvokeResult<T> = {
  ok: boolean;
  status: number;
  data: T | null;
  networkError: boolean;
  error?: string;
};

async function invokeEdgeFunction<T extends Record<string, unknown>>(
  functionName: string,
  body: Record<string, unknown>,
  options: {
    timeoutMs?: number;
    requireAuth?: boolean;
    context: string;
    integrityFlags?: readonly string[];
    suppressAutoLock?: boolean;
  },
): Promise<EdgeInvokeResult<T>> {
  const endpoint = resolveEdgeFunctionUrl(functionName);
  const anonKey = resolveSupabaseAnonKey();

  if (!endpoint || !anonKey) {
    const msg = 'Chưa cấu hình máy chủ Supabase (EXPO_PUBLIC_SUPABASE_URL / ANON_KEY).';
    return { ok: false, status: 0, data: null, networkError: true, error: msg };
  }

  const [sessionToken, deviceHeaders] = await Promise.all([
    resolveSessionAccessToken(),
    getDeviceSecurityHeaders(options.integrityFlags).catch(() => ({})),
  ]);

  if (options.requireAuth && !sessionToken) {
    return {
      ok: false,
      status: 401,
      data: null,
      networkError: false,
      error: 'Phiên đăng nhập chưa có mã xác thực Supabase JWT. Vui lòng đăng nhập lại.',
    };
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_EDGE_TIMEOUT_MS;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: anonKey,
        Authorization: `Bearer ${sessionToken ?? anonKey}`,
        ...deviceHeaders,
      },
      body: JSON.stringify(body),
      signal: controller?.signal,
    });

    const rawText = await response.text();
    let parsed: T | null = null;
    if (rawText.trim()) {
      try {
        const json = JSON.parse(rawText) as unknown;
        if (json && typeof json === 'object') {
          parsed = json as T;
        }
      } catch (parseErr) {
        reportNonFatal('server-security', parseErr, `${options.context}:parse-json`);
      }
    }

    const serverMsg =
      parsed && typeof parsed.error === 'string' && parsed.error.trim()
        ? parsed.error.trim()
        : parsed && typeof parsed.message === 'string' && parsed.message.trim()
          ? parsed.message.trim()
          : undefined;

    // Automatically trigger full-screen Fortress Quarantine & local shred on server 403 bans
    if (
      !options.suppressAutoLock &&
      response.status === 403 &&
      parsed &&
      (parsed.error === 'banned' ||
        parsed.error === 'forbidden_delete' ||
        parsed.error === 'account_blocked' ||
        parsed.error === 'global_lockdown')
    ) {
      const fallbackCat: ShieldLockCategory =
        parsed.error === 'global_lockdown' ? 'global_lockdown' : 'device_quarantine';
      const category = normalizeShieldCategory(parsed.category, fallbackCat);
      const isPermanent = Boolean(parsed.permanent);
      activateShieldLock({
        category,
        reason:
          (typeof parsed.message === 'string' && parsed.message.trim()) ||
          'Thiết bị hoặc tài khoản của bạn đã bị khóa bởi Pháo đài Bảo mật 10T4.',
        incidentId: typeof parsed.incidentId === 'string' ? parsed.incidentId : undefined,
        permanent: isPermanent,
        bannedUntilMs: isPermanent
          ? null
          : typeof parsed.bannedUntilMs === 'number' && Number.isFinite(parsed.bannedUntilMs)
            ? parsed.bannedUntilMs
            : parsed.error === 'global_lockdown'
              ? null
              : undefined,
      });
    }

    return {
      ok: response.ok,
      status: response.status,
      data: parsed,
      networkError: false,
      ...(response.ok
        ? {}
        : { error: serverMsg ?? `Máy chủ phản hồi lỗi (HTTP ${response.status}).` }),
    };
  } catch (err) {
    reportNonFatal('server-security', err, options.context);
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      status: 0,
      data: null,
      networkError: true,
      error: isAbort
        ? 'Kết nối tới máy chủ bảo mật bị quá thời gian. Vui lòng thử lại.'
        : 'Không thể kết nối tới máy chủ bảo mật. Vui lòng kiểm tra mạng và thử lại.',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/* ---------- 1. Pro Vault Server Verification (`pro-vault-verify`) ---------- */

export type ProVaultRemoteInput = {
  mode: 'password' | 'pin';
  secret: string;
  deviceId?: string;
  _hp_field?: string;
};

export type ProVaultRemoteResponse = {
  ok: boolean;
  status: number;
  networkError: boolean;
  code?: string;
  error?: string;
  lockedUntilMs?: number;
  attemptsRemaining?: number;
  vaultToken?: string;
  vaultTokenExpiresAtMs?: number;
};

export async function verifyProVaultRemote(
  input: ProVaultRemoteInput,
): Promise<ProVaultRemoteResponse> {
  const res = await invokeEdgeFunction<{
    ok?: boolean;
    error?: string;
    message?: string;
    lockedUntilMs?: number;
    attemptsRemaining?: number;
    vaultToken?: string;
    vaultTokenExpiresAtMs?: number;
  }>(
    'pro-vault-verify',
    {
      mode: input.mode,
      secret: input.secret,
      ...(input.deviceId ? { deviceId: input.deviceId } : {}),
      ...(input._hp_field ? { _hp_field: input._hp_field } : {}),
    },
    {
      timeoutMs: DEFAULT_EDGE_TIMEOUT_MS,
      requireAuth: true,
      context: `pro-vault-verify:${input.mode}`,
    },
  );

  if (res.networkError) {
    return {
      ok: false,
      status: res.status,
      networkError: true,
      error: res.error,
    };
  }

  const data = res.data;
  const ok = res.ok && data?.ok === true;
  const lockedUntilMs =
    typeof data?.lockedUntilMs === 'number' && Number.isFinite(data.lockedUntilMs)
      ? data.lockedUntilMs
      : undefined;
  const attemptsRemaining =
    typeof data?.attemptsRemaining === 'number' && Number.isFinite(data.attemptsRemaining)
      ? Math.max(0, Math.floor(data.attemptsRemaining))
      : undefined;
  const rawCode =
    typeof data?.error === 'string' && data.error.trim() ? data.error.trim() : undefined;
  const code = rawCode ?? (!res.ok && res.status === 401 ? 'unauthorized' : undefined);

  return {
    ok,
    status: res.status,
    networkError: false,
    code,
    lockedUntilMs,
    attemptsRemaining,
    vaultToken: typeof data?.vaultToken === 'string' ? data.vaultToken : undefined,
    vaultTokenExpiresAtMs:
      typeof data?.vaultTokenExpiresAtMs === 'number' && Number.isFinite(data.vaultTokenExpiresAtMs)
        ? data.vaultTokenExpiresAtMs
        : undefined,
    error: ok
      ? undefined
      : typeof data?.message === 'string' && data.message.trim()
        ? data.message.trim()
        : res.error,
  };
}

/* ---------- 2. Google Drive Proxy (`drive-proxy`) ---------- */

export type DriveProxyRemoteInput = {
  action: 'upload' | 'delete';
  payload: Record<string, unknown>;
};

export type DriveProxyRemoteResponse<T = Record<string, unknown>> = {
  ok: boolean;
  status: number;
  networkError: boolean;
  data: T | null;
  error?: string;
};

export async function callDriveProxyRemote<T extends Record<string, unknown> = Record<string, unknown>>(
  input: DriveProxyRemoteInput,
): Promise<DriveProxyRemoteResponse<T>> {
  const timeoutMs =
    input.action === 'upload' ? DRIVE_UPLOAD_EDGE_TIMEOUT_MS : DRIVE_DELETE_EDGE_TIMEOUT_MS;

  const res = await invokeEdgeFunction<T>(
    'drive-proxy',
    {
      action: input.action,
      payload: input.payload,
    },
    {
      timeoutMs,
      requireAuth: true,
      context: `drive-proxy:${input.action}`,
    },
  );

  return {
    ok: res.ok,
    status: res.status,
    networkError: res.networkError,
    data: res.data,
    error: res.error,
  };
}

/* ---------- 3. Auth Gateway (`auth-gateway`) ---------- */

/**
 * Flood Shield v4: when `auth-gateway` is under a distributed login flood it
 * answers `428 work_required` with a signed proof-of-work challenge. Solve it
 * transparently (UI stays responsive) and retry EXACTLY once, so real students
 * still sign in while every bot request now costs real CPU.
 */
async function invokeAuthGatewayWithWork<T extends Record<string, unknown>>(
  body: Record<string, unknown>,
  context: string,
): Promise<EdgeInvokeResult<T>> {
  const options = { timeoutMs: DEFAULT_EDGE_TIMEOUT_MS, requireAuth: false, context };
  const first = await invokeEdgeFunction<T>('auth-gateway', body, options);

  if (first.status !== 428 || first.data?.error !== 'work_required') {
    return first;
  }

  const challenge = parseWorkChallenge(first.data?.work);
  if (!challenge) return first;

  const workSolution = await solveWorkChallenge(challenge);
  if (workSolution === null) {
    return {
      ...first,
      error: 'Thiết bị xác minh quá lâu do hệ thống đang chống tấn công. Vui lòng thử lại.',
    };
  }

  return invokeEdgeFunction<T>(
    'auth-gateway',
    { ...body, workTicket: challenge.ticket, workSolution },
    { ...options, context: `${context}:work-retry` },
  );
}

export type AuthGatewaySessionResponse = {
  ok: boolean;
  status: number;
  networkError: boolean;
  access_token?: string;
  refresh_token?: string;
  role?: 'student' | 'teacher' | 'subject_teacher' | 'editor';
  profile?: Record<string, unknown>;
  lockedUntilMs?: number;
  error?: string;
};

export type AuthGatewayInviteResponse = {
  ok: boolean;
  status: number;
  networkError: boolean;
  role?: 'teacher' | 'subject_teacher';
  reason?: string;
  error?: string;
};

export async function callAuthGatewayLogin(input: {
  loginId: string;
  password: string;
  _hp_field?: string;
}): Promise<AuthGatewaySessionResponse> {
  const res = await invokeAuthGatewayWithWork<{
    ok?: boolean;
    access_token?: string;
    refresh_token?: string;
    role?: 'student' | 'teacher' | 'subject_teacher' | 'editor';
    profile?: Record<string, unknown>;
    lockedUntilMs?: number;
    error?: string;
    message?: string;
  }>(
    {
      action: 'login_by_id',
      loginId: input.loginId,
      password: input.password,
      ...(input._hp_field ? { _hp_field: input._hp_field } : {}),
    },
    'auth-gateway:login_by_id',
  );

  const data = res.data;
  const ok = res.ok && data?.ok === true && Boolean(data.access_token);
  return {
    ok,
    status: res.status,
    networkError: res.networkError,
    access_token: data?.access_token,
    refresh_token: data?.refresh_token,
    role: data?.role,
    profile: data?.profile,
    lockedUntilMs:
      typeof data?.lockedUntilMs === 'number' && Number.isFinite(data.lockedUntilMs)
        ? data.lockedUntilMs
        : undefined,
    error: ok ? undefined : (data?.message ?? data?.error ?? res.error),
  };
}

export async function callAuthGatewayRegister(input: {
  role: 'student' | 'teacher';
  loginId: string;
  password: string;
  fullName: string;
  email?: string;
  teacherInviteCode?: string;
  _hp_field?: string;
}): Promise<AuthGatewaySessionResponse> {
  const res = await invokeAuthGatewayWithWork<{
    ok?: boolean;
    access_token?: string;
    refresh_token?: string;
    role?: 'student' | 'teacher' | 'subject_teacher' | 'editor';
    profile?: Record<string, unknown>;
    error?: string;
    message?: string;
  }>(
    {
      action: 'register',
      role: input.role,
      loginId: input.loginId,
      password: input.password,
      fullName: input.fullName,
      ...(input.email ? { email: input.email } : {}),
      ...(input.teacherInviteCode ? { teacherInviteCode: input.teacherInviteCode } : {}),
      ...(input._hp_field ? { _hp_field: input._hp_field } : {}),
    },
    'auth-gateway:register',
  );

  const data = res.data;
  const ok = res.ok && data?.ok === true && Boolean(data.access_token);
  return {
    ok,
    status: res.status,
    networkError: res.networkError,
    access_token: data?.access_token,
    refresh_token: data?.refresh_token,
    role: data?.role,
    profile: data?.profile,
    error: ok ? undefined : (data?.message ?? data?.error ?? res.error),
  };
}

export async function callAuthGatewayVerifyTeacherInvite(
  code: string,
  options?: { consume?: boolean },
): Promise<AuthGatewayInviteResponse> {
  const res = await invokeAuthGatewayWithWork<{
    ok?: boolean;
    role?: 'teacher' | 'subject_teacher';
    reason?: string;
    error?: string;
    message?: string;
  }>(
    {
      action: 'verify_teacher_invite',
      code,
      ...(options?.consume ? { consume: true } : {}),
    },
    'auth-gateway:verify_teacher_invite',
  );

  const data = res.data;
  const ok = res.ok && data?.ok === true;
  return {
    ok,
    status: res.status,
    networkError: res.networkError,
    role: data?.role === 'teacher' || data?.role === 'subject_teacher' ? data.role : undefined,
    reason: data?.reason,
    error: ok ? undefined : (data?.reason ?? data?.message ?? data?.error ?? res.error),
  };
}

/* ---------- 4. Shield v3 Fortress Trap, Live Status Check & GVCN Command Center ---------- */

export type SecurityTrapType =
  | 'decoy_route'
  | 'honeypot_form'
  | 'headless_bot'
  | 'storage_tamper'
  | 'privilege_escalation'
  | 'dom_tamper'
  | 'quarantine_evasion';

export interface SecurityTrapReportInput {
  trapType: SecurityTrapType;
  path?: string;
  signals?: string[];
}

export interface SecurityTrapReportResponse {
  ok: boolean;
  trapped: boolean;
  teacherBypass?: boolean;
  incidentId?: string;
  permanent?: boolean;
  bannedUntilMs?: number | null;
}

/**
 * Reports confirmed honeypot/decoy route probes, stealth headless AI browsers,
 * or DevTools role/DOM tampering to `security-trap` for 4D device + IP + account quarantine.
 */
export async function reportSecurityTrapRemote(
  input: SecurityTrapReportInput,
): Promise<SecurityTrapReportResponse> {
  if (!isSupabaseConfigured) {
    return { ok: false, trapped: false };
  }

  const res = await invokeEdgeFunction<{
    ok?: boolean;
    trapped?: boolean;
    teacherBypass?: boolean;
    incidentId?: string;
    permanent?: boolean;
    bannedUntilMs?: number | null;
  }>(
    'security-trap',
    {
      action: 'trap',
      trapType: input.trapType,
      path: input.path ?? '',
      signals: (input.signals ?? []).slice(0, 12),
    },
    {
      timeoutMs: 10_000,
      requireAuth: false,
      context: `security-trap:${input.trapType}`,
      integrityFlags: input.signals,
    },
  );

  return {
    ok: res.ok,
    trapped: Boolean(res.data?.trapped || res.status === 403),
    teacherBypass: Boolean(res.data?.teacherBypass),
    incidentId: typeof res.data?.incidentId === 'string' ? res.data.incidentId : undefined,
    permanent: Boolean(res.data?.permanent),
    bannedUntilMs:
      typeof res.data?.bannedUntilMs === 'number' ? res.data.bannedUntilMs : null,
  };
}

export interface SecurityStatusCheckResponse {
  ok: boolean;
  reachable: boolean;
  banned: boolean;
  globalLockdown: boolean;
  teacherBypass: boolean;
  category?: ShieldLockCategory;
  permanent?: boolean;
  bannedUntilMs?: number | null;
  reason?: string;
}

/**
 * Authoritative 4D ban + Global Lockdown heartbeat against `security-trap` (`action: 'check_status'`).
 * Ensures wiping `localStorage` NEVER unlocks a banned machine or evades Global Panic Mode.
 */
export async function checkSecurityStatusRemote(options?: {
  loginId?: string | null;
}): Promise<SecurityStatusCheckResponse> {
  if (!isSupabaseConfigured) {
    return {
      ok: true,
      reachable: false,
      banned: false,
      globalLockdown: false,
      teacherBypass: false,
    };
  }

  const res = await invokeEdgeFunction<{
    ok?: boolean;
    banned?: boolean;
    globalLockdown?: boolean;
    teacherBypass?: boolean;
    category?: string;
    permanent?: boolean;
    bannedUntilMs?: number | null;
    reason?: string;
    message?: string;
    error?: string;
  }>(
    'security-trap',
    {
      action: 'check_status',
      ...(options?.loginId ? { loginId: options.loginId } : {}),
    },
    {
      timeoutMs: 8_000,
      requireAuth: false,
      context: 'security-trap:check_status',
      suppressAutoLock: true,
    },
  );

  if (res.networkError || res.status === 0 || res.status >= 500 || res.status === 404) {
    return {
      ok: false,
      reachable: false,
      banned: false,
      globalLockdown: false,
      teacherBypass: false,
    };
  }

  const data = res.data;
  const isLocked =
    res.status === 403 &&
    Boolean(
      data?.banned ||
        data?.globalLockdown ||
        data?.error === 'banned' ||
        data?.error === 'account_blocked' ||
        data?.error === 'global_lockdown',
    );

  return {
    ok: !isLocked,
    reachable: true,
    banned: isLocked,
    globalLockdown: Boolean(data?.globalLockdown || data?.error === 'global_lockdown'),
    teacherBypass: Boolean(data?.teacherBypass),
    category: normalizeShieldCategory(
      data?.category,
      data?.error === 'global_lockdown' ? 'global_lockdown' : 'device_quarantine',
    ),
    permanent: Boolean(data?.permanent),
    bannedUntilMs: typeof data?.bannedUntilMs === 'number' ? data.bannedUntilMs : null,
    reason:
      (typeof data?.message === 'string' && data.message.trim()) ||
      (typeof data?.reason === 'string' && data.reason.trim()) ||
      undefined,
  };
}

export type SecurityBanType = 'ip' | 'user' | 'device' | 'fp';

export interface SecurityBanItem {
  banKey: string;
  banType: SecurityBanType;
  reason: string;
  strikeCount: number;
  bannedUntil: string | null;
  permanent: boolean;
  updatedAt: string;
}

export interface SecurityDeviceItem {
  deviceHash: string;
  fpHash: string | null;
  ipHash: string | null;
  userId: string | null;
  loginId: string | null;
  displayName: string | null;
  platform: string;
  userAgent: string | null;
  country: string | null;
  riskScore: number;
  quarantined: boolean;
  quarantineReason: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface SecuritySystemLockdownState {
  active: boolean;
  reason: string | null;
  activatedAt: string | null;
}

export interface SecurityAuditLogItem {
  id: number;
  createdAt: string;
  severity: 'info' | 'warn' | 'critical';
  eventType: string;
  endpoint: string;
  ipHashPrefix: string;
  userId: string | null;
  loginId: string | null;
  detail: Record<string, unknown>;
}

export interface SecurityOverviewSnapshot {
  generatedAt: string;
  lockdown?: SecuritySystemLockdownState;
  summary: {
    totalActiveBans: number;
    devicesQuarantined?: number;
    totalDevices?: number;
    critical24h: number;
    botsCaught24h: number;
    trapsTriggered24h: number;
    totalLogs24h: number;
  };
  activeBans: SecurityBanItem[];
  devices?: SecurityDeviceItem[];
  recentLogs: SecurityAuditLogItem[];
}

/** GVCN-only RPC: fetches live active bans, connected/quarantined devices, lockdown state & forensic logs. */
export async function fetchSecurityOverviewRemote(
  maxLogs = 40,
): Promise<{ ok: boolean; data: SecurityOverviewSnapshot | null; error?: string }> {
  if (!isSupabaseConfigured) {
    return { ok: false, data: null, error: 'Chưa cấu hình kết nối máy chủ Supabase.' };
  }
  try {
    const { data, error } = await supabase.rpc('app_security_overview', {
      max_logs: maxLogs,
    });
    if (error) {
      return { ok: false, data: null, error: error.message };
    }
    return { ok: true, data: (data as SecurityOverviewSnapshot) ?? null };
  } catch (err) {
    return {
      ok: false,
      data: null,
      error: err instanceof Error ? err.message : 'Không thể tải dữ liệu Radar bảo mật.',
    };
  }
}

/** GVCN-only RPC: removes an active ban (and restores blocked profile / device quarantine status). */
export async function unbanSecurityKeyRemote(
  banKey: string,
): Promise<{ ok: boolean; removed?: boolean; restoredProfile?: boolean; error?: string }> {
  if (!isSupabaseConfigured) {
    return { ok: false, error: 'Chưa cấu hình kết nối máy chủ Supabase.' };
  }
  try {
    const { data, error } = await supabase.rpc('app_security_unban', {
      target_ban_key: banKey,
    });
    if (error) {
      return { ok: false, error: error.message };
    }
    const parsed = (data ?? {}) as { ok?: boolean; removed?: boolean; restoredProfile?: boolean };
    return {
      ok: Boolean(parsed.ok ?? true),
      removed: Boolean(parsed.removed),
      restoredProfile: Boolean(parsed.restoredProfile),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Không thể gỡ khóa đối tượng này.',
    };
  }
}

/** GVCN-only RPC: manually bans an IP, Device, Fingerprint, or User key (`<=0` hours = permanent). */
export async function banSecurityKeyManualRemote(params: {
  banKey: string;
  banType?: SecurityBanType;
  reason?: string;
  durationHours?: number;
}): Promise<{ ok: boolean; error?: string }> {
  if (!isSupabaseConfigured) {
    return { ok: false, error: 'Chưa cấu hình kết nối máy chủ Supabase.' };
  }
  try {
    const { error } = await supabase.rpc('app_security_ban_manual', {
      target_ban_key: params.banKey,
      target_ban_type: params.banType ?? 'device',
      ban_reason: params.reason ?? 'GVCN khóa thủ công',
      duration_hours: params.durationHours ?? 24,
    });
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Không thể áp dụng lệnh khóa.',
    };
  }
}

/**
 * GVCN-only 1-Tap Full Machine Quarantine RPC:
 * Simultaneously bans Device ID + Hardware Fingerprint + IP + User Account and blocks profile!
 */
export async function quarantineDeviceRemote(params: {
  deviceHash: string;
  fpHash?: string | null;
  ipHash?: string | null;
  userId?: string | null;
  reason?: string;
  durationHours?: number;
}): Promise<{ ok: boolean; error?: string }> {
  if (!isSupabaseConfigured) {
    return { ok: false, error: 'Chưa cấu hình kết nối máy chủ Supabase.' };
  }
  try {
    const { error } = await supabase.rpc('app_security_quarantine_device', {
      target_device_hash: params.deviceHash,
      target_fp_hash: params.fpHash ?? null,
      target_ip_hash: params.ipHash ?? null,
      target_user_id: params.userId ?? null,
      ban_reason: params.reason ?? 'GVCN kích hoạt Khóa máy từ Trung tâm Pháo đài 10T4',
      duration_hours: params.durationHours ?? 0,
    });
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Không thể kích hoạt lệnh Khóa máy.',
    };
  }
}

/**
 * GVCN-only Global Emergency Panic Mode Toggle RPC:
 * Instantly freezes or resumes all non-GVCN database, Edge Function, and live client access.
 */
export async function toggleGlobalLockdownRemote(
  enable: boolean,
  reason?: string,
): Promise<{ ok: boolean; active?: boolean; error?: string }> {
  if (!isSupabaseConfigured) {
    return { ok: false, error: 'Chưa cấu hình kết nối máy chủ Supabase.' };
  }
  try {
    const { data, error } = await supabase.rpc('app_security_toggle_lockdown', {
      enable_lockdown: enable,
      lockdown_reason:
        reason?.trim() ||
        (enable
          ? 'GVCN đã bật Phong tỏa Khẩn cấp toàn hệ thống Lớp 10T4 để ngăn chặn xâm nhập.'
          : ''),
    });
    if (error) return { ok: false, error: error.message };
    const parsed = (data ?? {}) as { active?: boolean };
    return { ok: true, active: Boolean(parsed.active ?? enable) };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Không thể thay đổi trạng thái Phong tỏa Khẩn cấp.',
    };
  }
}
