import Ionicons from '@expo/vector-icons/Ionicons';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { memo, useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Radius, Shadow } from '@/constants/theme';
import { useBrandGradient, useIsDark } from '@/hooks/use-theme';
import { isValidIsoDate, parseIsoDate, todayIso } from '@/lib/date';
import type { ClassHealthReport, LivePeriodStatus } from '@/lib/intelligence';
import { useSaved } from '@/store/saved-store';
import type { Announcement, ClassTask } from '@/types/models';

type IoniconName = keyof typeof Ionicons.glyphMap;

type SocialStoriesRailProps = {
  livePeriod: LivePeriodStatus;
  announcements: Announcement[];
  tasks: ClassTask[];
  doneTaskIds: Record<string, boolean>;
  weeklySpeeches: number;
  attendanceBadge: string;
  health: ClassHealthReport;
  seatBadge: string;
  coins: number;
  claimableMissionCount: number;
  canClaimLoginReward: boolean;
  savedCount?: number;
};

type VisualStoryCard = {
  id: string;
  title: string;
  metric: string;
  pill?: string;
  icon: IoniconName;
  gradient: [string, string];
  ringAccent: string;
  route: string;
  params?: Record<string, string>;
};

function computeNextExamDays(
  announcements: Announcement[],
  tasks: ClassTask[],
  doneTaskIds: Record<string, boolean>,
): { daysLeft: number | null; route: '/tasks' | '/schedule' } {
  const todayDate = parseIsoDate(todayIso());
  if (!todayDate) return { daysLeft: null, route: '/tasks' };

  let bestDays: number | null = null;
  let bestRoute: '/tasks' | '/schedule' = '/tasks';

  for (const ann of announcements) {
    if (ann.tag !== 'exam' || !ann.eventDate || !isValidIsoDate(ann.eventDate)) continue;
    const target = parseIsoDate(ann.eventDate);
    if (!target) continue;
    const diff = Math.round((target.getTime() - todayDate.getTime()) / 86_400_000);
    if (diff < 0 || diff > 45) continue;
    if (bestDays === null || diff < bestDays) {
      bestDays = diff;
      bestRoute = '/schedule';
    }
  }

  for (const task of tasks) {
    if (doneTaskIds[task.id] || !isValidIsoDate(task.dueDate)) continue;
    const target = parseIsoDate(task.dueDate);
    if (!target) continue;
    const diff = Math.round((target.getTime() - todayDate.getTime()) / 86_400_000);
    if (diff < 0 || diff > 30) continue;
    if (bestDays === null || diff < bestDays) {
      bestDays = diff;
      bestRoute = '/tasks';
    }
  }

  return { daysLeft: bestDays, route: bestRoute };
}

/**
 * Facebook / Instagram-style vertical visual Story cards (`96×126`) with vibrant
 * soft dual-stop gradient backdrops, top floating avatar/icon ring, bold live
 * metric, and crisp bottom title for instant 1-tap navigation.
 */
export const SocialStoriesRail = memo(function SocialStoriesRail({
  livePeriod,
  announcements,
  tasks,
  doneTaskIds,
  weeklySpeeches,
  attendanceBadge,
  health,
  seatBadge,
  coins,
  claimableMissionCount,
  canClaimLoginReward,
  savedCount,
}: SocialStoriesRailProps) {
  const brandGradient = useBrandGradient();
  const isDark = useIsDark();
  const { count: storeSavedCount } = useSaved();
  const effectiveSavedCount = savedCount ?? storeSavedCount;

  const stories = useMemo<VisualStoryCard[]>(() => {
    const nextExam = computeNextExamDays(announcements, tasks, doneTaskIds);
    const hasUrgentExam = nextExam.daysLeft !== null && nextExam.daysLeft <= 3;

    const examMetric =
      nextExam.daysLeft === null
        ? 'Lịch thi'
        : nextExam.daysLeft === 0
          ? 'Hôm nay'
          : nextExam.daysLeft === 1
            ? 'Ngày mai'
            : `${nextExam.daysLeft} ngày`;

    const periodMetric =
      livePeriod.state === 'live' && livePeriod.slot
        ? `Tiết ${livePeriod.slot.period}`
        : livePeriod.slot
          ? `Tiết ${livePeriod.slot.period}`
          : 'TKB lớp';

    const periodTitle = livePeriod.slot?.subject || 'Tiết học';

    const missionMetric =
      claimableMissionCount > 0
        ? `${claimableMissionCount} quà`
        : canClaimLoginReward
          ? 'Nhận quà'
          : `${coins} xu`;

    const savedMetric =
      effectiveSavedCount > 0
        ? `${effectiveSavedCount > 99 ? '99+' : effectiveSavedCount} đã lưu`
        : 'Kho lưu';

    return [
      {
        id: 'live-period',
        title: periodTitle,
        metric: periodMetric,
        pill: livePeriod.state === 'live' ? 'LIVE' : undefined,
        icon: livePeriod.state === 'live' ? 'radio' : 'time',
        gradient:
          livePeriod.state === 'live'
            ? isDark
              ? ['#047857', '#1D4ED8']
              : ['#059669', '#2563EB']
            : brandGradient,
        ringAccent: '#FFFFFF',
        route: '/schedule',
      },
      {
        id: 'exam-countdown',
        title: 'Kiểm tra',
        metric: examMetric,
        pill: hasUrgentExam ? 'Gấp' : undefined,
        icon: 'school',
        gradient: hasUrgentExam
          ? isDark
            ? ['#B91C1C', '#C2410C']
            : ['#EF4444', '#F97316']
          : isDark
            ? ['#B45309', '#BE185D']
            : ['#F59E0B', '#EC4899'],
        ringAccent: '#FEF3C7',
        route: nextExam.route,
      },
      {
        id: 'drive-photos',
        title: 'Ảnh lớp',
        metric: 'Kho ảnh',
        icon: 'images',
        gradient: isDark ? ['#1D4ED8', '#6D28D9'] : ['#2563EB', '#7C3AED'],
        ringAccent: '#DBEAFE',
        route: '/gallery',
      },
      {
        id: 'saved-vault',
        title: 'Kho Đã Lưu',
        metric: savedMetric,
        pill: effectiveSavedCount > 0 ? 'Lưu' : undefined,
        icon: 'bookmark',
        gradient: isDark ? ['#5B21B6', '#BE185D'] : ['#7C3AED', '#EC4899'],
        ringAccent: '#F3E8FF',
        route: '/saved',
      },
      {
        id: 'ai-insights',
        title: health.isFreshStart ? 'Khởi động' : `Hạng ${health.grade}`,
        metric: health.isFreshStart ? 'Mới' : `${health.score}đ`,
        icon: 'analytics',
        gradient: isDark ? ['#0E7490', '#3730A3'] : ['#06B6D4', '#4F46E5'],
        ringAccent: '#CFFAFE',
        route: '/insights',
      },
      {
        id: 'missions-stickers',
        title: 'Nhiệm vụ',
        metric: missionMetric,
        pill: claimableMissionCount > 0 || canClaimLoginReward ? 'Quà!' : undefined,
        icon: 'sparkles',
        gradient: isDark ? ['#9333EA', '#C2410C'] : ['#A855F7', '#F97316'],
        ringAccent: '#FEF3C7',
        route: '/creative',
        params: { tab: 'missions' },
      },
      {
        id: 'study-stamps',
        title: 'Phát biểu',
        metric: weeklySpeeches > 0 ? `${weeklySpeeches} lượt` : '+0,25đ',
        icon: 'book',
        gradient: isDark ? ['#047857', '#0284C7'] : ['#10B981', '#0EA5E9'],
        ringAccent: '#D1FAE5',
        route: '/study',
      },
      {
        id: 'attendance',
        title: 'Điểm danh',
        metric: attendanceBadge,
        icon: 'checkbox',
        gradient: isDark ? ['#0F766E', '#1D4ED8'] : ['#14B8A6', '#2563EB'],
        ringAccent: '#CCFBF1',
        route: '/attendance',
      },
      {
        id: 'seating',
        title: 'Sơ đồ lớp',
        metric: seatBadge,
        icon: 'grid',
        gradient: isDark ? ['#3730A3', '#0369A1'] : ['#4F46E5', '#0284C7'],
        ringAccent: '#E0E7FF',
        route: '/seating',
      },
    ];
  }, [
    livePeriod,
    announcements,
    tasks,
    doneTaskIds,
    weeklySpeeches,
    attendanceBadge,
    health.grade,
    health.score,
    health.isFreshStart,
    seatBadge,
    coins,
    claimableMissionCount,
    canClaimLoginReward,
    effectiveSavedCount,
    brandGradient,
    isDark,
  ]);

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.rail}>
      {stories.map((story) => (
        <Pressable
          key={story.id}
          onPress={() =>
            story.params
              ? router.push({ pathname: story.route, params: story.params } as never)
              : router.push(story.route as never)
          }
          accessibilityRole="button"
          accessibilityLabel={`${story.title}, ${story.metric}`}
          style={({ pressed }) => [
            styles.storyCard,
            Shadow.card,
            pressed && styles.pressed,
          ]}>
          <LinearGradient
            colors={story.gradient}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={StyleSheet.absoluteFill}
          />

          {/* Soft translucent depth accents */}
          <View pointerEvents="none" style={styles.orbTopRight} />
          <LinearGradient
            pointerEvents="none"
            colors={['rgba(15, 23, 42, 0)', 'rgba(15, 23, 42, 0.36)']}
            start={{ x: 0.5, y: 0.25 }}
            end={{ x: 0.5, y: 1 }}
            style={StyleSheet.absoluteFill}
          />

          {/* Top Floating Ring & Optional Status Pill */}
          <View style={styles.topRow}>
            <View style={[styles.avatarRing, { borderColor: story.ringAccent }]}>
              <View style={styles.avatarInner}>
                <Ionicons name={story.icon} size={15} color="#FFFFFF" />
              </View>
            </View>
            {story.pill ? (
              <View style={styles.livePill}>
                <Text style={styles.livePillText} numberOfLines={1}>
                  {story.pill}
                </Text>
              </View>
            ) : null}
          </View>

          {/* Bottom Bold Metric + Crisp Title */}
          <View style={styles.bottomBlock}>
            <Text style={styles.metricText} numberOfLines={1} adjustsFontSizeToFit>
              {story.metric}
            </Text>
            <Text style={styles.titleText} numberOfLines={1}>
              {story.title}
            </Text>
          </View>
        </Pressable>
      ))}
    </ScrollView>
  );
});

const styles = StyleSheet.create({
  rail: {
    gap: 10,
    paddingHorizontal: 1,
    paddingVertical: 2,
  },
  storyCard: {
    width: 96,
    height: 126,
    borderRadius: 18,
    overflow: 'hidden',
    padding: 9,
    justifyContent: 'space-between',
    position: 'relative',
  },
  orbTopRight: {
    position: 'absolute',
    top: -18,
    right: -18,
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 4,
  },
  avatarRing: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 2,
    padding: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarInner: {
    width: '100%',
    height: '100%',
    borderRadius: 14,
    backgroundColor: 'rgba(255, 255, 255, 0.22)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  livePill: {
    backgroundColor: 'rgba(15, 23, 42, 0.42)',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: Radius.pill,
  },
  livePillText: {
    color: '#FFFFFF',
    fontSize: 9,
    fontWeight: '900',
    letterSpacing: 0.3,
  },
  bottomBlock: {
    gap: 2,
  },
  metricText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '900',
    letterSpacing: -0.4,
    lineHeight: 20,
    fontVariant: ['tabular-nums'],
  },
  titleText: {
    color: 'rgba(255, 255, 255, 0.92)',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: -0.1,
  },
  pressed: {
    opacity: 0.86,
    transform: [{ scale: 0.965 }],
  },
});
