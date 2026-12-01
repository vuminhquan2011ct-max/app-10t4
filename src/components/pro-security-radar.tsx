import Ionicons from '@expo/vector-icons/Ionicons';
import { LinearGradient } from 'expo-linear-gradient';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useToast } from '@/components/ui/toast';
import { Radius, Shadow, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import {
  fetchSecurityOverviewRemote,
  unbanSecurityKeyRemote,
  type SecurityAuditLogItem,
  type SecurityOverviewSnapshot,
} from '@/lib/server-security';

const RADAR_GRADIENT = ['#0F172A', '#1E1B4B', '#311026'] as const;

function formatShortTimestamp(iso: string | null | undefined): string {
  if (!iso) return '--:--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--';
  const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} · ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatEventTitle(ev: SecurityAuditLogItem): string {
  const map: Record<string, string> = {
    blocked_ai_bot: 'Tóm gọn AI Bot / Scraper',
    blocked_headless_automation: 'Chặn trình duyệt tự động (WebDriver)',
    blocked_exploit_scanner: 'Chặn công cụ quét lỗ hổng',
    blocked_honeypot_trap: 'Bẫy Honeypot bắt dính bot',
    blocked_injection_payload: 'Chặn mã độc SQLi / XSS',
    trap_decoy_route: 'Bẫy đường dẫn giả (Honeypot Route)',
    trap_headless_bot: 'Cảm biến bắt AI/Headless Browser',
    trap_honeypot_form: 'Bẫy ô ẩn Form bắt bot',
    unauthorized_drive_delete: 'Chặn xoá tệp Drive trái phép (IDOR)',
    unauthorized_timetable_upload: 'Chặn đăng ảnh TKB trái phép',
    auth_burst_flood_autoban: 'Chặn spam đăng nhập tốc độ cao',
    pro_vault_burst_autoban: 'Chặn dò mã Gói Pro tự động',
    teacher_trap_test: 'GVCN kiểm thử bẫy Honeypot',
    manual_unban_by_teacher: 'GVCN gỡ khóa thủ công',
    manual_ban_by_teacher: 'GVCN khóa thủ công',
  };
  return map[ev.eventType] ?? ev.eventType;
}

function severityMeta(sev: SecurityAuditLogItem['severity']): {
  label: string;
  color: 'danger' | 'warning' | 'accentText';
  soft: 'dangerSoft' | 'warningSoft' | 'accentSoft';
} {
  if (sev === 'critical') return { label: 'ĐỎ · KHẨN', color: 'danger', soft: 'dangerSoft' };
  if (sev === 'warn') return { label: 'CẢNH BÁO', color: 'warning', soft: 'warningSoft' };
  return { label: 'THÔNG TIN', color: 'accentText', soft: 'accentSoft' };
}

/**
 * GVCN-only Live Security Radar & Active Ban Command Center inside Gói Pro.
 * Backed by strictly `public.app_is_teacher()` SECURITY DEFINER RPCs.
 */
export function ProSecurityRadar() {
  const theme = useTheme();
  const { showToast } = useToast();

  const [snapshot, setSnapshot] = useState<SecurityOverviewSnapshot | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [unbanningKey, setUnbanningKey] = useState<string | null>(null);

  const loadRadar = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    const res = await fetchSecurityOverviewRemote(30);
    if (res.ok && res.data) {
      setSnapshot(res.data);
    } else {
      setErrorMsg(
        res.error ||
          'Chưa đọc được dữ liệu Radar (cần đăng nhập GVCN với phiên Supabase JWT và chạy migration Shield v2).',
      );
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetchSecurityOverviewRemote(30).then((res) => {
      if (cancelled) return;
      if (res.ok && res.data) {
        setSnapshot(res.data);
        setErrorMsg(null);
      } else {
        setErrorMsg(
          res.error ||
            'Chưa đọc được dữ liệu Radar (cần đăng nhập GVCN với phiên Supabase JWT và chạy migration Shield v2).',
        );
      }
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleUnban = async (banKey: string) => {
    if (unbanningKey) return;
    setUnbanningKey(banKey);
    try {
      const res = await unbanSecurityKeyRemote(banKey);
      if (res.ok) {
        showToast('Đã gỡ khóa bảo mật thành công!', 'success');
        await loadRadar();
      } else {
        showToast(res.error || 'Không thể gỡ khóa lúc này', 'danger');
      }
    } finally {
      setUnbanningKey(null);
    }
  };

  const summary = snapshot?.summary ?? {
    totalActiveBans: 0,
    critical24h: 0,
    botsCaught24h: 0,
    trapsTriggered24h: 0,
    totalLogs24h: 0,
  };

  return (
    <Card style={styles.card}>
      <LinearGradient
        colors={RADAR_GRADIENT}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={[styles.hero, Shadow.card]}>
        <View style={styles.heroTop}>
          <View style={styles.livePill}>
            <View style={styles.liveDot} />
            <Text style={styles.livePillText}>SHIELD V2 · RADAR CHỐNG AI & HACKER</Text>
          </View>
          <Pressable
            onPress={() => void loadRadar()}
            disabled={loading}
            accessibilityRole="button"
            accessibilityLabel="Làm mới Radar bảo mật"
            style={({ pressed }) => [styles.refreshBtn, pressed && styles.pressed]}>
            {loading ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <Ionicons name="refresh" size={14} color="#FFFFFF" />
            )}
            <Text style={styles.refreshText}>Quét lại</Text>
          </Pressable>
        </View>

        <Text style={styles.heroTitle}>Trung tâm Phòng thủ 8 Tầng</Text>
        <Text style={styles.heroSub}>
          Tự động nhận diện AI Bot/Scraper, WebDriver, công cụ quét lỗ hổng & bẫy Honeypot — ghìm
          chậm (Tarpit) và khóa leo thang 24h → 72h → 7 ngày.
        </Text>

        <View style={styles.kpiGrid}>
          <View style={styles.kpiCell}>
            <Text style={[styles.kpiVal, { color: '#F87171' }]}>{summary.totalActiveBans}</Text>
            <Text style={styles.kpiLab}>Đang khóa</Text>
          </View>
          <View style={styles.kpiCell}>
            <Text style={[styles.kpiVal, { color: '#FBBF24' }]}>{summary.botsCaught24h}</Text>
            <Text style={styles.kpiLab}>Bot tóm 24h</Text>
          </View>
          <View style={styles.kpiCell}>
            <Text style={[styles.kpiVal, { color: '#C084FC' }]}>{summary.trapsTriggered24h}</Text>
            <Text style={styles.kpiLab}>Dính bẫy 24h</Text>
          </View>
          <View style={styles.kpiCell}>
            <Text style={[styles.kpiVal, { color: '#34D399' }]}>{summary.critical24h}</Text>
            <Text style={styles.kpiLab}>Cảnh báo đỏ</Text>
          </View>
        </View>
      </LinearGradient>

      {/* Active Defense Layers Strip */}
      <View style={styles.layerChips}>
        <Badge label={'Anti-AI robots.txt'} color={'success'} soft={'successSoft'} icon={'shield-checkmark'} />
        <Badge label={'WebDriver Sensor'} color={'accentText'} soft={'accentSoft'} icon={'hardware-chip-outline'} />
        <Badge label={'Honeypot Trap'} color={'purple'} soft={'purpleSoft'} icon={'bug-outline'} />
        <Badge label={'Server Tarpit'} color={'warning'} soft={'warningSoft'} icon={'hourglass-outline'} />
        <Badge label={'Auto-Ban 24h→7d'} color={'danger'} soft={'dangerSoft'} icon={'lock-closed'} />
      </View>

      {errorMsg ? (
        <View
          style={[
            styles.noticeBox,
            { backgroundColor: theme.warningSoft, borderColor: `${theme.warning}55` },
          ]}>
          <Ionicons name="information-circle" size={16} color={theme.warning} />
          <Text style={{ color: theme.textSecondary, fontSize: 12, flex: 1, lineHeight: 17 }}>
            {errorMsg}
          </Text>
        </View>
      ) : null}

      {/* Active Bans List with 1-Tap GVCN Unban */}
      <View style={styles.sectionBlock}>
        <Text style={[styles.subHead, { color: theme.text }]}>
          {`Danh sách đang bị khóa (${snapshot?.activeBans.length ?? 0})`}
        </Text>
        {!snapshot || snapshot.activeBans.length === 0 ? (
          <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
            Hiện chưa có IP hoặc tài khoản nào đang bị khóa. Hệ thống đang giám sát bình thường.
          </Text>
        ) : (
          snapshot.activeBans.map((b) => (
            <View
              key={b.banKey}
              style={[
                styles.banRow,
                { backgroundColor: theme.backgroundElement, borderColor: `${theme.danger}44` },
              ]}>
              <View style={styles.flex}>
                <View style={styles.rowTop}>
                  <Badge
                    label={`${b.banType.toUpperCase()} · Lần ${b.strikeCount}`}
                    color={'danger'}
                    soft={'dangerSoft'}
                  />
                  <Text style={[styles.keyCode, { color: theme.textMuted }]} numberOfLines={1}>
                    {b.banKey.length > 22 ? `${b.banKey.slice(0, 22)}…` : b.banKey}
                  </Text>
                </View>
                <Text style={[styles.banReason, { color: theme.text }]} numberOfLines={2}>
                  {b.reason}
                </Text>
                <Text style={{ color: theme.textMuted, fontSize: 11 }}>
                  {b.permanent
                    ? 'Khóa vĩnh viễn'
                    : `Hết hạn: ${formatShortTimestamp(b.bannedUntil)}`}
                </Text>
              </View>
              <Button
                label={unbanningKey === b.banKey ? '...' : 'Gỡ khóa'}
                variant={'soft'}
                size={'sm'}
                disabled={unbanningKey !== null}
                onPress={() => void handleUnban(b.banKey)}
              />
            </View>
          ))
        )}
      </View>

      {/* Recent Forensic Security Logs */}
      <View style={styles.sectionBlock}>
        <Text style={[styles.subHead, { color: theme.text }]}>
          {`Nhật ký Radar gần nhất (${snapshot?.recentLogs.length ?? 0})`}
        </Text>
        {!snapshot || snapshot.recentLogs.length === 0 ? (
          <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
            Chưa có sự kiện tấn công hay AI bot nào bị ghi nhận.
          </Text>
        ) : (
          snapshot.recentLogs.slice(0, 12).map((ev) => {
            const sev = severityMeta(ev.severity);
            const incidentId =
              typeof ev.detail?.incidentId === 'string' ? ev.detail.incidentId : null;
            return (
              <View
                key={ev.id}
                style={[styles.logRow, { borderBottomColor: theme.border }]}>
                <View style={styles.rowTop}>
                  <Badge label={sev.label} color={sev.color} soft={sev.soft} />
                  <Text style={{ color: theme.textMuted, fontSize: 11, fontWeight: '700' }}>
                    {`${ev.endpoint} · ${formatShortTimestamp(ev.createdAt)}`}
                  </Text>
                </View>
                <Text style={[styles.logTitle, { color: theme.text }]}>
                  {formatEventTitle(ev)}
                </Text>
                <Text style={{ color: theme.textSecondary, fontSize: 11.5 }} numberOfLines={2}>
                  {[
                    incidentId ? `Mã: ${incidentId}` : null,
                    ev.ipHashPrefix ? `IP#${ev.ipHashPrefix}` : null,
                    typeof ev.detail?.decoyPath === 'string' ? `Path: ${ev.detail.decoyPath}` : null,
                    Array.isArray(ev.detail?.reasons) && ev.detail.reasons.length > 0
                      ? `Tín hiệu: ${(ev.detail.reasons as string[]).slice(0, 3).join(', ')}`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ') || 'Đã ghi nhận vào nhật ký bất biến'}
                </Text>
              </View>
            );
          })
        )}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  pressed: { opacity: 0.8 },
  card: { gap: Spacing.three },
  hero: {
    borderRadius: Radius.lg,
    padding: Spacing.three + 2,
    gap: Spacing.two + 2,
  },
  heroTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  livePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(239, 68, 68, 0.2)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(248, 113, 113, 0.45)',
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: Radius.pill,
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    backgroundColor: '#34D399',
  },
  livePillText: {
    color: '#FECACA',
    fontSize: 9.5,
    fontWeight: '900',
    letterSpacing: 0.5,
  },
  refreshBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: Radius.pill,
  },
  refreshText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '800',
  },
  heroTitle: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '900',
    letterSpacing: -0.3,
  },
  heroSub: {
    color: 'rgba(226, 232, 240, 0.85)',
    fontSize: 12,
    lineHeight: 17,
  },
  kpiGrid: {
    flexDirection: 'row',
    gap: Spacing.two,
    marginTop: 2,
  },
  kpiCell: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.28)',
    borderRadius: Radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.14)',
    paddingVertical: 9,
    paddingHorizontal: 6,
    alignItems: 'center',
  },
  kpiVal: {
    fontSize: 18,
    fontWeight: '900',
  },
  kpiLab: {
    color: 'rgba(226, 232, 240, 0.78)',
    fontSize: 10,
    fontWeight: '700',
    marginTop: 2,
  },
  layerChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  noticeBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 10,
    borderRadius: Radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  sectionBlock: {
    gap: Spacing.two,
  },
  subHead: {
    fontSize: 14,
    fontWeight: '900',
  },
  banRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    padding: 11,
    borderRadius: Radius.md,
    borderWidth: 1,
  },
  rowTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    flexWrap: 'wrap',
  },
  keyCode: {
    fontSize: 11,
    fontWeight: '700',
  },
  banReason: {
    fontSize: 12.5,
    fontWeight: '700',
    marginTop: 3,
    lineHeight: 17,
  },
  logRow: {
    paddingBottom: Spacing.two,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 3,
  },
  logTitle: {
    fontSize: 13,
    fontWeight: '800',
  },
});
