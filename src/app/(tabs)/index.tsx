import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { MascotAvatar } from '@/components/assistant/mascot-avatar';
import { useCommandPalette } from '@/components/command-palette';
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
import { SocialStoriesRail } from '@/components/social/social-stories-rail';
import { SocialTopBar } from '@/components/social/social-top-bar';
import { SocialUtilitiesGrid } from '@/components/social/social-utilities-grid';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Screen } from '@/components/ui/screen';
import { SectionErrorBoundary } from '@/components/ui/section-error-boundary';
import { useToast } from '@/components/ui/toast';
import { MASCOTS } from '@/constants/decor-meta';
import { Radius, Shadow, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { computeClassHealth, getLivePeriodStatus } from '@/lib/intelligence';
import { useAuth } from '@/store/auth-store';
import { useClassStore } from '@/store/class-store';
import { useDecor } from '@/store/decor-store';
import { useSaved } from '@/store/saved-store';

type HomeViewTab = 'feed' | 'analytics' | 'utilities';

const HOME_TABS: { key: HomeViewTab; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { key: 'feed', label: 'Bảng tin', icon: 'newspaper-outline' },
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
    announcements,
    unreadAnnouncementsCount,
    polls,
    tasks,
    doneTaskIds,
    todayDutyGroup,
    kudos,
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
  const decor = useDecor();
  const { openPalette } = useCommandPalette();
  const { count: savedCount, isSaved } = useSaved();
  const activeMascot = MASCOTS[decor.mascotId] ?? MASCOTS.foxy;

  const [homeTab, setHomeTab] = useState<HomeViewTab>('feed');
  const [feedFilter, setFeedFilter] = useState<SocialFeedFilter>('all');
  const [visibleCount, setVisibleCount] = useState(INITIAL_FEED_COUNT);
  const [mountTimeMs, setMountTimeMs] = useState(() => Date.now());
  const [lightboxPhoto, setLightboxPhoto] = useState<LightboxPhotoItem | null>(null);

  const health = useMemo(() => computeClassHealth(store), [store]);
  const livePeriod = useMemo(() => getLivePeriodStatus(schedule), [schedule]);
  const studyReport = getStudyParticipationReport();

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

  const feedItems = useMemo(
    () =>
      buildUnifiedSocialFeed({
        announcements,
        polls,
        kudos,
        entries,
        filter: feedFilter,
        isSaved,
      }),
    [announcements, polls, kudos, entries, feedFilter, isSaved],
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

  const primaryCreateRoute = canPostAnnouncements ? '/announcements' : '/entry-form';

  return (
    <Screen onRefresh={handleRefresh}>
      {/* 1. Minimalist Social Top Bar */}
      <SocialTopBar
        className={classInfo.name}
        displayName={displayName}
        avatarUrl={auth.profile?.avatarUrl ?? null}
        avatarFrame={decor.avatarFrame}
        unreadCount={unreadAnnouncementsCount + (isTeacher ? auth.pendingMembersCount : 0)}
        savedCount={savedCount}
      />

      {/* 2. Prominent 1-Tap Social Search Bar (Sibling Pressables — zero nesting) */}
      <View
        style={[
          styles.searchPillWrap,
          Shadow.card,
          { backgroundColor: theme.card, borderColor: theme.border },
        ]}>
        <Pressable
          onPress={() => openPalette()}
          accessibilityRole="search"
          accessibilityLabel="Tìm kiếm học sinh, thông báo, ảnh Drive, tài liệu"
          style={({ pressed }) => [styles.searchMainTrigger, pressed && styles.pressedSoft]}>
          <View style={[styles.searchIconBadge, { backgroundColor: theme.accentSoft }]}>
            <Ionicons name="search-outline" size={16} color={theme.accent} />
          </View>
          <Text style={[styles.searchPlaceholder, { color: theme.textMuted }]} numberOfLines={1}>
            Tìm học sinh, thông báo, ảnh Drive, tài liệu...
          </Text>
          {Platform.OS === 'web' ? (
            <View
              style={[
                styles.kbdBadge,
                { backgroundColor: theme.backgroundElement, borderColor: theme.border },
              ]}>
              <Text style={[styles.kbdText, { color: theme.textSecondary }]}>⌘K</Text>
            </View>
          ) : null}
        </Pressable>

        <Pressable
          onPress={() => openPalette()}
          accessibilityRole="button"
          accessibilityLabel="Mở bộ lọc tìm kiếm nhanh"
          hitSlop={4}
          style={({ pressed }) => [
            styles.searchFilterBtn,
            { backgroundColor: theme.backgroundElement, borderColor: theme.border },
            pressed && styles.pressed,
          ]}>
          <Ionicons name="options-outline" size={16} color={theme.textSecondary} />
        </Pressable>
      </View>

      {/* 3. Instagram-Style Stories / Highlights Rail */}
      <SocialStoriesRail
        livePeriod={livePeriod}
        announcements={announcements}
        tasks={tasks}
        doneTaskIds={doneTaskIds}
        weeklySpeeches={studyReport.weekly.totalSpeeches}
        attendanceBadge={attendanceBadge}
        health={health}
        seatBadge={seatBadge}
        coins={decor.coins}
        claimableMissionCount={decor.claimableMissionCount}
        canClaimLoginReward={decor.canClaimLoginReward}
        savedCount={savedCount}
      />

      {/* 4. Quick Social Composer Card */}
      <SocialComposerCard
        displayName={displayName}
        avatarUrl={auth.profile?.avatarUrl ?? null}
        className={classInfo.name}
        canPostAnnouncements={canPostAnnouncements}
        canSubmit={canSubmit}
        canRecordBonus={canRecordBonus}
      />

      {/* 5. Minimal 3-Pill View Switcher */}
      <View
        style={[
          styles.segmentedBar,
          { backgroundColor: theme.backgroundElement, borderColor: theme.border },
        ]}>
        {HOME_TABS.map((tab) => {
          const active = homeTab === tab.key;
          return (
            <Pressable
              key={tab.key}
              onPress={() => setHomeTab(tab.key)}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              style={({ pressed }) => [
                styles.segmentBtn,
                active && {
                  backgroundColor: theme.card,
                  borderColor: theme.border,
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
                  { color: active ? theme.text : theme.textSecondary },
                ]}
                numberOfLines={1}>
                {tab.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {/* 6A. Tab 1 — Unified Social Feed (`Bảng tin`) */}
      {homeTab === 'feed' ? (
        <View style={styles.feedStack}>
          {/* Subtle Priority Alert Strips */}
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
          {decor.loaded && !decor.tourCompleted && !decor.tourDismissed ? (
            <Card style={styles.tourCard}>
              <View style={styles.tourRow}>
                <MascotAvatar mascotId={decor.mascotId} size={46} mood="waving" />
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
                  onPress={() => decor.startTour()}
                />
                <Button
                  label="Để sau"
                  size="sm"
                  variant="ghost"
                  onPress={decor.dismissTourPrompt}
                />
              </View>
            </Card>
          ) : null}

          {/* Upcoming Exam Countdown Strip (returns null when empty) */}
          <SectionErrorBoundary compact title="Lịch kiểm tra sắp tới">
            <ExamCountdownStrip />
          </SectionErrorBoundary>

          {/* Official Timetable Photo Board */}
          <SectionErrorBoundary compact title="Bảng Thời Khóa Biểu">
            <LiveRecentPhotosStrip />
          </SectionErrorBoundary>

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
                      backgroundColor: active ? theme.accentSoft : theme.card,
                      borderColor: active ? theme.accent : theme.border,
                    },
                    pressed && styles.pressed,
                  ]}>
                  {chipIcon ? (
                    <Ionicons
                      name={chipIcon}
                      size={13}
                      color={active ? theme.accentText : theme.textMuted}
                    />
                  ) : null}
                  <Text
                    style={[
                      styles.filterText,
                      { color: active ? theme.accentText : theme.textSecondary },
                    ]}>
                    {f.label}
                  </Text>
                  {isSavedChip && savedCount > 0 ? (
                    <View
                      style={[
                        styles.filterCountPill,
                        {
                          backgroundColor: active ? theme.accent : theme.backgroundElement,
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
                <Text style={[styles.savedVaultTitle, { color: theme.accentText }]} numberOfLines={1}>
                  Mở toàn bộ Kho Lưu Trữ →
                </Text>
                <Text style={[styles.savedVaultSub, { color: theme.textSecondary }]} numberOfLines={1}>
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
                  ? 'Nhấn biểu tượng đánh dấu ở cuối mỗi bài viết để lưu nhanh vào Kho Lưu Trữ cá nhân.'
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
                      label={canPostAnnouncements ? 'Đăng thông báo' : 'Ghi điểm ngay'}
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

      {/* 6B. Tab 2 — Clean Analytics & Leaderboard (`Thống kê`) */}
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

      {/* 6C. Tab 3 — Quick Access Utilities Grid (`Tiện ích`) */}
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
  searchPillWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingLeft: 6,
    paddingRight: 6,
    paddingVertical: 5,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  searchMainTrigger: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingVertical: 2,
    paddingRight: 4,
  },
  searchIconBadge: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  searchPlaceholder: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
  },
  kbdBadge: {
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 7,
    borderWidth: StyleSheet.hairlineWidth,
    flexShrink: 0,
  },
  kbdText: {
    fontSize: 10.5,
    fontWeight: '800',
    letterSpacing: 0.2,
  },
  searchFilterBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  segmentedBar: {
    flexDirection: 'row',
    padding: 4,
    borderRadius: Radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 4,
  },
  segmentBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    paddingHorizontal: 8,
    borderRadius: Radius.pill,
  },
  segmentLabel: {
    fontSize: 13,
    fontWeight: '800',
  },
  feedStack: {
    gap: Spacing.two + 4,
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
    paddingHorizontal: 12,
    paddingVertical: 6.5,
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
  pressedSoft: {
    opacity: 0.88,
  },
});
