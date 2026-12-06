/**
 * Shield v3 Fortress — Resilient Device Identity, Deterministic Hardware/Browser
 * Fingerprint & Multi-Storage Quarantine Mirror.
 *
 * Security guarantees:
 * - Generates a CSPRNG 128-bit Device ID (`dev_<32-hex>`) mirrored redundantly
 *   across AsyncStorage/localStorage, sessionStorage, SameSite=Strict Cookie,
 *   and IndexedDB on Web so wiping localStorage alone NEVER resets identity.
 * - Computes a deterministic, privacy-safe SHA-256 Hardware/Runtime Fingerprint
 *   (`c10t4-fp-v3:`) from stable device characteristics (screen geometry, GPU/WebGL
 *   renderer, CPU core count, timezone, platform) so even after a full browser
 *   storage wipe AND IP/4G rotation, the banned machine still matches `fp:<hash>`
 *   on the server.
 * - 100% safe, zero hardware-harming operations, and fully compatible with Web,
 *   iOS/Android Expo Go, SSR, and Node unit tests.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import { Platform } from 'react-native';

import { sha256HexPure } from '@/lib/password-crypto';

const DEVICE_ID_STORAGE_KEY = 'class10t4:device-id:v3';
const DEVICE_ID_COOKIE_NAME = '__c10t4_did';
const IDB_NAME = 'class10t4_fortress_v3';
const IDB_STORE = 'kv';
const VALID_DEVICE_ID_REGEX = /^dev_[0-9a-f]{16,40}$/i;

export interface FingerprintSignals {
  platform: string;
  osVersion?: string;
  userAgentFamily?: string;
  language?: string;
  timezone?: string;
  hardwareConcurrency?: number;
  deviceMemory?: number;
  maxTouchPoints?: number;
  screenSpec?: string;
  webglVendor?: string;
  webglRenderer?: string;
  canvasHash?: string;
}

export interface DeviceIdentitySnapshot {
  deviceId: string;
  deviceFp: string;
  platform: string;
  webglRenderer: string | null;
  shortTag: string;
}

let cachedDeviceId: string | null = null;
let cachedDeviceFp: string | null = null;
let cachedWebglRenderer: string | null = null;
let identityPromise: Promise<DeviceIdentitySnapshot> | null = null;

function isWebRuntime(): boolean {
  return Platform.OS === 'web' && typeof window !== 'undefined';
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function generateSecureDeviceId(): string {
  try {
    const bytes = Crypto.getRandomBytes(16);
    return `dev_${bytesToHex(bytes)}`;
  } catch {
    if (typeof globalThis.crypto?.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      globalThis.crypto.getRandomValues(bytes);
      return `dev_${bytesToHex(bytes)}`;
    }
    // Ultimate deterministic-length fallback for minimal runtimes
    const seed = `${Date.now()}:${Math.random()}:${Math.random()}`;
    return `dev_${sha256HexPure(seed).slice(0, 32)}`;
  }
}

/* ---------- Web Cookie & IndexedDB Mirror Helpers (All Fail-Safe) ---------- */

function readCookie(name: string): string | null {
  if (!isWebRuntime() || typeof document === 'undefined') return null;
  try {
    const raw = document.cookie ?? '';
    if (!raw) return null;
    const prefix = `${name}=`;
    for (const part of raw.split(';')) {
      const trimmed = part.trim();
      if (trimmed.startsWith(prefix)) {
        return decodeURIComponent(trimmed.slice(prefix.length));
      }
    }
  } catch {
    // Ignore restricted cookie contexts (e.g. sandboxed iframes).
  }
  return null;
}

function writeCookie(name: string, value: string, maxAgeSec: number): void {
  if (!isWebRuntime() || typeof document === 'undefined') return;
  try {
    const secure = window.location?.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${name}=${encodeURIComponent(value)}; Max-Age=${Math.max(0, Math.floor(maxAgeSec))}; Path=/; SameSite=Strict${secure}`;
  } catch {
    // Ignore restricted cookie contexts.
  }
}

function clearCookie(name: string): void {
  writeCookie(name, '', 0);
}

function openFortressIdb(): Promise<IDBDatabase | null> {
  if (!isWebRuntime() || typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readIdbValue(key: string): Promise<string | null> {
  const db = await openFortressIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => {
        resolve(typeof req.result === 'string' ? req.result : null);
      };
      req.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
      tx.onerror = () => db.close();
      tx.onabort = () => db.close();
    } catch {
      try {
        db.close();
      } catch {
        // Ignore close error.
      }
      resolve(null);
    }
  });
}

async function writeIdbValue(key: string, value: string): Promise<void> {
  const db = await openFortressIdb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(value, key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    } catch {
      try {
        db.close();
      } catch {
        // Ignore close error.
      }
      resolve();
    }
  });
}

async function deleteIdbValue(key: string): Promise<void> {
  const db = await openFortressIdb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    } catch {
      try {
        db.close();
      } catch {
        // Ignore close error.
      }
      resolve();
    }
  });
}

/**
 * Mirrors a security record redundantly across AsyncStorage/localStorage,
 * sessionStorage, SameSite=Strict Cookie, and IndexedDB on Web.
 */
export async function writeMirroredFortressValue(params: {
  storageKey: string;
  cookieName?: string;
  idbKey?: string;
  value: string;
  cookieMaxAgeSec?: number;
}): Promise<void> {
  const tasks: Promise<unknown>[] = [
    AsyncStorage.setItem(params.storageKey, params.value).catch(() => {}),
  ];

  if (isWebRuntime()) {
    try {
      window.sessionStorage?.setItem(params.storageKey, params.value);
    } catch {
      // Ignore private mode restrictions.
    }
    if (params.cookieName) {
      writeCookie(params.cookieName, params.value, params.cookieMaxAgeSec ?? 7 * 24 * 3600);
    }
    if (params.idbKey) {
      tasks.push(writeIdbValue(params.idbKey, params.value));
    }
  }

  await Promise.all(tasks);
}

/**
 * Reads a mirrored fortress record from ALL available storage engines.
 * Reports `evasionDetected: true` if primary storage was wiped while a secondary
 * mirror (IndexedDB / Cookie / sessionStorage) still preserved the record.
 */
export async function readMirroredFortressValue(params: {
  storageKey: string;
  cookieName?: string;
  idbKey?: string;
}): Promise<{ value: string | null; evasionDetected: boolean; source: string | null }> {
  const primary = await AsyncStorage.getItem(params.storageKey).catch(() => null);
  let sessionVal: string | null = null;
  let cookieVal: string | null = null;
  let idbVal: string | null = null;

  if (isWebRuntime()) {
    try {
      sessionVal = window.sessionStorage?.getItem(params.storageKey) ?? null;
    } catch {
      sessionVal = null;
    }
    if (params.cookieName) {
      cookieVal = readCookie(params.cookieName);
    }
    if (params.idbKey) {
      idbVal = await readIdbValue(params.idbKey);
    }
  }

  const resolved = primary || idbVal || cookieVal || sessionVal || null;
  const source = primary
    ? 'primary'
    : idbVal
      ? 'indexeddb'
      : cookieVal
        ? 'cookie'
        : sessionVal
          ? 'session'
          : null;

  // Primary storage was cleared while a secondary mirror survived -> storage wipe evasion!
  const evasionDetected = Boolean(!primary && resolved);

  return { value: resolved, evasionDetected, source };
}

/** Clears a mirrored fortress record from all storage engines cleanly (e.g. after server unban). */
export async function clearMirroredFortressValue(params: {
  storageKey: string;
  cookieName?: string;
  idbKey?: string;
}): Promise<void> {
  const tasks: Promise<unknown>[] = [
    AsyncStorage.removeItem(params.storageKey).catch(() => {}),
  ];

  if (isWebRuntime()) {
    try {
      window.sessionStorage?.removeItem(params.storageKey);
    } catch {
      // Ignore storage errors.
    }
    if (params.cookieName) {
      clearCookie(params.cookieName);
    }
    if (params.idbKey) {
      tasks.push(deleteIdbValue(params.idbKey));
    }
  }

  await Promise.all(tasks);
}

/* ---------- Deterministic Hardware & Runtime Fingerprint ---------- */

function probeWebglInfo(): { vendor: string; renderer: string } {
  if (!isWebRuntime() || typeof document === 'undefined') {
    return { vendor: '', renderer: '' };
  }
  try {
    const canvas = document.createElement('canvas');
    const gl =
      (canvas.getContext('webgl') as WebGLRenderingContext | null) ||
      (canvas.getContext('experimental-webgl') as WebGLRenderingContext | null);
    if (!gl) return { vendor: '', renderer: '' };

    const debugExt = gl.getExtension('WEBGL_debug_renderer_info');
    const vendor = debugExt
      ? String(gl.getParameter(debugExt.UNMASKED_VENDOR_WEBGL) ?? '')
      : String(gl.getParameter(gl.VENDOR) ?? '');
    const renderer = debugExt
      ? String(gl.getParameter(debugExt.UNMASKED_RENDERER_WEBGL) ?? '')
      : String(gl.getParameter(gl.RENDERER) ?? '');

    return {
      vendor: vendor.trim().slice(0, 120),
      renderer: renderer.trim().slice(0, 160),
    };
  } catch {
    return { vendor: '', renderer: '' };
  }
}

function probeCanvasSignature(): string {
  if (!isWebRuntime() || typeof document === 'undefined') return '';
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 200;
    canvas.height = 40;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.textBaseline = 'top';
    ctx.font = '14px Arial, sans-serif';
    ctx.fillStyle = '#0F172A';
    ctx.fillRect(0, 0, 200, 40);
    ctx.fillStyle = '#F59E0B';
    ctx.fillText('10T4-Fortress-FP-v3', 8, 10);
    ctx.strokeStyle = '#38BDF8';
    ctx.beginPath();
    ctx.arc(170, 20, 12, 0, Math.PI * 1.5);
    ctx.stroke();
    const dataUrl = canvas.toDataURL();
    return dataUrl ? sha256HexPure(dataUrl).slice(0, 24) : '';
  } catch {
    return '';
  }
}

function extractUaFamily(ua: string): string {
  const lower = ua.toLowerCase();
  if (lower.includes('edg/')) return 'edge';
  if (lower.includes('opr/') || lower.includes('opera')) return 'opera';
  if (lower.includes('firefox/')) return 'firefox';
  if (lower.includes('chrome/') || lower.includes('crios/')) return 'chrome';
  if (lower.includes('safari/')) return 'safari';
  return lower.slice(0, 32) || 'unknown';
}

/**
 * Pure deterministic SHA-256 fingerprint generator from normalized hardware/runtime signals.
 * Exported separately for deterministic unit testing.
 */
export function computeDeterministicFingerprint(signals: FingerprintSignals): string {
  const canonical = [
    `plat:${(signals.platform || 'unknown').trim().toLowerCase()}`,
    `osv:${(signals.osVersion || '').trim().toLowerCase()}`,
    `uaf:${(signals.userAgentFamily || '').trim().toLowerCase()}`,
    `lang:${(signals.language || '').trim().toLowerCase()}`,
    `tz:${(signals.timezone || '').trim().toLowerCase()}`,
    `cpu:${Number.isFinite(signals.hardwareConcurrency) ? Math.floor(signals.hardwareConcurrency!) : 0}`,
    `mem:${Number.isFinite(signals.deviceMemory) ? signals.deviceMemory : 0}`,
    `touch:${Number.isFinite(signals.maxTouchPoints) ? Math.floor(signals.maxTouchPoints!) : 0}`,
    `scr:${(signals.screenSpec || '').trim().toLowerCase()}`,
    `glv:${(signals.webglVendor || '').trim().toLowerCase()}`,
    `glr:${(signals.webglRenderer || '').trim().toLowerCase()}`,
    `cvs:${(signals.canvasHash || '').trim().toLowerCase()}`,
  ].join('|');

  return sha256HexPure(`c10t4-fp-v3:${canonical}`);
}

function collectRuntimeSignals(): { signals: FingerprintSignals; webglRenderer: string | null } {
  const timezone = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
    } catch {
      return '';
    }
  })();

  if (!isWebRuntime() || typeof navigator === 'undefined') {
    return {
      signals: {
        platform: Platform.OS,
        osVersion: String((Platform as { Version?: unknown }).Version ?? ''),
        timezone,
      },
      webglRenderer: null,
    };
  }

  const nav = navigator as Navigator & { deviceMemory?: number };
  const scr = typeof window.screen !== 'undefined' ? window.screen : undefined;
  const screenSpec = scr
    ? `${scr.width}x${scr.height}x${scr.colorDepth}@${Math.round((window.devicePixelRatio || 1) * 100)}`
    : '';
  const gl = probeWebglInfo();
  const canvasHash = probeCanvasSignature();

  return {
    signals: {
      platform: `${Platform.OS}:${nav.platform ?? ''}`,
      userAgentFamily: extractUaFamily(nav.userAgent ?? ''),
      language: nav.language ?? '',
      timezone,
      hardwareConcurrency: typeof nav.hardwareConcurrency === 'number' ? nav.hardwareConcurrency : 0,
      deviceMemory: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : 0,
      maxTouchPoints: typeof nav.maxTouchPoints === 'number' ? nav.maxTouchPoints : 0,
      screenSpec,
      webglVendor: gl.vendor,
      webglRenderer: gl.renderer,
      canvasHash,
    },
    webglRenderer: gl.renderer || null,
  };
}

export function formatShortDeviceTag(deviceId: string | null | undefined): string {
  const clean = (deviceId ?? '').replace(/^dev_/i, '').trim();
  if (!clean) return 'DEV-UNKNOWN';
  return `DEV-${clean.slice(0, 8).toUpperCase()}`;
}

/**
 * Resolves (and auto-heals across all storage layers) the device's cryptographic
 * identity & deterministic hardware/browser fingerprint.
 */
export async function getDeviceIdentity(): Promise<DeviceIdentitySnapshot> {
  if (cachedDeviceId && cachedDeviceFp) {
    return {
      deviceId: cachedDeviceId,
      deviceFp: cachedDeviceFp,
      platform: Platform.OS,
      webglRenderer: cachedWebglRenderer,
      shortTag: formatShortDeviceTag(cachedDeviceId),
    };
  }

  if (identityPromise) return identityPromise;

  identityPromise = (async () => {
    const mirrored = await readMirroredFortressValue({
      storageKey: DEVICE_ID_STORAGE_KEY,
      cookieName: DEVICE_ID_COOKIE_NAME,
      idbKey: 'device_id',
    });

    let deviceId =
      mirrored.value && VALID_DEVICE_ID_REGEX.test(mirrored.value.trim())
        ? mirrored.value.trim().toLowerCase()
        : null;

    if (!deviceId) {
      deviceId = generateSecureDeviceId();
    }

    // Always re-mirror across all stores (auto-heals any selectively wiped store).
    await writeMirroredFortressValue({
      storageKey: DEVICE_ID_STORAGE_KEY,
      cookieName: DEVICE_ID_COOKIE_NAME,
      idbKey: 'device_id',
      value: deviceId,
      cookieMaxAgeSec: 365 * 24 * 3600,
    });

    const { signals, webglRenderer } = collectRuntimeSignals();
    // On non-web runtimes with minimal hardware signals, salt fingerprint with stable deviceId
    // so two different physical phones running the same OS version never collide.
    const fpInput: FingerprintSignals =
      Platform.OS === 'web'
        ? signals
        : { ...signals, canvasHash: sha256HexPure(`native:${deviceId}`).slice(0, 24) };

    const deviceFp = computeDeterministicFingerprint(fpInput);

    cachedDeviceId = deviceId;
    cachedDeviceFp = deviceFp;
    cachedWebglRenderer = webglRenderer;

    return {
      deviceId,
      deviceFp,
      platform: Platform.OS,
      webglRenderer,
      shortTag: formatShortDeviceTag(deviceId),
    };
  })().finally(() => {
    identityPromise = null;
  });

  return identityPromise;
}

export function getCachedDeviceId(): string | null {
  return cachedDeviceId;
}

export function getCachedDeviceFp(): string | null {
  return cachedDeviceFp;
}

export function getCachedWebglRenderer(): string | null {
  return cachedWebglRenderer;
}

/**
 * Builds the Fortress device security headers attached to every Edge Function call.
 */
export async function getDeviceSecurityHeaders(
  integrityFlags?: readonly string[],
): Promise<Record<string, string>> {
  const id = await getDeviceIdentity();
  const cleanFlags = (integrityFlags ?? [])
    .map((f) => f.trim().replace(/[^a-z0-9_:-]/gi, ''))
    .filter(Boolean)
    .slice(0, 6);

  return {
    'X-10T4-Device-Id': id.deviceId,
    'X-10T4-Device-Fp': id.deviceFp,
    'X-10T4-Platform': id.platform,
    ...(cleanFlags.length > 0 ? { 'X-10T4-Integrity': cleanFlags.join(',') } : {}),
  };
}

/** Test-only reset helper so unit tests can isolate cached identity state cleanly. */
export function __resetDeviceIdentityCacheForTests(): void {
  cachedDeviceId = null;
  cachedDeviceFp = null;
  cachedWebglRenderer = null;
  identityPromise = null;
}
