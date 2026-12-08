import Ionicons from '@expo/vector-icons/Ionicons';
import * as Haptics from 'expo-haptics';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { MascotAvatar } from '@/components/assistant/mascot-avatar';
import { Avatar } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { FadeIn } from '@/components/ui/fade-in';
import { Screen } from '@/components/ui/screen';
import { TextField } from '@/components/ui/text-field';
import { useToast } from '@/components/ui/toast';
import { MASCOTS } from '@/constants/decor-meta';
import { formatPoints } from '@/constants/entry-meta';
import {
  ACCENT_PRESET_LIST,
  Radius,
  Spacing,
  type ThemeColor,
  type ThemeMode,
} from '@/constants/theme';
import { MEMBER_ROLES, SUBJECT_TEACHER_PRESETS } from '@/constants/utilities-meta';
import { useBrandGradient, useTheme, useThemePreference } from '@/hooks/use-theme';
import {
  DRIVE_CONFIG,
  DRIVE_FOLDER_URL,
  formatBytes,
  isDriveUploadConfigured,
  uploadTextToDrive,
} from '@/lib/drive';
import { buildClassSummaryReport, exportJsonBackup, shareOrCopyText } from '@/lib/export';
import { clearNonFatalLogs, getNonFatalLogs, subscribeNonFatalLogs } from '@/lib/logger';
import { normalizePositionsList } from '@/lib/officer-roles';
import { MIN_STUDENT_PASSWORD_LENGTH } from '@/lib/student-accounts';
import { useAuth, type AccountRole } from '@/store/auth-store';
import { useClassStore, useClassSync } from '@/store/class-store';
import { useDecor } from '@/store/decor-store';
import { useSaved } from '@/store/saved-store';

type Ionicon = keyof typeof Ionicons.glyphMap;

const LOCAL_ROLES: {
  value: AccountRole;
  label: string;
  hint: string;
  icon: Ionicon;
  locked?: boolean;
}[] = [
  { value: 'student', label: 'Học sinh', hint: 'Nhiệm vụ & Xu', icon: 'person' },
  { value: 'subject_teacher', label: 'GV Bộ môn', hint: 'Đăng thông báo', icon: 'book', locked: true },
  {
    value: 'teacher',
    label: 'GV Chủ nhiệm',
    hint: 'Toàn quyền lớp',
    icon: 'shield-checkmark',
    locked: true,
  },
];

const THEME_MODES: { value: ThemeMode; label: string; icon: Ionicon }[] = [
  { value: 'system', label: 'Tự động', icon: 'phone-portrait-outline' },
  { value: 'light', label: 'Sáng', icon: 'sunny-outline' },
  { value: 'dark', label: 'Tối', icon: 'moon-outline' },
];

type SettingRowProps = {
  icon: Ionicon;
  iconColor: ThemeColor;
  iconBg: ThemeColor;
  title: string;
  subtitle?: string;
  onPress?: () => void;
  disabled?: boolean;
  rightText?: string;
  rightBadge?: { label: string; color: ThemeColor; soft: ThemeColor };
  chevron?: 'forward' | 'up' | 'down' | 'none';
  danger?: boolean;
  accessibilityLabel?: string;
};

function SettingRow({
  icon,
  iconColor,
  iconBg,
  title,
  subtitle,
  onPress,
  disabled = false,
  rightText,
  rightBadge,
  chevron = 'forward',
  danger = false,
  accessibilityLabel,
}: SettingRowProps) {
  const theme = useTheme();
  const chevronIcon: Ionicon | null =
    chevron === 'none'
      ? null
      : chevron === 'up'
        ? 'chevron-up'
        : chevron === 'down'
          ? 'chevron-down'
          : 'chevron-forward';

  const inner = (
    <>
      <View style={[styles.squircleIcon, { backgroundColor: theme[iconBg] }]}>
        <Ionicons name={icon} size={18} color={theme[iconColor]} />
      </View>
      <View style={styles.rowTextWrap}>
        <Text
          style={[styles.rowTitle, { color: danger ? theme.danger : theme.text }]}
          numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text style={[styles.rowSubtitle, { color: theme.textSecondary }]} numberOfLines={2}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {rightBadge ? (
        <Badge label={rightBadge.label} color={rightBadge.color} soft={rightBadge.soft} />
      ) : null}
      {rightText ? (
        <Text style={[styles.rowRightText, { color: theme.textMuted }]} numberOfLines={1}>
          {rightText}
        </Text>
      ) : null}
      {chevronIcon ? <Ionicons name={chevronIcon} size={16} color={theme.textMuted} /> : null}
    </>
  );

  if (!onPress) {
    return <View style={styles.settingRow}>{inner}</View>;
  }

  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.settingRow,
        pressed && !disabled && { backgroundColor: theme.backgroundElement },
        disabled && styles.disabledRow,
      ]}>
      {inner}
    </Pressable>
  );
}

export default function SettingsScreen() {
  const auth = useAuth();
  const {
    memberRole,
    isTeacher,
    canViewAll,
    isSubjectTeacher,
    subjectName,
    canEditClass,
    canAddStudents,
    classInfo,
    updateClass,
    currentStudent,
    registeredMembers,
    statsOfStudent,
    totals,
    ranking,
    fundSummary,
    classStreak,
    exportStateJson,
    importStateJson,
    resetDemoData,
  } = useClassStore();
  const { syncStatus, lastSyncedAt, pullNow } = useClassSync();
  const { count: savedCount } = useSaved();
  const nonFatalLogs = useSyncExternalStore(
    subscribeNonFatalLogs,
    getNonFatalLogs,
    getNonFatalLogs,
  );
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const theme = useTheme();
  const gradient = useBrandGradient();
  const { mode, setMode, accentKey, setAccentKey } = useThemePreference();
  const decor = useDecor();
  const activeMascot = MASCOTS[decor.mascotId] ?? MASCOTS.foxy;
  const { showToast } = useToast();

  // Rename cloud display name
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');

  // Teacher / Subject Teacher role switch password verification
  const [pendingRole, setPendingRole] = useState<AccountRole | null>(null);
  const [teacherSwitchId, setTeacherSwitchId] = useState('');
  const [teacherPass, setTeacherPass] = useState('');
  const [showTeacherPass, setShowTeacherPass] = useState(false);
  const [teacherPassError, setTeacherPassError] = useState<string | null>(null);
  const [pickedSubject, setPickedSubject] = useState(
    subjectName || SUBJECT_TEACHER_PRESETS[0].subject,
  );
  const [teacherDisplayDraft, setTeacherDisplayDraft] = useState('');

  // Class info inline editor
  const [editingClass, setEditingClass] = useState(false);
  const [cName, setCName] = useState(classInfo.name);
  const [cSchool, setCSchool] = useState(classInfo.school);
  const [cYear, setCYear] = useState(classInfo.year);
  const [cTeacher, setCTeacher] = useState(classInfo.teacherName);
  const [cMotto, setCMotto] = useState(classInfo.motto);
  const [cGoal, setCGoal] = useState(String(classInfo.goalPoints ?? 200));

  // Change / set personal account password & OAuth linking
  const [changingPass, setChangingPass] = useState(false);
  const [curPass, setCurPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [confirmNewPass, setConfirmNewPass] = useState('');
  const [passError, setPassError] = useState<string | null>(null);
  const [savingPass, setSavingPass] = useState(false);
  const [linkingProvider, setLinkingProvider] = useState<'google' | 'github' | null>(null);
  const [sendingResetEmail, setSendingResetEmail] = useState(false);
  const [resetCooldown, setResetCooldown] = useState(0);

  useEffect(() => {
    if (resetCooldown <= 0) return;
    const timer = setInterval(() => {
      setResetCooldown((sec) => (sec <= 1 ? 0 : sec - 1));
    }, 1_000);
    return () => clearInterval(timer);
  }, [resetCooldown]);

  // Backup import & reset confirmation
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState('');
  const [confirmReset, setConfirmReset] = useState(false);
  const [backingUpDrive, setBackingUpDrive] = useState(false);

  const displayName =
    auth.profile?.displayName?.trim() ||
    (isTeacher
      ? classInfo.teacherName
      : isSubjectTeacher
        ? `GV Bộ môn ${subjectName ?? ''}`.trim()
        : (currentStudent?.name ?? 'Học sinh'));

  const officerPositions = currentStudent
    ? normalizePositionsList(currentStudent.positions, currentStudent.position)
    : [];

  const myStats = currentStudent ? statsOfStudent(currentStudent.id) : null;
  const studentRosterCount = canViewAll
    ? ranking.length
    : registeredMembers.filter((m) => m.role === 'student').length;
  const isStudentProfile = !canViewAll && Boolean(currentStudent);

  const syncMeta = {
    synced: {
      label: auth.isCloudSyncEnabled
        ? 'Đang đồng bộ trực tuyến · Realtime'
        : 'Đã đồng bộ Cloud · RLS',
      shortLabel: 'Live',
      dotColor: theme.success,
      color: 'success' as const,
      soft: 'successSoft' as const,
      icon: 'cloud-done' as Ionicon,
    },
    syncing: {
      label: 'Đang đồng bộ trực tuyến...',
      shortLabel: 'Đang tải',
      dotColor: theme.warning,
      color: 'warning' as const,
      soft: 'warningSoft' as const,
      icon: 'sync' as Ionicon,
    },
    offline: {
      label: 'Mất kết nối mạng · Đang lưu tạm',
      shortLabel: 'Offline',
      dotColor: theme.danger,
      color: 'danger' as const,
      soft: 'dangerSoft' as const,
      icon: 'cloud-offline' as Ionicon,
    },
    local: {
      label: 'Chế độ ngoại tuyến',
      shortLabel: 'Local',
      dotColor: theme.textMuted,
      color: 'accentText' as const,
      soft: 'accentSoft' as const,
      icon: 'phone-portrait' as Ionicon,
    },
  }[syncStatus];

  const syncTimeLabel =
    lastSyncedAt && syncStatus === 'synced'
      ? new Date(lastSyncedAt).toLocaleTimeString('vi-VN', {
          hour: '2-digit',
          minute: '2-digit',
        })
      : null;

  const openClassEditor = () => {
    setCName(classInfo.name);
    setCSchool(classInfo.school);
    setCYear(classInfo.year);
    setCTeacher(classInfo.teacherName);
    setCMotto(classInfo.motto);
    setCGoal(String(classInfo.goalPoints ?? 200));
    setEditingClass((v) => !v);
  };

  const saveClassInfo = () => {
    const parsedGoal = Number.parseInt(cGoal, 10);
    updateClass({
      name: cName.trim() || classInfo.name,
      school: cSchool.trim() || classInfo.school,
      year: cYear.trim() || classInfo.year,
      teacherName: cTeacher.trim() || classInfo.teacherName,
      motto: cMotto.trim(),
      goalPoints: Number.isFinite(parsedGoal) && parsedGoal > 0 ? parsedGoal : 200,
    });
    setEditingClass(false);
    showToast('Đã cập nhật thông tin lớp!');
  };

  const handleRenameCloud = async () => {
    const clean = nameDraft.trim();
    if (clean.length < 2) {
      showToast('Họ và tên phải có ít nhất 2 ký tự.', 'warning');
      return;
    }
    const ok = await auth.renameMe(clean);
    if (ok) {
      setEditingName(false);
      showToast(
        auth.isCloudSyncEnabled
          ? 'Đã đổi tên hiển thị & đồng bộ lên lớp! ✨'
          : 'Đã đổi tên hiển thị!',
      );
    } else {
      showToast('Không thể cập nhật tên hiển thị lúc này.', 'danger');
    }
  };

  const handleManualSync = async () => {
    await pullNow();
    showToast('Đã đồng bộ dữ liệu & danh sách thành viên mới nhất! ⚡', 'info');
  };

  const canChangeOwnPass =
    (auth.accountRole === 'student' && Boolean(auth.studentId)) ||
    ((isTeacher || isSubjectTeacher) && Boolean(auth.teacherId));
  const hasGoogleLinked = auth.authProviders.includes('google');
  const hasGithubLinked = auth.authProviders.includes('github');
  const isOAuthWithoutPassword = !auth.hasAccountPassword;
  const minPasswordChars = Math.max(8, MIN_STUDENT_PASSWORD_LENGTH);

  const handleChangeOwnPassword = async () => {
    setPassError(null);
    if (!isOAuthWithoutPassword && !curPass.trim()) {
      setPassError('Vui lòng nhập mật khẩu hiện tại.');
      return;
    }
    if (newPass.trim().length < minPasswordChars) {
      setPassError(`Mật khẩu mới cần tối thiểu ${minPasswordChars} ký tự.`);
      return;
    }
    if (newPass.trim() !== confirmNewPass.trim()) {
      setPassError('Mật khẩu xác nhận không khớp!');
      return;
    }
    setSavingPass(true);
    try {
      const res = await auth.setOrChangeAccountPassword({
        currentPassword: curPass.trim() || undefined,
        newPassword: newPass,
      });
      if (!res.ok) {
        setPassError(res.error ?? 'Không thể cập nhật mật khẩu');
        return;
      }
      setCurPass('');
      setNewPass('');
      setConfirmNewPass('');
      setChangingPass(false);
      showToast(
        isOAuthWithoutPassword
          ? 'Đã đặt mật khẩu đăng nhập thành công! 🔐'
          : 'Đã đổi mật khẩu cá nhân thành công! 🔐',
      );
    } finally {
      setSavingPass(false);
    }
  };

  const handleLinkOAuthProvider = async (provider: 'google' | 'github') => {
    if (linkingProvider) return;
    setLinkingProvider(provider);
    const label = provider === 'google' ? 'Google' : 'GitHub';
    try {
      const res =
        provider === 'google'
          ? await auth.linkGoogleAccount()
          : await auth.linkGithubAccount();
      if (!res.ok) {
        if (res.providerNotEnabled) {
          showToast(
            res.error ??
              `${label} chưa được bật trên Supabase Dashboard — Admin hãy bật trong Authentication -> Providers!`,
            'warning',
          );
          return;
        }
        if (res.error) {
          showToast(res.error, 'danger');
        }
        return;
      }
      if (res.redirected) {
        return;
      }
      showToast(`Đã liên kết tài khoản ${label} thành công! ✨`);
    } finally {
      setLinkingProvider(null);
    }
  };

  const handleSendResetEmail = async () => {
    if (!auth.email || sendingResetEmail || resetCooldown > 0) return;
    setSendingResetEmail(true);
    try {
      const res = await auth.requestPasswordReset(auth.email);
      if (!res.ok) {
        showToast(res.error ?? 'Không thể gửi email đặt lại mật khẩu lúc này.', 'danger');
        return;
      }
      setResetCooldown(60);
      showToast(`Đã gửi email đặt lại mật khẩu tới ${auth.email}! Hãy kiểm tra Gmail. 📩`);
    } finally {
      setSendingResetEmail(false);
    }
  };

  const handleExportSummary = async () => {
    const report = buildClassSummaryReport({
      classInfo,
      totals,
      ranking,
      fundBalance: fundSummary.balance,
      streak: classStreak,
    });
    const res = await shareOrCopyText(report, `Báo cáo lớp ${classInfo.name}`);
    showToast(res === 'copied' ? 'Đã sao chép báo cáo lớp!' : 'Đã mở chia sẻ báo cáo!');
  };

  const handleBackupToDrive = async () => {
    if (backingUpDrive) return;
    setBackingUpDrive(true);
    try {
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      const fileName = `SaoLuu_Lop_${classInfo.name}_${stamp}.json`;
      const uploaded = await uploadTextToDrive({
        fileName,
        content: exportStateJson(),
        mimeType: 'application/json',
        uploaderName: displayName,
        uploaderRole: memberRole,
        category: 'backup',
      });
      showToast(
        `Đã sao lưu lên Google Drive ${DRIVE_CONFIG.folderName} (${formatBytes(uploaded.sizeBytes)})! ☁️`,
      );
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : `Không thể sao lưu lên Google Drive ${DRIVE_CONFIG.folderName}`,
        'danger',
      );
    } finally {
      setBackingUpDrive(false);
    }
  };

  const handleBackupJson = async () => {
    const res = await exportJsonBackup(exportStateJson());
    showToast(
      res === 'downloaded'
        ? 'Đã tải xuống tệp sao lưu JSON!'
        : res === 'copied'
          ? 'Đã sao chép bản sao lưu JSON!'
          : 'Đã chia sẻ bản sao lưu JSON!',
    );
  };

  const handleImportJson = () => {
    if (!importText.trim()) {
      showToast('Hãy dán nội dung JSON sao lưu trước', 'warning');
      return;
    }
    const ok = importStateJson(importText);
    if (ok) {
      setImportText('');
      setShowImport(false);
      showToast('Khôi phục dữ liệu từ bản sao lưu thành công!');
    } else {
      showToast('Tệp JSON không hợp lệ', 'danger');
    }
  };

  const handleReset = () => {
    if (!confirmReset) {
      setConfirmReset(true);
      showToast('Bấm lần nữa để xác nhận khôi phục dữ liệu mẫu', 'warning');
      return;
    }
    resetDemoData();
    setConfirmReset(false);
    showToast('Đã khôi phục dữ liệu mẫu');
  };

  const handleSelectRoleCard = async (target: AccountRole) => {
    setTeacherPassError(null);
    if (target === 'student') {
      if (auth.accountRole === 'student') return;
      setPendingRole(null);
      await auth.switchAccountRole('student');
      showToast('Hãy đăng nhập bằng Số ID & mật khẩu riêng của học sinh!', 'info');
      return;
    }

    // Switching directly between teacher -> subject_teacher can just open subject picker or switch.
    // Switching from student -> teacher/subject_teacher OR subject_teacher -> teacher requires server-verified teacher invite code or credentials.
    const needsPass =
      auth.accountRole === 'student' ||
      (auth.accountRole === 'subject_teacher' && target === 'teacher');

    if (!needsPass && target === 'subject_teacher') {
      setPendingRole('subject_teacher');
      setPickedSubject(subjectName || SUBJECT_TEACHER_PRESETS[0].subject);
      setTeacherDisplayDraft(auth.profile?.displayName ?? '');
      return;
    }

    if (target === auth.accountRole && target === 'teacher') return;

    setPendingRole(target);
    setTeacherSwitchId('');
    setTeacherPass('');
    setPickedSubject(subjectName || SUBJECT_TEACHER_PRESETS[0].subject);
    setTeacherDisplayDraft(auth.profile?.displayName ?? '');
  };

  const handleConfirmTeacherSwitch = async () => {
    if (!pendingRole) return;
    setTeacherPassError(null);
    const res = await auth.switchAccountRole(pendingRole, {
      loginId: teacherSwitchId.trim() || undefined,
      password: teacherPass,
      subjectName: pendingRole === 'subject_teacher' ? pickedSubject : null,
      displayName: teacherDisplayDraft.trim() || undefined,
    });
    if (!res.ok) {
      setTeacherPassError(res.error ?? 'Mã mời hoặc mật khẩu giáo viên không chính xác!');
      if (Platform.OS !== 'web') {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      }
      return;
    }
    if (Platform.OS !== 'web') {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    }
    const resolvedSubject = res.account?.subject || pickedSubject;
    const label =
      pendingRole === 'subject_teacher'
        ? `Giáo viên bộ môn (${resolvedSubject})`
        : res.account
          ? `Giáo viên chủ nhiệm (${res.account.name})`
          : 'Giáo viên chủ nhiệm';
    setTeacherSwitchId('');
    setTeacherPass('');
    setPendingRole(null);
    showToast(`Đã chuyển sang tài khoản ${label}! 🛡️`);
  };

  const roleMeta = MEMBER_ROLES[memberRole];
  const driveConnected = isDriveUploadConfigured();

  return (
    <Screen onRefresh={pullNow}>
      {/* Clean Page Title */}
      <FadeIn index={0}>
        <View style={styles.pageHeader}>
          <Text style={[styles.pageTitle, { color: theme.text }]}>Hồ sơ & Cài đặt</Text>
          <Text style={[styles.pageSub, { color: theme.textMuted }]}>
            {`Lớp ${classInfo.name} · Cá nhân hoá, lưu trữ & bảo mật`}
          </Text>
        </View>
      </FadeIn>

      {/* Flagship Social Profile Header Card */}
      <FadeIn index={1}>
        <Card style={styles.profileCard}>
          {/* Subtle low-height brand gradient cover strip */}
          <LinearGradient
            colors={gradient}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.coverStrip}>
            <View style={styles.coverOrbA} />
            <View style={styles.coverOrbB} />
            <Pressable
              onPress={auth.isCloudSyncEnabled ? () => void handleManualSync() : undefined}
              disabled={!auth.isCloudSyncEnabled}
              accessibilityRole={auth.isCloudSyncEnabled ? 'button' : 'text'}
              accessibilityLabel={`Trạng thái đồng bộ: ${syncMeta.label}`}
              style={({ pressed }) => [
                styles.syncChip,
                pressed && auth.isCloudSyncEnabled && styles.pressed,
              ]}>
              <View style={[styles.syncLiveDot, { backgroundColor: syncMeta.dotColor }]} />
              <Text style={styles.syncChipText}>
                {syncTimeLabel ? `${syncMeta.shortLabel} · ${syncTimeLabel}` : syncMeta.shortLabel}
              </Text>
              {auth.isCloudSyncEnabled ? (
                <Ionicons name="sync-outline" size={11} color="rgba(255,255,255,0.9)" />
              ) : null}
            </Pressable>
          </LinearGradient>

          <View style={styles.profileBody}>
            {/* Overlapping Avatar + Quick Identity Pills */}
            <View style={styles.avatarRow}>
              <View
                style={[
                  styles.avatarRingShell,
                  { backgroundColor: theme.card, borderColor: theme.card },
                ]}>
                <Avatar
                  name={displayName}
                  imageUrl={auth.profile?.avatarUrl ?? null}
                  size={66}
                  frame={decor.avatarFrame}
                />
              </View>

              <View style={styles.avatarRowRight}>
                {auth.loginId ? (
                  <View
                    style={[
                      styles.idBadgePill,
                      { backgroundColor: theme.backgroundElement, borderColor: theme.border },
                    ]}>
                    <Ionicons name="id-card-outline" size={12} color={theme.textSecondary} />
                    <Text style={[styles.idBadgeText, { color: theme.textSecondary }]}>
                      {auth.loginId}
                    </Text>
                  </View>
                ) : null}
                {currentStudent ? (
                  <Pressable
                    onPress={() =>
                      router.push({
                        pathname: '/student/[id]',
                        params: { id: currentStudent.id },
                      } as never)
                    }
                    accessibilityRole="button"
                    accessibilityLabel="Xem trang cá nhân"
                    style={({ pressed }) => [
                      styles.miniProfileBtn,
                      { backgroundColor: theme.backgroundElement, borderColor: theme.border },
                      pressed && styles.pressed,
                    ]}>
                    <Ionicons name="person-outline" size={13} color={theme.text} />
                    <Text style={[styles.miniProfileBtnText, { color: theme.text }]}>
                      Trang cá nhân
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            </View>

            {/* Display Name + Verified Role & Officer Badges */}
            <View style={styles.identityBlock}>
              <View style={styles.nameVerifiedRow}>
                <Text style={[styles.profileName, { color: theme.text }]} numberOfLines={1}>
                  {displayName}
                </Text>
                <Ionicons name="checkmark-circle" size={18} color={theme.accent} />
              </View>
              <Text style={[styles.profileHandle, { color: theme.textSecondary }]} numberOfLines={1}>
                {auth.email
                  ? `${auth.email} · Lớp ${classInfo.name}`
                  : `Lớp ${classInfo.name} · ${classInfo.school}`}
              </Text>
              <View style={styles.badgeWrap}>
                <Badge
                  label={roleMeta.label}
                  color={roleMeta.color}
                  soft={roleMeta.soft}
                  icon={roleMeta.icon}
                />
                {isSubjectTeacher && subjectName ? (
                  <Badge
                    label={`Môn ${subjectName}`}
                    color="success"
                    soft="successSoft"
                    icon="book-outline"
                  />
                ) : null}
                {officerPositions.map((pos) => (
                  <Badge
                    key={pos}
                    label={pos}
                    color="purple"
                    soft="purpleSoft"
                    icon="star"
                  />
                ))}
                {currentStudent?.group ? (
                  <Badge
                    label={currentStudent.group}
                    color="accentText"
                    soft="accentSoft"
                    icon="people-outline"
                  />
                ) : null}
              </View>
            </View>

            {/* 4-Column Social Profile Stats Strip */}
            <View
              style={[
                styles.statsStrip,
                { backgroundColor: theme.backgroundElement, borderColor: theme.border },
              ]}>
              <Pressable
                onPress={() => {
                  if (isStudentProfile && currentStudent) {
                    router.push({
                      pathname: '/student/[id]',
                      params: { id: currentStudent.id },
                    } as never);
                  } else {
                    router.push('/students' as never);
                  }
                }}
                accessibilityRole="button"
                accessibilityLabel={isStudentProfile ? 'Xem điểm cá nhân' : 'Xem danh sách lớp'}
                style={({ pressed }) => [styles.statCell, pressed && styles.pressedSoft]}>
                <Text style={[styles.statVal, { color: theme.text }]}>
                  {isStudentProfile && myStats
                    ? formatPoints(myStats.points)
                    : String(studentRosterCount)}
                </Text>
                <Text style={[styles.statLab, { color: theme.textMuted }]}>
                  {isStudentProfile ? 'Điểm' : 'Sĩ số'}
                </Text>
              </Pressable>

              <View style={[styles.statDivider, { backgroundColor: theme.border }]} />

              <Pressable
                onPress={() => router.push('/saved' as never)}
                accessibilityRole="button"
                accessibilityLabel={`Kho Đã Lưu, ${savedCount} mục`}
                style={({ pressed }) => [styles.statCell, pressed && styles.pressedSoft]}>
                <Text style={[styles.statVal, { color: theme.accentText }]}>
                  {String(savedCount)}
                </Text>
                <Text style={[styles.statLab, { color: theme.textMuted }]}>Đã lưu</Text>
              </Pressable>

              <View style={[styles.statDivider, { backgroundColor: theme.border }]} />

              <Pressable
                onPress={() => router.push('/studio' as never)}
                accessibilityRole="button"
                accessibilityLabel={`Xu tích lũy: ${decor.coins}`}
                style={({ pressed }) => [styles.statCell, pressed && styles.pressedSoft]}>
                <Text style={[styles.statVal, { color: theme.warning }]}>
                  {String(decor.coins)}
                </Text>
                <Text style={[styles.statLab, { color: theme.textMuted }]}>Xu</Text>
              </Pressable>

              <View style={[styles.statDivider, { backgroundColor: theme.border }]} />

              <Pressable
                onPress={() => router.push('/' as never)}
                accessibilityRole="button"
                accessibilityLabel={`Chuỗi hoạt động ${classStreak} ngày`}
                style={({ pressed }) => [styles.statCell, pressed && styles.pressedSoft]}>
                <Text style={[styles.statVal, { color: theme.success }]}>
                  {String(classStreak)}
                </Text>
                <Text style={[styles.statLab, { color: theme.textMuted }]}>Chuỗi</Text>
              </Pressable>
            </View>

            {/* 2 Primary / Secondary Social Profile Action Buttons */}
            <View style={styles.actionPair}>
              <Button
                label={savedCount > 0 ? `Kho Đã Lưu (${savedCount})` : 'Kho Đã Lưu'}
                icon="bookmark"
                size="sm"
                style={styles.flex}
                onPress={() => router.push('/saved' as never)}
              />
              <Button
                label="Trang trí Studio"
                variant="soft"
                icon="color-wand"
                size="sm"
                style={styles.flex}
                onPress={() => router.push('/studio' as never)}
              />
            </View>
          </View>
        </Card>
      </FadeIn>

      {/* ==================== GROUP 1: GIAO DIỆN & CHỦ ĐỀ ==================== */}
      <FadeIn index={2}>
        <View style={styles.sectionBlock}>
          <Text style={[styles.sectionHeading, { color: theme.textMuted }]}>
            GIAO DIỆN & CHỦ ĐỀ
          </Text>
          <Card style={styles.groupCard}>
            {/* Theme Mode Switcher */}
            <View style={styles.groupPadBlock}>
              <View style={styles.inlineHeader}>
                <View style={[styles.squircleIcon, { backgroundColor: theme.purpleSoft }]}>
                  <Ionicons name="color-palette" size={18} color={theme.purple} />
                </View>
                <View style={styles.flex}>
                  <Text style={[styles.rowTitle, { color: theme.text }]}>Chế độ hiển thị</Text>
                  <Text style={[styles.rowSubtitle, { color: theme.textSecondary }]}>
                    Sáng, Tối hoặc tự động theo thiết bị
                  </Text>
                </View>
              </View>

              <View
                style={[
                  styles.modeSegmentTrack,
                  { backgroundColor: theme.backgroundElement, borderColor: theme.border },
                ]}>
                {THEME_MODES.map((m) => {
                  const selected = mode === m.value;
                  return (
                    <Pressable
                      key={m.value}
                      onPress={() => setMode(m.value)}
                      accessibilityRole="button"
                      accessibilityLabel={`Chế độ giao diện ${m.label}`}
                      accessibilityState={{ selected }}
                      style={({ pressed }) => [
                        styles.modeSegment,
                        selected && {
                          backgroundColor: theme.card,
                          borderColor: theme.border,
                        },
                        pressed && styles.pressedSoft,
                      ]}>
                      <Ionicons
                        name={m.icon}
                        size={15}
                        color={selected ? theme.accent : theme.textSecondary}
                      />
                      <Text
                        style={[
                          styles.modeSegmentText,
                          { color: selected ? theme.accentText : theme.textSecondary },
                          selected && styles.modeSegmentTextActive,
                        ]}>
                        {m.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={[styles.hairlineFull, { backgroundColor: theme.border }]} />

            {/* Brand Accent Palette */}
            <View style={styles.groupPadBlock}>
              <Text style={[styles.microLabel, { color: theme.textSecondary }]}>
                Bảng màu thương hiệu
              </Text>
              <View style={styles.paletteRow}>
                {ACCENT_PRESET_LIST.map((preset) => {
                  const selected = accentKey === preset.key;
                  return (
                    <Pressable
                      key={preset.key}
                      onPress={() => {
                        setAccentKey(preset.key);
                        showToast(`Đã đổi sang chủ đề ${preset.label}`, 'info');
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`Bảng màu ${preset.label}`}
                      accessibilityState={{ selected }}
                      style={({ pressed }) => [styles.paletteItem, pressed && styles.pressed]}>
                      <View
                        style={[
                          styles.orbRing,
                          { borderColor: selected ? preset.preview[0] : 'transparent' },
                        ]}>
                        <LinearGradient
                          colors={preset.preview}
                          start={{ x: 0, y: 0 }}
                          end={{ x: 1, y: 1 }}
                          style={styles.orb}>
                          {selected ? (
                            <Ionicons name="checkmark" size={16} color="#FFFFFF" />
                          ) : null}
                        </LinearGradient>
                      </View>
                      <Text
                        style={[
                          styles.paletteName,
                          { color: selected ? theme.text : theme.textSecondary },
                        ]}
                        numberOfLines={1}>
                        {preset.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={[styles.hairlineFull, { backgroundColor: theme.border }]} />

            <SettingRow
              icon="color-wand"
              iconColor="accent"
              iconBg="accentSoft"
              title="Studio Trang Trí App"
              subtitle="Khung avatar, nền, kiểu thẻ & cửa hàng Xu"
              onPress={() => router.push('/studio' as never)}
            />
            <View style={[styles.hairlineInset, { backgroundColor: theme.border }]} />
            <SettingRow
              icon="sparkles"
              iconColor="purple"
              iconBg="purpleSoft"
              title="Góc Sticker"
              subtitle="Sáng tạo bảng dán sticker & ghi chú cá nhân"
              onPress={() => router.push('/creative' as never)}
            />

            <View style={[styles.hairlineFull, { backgroundColor: theme.border }]} />

            {/* Mascot Companion & Tour Guide */}
            <View style={styles.groupPadBlock}>
              <View style={styles.inlineHeader}>
                <MascotAvatar mascotId={decor.mascotId} size={40} mood="happy" />
                <View style={styles.flex}>
                  <Text style={[styles.rowTitle, { color: theme.text }]}>
                    {`Trợ lý ${activeMascot.name} & Hướng dẫn viên`}
                  </Text>
                  <Text style={[styles.rowSubtitle, { color: theme.textSecondary }]}>
                    {`${activeMascot.roleTitle} · Hỗ trợ tra cứu, soạn Zalo & dẫn tour`}
                  </Text>
                </View>
              </View>

              <View style={styles.actionPair}>
                <Button
                  label="Chạy Tour 7 bước"
                  icon="compass"
                  size="sm"
                  style={styles.flex}
                  onPress={() => decor.startTour()}
                />
                <Button
                  label="Mở Trợ lý"
                  variant="soft"
                  icon="chatbubbles"
                  size="sm"
                  onPress={() => decor.openAssistant('chat')}
                />
              </View>

              <View style={styles.actionPair}>
                <Button
                  label={decor.assistantVisible ? 'Ẩn nút Trợ lý nổi' : 'Hiện nút Trợ lý nổi'}
                  variant="ghost"
                  size="sm"
                  icon={decor.assistantVisible ? 'eye-off-outline' : 'eye-outline'}
                  style={styles.flex}
                  onPress={() => {
                    decor.setAssistantVisible(!decor.assistantVisible);
                    showToast(
                      decor.assistantVisible ? 'Đã ẩn nút Trợ lý nổi' : 'Đã hiện nút Trợ lý nổi ✨',
                      'info',
                    );
                  }}
                />
                <Button
                  label={decor.assistantMinimized ? 'Phóng to nút' : 'Thu gọn nút'}
                  variant="ghost"
                  size="sm"
                  icon={decor.assistantMinimized ? 'expand-outline' : 'contract-outline'}
                  onPress={() => {
                    decor.setAssistantMinimized(!decor.assistantMinimized);
                    showToast('Đã cập nhật kích thước nút Trợ lý', 'info');
                  }}
                />
              </View>
            </View>
          </Card>
        </View>
      </FadeIn>

      {/* ==================== GROUP 2: TÀI KHOẢN & VAI TRÒ ==================== */}
      <FadeIn index={3}>
        <View style={styles.sectionBlock}>
          <Text style={[styles.sectionHeading, { color: theme.textMuted }]}>
            TÀI KHOẢN & VAI TRÒ
          </Text>
          <Card style={styles.groupCard}>
            {/* Verified Auth Badges Overview */}
            <View style={styles.groupPadBlock}>
              <View style={styles.inlineHeader}>
                <View style={[styles.squircleIcon, { backgroundColor: theme.accentSoft }]}>
                  <Ionicons name="key" size={18} color={theme.accent} />
                </View>
                <View style={styles.flex}>
                  <Text style={[styles.rowTitle, { color: theme.text }]}>
                    Tài khoản & Bảo mật lớp
                  </Text>
                  <Text style={[styles.rowSubtitle, { color: theme.textSecondary }]}>
                    Đã xác thực truy cập Lớp {classInfo.name} · Quản lý tên, mật khẩu & liên kết
                  </Text>
                </View>
              </View>

              <View style={styles.badgeWrap}>
                <Badge
                  label="Đã xác thực 🔒"
                  color="success"
                  soft="successSoft"
                  icon="checkmark-circle"
                />
                <Badge
                  label={roleMeta.label}
                  color={roleMeta.color}
                  soft={roleMeta.soft}
                  icon={roleMeta.icon}
                />
                {auth.loginId ? (
                  <Badge
                    label={`ID: ${auth.loginId}`}
                    color="accentText"
                    soft="accentSoft"
                    icon="id-card-outline"
                  />
                ) : null}
                {auth.email ? (
                  <Badge
                    label={auth.email}
                    color="accentText"
                    soft="accentSoft"
                    icon="mail-outline"
                  />
                ) : null}
                {hasGoogleLinked ? (
                  <Badge label="Google ✓" color="success" soft="successSoft" icon="logo-google" />
                ) : null}
                {hasGithubLinked ? (
                  <Badge label="GitHub ✓" color="purple" soft="purpleSoft" icon="logo-github" />
                ) : null}
                {auth.authProviders.includes('email') ? (
                  <Badge
                    label="Gmail + Mật khẩu"
                    color="accentText"
                    soft="accentSoft"
                    icon="shield-checkmark-outline"
                  />
                ) : null}
                {currentStudent ? (
                  <Badge
                    label={`Trang riêng: ${currentStudent.name}`}
                    color="purple"
                    soft="purpleSoft"
                    icon="person-circle-outline"
                  />
                ) : null}
              </View>
            </View>

            <View style={[styles.hairlineFull, { backgroundColor: theme.border }]} />

            {/* Rename Display Name */}
            <SettingRow
              icon="create-outline"
              iconColor="accent"
              iconBg="accentSoft"
              title="Đổi tên hiển thị"
              subtitle={displayName}
              chevron={editingName ? 'up' : 'down'}
              onPress={() => {
                if (!editingName) setNameDraft(displayName);
                setEditingName((v) => !v);
              }}
            />
            {editingName ? (
              <View style={[styles.inlineDrawer, { backgroundColor: theme.backgroundElement }]}>
                <TextField label="Tên hiển thị" value={nameDraft} onChangeText={setNameDraft} />
                <View style={styles.actionPair}>
                  <Button
                    label="Huỷ"
                    variant="ghost"
                    size="sm"
                    onPress={() => setEditingName(false)}
                  />
                  <Button
                    label="Lưu tên"
                    size="sm"
                    icon="checkmark"
                    style={styles.flex}
                    onPress={handleRenameCloud}
                  />
                </View>
              </View>
            ) : null}

            {/* Personal Password Set / Change */}
            {canChangeOwnPass ? (
              <>
                <View style={[styles.hairlineInset, { backgroundColor: theme.border }]} />
                <SettingRow
                  icon="key-outline"
                  iconColor="purple"
                  iconBg="purpleSoft"
                  title={
                    isOAuthWithoutPassword ? 'Đặt mật khẩu Gmail / Mã ID' : 'Đổi mật khẩu cá nhân'
                  }
                  subtitle={
                    auth.loginId ? `Mã đăng nhập: ${auth.loginId}` : 'Cập nhật mật khẩu tài khoản'
                  }
                  chevron={changingPass ? 'up' : 'down'}
                  onPress={() => {
                    if (!changingPass) {
                      setPassError(null);
                      setCurPass('');
                      setNewPass('');
                      setConfirmNewPass('');
                    }
                    setChangingPass((v) => !v);
                  }}
                />
                {changingPass ? (
                  <View
                    style={[
                      styles.verifyDrawer,
                      { backgroundColor: theme.backgroundElement, borderColor: theme.accent },
                    ]}>
                    <View style={styles.verifyHead}>
                      <Ionicons name="key" size={16} color={theme.accent} />
                      <Text style={[styles.verifyTitle, { color: theme.text }]}>
                        {isOAuthWithoutPassword
                          ? `Đặt mật khẩu đăng nhập (ID: ${auth.loginId})`
                          : `Đổi mật khẩu cá nhân (ID: ${auth.loginId})`}
                      </Text>
                      <Pressable onPress={() => setChangingPass(false)} hitSlop={8}>
                        <Ionicons name="close" size={18} color={theme.textMuted} />
                      </Pressable>
                    </View>
                    {!isOAuthWithoutPassword ? (
                      <TextField
                        label="Mật khẩu hiện tại"
                        value={curPass}
                        onChangeText={(t) => {
                          setCurPass(t);
                          setPassError(null);
                        }}
                        secureTextEntry
                        autoCapitalize="none"
                      />
                    ) : (
                      <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 17 }}>
                        Tài khoản Google/GitHub của bạn chưa đặt mật khẩu riêng. Đặt mật khẩu mới để
                        đăng nhập nhanh bằng cả Gmail + Mật khẩu lẫn Mã ID lớp!
                      </Text>
                    )}
                    <TextField
                      label={`Mật khẩu mới (tối thiểu ${minPasswordChars} ký tự)`}
                      value={newPass}
                      onChangeText={(t) => {
                        setNewPass(t);
                        setPassError(null);
                      }}
                      secureTextEntry
                      autoCapitalize="none"
                    />
                    <TextField
                      label="Nhập lại mật khẩu mới"
                      value={confirmNewPass}
                      onChangeText={(t) => {
                        setConfirmNewPass(t);
                        setPassError(null);
                      }}
                      secureTextEntry
                      autoCapitalize="none"
                    />
                    {passError ? (
                      <Text style={{ color: theme.danger, fontSize: 12, fontWeight: '700' }}>
                        {passError}
                      </Text>
                    ) : null}
                    <Button
                      label={savingPass ? 'Đang lưu mật khẩu...' : 'Lưu mật khẩu mới'}
                      icon="checkmark-circle"
                      size="sm"
                      disabled={savingPass}
                      onPress={() => void handleChangeOwnPassword()}
                    />
                  </View>
                ) : null}
              </>
            ) : null}

            {/* Email Password Reset */}
            {auth.email && auth.isCloudSyncEnabled ? (
              <>
                <View style={[styles.hairlineInset, { backgroundColor: theme.border }]} />
                <SettingRow
                  icon="mail-unread-outline"
                  iconColor="warning"
                  iconBg="warningSoft"
                  title={
                    sendingResetEmail
                      ? 'Đang gửi email đặt lại mật khẩu...'
                      : resetCooldown > 0
                        ? `Gửi lại email đặt lại mật khẩu (${resetCooldown}s)`
                        : 'Gửi email đặt lại mật khẩu về Gmail'
                  }
                  subtitle={auth.email}
                  disabled={sendingResetEmail || resetCooldown > 0}
                  onPress={() => void handleSendResetEmail()}
                />
              </>
            ) : null}

            {/* Connected OAuth Account Linking (Google / GitHub) */}
            {auth.isCloudSyncEnabled &&
            canChangeOwnPass &&
            (!hasGoogleLinked || !hasGithubLinked) ? (
              <>
                <View style={[styles.hairlineInset, { backgroundColor: theme.border }]} />
                <View style={styles.groupPadBlock}>
                  <Text style={[styles.microLabel, { color: theme.textSecondary }]}>
                    Liên kết đăng nhập nhanh
                  </Text>
                  <View style={styles.actionPair}>
                    {!hasGoogleLinked ? (
                      <Button
                        label={
                          linkingProvider === 'google' ? 'Đang mở Google...' : 'Liên kết Google'
                        }
                        variant="soft"
                        size="sm"
                        icon="logo-google"
                        style={styles.flex}
                        disabled={linkingProvider !== null}
                        onPress={() => void handleLinkOAuthProvider('google')}
                      />
                    ) : null}
                    {!hasGithubLinked ? (
                      <Button
                        label={
                          linkingProvider === 'github' ? 'Đang mở GitHub...' : 'Liên kết GitHub'
                        }
                        variant="soft"
                        size="sm"
                        icon="logo-github"
                        style={styles.flex}
                        disabled={linkingProvider !== null}
                        onPress={() => void handleLinkOAuthProvider('github')}
                      />
                    ) : null}
                  </View>
                </View>
              </>
            ) : null}

            {/* Teacher Account Creation & Account Console */}
            {isTeacher || isSubjectTeacher ? (
              <>
                <View style={[styles.hairlineInset, { backgroundColor: theme.border }]} />
                <SettingRow
                  icon="person-add"
                  iconColor="accent"
                  iconBg="accentSoft"
                  title="Tạo tài khoản giáo viên mới"
                  subtitle="Cấp Mã ID & mật khẩu riêng cho GVCN / GV Bộ môn"
                  onPress={() => router.push('/teacher-form' as never)}
                />
              </>
            ) : null}

            {isTeacher ? (
              <>
                <View style={[styles.hairlineInset, { backgroundColor: theme.border }]} />
                <SettingRow
                  icon="shield-checkmark"
                  iconColor="success"
                  iconBg="successSoft"
                  title="Quản lý Tài khoản (GV & HS) & Nhật ký"
                  subtitle="Xem Mã ID, đặt lại mật khẩu & theo dõi bảo mật lớp"
                  onPress={() => router.push('/members' as never)}
                />
              </>
            ) : null}

            {/* Role Switcher protected by server-verified Teacher Invite Code / credentials */}
            {!auth.isCloudActive ? (
              <>
                <View style={[styles.hairlineFull, { backgroundColor: theme.border }]} />
                <View style={styles.groupPadBlock}>
                  <View style={styles.inlineHeader}>
                    <View style={[styles.squircleIcon, { backgroundColor: theme.warningSoft }]}>
                      <Ionicons name="shield-checkmark" size={18} color={theme.warning} />
                    </View>
                    <View style={styles.flex}>
                      <Text style={[styles.rowTitle, { color: theme.text }]}>
                        Chuyển tài khoản & Phân quyền
                      </Text>
                      <Text style={[styles.rowSubtitle, { color: theme.textSecondary }]}>
                        Chuyển sang Giáo viên / GV Bộ môn cần xác thực tài khoản hoặc mã mời
                      </Text>
                    </View>
                  </View>

                  <View style={styles.roleRow}>
                    {LOCAL_ROLES.map((item) => {
                      const selected = auth.accountRole === item.value;
                      return (
                        <Pressable
                          key={item.value}
                          onPress={() => handleSelectRoleCard(item.value)}
                          accessibilityRole="button"
                          accessibilityLabel={`Chọn vai trò ${item.label}`}
                          accessibilityState={{ selected }}
                          style={({ pressed }) => [
                            styles.roleCard,
                            {
                              backgroundColor: selected
                                ? theme.accentSoft
                                : theme.backgroundElement,
                              borderColor: selected ? theme.accent : 'transparent',
                            },
                            pressed && styles.pressed,
                          ]}>
                          <View
                            style={[
                              styles.roleIcon,
                              { backgroundColor: selected ? theme.accent : theme.card },
                            ]}>
                            <Ionicons
                              name={item.icon}
                              size={16}
                              color={selected ? theme.accentOnFill : theme.textMuted}
                            />
                          </View>
                          <Text
                            style={[
                              styles.roleLabel,
                              { color: selected ? theme.accentText : theme.text },
                            ]}
                            numberOfLines={1}>
                            {item.label}
                          </Text>
                          <Text
                            style={[styles.roleHint, { color: theme.textMuted }]}
                            numberOfLines={1}>
                            {item.value === 'subject_teacher' && selected && subjectName
                              ? subjectName
                              : item.hint}
                          </Text>
                          {selected ? (
                            <Ionicons
                              name="checkmark-circle"
                              size={15}
                              color={theme.accent}
                              style={styles.check}
                            />
                          ) : item.locked ? (
                            <Ionicons
                              name="lock-closed"
                              size={13}
                              color={theme.textMuted}
                              style={styles.check}
                            />
                          ) : null}
                        </Pressable>
                      );
                    })}
                  </View>

                  {/* Teacher Password Verification Panel */}
                  {pendingRole ? (
                    <View
                      style={[
                        styles.verifyBox,
                        { backgroundColor: theme.backgroundElement, borderColor: theme.warning },
                      ]}>
                      <View style={styles.verifyHead}>
                        <Ionicons name="key" size={16} color={theme.warning} />
                        <Text style={[styles.verifyTitle, { color: theme.text }]}>
                          {pendingRole === 'subject_teacher'
                            ? 'Xác thực Giáo viên bộ môn'
                            : 'Xác thực Giáo viên chủ nhiệm'}
                        </Text>
                        <Pressable onPress={() => setPendingRole(null)} hitSlop={8}>
                          <Ionicons name="close" size={18} color={theme.textMuted} />
                        </Pressable>
                      </View>

                      {pendingRole === 'subject_teacher' ? (
                        <>
                          <Text style={[styles.microLabel, { color: theme.textSecondary }]}>
                            Chọn bộ môn giảng dạy
                          </Text>
                          <ScrollView
                            horizontal
                            showsHorizontalScrollIndicator={false}
                            contentContainerStyle={styles.subjectChips}>
                            {SUBJECT_TEACHER_PRESETS.map((sub) => (
                              <Chip
                                key={sub.subject}
                                label={`${sub.emoji} ${sub.subject}`}
                                selected={pickedSubject === sub.subject}
                                onPress={() => setPickedSubject(sub.subject)}
                              />
                            ))}
                          </ScrollView>
                          <TextField
                            label="Tên Thầy / Cô (tuỳ chọn)"
                            placeholder="VD: Cô Nguyễn Minh Anh"
                            value={teacherDisplayDraft}
                            onChangeText={setTeacherDisplayDraft}
                          />
                        </>
                      ) : null}

                      {auth.accountRole === 'student' ||
                      (auth.accountRole === 'subject_teacher' && pendingRole === 'teacher') ? (
                        <View style={styles.passGroup}>
                          <TextField
                            label="Mã ID giáo viên (để trống nếu dùng mã GV lớp)"
                            icon="id-card-outline"
                            placeholder={
                              pendingRole === 'subject_teacher' ? 'VD: GVBM-01' : 'VD: GVCN-01'
                            }
                            value={teacherSwitchId}
                            onChangeText={(t) => {
                              if (teacherPassError) setTeacherPassError(null);
                              setTeacherSwitchId(t);
                            }}
                            autoCapitalize="characters"
                            autoCorrect={false}
                          />
                          <Text style={[styles.microLabel, { color: theme.textSecondary }]}>
                            {teacherSwitchId.trim()
                              ? 'Mật khẩu riêng của tài khoản Giáo viên'
                              : 'Mã mời giáo viên (xác thực máy chủ)'}
                          </Text>
                          <View
                            style={[
                              styles.passBox,
                              {
                                backgroundColor: theme.card,
                                borderColor: teacherPassError ? theme.danger : theme.border,
                              },
                            ]}>
                            <Ionicons name="lock-closed-outline" size={17} color={theme.warning} />
                            <TextInput
                              value={teacherPass}
                              onChangeText={(t) => {
                                if (teacherPassError) setTeacherPassError(null);
                                setTeacherPass(t);
                              }}
                              placeholder={
                                teacherSwitchId.trim()
                                  ? 'Nhập mật khẩu cá nhân của tài khoản...'
                                  : 'Nhập mã mời giáo viên...'
                              }
                              placeholderTextColor={theme.textMuted}
                              secureTextEntry={!showTeacherPass}
                              autoCapitalize="none"
                              autoCorrect={false}
                              onSubmitEditing={handleConfirmTeacherSwitch}
                              style={[styles.passInput, { color: theme.text }]}
                            />
                            <Pressable
                              onPress={() => setShowTeacherPass((v) => !v)}
                              hitSlop={10}
                              accessibilityRole="button"
                              accessibilityLabel={showTeacherPass ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}>
                              <Ionicons
                                name={showTeacherPass ? 'eye-off-outline' : 'eye-outline'}
                                size={18}
                                color={theme.textSecondary}
                              />
                            </Pressable>
                          </View>
                          {teacherPassError ? (
                            <Text style={{ color: theme.danger, fontSize: 12, fontWeight: '700' }}>
                              {teacherPassError}
                            </Text>
                          ) : null}
                        </View>
                      ) : null}

                      <Button
                        label={
                          pendingRole === 'subject_teacher'
                            ? `Mở quyền GV Bộ môn (${pickedSubject})`
                            : 'Xác thực & Chuyển sang GVCN'
                        }
                        icon="shield-checkmark"
                        size="sm"
                        onPress={handleConfirmTeacherSwitch}
                      />
                    </View>
                  ) : null}

                  {auth.accountRole === 'student' ? (
                    <View style={styles.pickWrap}>
                      <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 18 }}>
                        🔒 Mỗi tài khoản học sinh được bảo vệ bằng Số ID & mật khẩu riêng. Để chuyển
                        sang học sinh khác, hãy Đăng xuất và đăng nhập bằng Số ID + mật khẩu của tài
                        khoản đó.
                      </Text>
                      {canAddStudents ? (
                        <Button
                          label="Tạo tài khoản học sinh mới"
                          variant="soft"
                          size="sm"
                          icon="person-add-outline"
                          onPress={() => router.push('/student-form' as never)}
                        />
                      ) : null}
                    </View>
                  ) : (
                    <View style={styles.pickWrap}>
                      <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 18 }}>
                        🛡️ Giáo viên có thể tạo thêm tài khoản giáo viên mới (GV Chủ nhiệm / GV Bộ
                        môn) với Mã ID & mật khẩu riêng để mỗi Thầy/Cô đăng nhập độc lập.
                      </Text>
                      <View style={styles.actionPair}>
                        <Button
                          label="Tạo TK giáo viên mới"
                          variant="soft"
                          size="sm"
                          icon="person-add"
                          style={styles.flex}
                          onPress={() => router.push('/teacher-form' as never)}
                        />
                        {canAddStudents ? (
                          <Button
                            label="Tạo TK học sinh"
                            variant="ghost"
                            size="sm"
                            icon="person-add-outline"
                            onPress={() => router.push('/student-form' as never)}
                          />
                        ) : null}
                      </View>
                    </View>
                  )}
                </View>
              </>
            ) : null}

            <View style={[styles.hairlineFull, { backgroundColor: theme.border }]} />

            {/* Sign Out */}
            <SettingRow
              icon="log-out-outline"
              iconColor="danger"
              iconBg="dangerSoft"
              title="Đăng xuất tài khoản"
              subtitle="Khoá phiên làm việc hiện tại & đổi tài khoản khác"
              danger
              chevron="none"
              onPress={auth.signOut}
            />
          </Card>
        </View>
      </FadeIn>

      {/* ==================== GROUP 3: LƯU TRỮ, SAO LƯU & ĐỒNG BỘ ==================== */}
      <FadeIn index={4}>
        <View style={styles.sectionBlock}>
          <Text style={[styles.sectionHeading, { color: theme.textMuted }]}>
            LƯU TRỮ, SAO LƯU & ĐỒNG BỘ
          </Text>
          <Card style={styles.groupCard}>
            <SettingRow
              icon="bookmark"
              iconColor="purple"
              iconBg="purpleSoft"
              title="Kho Đã Lưu cá nhân"
              subtitle="Thông báo, ảnh Drive, tài liệu & thành tích đã đánh dấu"
              rightBadge={{
                label: `${savedCount} mục`,
                color: 'purple',
                soft: 'purpleSoft',
              }}
              onPress={() => router.push('/saved' as never)}
            />

            {auth.isCloudSyncEnabled ? (
              <>
                <View style={[styles.hairlineInset, { backgroundColor: theme.border }]} />
                <SettingRow
                  icon="sync"
                  iconColor={syncMeta.color}
                  iconBg={syncMeta.soft}
                  title="Đồng bộ dữ liệu ngay"
                  subtitle={
                    syncTimeLabel ? `${syncMeta.label} · ${syncTimeLabel}` : syncMeta.label
                  }
                  rightBadge={{
                    label: syncMeta.shortLabel,
                    color: syncMeta.color,
                    soft: syncMeta.soft,
                  }}
                  onPress={() => void handleManualSync()}
                />
              </>
            ) : null}

            <View style={[styles.hairlineInset, { backgroundColor: theme.border }]} />

            {/* Google Drive Storage Hub */}
            <SettingRow
              icon="cloud-done"
              iconColor="accent"
              iconBg="accentSoft"
              title={`Kho Ảnh & File (${DRIVE_CONFIG.folderName})`}
              subtitle="Học sinh & Thầy Cô cùng tải ảnh/tệp thẳng lên Google Drive"
              rightBadge={{
                label: driveConnected ? 'Đã kết nối' : DRIVE_CONFIG.folderName,
                color: driveConnected ? 'success' : 'warning',
                soft: driveConnected ? 'successSoft' : 'warningSoft',
              }}
              onPress={() => router.push('/gallery' as never)}
            />

            <View style={[styles.hairlineInset, { backgroundColor: theme.border }]} />

            <SettingRow
              icon="folder-open-outline"
              iconColor="accentText"
              iconBg="accentSoft"
              title={`Mở thư mục Drive ${DRIVE_CONFIG.folderName}`}
              subtitle="Xem trực tiếp trên Google Drive"
              onPress={() =>
                Linking.openURL(DRIVE_FOLDER_URL).catch(() =>
                  showToast('Không thể mở thư mục Google Drive', 'warning'),
                )
              }
            />

            {/* Export, Drive Backup & JSON Backup/Restore (GVCN Only) */}
            {canViewAll ? (
              <>
                <View style={[styles.hairlineInset, { backgroundColor: theme.border }]} />
                <SettingRow
                  icon="cloud-upload-outline"
                  iconColor="success"
                  iconBg="successSoft"
                  title={
                    backingUpDrive
                      ? `Đang sao lưu lên ${DRIVE_CONFIG.folderName}...`
                      : `Sao lưu lớp lên Drive ${DRIVE_CONFIG.folderName}`
                  }
                  subtitle="Đẩy bản chụp toàn bộ dữ liệu lớp lên Google Drive (Chỉ GVCN)"
                  disabled={backingUpDrive}
                  onPress={() => void handleBackupToDrive()}
                />

                <View style={[styles.hairlineInset, { backgroundColor: theme.border }]} />
                <SettingRow
                  icon="document-text-outline"
                  iconColor="accent"
                  iconBg="accentSoft"
                  title="Xuất báo cáo lớp"
                  subtitle="Tạo văn bản tổng hợp thi đua, quỹ lớp & chuỗi hoạt động"
                  onPress={handleExportSummary}
                />

                <View style={[styles.hairlineInset, { backgroundColor: theme.border }]} />
                <SettingRow
                  icon="download-outline"
                  iconColor="success"
                  iconBg="successSoft"
                  title="Sao lưu dữ liệu JSON"
                  subtitle="Tải xuống hoặc sao chép tệp JSON toàn bộ dữ liệu lớp"
                  onPress={handleBackupJson}
                />

                {isTeacher ? (
                  <>
                    <View style={[styles.hairlineInset, { backgroundColor: theme.border }]} />
                    <SettingRow
                      icon="code-slash-outline"
                      iconColor="purple"
                      iconBg="purpleSoft"
                      title={
                        showImport ? 'Ẩn khung khôi phục JSON' : 'Khôi phục từ bản sao lưu JSON'
                      }
                      subtitle="Dán nội dung tệp JSON đã sao lưu trước đó (Chỉ GVCN)"
                      chevron={showImport ? 'up' : 'down'}
                      onPress={() => setShowImport((v) => !v)}
                    />
                    {showImport ? (
                      <View
                        style={[
                          styles.inlineDrawer,
                          { backgroundColor: theme.backgroundElement },
                        ]}>
                        <TextField
                          label="Dán nội dung JSON sao lưu"
                          placeholder='{"version":1,"students":[...]}'
                          value={importText}
                          onChangeText={setImportText}
                          multiline
                        />
                        <Button
                          label="Áp dụng bản sao lưu"
                          icon="checkmark"
                          size="sm"
                          onPress={handleImportJson}
                        />
                      </View>
                    ) : null}
                  </>
                ) : null}
              </>
            ) : null}

            <View style={[styles.hairlineInset, { backgroundColor: theme.border }]} />

            {/* Collapsible Sync & Non-Fatal Diagnostics Log */}
            <SettingRow
              icon={nonFatalLogs.length > 0 ? 'warning-outline' : 'pulse-outline'}
              iconColor={nonFatalLogs.length > 0 ? 'warning' : 'accent'}
              iconBg={nonFatalLogs.length > 0 ? 'warningSoft' : 'accentSoft'}
              title="Nhật ký đồng bộ / lỗi gần đây"
              subtitle={
                nonFatalLogs.length > 0
                  ? `${nonFatalLogs.length} sự kiện kỹ thuật gần nhất (lưu cục bộ)`
                  : 'Hệ thống đang hoạt động ổn định · Chưa có cảnh báo'
              }
              rightBadge={{
                label: nonFatalLogs.length > 0 ? String(nonFatalLogs.length) : 'Ổn định',
                color: nonFatalLogs.length > 0 ? 'warning' : 'success',
                soft: nonFatalLogs.length > 0 ? 'warningSoft' : 'successSoft',
              }}
              chevron={showDiagnostics ? 'up' : 'down'}
              accessibilityLabel="Mở rộng hoặc thu gọn nhật ký đồng bộ và lỗi gần đây"
              onPress={() => setShowDiagnostics((v) => !v)}
            />

            {showDiagnostics ? (
              <View style={[styles.inlineDrawer, { backgroundColor: theme.backgroundElement }]}>
                {nonFatalLogs.length === 0 ? (
                  <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
                    Chưa ghi nhận lỗi nền hoặc cảnh báo đồng bộ nào trong phiên làm việc này.
                  </Text>
                ) : (
                  <>
                    <View style={styles.diagList}>
                      {nonFatalLogs.slice(0, 15).map((item) => {
                        const timeLabel = item.timestamp.slice(11, 19);
                        return (
                          <View
                            key={item.id}
                            style={[
                              styles.diagRow,
                              {
                                backgroundColor: theme.card,
                                borderColor: theme.border,
                              },
                            ]}>
                            <Text style={[styles.diagMeta, { color: theme.accent }]}>
                              {`${timeLabel} · ${item.scope}${item.detail ? ` (${item.detail})` : ''}`}
                            </Text>
                            <Text
                              style={[styles.diagMsg, { color: theme.textSecondary }]}
                              numberOfLines={2}>
                              {item.message}
                            </Text>
                          </View>
                        );
                      })}
                    </View>
                    <Button
                      label="Xoá nhật ký"
                      variant="ghost"
                      size="sm"
                      icon="trash-outline"
                      onPress={() => {
                        clearNonFatalLogs();
                        showToast('Đã xoá nhật ký chẩn đoán cục bộ', 'info');
                      }}
                    />
                  </>
                )}
              </View>
            ) : null}
          </Card>
        </View>
      </FadeIn>

      {/* ==================== GROUP 4: QUẢN TRỊ LỚP (GVCN) ==================== */}
      {canEditClass || isTeacher ? (
        <FadeIn index={5}>
          <View style={styles.sectionBlock}>
            <Text style={[styles.sectionHeading, { color: theme.textMuted }]}>QUẢN TRỊ LỚP</Text>
            <Card style={styles.groupCard}>
              {canEditClass ? (
                <>
                  <SettingRow
                    icon="school"
                    iconColor="accent"
                    iconBg="accentSoft"
                    title={`Thông tin lớp ${classInfo.name}`}
                    subtitle={`${classInfo.school} · Mục tiêu ${classInfo.goalPoints ?? 200} điểm`}
                    rightText={editingClass ? 'Đóng' : 'Sửa'}
                    chevron={editingClass ? 'up' : 'down'}
                    onPress={openClassEditor}
                  />
                  {editingClass ? (
                    <View
                      style={[styles.inlineDrawer, { backgroundColor: theme.backgroundElement }]}>
                      <TextField label="Tên lớp" value={cName} onChangeText={setCName} />
                      <TextField label="Trường" value={cSchool} onChangeText={setCSchool} />
                      <TextField label="Năm học" value={cYear} onChangeText={setCYear} />
                      <TextField
                        label="Giáo viên chủ nhiệm"
                        value={cTeacher}
                        onChangeText={setCTeacher}
                      />
                      <TextField label="Khẩu hiệu lớp" value={cMotto} onChangeText={setCMotto} />
                      <TextField
                        label="Mục tiêu điểm thi đua học kỳ"
                        value={cGoal}
                        onChangeText={setCGoal}
                        keyboardType="number-pad"
                      />
                      <Button
                        label="Lưu thông tin lớp"
                        icon="checkmark-circle"
                        size="sm"
                        onPress={saveClassInfo}
                      />
                    </View>
                  ) : null}
                </>
              ) : null}

              {isTeacher ? (
                <>
                  {canEditClass ? (
                    <View style={[styles.hairlineInset, { backgroundColor: theme.border }]} />
                  ) : null}
                  <SettingRow
                    icon="refresh"
                    iconColor="danger"
                    iconBg="dangerSoft"
                    title={confirmReset ? 'Bấm lần nữa để khôi phục mẫu' : 'Khôi phục dữ liệu mẫu'}
                    subtitle="Đặt lại dữ liệu lớp về trạng thái mặc định ban đầu"
                    danger
                    chevron="none"
                    onPress={handleReset}
                  />
                </>
              ) : null}
            </Card>
          </View>
        </FadeIn>
      ) : null}

      <FadeIn index={6}>
        <Text style={[styles.footer, { color: theme.textMuted }]}>
          {`Quản lý lớp ${classInfo.name} · ${classInfo.school} · ${classInfo.year}`}
        </Text>
      </FadeIn>
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  pageHeader: {
    gap: 2,
    paddingHorizontal: 2,
  },
  pageTitle: {
    fontSize: 24,
    fontWeight: '800',
    letterSpacing: -0.6,
    lineHeight: 30,
  },
  pageSub: {
    fontSize: 13,
    fontWeight: '400',
    lineHeight: 18,
  },

  /* --- Social Profile Header Card --- */
  profileCard: {
    padding: 0,
    overflow: 'hidden',
  },
  coverStrip: {
    height: 72,
    width: '100%',
    paddingHorizontal: Spacing.three,
    paddingTop: 12,
    alignItems: 'flex-end',
    justifyContent: 'flex-start',
    overflow: 'hidden',
  },
  coverOrbA: {
    position: 'absolute',
    width: 140,
    height: 140,
    borderRadius: 70,
    top: -60,
    left: -30,
    backgroundColor: 'rgba(255,255,255,0.14)',
  },
  coverOrbB: {
    position: 'absolute',
    width: 96,
    height: 96,
    borderRadius: 48,
    bottom: -44,
    right: 24,
    backgroundColor: 'rgba(255,255,255,0.1)',
  },
  syncChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(15, 23, 42, 0.28)',
    borderColor: 'rgba(255,255,255,0.22)',
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: Radius.pill,
  },
  syncLiveDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  syncChipText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
  },
  profileBody: {
    paddingHorizontal: Spacing.three,
    paddingBottom: Spacing.three,
    gap: 12,
  },
  avatarRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  avatarRingShell: {
    marginTop: -34,
    borderRadius: 999,
    borderWidth: 3.5,
    padding: 1,
  },
  avatarRowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 6,
    paddingTop: 8,
  },
  idBadgePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: Radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  idBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  miniProfileBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: Radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  miniProfileBtnText: {
    fontSize: 11.5,
    fontWeight: '700',
  },
  identityBlock: {
    gap: 4,
  },
  nameVerifiedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  profileName: {
    fontSize: 20,
    fontWeight: '800',
    letterSpacing: -0.4,
    flexShrink: 1,
  },
  profileHandle: {
    fontSize: 13,
    fontWeight: '500',
    marginBottom: 2,
  },
  badgeWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 2,
  },
  statsStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: Radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: 10,
  },
  statCell: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    paddingVertical: 2,
  },
  statVal: {
    fontSize: 16,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  statLab: {
    fontSize: 11,
    fontWeight: '600',
  },
  statDivider: {
    width: StyleSheet.hairlineWidth,
    height: 26,
  },
  actionPair: {
    flexDirection: 'row',
    gap: Spacing.two,
  },

  /* --- Social Settings Groups --- */
  sectionBlock: {
    gap: 7,
  },
  sectionHeading: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.7,
    paddingHorizontal: 4,
  },
  groupCard: {
    padding: 0,
    overflow: 'hidden',
  },
  groupPadBlock: {
    paddingHorizontal: Spacing.three,
    paddingVertical: 13,
    gap: 11,
  },
  inlineHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  settingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: Spacing.three,
    paddingVertical: 12,
    minHeight: 56,
  },
  disabledRow: {
    opacity: 0.55,
  },
  squircleIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowTextWrap: {
    flex: 1,
    gap: 1.5,
  },
  rowTitle: {
    fontSize: 14.5,
    fontWeight: '700',
    letterSpacing: -0.15,
  },
  rowSubtitle: {
    fontSize: 12,
    lineHeight: 16,
  },
  rowRightText: {
    fontSize: 12,
    fontWeight: '700',
  },
  hairlineFull: {
    height: StyleSheet.hairlineWidth,
  },
  hairlineInset: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 64,
  },
  inlineDrawer: {
    paddingHorizontal: Spacing.three,
    paddingVertical: 12,
    gap: 10,
  },
  verifyDrawer: {
    marginHorizontal: Spacing.three,
    marginBottom: 12,
    padding: 12,
    borderRadius: Radius.md,
    borderWidth: 1.5,
    gap: 10,
  },
  microLabel: {
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },

  /* --- Theme Studio Controls --- */
  modeSegmentTrack: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: Radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 4,
  },
  modeSegment: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 9,
    borderRadius: Radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'transparent',
  },
  modeSegmentText: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  modeSegmentTextActive: {
    fontWeight: '800',
  },
  paletteRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  paletteItem: {
    width: '18%',
    minWidth: 56,
    flexGrow: 1,
    alignItems: 'center',
    gap: 5,
    paddingVertical: 3,
  },
  orbRing: {
    padding: 2.5,
    borderRadius: 999,
    borderWidth: 2,
  },
  orb: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  paletteName: {
    fontSize: 10.5,
    fontWeight: '700',
    textAlign: 'center',
  },

  /* --- Role Switcher & Verification --- */
  roleRow: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  roleCard: {
    flex: 1,
    gap: 2,
    padding: 10,
    borderRadius: Radius.md,
    borderWidth: 1.5,
  },
  roleIcon: {
    width: 32,
    height: 32,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  roleLabel: {
    fontSize: 12.5,
    fontWeight: '800',
  },
  roleHint: {
    fontSize: 10.5,
  },
  check: {
    position: 'absolute',
    top: 8,
    right: 8,
  },
  verifyBox: {
    padding: 12,
    borderRadius: Radius.md,
    borderWidth: 1.5,
    gap: 10,
  },
  verifyHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  verifyTitle: {
    flex: 1,
    fontSize: 13.5,
    fontWeight: '800',
  },
  subjectChips: {
    gap: Spacing.two,
    paddingRight: Spacing.two,
  },
  passGroup: {
    gap: 6,
  },
  passBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.three,
    minHeight: 44,
    borderRadius: Radius.md,
    borderWidth: 1.5,
  },
  passInput: {
    flex: 1,
    fontSize: 14,
    fontWeight: '700',
    paddingVertical: 8,
    ...({ outlineStyle: 'none' } as object),
  },
  pickWrap: {
    gap: Spacing.two,
  },

  /* --- Diagnostics & Footer --- */
  diagList: {
    gap: 6,
  },
  diagRow: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: Radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 2,
  },
  diagMeta: {
    fontSize: 11,
    fontWeight: '800',
  },
  diagMsg: {
    fontSize: 12,
    lineHeight: 16,
  },
  footer: {
    textAlign: 'center',
    fontSize: 12,
    marginTop: 4,
  },
  pressed: {
    opacity: 0.85,
    transform: [{ scale: 0.98 }],
  },
  pressedSoft: {
    opacity: 0.72,
  },
});
