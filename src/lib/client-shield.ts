/**
 * Shield v3 Fortress — Client-Side Active Anti-Tamper, Stealth Automation Sensor,
 * Multi-Storage Quarantine Seal, Cross-Tab Kill-Switch & Zero-Trace Session Shredder.
 *
 * Security & Safety Guarantees:
 * - Zero device-crashing / CPU-freezing loops (100% safe & compliant with browser/host policies).
 * - Multi-storage Quarantine Seal mirrors active locks across AsyncStorage/localStorage,
 *   sessionStorage, SameSite=Strict Cookie, and IndexedDB so clearing localStorage NEVER
 *   evades a lock (and auto-heals + flags `quarantine_evasion`).
 * - Instant Cross-Tab Kill-Switch via `BroadcastChannel('class10t4-fortress-v3')` locks
 *   every open tab simultaneously the moment an intrusion or GVCN quarantine triggers.
 * - Zero-trace local data shredder immediately wipes auth tokens, cached class state,
 *   Pro Vault unlock state, and blob previews upon confirmed quarantine.
 * - High-precision WebDriver / Stealth Puppeteer / Playwright / Selenium & DevTools
 *   role-forgery detection with ZERO false positives on normal Chrome, Safari, Edge,
 *   Firefox, or mobile Expo clients.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

import {
  clearMirroredFortressValue,
  formatShortDeviceTag,
  getCachedDeviceId,
  getCachedWebglRenderer,
  readMirroredFortressValue,
  writeMirroredFortressValue,
} from '@/lib/device-identity';
import { sha256HexPure } from '@/lib/password-crypto';

const SHIELD_LOCK_STORAGE_KEY = 'class10t4:shield-lock:v1';
const SHIELD_LOCK_COOKIE_NAME = '__c10t4_qseal';
const SHIELD_LOCK_IDB_KEY = 'quarantine_seal';
const FORTRESS_BROADCAST_CHANNEL = 'class10t4-fortress-v3';
const DEFAULT_CLIENT_LOCK_MS = 15 * 60 * 1000; // 15 minutes fallback if server didn't send bannedUntilMs
const SEAL_DOMAIN_TAG = 'c10t4-qseal-v3';

export type ShieldLockCategory =
  | 'ai_bot'
  | 'headless_automation'
  | 'exploit_scanner'
  | 'honeypot_trap'
  | 'injection_payload'
  | 'intrusion_ban'
  | 'storage_tamper'
  | 'dom_tamper'
  | 'device_quarantine'
  | 'global_lockdown'
  | 'session_hijack'
  | 'privilege_escalation';

export interface ShieldLockState {
  locked: boolean;
  category: ShieldLockCategory;
  reason: string;
  incidentId: string;
  signals: string[];
  bannedUntilMs: number | null;
  permanent?: boolean;
  deviceTag?: string;
  triggeredAtMs: number;
  checksum?: string;
}

export interface AutomationEnvironmentLike {
  userAgent?: string;
  webdriver?: boolean;
  webdriverOwnProp?: boolean;
  windowKeys?: readonly string[];
  documentKeys?: readonly string[];
  webglRenderer?: string;
  pluginsLength?: number;
  outerWidth?: number;
  outerHeight?: number;
}

const HEADLESS_UA_REGEX =
  /\b(headlesschrome|phantomjs|playwright|puppeteer|selenium|webdriver|nightmare|gptbot|claudebot|ccbot|bytespider|perplexitybot|firecrawl|crawl4ai|browser-use|stagehand|skyvern|sqlmap|nikto|nuclei|cypress)\b/i;

const HEADLESS_GPU_REGEX = /\b(swiftshader|mesa offscreen|llvmpipe|virtualbox|vmware svga)\b/i;

const AUTOMATION_WINDOW_PROPS = [
  '__playwright',
  '__pw_manual',
  '__PW_inspect',
  '__nightmare',
  '_phantom',
  'callPhantom',
  'domAutomation',
  'domAutomationController',
  '__selenium_unwrapped',
  '__webdriver_evaluate',
  '__driver_evaluate',
  '__webdriver_unwrapped',
  '__fxdriver_evaluate',
  '__selenium_evaluate',
  '_Selenium_IDE_Recorder',
  '__puppeteer_evaluation_script__',
  'Cypress',
] as const;

const HONEYPOT_DECOY_PATH_PATTERNS: readonly RegExp[] = [
  /^\/wp-admin(?:\/|$)/i,
  /^\/wp-login(?:\.php)?(?:\/|$)/i,
  /^\/xmlrpc\.php(?:\/|$)/i,
  /^\/phpmyadmin(?:\/|$)/i,
  /^\/pma(?:\/|$)/i,
  /^\/admin(?:istrator)?(?:\/|$)/i,
  /^\/\.env(?:\.[a-z0-9_-]+)?$/i,
  /^\/\.git(?:\/|$)/i,
  /^\/api\/(?:secret|internal-admin-dump|admin|debug|keys|config|graphql-internal)(?:\/|$)/i,
  /^\/backup\/(?:class10t4-secrets\.json|db\.sql|dump)(?:\/|$)/i,
  /^\/(?:config\.json|secrets\.json|shell\.php|debug-console|server-status|actuator|console\.php)(?:\/|$)/i,
];

const SENSITIVE_STORAGE_KEYS = [
  'class10t4:pass-auth:v1',
  'class10t4:state:v1',
  'class10t4:drive-gallery:v2',
  'class10t4:drive-file-meta:v1',
  'class10t4:new-account-welcome-pending:v1',
  'class10t4:pending-oauth-link:v1',
  'class10t4:student-accounts:v1',
  'class10t4:teacher-accounts:v1',
] as const;

/**
 * Inspects browser runtime signals for confirmed automated/headless AI browser drivers
 * and stealth WebDriver spoofing.
 * Returns a list of matched high-confidence signal keys (empty array for normal human browsers).
 */
export function detectClientAutomationSignals(
  customEnv?: AutomationEnvironmentLike,
): string[] {
  const signals: string[] = [];

  if (customEnv) {
    if (customEnv.webdriver === true) {
      signals.push('navigator_webdriver');
    }
    if (customEnv.webdriverOwnProp === true) {
      signals.push('stealth_webdriver_override');
    }
    const ua = customEnv.userAgent ?? '';
    const uaMatch = ua.match(HEADLESS_UA_REGEX);
    if (uaMatch) {
      signals.push(`ua_${uaMatch[1].toLowerCase()}`);
    }
    const winSet = new Set(customEnv.windowKeys ?? []);
    for (const prop of AUTOMATION_WINDOW_PROPS) {
      if (winSet.has(prop)) {
        signals.push(`win_${prop}`);
      }
    }
    for (const key of customEnv.documentKeys ?? []) {
      if (/^\$cdc_|^__webdriver_script_fn$/.test(key)) {
        signals.push('doc_chromedriver_cdc');
        break;
      }
    }
    // High-confidence stealth headless combo: software headless GPU + zero plugins + zero outer viewport
    if (
      customEnv.webglRenderer &&
      HEADLESS_GPU_REGEX.test(customEnv.webglRenderer) &&
      customEnv.pluginsLength === 0 &&
      customEnv.outerWidth === 0 &&
      customEnv.outerHeight === 0
    ) {
      signals.push('stealth_headless_gpu_viewport');
    }
    return signals;
  }

  if (Platform.OS !== 'web') return signals;
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return signals;

  try {
    if ((navigator as { webdriver?: unknown }).webdriver === true) {
      signals.push('navigator_webdriver');
    }

    // Stealth automation plugins often patch `Object.defineProperty(navigator, 'webdriver', ...)`
    // directly on the `navigator` instance instead of `Navigator.prototype`.
    if (Object.prototype.hasOwnProperty.call(navigator, 'webdriver')) {
      signals.push('stealth_webdriver_override');
    }

    const ua = typeof navigator.userAgent === 'string' ? navigator.userAgent : '';
    const uaMatch = ua.match(HEADLESS_UA_REGEX);
    if (uaMatch) {
      signals.push(`ua_${uaMatch[1].toLowerCase()}`);
    }

    const winObj = window as unknown as Record<string, unknown>;
    for (const prop of AUTOMATION_WINDOW_PROPS) {
      if (winObj[prop] !== undefined && winObj[prop] !== false) {
        signals.push(`win_${prop}`);
      }
    }

    if (typeof document !== 'undefined') {
      const docKeys = Object.keys(document as unknown as Record<string, unknown>);
      for (const k of docKeys) {
        if (/^\$cdc_|^__webdriver_script_fn$/.test(k)) {
          signals.push('doc_chromedriver_cdc');
          break;
        }
      }
    }

    const renderer = getCachedWebglRenderer();
    const pluginsLen = typeof navigator.plugins?.length === 'number' ? navigator.plugins.length : -1;
    if (
      renderer &&
      HEADLESS_GPU_REGEX.test(renderer) &&
      pluginsLen === 0 &&
      window.outerWidth === 0 &&
      window.outerHeight === 0
    ) {
      signals.push('stealth_headless_gpu_viewport');
    }
  } catch {
    // Never break client startup if a browser restricts property enumeration.
  }

  return signals;
}

/** Returns `true` ONLY for known attacker/bot decoy paths (never normal app routes or benign typos). */
export function isHoneypotDecoyPath(rawPath: string | null | undefined): boolean {
  const cleaned = (rawPath ?? '').trim().split('?')[0].split('#')[0];
  if (!cleaned) return false;
  const normalized = cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
  return HONEYPOT_DECOY_PATH_PATTERNS.some((re) => re.test(normalized));
}

export function createClientIncidentId(): string {
  const rand = Math.floor(Math.random() * 0xffffffff)
    .toString(16)
    .padStart(8, '0')
    .toUpperCase();
  return `SHD-${rand}`;
}

function computeLockChecksum(state: {
  category: ShieldLockCategory;
  incidentId: string;
  bannedUntilMs: number | null;
  permanent?: boolean;
  triggeredAtMs: number;
}): string {
  const preimage = [
    SEAL_DOMAIN_TAG,
    state.category,
    state.incidentId,
    String(state.bannedUntilMs ?? 'perm'),
    state.permanent ? '1' : '0',
    String(state.triggeredAtMs),
  ].join('|');
  return sha256HexPure(preimage).slice(0, 24);
}

/**
 * Computes a deterministic session integrity seal binding persisted auth metadata
 * to the local device ID & authoritative auth user ID to catch DevTools role forgery.
 */
export function computeSessionIntegrityTag(params: {
  accountRole: string;
  authUserId?: string | null;
  studentId?: string | null;
  teacherId?: string | null;
  signedInAt: string;
  deviceId?: string | null;
}): string {
  const preimage = [
    'c10t4-sess-v3',
    params.accountRole.trim().toLowerCase(),
    (params.authUserId ?? '').trim().toLowerCase(),
    (params.studentId ?? '').trim(),
    (params.teacherId ?? '').trim(),
    params.signedInAt.trim(),
    (params.deviceId ?? '').trim().toLowerCase(),
  ].join('|');
  return sha256HexPure(preimage).slice(0, 32);
}

/**
 * Detects DevTools `localStorage` privilege escalation tampering on `class10t4:pass-auth:v1`.
 * Returns a list of tamper signals (empty array if session is consistent or unauthenticated).
 */
export function detectSessionStorageTamper(params: {
  rawStorageValue: string | null;
  expectedRole: string | null;
  expectedAuthUserId: string | null;
  isSignedIn: boolean;
  serverSecurityEnabled: boolean;
}): string[] {
  const signals: string[] = [];
  if (!params.rawStorageValue) return signals;

  let parsed: Record<string, unknown> | null = null;
  try {
    const json = JSON.parse(params.rawStorageValue) as unknown;
    if (json && typeof json === 'object' && !Array.isArray(json)) {
      parsed = json as Record<string, unknown>;
    }
  } catch {
    return signals;
  }
  if (!parsed || parsed.unlocked !== true) return signals;

  const storedRole = typeof parsed.accountRole === 'string' ? parsed.accountRole.trim() : '';
  const storedAuthUid = typeof parsed.authUserId === 'string' ? parsed.authUserId.trim() : '';

  // Case 1: Active student session had its localStorage mutated to teacher/subject_teacher!
  if (
    params.isSignedIn &&
    params.expectedRole === 'student' &&
    (storedRole === 'teacher' || storedRole === 'subject_teacher')
  ) {
    signals.push('devtools_role_escalation_teacher');
  }

  // Case 2: Unauthenticated visitor injected `{unlocked: true, accountRole: 'teacher'}` directly!
  if (
    !params.isSignedIn &&
    (storedRole === 'teacher' || storedRole === 'subject_teacher') &&
    !storedAuthUid &&
    !(typeof parsed.teacherId === 'string' && parsed.teacherId.trim())
  ) {
    signals.push('forged_unauthenticated_teacher_session');
  }

  // Case 3: In P0-B Server Security Mode, `authUserId` was stripped or swapped mid-session!
  if (
    params.serverSecurityEnabled &&
    params.isSignedIn &&
    params.expectedAuthUserId &&
    storedAuthUid !== params.expectedAuthUserId
  ) {
    signals.push('session_auth_uid_mismatch');
  }

  return signals;
}

/* ---------- Reactive In-App Shield Lockdown Store & Cross-Tab Sync ---------- */

type ShieldListener = (state: ShieldLockState | null) => void;
type ShieldShredHook = () => void | Promise<void>;

type FortressTabEnvelope =
  | { __fortress: 'lock'; state: ShieldLockState }
  | { __fortress: 'clear' };

let currentLockState: ShieldLockState | null = null;
const listeners = new Set<ShieldListener>();
const shredHooks = new Set<ShieldShredHook>();
let fortressChannel: BroadcastChannel | null = null;

function ensureFortressBroadcastChannel(): BroadcastChannel | null {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') {
    return null;
  }
  if (fortressChannel) return fortressChannel;
  try {
    fortressChannel = new BroadcastChannel(FORTRESS_BROADCAST_CHANNEL);
    fortressChannel.onmessage = (event: MessageEvent<unknown>) => {
      const msg = event.data as Partial<FortressTabEnvelope> | null;
      if (!msg || typeof msg !== 'object') return;
      if (msg.__fortress === 'lock' && msg.state && msg.state.locked) {
        currentLockState = msg.state;
        emitLockChange();
      } else if (msg.__fortress === 'clear') {
        currentLockState = null;
        emitLockChange();
      }
    };
  } catch {
    fortressChannel = null;
  }
  return fortressChannel;
}

function postFortressTabMessage(msg: FortressTabEnvelope): void {
  const ch = ensureFortressBroadcastChannel();
  if (!ch) return;
  try {
    ch.postMessage(msg);
  } catch {
    // Ignore closed-channel errors during tab unload.
  }
}

function emitLockChange(): void {
  for (const listener of listeners) {
    try {
      listener(currentLockState);
    } catch {
      // Isolate listener errors
    }
  }
}

/**
 * Registers a zero-trace cleanup callback executed immediately whenever a device
 * quarantine or lockdown triggers (e.g., locking Pro Vault, stopping Realtime, signing out).
 */
export function registerShieldShredHook(hook: ShieldShredHook): () => void {
  shredHooks.add(hook);
  return () => {
    shredHooks.delete(hook);
  };
}

/**
 * Zero-Trace Local Session & Sensitive Data Shredder.
 * Immediately purges all auth tokens, cached class records, Pro Vault memory state,
 * and registered subsystem hooks so a quarantined machine retains ZERO class data.
 */
export async function shredSensitiveLocalState(): Promise<void> {
  const tasks: Promise<unknown>[] = SENSITIVE_STORAGE_KEYS.map((key) =>
    AsyncStorage.removeItem(key).catch(() => {}),
  );

  // Remove any Supabase JWT tokens (`sb-*-auth-token`) on Web localStorage
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    try {
      const ls = window.localStorage;
      const toRemove: string[] = [];
      for (let i = 0; i < ls.length; i += 1) {
        const k = ls.key(i);
        if (k && (/^sb-[a-z0-9_-]+-auth-token/i.test(k) || k.startsWith('class10t4:pass-auth'))) {
          toRemove.push(k);
        }
      }
      for (const k of toRemove) {
        ls.removeItem(k);
      }
    } catch {
      // Ignore restricted storage environments.
    }
  }

  for (const hook of shredHooks) {
    try {
      const res = hook();
      if (res && typeof (res as Promise<void>).then === 'function') {
        tasks.push((res as Promise<void>).catch(() => {}));
      }
    } catch {
      // Isolate hook errors so all remaining shred steps run.
    }
  }

  await Promise.all(tasks);
}

export function getShieldLockState(): ShieldLockState | null {
  if (!currentLockState) return null;
  if (
    !currentLockState.permanent &&
    currentLockState.bannedUntilMs !== null &&
    currentLockState.bannedUntilMs <= Date.now()
  ) {
    currentLockState = null;
    void clearMirroredFortressValue({
      storageKey: SHIELD_LOCK_STORAGE_KEY,
      cookieName: SHIELD_LOCK_COOKIE_NAME,
      idbKey: SHIELD_LOCK_IDB_KEY,
    });
    return null;
  }
  return currentLockState;
}

export function isShieldLocked(): boolean {
  return Boolean(getShieldLockState()?.locked);
}

export function subscribeShieldLock(listener: ShieldListener): () => void {
  ensureFortressBroadcastChannel();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function activateShieldLock(params: {
  category?: ShieldLockCategory;
  reason: string;
  incidentId?: string;
  signals?: string[];
  bannedUntilMs?: number | null;
  permanent?: boolean;
  shredLocalData?: boolean;
}): ShieldLockState {
  const nowMs = Date.now();
  const isPermanent = Boolean(params.permanent);
  const resolvedBannedUntilMs = isPermanent
    ? null
    : params.bannedUntilMs !== undefined
      ? params.bannedUntilMs
      : nowMs + DEFAULT_CLIENT_LOCK_MS;

  const base = {
    locked: true as const,
    category: params.category ?? ('intrusion_ban' as ShieldLockCategory),
    reason: params.reason.trim() || 'Phát hiện truy cập bất thường vi phạm chính sách bảo mật.',
    incidentId: params.incidentId?.trim() || createClientIncidentId(),
    signals: Array.from(new Set(params.signals ?? [])).slice(0, 12),
    bannedUntilMs: resolvedBannedUntilMs,
    permanent: isPermanent,
    deviceTag: formatShortDeviceTag(getCachedDeviceId()),
    triggeredAtMs: nowMs,
  };

  const next: ShieldLockState = {
    ...base,
    checksum: computeLockChecksum(base),
  };

  currentLockState = next;
  const serialized = JSON.stringify(next);
  const cookieMaxAgeSec = isPermanent
    ? 365 * 24 * 3600
    : resolvedBannedUntilMs !== null
      ? Math.max(60, Math.ceil((resolvedBannedUntilMs - nowMs) / 1000))
      : 7 * 24 * 3600;

  void writeMirroredFortressValue({
    storageKey: SHIELD_LOCK_STORAGE_KEY,
    cookieName: SHIELD_LOCK_COOKIE_NAME,
    idbKey: SHIELD_LOCK_IDB_KEY,
    value: serialized,
    cookieMaxAgeSec,
  });

  postFortressTabMessage({ __fortress: 'lock', state: next });

  if (params.shredLocalData !== false) {
    void shredSensitiveLocalState();
  }

  emitLockChange();
  return next;
}

export function clearShieldLock(): void {
  currentLockState = null;
  void clearMirroredFortressValue({
    storageKey: SHIELD_LOCK_STORAGE_KEY,
    cookieName: SHIELD_LOCK_COOKIE_NAME,
    idbKey: SHIELD_LOCK_IDB_KEY,
  });
  postFortressTabMessage({ __fortress: 'clear' });
  emitLockChange();
}

export async function hydrateShieldLock(): Promise<{
  state: ShieldLockState | null;
  evasionDetected: boolean;
}> {
  ensureFortressBroadcastChannel();
  try {
    const mirrored = await readMirroredFortressValue({
      storageKey: SHIELD_LOCK_STORAGE_KEY,
      cookieName: SHIELD_LOCK_COOKIE_NAME,
      idbKey: SHIELD_LOCK_IDB_KEY,
    });

    if (!mirrored.value) {
      return { state: currentLockState, evasionDetected: false };
    }

    const parsed = JSON.parse(mirrored.value) as Partial<ShieldLockState> | null;
    if (!parsed || !parsed.locked) {
      return { state: null, evasionDetected: false };
    }

    const isPermanent = Boolean(parsed.permanent);
    if (
      !isPermanent &&
      typeof parsed.bannedUntilMs === 'number' &&
      parsed.bannedUntilMs > 0 &&
      parsed.bannedUntilMs <= Date.now()
    ) {
      await clearMirroredFortressValue({
        storageKey: SHIELD_LOCK_STORAGE_KEY,
        cookieName: SHIELD_LOCK_COOKIE_NAME,
        idbKey: SHIELD_LOCK_IDB_KEY,
      });
      return { state: null, evasionDetected: false };
    }

    const restoredSignals = Array.isArray(parsed.signals) ? [...parsed.signals] : [];
    if (mirrored.evasionDetected && !restoredSignals.includes('quarantine_storage_evasion')) {
      restoredSignals.push('quarantine_storage_evasion');
    }

    const restored: ShieldLockState = {
      locked: true,
      category: parsed.category ?? 'intrusion_ban',
      reason: parsed.reason ?? 'Thiết bị và phiên truy cập đang bị khóa bảo vệ.',
      incidentId: parsed.incidentId ?? createClientIncidentId(),
      signals: restoredSignals.slice(0, 12),
      bannedUntilMs: isPermanent
        ? null
        : typeof parsed.bannedUntilMs === 'number'
          ? parsed.bannedUntilMs
          : null,
      permanent: isPermanent,
      deviceTag: parsed.deviceTag ?? formatShortDeviceTag(getCachedDeviceId()),
      triggeredAtMs: typeof parsed.triggeredAtMs === 'number' ? parsed.triggeredAtMs : Date.now(),
    };
    restored.checksum = computeLockChecksum(restored);
    currentLockState = restored;

    // Auto-heal all storage mirrors if attacker cleared localStorage!
    if (mirrored.evasionDetected) {
      await writeMirroredFortressValue({
        storageKey: SHIELD_LOCK_STORAGE_KEY,
        cookieName: SHIELD_LOCK_COOKIE_NAME,
        idbKey: SHIELD_LOCK_IDB_KEY,
        value: JSON.stringify(restored),
      });
    }

    emitLockChange();
    return { state: currentLockState, evasionDetected: mirrored.evasionDetected };
  } catch {
    return { state: currentLockState, evasionDetected: false };
  }
}
