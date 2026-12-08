/**
 * Flood Admission Control & Stateless Proof-of-Work Gate (Shield v4).
 *
 * Purpose: survive a distributed "millions of fake logins" flood where per-IP
 * rate limiting is useless because every request comes from a different IP.
 *
 * 1. `resolveAdmissionMode` turns ONE cheap global counter into a graded
 *    posture: `normal -> throttle -> challenge -> lockdown`. Normal class
 *    traffic (a few dozen logins/min) never leaves `normal`.
 * 2. Stateless HMAC-signed work tickets force each client to burn SHA-256
 *    hashes BEFORE the expensive PBKDF2 check runs (1 hash for us, 2^d for them).
 * 3. `tryAcquireAdmissionSlot` caps concurrent heavy ops per isolate so the Edge
 *    Runtime can never be CPU-starved into a total outage.
 * 4. `shouldRecordVerboseAudit` disables per-failure DB writes under pressure
 *    (removes write amplification, the classic second-stage killer).
 *
 * No DB access and no Deno-only APIs: runs in Deno Edge Runtime and Node tests.
 * Fails OPEN on missing `AUTH_WORK_SIGNING_SECRET`: concurrency/global caps stay
 * active but no challenge is demanded (locking out every student is worse).
 */

import { bytesToHex, sha256Hex, timingSafeEqualHex } from './crypto.ts';

export type AdmissionMode = 'normal' | 'throttle' | 'challenge' | 'lockdown';

export interface AdmissionPolicy {
  /** Global `auth-gateway` requests per 60s before the posture starts to rise. */
  budgetPerMinute: number;
  /** Max concurrent expensive (PBKDF2) operations per isolate. */
  maxInFlight: number;
}

export const DEFAULT_ADMISSION_POLICY: AdmissionPolicy = {
  budgetPerMinute: 600,
  maxInFlight: 24,
};

/**
 * Leading-zero-bit difficulty per posture. 2^12 ~ 4k hashes (<50ms in a browser);
 * 2^17 ~ 131k hashes per request for the attacker fleet, ~1-2s for a real student.
 */
export const WORK_DIFFICULTY_BY_MODE: Readonly<Record<AdmissionMode, number>> = {
  normal: 0,
  throttle: 12,
  challenge: 15,
  lockdown: 17,
};

export const WORK_TICKET_TTL_MS = 90_000;
export const WORK_TICKET_PREFIX = 'v1';
const MIN_WORK_SECRET_LENGTH = 16;
const MAX_WORK_DIFFICULTY = 24;
const MAX_WORK_SOLUTION = 4_294_967_295;
const RANDOM_BINDING_TAG = 'anon';
const BINDING_TAG_LENGTH = 8;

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

function isNodeTestRunner(): boolean {
  if (typeof (globalThis as { Deno?: unknown }).Deno !== 'undefined') return false;
  const proc = (
    globalThis as {
      process?: { env?: Record<string, string | undefined>; execArgv?: string[] };
    }
  ).process;
  if (!proc) return false;
  if (proc.env?.NODE_TEST_CONTEXT) return true;
  return (
    Array.isArray(proc.execArgv) &&
    proc.execArgv.some((arg) => arg === '--test' || arg.startsWith('--test-'))
  );
}

let nodeTestEphemeralSecret: string | null = null;

/** `AUTH_WORK_SIGNING_SECRET` (>= 16 chars), an ephemeral secret in Node tests, else `null`. */
function resolveWorkSigningSecret(): string | null {
  const configured = readEnvVar('AUTH_WORK_SIGNING_SECRET')?.trim() ?? '';
  if (configured.length >= MIN_WORK_SECRET_LENGTH) return configured;

  if (isNodeTestRunner()) {
    if (!nodeTestEphemeralSecret) {
      const rand = new Uint8Array(32);
      globalThis.crypto.getRandomValues(rand);
      nodeTestEphemeralSecret = bytesToHex(rand);
    }
    return nodeTestEphemeralSecret;
  }
  return null;
}

/** `true` when this deployment can actually issue & verify work tickets. */
export function isWorkChallengeEnabled(): boolean {
  return resolveWorkSigningSecret() !== null;
}

/** Reads the optional operator override `AUTH_ADMISSION_BUDGET_PER_MINUTE`. */
export function resolveAdmissionPolicy(): AdmissionPolicy {
  const raw = readEnvVar('AUTH_ADMISSION_BUDGET_PER_MINUTE')?.trim() ?? '';
  const parsed = Number(raw);
  const budget =
    raw && Number.isFinite(parsed) && parsed >= 60 && parsed <= 10_000_000
      ? Math.floor(parsed)
      : DEFAULT_ADMISSION_POLICY.budgetPerMinute;
  return { budgetPerMinute: budget, maxInFlight: DEFAULT_ADMISSION_POLICY.maxInFlight };
}

/**
 * Pure posture resolver (global requests in the current 60s window):
 * `< budget` normal, `>= budget` throttle, `>= 2x` challenge,
 * `>= 4x` or saturated concurrency -> lockdown.
 */
export function resolveAdmissionMode(input: {
  globalHitsPerMinute: number;
  policy?: AdmissionPolicy;
  inFlight?: number;
}): AdmissionMode {
  const policy = input.policy ?? DEFAULT_ADMISSION_POLICY;
  const hits = Number.isFinite(input.globalHitsPerMinute)
    ? Math.max(0, Math.floor(input.globalHitsPerMinute))
    : 0;
  const inFlight = Number.isFinite(input.inFlight)
    ? Math.max(0, Math.floor(input.inFlight ?? 0))
    : 0;
  const budget = Math.max(1, Math.floor(policy.budgetPerMinute));

  if (inFlight >= policy.maxInFlight || hits >= budget * 4) return 'lockdown';
  if (hits >= budget * 2) return 'challenge';
  if (hits >= budget) return 'throttle';
  return 'normal';
}

/** Per-failure audit writes are pure write amplification under sustained pressure. */
export function shouldRecordVerboseAudit(mode: AdmissionMode): boolean {
  return mode === 'normal' || mode === 'throttle';
}

/** Number of leading zero bits in a lowercase hex digest. */
export function countLeadingZeroBitsHex(hex: string): number {
  let bits = 0;
  for (let i = 0; i < hex.length; i += 1) {
    const nibble = parseInt(hex[i], 16);
    if (Number.isNaN(nibble)) return bits;
    if (nibble === 0) {
      bits += 4;
      continue;
    }
    if (nibble < 2) bits += 3;
    else if (nibble < 4) bits += 2;
    else if (nibble < 8) bits += 1;
    return bits;
  }
  return bits;
}

export function clampWorkDifficulty(difficulty: number): number {
  if (!Number.isFinite(difficulty)) return 0;
  return Math.max(0, Math.min(MAX_WORK_DIFFICULTY, Math.floor(difficulty)));
}

/** Difficulty to demand for the current posture (0 = no challenge). */
export function difficultyForMode(mode: AdmissionMode): number {
  if (!isWorkChallengeEnabled()) return 0;
  return clampWorkDifficulty(WORK_DIFFICULTY_BY_MODE[mode]);
}

/** Short opaque tag binding a ticket to a network identity (stops ticket pooling). */
async function bindingTag(binding: string | null | undefined): Promise<string> {
  const clean = (binding ?? '').trim();
  if (!clean) return RANDOM_BINDING_TAG;
  return (await sha256Hex(`class10t4-work:${clean}`)).slice(0, BINDING_TAG_LENGTH);
}

async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await globalThis.crypto.subtle.sign('HMAC', key, enc.encode(payload));
  return bytesToHex(new Uint8Array(sig));
}

export interface WorkTicket {
  ticket: string;
  difficulty: number;
  expiresAtMs: number;
}

/**
 * Issues a stateless signed ticket `v1.<difficulty>.<expiresAtMs>.<rand18hex>.<bindTag>.<sig>`.
 * Difficulty lives inside the signed payload, so clients can never downgrade it.
 */
export async function issueWorkTicket(params: {
  difficulty: number;
  ttlMs?: number;
  binding?: string | null;
}): Promise<WorkTicket | null> {
  const secret = resolveWorkSigningSecret();
  if (!secret) return null;

  const difficulty = clampWorkDifficulty(params.difficulty);
  const ttlMs = Math.max(5_000, Math.min(10 * 60_000, params.ttlMs ?? WORK_TICKET_TTL_MS));
  const expiresAtMs = Date.now() + ttlMs;
  const random = new Uint8Array(9);
  globalThis.crypto.getRandomValues(random);
  const tag = await bindingTag(params.binding);

  const core = [WORK_TICKET_PREFIX, String(difficulty), String(expiresAtMs), bytesToHex(random), tag].join('.');
  const sig = await hmacSha256Hex(secret, core);
  return { ticket: `${core}.${sig}`, difficulty, expiresAtMs };
}

/**
 * Verifies a solved ticket: shape, constant-time signature, expiry, identity
 * binding, then `leadingZeroBits(sha256(ticket + '.' + solution)) >= difficulty`.
 * Cost to the server: 1 HMAC + 1-2 SHA-256 — far cheaper than PBKDF2.
 */
export async function verifyWorkSolution(params: {
  ticket: unknown;
  solution: unknown;
  binding?: string | null;
}): Promise<{ ok: boolean; reason?: string; difficulty?: number }> {
  const secret = resolveWorkSigningSecret();
  if (!secret) return { ok: false, reason: 'work_challenge_unavailable' };

  const ticket = typeof params.ticket === 'string' ? params.ticket.trim() : '';
  if (!ticket || ticket.length > 300) return { ok: false, reason: 'malformed_ticket' };

  const parts = ticket.split('.');
  if (parts.length !== 6 || parts[0] !== WORK_TICKET_PREFIX) {
    return { ok: false, reason: 'malformed_ticket' };
  }
  const [, rawDifficulty, rawExpiry, randHex, ticketTag, sigHex] = parts;
  if (
    !/^\d{1,2}$/.test(rawDifficulty) ||
    !/^\d{1,15}$/.test(rawExpiry) ||
    !/^[0-9a-f]{18}$/.test(randHex) ||
    !/^(?:[0-9a-f]{8}|anon)$/.test(ticketTag) ||
    !/^[0-9a-f]{64}$/.test(sigHex)
  ) {
    return { ok: false, reason: 'malformed_ticket' };
  }

  const difficulty = Number(rawDifficulty);
  if (difficulty < 1 || difficulty > MAX_WORK_DIFFICULTY) {
    return { ok: false, reason: 'malformed_ticket' };
  }

  const expectedSig = await hmacSha256Hex(secret, parts.slice(0, 5).join('.'));
  if (!timingSafeEqualHex(sigHex, expectedSig)) {
    return { ok: false, reason: 'invalid_ticket_signature' };
  }

  // 5s grace absorbs legitimate client/edge clock skew.
  if (Number(rawExpiry) + 5_000 < Date.now()) {
    return { ok: false, reason: 'ticket_expired' };
  }

  if (ticketTag !== (await bindingTag(params.binding))) {
    return { ok: false, reason: 'ticket_binding_mismatch' };
  }

  const raw = params.solution;
  const solution =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && /^\d{1,10}$/.test(raw.trim())
        ? Number(raw.trim())
        : Number.NaN;
  if (!Number.isInteger(solution) || solution < 0 || solution > MAX_WORK_SOLUTION) {
    return { ok: false, reason: 'malformed_solution' };
  }

  const digest = await sha256Hex(`${ticket}.${solution}`);
  if (countLeadingZeroBitsHex(digest) < difficulty) {
    return { ok: false, reason: 'insufficient_work' };
  }
  return { ok: true, difficulty };
}


/* ---------- In-Memory Global Pressure Counter (zero DB cost) ---------- */

/**
 * Two-bucket sliding-window approximation of requests/minute for this isolate.
 * Deliberately NOT stored in Postgres: a single hot counter row updated by
 * millions of requests would itself become the bottleneck that sinks the DB.
 */
const PRESSURE_WINDOW_MS = 60_000;
let pressureWindowStartMs = 0;
let pressureCurrent = 0;
let pressurePrevious = 0;

export function recordAdmissionHit(nowMs = Date.now()): number {
  if (pressureWindowStartMs === 0) {
    pressureWindowStartMs = nowMs;
  }
  const elapsed = nowMs - pressureWindowStartMs;
  if (elapsed >= PRESSURE_WINDOW_MS * 2) {
    pressurePrevious = 0;
    pressureCurrent = 0;
    pressureWindowStartMs = nowMs;
  } else if (elapsed >= PRESSURE_WINDOW_MS) {
    pressurePrevious = pressureCurrent;
    pressureCurrent = 0;
    pressureWindowStartMs += PRESSURE_WINDOW_MS;
  }
  pressureCurrent += 1;

  const intoWindow = Math.min(1, Math.max(0, (nowMs - pressureWindowStartMs) / PRESSURE_WINDOW_MS));
  return Math.ceil(pressureCurrent + pressurePrevious * (1 - intoWindow));
}

/* ---------- Single-Use Ticket Guard (isolate-local replay protection) ---------- */

const MAX_USED_TICKETS = 50_000;
const usedTickets = new Map<string, number>();

/**
 * Marks a verified ticket as spent. Returns `false` if it was already used, so
 * one solved puzzle cannot be replayed for a burst of requests.
 */
export function consumeWorkTicketOnce(ticket: string, nowMs = Date.now()): boolean {
  const parts = ticket.split('.');
  const expiresAtMs = Number(parts[2]);
  const sig = parts[5] ?? ticket;

  if (usedTickets.size >= MAX_USED_TICKETS) {
    for (const [key, exp] of usedTickets) {
      if (exp + 5_000 < nowMs) usedTickets.delete(key);
    }
    if (usedTickets.size >= MAX_USED_TICKETS) {
      // Still saturated: drop the oldest quarter (Map keeps insertion order).
      let toDrop = Math.floor(MAX_USED_TICKETS / 4);
      for (const key of usedTickets.keys()) {
        usedTickets.delete(key);
        toDrop -= 1;
        if (toDrop <= 0) break;
      }
    }
  }

  if (usedTickets.has(sig)) return false;
  usedTickets.set(sig, Number.isFinite(expiresAtMs) ? expiresAtMs : nowMs + WORK_TICKET_TTL_MS);
  return true;
}

/* ---------- Per-Isolate Concurrency Cap (CPU starvation guard) ---------- */

let inFlightHeavyOps = 0;

/** Current number of admitted heavy operations held by this isolate. */
export function getInFlightHeavyOps(): number {
  return inFlightHeavyOps;
}

/**
 * Acquires a heavy-operation slot. Returns a `release` callback, or `null` when
 * the isolate is saturated and the caller must shed load immediately.
 * Always call `release()` from a `finally` block.
 */
export function tryAcquireAdmissionSlot(
  maxInFlight = DEFAULT_ADMISSION_POLICY.maxInFlight,
): (() => void) | null {
  const cap = Math.max(1, Math.floor(maxInFlight));
  if (inFlightHeavyOps >= cap) return null;
  inFlightHeavyOps += 1;

  let released = false;
  return () => {
    if (released) return;
    released = true;
    inFlightHeavyOps = Math.max(0, inFlightHeavyOps - 1);
  };
}

/** Test-only reset so suites never leak concurrency/secret state between cases. */
export function __resetAdmissionStateForTests(): void {
  inFlightHeavyOps = 0;
  nodeTestEphemeralSecret = null;
  pressureWindowStartMs = 0;
  pressureCurrent = 0;
  pressurePrevious = 0;
  usedTickets.clear();
}

/**
 * Cheap structural guard applied BEFORE any DB read or crypto work.
 * Rejects garbage identifiers, which make up the bulk of junk-login floods.
 */
export function isPlausibleLoginIdentifier(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (trimmed.length < 1 || trimmed.length > 254) return false;
  if (trimmed.includes('@')) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed);
  }
  return /^[A-Z0-9_-]{1,24}$/.test(trimmed.replace(/\s+/g, '').toUpperCase());
}

