/**
 * Supabase client (auth + database) with resilient timeouts, global circuit
 * breaker / Retry-After awareness, and cross-platform auto-refresh lifecycle.
 *
 * - Uses an SSR-safe synchronous `window.localStorage` adapter on Web so PKCE
 *   `code_verifier` survives full-page OAuth & password-recovery redirects reliably.
 * - Uses `AsyncStorage` on iOS/Android native builds.
 * - Pauses auth auto-refresh when backgrounded/hidden on BOTH Web & Native,
 *   and never starts background refresh timers for anonymous visitors with no
 *   stored session.
 * - When the two env vars are missing, `isSupabaseConfigured` is false and the
 *   app degrades gracefully to local-only mode.
 */

import 'react-native-url-polyfill/auto';

import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';
import { makeRedirectUri } from 'expo-auth-session';
import { AppState, Platform } from 'react-native';

export const supabaseUrl = (process.env.EXPO_PUBLIC_SUPABASE_URL ?? '').trim();
export const supabaseAnonKey = (process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '').trim();

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

const webStorage = {
  getItem: (key: string): string | null => {
    if (typeof window === 'undefined') return null;
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem: (key: string, value: string): void => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // Ignore storage quota or restricted-mode errors.
    }
  },
  removeItem: (key: string): void => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.removeItem(key);
    } catch {
      // Ignore storage errors.
    }
  },
};

/* ---------- Shared Resilience: Jittered Backoff, Retry-After & Circuit Breaker ---------- */

export type CircuitState = 'closed' | 'open' | 'half-open';

export type CircuitBreakerSnapshot = {
  state: CircuitState;
  failures: number;
  openUntilMs: number;
  remainingMs: number;
};

export interface CircuitBreakerOptions {
  /** Number of consecutive transient failures before opening the circuit (default 3). */
  failureThreshold?: number;
  /** Base backoff duration in ms when opening the circuit (default 2000). */
  baseCooldownMs?: number;
  /** Maximum cooldown duration in ms (default 60000). */
  maxCooldownMs?: number;
  /** Minimum ms clamped for explicit Retry-After headers (default 1000). */
  minRetryAfterMs?: number;
  /** Maximum ms clamped for explicit Retry-After headers (default 120000). */
  maxRetryAfterMs?: number;
}

export class CircuitOpenError extends Error {
  readonly remainingMs: number;
  readonly openUntilMs: number;

  constructor(remainingMs: number, openUntilMs: number, message?: string) {
    super(
      message ??
        `Supabase circuit breaker is open; retry in ${Math.max(1, Math.ceil(remainingMs / 1000))}s`,
    );
    this.name = 'CircuitOpenError';
    this.remainingMs = Math.max(0, remainingMs);
    this.openUntilMs = openUntilMs;
  }
}

export function isTransientHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

/**
 * Parse standard HTTP `Retry-After` header (delta-seconds or HTTP-date) into ms.
 * Clamps to safe bounds so malformed headers can never stall clients indefinitely.
 */
export function parseRetryAfterMs(
  headerValue: string | null | undefined,
  nowMs = Date.now(),
  bounds?: { minMs?: number; maxMs?: number },
): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  const minMs = bounds?.minMs ?? 1_000;
  const maxMs = bounds?.maxMs ?? 120_000;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const secs = Number(trimmed);
    if (!Number.isFinite(secs) || secs < 0) return null;
    return Math.min(maxMs, Math.max(minMs, Math.round(secs * 1_000)));
  }

  const targetMs = Date.parse(trimmed);
  if (!Number.isFinite(targetMs)) return null;
  const delta = targetMs - nowMs;
  if (delta <= 0) return minMs;
  return Math.min(maxMs, Math.max(minMs, delta));
}

/**
 * Computes jittered exponential backoff delay (`base * 2^attempt`, capped at `maxMs`)
 * with symmetric/decorrelated jitter to prevent synchronized thundering-herd retries.
 */
export function computeJitteredBackoffMs(
  attempt: number,
  options?: {
    baseMs?: number;
    maxMs?: number;
    jitterRatio?: number;
    random?: () => number;
  },
): number {
  const safeAttempt = Math.max(0, Math.min(20, Math.floor(attempt)));
  const baseMs = Math.max(50, options?.baseMs ?? 1_500);
  const maxMs = Math.max(baseMs, options?.maxMs ?? 60_000);
  const jitterRatio = Math.min(0.5, Math.max(0, options?.jitterRatio ?? 0.35));
  const randFn = options?.random ?? Math.random;

  const expDelay = Math.min(maxMs, baseMs * 2 ** safeAttempt);
  if (jitterRatio === 0) return Math.round(expDelay);

  const spread = expDelay * jitterRatio;
  const offset = (randFn() * 2 - 1) * spread;
  return Math.max(50, Math.min(maxMs, Math.round(expDelay + offset)));
}

/** Detect transient network, timeout, 429, or 5xx errors (never 400/401/403/404 validation errors). */
export function isTransientError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof CircuitOpenError) return true;
  if (typeof err === 'object') {
    const rec = err as { status?: unknown; code?: unknown; name?: unknown; message?: unknown };
    if (typeof rec.status === 'number' && isTransientHttpStatus(rec.status)) {
      return true;
    }
    if (rec.name === 'AbortError' || rec.name === 'TypeError') {
      return true;
    }
    const msg = typeof rec.message === 'string' ? rec.message.toLowerCase() : '';
    if (
      msg.includes('failed to fetch') ||
      msg.includes('network request failed') ||
      msg.includes('networkerror') ||
      msg.includes('timeout') ||
      msg.includes('timed out') ||
      msg.includes('aborted') ||
      msg.includes('too many requests') ||
      msg.includes('rate limit') ||
      msg.includes('service unavailable') ||
      msg.includes('bad gateway') ||
      msg.includes('gateway timeout')
    ) {
      return true;
    }
  }
  return false;
}

export class CircuitBreaker {
  private readonly failureThreshold: number;
  private readonly baseCooldownMs: number;
  private readonly maxCooldownMs: number;
  private readonly minRetryAfterMs: number;
  private readonly maxRetryAfterMs: number;

  private failures = 0;
  private openTrips = 0;
  private openUntilMs = 0;
  private halfOpenProbeInFlight = false;
  private halfOpenProbeStartedAtMs = 0;
  private static readonly HALF_OPEN_PROBE_TIMEOUT_MS = 20_000;

  constructor(options?: CircuitBreakerOptions) {
    this.failureThreshold = Math.max(1, options?.failureThreshold ?? 3);
    this.baseCooldownMs = Math.max(250, options?.baseCooldownMs ?? 2_000);
    this.maxCooldownMs = Math.max(this.baseCooldownMs, options?.maxCooldownMs ?? 60_000);
    this.minRetryAfterMs = Math.max(250, options?.minRetryAfterMs ?? 1_000);
    this.maxRetryAfterMs = Math.max(this.minRetryAfterMs, options?.maxRetryAfterMs ?? 120_000);
  }

  private expireStaleProbeIfNeeded(nowMs: number): void {
    if (
      this.halfOpenProbeInFlight &&
      this.halfOpenProbeStartedAtMs > 0 &&
      nowMs - this.halfOpenProbeStartedAtMs >= CircuitBreaker.HALF_OPEN_PROBE_TIMEOUT_MS
    ) {
      this.halfOpenProbeInFlight = false;
      this.halfOpenProbeStartedAtMs = 0;
    }
  }

  getSnapshot(nowMs = Date.now()): CircuitBreakerSnapshot {
    if (this.openUntilMs > nowMs) {
      return {
        state: 'open',
        failures: this.failures,
        openUntilMs: this.openUntilMs,
        remainingMs: this.openUntilMs - nowMs,
      };
    }
    if (this.openUntilMs > 0) {
      return {
        state: 'half-open',
        failures: this.failures,
        openUntilMs: this.openUntilMs,
        remainingMs: 0,
      };
    }
    return {
      state: 'closed',
      failures: this.failures,
      openUntilMs: 0,
      remainingMs: 0,
    };
  }

  canRequest(nowMs = Date.now()): boolean {
    if (this.openUntilMs === 0) return true;
    if (nowMs < this.openUntilMs) return false;
    this.expireStaleProbeIfNeeded(nowMs);
    // Half-open: permit one probe request at a time.
    if (this.halfOpenProbeInFlight) return false;
    return true;
  }

  /** Reserve a half-open probe slot if currently half-open. */
  beginAttempt(nowMs = Date.now()): boolean {
    if (!this.canRequest(nowMs)) return false;
    if (this.openUntilMs > 0 && nowMs >= this.openUntilMs) {
      this.halfOpenProbeInFlight = true;
      this.halfOpenProbeStartedAtMs = nowMs;
    }
    return true;
  }

  /** Release a half-open probe slot without counting success or failure (e.g. caller abort). */
  releaseProbe(): void {
    this.halfOpenProbeInFlight = false;
    this.halfOpenProbeStartedAtMs = 0;
  }

  recordSuccess(): void {
    this.failures = 0;
    this.openTrips = 0;
    this.openUntilMs = 0;
    this.halfOpenProbeInFlight = false;
    this.halfOpenProbeStartedAtMs = 0;
  }

  recordFailure(info?: { status?: number; retryAfterMs?: number | null; nowMs?: number }): number {
    const nowMs = info?.nowMs ?? Date.now();
    this.halfOpenProbeInFlight = false;
    this.halfOpenProbeStartedAtMs = 0;
    this.failures += 1;

    const status = info?.status ?? 0;
    const explicitRetry =
      typeof info?.retryAfterMs === 'number' && Number.isFinite(info.retryAfterMs) && info.retryAfterMs > 0
        ? Math.min(this.maxRetryAfterMs, Math.max(this.minRetryAfterMs, Math.round(info.retryAfterMs)))
        : null;

    // Immediately open on explicit 429 rate-limit responses or once threshold is reached.
    if (status === 429 || explicitRetry !== null || this.failures >= this.failureThreshold) {
      const backoff = computeJitteredBackoffMs(this.openTrips, {
        baseMs: this.baseCooldownMs,
        maxMs: this.maxCooldownMs,
      });
      const cooldownMs = explicitRetry !== null ? Math.max(explicitRetry, backoff) : backoff;
      this.openTrips = Math.min(this.openTrips + 1, 10);
      this.openUntilMs = Math.max(this.openUntilMs, nowMs + cooldownMs);
      return cooldownMs;
    }

    return 0;
  }

  reset(): void {
    this.failures = 0;
    this.openTrips = 0;
    this.openUntilMs = 0;
    this.halfOpenProbeInFlight = false;
    this.halfOpenProbeStartedAtMs = 0;
  }
}

export function createCircuitBreaker(options?: CircuitBreakerOptions): CircuitBreaker {
  return new CircuitBreaker(options);
}

/** Shared global Supabase circuit breaker protecting PostgREST, GoTrue & background sync from storms. */
export const supabaseCircuitBreaker = createCircuitBreaker({
  failureThreshold: 3,
  baseCooldownMs: 2_500,
  maxCooldownMs: 60_000,
});

/**
 * Synchronously checks whether the browser already holds a Supabase Auth session
 * token in `localStorage` (zero network I/O; safe for anonymous storm gating).
 */
export function hasStoredSupabaseSession(): boolean {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return false;
  try {
    const ls = window.localStorage;
    for (let i = 0; i < ls.length; i += 1) {
      const key = ls.key(i);
      if (key && /^sb-[a-z0-9_-]+-auth-token$/i.test(key)) {
        const val = ls.getItem(key);
        if (val && val.includes('access_token')) {
          return true;
        }
      }
    }
  } catch {
    // Ignore storage access errors in restricted iframes/privacy modes.
  }
  return false;
}

/**
 * Synchronously checks whether the browser has an active local class session
 * (`class10t4:pass-auth:v1` unlocked) OR a stored Supabase JWT session.
 */
export function hasAnyStoredWebSession(): boolean {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return false;
  try {
    const rawPass = window.localStorage.getItem('class10t4:pass-auth:v1');
    if (rawPass && rawPass.includes('"unlocked":true')) {
      return true;
    }
  } catch {
    // Ignore restricted localStorage access.
  }
  return hasStoredSupabaseSession();
}

const READ_TIMEOUT_MS = 10_000;
const WRITE_TIMEOUT_MS = 15_000;

function resolveRequestMethod(input: RequestInfo | URL, init?: RequestInit): string {
  if (init?.method) return init.method.toUpperCase();
  if (typeof Request !== 'undefined' && input instanceof Request && input.method) {
    return input.method.toUpperCase();
  }
  return 'GET';
}

const fetchWithTimeout: typeof fetch = async (input, init) => {
  if (typeof AbortController === 'undefined') {
    return fetch(input, init);
  }

  const method = resolveRequestMethod(input, init);
  const timeoutMs = method === 'GET' || method === 'HEAD' ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS;
  const controller = new AbortController();
  const callerSignal =
    init?.signal ??
    (typeof Request !== 'undefined' && input instanceof Request ? input.signal : undefined);

  let timedOut = false;
  const onCallerAbort = () => {
    controller.abort();
  };

  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort();
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetch(input, {
      ...init,
      signal: controller.signal,
    });

    if (isTransientHttpStatus(response.status)) {
      const retryAfterMs = parseRetryAfterMs(response.headers?.get?.('retry-after'));
      supabaseCircuitBreaker.recordFailure({
        status: response.status,
        retryAfterMs,
      });
    } else {
      // Any non-transient HTTP response (2xx or 4xx client/RLS error) confirms server reachability
      // and must close/clear any half-open probe so the circuit never deadlocks.
      supabaseCircuitBreaker.recordSuccess();
    }

    return response;
  } catch (err) {
    // Only count timeouts or network errors toward circuit breaker; release probe on caller aborts.
    if (timedOut || !callerSignal?.aborted) {
      supabaseCircuitBreaker.recordFailure({ status: 0 });
    } else {
      supabaseCircuitBreaker.releaseProbe();
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (callerSignal) {
      callerSignal.removeEventListener('abort', onCallerAbort);
    }
  }
};

export const supabase = createClient(
  supabaseUrl || 'https://placeholder.supabase.co',
  supabaseAnonKey || 'placeholder',
  {
    global: {
      fetch: fetchWithTimeout,
    },
    auth: {
      storage: Platform.OS === 'web' ? webStorage : AsyncStorage,
      autoRefreshToken: true,
      persistSession: true,
      // OAuth on native returns tokens in the deep link, not the URL fragment.
      detectSessionInUrl: Platform.OS === 'web',
      flowType: 'pkce',
    },
  },
);

// Keep sessions fresh ONLY while the app/tab is active & visible (prevents background refresh storms).
if (Platform.OS !== 'web') {
  AppState.addEventListener('change', (state) => {
    if (state === 'active') supabase.auth.startAutoRefresh();
    else supabase.auth.stopAutoRefresh();
  });
} else if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  let hasActiveWebSession = hasStoredSupabaseSession();

  const syncWebAutoRefresh = () => {
    if (document.visibilityState === 'hidden') {
      supabase.auth.stopAutoRefresh();
    } else if (hasActiveWebSession || hasStoredSupabaseSession()) {
      supabase.auth.startAutoRefresh();
    }
  };

  document.addEventListener('visibilitychange', syncWebAutoRefresh);

  // Re-enable auto-refresh immediately after in-tab login without requiring a reload or tab switch,
  // and stop it cleanly when signed out or anonymous.
  if (isSupabaseConfigured) {
    supabase.auth.onAuthStateChange((_event, session) => {
      hasActiveWebSession = Boolean(session);
      if (hasActiveWebSession && document.visibilityState !== 'hidden') {
        supabase.auth.startAutoRefresh();
      } else {
        supabase.auth.stopAutoRefresh();
      }
    });
  }

  // Anonymous cold loads with no stored Supabase session should not spin background refresh timers.
  if (!hasActiveWebSession) {
    supabase.auth.stopAutoRefresh();
  }
}

/** Deep link / origin URL that OAuth & email-confirmation flows redirect back to. */
export function authRedirectUrl(): string {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    return `${window.location.origin}/`;
  }
  return makeRedirectUri({ scheme: 'app10t4', path: 'auth-callback' });
}

/** Redirect URL for password recovery emails (`?auth_action=recovery`). */
export function authResetPasswordRedirectUrl(): string {
  const base = authRedirectUrl();
  const separator = base.includes('?') ? '&' : '?';
  return `${base}${separator}auth_action=recovery`;
}
