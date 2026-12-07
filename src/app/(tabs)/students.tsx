import Ionicons from '@expo/vector-icons/Ionicons';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { memo, useCallback, useDeferredValue, useMemo, useState } from 'react';
import {
  FlatList,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { OfficerPositionEditor } from '@/components/officer-position-editor';
import { Avatar } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { FadeIn } from '@/components/ui/fade-in';
import { DESKTOP_SIDEBAR_BREAKPOINT, Screen } from '@/components/ui/screen';
import { useToast } from '@/components/ui/toast';
import { GROUP_PRESETS, formatPoints } from '@/constants/entry-meta';
import {
  MaxContentWidth,
  Radius,
  Spacing,
  TabBarSpace,
  type ThemeColor,
  type ThemePalette,
} from '@/constants/theme';
import { useBrandGradient, useTheme } from '@/hooks/use-theme';
import { stripVietnamese } from '@/lib/intelligence';
import {
  formatPositionsDisplay,
  getOfficerPositionMeta,
  normalizePositionsList,
  type CustomOfficerGrantKey,
} from '@/lib/officer-roles';
import { useAuth } from '@/store/auth-store';
import { useClassStore } from '@/store/class-store';
import { useDecorAppearance } from '@/store/decor-store';
import type { RankingRow } from '@/types/models';

type IoniconName = keyof typeof Ionicons.glyphMap;

function softToneOf(color: 'accent' | 'success' | 'warning' | 'danger' | 'purple'): ThemeColor {
  return `${color}Soft` as ThemeColor;
}

function groupDotColor(group: string | null | undefined, theme: ThemePalette): string {
  const clean = (group ?? '').trim().toLowerCase();
  if (clean.includes('1')) return theme.accent;
  if (clean.includes('2')) return theme.success;
  if (clean.includes('3')) return theme.purple;
  if (clean.includes('4')) return theme.warning;
  return theme.textMuted;
}

type SortKey = 'points' | 'name' | 'entries';
type SmartFilter = 'all' | 'officers' | 'unpaid' | 'zero';

const MEDALS: Record<
  number,
  { color: ThemeColor; soft: ThemeColor; label: string; icon: IoniconName }
> = {
  1: { color: 'gold', soft: 'goldSoft', label: 'Top 1', icon: 'trophy' },
  2: { color: 'silver', soft: 'silverSoft', label: 'Top 2', icon: 'medal' },
  3: { color: 'bronze', soft: 'bronzeSoft', label: 'Top 3', icon: 'ribbon' },
};

const SORTS: { key: SortKey; label: string; icon: IoniconName }[] = [
  { key: 'points', label: 'Điểm cao', icon: 'trophy-outline' },
  { key: 'name', label: 'Tên A–Z', icon: 'text-outline' },
  { key: 'entries', label: 'Năng nổ', icon: 'sparkles-outline' },
];

const SMART_FILTERS: {
  key: Exclude<SmartFilter, 'all'>;
  label: string;
  icon: IoniconName;
}[] = [
  { key: 'officers', label: 'Ban cán sự', icon: 'shield-checkmark-outline' },
  { key: 'unpaid', label: 'Chưa đóng quỹ', icon: 'wallet-outline' },
  { key: 'zero', label: 'Cần động viên', icon: 'heart-outline' },
];

const RECENT_JOIN_WINDOW_MS = 24 * 60 * 60 * 1000;

function isRecentlyJoined(iso: string | null | undefined): boolean {
  if (!iso) return false;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return false;
  return Date.now() - ts <= RECENT_JOIN_WINDOW_MS;
}

const keyByStudentId = (row: RankingRow) => row.student.id;

const ListItemGap = memo(function ListItemGap() {
  return <View style={styles.itemGap} />;
});

function formatScoreBadge(points: number): string {
  const formatted = formatPoints(points);
  return points > 0 ? `+${formatted}đ` : `${formatted}đ`;
}

export default function StudentsScreen() {
  const auth = useAuth();
  const decor = useDecorAppearance();
  const {
    classInfo,
    ranking,
    registeredMembers,
    registeredTeachers,
    currentStudent,
    statsOfStudent,
    attendanceStatsOfStudent,
    seatOfStudent,
    kudosOfStudent,
    fundPaid,
    isTeacher,
    isSubjectTeacher,
    subjectName,
    canViewAll,
    canEditClass,
    canAddStudents,
    canAssignPositions,
    customPositionPresets,
    assignStudentPositions,
    addCustomPositionPreset,
    removeCustomPositionPreset,
    quickReward,
    pullNow,
  } = useClassStore();
  const theme = useTheme();
  const gradient = useBrandGradient();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { showToast } = useToast();
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [groupFilter, setGroupFilter] = useState<string>('all');
  const [smartFilter, setSmartFilter] = useState<SmartFilter>('all');
  const [sortBy, setSortBy] = useState<SortKey>('points');
  const [positionRowId, setPositionRowId] = useState<string | null>(null);
  const [savingPositionId, setSavingPositionId] = useState<string | null>(null);

  const isDesktopSidebar = Platform.OS === 'web' && width >= DESKTOP_SIDEBAR_BREAKPOINT;

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await pullNow();
    } finally {
      setRefreshing(false);
    }
  }, [pullNow]);

  const refreshControl = useMemo(
    () => (
      <RefreshControl
        refreshing={refreshing}
        onRefresh={handleRefresh}
        tintColor={theme.accent}
        colors={[theme.accent]}
      />
    ),
    [refreshing, handleRefresh, theme.accent],
  );

  const listContentStyle = useMemo(
    () => [
      styles.listContent,
      {
        paddingTop: insets.top + Spacing.three,
        paddingBottom: isDesktopSidebar
          ? Math.max(32, insets.bottom + Spacing.four)
          : TabBarSpace + insets.bottom,
      },
    ],
    [insets.top, insets.bottom, isDesktopSidebar],
  );

  const handleAssignPositions = async (
    studentId: string,
    studentName: string,
    nextPositions: string[],
    nextCustomPermissions: CustomOfficerGrantKey[],
  ) => {
    if (!canAssignPositions || savingPositionId) return;
    setSavingPositionId(studentId);
    try {
      await assignStudentPositions(studentId, nextPositions, nextCustomPermissions);
      const display = formatPositionsDisplay(nextPositions);
      showToast(
        display
          ? `Đã cập nhật chức vụ của ${studentName}: ${display}!`
          : `Đã hủy tất cả chức vụ của ${studentName} (về thành viên thường)`,
        display ? 'success' : 'info',
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể cập nhật chức vụ', 'danger');
    } finally {
      setSavingPositionId(null);
    }
  };

  const publicStudentRoster = useMemo(() => {
    const q = stripVietnamese(deferredQuery);
    return registeredMembers.filter((m) => {
      if (m.role !== 'student') return false;
      const matchGroup = groupFilter === 'all' || (m.group?.trim() ?? '') === groupFilter;
      if (!matchGroup) return false;
      if (!q) return true;
      return stripVietnamese(`${m.name} ${m.loginId} ${m.group ?? ''} ${m.position ?? ''}`).includes(
        q,
      );
    });
  }, [registeredMembers, deferredQuery, groupFilter]);

  const publicDirectoryMembers = useMemo(() => {
    const q = stripVietnamese(deferredQuery);
    return registeredMembers.filter((m) => {
      const matchGroup =
        groupFilter === 'all' || (m.role === 'student' && (m.group?.trim() ?? '') === groupFilter);
      if (!matchGroup) return false;
      if (!q) return true;
      return stripVietnamese(
        `${m.name} ${m.loginId} ${m.group ?? ''} ${m.subject ?? ''} ${m.position ?? ''}`,
      ).includes(q);
    });
  }, [registeredMembers, deferredQuery, groupFilter]);

  const groups = useMemo(() => {
    const set = new Set<string>(GROUP_PRESETS);
    for (const r of ranking) {
      if (r.student.group?.trim()) set.add(r.student.group.trim());
    }
    for (const m of registeredMembers) {
      if (m.role === 'student' && m.group?.trim()) set.add(m.group.trim());
    }
    return ['all', ...Array.from(set)];
  }, [ranking, registeredMembers]);

  const paidCount = useMemo(() => Object.values(fundPaid).filter(Boolean).length, [fundPaid]);
  const topPoints = ranking[0]?.points ?? 0;

  const rows = useMemo(() => {
    const q = stripVietnamese(deferredQuery);
    const filtered = ranking.filter((row) => {
      const hay = stripVietnamese(
        `${row.student.name} ${row.student.code} ${row.student.position ?? ''} ${row.student.group ?? ''}`,
      );
      const matchQuery = !q || hay.includes(q);
      const matchGroup =
        groupFilter === 'all' || (row.student.group?.trim() ?? '') === groupFilter;
      const matchSmart =
        smartFilter === 'all'
          ? true
          : smartFilter === 'officers'
            ? Boolean(row.student.position?.trim() || (row.student.positions?.length ?? 0) > 0)
            : smartFilter === 'unpaid'
              ? !fundPaid[row.student.id]
              : row.points === 0;
      return matchQuery && matchGroup && matchSmart;
    });

    if (sortBy === 'name') {
      return [...filtered].sort((a, b) => a.student.name.localeCompare(b.student.name, 'vi'));
    }
    if (sortBy === 'entries') {
      return [...filtered].sort(
        (a, b) =>
          statsOfStudent(b.student.id).total - statsOfStudent(a.student.id).total ||
          b.points - a.points,
      );
    }
    return filtered;
  }, [ranking, deferredQuery, groupFilter, smartFilter, sortBy, statsOfStudent, fundPaid]);

  const hasActiveFilters = Boolean(query.trim()) || groupFilter !== 'all' || smartFilter !== 'all';

  const renderSearchBar = (placeholder: string) => (
    <View
      style={[
        styles.searchPill,
        { backgroundColor: theme.card, borderColor: theme.border },
      ]}>
      <Ionicons name="search" size={17} color={theme.textMuted} />
      <TextInput
        value={query}
        onChangeText={setQuery}
        placeholder={placeholder}
        placeholderTextColor={theme.textMuted}
        accessibilityLabel={placeholder}
        style={[styles.searchInput, { color: theme.text }]}
      />
      {query.length > 0 ? (
        <Pressable
          onPress={() => setQuery('')}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Xoá từ khóa tìm kiếm">
          <Ionicons name="close-circle" size={17} color={theme.textMuted} />
        </Pressable>
      ) : null}
    </View>
  );

  const renderGroupFilterRow = () => (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.pillRail}>
      {groups.map((g) => {
        const selected = groupFilter === g;
        const dotColor = g === 'all' ? theme.accent : groupDotColor(g, theme);
        return (
          <Pressable
            key={g}
            onPress={() => setGroupFilter(g)}
            accessibilityRole="button"
            accessibilityLabel={g === 'all' ? 'Lọc tất cả tổ' : `Lọc ${g}`}
            accessibilityState={{ selected }}
            style={({ pressed }) => [
              styles.groupPill,
              {
                backgroundColor: selected ? theme.accent : theme.card,
                borderColor: selected ? theme.accent : theme.border,
              },
              pressed && styles.pressedSoft,
            ]}>
            {g !== 'all' ? (
              <View
                style={[
                  styles.groupDot,
                  { backgroundColor: selected ? theme.accentOnFill : dotColor },
                ]}
              />
            ) : null}
            <Text
              style={[
                styles.groupPillText,
                { color: selected ? theme.accentOnFill : theme.textSecondary },
              ]}>
              {g === 'all' ? 'Tất cả' : g}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );

  /* ==================== SUBJECT TEACHER READ-ONLY ROSTER VIEW ==================== */
  if (!canViewAll && isSubjectTeacher) {
    const teacherName = auth.profile?.displayName?.trim() || `GV ${subjectName ?? 'Bộ môn'}`;
    const totalPublicStudents = registeredMembers.filter((m) => m.role === 'student').length;

    const subjectHeader = (
      <View style={styles.listHeader}>
        {/* Social People Directory Header */}
        <FadeIn index={0}>
          <View style={styles.dirHeaderRow}>
            <View style={styles.dirTitleBlock}>
              <View style={styles.titleWithCount}>
                <Text style={[styles.dirTitle, { color: theme.text }]} numberOfLines={1}>
                  {`Thành viên lớp ${classInfo.name}`}
                </Text>
                <View style={[styles.countPill, { backgroundColor: theme.accentSoft }]}>
                  <Text style={[styles.countPillText, { color: theme.accentText }]}>
                    {totalPublicStudents}
                  </Text>
                </View>
              </View>
              <Text style={[styles.dirSubtitle, { color: theme.textMuted }]} numberOfLines={1}>
                {`Chế độ GV Bộ môn · ${subjectName ? `Môn ${subjectName}` : 'Xem danh sách lớp'}`}
              </Text>
            </View>

            <View style={styles.quickActionRow}>
              <Pressable
                onPress={() => router.push('/student-form' as never)}
                accessibilityRole="button"
                accessibilityLabel="Thêm học sinh mới"
                style={({ pressed }) => [
                  styles.primaryActionPill,
                  { backgroundColor: theme.accent },
                  pressed && styles.pressedSoft,
                ]}>
                <Ionicons name="add" size={15} color={theme.accentOnFill} />
                <Text style={[styles.primaryActionPillText, { color: theme.accentOnFill }]}>
                  Thêm HS
                </Text>
              </Pressable>
            </View>
          </View>
        </FadeIn>

        {/* Compact Airy Subject Teacher Identity Card */}
        <FadeIn index={1}>
          <Card style={styles.compactProfileCard}>
            <LinearGradient
              colors={gradient}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={styles.slimCover}>
              <View style={styles.slimCoverOrb} />
              <View style={styles.coverTagPill}>
                <Ionicons name="book" size={11} color="#FFFFFF" />
                <Text style={styles.coverTagText}>
                  {`GV BỘ MÔN · ID: ${auth.loginId || 'GVBM'}`}
                </Text>
              </View>
            </LinearGradient>

            <View style={styles.compactProfileBody}>
              <View style={styles.compactAvatarRow}>
                <View
                  style={[
                    styles.compactAvatarShell,
                    { backgroundColor: theme.card, borderColor: theme.card },
                  ]}>
                  <Avatar name={teacherName} size={56} frame={decor.avatarFrame} />
                </View>
                <View style={styles.flex}>
                  <Text style={[styles.compactProfileName, { color: theme.text }]} numberOfLines={1}>
                    {teacherName}
                  </Text>
                  <View style={styles.badgeWrap}>
                    <Badge
                      label={subjectName ? `Môn ${subjectName}` : 'Giáo viên bộ môn'}
                      color="success"
                      soft="successSoft"
                      icon="book-outline"
                    />
                    <Badge
                      label={`${totalPublicStudents} học sinh`}
                      color="accentText"
                      soft="accentSoft"
                      icon="people-outline"
                    />
                  </View>
                </View>
              </View>

              <View style={styles.ctaRow}>
                <Button
                  label="Đăng thông báo"
                  icon="megaphone"
                  size="sm"
                  style={styles.flex}
                  onPress={() => router.push('/announcements' as never)}
                />
                <Button
                  label="Tạo TK GV"
                  variant="soft"
                  icon="shield-checkmark"
                  size="sm"
                  onPress={() => router.push('/teacher-form' as never)}
                />
                <Button
                  label="Đổi TK"
                  variant="ghost"
                  icon="log-out-outline"
                  size="sm"
                  onPress={() => {
                    auth.signOut();
                    showToast(
                      'Đã đăng xuất — hãy nhập Mã ID & mật khẩu để vào tài khoản khác',
                      'info',
                    );
                  }}
                />
              </View>
            </View>
          </Card>
        </FadeIn>

        {/* Rounded Pill Search Bar & Group Filter Pills */}
        <FadeIn index={2}>
          <View style={styles.filterStack}>
            {renderSearchBar('Tìm học sinh theo tên, tổ, chức vụ, Số ID...')}
            {renderGroupFilterRow()}
          </View>
        </FadeIn>
      </View>
    );

    const subjectEmpty = (
      <EmptyState
        icon="people-outline"
        title={
          totalPublicStudents === 0
            ? 'Chưa có học sinh nào đăng ký'
            : 'Không tìm thấy học sinh phù hợp'
        }
        message={
          totalPublicStudents === 0
            ? 'Ngay khi học sinh tạo tài khoản, tên sẽ tự động cập nhật trực tiếp tại đây!'
            : 'Thử đổi từ khóa hoặc chọn lại bộ lọc tổ.'
        }
      />
    );

    return (
      <Screen scrollable={false}>
        <FlatList
          data={publicStudentRoster}
          keyExtractor={(member) => member.id}
          ListHeaderComponent={subjectHeader}
          ListEmptyComponent={subjectEmpty}
          ItemSeparatorComponent={ListItemGap}
          refreshControl={refreshControl}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          windowSize={5}
          initialNumToRender={15}
          maxToRenderPerBatch={10}
          removeClippedSubviews={Platform.OS !== 'web'}
          style={styles.list}
          contentContainerStyle={listContentStyle}
          renderItem={({ item: member }) => {
            const recent = isRecentlyJoined(member.joinedAt);
            const dotColor = groupDotColor(member.group, theme);
            const memberPositions = normalizePositionsList(member.positions, member.position);
            return (
              <Card style={styles.memberRowCard}>
                <Avatar name={member.name} size={46} />
                <View style={styles.body}>
                  <View style={styles.nameLine}>
                    <Text style={[styles.name, { color: theme.text }]} numberOfLines={1}>
                      {member.name}
                    </Text>
                    {recent ? <Badge label="Mới" color="success" soft="successSoft" /> : null}
                  </View>
                  <View style={styles.metaInlineRow}>
                    <View style={[styles.groupDot, { backgroundColor: dotColor }]} />
                    <Text style={[styles.metaSubtext, { color: theme.textSecondary }]} numberOfLines={1}>
                      {`${member.group || 'Chưa phân tổ'} · ID: ${member.loginId}`}
                    </Text>
                  </View>
                  {memberPositions.length > 0 ? (
                    <View style={styles.metaBadges}>
                      {memberPositions.map((posTitle) => {
                        const meta = getOfficerPositionMeta(posTitle);
                        return (
                          <Badge
                            key={posTitle}
                            label={posTitle}
                            color={meta?.color ?? 'purple'}
                            soft={meta ? softToneOf(meta.color) : 'purpleSoft'}
                            icon={(meta?.icon ?? 'star') as IoniconName}
                          />
                        );
                      })}
                    </View>
                  ) : null}
                </View>
                <Badge
                  label={member.group || `Lớp ${classInfo.name}`}
                  color="accentText"
                  soft="accentSoft"
                />
              </Card>
            );
          }}
        />
      </Screen>
    );
  }

  /* ==================== PRIVATE STUDENT VIEW (Non-GVCN) ==================== */
  if (!canViewAll) {
    const myStats = currentStudent ? statsOfStudent(currentStudent.id) : null;
    const myAtt = currentStudent ? attendanceStatsOfStudent(currentStudent.id) : null;
    const mySeat = currentStudent ? seatOfStudent(currentStudent.id) : null;
    const myKudos = currentStudent ? kudosOfStudent(currentStudent.id).length : 0;

    const studentHeader = (
      <View style={styles.listHeader}>
        {/* Clean Social People Directory Header */}
        <FadeIn index={0}>
          <View style={styles.dirHeaderRow}>
            <View style={styles.dirTitleBlock}>
              <View style={styles.titleWithCount}>
                <Text style={[styles.dirTitle, { color: theme.text }]} numberOfLines={1}>
                  {`Thành viên lớp ${classInfo.name}`}
                </Text>
                <View style={[styles.countPill, { backgroundColor: theme.accentSoft }]}>
                  <Text style={[styles.countPillText, { color: theme.accentText }]}>
                    {registeredMembers.length}
                  </Text>
                </View>
              </View>
              <Text style={[styles.dirSubtitle, { color: theme.textMuted }]} numberOfLines={1}>
                Hồ sơ cá nhân riêng tư & Danh bạ lớp
              </Text>
            </View>

            <View style={styles.quickActionRow}>
              {canAddStudents ? (
                <Pressable
                  onPress={() => router.push('/student-form' as never)}
                  accessibilityRole="button"
                  accessibilityLabel="Thêm học sinh mới"
                  style={({ pressed }) => [
                    styles.primaryActionPill,
                    { backgroundColor: theme.accent },
                    pressed && styles.pressedSoft,
                  ]}>
                  <Ionicons name="add" size={15} color={theme.accentOnFill} />
                  <Text style={[styles.primaryActionPillText, { color: theme.accentOnFill }]}>
                    Thêm HS
                  </Text>
                </Pressable>
              ) : null}
              <Pressable
                onPress={() => {
                  auth.signOut();
                  showToast(
                    'Đã đăng xuất — hãy nhập Số ID & mật khẩu để vào tài khoản khác',
                    'info',
                  );
                }}
                accessibilityRole="button"
                accessibilityLabel="Đổi tài khoản"
                style={({ pressed }) => [
                  styles.softActionPill,
                  { backgroundColor: theme.card, borderColor: theme.border },
                  pressed && styles.pressedSoft,
                ]}>
                <Ionicons name="log-out-outline" size={14} color={theme.textSecondary} />
                <Text style={[styles.softActionPillText, { color: theme.textSecondary }]}>
                  Đổi TK
                </Text>
              </Pressable>
            </View>
          </View>
        </FadeIn>

        {/* Airy Social Personal Profile Card */}
        {currentStudent && myStats ? (
          <FadeIn index={1}>
            <Card style={styles.compactProfileCard}>
              <LinearGradient
                colors={gradient}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={styles.slimCover}>
                <View style={styles.slimCoverOrb} />
                <View style={styles.coverTagPill}>
                  <Ionicons name="lock-closed" size={10} color="#FDE68A" />
                  <Text style={styles.coverTagText}>{`HỒ SƠ BẢO MẬT · ID: ${currentStudent.code}`}</Text>
                </View>
              </LinearGradient>

              <View style={styles.compactProfileBody}>
                <View style={styles.compactAvatarRow}>
                  <View
                    style={[
                      styles.compactAvatarShell,
                      { backgroundColor: theme.card, borderColor: theme.card },
                    ]}>
                    <Avatar name={currentStudent.name} size={60} frame={decor.avatarFrame} />
                  </View>
                  <View style={styles.flex}>
                    <Text
                      style={[styles.compactProfileName, { color: theme.text }]}
                      numberOfLines={2}>
                      {currentStudent.name}
                    </Text>
                    <View style={styles.badgeWrap}>
                      <Badge
                        label={`Lớp ${classInfo.name}`}
                        color="accentText"
                        soft="accentSoft"
                        icon="school-outline"
                      />
                      <Badge
                        label={currentStudent.group || 'Chưa phân tổ'}
                        color="accentText"
                        soft="accentSoft"
                        icon="people-outline"
                      />
                      {normalizePositionsList(currentStudent.positions, currentStudent.position).map(
                        (posLabel) => (
                          <Badge
                            key={posLabel}
                            label={posLabel}
                            color="purple"
                            soft="purpleSoft"
                            icon="star"
                          />
                        ),
                      )}
                      {mySeat?.label ? (
                        <Badge
                          label={mySeat.label}
                          color="accentText"
                          soft="accentSoft"
                          icon="grid-outline"
                        />
                      ) : null}
                      {myAtt && myAtt.dutyTotal > 0 ? (
                        <Badge
                          label={`Trực nhật: ${myAtt.dutyCompleted} HT · ${myAtt.dutyMissed} chưa HT`}
                          color={myAtt.dutyMissed > 0 ? 'warning' : 'success'}
                          soft={myAtt.dutyMissed > 0 ? 'warningSoft' : 'successSoft'}
                          icon="leaf-outline"
                        />
                      ) : null}
                    </View>
                  </View>
                </View>

                {/* Clean 4-Column Social Stats Strip */}
                <View
                  style={[
                    styles.miniStatsStrip,
                    { backgroundColor: theme.backgroundElement, borderColor: theme.border },
                  ]}>
                  <View style={styles.miniStatCell}>
                    <Text style={[styles.miniStatVal, { color: theme.accentText }]}>
                      {formatPoints(myStats.points)}
                    </Text>
                    <Text style={[styles.miniStatLab, { color: theme.textMuted }]}>Điểm</Text>
                  </View>
                  <View style={[styles.miniStatDivider, { backgroundColor: theme.border }]} />
                  <View style={styles.miniStatCell}>
                    <Text style={[styles.miniStatVal, { color: theme.text }]}>{myStats.total}</Text>
                    <Text style={[styles.miniStatLab, { color: theme.textMuted }]}>Bài đăng</Text>
                  </View>
                  <View style={[styles.miniStatDivider, { backgroundColor: theme.border }]} />
                  <View style={styles.miniStatCell}>
                    <Text style={[styles.miniStatVal, { color: theme.success }]}>
                      {(myAtt?.diligenceScore ?? myAtt?.rate) !== null &&
                      (myAtt?.diligenceScore ?? myAtt?.rate) !== undefined
                        ? `${myAtt?.diligenceScore ?? myAtt?.rate}%`
                        : '--'}
                    </Text>
                    <Text style={[styles.miniStatLab, { color: theme.textMuted }]}>Điểm CC</Text>
                  </View>
                  <View style={[styles.miniStatDivider, { backgroundColor: theme.border }]} />
                  <View style={styles.miniStatCell}>
                    <Text style={[styles.miniStatVal, { color: theme.danger }]}>{myKudos}</Text>
                    <Text style={[styles.miniStatLab, { color: theme.textMuted }]}>Kudos</Text>
                  </View>
                </View>

                <View style={styles.ctaRow}>
                  <Button
                    label="Mở hồ sơ của tôi"
                    icon="person-circle"
                    size="sm"
                    style={styles.flex}
                    onPress={() =>
                      router.push({
                        pathname: '/student/[id]',
                        params: { id: currentStudent.id },
                      } as never)
                    }
                  />
                  <Button
                    label="Đăng thành tích"
                    variant="soft"
                    icon="add-circle"
                    size="sm"
                    style={styles.flex}
                    onPress={() =>
                      router.push({
                        pathname: '/entry-form',
                        params: { studentId: currentStudent.id },
                      } as never)
                    }
                  />
                </View>
              </View>
            </Card>
          </FadeIn>
        ) : (
          <FadeIn index={1}>
            <EmptyState
              icon="lock-closed-outline"
              title={'Chế độ riêng tư lớp ' + classInfo.name}
              message="Chỉ Giáo viên chủ nhiệm mới xem được toàn bộ hồ sơ chi tiết của học sinh trong lớp."
            />
          </FadeIn>
        )}

        {/* Directory Search & Group Filter */}
        <FadeIn index={2}>
          <View style={styles.filterStack}>
            {renderSearchBar('Tìm thành viên theo tên, tổ, chức vụ, Số ID...')}
            {renderGroupFilterRow()}
          </View>
        </FadeIn>
      </View>
    );

    const studentEmpty = (
      <Card>
        <Text style={{ color: theme.textSecondary, fontSize: 13 }}>
          Chưa có thành viên nào khớp từ khóa tìm kiếm.
        </Text>
      </Card>
    );

    const privacyFooter = (
      <View style={styles.listFooter}>
        {/* Privacy Shield Explanation Card */}
        <Card style={[styles.privacyCard, { borderColor: theme.accent }]}>
          <View style={styles.privacyHead}>
            <View style={[styles.privacyIcon, { backgroundColor: theme.accentSoft }]}>
              <Ionicons name="shield-checkmark" size={19} color={theme.accent} />
            </View>
            <View style={styles.flex}>
              <Text style={[styles.privacyTitle, { color: theme.text }]}>
                Dữ liệu cá nhân luôn được bảo vệ 🔒
              </Text>
              <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 19 }}>
                Danh sách trên chỉ hiển thị tên, Số ID và tổ/vai trò để cả lớp biết ai đã tham gia.
                Bài đăng, điểm số, SĐT/Email, Xu & Sticker của từng bạn vẫn hoàn toàn riêng tư — chỉ
                chính bạn và GVCN xem được!
              </Text>
            </View>
          </View>
        </Card>
      </View>
    );

    return (
      <Screen scrollable={false}>
        <FlatList
          data={publicDirectoryMembers}
          keyExtractor={(member) => `${member.role}:${member.id}`}
          ListHeaderComponent={studentHeader}
          ListEmptyComponent={studentEmpty}
          ListFooterComponent={privacyFooter}
          ItemSeparatorComponent={ListItemGap}
          refreshControl={refreshControl}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          windowSize={5}
          initialNumToRender={15}
          maxToRenderPerBatch={10}
          removeClippedSubviews={Platform.OS !== 'web'}
          style={styles.list}
          contentContainerStyle={listContentStyle}
          renderItem={({ item: member }) => {
            const isSelf = member.role === 'student' && member.id === currentStudent?.id;
            const recent = isRecentlyJoined(member.joinedAt);
            const roleBadgeLabel =
              member.role === 'teacher'
                ? 'GV Chủ nhiệm'
                : member.role === 'subject_teacher'
                  ? member.subject
                    ? `GV ${member.subject}`
                    : 'GV Bộ môn'
                  : member.group || `Lớp ${classInfo.name}`;
            const roleColor =
              member.role === 'teacher'
                ? 'warning'
                : member.role === 'subject_teacher'
                  ? 'success'
                  : 'accentText';
            const roleSoft =
              member.role === 'teacher'
                ? 'warningSoft'
                : member.role === 'subject_teacher'
                  ? 'successSoft'
                  : 'accentSoft';
            const dotColor =
              member.role === 'teacher'
                ? theme.warning
                : member.role === 'subject_teacher'
                  ? theme.success
                  : groupDotColor(member.group, theme);

            return (
              <Card
                style={[
                  styles.memberRowCard,
                  isSelf && { borderColor: theme.accent, borderWidth: 1.25 },
                ]}>
                <Avatar name={member.name} size={44} ring={isSelf} />
                <View style={styles.body}>
                  <View style={styles.nameLine}>
                    <Text style={[styles.name, { color: theme.text }]} numberOfLines={1}>
                      {member.name + (isSelf ? ' (Bạn)' : '')}
                    </Text>
                    {recent ? <Badge label="Mới" color="success" soft="successSoft" /> : null}
                  </View>
                  <View style={styles.metaInlineRow}>
                    <View style={[styles.groupDot, { backgroundColor: dotColor }]} />
                    <Text
                      style={[styles.metaSubtext, { color: theme.textSecondary }]}
                      numberOfLines={1}>
                      {[`ID: ${member.loginId}`, member.position || null]
                        .filter(Boolean)
                        .join(' · ')}
                    </Text>
                  </View>
                </View>
                <Badge label={roleBadgeLabel} color={roleColor} soft={roleSoft} />
              </Card>
            );
          }}
        />
      </Screen>
    );
  }

  /* ==================== HOMEROOM TEACHER FULL ROSTER VIEW ==================== */
  const teacherHeader = (
    <View style={styles.listHeader}>
      {/* Clean Social People Directory Header */}
      <FadeIn index={0}>
        <View style={styles.dirHeaderRow}>
          <View style={styles.dirTitleBlock}>
            <View style={styles.titleWithCount}>
              <Text style={[styles.dirTitle, { color: theme.text }]} numberOfLines={1}>
                {`Thành viên lớp ${classInfo.name}`}
              </Text>
              <View style={[styles.countPill, { backgroundColor: theme.accentSoft }]}>
                <Text style={[styles.countPillText, { color: theme.accentText }]}>
                  {ranking.length}
                </Text>
              </View>
            </View>
            <Text style={[styles.dirSubtitle, { color: theme.textMuted }]} numberOfLines={1}>
              {`${rows.length} / ${ranking.length} hiển thị · Cao nhất ${formatPoints(topPoints)}đ · ${paidCount} đã đóng quỹ`}
            </Text>
          </View>

          {canAddStudents ? (
            <View style={styles.quickActionRow}>
              <Pressable
                onPress={() => router.push('/student-form' as never)}
                accessibilityRole="button"
                accessibilityLabel="Thêm học sinh mới"
                style={({ pressed }) => [
                  styles.primaryActionPill,
                  { backgroundColor: theme.accent },
                  pressed && styles.pressedSoft,
                ]}>
                <Ionicons name="add" size={15} color={theme.accentOnFill} />
                <Text style={[styles.primaryActionPillText, { color: theme.accentOnFill }]}>
                  Thêm HS
                </Text>
              </Pressable>
              {isTeacher ? (
                <Pressable
                  onPress={() => router.push('/bulk-students' as never)}
                  accessibilityRole="button"
                  accessibilityLabel="Nhập nhanh danh sách học sinh"
                  style={({ pressed }) => [
                    styles.softActionPill,
                    { backgroundColor: theme.card, borderColor: theme.border },
                    pressed && styles.pressedSoft,
                  ]}>
                  <Ionicons name="list-outline" size={14} color={theme.accentText} />
                  <Text style={[styles.softActionPillText, { color: theme.accentText }]}>
                    Nhập nhanh
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </View>
      </FadeIn>

      {/* Lightweight Social Summary Strip + Quick Admin Links */}
      <FadeIn index={1}>
        <View style={styles.summaryRow}>
          <View
            style={[
              styles.miniStatsStrip,
              styles.flex,
              { backgroundColor: theme.card, borderColor: theme.border },
            ]}>
            <View style={styles.miniStatCell}>
              <Text style={[styles.miniStatVal, { color: theme.text }]}>{ranking.length}</Text>
              <Text style={[styles.miniStatLab, { color: theme.textMuted }]}>Sĩ số</Text>
            </View>
            <View style={[styles.miniStatDivider, { backgroundColor: theme.border }]} />
            <View style={styles.miniStatCell}>
              <Text style={[styles.miniStatVal, { color: theme.gold }]}>
                {formatPoints(topPoints)}
              </Text>
              <Text style={[styles.miniStatLab, { color: theme.textMuted }]}>Cao nhất</Text>
            </View>
            <View style={[styles.miniStatDivider, { backgroundColor: theme.border }]} />
            <View style={styles.miniStatCell}>
              <Text style={[styles.miniStatVal, { color: theme.success }]}>{paidCount}</Text>
              <Text style={[styles.miniStatLab, { color: theme.textMuted }]}>Đóng quỹ</Text>
            </View>
          </View>
        </View>

        {isTeacher ? (
          <View style={styles.adminPillsRow}>
            <Pressable
              onPress={() => router.push('/members' as never)}
              accessibilityRole="button"
              accessibilityLabel="Quản lý tài khoản và mật khẩu"
              style={({ pressed }) => [
                styles.adminLinkPill,
                { backgroundColor: theme.card, borderColor: theme.border },
                pressed && styles.pressedSoft,
              ]}>
              <Ionicons name="key-outline" size={13} color={theme.accent} />
              <Text style={[styles.adminLinkText, { color: theme.text }]}>Tài khoản & MK</Text>
            </Pressable>
            <Pressable
              onPress={() => router.push('/teacher-form' as never)}
              accessibilityRole="button"
              accessibilityLabel="Tạo tài khoản giáo viên"
              style={({ pressed }) => [
                styles.adminLinkPill,
                { backgroundColor: theme.card, borderColor: theme.border },
                pressed && styles.pressedSoft,
              ]}>
              <Ionicons name="shield-checkmark-outline" size={13} color={theme.warning} />
              <Text style={[styles.adminLinkText, { color: theme.text }]}>Tạo TK GV</Text>
            </Pressable>
          </View>
        ) : null}
      </FadeIn>

      {/* Registered Teachers Compact Strip */}
      {registeredTeachers.length > 0 ? (
        <FadeIn index={1}>
          <Card style={styles.teacherStripCard}>
            <Pressable
              onPress={() => router.push('/members' as never)}
              accessibilityRole="button"
              accessibilityLabel="Quản lý giáo viên đã đăng ký"
              style={({ pressed }) => [styles.teacherStripHead, pressed && styles.pressedSoft]}>
              <View style={styles.nameLine}>
                <Ionicons name="shield-checkmark" size={14} color={theme.warning} />
                <Text style={[styles.teacherStripTitle, { color: theme.text }]}>
                  {`Giáo viên lớp (${registeredTeachers.length})`}
                </Text>
              </View>
              <Text style={{ color: theme.accentText, fontSize: 12, fontWeight: '700' }}>
                Quản lý →
              </Text>
            </Pressable>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.pillRail}>
              {registeredTeachers.map((t) => (
                <View
                  key={t.id}
                  style={[
                    styles.teacherMiniPill,
                    { backgroundColor: theme.backgroundElement, borderColor: theme.border },
                  ]}>
                  <Avatar name={t.name} size={22} />
                  <Text style={[styles.teacherMiniName, { color: theme.text }]} numberOfLines={1}>
                    {t.name}
                  </Text>
                  <Badge
                    label={t.role === 'teacher' ? 'GVCN' : (t.subject ?? 'GVBM')}
                    color={t.role === 'teacher' ? 'warning' : 'success'}
                    soft={t.role === 'teacher' ? 'warningSoft' : 'successSoft'}
                  />
                </View>
              ))}
            </ScrollView>
          </Card>
        </FadeIn>
      ) : null}

      {/* Prominent Pill Search + Group Pills + Compact Sort / Smart Filter Chips */}
      <FadeIn index={2}>
        <View style={styles.filterStack}>
          {renderSearchBar('Tìm học sinh theo tên, Tổ, chức vụ, Số ID...')}
          {renderGroupFilterRow()}

          {/* Compact Combined Sort + Smart Filter Chip Rail */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.pillRail}>
            {SORTS.map((s) => {
              const active = sortBy === s.key;
              return (
                <Pressable
                  key={s.key}
                  onPress={() => setSortBy(s.key)}
                  accessibilityRole="button"
                  accessibilityLabel={`Sắp xếp theo ${s.label}`}
                  accessibilityState={{ selected: active }}
                  style={({ pressed }) => [
                    styles.compactChip,
                    {
                      backgroundColor: active ? theme.accentSoft : theme.backgroundElement,
                      borderColor: active ? theme.accent : 'transparent',
                    },
                    pressed && styles.pressedSoft,
                  ]}>
                  <Ionicons
                    name={s.icon}
                    size={13}
                    color={active ? theme.accentText : theme.textSecondary}
                  />
                  <Text
                    style={[
                      styles.compactChipText,
                      { color: active ? theme.accentText : theme.textSecondary },
                    ]}>
                    {s.label}
                  </Text>
                </Pressable>
              );
            })}

            <View style={[styles.railDivider, { backgroundColor: theme.border }]} />

            {SMART_FILTERS.map((f) => {
              const active = smartFilter === f.key;
              return (
                <Pressable
                  key={f.key}
                  onPress={() => setSmartFilter((cur) => (cur === f.key ? 'all' : f.key))}
                  accessibilityRole="button"
                  accessibilityLabel={`Lọc thông minh: ${f.label}`}
                  accessibilityState={{ selected: active }}
                  style={({ pressed }) => [
                    styles.compactChip,
                    {
                      backgroundColor: active ? theme.purpleSoft : theme.backgroundElement,
                      borderColor: active ? theme.purple : 'transparent',
                    },
                    pressed && styles.pressedSoft,
                  ]}>
                  <Ionicons
                    name={f.icon}
                    size={13}
                    color={active ? theme.purple : theme.textSecondary}
                  />
                  <Text
                    style={[
                      styles.compactChipText,
                      { color: active ? theme.purple : theme.textSecondary },
                    ]}>
                    {f.label}
                  </Text>
                </Pressable>
              );
            })}

            {hasActiveFilters ? (
              <Pressable
                onPress={() => {
                  setQuery('');
                  setGroupFilter('all');
                  setSmartFilter('all');
                }}
                accessibilityRole="button"
                accessibilityLabel="Xoá tất cả bộ lọc"
                style={({ pressed }) => [
                  styles.compactChip,
                  { backgroundColor: theme.dangerSoft, borderColor: 'transparent' },
                  pressed && styles.pressedSoft,
                ]}>
                <Ionicons name="close-circle-outline" size={13} color={theme.danger} />
                <Text style={[styles.compactChipText, { color: theme.danger }]}>Xoá lọc</Text>
              </Pressable>
            ) : null}
          </ScrollView>
        </View>
      </FadeIn>
    </View>
  );

  const teacherEmpty = (
    <EmptyState
      icon="people-outline"
      title={ranking.length === 0 ? 'Chưa có học sinh nào' : 'Không tìm thấy học sinh'}
      message={
        ranking.length === 0
          ? 'Bấm "+ Thêm HS" hoặc "Nhập nhanh" ở trên để tạo tài khoản học sinh kèm Số ID & mật khẩu riêng.'
          : 'Thử đổi từ khóa hoặc chọn lại bộ lọc.'
      }
    />
  );

  return (
    <Screen scrollable={false}>
      <FlatList
        data={rows}
        keyExtractor={keyByStudentId}
        ListHeaderComponent={teacherHeader}
        ListEmptyComponent={teacherEmpty}
        ItemSeparatorComponent={ListItemGap}
        extraData={`${positionRowId ?? ''}|${savingPositionId ?? ''}|${paidCount}`}
        refreshControl={refreshControl}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        windowSize={5}
        initialNumToRender={15}
        maxToRenderPerBatch={10}
        removeClippedSubviews={Platform.OS !== 'web' && !positionRowId}
        style={styles.list}
        contentContainerStyle={listContentStyle}
        renderItem={({ item: row }) => {
          const stats = statsOfStudent(row.student.id);
          const att = attendanceStatsOfStudent(row.student.id);
          const seat = seatOfStudent(row.student.id);
          const medal = MEDALS[row.rank];
          const progressPct =
            topPoints > 0 ? Math.min(100, Math.max(6, Math.round((row.points / topPoints) * 100))) : 6;
          const isPaid = Boolean(fundPaid[row.student.id]);
          const diligence = att.diligenceScore ?? att.rate;
          const studentPositions = normalizePositionsList(
            row.student.positions,
            row.student.position,
          );
          const posExpanded = canAssignPositions && positionRowId === row.student.id;
          const isSavingPos = savingPositionId === row.student.id;
          const dotColor = groupDotColor(row.student.group, theme);

          return (
            <Card
              style={[
                styles.rowCard,
                medal && { borderColor: `${theme[medal.color]}66` },
              ]}>
              {/* Primary tappable social profile row (NO nested Pressables inside!) */}
              <Pressable
                onPress={() =>
                  router.push({ pathname: '/student/[id]', params: { id: row.student.id } } as never)
                }
                accessibilityRole="button"
                accessibilityLabel={`Xem hồ sơ ${row.student.name}, hạng ${row.rank}, ${formatPoints(row.points)} điểm`}
                style={({ pressed }) => [styles.rowMainPress, pressed && styles.pressedSoft]}>
                {/* Avatar + Subtle Top 1/2/3 Medal or Rank Badge */}
                <View style={styles.avatarWrap}>
                  <Avatar name={row.student.name} size={48} ring={Boolean(medal)} />
                  <View
                    style={[
                      styles.rankBadge,
                      {
                        backgroundColor: medal ? theme[medal.soft] : theme.backgroundElement,
                        borderColor: medal ? theme[medal.color] : theme.card,
                      },
                    ]}>
                    {medal ? (
                      <View style={styles.medalInner}>
                        <Ionicons name={medal.icon} size={9.5} color={theme[medal.color]} />
                        <Text style={[styles.medalRankNum, { color: theme[medal.color] }]}>
                          {row.rank}
                        </Text>
                      </View>
                    ) : (
                      <Text style={[styles.rankText, { color: theme.textSecondary }]}>
                        #{row.rank}
                      </Text>
                    )}
                  </View>
                </View>

                {/* Center Social Identity & Pills */}
                <View style={styles.body}>
                  <View style={styles.nameLine}>
                    <Text style={[styles.name, { color: theme.text }]} numberOfLines={1}>
                      {row.student.name}
                    </Text>
                    {medal ? (
                      <View
                        style={[
                          styles.topMedalTag,
                          { backgroundColor: theme[medal.soft] },
                        ]}>
                        <Text style={[styles.topMedalTagText, { color: theme[medal.color] }]}>
                          {medal.label}
                        </Text>
                      </View>
                    ) : null}
                  </View>

                  {/* Group Dot + ID + Seat + Diligence */}
                  <View style={styles.metaInlineRow}>
                    <View style={[styles.groupDot, { backgroundColor: dotColor }]} />
                    <Text
                      style={[styles.metaSubtext, { color: theme.textSecondary }]}
                      numberOfLines={1}>
                      {[
                        row.student.group?.trim() || 'Chưa phân tổ',
                        `ID: ${row.student.code}`,
                        seat ? `H${seat.row}·G${seat.col}` : null,
                        diligence !== null ? `CC ${diligence}%` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </Text>
                  </View>

                  {/* Officer Position Pills & Duty Indicator */}
                  {studentPositions.length > 0 || att.dutyTotal > 0 ? (
                    <View style={styles.metaBadges}>
                      {studentPositions.map((posTitle) => {
                        const meta = getOfficerPositionMeta(posTitle);
                        return (
                          <Badge
                            key={posTitle}
                            label={posTitle}
                            color={meta?.color ?? 'purple'}
                            soft={meta ? softToneOf(meta.color) : 'purpleSoft'}
                            icon={(meta?.icon ?? 'star') as IoniconName}
                          />
                        );
                      })}
                      {att.dutyTotal > 0 ? (
                        <Badge
                          label={`TN ${att.dutyCompleted}/${att.dutyTotal}`}
                          color={att.dutyMissed > 0 ? 'warning' : 'success'}
                          soft={att.dutyMissed > 0 ? 'warningSoft' : 'successSoft'}
                          icon="leaf-outline"
                        />
                      ) : null}
                    </View>
                  ) : null}

                  {/* Minimalist Slim Progress Bar */}
                  <View
                    style={[
                      styles.progressTrack,
                      { backgroundColor: theme.backgroundElement },
                    ]}>
                    <LinearGradient
                      colors={
                        medal ? [theme[medal.color], gradient[1]] : [gradient[0], gradient[1]]
                      }
                      start={{ x: 0, y: 0 }}
                      end={{ x: 1, y: 0 }}
                      style={[styles.progressFill, { width: `${progressPct}%` }]}
                    />
                  </View>
                </View>

                {/* Right-Aligned Soft Point Pill + Subtle Chevron */}
                <View style={styles.rightScoreCluster}>
                  <View
                    style={[
                      styles.softPointsPill,
                      {
                        backgroundColor: medal ? theme[medal.soft] : theme.accentSoft,
                      },
                    ]}>
                    <Text
                      style={[
                        styles.softPointsText,
                        { color: medal ? theme[medal.color] : theme.accentText },
                      ]}>
                      {formatScoreBadge(row.points)}
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={16} color={theme.textMuted} />
                </View>
              </Pressable>

              {/* Sibling GVCN Quick Actions Bar (Zero Nested Pressable!) */}
              {canEditClass || canAssignPositions ? (
                <View style={[styles.rowActionBar, { borderTopColor: theme.border }]}>
                  <Text style={[styles.rowMetaFoot, { color: theme.textMuted }]} numberOfLines={1}>
                    {`${stats.total} ghi nhận · ${isPaid ? 'Đã đóng quỹ ✓' : 'Chưa đóng quỹ'}`}
                  </Text>
                  <View style={styles.rowActionBtns}>
                    {canEditClass ? (
                      <Pressable
                        onPress={() => {
                          quickReward(
                            row.student.id,
                            'Phát biểu & tích cực xây dựng bài',
                            2,
                            'study',
                            'activity',
                            'class',
                          );
                          showToast(`Đã thưởng nhanh +2đ cho ${row.student.name}! ⚡`);
                        }}
                        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                        accessibilityRole="button"
                        accessibilityLabel={`Thưởng nhanh +2 điểm cho ${row.student.name}`}
                        style={({ pressed }) => [
                          styles.inlineQuickPill,
                          {
                            backgroundColor: theme.successSoft,
                            borderColor: `${theme.success}44`,
                          },
                          pressed && styles.pressedSoft,
                        ]}>
                        <Ionicons name="flash" size={11} color={theme.success} />
                        <Text style={[styles.inlineQuickPillText, { color: theme.success }]}>
                          +2đ
                        </Text>
                      </Pressable>
                    ) : null}
                    {canAssignPositions ? (
                      <Pressable
                        onPress={() =>
                          setPositionRowId((cur) => (cur === row.student.id ? null : row.student.id))
                        }
                        hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                        accessibilityRole="button"
                        accessibilityLabel={`Phân công chức vụ Ban cán sự cho ${row.student.name}`}
                        accessibilityState={{ expanded: posExpanded }}
                        style={({ pressed }) => [
                          styles.inlineQuickPill,
                          {
                            backgroundColor: posExpanded ? theme.purple : theme.purpleSoft,
                            borderColor: `${theme.purple}44`,
                          },
                          pressed && styles.pressedSoft,
                        ]}>
                        <Ionicons
                          name={posExpanded ? 'chevron-up' : 'shield-checkmark-outline'}
                          size={11}
                          color={posExpanded ? '#FFFFFF' : theme.purple}
                        />
                        <Text
                          style={[
                            styles.inlineQuickPillText,
                            { color: posExpanded ? '#FFFFFF' : theme.purple },
                          ]}>
                          Chức vụ
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                </View>
              ) : null}

              {/* Inline GVCN-Only Multi-Position & Custom Position Editor Drawer (Sibling View) */}
              {posExpanded ? (
                <View style={[styles.posDrawer, { borderColor: theme.border }]}>
                  <Text style={[styles.posDrawerLabel, { color: theme.textSecondary }]}>
                    Đa chức vụ & Chức vụ tự ghi (Chỉ GVCN)
                  </Text>
                  <OfficerPositionEditor
                    compact
                    positions={studentPositions}
                    customPermissions={row.student.customPermissions ?? []}
                    customPresets={customPositionPresets}
                    disabled={isSavingPos}
                    onChange={(nextPositions, nextCustomPermissions) => {
                      void handleAssignPositions(
                        row.student.id,
                        row.student.name,
                        nextPositions,
                        nextCustomPermissions,
                      );
                    }}
                    onSaveCustomPreset={(preset) => {
                      addCustomPositionPreset(preset);
                      showToast(`Đã lưu “${preset}” vào mẫu chức vụ lớp!`, 'info');
                    }}
                    onRemoveCustomPreset={(preset) => {
                      removeCustomPositionPreset(preset);
                      showToast(`Đã xoá mẫu “${preset}”`, 'info');
                    }}
                  />
                  <View style={styles.posDrawerBtns}>
                    <Button
                      label="Đóng"
                      variant="ghost"
                      size="sm"
                      style={styles.flex}
                      onPress={() => setPositionRowId(null)}
                    />
                  </View>
                </View>
              ) : null}
            </Card>
          );
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  list: { flex: 1, width: '100%' },
  listContent: {
    width: '100%',
    maxWidth: MaxContentWidth + Spacing.three * 2,
    alignSelf: 'center',
    paddingHorizontal: Spacing.three,
  },
  listHeader: {
    gap: 12,
    marginBottom: 12,
  },
  listFooter: {
    marginTop: 12,
  },
  itemGap: { height: 10 },
  flex: { flex: 1 },

  /* --- Social Directory Header --- */
  dirHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    flexWrap: 'wrap',
  },
  dirTitleBlock: {
    flex: 1,
    minWidth: 180,
    gap: 2,
  },
  titleWithCount: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  dirTitle: {
    fontSize: 23,
    fontWeight: '800',
    letterSpacing: -0.5,
    flexShrink: 1,
  },
  countPill: {
    paddingHorizontal: 9,
    paddingVertical: 2.5,
    borderRadius: Radius.pill,
  },
  countPillText: {
    fontSize: 12,
    fontWeight: '800',
  },
  dirSubtitle: {
    fontSize: 12.5,
    fontWeight: '500',
  },
  quickActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  primaryActionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: Radius.pill,
  },
  primaryActionPillText: {
    fontSize: 12.5,
    fontWeight: '800',
  },
  softActionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 11,
    paddingVertical: 7.5,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  softActionPillText: {
    fontSize: 12,
    fontWeight: '700',
  },

  /* --- Summary Strip & Admin Links --- */
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  miniStatsStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: Radius.md,
    borderWidth: 1,
    paddingVertical: 9,
  },
  miniStatCell: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1.5,
  },
  miniStatVal: {
    fontSize: 16,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  miniStatLab: {
    fontSize: 11,
    fontWeight: '600',
  },
  miniStatDivider: {
    width: StyleSheet.hairlineWidth,
    height: 24,
  },
  adminPillsRow: {
    flexDirection: 'row',
    gap: Spacing.two,
    marginTop: 8,
  },
  adminLinkPill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  adminLinkText: {
    fontSize: 12.5,
    fontWeight: '700',
  },

  /* --- Search Pill & Filter Rails --- */
  filterStack: {
    gap: 9,
  },
  searchPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 14,
    minHeight: 44,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    fontWeight: '500',
    paddingVertical: 9,
    ...({ outlineStyle: 'none' } as object),
  },
  pillRail: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingRight: Spacing.two,
  },
  groupPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  groupDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  groupPillText: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  compactChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 6.5,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  compactChipText: {
    fontSize: 12,
    fontWeight: '700',
  },
  railDivider: {
    width: 1,
    height: 18,
    marginHorizontal: 2,
  },

  /* --- Compact Social Profile Card (Student & Subject Teacher Views) --- */
  compactProfileCard: {
    padding: 0,
    overflow: 'hidden',
  },
  slimCover: {
    height: 54,
    paddingHorizontal: Spacing.three,
    paddingTop: 10,
    alignItems: 'flex-end',
    justifyContent: 'flex-start',
    overflow: 'hidden',
  },
  slimCoverOrb: {
    position: 'absolute',
    width: 120,
    height: 120,
    borderRadius: 60,
    top: -54,
    left: -24,
    backgroundColor: 'rgba(255,255,255,0.14)',
  },
  coverTagPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(15, 23, 42, 0.28)',
    borderColor: 'rgba(255,255,255,0.2)',
    borderWidth: 1,
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: Radius.pill,
  },
  coverTagText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  compactProfileBody: {
    paddingHorizontal: Spacing.three,
    paddingBottom: Spacing.three,
    gap: 11,
  },
  compactAvatarRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 12,
  },
  compactAvatarShell: {
    marginTop: -26,
    borderRadius: 999,
    borderWidth: 3,
    padding: 1,
  },
  compactProfileName: {
    fontSize: 18,
    fontWeight: '800',
    letterSpacing: -0.3,
    paddingTop: 6,
  },
  badgeWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
    marginTop: 4,
  },
  ctaRow: {
    flexDirection: 'row',
    gap: Spacing.two,
  },

  /* --- Social Profile List Cards --- */
  rowCard: {
    padding: 12,
    gap: 10,
  },
  rowMainPress: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  avatarWrap: {
    width: 48,
    height: 48,
  },
  rankBadge: {
    position: 'absolute',
    right: -5,
    bottom: -3,
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  medalInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 1.5,
  },
  medalRankNum: {
    fontSize: 9.5,
    fontWeight: '900',
  },
  rankText: {
    fontSize: 9.5,
    fontWeight: '800',
  },
  body: {
    flex: 1,
    gap: 3,
  },
  nameLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  name: {
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: -0.2,
    flexShrink: 1,
  },
  topMedalTag: {
    paddingHorizontal: 6.5,
    paddingVertical: 1.5,
    borderRadius: Radius.pill,
  },
  topMedalTagText: {
    fontSize: 9.5,
    fontWeight: '800',
  },
  metaInlineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  metaSubtext: {
    fontSize: 12,
    fontWeight: '500',
    flexShrink: 1,
  },
  metaBadges: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
    marginTop: 2,
  },
  progressTrack: {
    height: 3.5,
    borderRadius: Radius.pill,
    overflow: 'hidden',
    marginTop: 3,
  },
  progressFill: {
    height: '100%',
    borderRadius: Radius.pill,
  },
  rightScoreCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  softPointsPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: Radius.pill,
  },
  softPointsText: {
    fontSize: 13,
    fontWeight: '800',
    letterSpacing: -0.2,
  },
  rowActionBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  rowMetaFoot: {
    fontSize: 11.5,
    fontWeight: '600',
    flexShrink: 1,
  },
  rowActionBtns: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  inlineQuickPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3.5,
    paddingHorizontal: 10,
    paddingVertical: 4.5,
    borderRadius: Radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  inlineQuickPillText: {
    fontSize: 11,
    fontWeight: '800',
  },
  posDrawer: {
    gap: Spacing.two,
    paddingTop: Spacing.two + 2,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  posDrawerLabel: {
    fontSize: 10.5,
    fontWeight: '800',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  posDrawerBtns: {
    flexDirection: 'row',
    gap: Spacing.two,
  },

  /* --- Public Roster, Teachers Strip & Privacy Card --- */
  memberRowCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    padding: 12,
  },
  teacherStripCard: {
    gap: 9,
    padding: 12,
  },
  teacherStripHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  teacherStripTitle: {
    fontSize: 13,
    fontWeight: '800',
  },
  teacherMiniPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: Radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  teacherMiniName: {
    fontSize: 12,
    fontWeight: '700',
    maxWidth: 130,
  },
  privacyCard: {
    borderWidth: 1,
    gap: Spacing.two,
  },
  privacyHead: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  privacyIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  privacyTitle: {
    fontSize: 14,
    fontWeight: '800',
    marginBottom: 2,
  },
  pressedSoft: {
    opacity: 0.72,
  },
});
