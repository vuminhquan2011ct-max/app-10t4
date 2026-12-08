import Ionicons from '@expo/vector-icons/Ionicons';
import { LinearGradient } from 'expo-linear-gradient';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, AppState, Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { Radius, Spacing } from '@/constants/theme';
import {
  activateShieldLock,
  clearShieldLock,
  detectClientAutomationSignals,
  getShieldLockState,
  hydrateShieldLock,
  isHoneypotDecoyPath,
  registerShieldShredHook,
  subscribeShieldLock,
  type ShieldLockCategory,
  type ShieldLockState,
} from '@/lib/client-shield';
import { getDeviceIdentity } from '@/lib/device-identity';
import {
  broadcastLocalTabMessage,
  isRealtimeTabLeader,
  setRealtimeCloudEnabled,
  subscribeLiveBroadcast,
  subscribeLocalTabMessage,
  subscribeTabLeadership,
} from '@/lib/realtime-bus';
import {
  checkSecurityStatusRemote,
  isServerSecurityEnabled,
  reportSecurityTrapRemote,
} from '@/lib/server-security';
import { hasStoredSupabaseSession, isSupabaseConfigured, supabase } from '@/lib/supabase';
import { useAuth } from '@/store/auth-store';

const LOCKDOWN_GRADIENT = ['#070305', '#1F070E', '#0F0409'] as const;
const SERVER_HEARTBEAT_MS = 90_000;
const SERVER_HEARTBEAT_JITTER_MS = 30_000;
const FOCUS_RECHECK_COOLDOWN_MS = 15_000;
const BROADCAST_RECHECK_COOLDOWN_MS = 10_000;
const MANUAL_RECHECK_COOLDOWN_MS = 5_000;
const SECURITY_STATUS_TAB_TOPIC = 'security-status-sync';

type SecurityStatusTabMessage =
  | {
      locked: true;
      category: ShieldLockCategory;
      reason: string;
      permanent: boolean;
      bannedUntilMs: number | null;
      signals?: string[];
    }
  | { locked: false };

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
  return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
}

function categoryLabel(cat: ShieldLockCategory): string {
  switch (cat) {
    case 'ai_bot':
      return 'AI BOT / SCRAPER';
    case 'headless_automation':
      return 'TRÌNH DUYỆT TỰ ĐỘNG (WEBDRIVER)';
    case 'exploit_scanner':
      return 'CÔNG CỤ QUÉT LỖ HỔNG';
    case 'honeypot_trap':
      return 'BẪY HONEYPOT KÍCH HOẠT';
    case 'injection_payload':
      return 'MÃ ĐỘC / INJECTION';
    case 'storage_tamper':
      return 'CAN THIỆP BỘ NHỚ TRÌNH DUYỆT';
    case 'dom_tamper':
      return 'CAN THIỆP GIAO DIỆN BẢO MẬT (DOM)';
    case 'device_quarantine':
      return 'KHÓA THIẾT BỊ (4D QUARANTINE)';
    case 'global_lockdown':
      return 'PHONG TỎA KHẨN CẤP TOÀN LỚP';
    case 'session_hijack':
      return 'BẤT THƯỜNG PHIÊN ĐĂNG NHẬP';
    case 'privilege_escalation':
      return 'GIẢ MẠO QUYỀN QUẢN TRỊ';
    default:
      return 'CẢNH BÁO XÂM NHẬP';
  }
}

function isLocalDevelopmentHost(): boolean {
  if (__DEV__) return true;
  if (Platform.OS !== 'web' || typeof window === 'undefined') return false;
  const host = (window.location?.hostname ?? '').toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

/**
 * Full-screen Shield v3 FORTRESS Lockdown Gate wrapping the entire app root.
 *
 * Defense layers active here:
 * 1. Multi-storage Quarantine Seal hydration + storage-wipe evasion detection.
 * 2. Root-level Decoy Route Honeypot (catches unauthenticated bots hitting `/wp-admin`, `/.env`, etc.).
 * 3. Stealth WebDriver / Playwright / Puppeteer / Selenium passive sensor (zero human false positives).
 * 4. Authoritative 4D Server Status Heartbeat (`ip` + `device` + `fp` + `user` + `global_lockdown`)
 *    on boot, focus wake, periodic 90s interval, and instant `<1s` Realtime `'security-lockdown'` push.
 * 5. Zero-trace local session & Realtime WebSocket shredder upon confirmed lock.
 * 6. Web DOM `MutationObserver` anti-tamper watchdog while locked (workspace remains 100% unmounted).
 */
export function SecurityLockdownGate({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const [lockState, setLockState] = useState<ShieldLockState | null>(() => getShieldLockState());
  const [deviceTag, setDeviceTag] = useState<string>('DEV-...');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [checkingServer, setCheckingServer] = useState(false);
  const [recheckHint, setRecheckHint] = useState<string | null>(null);
  const [domGuardNonce, setDomGuardNonce] = useState(0);

  const automationCheckedRef = useRef(false);
  const lastServerCheckRef = useRef(0);
  const lastBroadcastCheckRef = useRef(0);
  const lastManualCheckRef = useRef(0);
  const domTamperReportedRef = useRef(false);

  // ONLY treat caller as GVCN teacher bypass when backed by server-verified profile/JWT in P0-B mode
  // (prevents localStorage-forged `accountRole` from ever skipping Fortress checks).
  const isVerifiedTeacherAccount = isServerSecurityEnabled()
    ? auth.hasSupabaseAuth && auth.accountRole === 'teacher'
    : auth.accountRole === 'teacher' || auth.profile?.role === 'teacher';

  const syncServerSecurityStatus = useCallback(
    async (opts?: { force?: boolean; allowUnlock?: boolean }) => {
      if (!isSupabaseConfigured) return;
      const now = Date.now();
      if (!opts?.force && now - lastServerCheckRef.current < FOCUS_RECHECK_COOLDOWN_MS) {
        return;
      }
      lastServerCheckRef.current = now;

      const res = await checkSecurityStatusRemote({ loginId: auth.loginId });
      if (!res.reachable) return;

      if (res.teacherBypass) {
        if (getShieldLockState()?.locked) {
          clearShieldLock();
        }
        broadcastLocalTabMessage(SECURITY_STATUS_TAB_TOPIC, {
          locked: false,
        } satisfies SecurityStatusTabMessage);
        return;
      }

      if (res.banned || res.globalLockdown) {
        const lockCategory: ShieldLockCategory =
          res.category ?? (res.globalLockdown ? 'global_lockdown' : 'device_quarantine');
        const lockReason =
          res.reason ||
          (res.globalLockdown
            ? 'GVCN đang bật Phong tỏa Khẩn cấp toàn hệ thống Lớp 10T4.'
            : 'Thiết bị hoặc tài khoản này đang bị khóa bởi Pháo đài Bảo mật 10T4.');
        const permanent = Boolean(res.permanent);
        const bannedUntilMs = permanent ? null : (res.bannedUntilMs ?? null);
        const signals = [res.globalLockdown ? 'global_lockdown_active' : 'server_4d_ban_active'];
        activateShieldLock({
          category: lockCategory,
          reason: lockReason,
          permanent,
          bannedUntilMs,
          signals,
        });
        broadcastLocalTabMessage(SECURITY_STATUS_TAB_TOPIC, {
          locked: true,
          category: lockCategory,
          reason: lockReason,
          permanent,
          bannedUntilMs,
          signals,
        } satisfies SecurityStatusTabMessage);
        return;
      }

      // Server explicitly confirmed clean (e.g., GVCN clicked Unban or turned off Panic Mode)
      if (opts?.allowUnlock && getShieldLockState()?.locked) {
        clearShieldLock();
        broadcastLocalTabMessage(SECURITY_STATUS_TAB_TOPIC, {
          locked: false,
        } satisfies SecurityStatusTabMessage);
      }
    },
    [auth.loginId],
  );

  // Register Realtime + Supabase local session shredder hook
  useEffect(() => {
    return registerShieldShredHook(async () => {
      setRealtimeCloudEnabled(false);
      if (isSupabaseConfigured) {
        await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
      }
    });
  }, []);

  // Initialize cryptographic Device Identity + Multi-Storage Quarantine Seal hydration
  useEffect(() => {
    let mounted = true;
    void getDeviceIdentity().then((id) => {
      if (mounted) setDeviceTag(id.shortTag);
    });
    void hydrateShieldLock().then(({ state: restored, evasionDetected }) => {
      if (!mounted) return;
      setLockState(restored);
      if (evasionDetected && !isLocalDevelopmentHost()) {
        void reportSecurityTrapRemote({
          trapType: 'quarantine_evasion',
          path: '/quarantine-evasion',
          signals: ['quarantine_storage_evasion'],
        });
      }
    });
    const unsub = subscribeShieldLock((next) => {
      if (mounted) setLockState(next);
    });
    return () => {
      mounted = false;
      unsub();
    };
  }, []);

  // Root-level Decoy Route Honeypot + Passive Stealth WebDriver Sensor (production Web only)
  useEffect(() => {
    if (automationCheckedRef.current) return;
    if (auth.loading) return;
    automationCheckedRef.current = true;

    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const currentPath = window.location?.pathname ?? '/';
      if (isHoneypotDecoyPath(currentPath) && !isVerifiedTeacherAccount) {
        activateShieldLock({
          category: 'honeypot_trap',
          reason: `Phát hiện dò quét đường dẫn bẫy bảo mật (${currentPath}). Toàn bộ thiết bị đã bị khóa.`,
          signals: ['decoy_route_probe'],
        });
        void reportSecurityTrapRemote({
          trapType: 'decoy_route',
          path: currentPath,
          signals: ['decoy_route_probe'],
        }).then((res) => {
          if (res.teacherBypass) {
            clearShieldLock();
            return;
          }
          if (res.incidentId || res.bannedUntilMs !== undefined || res.permanent) {
            activateShieldLock({
              category: 'honeypot_trap',
              reason: `Phát hiện dò quét đường dẫn bẫy bảo mật (${currentPath}). Toàn bộ thiết bị đã bị khóa.`,
              incidentId: res.incidentId,
              permanent: res.permanent,
              bannedUntilMs: res.permanent ? null : res.bannedUntilMs ?? undefined,
              signals: ['decoy_route_probe'],
            });
          }
        });
        return;
      }
    }

    if (isLocalDevelopmentHost() || isVerifiedTeacherAccount) return;

    const signals = detectClientAutomationSignals();
    if (signals.length === 0) return;

    const currentPath =
      Platform.OS === 'web' && typeof window !== 'undefined'
        ? window.location?.pathname ?? '/'
        : '/';

    activateShieldLock({
      category: 'headless_automation',
      reason:
        'Pháo đài Bảo mật 10T4 phát hiện trình duyệt tự động hóa / AI Agent và đã khóa thiết bị này.',
      signals,
    });

    void reportSecurityTrapRemote({
      trapType: 'headless_bot',
      path: currentPath,
      signals,
    }).then((res) => {
      if (res.teacherBypass) {
        clearShieldLock();
        return;
      }
      if (res.incidentId || res.bannedUntilMs !== undefined || res.permanent) {
        activateShieldLock({
          category: 'headless_automation',
          reason:
            'Pháo đài Bảo mật 10T4 phát hiện trình duyệt tự động hóa / AI Agent và đã khóa thiết bị này.',
          incidentId: res.incidentId,
          permanent: res.permanent,
          bannedUntilMs: res.permanent ? null : res.bannedUntilMs ?? undefined,
          signals,
        });
      }
    });
  }, [auth.loading, isVerifiedTeacherAccount]);

  const isCurrentlyLocked = Boolean(lockState?.locked);

  // Authoritative Server Heartbeat:
  // - Gated behind an authenticated session, stored session, or active lock (0 Edge calls for anonymous cold loads).
  // - Runs ONLY on the elected Web leader tab (`isRealtimeTabLeader()`), with 90s..120s jitter,
  //   and relays confirmed lock/unlock updates to follower tabs over `BroadcastChannel`.
  useEffect(() => {
    if (auth.loading || !isSupabaseConfigured) return;

    const shouldRunHeartbeat =
      auth.canEnterApp || isCurrentlyLocked || hasStoredSupabaseSession();
    if (!shouldRunHeartbeat) return;

    let disposed = false;
    let heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
    let isLeader = isRealtimeTabLeader();

    const clearHeartbeatTimer = () => {
      if (heartbeatTimer) {
        clearTimeout(heartbeatTimer);
        heartbeatTimer = null;
      }
    };

    const scheduleNextHeartbeat = () => {
      clearHeartbeatTimer();
      if (disposed || !isLeader) return;
      const jitterMs = Math.floor(Math.random() * SERVER_HEARTBEAT_JITTER_MS);
      heartbeatTimer = setTimeout(() => {
        heartbeatTimer = null;
        if (disposed || !isLeader) return;
        const hidden =
          Platform.OS === 'web' &&
          typeof document !== 'undefined' &&
          document.visibilityState === 'hidden';
        if (!hidden) {
          void syncServerSecurityStatus({ force: true });
        }
        scheduleNextHeartbeat();
      }, SERVER_HEARTBEAT_MS + jitterMs);
    };

    // Subscribe to leader-relayed lockdown/unlock status updates on follower tabs (0 extra HTTP calls).
    const unsubTabStatus = subscribeLocalTabMessage(SECURITY_STATUS_TAB_TOPIC, (raw) => {
      if (!raw || typeof raw !== 'object') return;
      const msg = raw as Partial<SecurityStatusTabMessage>;
      if (msg.locked === true && msg.category && typeof msg.reason === 'string') {
        activateShieldLock({
          category: msg.category,
          reason: msg.reason,
          permanent: Boolean(msg.permanent),
          bannedUntilMs: msg.permanent ? null : (msg.bannedUntilMs ?? null),
          signals: Array.isArray(msg.signals) ? msg.signals : ['tab_relayed_lock'],
        });
      } else if (msg.locked === false && getShieldLockState()?.locked) {
        clearShieldLock();
      }
    });

    const unsubLeadership = subscribeTabLeadership((nextLeader) => {
      isLeader = nextLeader;
      if (nextLeader) {
        scheduleNextHeartbeat();
      } else {
        clearHeartbeatTimer();
      }
    });

    // Initial check on leader tab only (auto-unlock on clean response if currently in global_lockdown).
    if (isLeader) {
      void syncServerSecurityStatus({
        force: true,
        allowUnlock: getShieldLockState()?.category === 'global_lockdown',
      });
      scheduleNextHeartbeat();
    }

    // Instant Realtime Kill-Switch Push: when GVCN clicks "Khóa máy" or "Nút Đỏ Phong Tỏa",
    // verify against authoritative server with strict 10s broadcast throttle (prevents
    // broadcast-flood amplification DoS against `security-trap`!).
    const unsubLive = subscribeLiveBroadcast((ev) => {
      if (ev.type === 'security-lockdown') {
        if (!isLeader) return;
        const now = Date.now();
        if (now - lastBroadcastCheckRef.current < BROADCAST_RECHECK_COOLDOWN_MS) {
          return;
        }
        lastBroadcastCheckRef.current = now;
        void syncServerSecurityStatus({ force: true, allowUnlock: true });
      }
    });

    let cleanupFocus: (() => void) | null = null;
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const onVis = () => {
        if (document.visibilityState === 'visible' && isLeader) {
          void syncServerSecurityStatus();
        }
      };
      document.addEventListener('visibilitychange', onVis);
      cleanupFocus = () => document.removeEventListener('visibilitychange', onVis);
    } else {
      const sub = AppState.addEventListener('change', (state) => {
        if (state === 'active' && isLeader) {
          void syncServerSecurityStatus();
        }
      });
      cleanupFocus = () => sub.remove();
    }

    return () => {
      disposed = true;
      clearHeartbeatTimer();
      unsubTabStatus();
      unsubLeadership();
      unsubLive();
      cleanupFocus?.();
    };
  }, [auth.loading, auth.canEnterApp, isCurrentlyLocked, syncServerSecurityStatus]);

  // Live countdown ticker while locked
  useEffect(() => {
    if (!lockState?.locked) return;
    const timer = setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (
        !lockState.permanent &&
        lockState.bannedUntilMs !== null &&
        lockState.bannedUntilMs <= current
      ) {
        clearShieldLock();
      }
    }, 1_000);
    return () => clearInterval(timer);
  }, [lockState]);

  // Web DOM Anti-Tamper Watchdog while locked (re-renders & reports escalation if overlay is removed/hidden in DevTools)
  useEffect(() => {
    if (!lockState?.locked || Platform.OS !== 'web' || typeof document === 'undefined') return;
    if (typeof MutationObserver === 'undefined') return;

    const rootEl = document.getElementById('root') ?? document.body;
    if (!rootEl) return;

    const observer = new MutationObserver(() => {
      const sentinel = document.querySelector('[data-testid="fortress-lockdown-card"]') as HTMLElement | null;
      const hidden =
        !sentinel ||
        sentinel.style.display === 'none' ||
        sentinel.style.visibility === 'hidden' ||
        sentinel.style.opacity === '0';
      if (hidden) {
        setDomGuardNonce((n) => n + 1);
        if (!domTamperReportedRef.current && !isLocalDevelopmentHost()) {
          domTamperReportedRef.current = true;
          void reportSecurityTrapRemote({
            trapType: 'dom_tamper',
            path: '/lockdown-dom-tamper',
            signals: ['dom_tamper'],
          });
        }
      }
    });

    observer.observe(rootEl, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class', 'hidden'],
    });

    return () => observer.disconnect();
  }, [lockState?.locked, domGuardNonce]);

  const handleManualRecheck = async () => {
    const now = Date.now();
    if (checkingServer || now - lastManualCheckRef.current < MANUAL_RECHECK_COOLDOWN_MS) {
      return;
    }
    lastManualCheckRef.current = now;
    setCheckingServer(true);
    setRecheckHint(null);
    try {
      const res = await checkSecurityStatusRemote({ loginId: auth.loginId });
      if (!res.reachable) {
        setRecheckHint('Không thể kết nối máy chủ bảo mật. Vui lòng thử lại sau vài giây.');
        return;
      }
      if (!res.banned && !res.globalLockdown) {
        clearShieldLock();
        return;
      }
      setRecheckHint(
        res.globalLockdown
          ? 'Lệnh Phong tỏa Khẩn cấp của GVCN vẫn đang có hiệu lực.'
          : 'Lệnh khóa thiết bị trên máy chủ vẫn đang có hiệu lực. Hãy liên hệ GVCN kèm Mã sự cố.',
      );
    } finally {
      setCheckingServer(false);
    }
  };

  if (!lockState?.locked) {
    return <>{children}</>;
  }

  const remainingMs =
    !lockState.permanent && lockState.bannedUntilMs !== null
      ? Math.max(0, lockState.bannedUntilMs - nowMs)
      : null;

  const isGlobalLockdown = lockState.category === 'global_lockdown';
  const displayDeviceTag = lockState.deviceTag || deviceTag;

  return (
    <LinearGradient
      key={`lock-${domGuardNonce}`}
      colors={LOCKDOWN_GRADIENT}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={styles.backdrop}>
      <View testID="fortress-lockdown-card" style={styles.card}>
        <View style={styles.pillRow}>
          <View style={styles.liveDot} />
          <Text style={styles.pillText}>PHÁO ĐÀI BẢO MẬT 10T4 · SHIELD V3 FORTRESS</Text>
        </View>

        <View style={styles.iconCircle}>
          <Ionicons
            name={isGlobalLockdown ? 'lock-closed' : 'shield-half'}
            size={44}
            color="#F87171"
          />
        </View>

        <Text style={styles.title}>
          {isGlobalLockdown
            ? 'Hệ thống đang Phong tỏa Khẩn cấp'
            : lockState.permanent
              ? 'Thiết bị đã bị khóa vĩnh viễn'
              : 'Thiết bị & phiên truy cập đã bị khóa'}
        </Text>

        <View style={styles.catBadge}>
          <Ionicons name="warning" size={14} color="#FCA5A5" />
          <Text style={styles.catBadgeText}>{categoryLabel(lockState.category)}</Text>
        </View>

        <Text style={styles.reason}>{lockState.reason}</Text>

        <View style={styles.telemetryBox}>
          <View style={styles.telemetryRow}>
            <Text style={styles.telemetryLabel}>Mã sự cố</Text>
            <Text style={styles.telemetryValue}>{lockState.incidentId}</Text>
          </View>
          <View style={styles.telemetryRow}>
            <Text style={styles.telemetryLabel}>Định danh thiết bị</Text>
            <Text style={styles.telemetryValue}>{displayDeviceTag}</Text>
          </View>
          <View style={styles.telemetryRow}>
            <Text style={styles.telemetryLabel}>Trạng thái khóa</Text>
            <Text style={[styles.telemetryValue, styles.countdownText]}>
              {lockState.permanent
                ? 'VĨNH VIỄN · CHỜ GVCN'
                : remainingMs !== null
                  ? formatCountdown(remainingMs)
                  : isGlobalLockdown
                    ? 'ĐANG PHONG TỎA'
                    : 'CHỜ GVCN XÉT DUYỆT'}
            </Text>
          </View>
          {lockState.signals.length > 0 ? (
            <View style={styles.telemetryRow}>
              <Text style={styles.telemetryLabel}>Tín hiệu phát hiện</Text>
              <Text style={styles.telemetryValue} numberOfLines={2}>
                {lockState.signals.slice(0, 3).join(' · ')}
              </Text>
            </View>
          ) : null}
        </View>

        <Pressable
          onPress={() => void handleManualRecheck()}
          disabled={checkingServer}
          accessibilityRole="button"
          accessibilityLabel="Kiểm tra lại trạng thái mở khóa"
          style={({ pressed }) => [styles.recheckBtn, pressed && styles.pressed]}>
          {checkingServer ? (
            <ActivityIndicator size="small" color="#FECACA" />
          ) : (
            <Ionicons name="refresh" size={15} color="#FECACA" />
          )}
          <Text style={styles.recheckText}>
            {checkingServer ? 'Đang kiểm tra máy chủ...' : 'Kiểm tra lại trạng thái mở khóa'}
          </Text>
        </Pressable>

        {recheckHint ? <Text style={styles.recheckHint}>{recheckHint}</Text> : null}

        <Text style={styles.footerNote}>
          Toàn bộ phiên đăng nhập & dữ liệu tạm trên thiết bị này đã được xóa sạch. Lệnh khóa được
          đồng bộ 4 chiều (Thiết bị · Dấu vân tay · IP · Tài khoản) trên máy chủ. Nếu bạn là học
          sinh lớp 10T4 bị khóa nhầm, hãy gửi Mã sự cố & Định danh thiết bị cho GVCN để mở khóa
          trong Trung tâm Pháo đài Bảo mật (Gói Pro).
        </Text>
      </View>
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.four,
  },
  card: {
    width: '100%',
    maxWidth: 470,
    borderRadius: Radius.xl,
    borderWidth: 1.5,
    borderColor: 'rgba(248, 113, 113, 0.38)',
    backgroundColor: 'rgba(18, 6, 10, 0.94)',
    padding: Spacing.four + 4,
    alignItems: 'center',
    gap: Spacing.three,
  },
  pillRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: 'rgba(239, 68, 68, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(248, 113, 113, 0.35)',
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: Radius.pill,
  },
  liveDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#EF4444',
  },
  pillText: {
    color: '#FECACA',
    fontSize: 10,
    fontWeight: '900',
    letterSpacing: 0.7,
  },
  iconCircle: {
    width: 84,
    height: 84,
    borderRadius: 42,
    backgroundColor: 'rgba(239, 68, 68, 0.14)',
    borderWidth: 1.5,
    borderColor: 'rgba(248, 113, 113, 0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    color: '#FFFFFF',
    fontSize: 21,
    fontWeight: '900',
    textAlign: 'center',
    letterSpacing: -0.3,
  },
  catBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(127, 29, 29, 0.55)',
    borderColor: 'rgba(248, 113, 113, 0.4)',
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: Radius.md,
  },
  catBadgeText: {
    color: '#FCA5A5',
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  reason: {
    color: 'rgba(254, 226, 226, 0.9)',
    fontSize: 13.5,
    lineHeight: 20,
    textAlign: 'center',
  },
  telemetryBox: {
    width: '100%',
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.12)',
    backgroundColor: 'rgba(0, 0, 0, 0.38)',
    padding: Spacing.three,
    gap: Spacing.two,
  },
  telemetryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  telemetryLabel: {
    color: 'rgba(255, 255, 255, 0.6)',
    fontSize: 12,
    fontWeight: '600',
  },
  telemetryValue: {
    color: '#F8FAFC',
    fontSize: 12.5,
    fontWeight: '800',
    flexShrink: 1,
    textAlign: 'right',
  },
  countdownText: {
    color: '#FCA5A5',
    fontVariant: ['tabular-nums'],
    fontSize: 13.5,
  },
  recheckBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: 'rgba(248, 113, 113, 0.35)',
    backgroundColor: 'rgba(239, 68, 68, 0.12)',
  },
  recheckText: {
    color: '#FECACA',
    fontSize: 12,
    fontWeight: '800',
  },
  recheckHint: {
    color: '#FBBF24',
    fontSize: 11.5,
    textAlign: 'center',
    lineHeight: 16,
  },
  pressed: {
    opacity: 0.78,
  },
  footerNote: {
    color: 'rgba(255, 255, 255, 0.56)',
    fontSize: 11.5,
    lineHeight: 17,
    textAlign: 'center',
  },
});
