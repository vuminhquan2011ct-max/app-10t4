/**
 * Flood Shield v4 — Client-side Proof-of-Work solver.
 *
 * When `auth-gateway` detects a distributed login flood it replies
 * `428 work_required` together with a signed challenge. The client burns a few
 * thousand SHA-256 hashes to prove it is a real user, then retries once.
 *
 * Characteristics:
 * - Uses the existing pure-TypeScript SHA-256 (`sha256HexPure`) so it runs on
 *   Hermes/native, HTTP LAN origins and Web without `crypto.subtle`.
 * - Fully chunked with `setTimeout(0)` yields, so the UI thread never freezes
 *   while a high-difficulty challenge is being solved.
 * - Bounded by an iteration cap AND a wall-clock budget: a hostile server can
 *   never turn the client into an infinite CPU heater.
 */

import { sha256HexPure } from '@/lib/password-crypto';

export interface WorkChallenge {
  ticket: string;
  difficulty: number;
  expiresAtMs?: number;
}

const DEFAULT_TIME_BUDGET_MS = 20_000;
const MAX_DIFFICULTY = 24;
const YIELD_EVERY_ITERATIONS = 2_000;

function countLeadingZeroBitsHex(hex: string): number {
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

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/** Normalizes an untrusted `work` object received from the server. */
export function parseWorkChallenge(raw: unknown): WorkChallenge | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const ticket = typeof obj.ticket === 'string' ? obj.ticket.trim() : '';
  const difficulty = Number(obj.difficulty);
  if (!ticket || ticket.length > 300) return null;
  if (!Number.isFinite(difficulty) || difficulty < 1 || difficulty > MAX_DIFFICULTY) {
    return null;
  }
  const expiresAtMs = Number(obj.expiresAtMs);
  return {
    ticket,
    difficulty: Math.floor(difficulty),
    expiresAtMs: Number.isFinite(expiresAtMs) ? expiresAtMs : undefined,
  };
}

/**
 * Finds a nonce `s` where `leadingZeroBits(sha256(ticket + '.' + s)) >= difficulty`.
 * Returns the decimal solution string, or `null` if the budget was exhausted.
 */
export async function solveWorkChallenge(
  challenge: WorkChallenge,
  options?: { timeBudgetMs?: number },
): Promise<string | null> {
  const difficulty = Math.max(1, Math.min(MAX_DIFFICULTY, Math.floor(challenge.difficulty)));
  const deadline = Date.now() + Math.max(1_000, options?.timeBudgetMs ?? DEFAULT_TIME_BUDGET_MS);
  const prefix = `${challenge.ticket}.`;

  for (let solution = 0; solution <= 0xffffffff; solution += 1) {
    if (countLeadingZeroBitsHex(sha256HexPure(`${prefix}${solution}`)) >= difficulty) {
      return String(solution);
    }
    if (solution > 0 && solution % YIELD_EVERY_ITERATIONS === 0) {
      await yieldToEventLoop();
      if (Date.now() > deadline) return null;
    }
  }
  return null;
}
