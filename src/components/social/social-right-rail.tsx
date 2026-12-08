import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { ExamCountdownStrip } from '@/components/exam-countdown-strip';
import { LiveRecentPhotosStrip } from '@/components/live-recent-photos-strip';
import { Avatar } from '@/components/ui/avatar';
import { Card } from '@/components/ui/card';
import { SectionErrorBoundary } from '@/components/ui/section-error-boundary';
import { formatPoints } from '@/constants/entry-meta';
import { Radius, type ThemeColor } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { LivePeriodStatus } from '@/lib/intelligence';
import { useSaved, type SavedItemKind } from '@/store/saved-store';
import type { RankingRow } from '@/types/models';

type IoniconName = keyof typeof Ionicons.glyphMap;

type SocialRightRailProps = {
  className: string;
  ranking: RankingRow[];
  canViewAll: boolean;
  currentStudentId: string | null;
  isSubjectTeacher?: boolean;
  livePeriod?: LivePeriodStatus;
  todayDutyGroup?: string;
  myPoints?: number | null;
  mySpeeches?: number | null;
  onOpenAnalyticsTab?: () => void;
};

const RANK_TONES: { fg: ThemeColor; bg: ThemeColor }[] = [
  { fg: 'gold', bg: 'goldSoft' },
  { fg: 'silver', bg: 'silverSoft' },
  { fg: 'bronze', bg: 'bronzeSoft' },
];

function iconForSavedKind(kind: SavedItemKind): {
  icon: IoniconName;
  color: ThemeColor;
  soft: ThemeColor;
} {
  switch (kind) {
    case 'announcement':
      return { icon: 'megaphone-outline', color: 'accent', soft: 'accentSoft' };
    case 'photo':
      return { icon: 'image-outline', color: 'purple', soft: 'purpleSoft' };
    case 'resource':
      return { icon: 'document-text-outline', color: 'success', soft: 'successSoft' };
    case 'kudos':
      return { icon: 'heart-outline', color: 'danger', soft: 'dangerSoft' };
    case 'poll':
      return { icon: 'bar-chart-outline', color: 'purple', soft: 'purpleSoft' };
    case 'entry':
    default:
      return { icon: 'trophy-outline', color: 'warning', soft: 'warningSoft' };
  }
}

/**
 * Sticky Right Social Widgets Rail rendered on Desktop Web (`>= 1180px`):
 * - Thời khóa biểu lớp (`LiveRecentPhotosStrip`)
 * - Lịch kiểm tra sắp tới (`ExamCountdownStrip`)
 * - Bảng vàng Top 3 lớp (mini leaderboard with 1-tap expand)
 * - Kho Đã Lưu gần đây (latest 3 bookmarked items + `/saved` jump)
 */
export const SocialRightRail = memo(function SocialRightRail({
  className,
  ranking,
  canViewAll,
  currentStudentId,
  isSubjectTeacher = false,
  livePeriod,
  todayDutyGroup,
  myPoints,
  mySpeeches,
  onOpenAnalyticsTab,
}: SocialRightRailProps) {
  const theme = useTheme();
  const { items: savedItems, count: savedCount } = useSaved();

  const topThree = ranking.slice(0, 3);
  const recentSaved = savedItems.slice(0, 3);
  const shortClass = className.trim() || '10T4';

  const handleOpenAllRanking = () => {
    if (onOpenAnalyticsTab) {
      onOpenAnalyticsTab();
      return;
    }
    router.push('/(tabs)/students' as never);
  };

  return (
    <View style={styles.rail}>
      {/* 1. Official Timetable Photo Board */}
      <SectionErrorBoundary compact title="Bảng Thời Khóa Biểu">
        <LiveRecentPhotosStrip />
      </SectionErrorBoundary>

      {/* 2. Upcoming Exam Countdown Strip (returns null when empty) */}
      <SectionErrorBoundary compact title="Lịch kiểm tra sắp tới">
        <ExamCountdownStrip />
      </SectionErrorBoundary>

      {/* 3. Bảng vàng Top 3 lớp (GVCN) OR Tóm tắt cá nhân / lịch học nhanh (Học sinh & GV Bộ môn) */}
      {canViewAll ? (
        <Card style={styles.widgetCard}>
          <View style={styles.widgetHeader}>
            <View style={styles.widgetTitleRow}>
              <View style={[styles.widgetIconBadge, { backgroundColor: theme.goldSoft }]}>
                <Ionicons name="trophy" size={14} color={theme.gold} />
              </View>
              <Text style={[styles.widgetTitle, { color: theme.text }]} numberOfLines={1}>
                {`Bảng vàng Top 3 ${shortClass}`}
              </Text>
            </View>
            <Pressable
              onPress={handleOpenAllRanking}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Xem tất cả bảng xếp hạng lớp"
              style={({ pressed }) => [pressed && styles.pressed]}>
              <Text style={[styles.widgetLink, { color: theme.accentText }]}>Xem tất cả →</Text>
            </Pressable>
          </View>

          {topThree.length === 0 || topThree.every((r) => r.points === 0) ? (
            <View style={[styles.emptyBox, { backgroundColor: theme.backgroundElement }]}>
              <Text style={[styles.emptyText, { color: theme.textMuted }]}>
                Chưa có điểm thi đua tuần này.
              </Text>
              <Pressable
                onPress={() => router.push('/entry-form' as never)}
                accessibilityRole="button"
                style={({ pressed }) => [pressed && styles.pressed]}>
                <Text style={[styles.emptyCta, { color: theme.accentText }]}>Ghi nhận điểm →</Text>
              </Pressable>
            </View>
          ) : (
            <View style={styles.listStack}>
              {topThree.map((row, index) => {
                const tone = RANK_TONES[index] ?? RANK_TONES[2];
                const canOpen = Boolean(canViewAll || row.student.id === currentStudentId);
                const metaSub = row.student.group || row.student.position || `Lớp ${shortClass}`;

                return (
                  <Pressable
                    key={row.student.id}
                    disabled={!canOpen}
                    onPress={() =>
                      router.push({
                        pathname: '/student/[id]',
                        params: { id: row.student.id },
                      } as never)
                    }
                    accessibilityRole={canOpen ? 'button' : undefined}
                    accessibilityLabel={
                      canOpen ? `Hạng ${row.rank}: ${row.student.name}` : undefined
                    }
                    style={({ pressed }) => [
                      styles.leaderRow,
                      { backgroundColor: theme.backgroundElement },
                      pressed && canOpen && styles.pressed,
                    ]}>
                    <View style={[styles.rankPill, { backgroundColor: theme[tone.bg] }]}>
                      <Text style={[styles.rankText, { color: theme[tone.fg] }]}>
                        {`#${row.rank}`}
                      </Text>
                    </View>

                    <Avatar name={row.student.name} size={32} />

                    <View style={styles.rowTextCol}>
                      <Text style={[styles.rowTitle, { color: theme.text }]} numberOfLines={1}>
                        {row.student.name}
                      </Text>
                      <Text style={[styles.rowSub, { color: theme.textMuted }]} numberOfLines={1}>
                        {metaSub}
                      </Text>
                    </View>

                    <View style={[styles.pointsBadge, { backgroundColor: theme.accentSoft }]}>
                      <Text style={[styles.pointsText, { color: theme.accentText }]}>
                        {`${formatPoints(row.points)}đ`}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          )}
        </Card>
      ) : (
        <Card style={styles.widgetCard}>
          <View style={styles.widgetHeader}>
            <View style={styles.widgetTitleRow}>
              <View style={[styles.widgetIconBadge, { backgroundColor: theme.accentSoft }]}>
                <Ionicons name="sparkles" size={14} color={theme.accent} />
              </View>
              <Text style={[styles.widgetTitle, { color: theme.text }]} numberOfLines={1}>
                {isSubjectTeacher ? `Lối tắt lớp ${shortClass}` : 'Góc cá nhân của bạn'}
              </Text>
            </View>
            <Pressable
              onPress={handleOpenAllRanking}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Xem thống kê"
              style={({ pressed }) => [pressed && styles.pressed]}>
              <Text style={[styles.widgetLink, { color: theme.accentText }]}>Thống kê →</Text>
            </Pressable>
          </View>

          <View style={styles.listStack}>
            {livePeriod ? (
              <Pressable
                onPress={() => router.push('/schedule' as never)}
                accessibilityRole="button"
                accessibilityLabel="Xem Thời khóa biểu hôm nay"
                style={({ pressed }) => [
                  styles.savedRow,
                  { backgroundColor: theme.backgroundElement },
                  pressed && styles.pressed,
                ]}>
                <View style={[styles.savedKindIcon, { backgroundColor: theme.accentSoft }]}>
                  <Ionicons name="calendar-outline" size={14} color={theme.accent} />
                </View>
                <View style={styles.rowTextCol}>
                  <Text style={[styles.rowTitle, { color: theme.text }]} numberOfLines={1}>
                    {livePeriod.title}
                  </Text>
                  <Text style={[styles.rowSub, { color: theme.textMuted }]} numberOfLines={1}>
                    {livePeriod.badge}
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={14} color={theme.textMuted} />
              </Pressable>
            ) : null}

            {todayDutyGroup ? (
              <Pressable
                onPress={() => router.push('/attendance' as never)}
                accessibilityRole="button"
                accessibilityLabel={`Trực nhật hôm nay: ${todayDutyGroup}`}
                style={({ pressed }) => [
                  styles.savedRow,
                  { backgroundColor: theme.backgroundElement },
                  pressed && styles.pressed,
                ]}>
                <View style={[styles.savedKindIcon, { backgroundColor: theme.warningSoft }]}>
                  <Ionicons name="sparkles-outline" size={14} color={theme.warning} />
                </View>
                <View style={styles.rowTextCol}>
                  <Text style={[styles.rowTitle, { color: theme.text }]} numberOfLines={1}>
                    {`Trực nhật: ${todayDutyGroup}`}
                  </Text>
                  <Text style={[styles.rowSub, { color: theme.textMuted }]} numberOfLines={1}>
                    Xem lịch trực nhật & chuyên cần
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={14} color={theme.textMuted} />
              </Pressable>
            ) : null}

            {!isSubjectTeacher ? (
              <Pressable
                onPress={() => router.push('/study' as never)}
                accessibilityRole="button"
                accessibilityLabel="Xem điểm cá nhân và Stamp phát biểu"
                style={({ pressed }) => [
                  styles.savedRow,
                  { backgroundColor: theme.backgroundElement },
                  pressed && styles.pressed,
                ]}>
                <View style={[styles.savedKindIcon, { backgroundColor: theme.successSoft }]}>
                  <Ionicons name="ribbon-outline" size={14} color={theme.success} />
                </View>
                <View style={styles.rowTextCol}>
                  <Text style={[styles.rowTitle, { color: theme.text }]} numberOfLines={1}>
                    {`${formatPoints(myPoints ?? 0)} điểm · ${mySpeeches ?? 0} stamps`}
                  </Text>
                  <Text style={[styles.rowSub, { color: theme.textMuted }]} numberOfLines={1}>
                    Thành tích & phát biểu cá nhân
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={14} color={theme.textMuted} />
              </Pressable>
            ) : (
              <Pressable
                onPress={() => router.push('/study' as never)}
                accessibilityRole="button"
                accessibilityLabel="Ghi nhận Stamp phát biểu"
                style={({ pressed }) => [
                  styles.savedRow,
                  { backgroundColor: theme.backgroundElement },
                  pressed && styles.pressed,
                ]}>
                <View style={[styles.savedKindIcon, { backgroundColor: theme.successSoft }]}>
                  <Ionicons name="book-outline" size={14} color={theme.success} />
                </View>
                <View style={styles.rowTextCol}>
                  <Text style={[styles.rowTitle, { color: theme.text }]} numberOfLines={1}>
                    Chấm Stamp phát biểu
                  </Text>
                  <Text style={[styles.rowSub, { color: theme.textMuted }]} numberOfLines={1}>
                    1 phát biểu = +0,25đ môn học
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={14} color={theme.textMuted} />
              </Pressable>
            )}
          </View>
        </Card>
      )}

      {/* 4. Kho Đã Lưu gần đây */}
      <Card style={styles.widgetCard}>
        <View style={styles.widgetHeader}>
          <View style={styles.widgetTitleRow}>
            <View style={[styles.widgetIconBadge, { backgroundColor: theme.accentSoft }]}>
              <Ionicons name="bookmark" size={14} color={theme.accent} />
            </View>
            <Text style={[styles.widgetTitle, { color: theme.text }]} numberOfLines={1}>
              Kho Đã Lưu gần đây
            </Text>
          </View>
          {savedCount > 0 ? (
            <View style={[styles.countPill, { backgroundColor: theme.accentSoft }]}>
              <Text style={[styles.countPillText, { color: theme.accentText }]}>
                {savedCount > 99 ? '99+' : String(savedCount)}
              </Text>
            </View>
          ) : null}
        </View>

        {recentSaved.length === 0 ? (
          <Text style={[styles.savedEmptyCopy, { color: theme.textMuted }]}>
            Nhấn Lưu trên bất kỳ bài viết, ảnh lớp hoặc tài liệu nào để truy cập lại ngay tại đây.
          </Text>
        ) : (
          <View style={styles.listStack}>
            {recentSaved.map((saved) => {
              const meta = iconForSavedKind(saved.kind);
              return (
                <Pressable
                  key={saved.id}
                  onPress={() =>
                    saved.routeParams
                      ? router.push({
                          pathname: saved.route,
                          params: saved.routeParams,
                        } as never)
                      : router.push(saved.route as never)
                  }
                  accessibilityRole="button"
                  accessibilityLabel={`Mở mục đã lưu ${saved.title}`}
                  style={({ pressed }) => [
                    styles.savedRow,
                    { backgroundColor: theme.backgroundElement },
                    pressed && styles.pressed,
                  ]}>
                  <View style={[styles.savedKindIcon, { backgroundColor: theme[meta.soft] }]}>
                    <Ionicons name={meta.icon} size={14} color={theme[meta.color]} />
                  </View>
                  <View style={styles.rowTextCol}>
                    <Text style={[styles.rowTitle, { color: theme.text }]} numberOfLines={1}>
                      {saved.title}
                    </Text>
                    <Text style={[styles.rowSub, { color: theme.textMuted }]} numberOfLines={1}>
                      {saved.subtitle || saved.author || 'Đã lưu vào kho cá nhân'}
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={14} color={theme.textMuted} />
                </Pressable>
              );
            })}
          </View>
        )}

        <Pressable
          onPress={() => router.push('/saved' as never)}
          accessibilityRole="button"
          accessibilityLabel="Mở Kho Lưu Trữ"
          style={({ pressed }) => [
            styles.vaultBtn,
            { backgroundColor: theme.accentSoft, borderColor: theme.border },
            pressed && styles.pressed,
          ]}>
          <Ionicons name="folder-open-outline" size={15} color={theme.accentText} />
          <Text style={[styles.vaultBtnText, { color: theme.accentText }]}>
            Mở Kho Lưu Trữ →
          </Text>
        </Pressable>
      </Card>
    </View>
  );
});

const styles = StyleSheet.create({
  rail: {
    width: '100%',
    gap: 14,
    paddingBottom: 16,
  },
  widgetCard: {
    padding: 14,
    gap: 11,
  },
  widgetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  widgetTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  widgetIconBadge: {
    width: 26,
    height: 26,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  widgetTitle: {
    fontSize: 13.5,
    fontWeight: '800',
    letterSpacing: -0.2,
    flexShrink: 1,
  },
  widgetLink: {
    fontSize: 11.5,
    fontWeight: '800',
    flexShrink: 0,
  },
  countPill: {
    minWidth: 22,
    height: 20,
    paddingHorizontal: 6,
    borderRadius: Radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  countPillText: {
    fontSize: 10.5,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  listStack: {
    gap: 7,
  },
  leaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 9,
    paddingVertical: 8,
    borderRadius: Radius.sm,
  },
  rankPill: {
    width: 26,
    height: 24,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  rankText: {
    fontSize: 11,
    fontWeight: '900',
    fontVariant: ['tabular-nums'],
  },
  rowTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  rowTitle: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  rowSub: {
    fontSize: 11,
    fontWeight: '600',
  },
  pointsBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3.5,
    borderRadius: Radius.pill,
    flexShrink: 0,
  },
  pointsText: {
    fontSize: 11.5,
    fontWeight: '900',
    fontVariant: ['tabular-nums'],
  },
  emptyBox: {
    padding: 12,
    borderRadius: Radius.sm,
    alignItems: 'center',
    gap: 6,
  },
  emptyText: {
    fontSize: 12,
    fontWeight: '600',
    textAlign: 'center',
  },
  emptyCta: {
    fontSize: 12,
    fontWeight: '800',
  },
  savedEmptyCopy: {
    fontSize: 12,
    lineHeight: 17.5,
    fontWeight: '500',
  },
  savedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 9,
    paddingVertical: 8,
    borderRadius: Radius.sm,
  },
  savedKindIcon: {
    width: 28,
    height: 28,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  vaultBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderRadius: Radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
  },
  vaultBtnText: {
    fontSize: 12.5,
    fontWeight: '800',
  },
  pressed: {
    opacity: 0.78,
  },
});
