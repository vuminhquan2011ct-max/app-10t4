import Ionicons from '@expo/vector-icons/Ionicons';
import { LinearGradient } from 'expo-linear-gradient';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';

import { Radius, Spacing } from '@/constants/theme';
import {
  activateShieldLock,
  clearShieldLock,
  detectClientAutomationSignals,
  getShieldLockState,
  hydrateShieldLock,
  subscribeShieldLock,
  type ShieldLockCategory,
  type ShieldLockState,
} from '@/lib/client-shield';
import { reportSecurityTrapRemote } from '@/lib/server-security';
import { useAuth } from '@/store/auth-store';

const LOCKDOWN_GRADIENT = ['#090406', '#22080E', '#12050A'] as const;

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
 * Full-screen Shield v2 Lockdown Gate wrapping the app root.
 *
 * - For legitimate students & teachers: renders `{children}` with zero UI/perf overhead.
 * - On production Web, passively checks high-confidence WebDriver / Playwright / Puppeteer /
 *   Selenium automation signals (skipping localhost/dev and never locking GVCN).
 * - Whenever a server Edge Function returns `403 banned` or a honeypot trap triggers,
 *   unmounts the workspace completely and displays an active lockdown countdown screen
 *   without performing any unsafe CPU/memory/browser-crashing behavior.
 */
export function SecurityLockdownGate({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const [lockState, setLockState] = useState<ShieldLockState | null>(() => getShieldLockState());
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const automationCheckedRef = useRef(false);

  const isTeacherAccount = auth.accountRole === 'teacher' || auth.profile?.role === 'teacher';

  useEffect(() => {
    let mounted = true;
    void hydrateShieldLock().then((restored) => {
      if (mounted) setLockState(restored);
    });
    const unsub = subscribeShieldLock((next) => {
      if (mounted) setLockState(next);
    });
    return () => {
      mounted = false;
      unsub();
    };
  }, []);

  // Passive WebDriver / headless AI-agent sensor on production web only (zero false positives)
  useEffect(() => {
    if (automationCheckedRef.current) return;
    if (auth.loading) return;
    automationCheckedRef.current = true;

    if (isLocalDevelopmentHost() || isTeacherAccount) return;

    const signals = detectClientAutomationSignals();
    if (signals.length === 0) return;

    const currentPath =
      Platform.OS === 'web' && typeof window !== 'undefined'
        ? window.location?.pathname ?? '/'
        : '/';

    activateShieldLock({
      category: 'headless_automation',
      reason:
        'Hệ thống phòng thủ 10T4 phát hiện trình duyệt tự động hóa / AI Agent và đã khóa phiên truy cập.',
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
      if (res.incidentId || res.bannedUntilMs) {
        activateShieldLock({
          category: 'headless_automation',
          reason:
            'Hệ thống phòng thủ 10T4 phát hiện trình duyệt tự động hóa / AI Agent và đã khóa phiên truy cập.',
          incidentId: res.incidentId,
          bannedUntilMs: res.bannedUntilMs ?? undefined,
          signals,
        });
      }
    });
  }, [auth.loading, isTeacherAccount]);

  // Live countdown ticker while locked
  useEffect(() => {
    if (!lockState?.locked) return;
    const timer = setInterval(() => {
      const current = Date.now();
      setNowMs(current);
      if (lockState.bannedUntilMs !== null && lockState.bannedUntilMs <= current) {
        clearShieldLock();
      }
    }, 1_000);
    return () => clearInterval(timer);
  }, [lockState]);

  if (!lockState?.locked) {
    return <>{children}</>;
  }

  const remainingMs =
    lockState.bannedUntilMs !== null ? Math.max(0, lockState.bannedUntilMs - nowMs) : null;

  return (
    <LinearGradient
      colors={LOCKDOWN_GRADIENT}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={styles.backdrop}>
      <View style={styles.card}>
        <View style={styles.pillRow}>
          <View style={styles.liveDot} />
          <Text style={styles.pillText}>LÁ CHẮN BẢO MẬT 10T4 · SHIELD V2</Text>
        </View>

        <View style={styles.iconCircle}>
          <Ionicons name="shield-half" size={44} color="#F87171" />
        </View>

        <Text style={styles.title}>Phiên truy cập đã bị khóa</Text>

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
            <Text style={styles.telemetryLabel}>Thời gian khóa còn lại</Text>
            <Text style={[styles.telemetryValue, styles.countdownText]}>
              {remainingMs !== null ? formatCountdown(remainingMs) : 'Chờ GVCN xét duyệt'}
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

        <Text style={styles.footerNote}>
          Mọi hành vi dò quét tự động, AI scraper hoặc truy cập trái phép đều được ghi nhận và khóa
          đồng bộ trên máy chủ. Nếu bạn là học sinh lớp 10T4 bị khóa nhầm, hãy gửi Mã sự cố ở trên
          cho GVCN để mở khóa trong Trung tâm Radar Bảo mật.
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
    maxWidth: 460,
    borderRadius: Radius.xl,
    borderWidth: 1.5,
    borderColor: 'rgba(248, 113, 113, 0.35)',
    backgroundColor: 'rgba(20, 8, 12, 0.92)',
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
    fontSize: 10.5,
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
    fontSize: 22,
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
    backgroundColor: 'rgba(0, 0, 0, 0.35)',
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
    fontSize: 14,
  },
  footerNote: {
    color: 'rgba(255, 255, 255, 0.58)',
    fontSize: 11.5,
    lineHeight: 17,
    textAlign: 'center',
  },
});
