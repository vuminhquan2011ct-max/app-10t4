import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { memo, useCallback, useMemo, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';

import { MascotAvatar } from '@/components/assistant/mascot-avatar';
import { ExamCountdownStrip } from '@/components/exam-countdown-strip';
import { LiveRecentPhotosStrip } from '@/components/live-recent-photos-strip';
import { SocialComposerCard } from '@/components/social/social-composer-card';
import {
  SocialFeedPost,
  buildUnifiedSocialFeed,
  type SocialFeedFilter,
} from '@/components/social/social-feed-post';
import { SocialOverviewPanels } from '@/components/social/social-overview-panels';
import {
  SocialPhotoLightbox,
  type LightboxPhotoItem,
} from '@/components/social/social-photo-lightbox';
import { SocialRightRail } from '@/components/social/social-right-rail';
import { SocialStoriesRail } from '@/components/social/social-stories-rail';
import { SocialTopBar } from '@/components/social/social-top-bar';
import { SocialUtilitiesGrid } from '@/components/social/social-utilities-grid';
import { StickerBadge } from '@/components/stickers/sticker-art';
import { StickerCanvas } from '@/components/stickers/sticker-canvas';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DESKTOP_RIGHT_RAIL_BREAKPOINT, Screen } from '@/components/ui/screen';
import { SectionErrorBoundary } from '@/components/ui/section-error-boundary';
import { useToast } from '@/components/ui/toast';
import { MASCOTS, STICKER_MAP } from '@/constants/decor-meta';
import { Radius, Shadow, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { currentSchoolWeekday, relativeDay } from '@/lib/date';
import {
  computeClassHealth,
  getLivePeriodStatus,
  type ClassHealthReport,
  type LivePeriodStatus,
} from '@/lib/intelligence';
import { useAuth } from '@/store/auth-store';
import { useClassStore } from '@/store/class-store';
import { useDecor } from '@/store/decor-store';
import { useSaved } from '@/store/saved-store';
import type { Announcement, ClassTask } from '@/types/models';

type HomeViewTab = 'feed' | 'timetable' | 'analytics' | 'utilities';

const HOME_TABS: { key: HomeViewTab; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { key: 'feed', label: 'Bảng tin', icon: 'newspaper-outline' },
  { key: 'timetable', label: 'Thời khóa biểu', icon: 'calendar-outline' },
  { key: 'analytics', label: 'Thống kê', icon: 'stats-chart-outline' },
  { key: 'utilities', label: 'Tiện ích', icon: 'grid-outline' },
];

const FEED_FILTERS: {
  key: SocialFeedFilter;
  label: string;
  icon?: keyof typeof Ionicons.glyphMap;
}[] = [
  { key: 'all', label: 'Tất cả' },
  { key: 'pinned', label: 'Đã ghim', icon: 'pin-outline' },
  { key: 'announcement', label: 'Thông báo' },
  { key: 'kudos', label: 'Kudos' },
  { key: 'entry', label: 'Điểm' },
  { key: 'poll', label: 'Bình chọn' },
  { key: 'saved', label: 'Đã lưu', icon: 'bookmark-outline' },
];

const INITIAL_FEED_COUNT = 12;

/** Isolated decor-subscribed header so coin/mission ticks never re-render the main Home feed. */
const HomeTopBarWithDecor = memo(function HomeTopBarWithDecor({
  className,
  displayName,
  avatarUrl,
  unreadCount,
  savedCount,
}: {
  className: string;
  displayName: string;
  avatarUrl: string | null;
  unreadCount: number;
  savedCount: number;
}) {
  const { avatarFrame } = useDecor();
  return (
    <SocialTopBar
      className={className}
      displayName={displayName}
      avatarUrl={avatarUrl}
      avatarFrame={avatarFrame}
      unreadCount={unreadCount}
      savedCount={savedCount}
    />
  );
});

/** Renders user's Studio mood pill & pinned hero stickers directly on Home. */
const HomePersonalDecorBar = memo(function HomePersonalDecorBar() {
  const theme = useTheme();
  const { loaded, moodEmoji, moodText, heroStickerIds } = useDecor();

  if (!loaded) return null;
  const cleanMood = moodText.trim();
  const pinnedStickers = heroStickerIds
    .map((id) => STICKER_MAP[id])
    .filter((s): s is NonNullable<typeof s> => Boolean(s))
    .slice(0, 4);

  if (!cleanMood && pinnedStickers.length === 0) return null;

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.decorStripRow}>
      {cleanMood ? (
        <Pressable
          onPress={() => router.push('/studio' as never)}
          accessibilityRole="button"
          accessibilityLabel={`Trạng thái cá nhân: ${cleanMood}`}
          style={({ pressed }) => [
            styles.moodPill,
            { backgroundColor: theme.card, borderColor: theme.border },
            pressed && styles.pressed,
          ]}>
          <Text style={styles.moodEmoji}>{moodEmoji || '✨'}</Text>
          <Text style={[styles.moodText, { color: theme.text }]} numberOfLines={1}>
            {cleanMood}
          </Text>
          <Ionicons name="color-wand-outline" size={12} color={theme.accent} />
        </Pressable>
      ) : null}

      {pinnedStickers.map((stk) => (
        <Pressable
          key={stk.id}
          onPress={() => router.push('/studio' as never)}
          accessibilityRole="button"
          accessibilityLabel={`Sticker đã ghim: ${stk.label}`}
          style={({ pressed }) => [
            styles.heroStickerPill,
            { backgroundColor: theme.accentSoft, borderColor: `${theme.accent}35` },
            pressed && styles.pressed,
          ]}>
          <StickerBadge id={stk.id} size={20} showRibbon={false} />
          <Text style={[styles.heroStickerLabel, { color: theme.accentText }]} numberOfLines={1}>
            {stk.label}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );
});

/** Isolated stories rail wrapper reading decor coins/missions without forcing Dashboard re-renders. */
const HomeStoriesRailWithDecor = memo(function HomeStoriesRailWithDecor({
  livePeriod,
  announcements,
  tasks,
  doneTaskIds,
  weeklySpeeches,
  attendanceBadge,
  health,
  seatBadge,
  savedCount,
}: {
  livePeriod: LivePeriodStatus;
  announcements: Announcement[];
  tasks: ClassTask[];
  doneTaskIds: Record<string, boolean>;
  weeklySpeeches: number;
  attendanceBadge: string;
  health: ClassHealthReport;
  seatBadge: string;
  savedCount: number;
}) {
  const { coins, claimableMissionCount, canClaimLoginReward } = useDecor();
  return (
    <SocialStoriesRail
      livePeriod={livePeriod}
      announcements={announcements}
      tasks={tasks}
      doneTaskIds={doneTaskIds}
      weeklySpeeches={weeklySpeeches}
      attendanceBadge={attendanceBadge}
      health={health}
      seatBadge={seatBadge}
      coins={coins}
      claimableMissionCount={claimableMissionCount}
      canClaimLoginReward={canClaimLoginReward}
      savedCount={savedCount}
    />
  );
});

/** Isolated guided tour prompt card. */
const HomeTourCard = memo(function HomeTourCard() {
  const theme = useTheme();
  const { loaded, tourCompleted, tourDismissed, mascotId, startTour, dismissTourPrompt } =
    useDecor();
  if (!loaded || tourCompleted || tourDismissed) return null;
  const activeMascot = MASCOTS[mascotId] ?? MASCOTS.foxy;

  return (
    <Card style={styles.tourCard}>
      <View style={styles.tourRow}>
        <MascotAvatar mascotId={mascotId} size={46} mood="waving" />
        <View style={styles.flex}>
          <Text style={[styles.tourEyebrow, { color: theme.accentText }]}>
            {`${activeMascot.name.toUpperCase()} · HƯỚNG DẪN NHANH`}
          </Text>
          <Text style={[styles.tourTitle, { color: theme.text }]}>
            Khám phá ứng dụng 10T4 trong 30 giây
          </Text>
        </View>
      </View>
      <View style={styles.tourBtns}>
        <Button
          label="Bắt đầu Tour 7 bước"
          size="sm"
          icon="compass-outline"
          style={styles.flex}
          onPress={() => startTour()}
        />
        <Button label="Để sau" size="sm" variant="ghost" onPress={dismissTourPrompt} />
      </View>
    </Card>
  );
});

/** Shows pinned Creative Sticker Canvas on Home Feed when `pinBoardToHome` is enabled. */
const HomePinnedStickerBoard = memo(function HomePinnedStickerBoard() {
  const theme = useTheme();
  const { loaded, pinBoardToHome, canvasItems, canvasBackdrop } = useDecor();
  if (!loaded || !pinBoardToHome || canvasItems.length === 0) return null;

  return (
    <Card style={styles.pinnedBoardCard}>
      <View style={styles.pinnedBoardHead}>
        <View style={styles.pinnedBoardTitleRow}>
          <Ionicons name="sparkles" size={14} color={theme.purple} />
          <Text style={[styles.pinnedBoardTitle, { color: theme.text }]}>
            Bảng Sticker đã ghim
          </Text>
        </View>
        <Pressable
          onPress={() => router.push('/creative' as never)}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel="Mở Góc Sticker sáng tạo">
          <Text style={[styles.livePeriodLink, { color: theme.accentText }]}>Chỉnh sửa →</Text>
        </Pressable>
      </View>
      <Pressable
        onPress={() => router.push('/creative' as never)}
        accessibilityRole="button"
        accessibilityLabel="Xem bảng sticker cá nhân"
        style={({ pressed }) => [styles.pinnedBoardCanvasWrap, pressed && styles.pressed]}>
        <StickerCanvas
          backdrop={canvasBackdrop}
          items={canvasItems}
          height={148}
          interactive={false}
        />
      </Pressable>
    </Card>
  );
});

export default function DashboardScreen() {
  const auth = useAuth();
  const store = useClassStore();
  const {
    pullNow,
    classInfo,
    students,
    classRosterPublic,
    entries,
    totals,
    ranking,
    registeredMembers,
    memberRole,
    isTeacher,
    canViewAll,
    isSubjectTeacher,
    subjectName,
    canEditClass,
    isOfficer,
    officerPositionLabel,
    officerPositionsList,
    canAssignPositions,
    canManageDuty,
    canRecordStudy,
    canRecordStudyClassWide,
    canRecordBonus,
    canRecordViolation,
    canManageTasksAndEvents,
    canPostAnnouncements,
    canSubmit,
    currentStudent,
    classStreak,
    groupStats,
    categoryStats,
    weeklyActivity,
    upcomingBirthdays,
    attendance,
    announcements,
    unreadAnnouncementsCount,
    fundTransactions,
    fundPaid,
    fundSummary,
    polls,
    tasks,
    doneTaskIds,
    dutyRoster,
    todayDutyGroup,
    kudos,
    resources,
    schedule,
    seating,
    voterKey,
    getStudent,
    statsOfStudent,
    attendanceStatsOfStudent,
    seatOfStudent,
    kudosOfStudent,
    getStudyParticipationReport,
    likeAnnouncement,
    toggleAnnouncementAcknowledge,
    clapKudos,
    votePoll,
  } = store;

  const theme = useTheme();
  const { showToast } = useToast();
  const { count: savedCount, isSaved } = useSaved();
  const { width } = useWindowDimensions();

  const [homeTab, setHomeTab] = useState<HomeViewTab>('feed');
  const [feedFilter, setFeedFilter] = useState<SocialFeedFilter>('all');
  const [visibleCount, setVisibleCount] = useState(INITIAL_FEED_COUNT);
  const [mountTimeMs, setMountTimeMs] = useState(() => Date.now());
  const [lightboxPhoto, setLightboxPhoto] = useState<LightboxPhotoItem | null>(null);

  const hasDesktopRightRail =
    Platform.OS === 'web' && width >= DESKTOP_RIGHT_RAIL_BREAKPOINT;
  const isCompactTabs = width < 480;

  const health = useMemo(
    () =>
      computeClassHealth({
        classInfo,
        students,
        entries,
        ranking,
        totals,
        classStreak,
        groupStats,
        upcomingBirthdays,
        attendance,
        announcements,
        fundTransactions,
        fundPaid,
        fundSummary,
        schedule,
        dutyRoster,
        todayDutyGroup,
        polls,
        tasks,
        doneTaskIds,
        kudos,
        resources,
        voterKey,
        statsOfStudent,
        attendanceStatsOfStudent,
        seatOfStudent,
        kudosOfStudent,
        getStudyParticipationReport,
      }),
    [
      classInfo,
      students,
      entries,
      ranking,
      totals,
      classStreak,
      groupStats,
      upcomingBirthdays,
      attendance,
      announcements,
      fundTransactions,
      fundPaid,
      fundSummary,
      schedule,
      dutyRoster,
      todayDutyGroup,
      polls,
      tasks,
      doneTaskIds,
      kudos,
      resources,
      voterKey,
      statsOfStudent,
      attendanceStatsOfStudent,
      seatOfStudent,
      kudosOfStudent,
      getStudyParticipationReport,
    ],
  );
  const livePeriod = useMemo(() => getLivePeriodStatus(schedule), [schedule]);
  const studyReport = getStudyParticipationReport();

  const todayLessonsCount = useMemo(() => {
    const weekday = currentSchoolWeekday();
    return schedule.filter((s) => s.day === weekday).length;
  }, [schedule]);

  const nextUpcomingTask = useMemo(() => {
    const incomplete = tasks.filter((t) => !doneTaskIds[t.id]);
    if (incomplete.length === 0) return null;
    return [...incomplete].sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999'))[0];
  }, [tasks, doneTaskIds]);

  const isClassBlankSlate =
    announcements.length === 0 &&
    entries.length === 0 &&
    polls.length === 0 &&
    kudos.length === 0;

  const displayName =
    auth.profile?.displayName?.trim() ||
    (memberRole === 'teacher'
      ? classInfo.teacherName
      : isSubjectTeacher
        ? `GV Bộ môn ${subjectName ?? ''}`.trim()
        : currentStudent
          ? currentStudent.name
          : 'Học sinh');

  const myStats = currentStudent ? statsOfStudent(currentStudent.id) : null;
  const myAtt = currentStudent ? attendanceStatsOfStudent(currentStudent.id) : null;
  const mySeat = currentStudent ? seatOfStudent(currentStudent.id) : null;
  const myKudosCount = currentStudent ? kudosOfStudent(currentStudent.id).length : 0;

  const studentNameById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const item of classRosterPublic) {
      map[item.id] = item.name;
    }
    for (const s of students) {
      map[s.id] = s.name;
    }
    return map;
  }, [classRosterPublic, students]);

  const savedFilterLookup = feedFilter === 'saved' ? isSaved : undefined;
  const feedItems = useMemo(
    () =>
      buildUnifiedSocialFeed({
        announcements,
        polls,
        kudos,
        entries,
        filter: feedFilter,
        isSaved: savedFilterLookup,
      }),
    [announcements, polls, kudos, entries, feedFilter, savedFilterLookup],
  );

  const visibleFeedItems = useMemo(
    () => feedItems.slice(0, visibleCount),
    [feedItems, visibleCount],
  );

  const pinnedAnnouncement = useMemo(
    () => announcements.find((a) => a.pinned) ?? null,
    [announcements],
  );

  const attendanceBadge = useMemo(() => {
    if (canViewAll) {
      const raw = health.pillars[0]?.metric;
      return raw && raw !== 'Chưa chấm' ? raw : 'Chấm';
    }
    const pct = myAtt?.diligenceScore ?? myAtt?.rate;
    return pct !== null && pct !== undefined ? `${pct}%` : 'Xem';
  }, [canViewAll, health.pillars, myAtt?.diligenceScore, myAtt?.rate]);

  const seatBadge = useMemo(() => {
    if (mySeat?.label) return mySeat.label;
    const count = Object.keys(seating.seats ?? {}).length;
    return count > 0 ? `${count} chỗ` : 'Sơ đồ';
  }, [mySeat?.label, seating.seats]);

  const isCloudNoticeActive = auth.isCloudSyncEnabled || auth.isCloudActive;
  const handleRefresh = useCallback(async () => {
    await pullNow();
    setMountTimeMs(Date.now());
    if (isCloudNoticeActive) {
      showToast('Đã đồng bộ dữ liệu mới nhất!', 'info');
    }
  }, [pullNow, isCloudNoticeActive, showToast]);

  const handleLikeAnnouncement = useCallback(
    (id: string) => {
      void likeAnnouncement(id);
    },
    [likeAnnouncement],
  );

  const handleClapKudos = useCallback(
    (id: string) => {
      void clapKudos(id);
    },
    [clapKudos],
  );

  const handleVotePoll = useCallback(
    (pollId: string, optionId: string) => {
      void votePoll(pollId, optionId);
    },
    [votePoll],
  );

  const handleSelectFilter = useCallback((next: SocialFeedFilter) => {
    setFeedFilter(next);
    setVisibleCount(INITIAL_FEED_COUNT);
  }, []);

  const handleOpenPhoto = useCallback((photo: LightboxPhotoItem) => {
    setLightboxPhoto(photo);
  }, []);

  const handleClosePhoto = useCallback(() => {
    setLightboxPhoto(null);
  }, []);

  const handleOpenAnalyticsTab = useCallback(() => {
    setHomeTab('analytics');
  }, []);

  const desktopRightRail = useMemo(
    () =>
      hasDesktopRightRail ? (
        <SocialRightRail
          className={classInfo.name}
          ranking={ranking}
          canViewAll={canViewAll}
          currentStudentId={currentStudent?.id ?? null}
          isSubjectTeacher={isSubjectTeacher}
          livePeriod={livePeriod}
          todayDutyGroup={todayDutyGroup}
          myPoints={myStats?.points ?? null}
          mySpeeches={myStats?.studySpeeches ?? null}
          onOpenAnalyticsTab={handleOpenAnalyticsTab}
        />
      ) : undefined,
    [
      hasDesktopRightRail,
      classInfo.name,
      ranking,
      canViewAll,
      currentStudent?.id,
      isSubjectTeacher,
      livePeriod,
      todayDutyGroup,
      myStats?.points,
      myStats?.studySpeeches,
      handleOpenAnalyticsTab,
    ],
  );

  const primaryCreateRoute = canPostAnnouncements ? '/announcements' : '/entry-form';

  const renderHomeTabs = () => {
    const tabButtons = HOME_TABS.map((tab) => {
      const active = homeTab === tab.key;
      return (
        <Pressable
          key={tab.key}
          onPress={() => setHomeTab(tab.key)}
          accessibilityRole="tab"
          accessibilityState={{ selected: active }}
          style={({ pressed }) => [
            styles.segmentBtn,
            !isCompactTabs && styles.segmentBtnFluid,
            active && {
              backgroundColor: theme.accentSoft,
              borderColor: theme.accent,
              borderWidth: StyleSheet.hairlineWidth,
            },
            pressed && styles.pressed,
          ]}>
          <Ionicons
            name={tab.icon}
            size={15}
            color={active ? theme.accent : theme.textMuted}
          />
          <Text
            style={[
              styles.segmentLabel,
              { color: active ? theme.accentText : theme.textSecondary },
            ]}
            numberOfLines={1}>
            {tab.label}
          </Text>
        </Pressable>
      );
    });

    if (isCompactTabs) {
      return (
        <View
          style={[
            styles.segmentedBar,
            Shadow.card,
            { backgroundColor: theme.card, borderColor: theme.border },
          ]}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.segmentedScrollRow}>
            {tabButtons}
          </ScrollView>
        </View>
      );
    }

    return (
      <View
        style={[
          styles.segmentedBar,
          Shadow.card,
          { backgroundColor: theme.card, borderColor: theme.border },
        ]}>
        {tabButtons}
      </View>
    );
  };

  return (
    <Screen onRefresh={handleRefresh} rightRail={desktopRightRail}>
      {/* 1. Crisp Social Header Bar (with built-in search trigger) */}
      <HomeTopBarWithDecor
        className={classInfo.name}
        displayName={displayName}
        avatarUrl={auth.profile?.avatarUrl ?? null}
        unreadCount={unreadAnnouncementsCount + (isTeacher ? auth.pendingMembersCount : 0)}
        savedCount={savedCount}
      />

      {/* 1B. Personal Studio Mood & Pinned Hero Stickers */}
      <HomePersonalDecorBar />

      {/* 2. Vibrant Facebook / Instagram Visual Story Cards */}
      <HomeStoriesRailWithDecor
        livePeriod={livePeriod}
        announcements={announcements}
        tasks={tasks}
        doneTaskIds={doneTaskIds}
        weeklySpeeches={studyReport.weekly.totalSpeeches}
        attendanceBadge={attendanceBadge}
        health={health}
        seatBadge={seatBadge}
        savedCount={savedCount}
      />

      {/* 3. Facebook-Style Quick Social Composer */}
      <SocialComposerCard
        displayName={displayName}
        avatarUrl={auth.profile?.avatarUrl ?? null}
        className={classInfo.name}
        canPostAnnouncements={canPostAnnouncements}
        canSubmit={canSubmit}
        canRecordBonus={canRecordBonus}
        isSubjectTeacher={isSubjectTeacher}
      />

      {/* 4. 4-Tab Social View Switcher (Bảng tin · Thời khóa biểu · Thống kê · Tiện ích) */}
      {renderHomeTabs()}

      {/* 5A. Tab 1 — Instant Above-the-Fold Pure Social Feed (`Bảng tin`) */}
      {homeTab === 'feed' ? (
        <View style={styles.feedStack}>
          {/* Smart Morning Agenda Card — "Hôm nay của 10T4" */}
          <Card style={styles.agendaCard}>
            <View style={styles.agendaHeader}>
              <View style={styles.agendaTitleRow}>
                <View style={[styles.agendaDot, { backgroundColor: livePeriod.state === 'live' ? theme.success : theme.accent }]} />
                <Text style={[styles.agendaTitle, { color: theme.text }]}>
                  {`Hôm nay của ${classInfo.name.trim() || '10T4'}`}
                </Text>
              </View>
              <Pressable
                onPress={() => setHomeTab('timetable')}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="Mở tab Thời khóa biểu">
                <Text style={[styles.livePeriodLink, { color: theme.accentText }]}>Xem TKB →</Text>
              </Pressable>
            </View>

            <View style={styles.agendaGrid}>
              <Pressable
                onPress={() => router.push('/schedule' as never)}
                accessibilityRole="button"
                accessibilityLabel={`Lịch học hôm nay: ${livePeriod.title}`}
                style={({ pressed }) => [
                  styles.agendaItem,
                  { backgroundColor: theme.backgroundElement },
                  pressed && styles.pressed,
                ]}>
                <View style={[styles.agendaItemIcon, { backgroundColor: theme.accentSoft }]}>
                  <Ionicons name="book-outline" size={14} color={theme.accent} />
                </View>
                <View style={styles.flex}>
                  <Text style={[styles.agendaItemLabel, { color: theme.textMuted }]} numberOfLines={1}>
                    {todayLessonsCount > 0 ? `${livePeriod.badge} · ${todayLessonsCount} tiết` : livePeriod.badge}
                  </Text>
                  <Text style={[styles.agendaItemValue, { color: theme.text }]} numberOfLines={1}>
                    {livePeriod.title}
                  </Text>
                </View>
              </Pressable>

              <Pressable
                onPress={() => router.push('/attendance' as never)}
                accessibilityRole="button"
                accessibilityLabel={`Trực nhật hôm nay: ${todayDutyGroup}`}
                style={({ pressed }) => [
                  styles.agendaItem,
                  { backgroundColor: theme.backgroundElement },
                  pressed && styles.pressed,
                ]}>
                <View style={[styles.agendaItemIcon, { backgroundColor: theme.warningSoft }]}>
                  <Ionicons name="sparkles-outline" size={14} color={theme.warning} />
                </View>
                <View style={styles.flex}>
                  <Text style={[styles.agendaItemLabel, { color: theme.textMuted }]} numberOfLines={1}>
                    Trực nhật hôm nay
                  </Text>
                  <Text style={[styles.agendaItemValue, { color: theme.text }]} numberOfLines={1}>
                    {todayDutyGroup}
                  </Text>
                </View>
              </Pressable>

              <Pressable
                onPress={() => router.push('/tasks' as never)}
                accessibilityRole="button"
                accessibilityLabel={
                  nextUpcomingTask
                    ? `Deadline gần nhất: ${nextUpcomingTask.title}`
                    : 'Mở bảng Nhiệm vụ và Deadline'
                }
                style={({ pressed }) => [
                  styles.agendaItem,
                  { backgroundColor: theme.backgroundElement },
                  pressed && styles.pressed,
                ]}>
                <View
                  style={[
                    styles.agendaItemIcon,
                    { backgroundColor: nextUpcomingTask ? theme.dangerSoft : theme.successSoft },
                  ]}>
                  <Ionicons
                    name={nextUpcomingTask ? 'alarm-outline' : 'checkmark-circle-outline'}
                    size={14}
                    color={nextUpcomingTask ? theme.danger : theme.success}
                  />
                </View>
                <View style={styles.flex}>
                  <Text style={[styles.agendaItemLabel, { color: theme.textMuted }]} numberOfLines={1}>
                    {nextUpcomingTask ? `Deadline · ${relativeDay(nextUpcomingTask.dueDate)}` : 'Nhiệm vụ'}
                  </Text>
                  <Text style={[styles.agendaItemValue, { color: theme.text }]} numberOfLines={1}>
                    {nextUpcomingTask ? nextUpcomingTask.title : 'Chưa có hạn gấp'}
                  </Text>
                </View>
              </Pressable>
            </View>
          </Card>

          {/* Pinned Creative Sticker Canvas on Home when enabled */}
          <HomePinnedStickerBoard />

          {/* Priority Alert Strips */}
          {isTeacher && auth.pendingMembersCount > 0 ? (
            <Pressable
              onPress={() => router.push('/members' as never)}
              style={({ pressed }) => [
                styles.alertStrip,
                { backgroundColor: theme.dangerSoft, borderColor: theme.border },
                pressed && styles.pressed,
              ]}>
              <Ionicons name="shield-checkmark-outline" size={16} color={theme.danger} />
              <Text style={[styles.alertText, { color: theme.text }]} numberOfLines={1}>
                {`${auth.pendingMembersCount} thành viên đang chờ duyệt vào lớp`}
              </Text>
              <Ionicons name="chevron-forward" size={15} color={theme.danger} />
            </Pressable>
          ) : null}

          {canEditClass && totals.pending > 0 ? (
            <Pressable
              onPress={() => router.push('/feed' as never)}
              style={({ pressed }) => [
                styles.alertStrip,
                { backgroundColor: theme.warningSoft, borderColor: theme.border },
                pressed && styles.pressed,
              ]}>
              <Ionicons name="time-outline" size={16} color={theme.warning} />
              <Text style={[styles.alertText, { color: theme.text }]} numberOfLines={1}>
                {`${totals.pending} mục thành tích đang chờ duyệt`}
              </Text>
              <Ionicons name="chevron-forward" size={15} color={theme.warning} />
            </Pressable>
          ) : null}

          {pinnedAnnouncement ? (
            <Pressable
              onPress={() => router.push('/announcements' as never)}
              style={({ pressed }) => [
                styles.alertStrip,
                { backgroundColor: theme.accentSoft, borderColor: theme.border },
                pressed && styles.pressed,
              ]}>
              <Ionicons name="pin" size={15} color={theme.accent} />
              <Text style={[styles.alertText, { color: theme.accentText }]} numberOfLines={1}>
                {`Ghim: ${pinnedAnnouncement.title}`}
              </Text>
              <Ionicons name="chevron-forward" size={15} color={theme.accentText} />
            </Pressable>
          ) : null}

          {/* First-Time Mascot Guided Tour Card */}
          <HomeTourCard />

          {/* Enhanced Horizontal Feed Filter Strip */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.filterRow}>
            {FEED_FILTERS.map((f) => {
              const active = feedFilter === f.key;
              const isSavedChip = f.key === 'saved';
              const chipIcon =
                isSavedChip && active
                  ? 'bookmark'
                  : f.key === 'pinned' && active
                    ? 'pin'
                    : f.icon;

              return (
                <Pressable
                  key={f.key}
                  onPress={() => handleSelectFilter(f.key)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  style={({ pressed }) => [
                    styles.filterPill,
                    {
                      backgroundColor: active ? theme.accent : theme.card,
                      borderColor: active ? theme.accent : theme.border,
                    },
                    pressed && styles.pressed,
                  ]}>
                  {chipIcon ? (
                    <Ionicons
                      name={chipIcon}
                      size={13}
                      color={active ? theme.accentOnFill : theme.textMuted}
                    />
                  ) : null}
                  <Text
                    style={[
                      styles.filterText,
                      { color: active ? theme.accentOnFill : theme.textSecondary },
                    ]}>
                    {f.label}
                  </Text>
                  {isSavedChip && savedCount > 0 ? (
                    <View
                      style={[
                        styles.filterCountPill,
                        {
                          backgroundColor: active
                            ? 'rgba(255, 255, 255, 0.22)'
                            : theme.backgroundElement,
                        },
                      ]}>
                      <Text
                        style={[
                          styles.filterCountText,
                          { color: active ? theme.accentOnFill : theme.textSecondary },
                        ]}>
                        {savedCount > 99 ? '99+' : String(savedCount)}
                      </Text>
                    </View>
                  ) : null}
                </Pressable>
              );
            })}
          </ScrollView>

          {/* 1-Tap Personal Archive Banner when filtering by Đã lưu */}
          {feedFilter === 'saved' ? (
            <Pressable
              onPress={() => router.push('/saved' as never)}
              accessibilityRole="button"
              accessibilityLabel="Mở toàn bộ Kho Lưu Trữ"
              style={({ pressed }) => [
                styles.savedVaultBanner,
                { backgroundColor: theme.accentSoft, borderColor: theme.accent },
                pressed && styles.pressed,
              ]}>
              <View style={[styles.savedVaultIcon, { backgroundColor: theme.accent }]}>
                <Ionicons name="bookmark" size={14} color={theme.accentOnFill} />
              </View>
              <View style={styles.flex}>
                <Text
                  style={[styles.savedVaultTitle, { color: theme.accentText }]}
                  numberOfLines={1}>
                  Mở toàn bộ Kho Lưu Trữ →
                </Text>
                <Text
                  style={[styles.savedVaultSub, { color: theme.textSecondary }]}
                  numberOfLines={1}>
                  {savedCount > 0
                    ? `${savedCount} mục đã lưu gồm thông báo, ảnh Drive & tài liệu`
                    : 'Xem tất cả thông báo, ảnh Drive & tài liệu đã đánh dấu'}
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={theme.accentText} />
            </Pressable>
          ) : null}

          {/* Unified Chronological Social Stream */}
          {visibleFeedItems.length === 0 ? (
            feedFilter === 'all' && isClassBlankSlate ? (
              <Card style={styles.starterCard}>
                <View style={styles.starterHeader}>
                  <View style={[styles.starterIconBox, { backgroundColor: theme.accentSoft }]}>
                    <Ionicons name="rocket-outline" size={22} color={theme.accent} />
                  </View>
                  <View style={styles.flex}>
                    <Text style={[styles.starterEyebrow, { color: theme.accentText }]}>
                      {`KHỞI ĐỘNG KHÔNG GIAN LỚP ${classInfo.name.toUpperCase()}`}
                    </Text>
                    <Text style={[styles.starterTitle, { color: theme.text }]}>
                      Chào mừng đến bảng tin mới tinh của lớp!
                    </Text>
                  </View>
                </View>
                <Text style={[styles.starterSub, { color: theme.textSecondary }]}>
                  {canPostAnnouncements
                    ? 'Chỉ cần 1 chạm để bắt đầu nhịp hoạt động cho cả lớp — thẻ này sẽ tự ẩn khi có bài viết đầu tiên:'
                    : 'Cùng bạn bè làm sôi động không gian lớp học ngay hôm nay:'}
                </Text>

                <View style={styles.starterList}>
                  {(canPostAnnouncements
                    ? [
                        {
                          key: 'ann',
                          step: '1',
                          title: 'Đăng thông báo chào mừng đầu tuần',
                          sub: 'Ghim dặn dò, lịch kiểm tra hoặc ảnh lên bảng tin',
                          icon: 'megaphone-outline' as const,
                          color: 'accent' as const,
                          soft: 'accentSoft' as const,
                          route: '/announcements',
                        },
                        {
                          key: 'att',
                          step: '2',
                          title: 'Điểm danh & kiểm tra lịch trực nhật',
                          sub: 'Bấm 1 chạm để chấm chuyên cần cho cả lớp',
                          icon: 'checkbox-outline' as const,
                          color: 'success' as const,
                          soft: 'successSoft' as const,
                          route: '/attendance',
                        },
                        {
                          key: 'poll',
                          step: '3',
                          title: 'Mở cuộc bình chọn đầu tiên',
                          sub: 'Khảo sát ý kiến lớp nhanh, ẩn danh & minh bạch',
                          icon: 'bar-chart-outline' as const,
                          color: 'purple' as const,
                          soft: 'purpleSoft' as const,
                          route: '/polls',
                        },
                      ]
                    : [
                        {
                          key: 'kudos',
                          step: '1',
                          title: 'Gửi thiệp Kudos đầu tiên cho bạn cùng lớp',
                          sub: 'Lan tỏa lời cảm ơn và năng lượng tích cực',
                          icon: 'heart-outline' as const,
                          color: 'danger' as const,
                          soft: 'dangerSoft' as const,
                          route: '/kudos',
                        },
                        {
                          key: 'gallery',
                          step: '2',
                          title: 'Tải ảnh kỷ niệm hoặc tài liệu lên Drive lớp',
                          sub: 'Lưu trữ chung trong thư mục K8T4_app',
                          icon: 'images-outline' as const,
                          color: 'purple' as const,
                          soft: 'purpleSoft' as const,
                          route: '/gallery',
                        },
                        {
                          key: 'studio',
                          step: '3',
                          title: 'Trang trí trạng thái & khung Avatar của riêng bạn',
                          sub: 'Chọn màu chủ đề, tâm trạng và sticker yêu thích',
                          icon: 'color-wand-outline' as const,
                          color: 'accent' as const,
                          soft: 'accentSoft' as const,
                          route: '/studio',
                        },
                      ]
                  ).map((step) => (
                    <Pressable
                      key={step.key}
                      onPress={() => router.push(step.route as never)}
                      accessibilityRole="button"
                      accessibilityLabel={step.title}
                      style={({ pressed }) => [
                        styles.starterStep,
                        { backgroundColor: theme.backgroundElement },
                        pressed && styles.pressed,
                      ]}>
                      <View style={[styles.starterStepBadge, { backgroundColor: theme[step.soft] }]}>
                        <Ionicons name={step.icon} size={16} color={theme[step.color]} />
                      </View>
                      <View style={styles.flex}>
                        <Text style={[styles.starterStepTitle, { color: theme.text }]}>
                          {step.title}
                        </Text>
                        <Text style={[styles.starterStepSub, { color: theme.textMuted }]}>
                          {step.sub}
                        </Text>
                      </View>
                      <Ionicons name="chevron-forward" size={16} color={theme.textMuted} />
                    </Pressable>
                  ))}
                </View>
              </Card>
            ) : (
              <Card style={styles.emptyCard}>
                <View style={[styles.emptyIcon, { backgroundColor: theme.backgroundElement }]}>
                  <Ionicons
                    name={
                      feedFilter === 'saved'
                        ? 'bookmark-outline'
                        : feedFilter === 'pinned'
                          ? 'pin-outline'
                          : 'chatbubbles-outline'
                    }
                    size={26}
                    color={theme.textMuted}
                  />
                </View>
                <Text style={[styles.emptyTitle, { color: theme.text }]}>
                  {feedFilter === 'saved'
                    ? 'Chưa có bài viết bảng tin nào được lưu'
                    : feedFilter === 'pinned'
                      ? 'Chưa có thông báo nào được ghim'
                      : feedFilter === 'all'
                        ? `Bảng tin lớp ${classInfo.name} đang yên tĩnh`
                        : 'Chưa có bài viết thuộc mục này'}
                </Text>
                <Text style={[styles.emptySub, { color: theme.textSecondary }]}>
                  {feedFilter === 'saved'
                    ? 'Nhấn nút Lưu ở cuối mỗi bài viết để lưu nhanh vào Kho Lưu Trữ cá nhân.'
                    : feedFilter === 'all'
                      ? 'Hãy mở màn bằng một thông báo mới, lời khen Kudos hoặc ghi nhận điểm thi đua.'
                      : 'Thử chuyển về Tất cả hoặc đăng nội dung mới cho cả lớp nhé.'}
                </Text>
                <View style={styles.emptyBtns}>
                  {feedFilter === 'saved' ? (
                    <Button
                      label="Mở toàn bộ Kho Lưu Trữ →"
                      size="sm"
                      icon="bookmark-outline"
                      onPress={() => router.push('/saved' as never)}
                    />
                  ) : null}
                  {feedFilter !== 'all' ? (
                    <Button
                      label="Xem tất cả"
                      size="sm"
                      variant="soft"
                      onPress={() => handleSelectFilter('all')}
                    />
                  ) : null}
                  {feedFilter !== 'saved' ? (
                    <>
                      <Button
                        label={canPostAnnouncements ? 'Đăng thông báo' : 'Ghi nhận hoạt động'}
                        size="sm"
                        icon={canPostAnnouncements ? 'megaphone-outline' : 'add-circle-outline'}
                        onPress={() => router.push(primaryCreateRoute as never)}
                      />
                      <Button
                        label="Gửi Kudos"
                        size="sm"
                        variant="soft"
                        icon="heart-outline"
                        onPress={() => router.push('/kudos' as never)}
                      />
                    </>
                  ) : null}
                </View>
              </Card>
            )
          ) : (
            <>
              {visibleFeedItems.map((item) => (
                <SocialFeedPost
                  key={item.id}
                  item={item}
                  nowMs={mountTimeMs}
                  voterKey={voterKey}
                  canViewAll={canViewAll}
                  currentStudentId={currentStudent?.id ?? null}
                  bookmarked={isSaved(item.kind, item.data.id)}
                  getStudent={getStudent}
                  studentNameById={studentNameById}
                  onLikeAnnouncement={handleLikeAnnouncement}
                  onAcknowledgeAnnouncement={toggleAnnouncementAcknowledge}
                  onClapKudos={handleClapKudos}
                  onVotePoll={handleVotePoll}
                  onOpenPhoto={handleOpenPhoto}
                />
              ))}

              {feedItems.length > visibleCount ? (
                <Pressable
                  onPress={() => setVisibleCount((prev) => prev + 10)}
                  style={({ pressed }) => [
                    styles.loadMoreBtn,
                    { backgroundColor: theme.card, borderColor: theme.border },
                    pressed && styles.pressed,
                  ]}>
                  <Text style={[styles.loadMoreText, { color: theme.accentText }]}>
                    {`Xem thêm (${feedItems.length - visibleCount} bài nữa)`}
                  </Text>
                </Pressable>
              ) : null}
            </>
          )}
        </View>
      ) : null}

      {/* 5B. Tab 2 — Dedicated Timetable & Exam Hub (`Thời khóa biểu`) */}
      {homeTab === 'timetable' ? (
        <View style={styles.feedStack}>
          {/* Live Period Highlight Card */}
          <Card style={styles.livePeriodCard}>
            <View style={styles.livePeriodHeader}>
              <View style={[styles.livePeriodBadge, { backgroundColor: theme.accentSoft }]}>
                <Ionicons
                  name={livePeriod.state === 'live' ? 'radio' : 'time-outline'}
                  size={13}
                  color={livePeriod.state === 'live' ? theme.success : theme.accent}
                />
                <Text
                  style={[
                    styles.livePeriodBadgeText,
                    { color: livePeriod.state === 'live' ? theme.success : theme.accentText },
                  ]}>
                  {livePeriod.badge}
                </Text>
              </View>
              <Pressable
                onPress={() => router.push('/schedule' as never)}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="Mở thời khóa biểu chi tiết">
                <Text style={[styles.livePeriodLink, { color: theme.accentText }]}>
                  Chi tiết tiết học →
                </Text>
              </Pressable>
            </View>
            <Text style={[styles.livePeriodTitle, { color: theme.text }]}>
              {livePeriod.title}
            </Text>
            <Text style={[styles.livePeriodSub, { color: theme.textSecondary }]}>
              {livePeriod.subtitle}
            </Text>
          </Card>

          {/* Upcoming Exam Countdown Strip */}
          <SectionErrorBoundary compact title="Lịch kiểm tra sắp tới">
            <ExamCountdownStrip />
          </SectionErrorBoundary>

          {/* Official Timetable Photo Board */}
          <SectionErrorBoundary compact title="Bảng Thời Khóa Biểu">
            <LiveRecentPhotosStrip />
          </SectionErrorBoundary>

          {/* Direct Shortcuts to /schedule & /gallery */}
          <View style={styles.timetableShortcutsRow}>
            <Pressable
              onPress={() => router.push('/schedule' as never)}
              accessibilityRole="button"
              accessibilityLabel="Mở Thời khóa biểu chi tiết"
              style={({ pressed }) => [
                styles.shortcutCard,
                Shadow.card,
                { backgroundColor: theme.card, borderColor: theme.border },
                pressed && styles.pressed,
              ]}>
              <View style={[styles.shortcutIcon, { backgroundColor: theme.accentSoft }]}>
                <Ionicons name="calendar" size={18} color={theme.accent} />
              </View>
              <View style={styles.flex}>
                <Text style={[styles.shortcutTitle, { color: theme.text }]} numberOfLines={1}>
                  Lịch học theo tuần
                </Text>
                <Text style={[styles.shortcutSub, { color: theme.textMuted }]} numberOfLines={1}>
                  Xem từng tiết & môn học
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={theme.textMuted} />
            </Pressable>

            <Pressable
              onPress={() => router.push('/gallery' as never)}
              accessibilityRole="button"
              accessibilityLabel="Mở Kho ảnh Drive lớp"
              style={({ pressed }) => [
                styles.shortcutCard,
                Shadow.card,
                { backgroundColor: theme.card, borderColor: theme.border },
                pressed && styles.pressed,
              ]}>
              <View style={[styles.shortcutIcon, { backgroundColor: theme.purpleSoft }]}>
                <Ionicons name="images" size={18} color={theme.purple} />
              </View>
              <View style={styles.flex}>
                <Text style={[styles.shortcutTitle, { color: theme.text }]} numberOfLines={1}>
                  Kho ảnh lớp Drive
                </Text>
                <Text style={[styles.shortcutSub, { color: theme.textMuted }]} numberOfLines={1}>
                  Ảnh hoạt động & kỷ niệm
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={theme.textMuted} />
            </Pressable>
          </View>
        </View>
      ) : null}

      {/* 5C. Tab 3 — Clean Analytics & Leaderboard (`Thống kê`) */}
      {homeTab === 'analytics' ? (
        <SocialOverviewPanels
          classInfo={classInfo}
          students={students}
          totals={totals}
          ranking={ranking}
          registeredMembers={registeredMembers}
          canViewAll={canViewAll}
          isSubjectTeacher={isSubjectTeacher}
          canEditClass={canEditClass}
          isOfficer={isOfficer}
          officerPositionLabel={officerPositionLabel}
          officerPositionsList={officerPositionsList}
          canAssignPositions={canAssignPositions}
          canManageDuty={canManageDuty}
          canRecordStudy={canRecordStudy}
          canRecordStudyClassWide={canRecordStudyClassWide}
          canRecordBonus={canRecordBonus}
          canRecordViolation={canRecordViolation}
          canManageTasksAndEvents={canManageTasksAndEvents}
          canPostAnnouncements={canPostAnnouncements}
          currentStudent={currentStudent}
          myStats={myStats}
          myAtt={myAtt}
          mySeat={mySeat}
          myKudosCount={myKudosCount}
          classStreak={classStreak}
          todayDutyGroup={todayDutyGroup}
          groupStats={groupStats}
          categoryStats={categoryStats}
          weeklyActivity={weeklyActivity}
          upcomingBirthdays={upcomingBirthdays}
          health={health}
          studyReport={studyReport}
          mountTimeMs={mountTimeMs}
        />
      ) : null}

      {/* 5D. Tab 4 — Quick Access Utilities Grid (`Tiện ích`) */}
      {homeTab === 'utilities' ? <SocialUtilitiesGrid canViewAll={canViewAll} /> : null}

      {/* Fullscreen Social Photo Lightbox for Announcement Drive Images */}
      <SocialPhotoLightbox
        photo={lightboxPhoto}
        visible={Boolean(lightboxPhoto)}
        onClose={handleClosePhoto}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  segmentedBar: {
    flexDirection: 'row',
    padding: 4,
    borderRadius: 16,
    borderWidth: 1,
    gap: 4,
  },
  segmentedScrollRow: {
    flexGrow: 1,
    flexDirection: 'row',
    gap: 4,
  },
  segmentBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 8.5,
    paddingHorizontal: 11,
    borderRadius: 12,
    flexShrink: 0,
  },
  segmentBtnFluid: {
    flex: 1,
    paddingHorizontal: 8,
  },
  segmentLabel: {
    fontSize: 12.5,
    fontWeight: '800',
  },
  feedStack: {
    gap: Spacing.two + 4,
  },
  quickTkbStrip: {
    height: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 10,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  quickTkbIcon: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  quickTkbText: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '700',
  },
  quickTkbPill: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: Radius.pill,
    flexShrink: 0,
  },
  quickTkbPillText: {
    fontSize: 11,
    fontWeight: '800',
  },
  alertStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 13,
    paddingVertical: 10,
    borderRadius: Radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  alertText: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '700',
  },
  tourCard: {
    padding: 14,
    gap: 10,
  },
  tourRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  tourEyebrow: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  tourTitle: {
    fontSize: 14.5,
    fontWeight: '800',
    marginTop: 2,
  },
  tourBtns: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  filterRow: {
    gap: 8,
    paddingHorizontal: 1,
  },
  filterPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  filterText: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  filterCountPill: {
    minWidth: 18,
    height: 18,
    paddingHorizontal: 5,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterCountText: {
    fontSize: 10,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  savedVaultBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: Radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  savedVaultIcon: {
    width: 30,
    height: 30,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  savedVaultTitle: {
    fontSize: 13,
    fontWeight: '800',
  },
  savedVaultSub: {
    fontSize: 11.5,
    fontWeight: '600',
    marginTop: 1,
  },
  livePeriodCard: {
    padding: 15,
    gap: 6,
  },
  livePeriodHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  livePeriodBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 3.5,
    borderRadius: Radius.pill,
  },
  livePeriodBadgeText: {
    fontSize: 11,
    fontWeight: '800',
  },
  livePeriodLink: {
    fontSize: 12,
    fontWeight: '800',
  },
  livePeriodTitle: {
    fontSize: 16,
    fontWeight: '800',
    marginTop: 2,
  },
  livePeriodSub: {
    fontSize: 13,
    lineHeight: 19,
  },
  timetableShortcutsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  shortcutCard: {
    flex: 1,
    minWidth: 210,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 13,
    borderRadius: 16,
    borderWidth: 1,
  },
  shortcutIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  shortcutTitle: {
    fontSize: 13.5,
    fontWeight: '800',
  },
  shortcutSub: {
    fontSize: 11.5,
    fontWeight: '600',
    marginTop: 1,
  },
  emptyCard: {
    alignItems: 'center',
    paddingVertical: 28,
    paddingHorizontal: 20,
    gap: 8,
  },
  emptyIcon: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  emptyTitle: {
    fontSize: 15.5,
    fontWeight: '800',
    textAlign: 'center',
  },
  emptySub: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
    maxWidth: 320,
  },
  emptyBtns: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
    marginTop: 6,
  },
  loadMoreBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 11,
    borderRadius: Radius.md,
    borderWidth: 1,
  },
  loadMoreText: {
    fontSize: 13,
    fontWeight: '700',
  },
  pressed: {
    opacity: 0.8,
  },
  decorStripRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 1,
  },
  moodPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: Radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: 260,
  },
  moodEmoji: {
    fontSize: 13.5,
  },
  moodText: {
    fontSize: 12,
    fontWeight: '700',
    flexShrink: 1,
  },
  heroStickerPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: Radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  heroStickerLabel: {
    fontSize: 11.5,
    fontWeight: '800',
  },
  agendaCard: {
    padding: 13,
    gap: 10,
  },
  agendaHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  agendaTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  agendaDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  agendaTitle: {
    fontSize: 13.5,
    fontWeight: '800',
    letterSpacing: -0.2,
  },
  agendaGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  agendaItem: {
    flex: 1,
    minWidth: 155,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderRadius: Radius.md,
  },
  agendaItemIcon: {
    width: 30,
    height: 30,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  agendaItemLabel: {
    fontSize: 10.5,
    fontWeight: '700',
  },
  agendaItemValue: {
    fontSize: 12.5,
    fontWeight: '800',
    marginTop: 1,
  },
  pinnedBoardCard: {
    padding: 13,
    gap: 9,
  },
  pinnedBoardHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  pinnedBoardTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  pinnedBoardTitle: {
    fontSize: 13,
    fontWeight: '800',
  },
  pinnedBoardCanvasWrap: {
    borderRadius: Radius.md,
    overflow: 'hidden',
  },
  starterCard: {
    padding: 16,
    gap: 11,
  },
  starterHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
  },
  starterIconBox: {
    width: 44,
    height: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  starterEyebrow: {
    fontSize: 10.5,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  starterTitle: {
    fontSize: 16,
    fontWeight: '800',
    marginTop: 2,
  },
  starterSub: {
    fontSize: 13,
    lineHeight: 19,
  },
  starterList: {
    gap: 8,
  },
  starterStep: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 11,
    borderRadius: Radius.md,
  },
  starterStepBadge: {
    width: 34,
    height: 34,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  starterStepTitle: {
    fontSize: 13.5,
    fontWeight: '800',
  },
  starterStepSub: {
    fontSize: 11.5,
    fontWeight: '600',
    marginTop: 1,
  },
});
