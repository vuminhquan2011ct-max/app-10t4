import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { memo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { CategoryBars } from '@/components/charts/category-bars';
import { GroupBattle } from '@/components/charts/group-battle';
import { WeeklyChart } from '@/components/charts/weekly-chart';
import { Podium } from '@/components/podium';
import { StickerCanvas } from '@/components/stickers/sticker-canvas';
import { Avatar } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { SectionErrorBoundary } from '@/components/ui/section-error-boundary';
import { SectionHeader } from '@/components/ui/section-header';
import { formatPoints } from '@/constants/entry-meta';
import { STUDENT_MISSIONS } from '@/constants/rewards-meta';
import { Radius, Spacing, type ThemeColor } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { formatDayMonth } from '@/lib/date';
import type { ClassHealthReport } from '@/lib/intelligence';
import { getOfficerPositionMeta } from '@/lib/officer-roles';
import type {
  CategoryStat,
  DailyBar,
  GroupStat,
  StudyParticipationReport,
  UpcomingBirthday,
} from '@/lib/stats';
import { useAuth } from '@/store/auth-store';
import { useClassSync, type RegisteredMemberPublic } from '@/store/class-store';
import { useDecor } from '@/store/decor-store';
import type { AttendanceStats, ClassInfo, RankingRow, Student, StudentStats } from '@/types/models';

type IoniconName = keyof typeof Ionicons.glyphMap;
type AnalyticsTab = 'groups' | 'weekly' | 'categories';

function softToneOf(color: 'accent' | 'success' | 'warning' | 'danger' | 'purple'): ThemeColor {
  return `${color}Soft` as ThemeColor;
}

const MembersSyncDot = memo(function MembersSyncDot() {
  const { syncStatus } = useClassSync();
  const theme = useTheme();
  return (
    <View
      style={[
        styles.liveDot,
        { backgroundColor: syncStatus === 'synced' ? theme.success : theme.accent },
      ]}
    />
  );
});

type SocialOverviewPanelsProps = {
  classInfo: ClassInfo;
  students: Student[];
  totals: { students: number; entries: number; pending: number; approved: number; points: number };
  ranking: RankingRow[];
  registeredMembers: RegisteredMemberPublic[];
  canViewAll: boolean;
  isSubjectTeacher: boolean;
  canEditClass: boolean;
  isOfficer: boolean;
  officerPositionLabel: string | null;
  officerPositionsList: string[];
  canAssignPositions: boolean;
  canManageDuty: boolean;
  canRecordStudy: boolean;
  canRecordStudyClassWide: boolean;
  canRecordBonus: boolean;
  canRecordViolation: boolean;
  canManageTasksAndEvents: boolean;
  canPostAnnouncements: boolean;
  currentStudent: Student | null;
  myStats: StudentStats | null;
  myAtt: AttendanceStats | null;
  mySeat: { row: number; col: number; label: string } | null;
  myKudosCount: number;
  classStreak: number;
  todayDutyGroup: string;
  groupStats: GroupStat[];
  categoryStats: CategoryStat[];
  weeklyActivity: DailyBar[];
  upcomingBirthdays: UpcomingBirthday[];
  health: ClassHealthReport;
  studyReport: StudyParticipationReport;
  mountTimeMs: number;
};

/**
 * Clean `Thống kê` tab on the redesigned Home screen:
 * 4-stat summary row, semester goal progress, personal/officer role hub,
 * Study stamps overview, registered members rail, Podium leaderboard,
 * tabbed analytics charts, AI insight, birthdays, and creative StickerCanvas.
 */
export const SocialOverviewPanels = memo(function SocialOverviewPanels({
  classInfo,
  students,
  totals,
  ranking,
  registeredMembers,
  canViewAll,
  isSubjectTeacher,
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
  currentStudent,
  myStats,
  myAtt,
  mySeat,
  myKudosCount,
  classStreak,
  todayDutyGroup,
  groupStats,
  categoryStats,
  weeklyActivity,
  upcomingBirthdays,
  health,
  studyReport,
  mountTimeMs,
}: SocialOverviewPanelsProps) {
  const theme = useTheme();
  const auth = useAuth();
  const decor = useDecor();

  const [analyticsTab, setAnalyticsTab] = useState<AnalyticsTab>(canViewAll ? 'groups' : 'weekly');
  const activeAnalyticsTab: AnalyticsTab =
    !canViewAll && analyticsTab === 'groups' ? 'weekly' : analyticsTab;

  const podium = ranking.slice(0, 3);
  const rest = ranking.slice(3, 6);
  const maxPoints = Math.max(1, ranking[0]?.points ?? 1);
  const goalPoints = Math.max(10, classInfo.goalPoints ?? 200);
  const goalPercent = Math.min(100, Math.max(0, Math.round((totals.points / goalPoints) * 100)));

  const attendanceValue = canViewAll
    ? (health.pillars[0]?.metric ?? '--')
    : (myAtt?.diligenceScore ?? myAtt?.rate) !== null &&
        (myAtt?.diligenceScore ?? myAtt?.rate) !== undefined
      ? `${myAtt?.diligenceScore ?? myAtt?.rate}%`
      : '--';

  const isRecentlyJoined = (iso: string) => {
    const ts = Date.parse(iso);
    return Number.isFinite(ts) && ts >= mountTimeMs - 24 * 60 * 60 * 1000;
  };

  const summaryStats: {
    key: string;
    label: string;
    value: string;
    sub: string;
    icon: IoniconName;
    color: ThemeColor;
    soft: ThemeColor;
    route: string;
  }[] = [
    {
      key: 'roster',
      label: canViewAll ? 'Sĩ số lớp' : isSubjectTeacher ? 'Mã GV' : 'Mã HS',
      value: canViewAll
        ? String(totals.students)
        : isSubjectTeacher
          ? auth.loginId || 'GVBM'
          : currentStudent?.code || auth.loginId || '--',
      sub: canViewAll ? `${registeredMembers.length} đã ĐK` : currentStudent?.group || classInfo.name,
      icon: canViewAll ? 'people-outline' : 'id-card-outline',
      color: 'accent',
      soft: 'accentSoft',
      route: '/students',
    },
    {
      key: 'points',
      label: canViewAll ? 'Tổng điểm' : isSubjectTeacher ? 'Phát biểu tuần' : 'Điểm của bạn',
      value: isSubjectTeacher
        ? `${studyReport.weekly.totalSpeeches} st`
        : formatPoints(canViewAll ? totals.points : (myStats?.points ?? totals.points)),
      sub: canViewAll
        ? `${goalPercent}% mục tiêu`
        : isSubjectTeacher
          ? `HK1: ${studyReport.semester1.totalSpeeches} stamps`
          : `${myStats?.total ?? 0} bài ghi nhận`,
      icon: isSubjectTeacher ? 'book-outline' : 'ribbon-outline',
      color: 'success',
      soft: 'successSoft',
      route: isSubjectTeacher ? '/study' : '/feed',
    },
    {
      key: 'attendance',
      label: 'Điểm danh',
      value: attendanceValue,
      sub: `Trực: ${todayDutyGroup}`,
      icon: 'checkbox-outline',
      color: 'warning',
      soft: 'warningSoft',
      route: '/attendance',
    },
    {
      key: 'health',
      label: 'Sức khỏe lớp',
      value: health.isFreshStart ? 'Khởi động' : `${health.score} · ${health.grade}`,
      sub: health.isFreshStart ? 'Tuần học mới' : `Chuỗi ${classStreak} ngày`,
      icon: 'pulse-outline',
      color: 'purple',
      soft: 'purpleSoft',
      route: '/insights',
    },
  ];

  return (
    <View style={styles.container}>
      {/* Compact 4-Stat Summary Grid (2x2) */}
      <View style={styles.statGrid}>
        <View style={styles.statRow}>
          {summaryStats.slice(0, 2).map((s) => (
            <Pressable
              key={s.key}
              onPress={() => router.push(s.route as never)}
              style={({ pressed }) => [
                styles.statCard,
                { backgroundColor: theme.card, borderColor: theme.border },
                pressed && styles.pressed,
              ]}>
              <View style={styles.statTop}>
                <View style={[styles.statIcon, { backgroundColor: theme[s.soft] }]}>
                  <Ionicons name={s.icon} size={16} color={theme[s.color]} />
                </View>
                <Text style={[styles.statLabel, { color: theme.textSecondary }]} numberOfLines={1}>
                  {s.label}
                </Text>
              </View>
              <Text style={[styles.statValue, { color: theme.text }]} numberOfLines={1}>
                {s.value}
              </Text>
              <Text style={[styles.statSub, { color: theme.textMuted }]} numberOfLines={1}>
                {s.sub}
              </Text>
            </Pressable>
          ))}
        </View>
        <View style={styles.statRow}>
          {summaryStats.slice(2, 4).map((s) => (
            <Pressable
              key={s.key}
              onPress={() => router.push(s.route as never)}
              style={({ pressed }) => [
                styles.statCard,
                { backgroundColor: theme.card, borderColor: theme.border },
                pressed && styles.pressed,
              ]}>
              <View style={styles.statTop}>
                <View style={[styles.statIcon, { backgroundColor: theme[s.soft] }]}>
                  <Ionicons name={s.icon} size={16} color={theme[s.color]} />
                </View>
                <Text style={[styles.statLabel, { color: theme.textSecondary }]} numberOfLines={1}>
                  {s.label}
                </Text>
              </View>
              <Text style={[styles.statValue, { color: theme.text }]} numberOfLines={1}>
                {s.value}
              </Text>
              <Text style={[styles.statSub, { color: theme.textMuted }]} numberOfLines={1}>
                {s.sub}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>

      {/* Clean Semester Goal Progress Strip */}
      <Card style={styles.compactCard}>
        <View style={styles.rowBetween}>
          <View style={styles.inlineRow}>
            <Ionicons name="flag-outline" size={15} color={theme.accent} />
            <Text style={[styles.cardTitleSm, { color: theme.text }]}>Mục tiêu thi đua học kỳ</Text>
          </View>
          <Text style={[styles.metaStrong, { color: theme.accentText }]}>
            {`${formatPoints(totals.points)} / ${formatPoints(goalPoints)}đ (${goalPercent}%)`}
          </Text>
        </View>
        <View style={[styles.progressTrack, { backgroundColor: theme.backgroundElement }]}>
          <View
            style={[
              styles.progressFill,
              {
                backgroundColor: theme.accent,
                width: `${Math.max(4, goalPercent)}%` as `${number}%`,
              },
            ]}
          />
        </View>
      </Card>

      {/* Personalized Student Corner */}
      {currentStudent && myStats && !canEditClass ? (
        <Card
          style={styles.compactCard}
          onPress={() =>
            router.push({ pathname: '/student/[id]', params: { id: currentStudent.id } } as never)
          }>
          <View style={styles.rowBetween}>
            <View style={styles.flex}>
              <Text style={[styles.eyebrow, { color: theme.accentText }]}>HỒ SƠ CÁ NHÂN</Text>
              <Text style={[styles.cardTitle, { color: theme.text }]}>{currentStudent.name}</Text>
              <Text style={[styles.subText, { color: theme.textSecondary }]}>
                {[
                  `ID ${currentStudent.code}`,
                  currentStudent.group || `Lớp ${classInfo.name}`,
                  currentStudent.position?.trim() || null,
                  mySeat?.label,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
            </View>
            <View style={[styles.scoreBadge, { backgroundColor: theme.accentSoft }]}>
              <Text style={[styles.scoreBadgeVal, { color: theme.accentText }]}>
                {`${formatPoints(myStats.points)}đ`}
              </Text>
              <Text style={[styles.scoreBadgeSub, { color: theme.accentText }]}>
                {`${myStats.total} mục`}
              </Text>
            </View>
          </View>
          <View style={styles.chipWrap}>
            <Badge
              label={`Chuyên cần ${attendanceValue}`}
              color="success"
              soft="successSoft"
              icon="checkbox-outline"
            />
            {myAtt && myAtt.dutyTotal > 0 ? (
              <Badge
                label={`Trực nhật ${myAtt.dutyCompleted} HT · ${myAtt.dutyMissed} thiếu`}
                color={myAtt.dutyMissed > 0 ? 'warning' : 'success'}
                soft={myAtt.dutyMissed > 0 ? 'warningSoft' : 'successSoft'}
                icon="leaf-outline"
              />
            ) : null}
            <Badge
              label={`${myKudosCount} Kudos`}
              color="danger"
              soft="dangerSoft"
              icon="heart-outline"
            />
            {myStats.pending > 0 ? (
              <Badge
                label={`${myStats.pending} chờ duyệt`}
                color="warning"
                soft="warningSoft"
                icon="time-outline"
              />
            ) : null}
          </View>
        </Card>
      ) : null}

      {/* GVCN / Officer Role Coordination Hub */}
      {canAssignPositions ? (
        <Card style={styles.compactCard}>
          <View style={styles.inlineRow}>
            <View style={[styles.statIcon, { backgroundColor: theme.purpleSoft }]}>
              <Ionicons name="shield-checkmark-outline" size={17} color={theme.purple} />
            </View>
            <View style={styles.flex}>
              <Text style={[styles.cardTitleSm, { color: theme.text }]}>
                {`Điều phối Ban cán sự ${classInfo.name}`}
              </Text>
              <Text style={[styles.subText, { color: theme.textSecondary }]}>
                {`${students.filter((s) => Boolean(s.position?.trim() || (s.positions && s.positions.length > 0))).length} cán sự đang hoạt động`}
              </Text>
            </View>
          </View>
          <View style={styles.btnRow}>
            <Button
              label="Phân công chức vụ"
              icon="people-outline"
              size="sm"
              style={styles.flex}
              onPress={() => router.push('/members' as never)}
            />
            <Button
              label="Trực nhật"
              variant="soft"
              icon="leaf-outline"
              size="sm"
              onPress={() => router.push('/schedule' as never)}
            />
          </View>
        </Card>
      ) : isOfficer && (officerPositionsList.length > 0 || officerPositionLabel) ? (
        (() => {
          const allPositions =
            officerPositionsList.length > 0
              ? officerPositionsList
              : officerPositionLabel
                ? [officerPositionLabel]
                : [];
          const primaryMeta = getOfficerPositionMeta(allPositions[0]);
          const tone = primaryMeta?.color ?? 'purple';
          return (
            <Card style={styles.compactCard}>
              <View style={styles.chipWrap}>
                <Text style={[styles.eyebrow, { color: theme[tone] }]}>BAN CÁN SỰ</Text>
                {allPositions.map((posTitle) => {
                  const meta = getOfficerPositionMeta(posTitle);
                  const pTone = meta?.color ?? 'purple';
                  return (
                    <Badge
                      key={posTitle}
                      label={posTitle}
                      color={pTone}
                      soft={softToneOf(pTone)}
                      icon={(meta?.icon ?? 'star') as IoniconName}
                    />
                  );
                })}
              </View>
              <View style={styles.chipWrap}>
                {canRecordStudy || isOfficer ? (
                  <Pressable
                    onPress={() =>
                      router.push({ pathname: '/study', params: { tab: 'record' } } as never)
                    }
                    style={[
                      styles.actionChip,
                      { backgroundColor: theme.successSoft, borderColor: theme.border },
                    ]}>
                    <Ionicons name="bookmark-outline" size={14} color={theme.success} />
                    <Text style={[styles.actionChipText, { color: theme.success }]}>
                      {canRecordStudyClassWide ? 'Cộng Stamp lớp' : 'Cộng Stamp Tổ'}
                    </Text>
                  </Pressable>
                ) : null}
                {canManageDuty ? (
                  <Pressable
                    onPress={() => router.push('/schedule' as never)}
                    style={[
                      styles.actionChip,
                      { backgroundColor: theme.successSoft, borderColor: theme.border },
                    ]}>
                    <Ionicons name="leaf-outline" size={14} color={theme.success} />
                    <Text style={[styles.actionChipText, { color: theme.success }]}>Trực nhật</Text>
                  </Pressable>
                ) : null}
                {canRecordBonus ? (
                  <Pressable
                    onPress={() =>
                      router.push({ pathname: '/entry-form', params: { mode: 'bonus' } } as never)
                    }
                    style={[
                      styles.actionChip,
                      { backgroundColor: theme.accentSoft, borderColor: theme.border },
                    ]}>
                    <Ionicons name="add-circle-outline" size={14} color={theme.accentText} />
                    <Text style={[styles.actionChipText, { color: theme.accentText }]}>
                      Ghi điểm cộng
                    </Text>
                  </Pressable>
                ) : null}
                {canRecordViolation ? (
                  <Pressable
                    onPress={() =>
                      router.push({
                        pathname: '/entry-form',
                        params: { mode: 'violation' },
                      } as never)
                    }
                    style={[
                      styles.actionChip,
                      { backgroundColor: theme.dangerSoft, borderColor: theme.border },
                    ]}>
                    <Ionicons name="alert-circle-outline" size={14} color={theme.danger} />
                    <Text style={[styles.actionChipText, { color: theme.danger }]}>Ghi vi phạm</Text>
                  </Pressable>
                ) : null}
                {canManageTasksAndEvents ? (
                  <Pressable
                    onPress={() => router.push('/tasks' as never)}
                    style={[
                      styles.actionChip,
                      { backgroundColor: theme.purpleSoft, borderColor: theme.border },
                    ]}>
                    <Ionicons name="briefcase-outline" size={14} color={theme.purple} />
                    <Text style={[styles.actionChipText, { color: theme.purple }]}>Nhiệm vụ</Text>
                  </Pressable>
                ) : null}
                {canPostAnnouncements ? (
                  <Pressable
                    onPress={() => router.push('/announcements' as never)}
                    style={[
                      styles.actionChip,
                      { backgroundColor: theme.warningSoft, borderColor: theme.border },
                    ]}>
                    <Ionicons name="megaphone-outline" size={14} color={theme.warning} />
                    <Text style={[styles.actionChipText, { color: theme.warning }]}>Đăng tin</Text>
                  </Pressable>
                ) : null}
              </View>
            </Card>
          );
        })()
      ) : null}

      {/* Study Participation Stamps Summary */}
      <Card style={styles.compactCard} onPress={() => router.push('/study' as never)}>
        <View style={styles.rowBetween}>
          <View style={styles.inlineRow}>
            <View style={[styles.statIcon, { backgroundColor: theme.successSoft }]}>
              <Ionicons name="book-outline" size={16} color={theme.success} />
            </View>
            <View>
              <Text style={[styles.cardTitleSm, { color: theme.text }]}>
                Stamp phát biểu (0,25đ)
              </Text>
              <Text style={[styles.subText, { color: theme.textSecondary }]}>
                {`Tuần này: ${studyReport.weekly.totalSpeeches} · HK I: ${studyReport.semester1.totalSpeeches} (+${formatPoints(studyReport.semester1.totalPoints)}đ)`}
              </Text>
            </View>
          </View>
          <Ionicons name="chevron-forward" size={16} color={theme.textMuted} />
        </View>

        {studyReport.semester1.bySubject.length > 0 ? (
          <View style={styles.chipWrap}>
            {studyReport.semester1.bySubject.slice(0, 4).map((sub) => (
              <Badge
                key={sub.subject}
                label={`${sub.subject}: ${sub.speeches}`}
                color="success"
                soft="successSoft"
              />
            ))}
          </View>
        ) : null}
      </Card>

      {/* AI Copilot Alert */}
      {health.alerts[0] ? (
        <Card style={styles.copilotRow} onPress={() => router.push('/insights' as never)}>
          <View style={[styles.statIcon, { backgroundColor: theme.purpleSoft }]}>
            <Ionicons name="sparkles-outline" size={17} color={theme.purple} />
          </View>
          <View style={styles.flex}>
            <Text style={[styles.eyebrow, { color: theme.purple }]}>TRỢ LÝ 10T4 GỢI Ý</Text>
            <Text style={[styles.cardTitleSm, { color: theme.text }]} numberOfLines={1}>
              {health.alerts[0].title}
            </Text>
            <Text style={[styles.subText, { color: theme.textSecondary }]} numberOfLines={1}>
              {health.alerts[0].detail}
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={16} color={theme.textMuted} />
        </Card>
      ) : null}

      {/* Ranking Podium — Strictly GVCN (`canViewAll`) */}
      {canViewAll ? (
        <SectionErrorBoundary compact title="Bảng xếp hạng">
          <View style={styles.sectionBlock}>
            <SectionHeader
              title="Bảng xếp hạng lớp"
              subtitle="Chạm vào học sinh để xem hồ sơ chi tiết"
              actionLabel="Xem tất cả"
              onAction={() => router.push('/students' as never)}
            />
            <Card style={styles.rankCard}>
              {ranking.length === 0 ? (
                <View style={styles.emptyRankWrap}>
                  <Ionicons name="trophy-outline" size={26} color={theme.textMuted} />
                  <Text style={[styles.subText, { color: theme.textSecondary, textAlign: 'center' }]}>
                    Chưa có dữ liệu xếp hạng. Ghi nhận thành tích hoặc phát biểu đầu tiên để khởi
                    động bảng vàng!
                  </Text>
                  <Button
                    label="Ghi nhận điểm ngay"
                    size="sm"
                    variant="soft"
                    icon="add-circle-outline"
                    onPress={() => router.push('/entry-form' as never)}
                  />
                </View>
              ) : (
                <>
                  <Podium
                    entries={podium.map((row) => ({
                      id: row.student.id,
                      name: row.student.name,
                      points: row.points,
                      rank: row.rank,
                    }))}
                    onPressEntry={(id) =>
                      router.push({ pathname: '/student/[id]', params: { id } } as never)
                    }
                  />
                  {rest.length > 0 ? (
                    <View style={[styles.restList, { borderTopColor: theme.border }]}>
                      {rest.map((row) => (
                        <Pressable
                          key={row.student.id}
                          onPress={() =>
                            router.push({
                              pathname: '/student/[id]',
                              params: { id: row.student.id },
                            } as never)
                          }
                          style={({ pressed }) => [
                            styles.rankRow,
                            { backgroundColor: theme.backgroundElement },
                            pressed && styles.pressed,
                          ]}>
                          <Text style={[styles.rankNum, { color: theme.textSecondary }]}>
                            {`#${row.rank}`}
                          </Text>
                          <Avatar name={row.student.name} size={32} />
                          <View style={styles.flex}>
                            <Text
                              style={[styles.rankName, { color: theme.text }]}
                              numberOfLines={1}>
                              {row.student.name}
                            </Text>
                            <View
                              style={[
                                styles.miniTrack,
                                { backgroundColor: theme.backgroundSelected },
                              ]}>
                              <View
                                style={[
                                  styles.miniFill,
                                  {
                                    backgroundColor: theme.accent,
                                    width: `${Math.min(100, Math.max(4, Math.round((Math.max(0, row.points) / maxPoints) * 100)))}%` as `${number}%`,
                                  },
                                ]}
                              />
                            </View>
                          </View>
                          <View
                            style={[styles.rankPtsPill, { backgroundColor: theme.accentSoft }]}>
                            <Text style={[styles.rankPts, { color: theme.accentText }]}>
                              {`${formatPoints(row.points)}đ`}
                            </Text>
                          </View>
                        </Pressable>
                      ))}
                    </View>
                  ) : null}
                </>
              )}
            </Card>
          </View>
        </SectionErrorBoundary>
      ) : null}

      {/* Tabbed Analytics Charts */}
      <SectionErrorBoundary compact title="Biểu đồ thi đua">
        <View style={styles.sectionBlock}>
          <SectionHeader
            title="Biểu đồ & Xu hướng"
            actionLabel="Chi tiết AI"
            onAction={() => router.push('/insights' as never)}
          />
          <View
            style={[
              styles.chartTabs,
              { backgroundColor: theme.backgroundElement, borderColor: theme.border },
            ]}>
            {(
              [
                ...(canViewAll
                  ? [{ key: 'groups' as const, label: 'Đua top Tổ', icon: 'flame-outline' as const }]
                  : []),
                {
                  key: 'weekly' as const,
                  label: canViewAll ? '7 ngày qua' : '7 ngày',
                  icon: 'stats-chart-outline' as const,
                },
                {
                  key: 'categories' as const,
                  label: 'Lĩnh vực',
                  icon: 'pie-chart-outline' as const,
                },
              ]
            ).map((t) => {
              const active = activeAnalyticsTab === t.key;
              return (
                <Pressable
                  key={t.key}
                  onPress={() => setAnalyticsTab(t.key)}
                  style={[
                    styles.chartTabBtn,
                    active && {
                      backgroundColor: theme.card,
                      borderColor: theme.border,
                      borderWidth: StyleSheet.hairlineWidth,
                    },
                  ]}>
                  <Ionicons
                    name={t.icon}
                    size={14}
                    color={active ? theme.accentText : theme.textMuted}
                  />
                  <Text
                    style={[
                      styles.chartTabLabel,
                      { color: active ? theme.text : theme.textSecondary },
                    ]}
                    numberOfLines={1}>
                    {t.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {activeAnalyticsTab === 'groups' && canViewAll ? (
            <GroupBattle groups={groupStats} />
          ) : activeAnalyticsTab === 'weekly' ? (
            <WeeklyChart data={weeklyActivity} />
          ) : (
            <CategoryBars
              stats={categoryStats}
              title={canViewAll ? 'Phân bổ điểm theo lĩnh vực' : 'Điểm theo lĩnh vực của bạn'}
            />
          )}
        </View>
      </SectionErrorBoundary>

      {/* Registered Members Rail */}
      {registeredMembers.length > 0 ? (
        <Card style={styles.compactCard}>
          <View style={styles.rowBetween}>
            <View style={styles.inlineRow}>
              <MembersSyncDot />
              <Text style={[styles.cardTitleSm, { color: theme.text }]}>
                {`Thành viên đã đăng ký (${registeredMembers.length})`}
              </Text>
            </View>
            <Pressable
              onPress={() => router.push((canViewAll ? '/members' : '/students') as never)}
              hitSlop={8}>
              <Text style={[styles.linkText, { color: theme.accentText }]}>
                {canViewAll ? 'Quản lý' : 'Danh bạ'}
              </Text>
            </Pressable>
          </View>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.membersScroll}>
            {registeredMembers.slice(0, 20).map((m) => {
              const isNew = isRecentlyJoined(m.joinedAt);
              const isSelf =
                (m.role === 'student' && m.id === currentStudent?.id) ||
                (m.role !== 'student' && m.id === auth.teacherId);
              const subTag =
                m.role === 'teacher'
                  ? 'GVCN'
                  : m.role === 'subject_teacher'
                    ? m.subject
                      ? `GV ${m.subject}`
                      : 'GVBM'
                    : m.group || `ID ${m.loginId}`;
              return (
                <Pressable
                  key={`${m.role}:${m.id}`}
                  onPress={() => {
                    if (canViewAll && m.role === 'student') {
                      router.push({ pathname: '/student/[id]', params: { id: m.id } } as never);
                    } else if (canViewAll && m.role !== 'student') {
                      router.push('/members' as never);
                    } else {
                      router.push('/students' as never);
                    }
                  }}
                  style={({ pressed }) => [
                    styles.memberChip,
                    {
                      backgroundColor: isSelf ? theme.accentSoft : theme.backgroundElement,
                      borderColor: isSelf ? theme.accent : theme.border,
                    },
                    pressed && styles.pressed,
                  ]}>
                  <Avatar name={m.name} size={28} ring={isSelf || isNew} />
                  <View style={styles.memberMeta}>
                    <Text style={[styles.memberName, { color: theme.text }]} numberOfLines={1}>
                      {m.name}
                    </Text>
                    <Text style={[styles.memberSub, { color: theme.textMuted }]} numberOfLines={1}>
                      {isNew ? `${subTag} · Mới` : subTag}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </ScrollView>
        </Card>
      ) : null}

      {/* Upcoming Birthdays — GVCN Only */}
      {canViewAll && upcomingBirthdays.length > 0 ? (
        <Card style={styles.compactCard}>
          <View style={styles.inlineRow}>
            <View style={[styles.statIcon, { backgroundColor: theme.dangerSoft }]}>
              <Ionicons name="gift-outline" size={16} color={theme.danger} />
            </View>
            <Text style={[styles.cardTitleSm, { color: theme.text }]}>Sinh nhật sắp tới</Text>
          </View>
          <View style={styles.bdayList}>
            {upcomingBirthdays.slice(0, 4).map(({ student, daysLeft }) => (
              <View
                key={student.id}
                style={[
                  styles.bdayRow,
                  { backgroundColor: theme.backgroundElement, borderColor: theme.border },
                ]}>
                <Pressable
                  onPress={() =>
                    router.push({ pathname: '/student/[id]', params: { id: student.id } } as never)
                  }
                  style={styles.bdayLeft}>
                  <Avatar name={student.name} size={32} ring={daysLeft === 0} />
                  <View style={styles.flex}>
                    <Text style={[styles.rankName, { color: theme.text }]} numberOfLines={1}>
                      {student.name}
                    </Text>
                    <Text style={[styles.memberSub, { color: theme.textMuted }]}>
                      {`Ngày ${formatDayMonth(student.birthDate)}`}
                    </Text>
                  </View>
                </Pressable>
                <Badge
                  label={daysLeft === 0 ? 'Hôm nay' : `${daysLeft}N nữa`}
                  color={daysLeft === 0 ? 'danger' : 'purple'}
                  soft={daysLeft === 0 ? 'dangerSoft' : 'purpleSoft'}
                />
                <Pressable
                  onPress={() =>
                    router.push({
                      pathname: '/kudos',
                      params: {
                        toStudentId: student.id,
                        presetMessage: `Chúc mừng sinh nhật ${student.name}! Chúc bạn tuổi mới học thật giỏi, luôn vui vẻ cùng 10T4 nhé 🎂🎉`,
                      },
                    } as never)
                  }
                  accessibilityRole="button"
                  accessibilityLabel={`Gửi lời chúc sinh nhật ${student.name}`}
                  style={({ pressed }) => [
                    styles.wishBtn,
                    { backgroundColor: theme.dangerSoft },
                    pressed && styles.pressed,
                  ]}>
                  <Ionicons name="heart" size={15} color={theme.danger} />
                </Pressable>
              </View>
            ))}
          </View>
        </Card>
      ) : null}

      {/* Clean Rewards & Creative Sticker Board Corner */}
      <SectionErrorBoundary compact title="Góc Sticker & Quà 10T4">
        <Card style={styles.compactCard}>
          <View style={styles.rowBetween}>
            <View style={styles.inlineRow}>
              <View style={[styles.statIcon, { backgroundColor: theme.warningSoft }]}>
                <Ionicons name="sparkles-outline" size={16} color={theme.warning} />
              </View>
              <View>
                <Text style={[styles.cardTitleSm, { color: theme.text }]}>
                  {`${decor.coins} Xu 10T4 · Chuỗi ${decor.loginStreak} ngày`}
                </Text>
                <Text style={[styles.subText, { color: theme.textSecondary }]}>
                  {decor.canClaimLoginReward
                    ? 'Quà điểm danh hôm nay đã sẵn sàng'
                    : `Hoàn thành ${decor.claimedMissions.length}/${STUDENT_MISSIONS.length} nhiệm vụ`}
                </Text>
              </View>
            </View>
            <Pressable
              onPress={() => router.push('/studio' as never)}
              hitSlop={8}>
              <Text style={[styles.linkText, { color: theme.accentText }]}>Studio</Text>
            </Pressable>
          </View>

          <View style={styles.btnRow}>
            <Button
              label={decor.canClaimLoginReward ? 'Nhận quà hôm nay' : 'Quà 7 ngày'}
              size="sm"
              variant={decor.canClaimLoginReward ? 'primary' : 'soft'}
              icon="gift-outline"
              style={styles.flex}
              onPress={decor.openLoginRewardModal}
            />
            <Button
              label={
                decor.claimableMissionCount > 0
                  ? `Nhận ${decor.claimableMissionCount} quà`
                  : 'Nhiệm vụ'
              }
              size="sm"
              variant="soft"
              icon="trophy-outline"
              style={styles.flex}
              onPress={() =>
                router.push({ pathname: '/creative', params: { tab: 'missions' } } as never)
              }
            />
          </View>

          {decor.pinBoardToHome && decor.canvasItems.length > 0 ? (
            <Pressable
              onPress={() => router.push('/creative' as never)}
              style={({ pressed }) => [styles.canvasWrap, pressed && styles.pressed]}>
              <StickerCanvas
                backdrop={decor.canvasBackdrop}
                items={decor.canvasItems}
                height={176}
                interactive={false}
              />
            </Pressable>
          ) : null}
        </Card>
      </SectionErrorBoundary>
    </View>
  );
});

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: { gap: Spacing.three },
  emptyRankWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingVertical: Spacing.three,
  },
  statGrid: { gap: 10 },
  statRow: { flexDirection: 'row', gap: 10 },
  statCard: {
    flex: 1,
    borderRadius: Radius.lg,
    borderWidth: 1,
    padding: 13,
    gap: 4,
  },
  statTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    marginBottom: 2,
  },
  statIcon: {
    width: 30,
    height: 30,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statLabel: {
    fontSize: 12,
    fontWeight: '700',
    flexShrink: 1,
  },
  statValue: {
    fontSize: 21,
    fontWeight: '900',
    letterSpacing: -0.6,
    fontVariant: ['tabular-nums'],
  },
  statSub: {
    fontSize: 11,
    fontWeight: '600',
  },
  compactCard: {
    padding: 14,
    gap: 10,
  },
  copilotRow: {
    padding: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  inlineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 1,
  },
  eyebrow: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: '800',
    marginTop: 2,
  },
  cardTitleSm: {
    fontSize: 14,
    fontWeight: '800',
  },
  subText: {
    fontSize: 12,
    lineHeight: 17,
  },
  metaStrong: {
    fontSize: 12,
    fontWeight: '800',
  },
  linkText: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  progressTrack: {
    height: 7,
    borderRadius: 4,
    overflow: 'hidden',
  },
  progressFill: {
    height: 7,
    borderRadius: 4,
  },
  scoreBadge: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: Radius.md,
    alignItems: 'center',
  },
  scoreBadgeVal: {
    fontSize: 18,
    fontWeight: '900',
  },
  scoreBadgeSub: {
    fontSize: 10.5,
    fontWeight: '700',
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
  },
  btnRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  actionChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: Radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  actionChipText: {
    fontSize: 11.5,
    fontWeight: '700',
  },
  sectionBlock: {
    gap: 10,
  },
  rankCard: {
    gap: Spacing.three,
    paddingTop: Spacing.three,
    paddingBottom: Spacing.three,
  },
  restList: {
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 12,
  },
  rankRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: Radius.md,
  },
  rankNum: {
    width: 24,
    fontSize: 12,
    fontWeight: '800',
    textAlign: 'center',
  },
  rankName: {
    fontSize: 13.5,
    fontWeight: '700',
  },
  miniTrack: {
    height: 5,
    borderRadius: 3,
    overflow: 'hidden',
    marginTop: 4,
  },
  miniFill: {
    height: 5,
    borderRadius: 3,
  },
  rankPtsPill: {
    paddingHorizontal: 9,
    paddingVertical: 3.5,
    borderRadius: Radius.pill,
  },
  rankPts: {
    fontSize: 12,
    fontWeight: '800',
  },
  chartTabs: {
    flexDirection: 'row',
    padding: 4,
    borderRadius: Radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 4,
  },
  chartTabBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 8,
    paddingHorizontal: 6,
    borderRadius: Radius.pill,
  },
  chartTabLabel: {
    fontSize: 12,
    fontWeight: '700',
  },
  liveDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  membersScroll: {
    gap: 8,
    paddingRight: 4,
  },
  memberChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: Radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: 190,
  },
  memberMeta: {
    flexShrink: 1,
  },
  memberName: {
    fontSize: 12,
    fontWeight: '700',
  },
  memberSub: {
    fontSize: 10.5,
    fontWeight: '600',
  },
  bdayList: {
    gap: 8,
  },
  bdayRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 9,
    borderRadius: Radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  bdayLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    flex: 1,
  },
  wishBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  canvasWrap: {
    marginTop: 2,
    borderRadius: Radius.md,
    overflow: 'hidden',
  },
  pressed: {
    opacity: 0.82,
    transform: [{ scale: 0.985 }],
  },
});
