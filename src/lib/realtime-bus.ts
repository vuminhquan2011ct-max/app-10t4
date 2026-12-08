/**
 * Shared cross-device + cross-tab + in-process Realtime Broadcast event bus.
 *
 * Production scale hardening:
 * - Anonymous storm shield: NEVER opens a Supabase Realtime WebSocket unless
 *   cloud realtime is explicitly enabled (`setRealtimeCloudEnabled(true)`) or
 *   an authenticated subscriber opts in (`{ requireCloud: true }`). Anonymous
 *   visitors use zero server WebSockets.
 * - Cross-tab Leader Election on Web (`BroadcastChannel` + `localStorage` lease):
 *   when a user opens N browser tabs, ONLY ONE leader tab holds the Supabase
 *   Realtime WebSocket and relays incoming/outgoing events instantaneously across
 *   all follower tabs via local `BroadcastChannel`.
 * - Hidden-tab dormancy: tears down the Supabase WebSocket after 30s hidden and
 *   resumes cleanly on foreground wake.
 * - Jittered exponential backoff + circuit-breaker awareness on disconnects so
 *   reconnections never cause thundering-herd storms.
 */

import type { RealtimeChannel } from '@supabase/supabase-js';
import { AppState, Platform } from 'react-native';

import {
  computeJitteredBackoffMs,
  isSupabaseConfigured,
  supabase,
  supabaseCircuitBreaker,
} from '@/lib/supabase';

export type LiveBroadcastEvent =
  | { type: 'state-updated'; updatedAt: string; reason?: string; senderId: string }
  | {
      type: 'member-registered';
      kind: 'student' | 'teacher';
      id: string;
      name: string;
      senderId: string;
    }
  | { type: 'photo-added'; item: Record<string, unknown>; senderId: string }
  | { type: 'photo-deleted'; id: string; driveFileId?: string; senderId: string }
  | { type: 'accounts-reset'; resetAt?: string; senderId: string }
  | { type: 'security-lockdown'; scope: 'global' | 'device'; targetHint?: string; senderId: string };

export type LiveBroadcastPayload =
  | { type: 'state-updated'; updatedAt: string; reason?: string }
  | { type: 'member-registered'; kind: 'student' | 'teacher'; id: string; name: string }
  | { type: 'photo-added'; item: Record<string, unknown> }
  | { type: 'photo-deleted'; id: string; driveFileId?: string }
  | { type: 'accounts-reset'; resetAt?: string }
  | { type: 'security-lockdown'; scope: 'global' | 'device'; targetHint?: string };

export type SubscribeLiveBroadcastOptions = {
  /**
   * When true, declares an authenticated cloud subscriber that requires the
   * Supabase Realtime channel (subject to Web leader election & foreground state).
   * Defaults to `false` (local + cross-tab only until `setRealtimeCloudEnabled(true)`).
   */
  requireCloud?: boolean;
};

type LiveBroadcastListener = (event: LiveBroadcastEvent) => void;
type TabLeadershipListener = (isLeader: boolean) => void;
type LocalTabMessageListener = (data: unknown, senderId: string) => void;

type TabControlEnvelope =
  | { __tabCtrl: 'leader-heartbeat'; clientId: string; hidden: boolean; ts: number }
  | { __tabCtrl: 'leader-resign'; clientId: string; ts: number }
  | { __tabCtrl: 'relay-cloud'; clientId: string; event: LiveBroadcastEvent }
  | { __tabCtrl: 'local-topic'; clientId: string; topic: string; data: unknown };

type StoredLeaderLease = {
  id: string;
  exp: number;
  hidden: boolean;
};

export const SUPABASE_CHANNEL_NAME = 'class10t4-live-v1';
export const SUPABASE_ADMIN_CHANNEL_NAME = 'class10t4-admin-v1';
const SUPABASE_EVENT_NAME = 'live';
const TAB_CHANNEL_NAME = 'class10t4-tab-sync';
const LEADER_LEASE_KEY = 'class10t4:tab-leader:v1';

const PRIVILEGED_LIVE_EVENT_TYPES = new Set<string>(['security-lockdown', 'accounts-reset']);

/** Returns true for admin-only broadcast events (`security-lockdown`, `accounts-reset`). */
export function isPrivilegedLiveEventType(eventType: string): boolean {
  return PRIVILEGED_LIVE_EVENT_TYPES.has(eventType);
}

/** Routes admin-only events to the GVCN-write-restricted private topic (`class10t4-admin-v1`). */
export function getRealtimeTopicForEvent(eventType: string): string {
  return isPrivilegedLiveEventType(eventType)
    ? SUPABASE_ADMIN_CHANNEL_NAME
    : SUPABASE_CHANNEL_NAME;
}

/**
 * Prevents spoofed Realtime Broadcasts: privileged events (`security-lockdown`,
 * `accounts-reset`) are STRICTLY REJECTED if received on the general member channel
 * (`class10t4-live-v1`); they are accepted ONLY from the teacher-write-only topic
 * (`class10t4-admin-v1`, enforced by PostgreSQL `realtime.messages` RLS).
 */
export function isAllowedIncomingLiveEvent(topic: string, eventType: string): boolean {
  if (topic === SUPABASE_ADMIN_CHANNEL_NAME) {
    return isPrivilegedLiveEventType(eventType);
  }
  if (topic === SUPABASE_CHANNEL_NAME) {
    return !isPrivilegedLiveEventType(eventType);
  }
  return false;
}

const MAX_PENDING_EVENTS = 25;
const IDLE_TEARDOWN_MS = 12_000;
const HIDDEN_DORMANCY_MS = 30_000;
const LEADER_LEASE_MS = 10_000;
const LEADER_HEARTBEAT_MS = 4_000;
const LEADER_CHECK_MS = 4_500;

const CLIENT_ID = `cli_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

const listeners = new Set<LiveBroadcastListener>();
const tabLeadershipListeners = new Set<TabLeadershipListener>();
const localTopicListeners = new Map<string, Set<LocalTabMessageListener>>();
const pendingQueue: LiveBroadcastEvent[] = [];

let realtimeCloudEnabled = false;
let cloudSubscriberCount = 0;

let supaChannel: RealtimeChannel | null = null;
let supaStatus: 'idle' | 'subscribing' | 'subscribed' = 'idle';
let supaAdminChannel: RealtimeChannel | null = null;
let supaAdminStatus: 'idle' | 'subscribing' | 'subscribed' = 'idle';
let channelConnectSeq = 0;
let reconnectAttempt = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let adminReconnectAttempt = 0;
let adminReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let idleTeardownTimer: ReturnType<typeof setTimeout> | null = null;
let hiddenDormancyTimer: ReturnType<typeof setTimeout> | null = null;
let isDormantHidden = false;

let tabChannel: BroadcastChannel | null = null;
let cleanupLifecycleHooks: (() => void) | null = null;

// Web cross-tab leadership state (non-web or headless environments default to leader).
let isTabLeader = true;
let leaderLoopTimer: ReturnType<typeof setInterval> | null = null;
let leaderClaimTimer: ReturnType<typeof setTimeout> | null = null;
let lastExternalLeaderAt = 0;
let lastExternalLeaderId: string | null = null;

export function getRealtimeClientId(): string {
  return CLIENT_ID;
}

function isWebBrowserWithBroadcast(): boolean {
  return (
    Platform.OS === 'web' &&
    typeof window !== 'undefined' &&
    typeof BroadcastChannel !== 'undefined'
  );
}

function isPageHidden(): boolean {
  if (Platform.OS === 'web') {
    return typeof document !== 'undefined' && document.visibilityState === 'hidden';
  }
  return AppState.currentState !== 'active';
}

export function isRealtimeCloudEnabled(): boolean {
  return realtimeCloudEnabled || cloudSubscriberCount > 0;
}

export function isRealtimeTabLeader(): boolean {
  return isTabLeader;
}

function hasAnyActiveConsumer(): boolean {
  return (
    listeners.size > 0 ||
    tabLeadershipListeners.size > 0 ||
    localTopicListeners.size > 0 ||
    cloudSubscriberCount > 0 ||
    realtimeCloudEnabled
  );
}

function shouldKeepCloudRealtimeOpen(): boolean {
  if (!isSupabaseConfigured) return false;
  if (!isRealtimeCloudEnabled() && pendingQueue.length === 0) return false;
  if (isDormantHidden && pendingQueue.length === 0) return false;
  if (isWebBrowserWithBroadcast() && !isTabLeader && pendingQueue.length === 0) {
    return false;
  }
  return true;
}

function isValidLiveEvent(value: unknown): value is LiveBroadcastEvent {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<LiveBroadcastEvent>;
  if (typeof candidate.senderId !== 'string' || !candidate.senderId) return false;

  switch (candidate.type) {
    case 'state-updated':
      return typeof candidate.updatedAt === 'string';
    case 'member-registered':
      return (
        (candidate.kind === 'student' || candidate.kind === 'teacher') &&
        typeof candidate.id === 'string' &&
        typeof candidate.name === 'string'
      );
    case 'photo-added':
      return Boolean(candidate.item) && typeof candidate.item === 'object';
    case 'photo-deleted':
      return (
        typeof candidate.id === 'string' &&
        (candidate.driveFileId === undefined || typeof candidate.driveFileId === 'string')
      );
    case 'accounts-reset':
      return candidate.resetAt === undefined || typeof candidate.resetAt === 'string';
    case 'security-lockdown':
      return (
        (candidate.scope === 'global' || candidate.scope === 'device') &&
        (candidate.targetHint === undefined || typeof candidate.targetHint === 'string')
      );
    default:
      return false;
  }
}

function isTabControlEnvelope(value: unknown): value is TabControlEnvelope {
  if (!value || typeof value !== 'object') return false;
  const ctrl = (value as { __tabCtrl?: unknown }).__tabCtrl;
  return (
    ctrl === 'leader-heartbeat' ||
    ctrl === 'leader-resign' ||
    ctrl === 'relay-cloud' ||
    ctrl === 'local-topic'
  );
}

function dispatchToListeners(event: LiveBroadcastEvent): void {
  for (const listener of Array.from(listeners)) {
    try {
      listener(event);
    } catch {
      // Never let one failing listener break other subscribers.
    }
  }
}

function dispatchLocalTopic(topic: string, data: unknown, senderId: string): void {
  const subs = localTopicListeners.get(topic);
  if (!subs || subs.size === 0) return;
  for (const listener of Array.from(subs)) {
    try {
      listener(data, senderId);
    } catch {
      // Isolate subscriber errors.
    }
  }
}

function notifyLeadershipChange(nextLeader: boolean): void {
  if (isTabLeader === nextLeader) return;
  isTabLeader = nextLeader;
  for (const listener of Array.from(tabLeadershipListeners)) {
    try {
      listener(nextLeader);
    } catch {
      // Isolate subscriber errors.
    }
  }

  if (nextLeader) {
    if (shouldKeepCloudRealtimeOpen()) {
      ensureSupabaseChannel();
    }
  } else if (pendingQueue.length === 0) {
    teardownSupabaseChannel();
  }
}

function readLeaderLease(): StoredLeaderLease | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(LEADER_LEASE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredLeaderLease> | null;
    if (
      parsed &&
      typeof parsed.id === 'string' &&
      typeof parsed.exp === 'number' &&
      Number.isFinite(parsed.exp)
    ) {
      return { id: parsed.id, exp: parsed.exp, hidden: Boolean(parsed.hidden) };
    }
  } catch {
    // Ignore storage restrictions.
  }
  return null;
}

function writeLeaderLease(hidden: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    const lease: StoredLeaderLease = {
      id: CLIENT_ID,
      exp: Date.now() + LEADER_LEASE_MS,
      hidden,
    };
    window.localStorage.setItem(LEADER_LEASE_KEY, JSON.stringify(lease));
  } catch {
    // Ignore storage quota/restrictions.
  }
}

function releaseLeaderLeaseIfOwned(): void {
  if (typeof window === 'undefined') return;
  try {
    const current = readLeaderLease();
    if (current && current.id === CLIENT_ID) {
      window.localStorage.removeItem(LEADER_LEASE_KEY);
    }
  } catch {
    // Ignore storage errors.
  }
}

function postRawToTabChannel(payload: unknown): void {
  if (!isWebBrowserWithBroadcast()) return;

  if (tabChannel) {
    try {
      tabChannel.postMessage(payload);
    } catch {
      // Ignore closed/unsupported BroadcastChannel errors.
    }
    return;
  }

  try {
    const ephemeral = new BroadcastChannel(TAB_CHANNEL_NAME);
    try {
      ephemeral.postMessage(payload);
    } finally {
      ephemeral.close();
    }
  } catch {
    // Ignore unsupported BroadcastChannel environments.
  }
}

function resignLeadership(): void {
  const wasLeader = isTabLeader;
  releaseLeaderLeaseIfOwned();
  if (wasLeader) {
    postRawToTabChannel({
      __tabCtrl: 'leader-resign',
      clientId: CLIENT_ID,
      ts: Date.now(),
    } satisfies TabControlEnvelope);
    notifyLeadershipChange(false);
  }
}

function evaluateLeadership(): void {
  if (!isWebBrowserWithBroadcast()) {
    notifyLeadershipChange(true);
    return;
  }
  if (!isRealtimeCloudEnabled() && tabLeadershipListeners.size === 0) {
    return;
  }

  const now = Date.now();
  const hidden = isPageHidden();

  // If this tab has entered hidden dormancy, do not hold or claim leadership.
  if (isDormantHidden) {
    if (isTabLeader) resignLeadership();
    return;
  }

  const lease = readLeaderLease();
  const leaseAlive = Boolean(lease && lease.exp > now);
  const externalHeartbeatFresh =
    Boolean(lastExternalLeaderId) && now - lastExternalLeaderAt < LEADER_LEASE_MS;

  if (isTabLeader) {
    // Refresh lease unless another visible tab took over while we were hidden.
    if (leaseAlive && lease && lease.id !== CLIENT_ID && (!lease.hidden || hidden)) {
      notifyLeadershipChange(false);
      return;
    }
    writeLeaderLease(hidden);
    postRawToTabChannel({
      __tabCtrl: 'leader-heartbeat',
      clientId: CLIENT_ID,
      hidden,
      ts: now,
    } satisfies TabControlEnvelope);
    return;
  }

  // Follower: claim leadership if lease expired, or if current leader is hidden while we are visible.
  const canPreemptHiddenLeader = Boolean(!hidden && leaseAlive && lease?.hidden);
  const noActiveLeader = !leaseAlive && !externalHeartbeatFresh;

  if (noActiveLeader || canPreemptHiddenLeader || lease?.id === CLIENT_ID) {
    writeLeaderLease(hidden);
    lastExternalLeaderId = null;
    notifyLeadershipChange(true);
    postRawToTabChannel({
      __tabCtrl: 'leader-heartbeat',
      clientId: CLIENT_ID,
      hidden,
      ts: now,
    } satisfies TabControlEnvelope);
  }
}

function startLeaderElectionIfNeeded(): void {
  if (!isWebBrowserWithBroadcast()) return;
  if (!isRealtimeCloudEnabled() && tabLeadershipListeners.size === 0) return;
  if (leaderLoopTimer) return;

  ensureTabChannel();
  ensureLifecycleHooks();

  // Initial claim/check synchronously so cold single-tab load becomes leader immediately,
  // and notify listeners cleanly if a newly opened follower tab transitions from default `true` -> `false`.
  const lease = readLeaderLease();
  const now = Date.now();
  const hidden = isPageHidden();
  if (!lease || lease.exp <= now || lease.id === CLIENT_ID || (!hidden && lease.hidden)) {
    writeLeaderLease(hidden);
    notifyLeadershipChange(true);
    postRawToTabChannel({
      __tabCtrl: 'leader-heartbeat',
      clientId: CLIENT_ID,
      hidden,
      ts: now,
    } satisfies TabControlEnvelope);
  } else {
    lastExternalLeaderId = lease.id;
    lastExternalLeaderAt = now;
    notifyLeadershipChange(false);
  }

  leaderLoopTimer = setInterval(() => {
    evaluateLeadership();
  }, Math.min(LEADER_HEARTBEAT_MS, LEADER_CHECK_MS));
}

function stopLeaderElection(): void {
  if (leaderLoopTimer) {
    clearInterval(leaderLoopTimer);
    leaderLoopTimer = null;
  }
  if (leaderClaimTimer) {
    clearTimeout(leaderClaimTimer);
    leaderClaimTimer = null;
  }
  releaseLeaderLeaseIfOwned();
  isTabLeader = !isWebBrowserWithBroadcast();
  lastExternalLeaderId = null;
  lastExternalLeaderAt = 0;
}

function clearCloudTimers(): void {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (adminReconnectTimer) {
    clearTimeout(adminReconnectTimer);
    adminReconnectTimer = null;
  }
  if (idleTeardownTimer) {
    clearTimeout(idleTeardownTimer);
    idleTeardownTimer = null;
  }
  if (hiddenDormancyTimer) {
    clearTimeout(hiddenDormancyTimer);
    hiddenDormancyTimer = null;
  }
}

function closeTabChannel(): void {
  const existing = tabChannel;
  tabChannel = null;
  if (existing) {
    try {
      existing.onmessage = null;
      existing.close();
    } catch {
      // Ignore already-closed BroadcastChannel errors.
    }
  }
}

function teardownLifecycleHooks(): void {
  if (cleanupLifecycleHooks) {
    const cleanup = cleanupLifecycleHooks;
    cleanupLifecycleHooks = null;
    try {
      cleanup();
    } catch {
      // Ignore cleanup errors.
    }
  }
}

function teardownSupabaseChannel(): void {
  channelConnectSeq += 1;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (adminReconnectTimer) {
    clearTimeout(adminReconnectTimer);
    adminReconnectTimer = null;
  }
  const existing = supaChannel;
  supaChannel = null;
  supaStatus = 'idle';
  if (existing) {
    supabase.removeChannel(existing).catch(() => {});
  }
  const existingAdmin = supaAdminChannel;
  supaAdminChannel = null;
  supaAdminStatus = 'idle';
  if (existingAdmin) {
    supabase.removeChannel(existingAdmin).catch(() => {});
  }
}

function scheduleIdleTeardown(): void {
  if (shouldKeepCloudRealtimeOpen() || pendingQueue.length > 0) return;
  if (!supaChannel) {
    if (!hasAnyActiveConsumer()) {
      stopLeaderElection();
      closeTabChannel();
      teardownLifecycleHooks();
    }
    return;
  }
  if (idleTeardownTimer) clearTimeout(idleTeardownTimer);
  idleTeardownTimer = setTimeout(() => {
    idleTeardownTimer = null;
    if (!shouldKeepCloudRealtimeOpen() && pendingQueue.length === 0) {
      teardownSupabaseChannel();
      if (!hasAnyActiveConsumer()) {
        stopLeaderElection();
        closeTabChannel();
        teardownLifecycleHooks();
      }
    }
  }, IDLE_TEARDOWN_MS);
}

function sendViaSupabaseChannel(event: LiveBroadcastEvent): void {
  if (!isSupabaseConfigured) return;

  const isPrivileged = isPrivilegedLiveEventType(event.type);
  const targetChannel = isPrivileged ? supaAdminChannel : supaChannel;
  const targetStatus = isPrivileged ? supaAdminStatus : supaStatus;

  if (targetChannel && targetStatus === 'subscribed') {
    targetChannel
      .send({
        type: 'broadcast',
        event: SUPABASE_EVENT_NAME,
        payload: event,
      })
      .catch(() => {});
    if (!shouldKeepCloudRealtimeOpen()) {
      scheduleIdleTeardown();
    }
    return;
  }

  if (pendingQueue.length >= MAX_PENDING_EVENTS) {
    pendingQueue.shift();
  }
  pendingQueue.push(event);
  ensureSupabaseChannel();
}

function flushPendingQueue(): void {
  if (pendingQueue.length === 0) return;
  const remaining: LiveBroadcastEvent[] = [];
  for (const payload of pendingQueue.splice(0, pendingQueue.length)) {
    const isPrivileged = isPrivilegedLiveEventType(payload.type);
    const targetChannel = isPrivileged ? supaAdminChannel : supaChannel;
    const targetStatus = isPrivileged ? supaAdminStatus : supaStatus;
    if (targetChannel && targetStatus === 'subscribed') {
      targetChannel
        .send({
          type: 'broadcast',
          event: SUPABASE_EVENT_NAME,
          payload,
        })
        .catch(() => {});
    } else {
      remaining.push(payload);
    }
  }
  if (remaining.length > 0) {
    pendingQueue.push(...remaining);
  } else if (!shouldKeepCloudRealtimeOpen()) {
    scheduleIdleTeardown();
  }
}

function scheduleReconnect(): void {
  if (reconnectTimer) return;
  if (!shouldKeepCloudRealtimeOpen() && pendingQueue.length === 0) return;

  const circuitRemaining = supabaseCircuitBreaker.getSnapshot().remainingMs;
  const backoff = computeJitteredBackoffMs(reconnectAttempt, {
    baseMs: 2_000,
    maxMs: 60_000,
    jitterRatio: 0.35,
  });
  const delayMs = Math.max(backoff, circuitRemaining);
  reconnectAttempt = Math.min(reconnectAttempt + 1, 10);

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (shouldKeepCloudRealtimeOpen() || pendingQueue.length > 0) {
      ensureSupabaseChannel();
    }
  }, delayMs);
}

function scheduleAdminReconnect(): void {
  if (adminReconnectTimer) return;
  if (!shouldKeepCloudRealtimeOpen() && pendingQueue.length === 0) return;

  const circuitRemaining = supabaseCircuitBreaker.getSnapshot().remainingMs;
  const backoff = computeJitteredBackoffMs(adminReconnectAttempt, {
    baseMs: 2_000,
    maxMs: 60_000,
    jitterRatio: 0.35,
  });
  const delayMs = Math.max(backoff, circuitRemaining);
  adminReconnectAttempt = Math.min(adminReconnectAttempt + 1, 10);

  adminReconnectTimer = setTimeout(() => {
    adminReconnectTimer = null;
    if (shouldKeepCloudRealtimeOpen() || pendingQueue.length > 0) {
      ensureAdminChannel();
    }
  }, delayMs);
}

function openAdminChannel(connectSeq: number): void {
  if (connectSeq !== channelConnectSeq) return;
  if (supaAdminChannel || supaAdminStatus === 'subscribing' || supaAdminStatus === 'subscribed') {
    return;
  }
  if (!shouldKeepCloudRealtimeOpen() && pendingQueue.length === 0) {
    return;
  }
  if (adminReconnectTimer) {
    clearTimeout(adminReconnectTimer);
    adminReconnectTimer = null;
  }

  supaAdminStatus = 'subscribing';
  const adminChannel = supabase.channel(SUPABASE_ADMIN_CHANNEL_NAME, {
    config: {
      private: true,
      broadcast: { self: false, ack: false },
    },
  });
  supaAdminChannel = adminChannel;
  adminChannel
    .on('broadcast', { event: SUPABASE_EVENT_NAME }, (message: { payload?: unknown }) => {
      const payload = message?.payload;
      if (!isValidLiveEvent(payload)) return;
      if (!isAllowedIncomingLiveEvent(SUPABASE_ADMIN_CHANNEL_NAME, payload.type)) return;
      if (payload.senderId === CLIENT_ID) return;
      dispatchToListeners(payload);
      if (isWebBrowserWithBroadcast() && isTabLeader) {
        postRawToTabChannel(payload);
      }
    })
    .subscribe((status) => {
      if (supaAdminChannel !== adminChannel) return;
      if (status === 'SUBSCRIBED') {
        supaAdminStatus = 'subscribed';
        adminReconnectAttempt = 0;
        flushPendingQueue();
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        supaAdminChannel = null;
        supaAdminStatus = 'idle';
        supabase.removeChannel(adminChannel).catch(() => {});
        scheduleAdminReconnect();
      }
    });
}

function ensureAdminChannel(): void {
  if (!isSupabaseConfigured) return;
  if (supaAdminChannel || supaAdminStatus === 'subscribing' || supaAdminStatus === 'subscribed') {
    return;
  }
  if (!shouldKeepCloudRealtimeOpen() && pendingQueue.length === 0) {
    return;
  }
  const connectSeq = channelConnectSeq;
  const setAuthResult =
    typeof supabase.realtime?.setAuth === 'function' ? supabase.realtime.setAuth() : undefined;
  if (setAuthResult && typeof (setAuthResult as PromiseLike<unknown>).then === 'function') {
    void Promise.resolve(setAuthResult)
      .catch(() => {})
      .finally(() => {
        openAdminChannel(connectSeq);
      });
  } else {
    openAdminChannel(connectSeq);
  }
}

function handleTabControlMessage(msg: TabControlEnvelope): void {
  if (msg.clientId === CLIENT_ID) return;

  switch (msg.__tabCtrl) {
    case 'leader-heartbeat': {
      lastExternalLeaderId = msg.clientId;
      lastExternalLeaderAt = Date.now();
      const weHidden = isPageHidden();
      // Yield if the other tab is visible while we are hidden, or break ties deterministically.
      if (isTabLeader) {
        if ((weHidden && !msg.hidden) || (weHidden === msg.hidden && msg.clientId < CLIENT_ID)) {
          notifyLeadershipChange(false);
        }
      }
      return;
    }
    case 'leader-resign': {
      if (lastExternalLeaderId === msg.clientId) {
        lastExternalLeaderId = null;
        lastExternalLeaderAt = 0;
      }
      if (!isTabLeader && !isDormantHidden && !leaderClaimTimer) {
        const jitterMs = 20 + Math.floor(Math.random() * 100);
        leaderClaimTimer = setTimeout(() => {
          leaderClaimTimer = null;
          evaluateLeadership();
        }, jitterMs);
      }
      return;
    }
    case 'relay-cloud': {
      // Leader relays follower's emitted broadcast over its already-open WebSocket.
      if (isTabLeader && isValidLiveEvent(msg.event)) {
        sendViaSupabaseChannel(msg.event);
      }
      return;
    }
    case 'local-topic': {
      if (typeof msg.topic === 'string' && msg.topic) {
        dispatchLocalTopic(msg.topic, msg.data, msg.clientId);
      }
      return;
    }
  }
}

function ensureTabChannel(): void {
  if (tabChannel || !isWebBrowserWithBroadcast()) return;
  try {
    const bc = new BroadcastChannel(TAB_CHANNEL_NAME);
    bc.onmessage = (msg: MessageEvent) => {
      if (isTabControlEnvelope(msg.data)) {
        handleTabControlMessage(msg.data);
        return;
      }
      if (!isValidLiveEvent(msg.data)) return;
      if (msg.data.senderId === CLIENT_ID) return;
      dispatchToListeners(msg.data);
    };
    tabChannel = bc;
  } catch {
    tabChannel = null;
  }
}

function handleForegroundChange(visible: boolean): void {
  if (visible) {
    isDormantHidden = false;
    if (hiddenDormancyTimer) {
      clearTimeout(hiddenDormancyTimer);
      hiddenDormancyTimer = null;
    }
    if (isRealtimeCloudEnabled() || tabLeadershipListeners.size > 0) {
      evaluateLeadership();
    }
    if (shouldKeepCloudRealtimeOpen() && supaStatus === 'idle') {
      reconnectAttempt = 0;
      ensureSupabaseChannel();
    }
    return;
  }

  // Hidden / backgrounded: allow brief grace period (30s) before releasing WS slot.
  if (!hiddenDormancyTimer && (supaChannel || isTabLeader)) {
    hiddenDormancyTimer = setTimeout(() => {
      hiddenDormancyTimer = null;
      if (!isPageHidden()) return;
      isDormantHidden = true;
      if (isWebBrowserWithBroadcast() && isTabLeader) {
        resignLeadership();
      }
      if (pendingQueue.length === 0) {
        teardownSupabaseChannel();
      }
    }, HIDDEN_DORMANCY_MS);
  }
}

function ensureLifecycleHooks(): void {
  if (cleanupLifecycleHooks) return;

  if (Platform.OS === 'web') {
    if (typeof window !== 'undefined') {
      const onOnline = () => {
        reconnectAttempt = 0;
        if (shouldKeepCloudRealtimeOpen() && supaStatus === 'idle') {
          ensureSupabaseChannel();
        }
      };
      const onVisibility = () => {
        handleForegroundChange(
          typeof document === 'undefined' || document.visibilityState !== 'hidden',
        );
      };
      const onPageHide = () => {
        resignLeadership();
      };
      window.addEventListener('online', onOnline);
      window.addEventListener('pagehide', onPageHide);
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', onVisibility);
      }
      cleanupLifecycleHooks = () => {
        window.removeEventListener('online', onOnline);
        window.removeEventListener('pagehide', onPageHide);
        if (typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', onVisibility);
        }
      };
    }
  } else {
    const sub = AppState.addEventListener('change', (nextState) => {
      handleForegroundChange(nextState === 'active');
    });
    cleanupLifecycleHooks = () => {
      sub.remove();
    };
  }
}

function ensureSupabaseChannel(): void {
  if (!isSupabaseConfigured) return;
  if (idleTeardownTimer) {
    clearTimeout(idleTeardownTimer);
    idleTeardownTimer = null;
  }
  if (supaStatus === 'subscribing' || supaStatus === 'subscribed') {
    if (!supaAdminChannel && supaAdminStatus === 'idle') {
      ensureAdminChannel();
    }
    return;
  }

  ensureLifecycleHooks();
  supaStatus = 'subscribing';
  const connectSeq = ++channelConnectSeq;

  const openChannel = () => {
    if (connectSeq !== channelConnectSeq) return;
    if (!shouldKeepCloudRealtimeOpen() && pendingQueue.length === 0) {
      supaStatus = 'idle';
      return;
    }

    const channel = supabase.channel(SUPABASE_CHANNEL_NAME, {
      config: {
        private: true,
        broadcast: { self: false, ack: false },
      },
    });

    // Assign before `.subscribe(...)` so synchronous status callbacks match `supaChannel === channel`.
    supaChannel = channel;

    channel
      .on('broadcast', { event: SUPABASE_EVENT_NAME }, (message: { payload?: unknown }) => {
        const payload = message?.payload;
        if (!isValidLiveEvent(payload)) return;
        if (!isAllowedIncomingLiveEvent(SUPABASE_CHANNEL_NAME, payload.type)) return;
        if (payload.senderId === CLIENT_ID) return;
        dispatchToListeners(payload);
        // Leader relays incoming cloud broadcast to follower browser tabs at zero extra WS cost.
        if (isWebBrowserWithBroadcast() && isTabLeader) {
          postRawToTabChannel(payload);
        }
      })
      .subscribe((status) => {
        // Ignore callbacks from stale channels already replaced.
        if (supaChannel !== channel) return;

        if (status === 'SUBSCRIBED') {
          supaStatus = 'subscribed';
          reconnectAttempt = 0;
          flushPendingQueue();
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          teardownSupabaseChannel();
          scheduleReconnect();
        }
      });

    // Dedicated teacher-write-only channel (`class10t4-admin-v1`) for privileged
    // `security-lockdown` & `accounts-reset` broadcasts (enforced by `realtime.messages` RLS).
    openAdminChannel(connectSeq);
  };

  // Sync the authenticated user's JWT into Realtime BEFORE joining a `private: true` channel
  // so `realtime.messages` RLS (`public.app_is_member()`) evaluates against `auth.uid()`.
  const setAuthResult =
    typeof supabase.realtime?.setAuth === 'function' ? supabase.realtime.setAuth() : undefined;
  if (setAuthResult && typeof (setAuthResult as PromiseLike<unknown>).then === 'function') {
    void Promise.resolve(setAuthResult)
      .catch(() => {})
      .finally(() => {
        openChannel();
      });
  } else {
    openChannel();
  }
}

/**
 * Explicitly enables or disables cloud Supabase Realtime WebSocket connections.
 * Call with `true` only once the user is authenticated; `false` on sign-out/anonymous.
 */
export function setRealtimeCloudEnabled(enabled: boolean): void {
  const next = Boolean(enabled);
  if (realtimeCloudEnabled === next) return;
  realtimeCloudEnabled = next;

  if (isRealtimeCloudEnabled()) {
    isDormantHidden = isPageHidden();
    startLeaderElectionIfNeeded();
    if (shouldKeepCloudRealtimeOpen()) {
      ensureSupabaseChannel();
    }
  } else if (pendingQueue.length === 0) {
    clearCloudTimers();
    teardownSupabaseChannel();
    if (!hasAnyActiveConsumer()) {
      stopLeaderElection();
      closeTabChannel();
      teardownLifecycleHooks();
    }
  }
}

/**
 * Subscribe to cross-tab leader election changes on Web (used by `useRemoteSync`
 * and `useDriveGallery` so only 1 tab runs polling & Postgres Changes).
 */
export function subscribeTabLeadership(listener: TabLeadershipListener): () => void {
  tabLeadershipListeners.add(listener);
  startLeaderElectionIfNeeded();

  let active = true;
  return () => {
    if (!active) return;
    active = false;
    tabLeadershipListeners.delete(listener);
    if (!hasAnyActiveConsumer()) {
      clearCloudTimers();
      stopLeaderElection();
      closeTabChannel();
      teardownLifecycleHooks();
    }
  };
}

/**
 * Broadcast an arbitrary local-only message to sibling tabs in the same browser
 * (e.g. sharing freshly fetched cloud snapshots from leader -> followers with 0 DB hits).
 */
export function broadcastLocalTabMessage(topic: string, data: unknown): void {
  if (!topic || !isWebBrowserWithBroadcast()) return;
  postRawToTabChannel({
    __tabCtrl: 'local-topic',
    clientId: CLIENT_ID,
    topic,
    data,
  } satisfies TabControlEnvelope);
}

/** Subscribe to sibling-tab local messages published on `topic`. */
export function subscribeLocalTabMessage(
  topic: string,
  listener: LocalTabMessageListener,
): () => void {
  let subs = localTopicListeners.get(topic);
  if (!subs) {
    subs = new Set<LocalTabMessageListener>();
    localTopicListeners.set(topic, subs);
  }
  subs.add(listener);
  ensureTabChannel();

  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const set = localTopicListeners.get(topic);
    if (set) {
      set.delete(listener);
      if (set.size === 0) {
        localTopicListeners.delete(topic);
      }
    }
    if (!hasAnyActiveConsumer()) {
      clearCloudTimers();
      stopLeaderElection();
      closeTabChannel();
      teardownLifecycleHooks();
    }
  };
}

export function emitLiveBroadcast(event: LiveBroadcastPayload): void {
  const fullEvent: LiveBroadcastEvent = { ...event, senderId: CLIENT_ID };

  // 1. Notify in-process subscribers immediately.
  dispatchToListeners(fullEvent);

  // 2. Relay across browser tabs on Web instantaneously.
  postRawToTabChannel(fullEvent);

  // 3. Broadcast across devices via Supabase Realtime Broadcast.
  if (!isSupabaseConfigured) return;

  // On Web, if another active tab is the leader, relay through its existing WebSocket!
  if (
    isWebBrowserWithBroadcast() &&
    !isTabLeader &&
    lastExternalLeaderId &&
    Date.now() - lastExternalLeaderAt < LEADER_LEASE_MS
  ) {
    postRawToTabChannel({
      __tabCtrl: 'relay-cloud',
      clientId: CLIENT_ID,
      event: fullEvent,
    } satisfies TabControlEnvelope);
    return;
  }

  sendViaSupabaseChannel(fullEvent);
}

export function subscribeLiveBroadcast(
  listener: LiveBroadcastListener,
  options?: SubscribeLiveBroadcastOptions,
): () => void {
  const requireCloud = Boolean(options?.requireCloud);
  const wasAdded = !listeners.has(listener);
  listeners.add(listener);
  if (wasAdded && requireCloud) {
    cloudSubscriberCount += 1;
  }

  ensureTabChannel();
  if (isRealtimeCloudEnabled()) {
    isDormantHidden = isPageHidden();
    startLeaderElectionIfNeeded();
    if (shouldKeepCloudRealtimeOpen()) {
      ensureSupabaseChannel();
    }
  }

  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (listeners.delete(listener) && requireCloud) {
      cloudSubscriberCount = Math.max(0, cloudSubscriberCount - 1);
    }

    if (!shouldKeepCloudRealtimeOpen() && pendingQueue.length === 0) {
      clearCloudTimers();
      scheduleIdleTeardown();
    }
    if (!hasAnyActiveConsumer()) {
      stopLeaderElection();
      closeTabChannel();
      teardownLifecycleHooks();
    }
  };
}
