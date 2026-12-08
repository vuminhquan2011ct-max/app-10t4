/**
 * Live Cloud Realtime + Broadcast + Leader-Elected Conditional Sync Hook.
 *
 * Production scale architecture:
 * - Pull-first guard (`hasPulledOnceRef`): NEVER pushes before the initial
 *   remote pull settles, preventing a fresh device from wiping cloud data.
 * - Non-destructive merge (`mergeClassStates`) on every pull & push so
 *   concurrent registrations/entries/announcements merge cleanly.
 * - Storm elimination under high concurrency:
 *   - Cross-tab Leader Election on Web: only ONE tab holds the Realtime
 *     WebSocket, Postgres Changes subscription, and adaptive poll timer;
 *     follower tabs receive live state snapshots over local `BroadcastChannel`.
 *   - Inline `postgres_changes` payload application (`payload.new.data`) +
 *     `updated_at` dedupe eliminates self-echo & double-refetch storms.
 *   - Broadcast event coalescing with jittered pull delay prevents N-client
 *     thundering herds when rapid edits occur.
 *   - Adaptive jittered conditional heartbeat (60s+jitter when Realtime is
 *     healthy, 20s+jitter when degraded; paused completely when hidden).
 *   - Hidden-tab dormancy detaches `postgres_changes` after 30s hidden.
 *   - Circuit breaker + jittered exponential backoff (1.5s..60s) on 429/5xx/timeout
 *     with graceful offline fallback and automatic recovery on reconnect/focus.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';

import { reportNonFatal } from '@/lib/logger';
import {
  broadcastLocalTabMessage,
  getRealtimeClientId,
  isRealtimeTabLeader,
  subscribeLiveBroadcast,
  subscribeLocalTabMessage,
  subscribeTabLeadership,
} from '@/lib/realtime-bus';
import {
  CircuitOpenError,
  computeJitteredBackoffMs,
  isTransientError,
  supabase,
  supabaseCircuitBreaker,
} from '@/lib/supabase';

import {
  ClassStateConflictError,
  REMOTE_ROW_ID,
  fetchClassStateRemote,
  fetchClassStateUpdatedAtRemote,
  hydrateRemoteClassStateRow,
  mergeClassStates,
  pushClassStateMerged,
  sharedSyncSignature,
} from './remote';
import type { PersistedState } from './types';

const POLL_HEALTHY_BASE_MS = 60_000;
const POLL_HEALTHY_JITTER_MS = 15_000;
const POLL_DEGRADED_BASE_MS = 20_000;
const POLL_DEGRADED_JITTER_MS = 6_000;
const PUSH_DEBOUNCE_MS = 500;
const FOREGROUND_COOLDOWN_MS = 3_000;
const HIDDEN_CHANNEL_DORMANCY_MS = 30_000;
const MAX_ACCOUNTS_RESET_FUTURE_SKEW_MS = 5 * 60_000;
const TAB_SYNC_TOPIC = 'class-state-sync';

function parseIsoMs(iso?: string | null): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function randomBetween(minMs: number, maxMs: number): number {
  if (maxMs <= minMs) return minMs;
  return minMs + Math.floor(Math.random() * (maxMs - minMs));
}

function isPermanentDbGuardError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; status?: unknown };
  const code = typeof rec.code === 'string' ? rec.code.trim().toUpperCase() : '';
  if (
    code === '42501' ||
    code === 'P0001' ||
    code === '23514' ||
    code === '23505' ||
    code === '22P02' ||
    code === 'PGRST301' ||
    code === 'PGRST302'
  ) {
    return true;
  }
  if (typeof rec.status === 'number' && rec.status >= 400 && rec.status < 500 && rec.status !== 408 && rec.status !== 409 && rec.status !== 429) {
    return true;
  }
  return false;
}

function isRetryablePushError(err: unknown): boolean {
  if (err instanceof ClassStateConflictError) return true;
  if (isPermanentDbGuardError(err)) return false;
  if (isTransientError(err)) return true;
  if (err && typeof err === 'object') {
    const msg =
      typeof (err as { message?: unknown }).message === 'string'
        ? (err as { message: string }).message.toLowerCase()
        : '';
    if (msg.includes('load failed') || msg.includes('offline') || msg.includes('socket')) {
      return true;
    }
  }
  return false;
}

function extractSyncErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  if (err && typeof err === 'object') {
    const rec = err as { message?: unknown; details?: unknown; hint?: unknown };
    if (typeof rec.message === 'string' && rec.message.trim()) return rec.message.trim();
    if (typeof rec.details === 'string' && rec.details.trim()) return rec.details.trim();
  }
  return 'Không có quyền thực hiện thay đổi này trên máy chủ.';
}

export type SyncStatus = 'local' | 'syncing' | 'synced' | 'offline';

export function useRemoteSync(options: {
  state: PersistedState;
  commit: (next: PersistedState) => void;
  ready: boolean;
  cloudActive: boolean;
  canEdit: boolean;
  allowAllRolesPush?: boolean;
  onAccountsReset?: (resetAt: string) => void;
}): {
  syncStatus: SyncStatus;
  syncError: string | null;
  lastSyncedAt: string | null;
  hasPendingPush: boolean;
  pullNow: (pullOptions?: { conditional?: boolean }) => Promise<void>;
  flushNow: (reason?: string, overrideState?: PersistedState) => Promise<void>;
} {
  const {
    state,
    commit,
    ready,
    cloudActive,
    canEdit,
    allowAllRolesPush = true,
    onAccountsReset,
  } = options;

  const canPush = cloudActive && (allowAllRolesPush || canEdit);

  const [syncStatus, setSyncStatus] = useState<SyncStatus>(cloudActive ? 'syncing' : 'local');
  const [syncError, setSyncError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [hasPendingPush, setHasPendingPush] = useState(false);

  const stateRef = useRef(state);
  const commitRef = useRef(commit);
  const canPushRef = useRef(canPush);
  const onAccountsResetRef = useRef(onAccountsReset);
  const syncStatusRef = useRef<SyncStatus>(cloudActive ? 'syncing' : 'local');
  const lastSeenResetAtRef = useRef<string | null>(state.accountsResetAt ?? null);

  const hasPulledOnceRef = useRef(false);
  const applyingRemoteRef = useRef(false);
  const suppressPushUntilPullRef = useRef(false);
  const lastSyncedSigRef = useRef<string | null>(null);
  const lastRemoteUpdatedAtRef = useRef<string | null>(null);
  const pushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const coalescedPullTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const coalescedPullFullRef = useRef(false);
  const coalescedTargetUpdatedAtRef = useRef<string | null>(null);
  const pendingPushRef = useRef(false);
  const retryAttemptRef = useRef(0);
  const pullErrorAttemptRef = useRef(0);
  const flushInFlightRef = useRef(false);
  const flushQueuedRef = useRef<{ reason?: string; overrideState?: PersistedState } | null>(null);
  const pullInFlightRef = useRef(false);
  const pullQueuedRef = useRef(false);
  const pullQueuedFullRef = useRef(false);
  const isForegroundRef = useRef(true);
  const isLeaderRef = useRef(isRealtimeTabLeader());
  const realtimeSubscribedRef = useRef(false);
  const lastForegroundSyncAtRef = useRef(0);
  const flushNowRef = useRef<(reason?: string, overrideState?: PersistedState) => Promise<void>>(
    async () => {},
  );
  const scheduleCoalescedPullRef = useRef<
    (opts?: {
      minMs?: number;
      maxMs?: number;
      conditional?: boolean;
      targetUpdatedAt?: string | null;
    }) => void
  >(() => {});

  const updateSyncStatus = useCallback((next: SyncStatus) => {
    if (syncStatusRef.current === next) return;
    syncStatusRef.current = next;
    setSyncStatus(next);
  }, []);

  const clearRetryTimer = useCallback(() => {
    if (retryTimerRef.current) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  const clearCoalescedPullTimer = useCallback(() => {
    if (coalescedPullTimerRef.current) {
      clearTimeout(coalescedPullTimerRef.current);
      coalescedPullTimerRef.current = null;
    }
    coalescedPullFullRef.current = false;
    coalescedTargetUpdatedAtRef.current = null;
  }, []);

  const setPendingPush = useCallback(
    (next: boolean) => {
      if (pendingPushRef.current !== next) {
        pendingPushRef.current = next;
        setHasPendingPush(next);
      }
      if (!next) {
        retryAttemptRef.current = 0;
        clearRetryTimer();
      }
    },
    [clearRetryTimer],
  );

  const scheduleRetryPush = useCallback(
    (immediate = false) => {
      if (!cloudActive || !canPushRef.current || !pendingPushRef.current) return;
      if (!immediate && !isForegroundRef.current) {
        clearRetryTimer();
        return;
      }
      clearRetryTimer();
      let delayMs = 0;
      if (immediate) {
        retryAttemptRef.current = 0;
        const circuitRemaining = supabaseCircuitBreaker.getSnapshot().remainingMs;
        delayMs = circuitRemaining > 0 ? circuitRemaining : 0;
      } else {
        const backoff = computeJitteredBackoffMs(retryAttemptRef.current, {
          baseMs: 1_500,
          maxMs: 60_000,
          jitterRatio: 0.35,
        });
        const circuitRemaining = supabaseCircuitBreaker.getSnapshot().remainingMs;
        delayMs = Math.max(backoff, circuitRemaining);
        retryAttemptRef.current = Math.min(retryAttemptRef.current + 1, 10);
      }
      retryTimerRef.current = setTimeout(() => {
        retryTimerRef.current = null;
        if (!pendingPushRef.current || !canPushRef.current) return;
        if (!immediate && !isForegroundRef.current) return;
        void flushNowRef.current(immediate ? 'retry-immediate' : 'retry-backoff');
      }, delayMs);
    },
    [cloudActive, clearRetryTimer],
  );

  useEffect(() => {
    stateRef.current = state;
    if (parseIsoMs(state.accountsResetAt) > parseIsoMs(lastSeenResetAtRef.current)) {
      lastSeenResetAtRef.current = state.accountsResetAt ?? null;
    }
  }, [state]);

  useEffect(() => {
    commitRef.current = commit;
  }, [commit]);

  useEffect(() => {
    canPushRef.current = canPush;
  }, [canPush]);

  useEffect(() => {
    onAccountsResetRef.current = onAccountsReset;
  }, [onAccountsReset]);

  /**
   * Reconciles a freshly fetched, Realtime-inline, or cross-tab-relayed remote
   * `PersistedState` snapshot cleanly against local state.
   */
  const applyRemoteSnapshot = useCallback(
    (
      remote: { state: PersistedState; updatedAt: string },
      opts?: { relayToSiblingTabs?: boolean },
    ) => {
      const current = stateRef.current;
      hasPulledOnceRef.current = true;
      pullErrorAttemptRef.current = 0;

      // Ignore strictly older snapshots (e.g. out-of-order broadcast or delayed tab relay).
      const incomingMs = parseIsoMs(remote.updatedAt);
      const existingMs = parseIsoMs(lastRemoteUpdatedAtRef.current);
      if (existingMs > 0 && incomingMs > 0 && incomingMs < existingMs) {
        return;
      }

      lastRemoteUpdatedAtRef.current = remote.updatedAt;
      const wasResetSuppressed = suppressPushUntilPullRef.current;
      const remoteResetAt = remote.state.accountsResetAt ?? null;
      const remoteResetMs = parseIsoMs(remoteResetAt);
      const knownResetMs = Math.max(
        parseIsoMs(lastSeenResetAtRef.current),
        parseIsoMs(current.accountsResetAt),
      );
      const hasNewerRemoteReset = Boolean(
        remoteResetAt &&
          remoteResetMs > knownResetMs &&
          remoteResetMs <= Date.now() + MAX_ACCOUNTS_RESET_FUTURE_SKEW_MS,
      );

      const merged = mergeClassStates(remote.state, current, { prefer: 'remote' });
      const currentSig = sharedSyncSignature(current);
      const remoteSig = sharedSyncSignature(remote.state);
      const mergedSig = sharedSyncSignature(merged);

      setLastSyncedAt(remote.updatedAt);

      if (opts?.relayToSiblingTabs !== false && isLeaderRef.current) {
        broadcastLocalTabMessage(TAB_SYNC_TOPIC, {
          updatedAt: remote.updatedAt,
          state: remote.state,
        });
      }

      if (hasNewerRemoteReset && remoteResetAt) {
        if (pushTimerRef.current) {
          clearTimeout(pushTimerRef.current);
          pushTimerRef.current = null;
        }
        suppressPushUntilPullRef.current = false;
        lastSeenResetAtRef.current = remoteResetAt;
        applyingRemoteRef.current = true;
        lastSyncedSigRef.current = mergedSig;
        setPendingPush(false);
        updateSyncStatus('synced');
        commitRef.current(merged);
        onAccountsResetRef.current?.(remoteResetAt);
        return;
      }

      if (wasResetSuppressed) {
        if (pushTimerRef.current) {
          clearTimeout(pushTimerRef.current);
          pushTimerRef.current = null;
        }
        suppressPushUntilPullRef.current = false;
        lastSyncedSigRef.current = mergedSig;
        setPendingPush(false);
        updateSyncStatus('synced');
        if (mergedSig !== currentSig) {
          applyingRemoteRef.current = true;
          commitRef.current(merged);
        }
        return;
      }

      const hasUnsyncedLocal = canPushRef.current && mergedSig !== remoteSig;

      if (mergedSig !== currentSig) {
        applyingRemoteRef.current = true;
        // If merged equals remote, record it so we don't echo-push back.
        // If merged also contains unsynced local additions (mergedSig !== remoteSig),
        // record remoteSig so push uploads our local additions cleanly.
        lastSyncedSigRef.current = hasUnsyncedLocal ? remoteSig : mergedSig;
        commitRef.current(merged);
      } else if (lastSyncedSigRef.current === null) {
        lastSyncedSigRef.current = remoteSig;
      }

      if (hasUnsyncedLocal) {
        // Never mark synced while local state contains mutations absent from remote!
        setPendingPush(true);
        updateSyncStatus('syncing');
        if (!flushInFlightRef.current && !pushTimerRef.current) {
          scheduleRetryPush(true);
        }
      } else {
        setPendingPush(false);
        updateSyncStatus('synced');
      }
    },
    [scheduleRetryPush, setPendingPush, updateSyncStatus],
  );

  const flushNow = useCallback(
    async (reason?: string, overrideState?: PersistedState) => {
      if (!cloudActive || !canPushRef.current) return;
      if (suppressPushUntilPullRef.current && reason === 'state-change') return;
      if (reason !== 'state-change') {
        suppressPushUntilPullRef.current = false;
      }

      if (pushTimerRef.current) {
        clearTimeout(pushTimerRef.current);
        pushTimerRef.current = null;
      }
      clearRetryTimer();

      if (flushInFlightRef.current) {
        flushQueuedRef.current = {
          reason: reason ?? flushQueuedRef.current?.reason,
          overrideState: overrideState ?? flushQueuedRef.current?.overrideState,
        };
        return;
      }

      flushInFlightRef.current = true;
      let nextReason = reason;
      let nextOverride = overrideState;

      try {
        let keepGoing = true;
        while (keepGoing) {
          keepGoing = false;
          if (!canPushRef.current) break;
          if (suppressPushUntilPullRef.current && nextReason === 'state-change') break;
          if (nextReason !== 'state-change') {
            suppressPushUntilPullRef.current = false;
          }

          const target = nextOverride ?? stateRef.current;
          updateSyncStatus('syncing');

          let failed = false;
          try {
            const res = await pushClassStateMerged(target, { reason: nextReason });
            if (!res) {
              flushQueuedRef.current = null;
              setPendingPush(false);
              updateSyncStatus('local');
              return;
            }

            hasPulledOnceRef.current = true;
            lastRemoteUpdatedAtRef.current = res.updatedAt;
            const pushedSig = sharedSyncSignature(res.state);
            lastSyncedSigRef.current = pushedSig;
            setLastSyncedAt(res.updatedAt);

            // Share freshly committed state with sibling browser tabs immediately (0 extra DB pulls).
            broadcastLocalTabMessage(TAB_SYNC_TOPIC, {
              updatedAt: res.updatedAt,
              state: res.state,
            });

            // Preserve any newer local mutations that happened while pushClassStateMerged was in flight.
            const latestLocal = stateRef.current;
            const reconciled = mergeClassStates(res.state, latestLocal, { prefer: 'local' });
            const reconciledSig = sharedSyncSignature(reconciled);
            const latestLocalSig = sharedSyncSignature(latestLocal);

            const pushedResetAt = res.state.accountsResetAt ?? null;
            const pushedResetMs = parseIsoMs(pushedResetAt);
            const knownResetMs = Math.max(
              parseIsoMs(lastSeenResetAtRef.current),
              parseIsoMs(latestLocal.accountsResetAt),
            );
            if (
              pushedResetAt &&
              pushedResetMs > knownResetMs &&
              pushedResetMs <= Date.now() + MAX_ACCOUNTS_RESET_FUTURE_SKEW_MS
            ) {
              if (pushTimerRef.current) {
                clearTimeout(pushTimerRef.current);
                pushTimerRef.current = null;
              }
              flushQueuedRef.current = null;
              lastSeenResetAtRef.current = pushedResetAt;
              lastSyncedSigRef.current = reconciledSig;
              setPendingPush(false);
              updateSyncStatus('synced');
              applyingRemoteRef.current = true;
              commitRef.current(reconciled);
              onAccountsResetRef.current?.(pushedResetAt);
              return;
            }

            const hasFollowUpLocalEdits = reconciledSig !== pushedSig;

            if (reconciledSig !== latestLocalSig) {
              applyingRemoteRef.current = true;
              commitRef.current(reconciled);
            }

            if (hasFollowUpLocalEdits) {
              setPendingPush(true);
              setSyncError(null);
              updateSyncStatus('syncing');
              if (!flushQueuedRef.current && !pushTimerRef.current) {
                pushTimerRef.current = setTimeout(() => {
                  pushTimerRef.current = null;
                  void flushNowRef.current('in-flight-follow-up');
                }, PUSH_DEBOUNCE_MS);
              }
            } else {
              setPendingPush(false);
              setSyncError(null);
              updateSyncStatus('synced');
            }
          } catch (err) {
            failed = true;
            flushQueuedRef.current = null;
            if (isRetryablePushError(err)) {
              setPendingPush(true);
              setSyncError('Mất kết nối máy chủ đồng bộ');
              updateSyncStatus('offline');
              scheduleRetryPush(false);
            } else {
              // Permanent Postgres / RLS / guard_class_state_mutation rejection (4xx / 42501 / P0001):
              // halt infinite backoff retries, log diagnostics, surface real error, and reconcile from DB.
              reportNonFatal(
                'use-remote-sync',
                err,
                `flushNow:permanent:${nextReason ?? 'sync'}`,
              );
              setPendingPush(false);
              retryAttemptRef.current = 0;
              clearRetryTimer();
              setSyncError(extractSyncErrorMessage(err));
              updateSyncStatus('synced');
              scheduleCoalescedPullRef.current({ minMs: 120, maxMs: 350, conditional: false });
            }
          }

          if (!failed && flushQueuedRef.current) {
            const queued = flushQueuedRef.current;
            flushQueuedRef.current = null;
            nextReason = queued.reason;
            nextOverride = queued.overrideState;
            keepGoing = true;
          }
        }
      } finally {
        flushInFlightRef.current = false;
      }
    },
    [cloudActive, clearRetryTimer, scheduleRetryPush, setPendingPush, updateSyncStatus],
  );

  useEffect(() => {
    flushNowRef.current = flushNow;
  }, [flushNow]);

  const pullNow = useCallback(
    async (pullOptions?: { conditional?: boolean }) => {
      if (!cloudActive) return;

      const requestedFull = !pullOptions?.conditional;

      // Fast circuit-breaker short-circuit for background conditional polls so outages never spin.
      if (!requestedFull && !supabaseCircuitBreaker.canRequest()) {
        updateSyncStatus('offline');
        return;
      }

      if (pullInFlightRef.current) {
        pullQueuedRef.current = true;
        if (requestedFull) {
          pullQueuedFullRef.current = true;
        }
        return;
      }

      pullInFlightRef.current = true;
      let runConditional = Boolean(pullOptions?.conditional);

      try {
        let keepGoing = true;
        while (keepGoing) {
          keepGoing = false;
          try {
            // Fast 48-byte `updated_at` check on background heartbeat & coalesced wakes when warm.
            const canUseConditional =
              runConditional &&
              hasPulledOnceRef.current &&
              lastRemoteUpdatedAtRef.current !== null &&
              !pendingPushRef.current;

            if (canUseConditional) {
              const remoteUpdatedAt = await fetchClassStateUpdatedAtRemote();
              if (remoteUpdatedAt && remoteUpdatedAt === lastRemoteUpdatedAtRef.current) {
                pullErrorAttemptRef.current = 0;
                const localSig = sharedSyncSignature(stateRef.current);
                const hasStrandedLocal =
                  canPushRef.current &&
                  !suppressPushUntilPullRef.current &&
                  lastSyncedSigRef.current !== null &&
                  localSig !== lastSyncedSigRef.current;

                if (!hasStrandedLocal) {
                  updateSyncStatus('synced');
                } else {
                  setPendingPush(true);
                  updateSyncStatus('syncing');
                  if (!flushInFlightRef.current && !pushTimerRef.current) {
                    scheduleRetryPush(true);
                  }
                }
                // Skip downloading full JSONB payload when remote `updated_at` is unchanged.
                if (pullQueuedRef.current) {
                  pullQueuedRef.current = false;
                  runConditional = !pullQueuedFullRef.current;
                  pullQueuedFullRef.current = false;
                  keepGoing = true;
                }
                continue;
              }
            }

            const remote = await fetchClassStateRemote({ bypassCache: !runConditional });
            const current = stateRef.current;

            if (!remote) {
              hasPulledOnceRef.current = true;
              pullErrorAttemptRef.current = 0;
              // Brand-new Supabase DB: seed only if this device already holds real data.
              const hasRealLocalData =
                current.students.length > 0 ||
                current.entries.length > 0 ||
                (current.registeredTeachers?.length ?? 0) > 0;
              if (canPushRef.current && hasRealLocalData) {
                const seeded = await pushClassStateMerged(current, { reason: 'initial-seed' });
                if (seeded) {
                  lastSyncedSigRef.current = sharedSyncSignature(seeded.state);
                  lastRemoteUpdatedAtRef.current = seeded.updatedAt;
                  setLastSyncedAt(seeded.updatedAt);
                }
              } else {
                lastSyncedSigRef.current = sharedSyncSignature(current);
                lastRemoteUpdatedAtRef.current = null;
                setLastSyncedAt(new Date().toISOString());
              }
              suppressPushUntilPullRef.current = false;
              setPendingPush(false);
              updateSyncStatus('synced');
            } else {
              applyRemoteSnapshot(remote, { relayToSiblingTabs: true });
            }
          } catch (err) {
            if (!(err instanceof CircuitOpenError)) {
              pullErrorAttemptRef.current = Math.min(pullErrorAttemptRef.current + 1, 10);
            }
            updateSyncStatus('offline');
            if (pendingPushRef.current && !retryTimerRef.current) {
              scheduleRetryPush(false);
            }
          }

          if (pullQueuedRef.current) {
            pullQueuedRef.current = false;
            runConditional = !pullQueuedFullRef.current;
            pullQueuedFullRef.current = false;
            keepGoing = true;
          }
        }
      } finally {
        pullInFlightRef.current = false;
      }
    },
    [applyRemoteSnapshot, cloudActive, scheduleRetryPush, setPendingPush, updateSyncStatus],
  );

  // Coalesce bursty realtime/broadcast triggers into ONE jittered pull (eliminates thundering herds).
  const scheduleCoalescedPull = useCallback(
    (opts?: {
      minMs?: number;
      maxMs?: number;
      conditional?: boolean;
      targetUpdatedAt?: string | null;
    }) => {
      if (!cloudActive) return;
      if (
        opts?.targetUpdatedAt &&
        opts.targetUpdatedAt === lastRemoteUpdatedAtRef.current &&
        hasPulledOnceRef.current
      ) {
        return;
      }

      if (opts?.targetUpdatedAt) {
        coalescedTargetUpdatedAtRef.current = opts.targetUpdatedAt;
      }
      if (opts?.conditional === false) {
        coalescedPullFullRef.current = true;
      }

      // Already armed -> let the single scheduled timer fire and coalesce all intervening events.
      if (coalescedPullTimerRef.current) return;

      const minMs = opts?.minMs ?? 180;
      const maxMs = opts?.maxMs ?? 650;
      const circuitRemaining = supabaseCircuitBreaker.getSnapshot().remainingMs;
      const delayMs = Math.max(randomBetween(minMs, maxMs), circuitRemaining);

      coalescedPullTimerRef.current = setTimeout(() => {
        coalescedPullTimerRef.current = null;
        const needFull = coalescedPullFullRef.current;
        const targetUpdatedAt = coalescedTargetUpdatedAtRef.current;
        coalescedPullFullRef.current = false;
        coalescedTargetUpdatedAtRef.current = null;

        // If inline `postgres_changes` or tab relay already delivered this exact revision, skip HTTP!
        if (
          !needFull &&
          targetUpdatedAt &&
          targetUpdatedAt === lastRemoteUpdatedAtRef.current &&
          hasPulledOnceRef.current
        ) {
          return;
        }
        if (!isForegroundRef.current && !needFull) return;

        void pullNow({ conditional: !needFull });
      }, delayMs);
    },
    [cloudActive, pullNow],
  );

  useEffect(() => {
    scheduleCoalescedPullRef.current = scheduleCoalescedPull;
  }, [scheduleCoalescedPull]);

  // Clean up any pending retry or coalesced pull timer on unmount.
  useEffect(() => {
    return () => {
      clearRetryTimer();
      clearCoalescedPullTimer();
    };
  }, [clearCoalescedPullTimer, clearRetryTimer]);

  // Live reception: leader-elected Realtime, inline Postgres Changes, BroadcastChannel relay,
  // foreground wake deduplication, hidden-tab dormancy, and adaptive jittered conditional heartbeat.
  useEffect(() => {
    if (!cloudActive) {
      hasPulledOnceRef.current = false;
      suppressPushUntilPullRef.current = false;
      lastSyncedSigRef.current = null;
      lastRemoteUpdatedAtRef.current = null;
      realtimeSubscribedRef.current = false;
      pendingPushRef.current = false;
      retryAttemptRef.current = 0;
      pullErrorAttemptRef.current = 0;
      flushQueuedRef.current = null;
      clearRetryTimer();
      clearCoalescedPullTimer();
      return;
    }
    if (!ready) return;

    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      isForegroundRef.current = document.visibilityState !== 'hidden';
    } else {
      isForegroundRef.current = AppState.currentState === 'active';
    }

    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let hiddenDormancyTimer: ReturnType<typeof setTimeout> | null = null;
    let pgReconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pgReconnectAttempt = 0;
    let pgChannel: ReturnType<typeof supabase.channel> | null = null;
    let disposed = false;

    const clearPollTimer = () => {
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
    };

    const clearHiddenDormancy = () => {
      if (hiddenDormancyTimer) {
        clearTimeout(hiddenDormancyTimer);
        hiddenDormancyTimer = null;
      }
    };

    const clearPgReconnectTimer = () => {
      if (pgReconnectTimer) {
        clearTimeout(pgReconnectTimer);
        pgReconnectTimer = null;
      }
    };

    const detachPgChannel = () => {
      clearPgReconnectTimer();
      const ch = pgChannel;
      pgChannel = null;
      realtimeSubscribedRef.current = false;
      if (ch) {
        supabase.removeChannel(ch).catch(() => {});
      }
    };

    const scheduleNextPoll = () => {
      clearPollTimer();
      if (disposed || !isForegroundRef.current || !isLeaderRef.current) return;

      const baseDelay = realtimeSubscribedRef.current
        ? POLL_HEALTHY_BASE_MS + Math.floor(Math.random() * POLL_HEALTHY_JITTER_MS)
        : POLL_DEGRADED_BASE_MS + Math.floor(Math.random() * POLL_DEGRADED_JITTER_MS);

      const errorBackoff =
        pullErrorAttemptRef.current > 0
          ? computeJitteredBackoffMs(pullErrorAttemptRef.current - 1, {
              baseMs: 4_000,
              maxMs: 60_000,
            })
          : 0;
      const circuitRemaining = supabaseCircuitBreaker.getSnapshot().remainingMs;
      const delayMs = Math.max(baseDelay, errorBackoff, circuitRemaining);

      pollTimer = setTimeout(() => {
        pollTimer = null;
        if (disposed || !isForegroundRef.current || !isLeaderRef.current) return;
        if (pendingPushRef.current && canPushRef.current) {
          if (!flushInFlightRef.current && !retryTimerRef.current) {
            scheduleRetryPush(false);
          }
          scheduleNextPoll();
          return;
        }
        void pullNow({ conditional: true }).finally(() => {
          scheduleNextPoll();
        });
      }, delayMs);
    };

    const myClientId = getRealtimeClientId();

    const schedulePgReconnect = () => {
      if (disposed || pgReconnectTimer || !isLeaderRef.current || !isForegroundRef.current) return;
      const backoff = computeJitteredBackoffMs(pgReconnectAttempt, {
        baseMs: 2_000,
        maxMs: 60_000,
        jitterRatio: 0.35,
      });
      const circuitRemaining = supabaseCircuitBreaker.getSnapshot().remainingMs;
      const delayMs = Math.max(backoff, circuitRemaining);
      pgReconnectAttempt = Math.min(pgReconnectAttempt + 1, 8);
      pgReconnectTimer = setTimeout(() => {
        pgReconnectTimer = null;
        if (disposed || !isLeaderRef.current || !isForegroundRef.current) return;
        attachPgChannelIfLeader();
      }, delayMs);
    };

    const attachPgChannelIfLeader = () => {
      if (disposed || !isLeaderRef.current || !isForegroundRef.current || pgChannel) return;
      clearPgReconnectTimer();
      const ch = supabase
        .channel(`class10t4-pg-${myClientId}`)
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'class_state',
            filter: `id=eq.${REMOTE_ROW_ID}`,
          },
          (payload) => {
            const nextRow = payload?.new as
              | { data?: Partial<PersistedState> | null; updated_at?: string | null }
              | undefined;
            const incomingUpdatedAt =
              typeof nextRow?.updated_at === 'string' && nextRow.updated_at.trim()
                ? nextRow.updated_at
                : null;

            // Skip self-echo or already-applied revision -> 0 redundant PostgREST fetches!
            if (
              incomingUpdatedAt &&
              incomingUpdatedAt === lastRemoteUpdatedAtRef.current &&
              hasPulledOnceRef.current
            ) {
              return;
            }

            // Apply inline WAL payload directly without ANY HTTP fetch when `data` is intact.
            if (nextRow?.data && typeof nextRow.data === 'object') {
              const hydrated = hydrateRemoteClassStateRow(nextRow.data, incomingUpdatedAt);
              if (hydrated) {
                applyRemoteSnapshot(hydrated, { relayToSiblingTabs: true });
                return;
              }
            }

            // Fallback (e.g. large TOAST omitted in WAL): coalesced jittered conditional pull.
            scheduleCoalescedPull({
              minMs: 220,
              maxMs: 800,
              conditional: true,
              targetUpdatedAt: incomingUpdatedAt,
            });
          },
        )
        .subscribe((status) => {
          if (pgChannel !== ch) return;
          if (status === 'SUBSCRIBED') {
            pgReconnectAttempt = 0;
            clearPgReconnectTimer();
            realtimeSubscribedRef.current = true;
            scheduleNextPoll();
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
            detachPgChannel();
            scheduleNextPoll();
            schedulePgReconnect();
          }
        });
      pgChannel = ch;
    };

    // 1. Cross-tab leader election FIRST so `isLeaderRef.current` reflects real post-election state
    //    before attaching `pgChannel`, scheduling polls, or deciding initial pull delay!
    const unsubLeader = subscribeTabLeadership((nextLeader) => {
      isLeaderRef.current = nextLeader;
      if (nextLeader) {
        if (isForegroundRef.current) {
          attachPgChannelIfLeader();
          scheduleNextPoll();
        }
      } else {
        clearPollTimer();
        detachPgChannel();
      }
    });
    isLeaderRef.current = isRealtimeTabLeader();

    // Initial pull: leader pulls immediately; follower waits briefly in case leader relays state.
    const initialDelayMs = isLeaderRef.current ? 0 : 300;
    const kick = setTimeout(() => {
      if (disposed) return;
      if (!hasPulledOnceRef.current) {
        void pullNow();
      }
    }, initialDelayMs);

    const wakeSyncOnForeground = () => {
      const now = Date.now();
      clearHiddenDormancy();
      if (isLeaderRef.current) {
        attachPgChannelIfLeader();
        scheduleNextPoll();
      }
      if (pendingPushRef.current && canPushRef.current) {
        scheduleRetryPush(true);
        return;
      }
      // Deduplicate rapid `visibilitychange` + `focus` bursts on tab switch.
      if (now - lastForegroundSyncAtRef.current < FOREGROUND_COOLDOWN_MS) {
        return;
      }
      lastForegroundSyncAtRef.current = now;
      if (isLeaderRef.current || !hasPulledOnceRef.current) {
        void pullNow({ conditional: hasPulledOnceRef.current });
      }
    };

    const handleBackgrounded = () => {
      clearPollTimer();
      clearRetryTimer();
      clearHiddenDormancy();
      if (pgChannel) {
        hiddenDormancyTimer = setTimeout(() => {
          hiddenDormancyTimer = null;
          if (!isForegroundRef.current) {
            detachPgChannel();
          }
        }, HIDDEN_CHANNEL_DORMANCY_MS);
      }
    };

    // 2. Cross-tab leader-to-follower state snapshot relay (0 DB hits for follower tabs!).
    const unsubTabState = subscribeLocalTabMessage(TAB_SYNC_TOPIC, (raw) => {
      if (!raw || typeof raw !== 'object') return;
      const msg = raw as { updatedAt?: unknown; state?: Partial<PersistedState> };
      if (typeof msg.updatedAt !== 'string' || !msg.state || typeof msg.state !== 'object') return;
      const hydrated = hydrateRemoteClassStateRow(msg.state, msg.updatedAt);
      if (hydrated) {
        applyRemoteSnapshot(hydrated, { relayToSiblingTabs: false });
      }
    });

    // 3. Sub-second cross-device & cross-tab Realtime Broadcast (authenticated cloud opt-in).
    const unsubBroadcast = subscribeLiveBroadcast(
      (event) => {
        if (event.type === 'accounts-reset') {
          // Do NOT trust broadcast `event.resetAt`; treat the event strictly as a signal
          // to pull authoritative `public.class_state` from DB (`applyRemoteSnapshot` reads
          // the real `accountsResetAt` persisted in Postgres).
          if (isLeaderRef.current) {
            scheduleCoalescedPull({ minMs: 50, maxMs: 250, conditional: false });
          }
          return;
        }
        if (event.type === 'member-registered') {
          if (isLeaderRef.current) {
            scheduleCoalescedPull({ minMs: 120, maxMs: 450, conditional: true });
          }
          return;
        }
        if (event.type === 'state-updated' && event.senderId !== myClientId) {
          if (isLeaderRef.current) {
            scheduleCoalescedPull({
              minMs: 180,
              maxMs: 650,
              conditional: true,
              targetUpdatedAt: event.updatedAt,
            });
          }
        }
      },
      { requireCloud: true },
    );

    // 4. Leader-only Postgres Changes subscription + adaptive jittered conditional heartbeat.
    attachPgChannelIfLeader();
    scheduleNextPoll();

    // 5. Foreground visibility / window focus / online / AppState refresh & immediate retry.
    let cleanupForeground: (() => void) | undefined;
    if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof document !== 'undefined') {
      const handleVisibility = () => {
        const visible = document.visibilityState !== 'hidden';
        isForegroundRef.current = visible;
        if (visible) {
          wakeSyncOnForeground();
        } else {
          handleBackgrounded();
        }
      };
      const handleFocus = () => {
        if (document.visibilityState === 'hidden') return;
        isForegroundRef.current = true;
        wakeSyncOnForeground();
      };
      const handleOnline = () => {
        isForegroundRef.current = document.visibilityState !== 'hidden';
        supabaseCircuitBreaker.reset();
        pullErrorAttemptRef.current = 0;
        pgReconnectAttempt = 0;
        clearPgReconnectTimer();
        lastForegroundSyncAtRef.current = 0;
        if (isForegroundRef.current) {
          wakeSyncOnForeground();
        }
      };
      document.addEventListener('visibilitychange', handleVisibility);
      window.addEventListener('focus', handleFocus);
      window.addEventListener('online', handleOnline);
      cleanupForeground = () => {
        document.removeEventListener('visibilitychange', handleVisibility);
        window.removeEventListener('focus', handleFocus);
        window.removeEventListener('online', handleOnline);
      };
    } else {
      const sub = AppState.addEventListener('change', (nextState) => {
        const active = nextState === 'active';
        isForegroundRef.current = active;
        if (active) {
          wakeSyncOnForeground();
        } else {
          handleBackgrounded();
        }
      });
      cleanupForeground = () => sub.remove();
    }

    return () => {
      disposed = true;
      clearTimeout(kick);
      clearPollTimer();
      clearHiddenDormancy();
      clearPgReconnectTimer();
      clearRetryTimer();
      clearCoalescedPullTimer();
      unsubTabState();
      unsubLeader();
      unsubBroadcast();
      cleanupForeground?.();
      detachPgChannel();
    };
  }, [
    applyRemoteSnapshot,
    cloudActive,
    ready,
    pullNow,
    clearCoalescedPullTimer,
    clearRetryTimer,
    scheduleCoalescedPull,
    scheduleRetryPush,
  ]);

  // Coalesced debounced push for local mutations (strictly guarded by pull-first).
  useEffect(() => {
    if (!cloudActive || !ready || !canPush || !hasPulledOnceRef.current) return;
    if (suppressPushUntilPullRef.current) return;

    const sig = sharedSyncSignature(state);

    if (applyingRemoteRef.current) {
      applyingRemoteRef.current = false;
      if (sig === lastSyncedSigRef.current) return;
    }

    if (sig === lastSyncedSigRef.current) return;

    if (pushTimerRef.current) {
      clearTimeout(pushTimerRef.current);
    }

    if (syncStatusRef.current === 'offline') {
      pendingPushRef.current = true;
    }

    pushTimerRef.current = setTimeout(() => {
      pushTimerRef.current = null;
      if (syncStatusRef.current === 'offline') {
        setPendingPush(true);
      }
      void flushNow('state-change');
    }, PUSH_DEBOUNCE_MS);

    return () => {
      if (pushTimerRef.current) {
        clearTimeout(pushTimerRef.current);
        pushTimerRef.current = null;
      }
    };
  }, [state, cloudActive, ready, canPush, flushNow, setPendingPush]);

  return {
    syncStatus: cloudActive ? syncStatus : 'local',
    syncError: cloudActive
      ? (syncError ?? (syncStatus === 'offline' ? 'Mất kết nối máy chủ đồng bộ' : null))
      : null,
    lastSyncedAt,
    hasPendingPush: cloudActive ? hasPendingPush : false,
    pullNow,
    flushNow,
  };
}
