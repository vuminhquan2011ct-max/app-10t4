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
import { emitLiveBroadcast } from '@/lib/realtime-bus';
import {
  fetchSecurityOverviewRemote,
  quarantineDeviceRemote,
  toggleGlobalLockdownRemote,
  unbanSecurityKeyRemote,
  type SecurityAuditLogItem,
  type SecurityDeviceItem,
  type SecurityOverviewSnapshot,
} from '@/lib/server-security';
import { useAuth } from '@/store/auth-store';

const RADAR_GRADIENT = ['#090D1F', '#1B133A', '#3B0D1E'] as const;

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
    blocked_command_injection: 'Chặn Command / Shell Injection',
    blocked_ssrf_probe: 'Chặn dò quét SSRF / JNDI',
    blocked_client_tamper: 'Chặn can thiệp trái phép phía Client',
    trap_decoy_route: 'Bẫy đường dẫn giả (Honeypot Route)',
    trap_headless_bot: 'Cảm biến bắt AI/Headless Browser',
    trap_honeypot_form: 'Bẫy ô ẩn Form bắt bot',
    trap_storage_tamper: 'Chặn sửa localStorage leo thang quyền',
    trap_privilege_escalation: 'Chặn giả mạo phiên Giáo viên',
    trap_dom_tamper: 'Chặn gỡ bỏ màn hình khóa (DOM Tamper)',
    trap_quarantine_evasion: 'Chặn xóa bộ nhớ né lệnh khóa máy',
    malicious_file_disguise: 'Chặn tệp mã độc giả dạng ảnh/tài liệu',
    unauthorized_drive_delete: 'Chặn xoá tệp Drive trái phép (IDOR)',
    unauthorized_timetable_upload: 'Chặn đăng ảnh TKB trái phép',
    auth_burst_flood_autoban: 'Chặn spam đăng nhập tốc độ cao',
    pro_vault_burst_autoban: 'Chặn dò mã Gói Pro tự động',
    quarantine_device_by_teacher: 'GVCN kích hoạt Khóa máy 4 chiều',
    global_lockdown_enabled: 'GVCN bật Phong tỏa Khẩn cấp toàn lớp',
    global_lockdown_disabled: 'GVCN tắt Phong tỏa Khẩn cấp',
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

function platformLabel(platform: string): string {
  if (platform === 'ios') return 'iOS';
  if (platform === 'android') return 'Android';
  if (platform === 'web') return 'Web';
  return 'Thiết bị';
}

/**
 * GVCN-only Shield v3 FORTRESS Command Center inside Gói Pro.
 * Backed by strictly `public.app_is_teacher()` SECURITY DEFINER RPCs:
 * - Global Emergency Panic Lockdown toggle (2-tap confirmed + instant Realtime kill-switch)
 * - Monitored Devices list with 1-Tap 4D Quarantine ("Khóa máy vĩnh viễn")
 * - Active 4D Bans (`device`, `fp`, `ip`, `user`) with 1-Tap Unban
 * - Immutable Forensic Security Audit Log
 */
export function ProSecurityRadar() {
  const theme = useTheme();
  const auth = useAuth();
  const { showToast } = useToast();

  const [snapshot, setSnapshot] = useState<SecurityOverviewSnapshot | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [unbanningKey, setUnbanningKey] = useState<string | null>(null);
  const [lockingDeviceHash, setLockingDeviceHash] = useState<string | null>(null);
  const [armedDeviceHash, setArmedDeviceHash] = useState<string | null>(null);
  const [armedLockdown, setArmedLockdown] = useState<boolean>(false);
  const [togglingLockdown, setTogglingLockdown] = useState<boolean>(false);

  const loadRadar = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    const res = await fetchSecurityOverviewRemote(35);
    if (res.ok && res.data) {
      setSnapshot(res.data);
    } else {
      setErrorMsg(
        res.error ||
          'Chưa đọc được dữ liệu Pháo đài (cần đăng nhập GVCN với phiên Supabase JWT và chạy migration Shield v3 Fortress).',
      );
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetchSecurityOverviewRemote(35).then((res) => {
      if (cancelled) return;
      if (res.ok && res.data) {
        setSnapshot(res.data);
        setErrorMsg(null);
      } else {
        setErrorMsg(
          res.error ||
            'Chưa đọc được dữ liệu Pháo đài (cần đăng nhập GVCN với phiên Supabase JWT và chạy migration Shield v3 Fortress).',
        );
      }
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Auto-disarm 2-tap confirmations after 6 seconds for safety
  useEffect(() => {
    if (!armedDeviceHash && !armedLockdown) return;
    const t = setTimeout(() => {
      setArmedDeviceHash(null);
      setArmedLockdown(false);
    }, 6_000);
    return () => clearTimeout(t);
  }, [armedDeviceHash, armedLockdown]);

  const handleUnban = async (banKey: string) => {
    if (unbanningKey) return;
    setUnbanningKey(banKey);
    try {
      const res = await unbanSecurityKeyRemote(banKey);
      if (res.ok) {
        emitLiveBroadcast({ type: 'security-lockdown', scope: 'device' });
        showToast('Đã gỡ khóa bảo mật thành công!', 'success');
        await loadRadar();
      } else {
        showToast(res.error || 'Không thể gỡ khóa lúc này', 'danger');
      }
    } finally {
      setUnbanningKey(null);
    }
  };

  const handleQuarantineDevice = async (dev: SecurityDeviceItem) => {
    if (lockingDeviceHash) return;
    if (armedDeviceHash !== dev.deviceHash) {
      setArmedDeviceHash(dev.deviceHash);
      showToast('Bấm "Xác nhận khóa" lần nữa trong 6 giây để Khóa máy 4 chiều ngay lập tức!', 'warning');
      return;
    }

    setArmedDeviceHash(null);
    setLockingDeviceHash(dev.deviceHash);
    try {
      const res = await quarantineDeviceRemote({
        deviceHash: dev.deviceHash,
        fpHash: dev.fpHash,
        ipHash: dev.ipHash,
        userId: dev.userId,
        reason: `GVCN Khóa máy 4 chiều (${dev.displayName || dev.loginId || dev.deviceHash.slice(0, 10)})`,
        durationHours: 0, // Permanent until GVCN unbans
      });
      if (res.ok) {
        // Push instant kill-switch signal so the attacker's active tab locks & wipes in <1s!
        emitLiveBroadcast({
          type: 'security-lockdown',
          scope: 'device',
          targetHint: dev.deviceHash.slice(0, 12),
        });
        showToast('Đã KHÓA MÁY 4 CHIỀU & thu hồi toàn bộ phiên của thiết bị này! 🔒', 'success');
        await loadRadar();
      } else {
        showToast(res.error || 'Không thể khóa thiết bị này lúc này', 'danger');
      }
    } finally {
      setLockingDeviceHash(null);
    }
  };

  const isGlobalLockdownActive = Boolean(snapshot?.lockdown?.active);

  const handleToggleGlobalLockdown = async () => {
    if (togglingLockdown) return;
    if (!armedLockdown) {
      setArmedLockdown(true);
      showToast(
        isGlobalLockdownActive
          ? 'Bấm lại để xác nhận MỞ LẠI toàn bộ hệ thống lớp!'
          : 'Bấm lại trong 6 giây để KÍCH HOẠT PHONG TỎA KHẨN CẤP toàn lớp!',
        'warning',
      );
      return;
    }

    setArmedLockdown(false);
    setTogglingLockdown(true);
    const nextEnable = !isGlobalLockdownActive;
    try {
      const res = await toggleGlobalLockdownRemote(nextEnable);
      if (res.ok) {
        emitLiveBroadcast({ type: 'security-lockdown', scope: 'global' });
        showToast(
          nextEnable
            ? 'ĐÃ BẬT PHONG TỎA KHẨN CẤP! Mọi máy khác đang bị khóa tức thì! 🚨'
            : 'Đã tắt Phong tỏa Khẩn cấp — lớp học đã mở lại bình thường!',
          nextEnable ? 'warning' : 'success',
        );
        await loadRadar();
      } else {
        showToast(res.error || 'Không thể thay đổi trạng thái Phong tỏa Khẩn cấp', 'danger');
      }
    } finally {
      setTogglingLockdown(false);
    }
  };

  const summary = snapshot?.summary ?? {
    totalActiveBans: 0,
    devicesQuarantined: 0,
    totalDevices: 0,
    critical24h: 0,
    botsCaught24h: 0,
    trapsTriggered24h: 0,
    totalLogs24h: 0,
  };

  const devices = snapshot?.devices ?? [];

  return (
    <Card style={styles.card}>
      <LinearGradient
        colors={RADAR_GRADIENT}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={[styles.hero, Shadow.card]}>
        <View style={styles.heroTop}>
          <View style={styles.livePill}>
            <View
              style={[
                styles.liveDot,
                { backgroundColor: isGlobalLockdownActive ? '#EF4444' : '#34D399' },
              ]}
            />
            <Text style={styles.livePillText}>
              {isGlobalLockdownActive
                ? 'ĐANG PHONG TỎA KHẨN CẤP · SHIELD V3'
                : 'SHIELD V3 FORTRESS · PHÁO ĐÀI 12 TẦNG'}
            </Text>
          </View>
          <Pressable
            onPress={() => void loadRadar()}
            disabled={loading}
            accessibilityRole="button"
            accessibilityLabel="Làm mới Pháo đài bảo mật"
            style={({ pressed }) => [styles.refreshBtn, pressed && styles.pressed]}>
            {loading ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <Ionicons name="refresh" size={14} color="#FFFFFF" />
            )}
            <Text style={styles.refreshText}>Quét lại</Text>
          </Pressable>
        </View>

        <Text style={styles.heroTitle}>Trung tâm Pháo đài Bảo mật 12 Tầng</Text>
        <Text style={styles.heroSub}>
          Khóa máy 4 chiều (Thiết bị · Dấu vân tay phần cứng · IP · Tài khoản), tự xóa sạch phiên
          trên máy kẻ xâm nhập, chống xóa localStorage & leo thang 24h → 72h → 7 ngày → Vĩnh viễn.
        </Text>

        <View style={styles.kpiGrid}>
          <View style={styles.kpiCell}>
            <Text style={[styles.kpiVal, { color: '#F87171' }]}>{summary.totalActiveBans}</Text>
            <Text style={styles.kpiLab}>Lệnh khóa</Text>
          </View>
          <View style={styles.kpiCell}>
            <Text style={[styles.kpiVal, { color: '#FB7185' }]}>
              {summary.devicesQuarantined ?? 0}
            </Text>
            <Text style={styles.kpiLab}>Máy bị khóa</Text>
          </View>
          <View style={styles.kpiCell}>
            <Text style={[styles.kpiVal, { color: '#FBBF24' }]}>{summary.botsCaught24h}</Text>
            <Text style={styles.kpiLab}>Tóm 24h</Text>
          </View>
          <View style={styles.kpiCell}>
            <Text style={[styles.kpiVal, { color: '#34D399' }]}>{summary.critical24h}</Text>
            <Text style={styles.kpiLab}>Cảnh báo đỏ</Text>
          </View>
        </View>
      </LinearGradient>

      {/* Active Defense Layers Strip */}
      <View style={styles.layerChips}>
        <Badge label={'4D Device Ban'} color={'danger'} soft={'dangerSoft'} icon={'hardware-chip-outline'} />
        <Badge label={'FP Hardware Seal'} color={'purple'} soft={'purpleSoft'} icon={'finger-print-outline'} />
        <Badge label={'Realtime Kill-Switch'} color={'warning'} soft={'warningSoft'} icon={'flash-outline'} />
        <Badge label={'Magic-Byte WAF'} color={'accentText'} soft={'accentSoft'} icon={'shield-checkmark'} />
        <Badge label={'DB Kernel RLS'} color={'success'} soft={'successSoft'} icon={'lock-closed'} />
      </View>

      {/* Global Emergency Panic Lockdown Switch (GVCN Red Button) */}
      <View
        style={[
          styles.panicBox,
          {
            backgroundColor: isGlobalLockdownActive ? 'rgba(239, 68, 68, 0.14)' : theme.backgroundElement,
            borderColor: isGlobalLockdownActive ? theme.danger : `${theme.danger}44`,
          },
        ]}>
        <View style={styles.flex}>
          <View style={styles.rowTop}>
            <Ionicons
              name={isGlobalLockdownActive ? 'alert-circle' : 'shield-outline'}
              size={16}
              color={theme.danger}
            />
            <Text style={[styles.panicTitle, { color: theme.text }]}>
              {isGlobalLockdownActive
                ? 'PHONG TỎA KHẨN CẤP ĐANG BẬT'
                : 'Nút Đỏ · Phong tỏa Khẩn cấp Toàn Hệ Thống'}
            </Text>
          </View>
          <Text style={{ color: theme.textSecondary, fontSize: 11.5, lineHeight: 16 }}>
            {isGlobalLockdownActive
              ? 'Toàn bộ máy không phải GVCN đều bị khóa ở tầng Database RLS & Edge Functions.'
              : 'Khi nghi bị tấn công hàng loạt, 1 chạm sẽ đóng băng toàn bộ tài khoản khác (<1 giây), chỉ giữ lại quyền GVCN.'}
          </Text>
        </View>
        <Button
          label={
            togglingLockdown
              ? '...'
              : armedLockdown
                ? isGlobalLockdownActive
                  ? 'Xác nhận MỞ'
                  : 'Xác nhận KHÓA'
                : isGlobalLockdownActive
                  ? 'Tắt Phong tỏa'
                  : 'Phong tỏa ngay'
          }
          variant={isGlobalLockdownActive ? 'soft' : 'danger'}
          size={'sm'}
          disabled={togglingLockdown}
          onPress={() => void handleToggleGlobalLockdown()}
        />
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

      {/* Monitored Devices with 1-Tap 4D Machine Lock */}
      <View style={styles.sectionBlock}>
        <Text style={[styles.subHead, { color: theme.text }]}>
          {`Thiết bị đang giám sát (${devices.length})`}
        </Text>
        {devices.length === 0 ? (
          <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
            Chưa có thiết bị nào gửi nhịp tim lên Pháo đài (sẽ tự cập nhật sau khi áp dụng migration
            Shield v3 & bật chế độ máy chủ).
          </Text>
        ) : (
          devices.slice(0, 12).map((dev) => {
            const isOwnTeacherDevice = Boolean(
              auth.userId && dev.userId && dev.userId === auth.userId,
            );
            const isArmed = armedDeviceHash === dev.deviceHash;
            return (
              <View
                key={dev.deviceHash}
                style={[
                  styles.banRow,
                  {
                    backgroundColor: theme.backgroundElement,
                    borderColor: dev.quarantined ? `${theme.danger}66` : theme.border,
                  },
                ]}>
                <View style={styles.flex}>
                  <View style={styles.rowTop}>
                    <Badge
                      label={dev.quarantined ? 'ĐÃ KHÓA MÁY' : platformLabel(dev.platform)}
                      color={dev.quarantined ? 'danger' : 'accentText'}
                      soft={dev.quarantined ? 'dangerSoft' : 'accentSoft'}
                    />
                    {isOwnTeacherDevice ? (
                      <Badge label={'MÁY GVCN'} color={'success'} soft={'successSoft'} />
                    ) : null}
                    <Text style={[styles.keyCode, { color: theme.textMuted }]} numberOfLines={1}>
                      {`DEV#${dev.deviceHash.slice(0, 8).toUpperCase()}`}
                    </Text>
                  </View>
                  <Text style={[styles.banReason, { color: theme.text }]} numberOfLines={1}>
                    {dev.displayName || dev.loginId || 'Khách / Chưa đăng nhập'}
                  </Text>
                  <Text style={{ color: theme.textMuted, fontSize: 11 }} numberOfLines={1}>
                    {[
                      dev.fpHash ? `FP#${dev.fpHash.slice(0, 8)}` : null,
                      dev.ipHash ? `IP#${dev.ipHash.slice(0, 8)}` : null,
                      dev.country ? dev.country : null,
                      `Hoạt động: ${formatShortTimestamp(dev.lastSeenAt)}`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                </View>
                {dev.quarantined ? (
                  <Button
                    label={unbanningKey === `device:${dev.deviceHash}` ? '...' : 'Mở máy'}
                    variant={'soft'}
                    size={'sm'}
                    disabled={unbanningKey !== null}
                    onPress={() => void handleUnban(`device:${dev.deviceHash}`)}
                  />
                ) : !isOwnTeacherDevice ? (
                  <Button
                    label={
                      lockingDeviceHash === dev.deviceHash
                        ? '...'
                        : isArmed
                          ? 'Xác nhận khóa'
                          : 'Khóa máy'
                    }
                    variant={isArmed ? 'danger' : 'soft'}
                    size={'sm'}
                    disabled={lockingDeviceHash !== null}
                    onPress={() => void handleQuarantineDevice(dev)}
                  />
                ) : null}
              </View>
            );
          })
        )}
      </View>

      {/* Active Bans List with 1-Tap GVCN Unban */}
      <View style={styles.sectionBlock}>
        <Text style={[styles.subHead, { color: theme.text }]}>
          {`Danh sách đang bị khóa (${snapshot?.activeBans.length ?? 0})`}
        </Text>
        {!snapshot || snapshot.activeBans.length === 0 ? (
          <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
            Hiện chưa có thiết bị, dấu vân tay, IP hoặc tài khoản nào đang bị khóa.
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
          {`Nhật ký Điều tra Pháp y gần nhất (${snapshot?.recentLogs.length ?? 0})`}
        </Text>
        {!snapshot || snapshot.recentLogs.length === 0 ? (
          <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
            Chưa có sự kiện tấn công hay AI bot nào bị ghi nhận.
          </Text>
        ) : (
          snapshot.recentLogs.slice(0, 15).map((ev) => {
            const sev = severityMeta(ev.severity);
            const incidentId =
              typeof ev.detail?.incidentId === 'string' ? ev.detail.incidentId : null;
            return (
              <View key={ev.id} style={[styles.logRow, { borderBottomColor: theme.border }]}>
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
                    typeof ev.detail?.deviceHashPrefix === 'string'
                      ? `DEV#${ev.detail.deviceHashPrefix}`
                      : null,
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
  panicBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    padding: 12,
    borderRadius: Radius.md,
    borderWidth: 1.2,
  },
  panicTitle: {
    fontSize: 13,
    fontWeight: '900',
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
