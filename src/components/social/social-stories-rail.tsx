import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { memo, useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Radius, type ThemeColor } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { isValidIsoDate, parseIsoDate, todayIso } from '@/lib/date';
import type { ClassHealthReport, LivePeriodStatus } from '@/lib/intelligence';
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
};

type StoryTile = {
  id: string;
  label: string;
  badge: string;
  icon: IoniconName;
  ringColor: ThemeColor;
  softColor: ThemeColor;
  highlight?: boolean;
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
 * Instagram-style horizontal Stories / Highlights rail surfacing live class status
 * and 1-tap shortcuts to the 8 core class hubs.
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
}: SocialStoriesRailProps) {
  const theme = useTheme();

  const stories = useMemo<StoryTile[]>(() => {
    const nextExam = computeNextExamDays(announcements, tasks, doneTaskIds);
    const examBadge =
      nextExam.daysLeft === null
        ? 'Lịch thi'
        : nextExam.daysLeft === 0
          ? 'Hôm nay'
          : nextExam.daysLeft === 1
            ? 'Mai thi'
            : `${nextExam.daysLeft}N nữa`;

    const periodBadge =
      livePeriod.state === 'live'
        ? 'LIVE'
        : livePeriod.slot
          ? `Tiết ${livePeriod.slot.period}`
          : 'TKB';

    const periodLabel = livePeriod.slot?.subject || 'Tiết học';

    const missionBadge =
      claimableMissionCount > 0
        ? `${claimableMissionCount} quà`
        : canClaimLoginReward
          ? 'Quà!'
          : `${coins} xu`;

    return [
      {
        id: 'live-period',
        label: periodLabel,
        badge: periodBadge,
        icon: livePeriod.state === 'live' ? 'radio' : 'time-outline',
        ringColor:
          livePeriod.state === 'live'
            ? 'success'
            : livePeriod.state === 'next'
              ? 'accent'
              : 'textMuted',
        softColor:
          livePeriod.state === 'live'
            ? 'successSoft'
            : livePeriod.state === 'next'
              ? 'accentSoft'
              : 'backgroundElement',
        highlight: livePeriod.state === 'live',
        route: '/schedule',
      },
      {
        id: 'exam-countdown',
        label: 'Đếm ngược',
        badge: examBadge,
        icon: 'school-outline',
        ringColor:
          nextExam.daysLeft !== null && nextExam.daysLeft <= 3 ? 'danger' : 'warning',
        softColor:
          nextExam.daysLeft !== null && nextExam.daysLeft <= 3 ? 'dangerSoft' : 'warningSoft',
        highlight: nextExam.daysLeft !== null && nextExam.daysLeft <= 3,
        route: nextExam.route,
      },
      {
        id: 'drive-photos',
        label: 'Ảnh Drive',
        badge: 'Kho ảnh',
        icon: 'images-outline',
        ringColor: 'accent',
        softColor: 'accentSoft',
        route: '/gallery',
      },
      {
        id: 'missions-stickers',
        label: 'Nhiệm vụ',
        badge: missionBadge,
        icon: 'sparkles-outline',
        ringColor: claimableMissionCount > 0 || canClaimLoginReward ? 'warning' : 'purple',
        softColor:
          claimableMissionCount > 0 || canClaimLoginReward ? 'warningSoft' : 'purpleSoft',
        highlight: claimableMissionCount > 0 || canClaimLoginReward,
        route: '/creative',
        params: { tab: 'missions' },
      },
      {
        id: 'study-stamps',
        label: 'Phát biểu',
        badge: weeklySpeeches > 0 ? `${weeklySpeeches} ✦` : '+0,25đ',
        icon: 'book-outline',
        ringColor: 'success',
        softColor: 'successSoft',
        route: '/study',
      },
      {
        id: 'attendance',
        label: 'Điểm danh',
        badge: attendanceBadge,
        icon: 'checkbox-outline',
        ringColor: 'accent',
        softColor: 'accentSoft',
        route: '/attendance',
      },
      {
        id: 'ai-insights',
        label: 'Trợ lý AI',
        badge: `Hạng ${health.grade}`,
        icon: 'analytics-outline',
        ringColor: 'purple',
        softColor: 'purpleSoft',
        route: '/insights',
      },
      {
        id: 'seating',
        label: 'Sơ đồ lớp',
        badge: seatBadge,
        icon: 'grid-outline',
        ringColor: 'accent',
        softColor: 'accentSoft',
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
    seatBadge,
    coins,
    claimableMissionCount,
    canClaimLoginReward,
  ]);

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.rail}>
      {stories.map((story) => {
        const ringHex = theme[story.ringColor];
        const softHex = theme[story.softColor];
        return (
          <Pressable
            key={story.id}
            onPress={() =>
              story.params
                ? router.push({ pathname: story.route, params: story.params } as never)
                : router.push(story.route as never)
            }
            accessibilityRole="button"
            accessibilityLabel={`${story.label}, ${story.badge}`}
            style={({ pressed }) => [styles.item, pressed && styles.pressed]}>
            <View style={styles.ringWrap}>
              <View
                style={[
                  styles.ringOuter,
                  {
                    borderColor: ringHex,
                    backgroundColor: theme.card,
                  },
                ]}>
                <View style={[styles.ringInner, { backgroundColor: softHex }]}>
                  <Ionicons name={story.icon} size={22} color={ringHex} />
                </View>
              </View>
              <View
                style={[
                  styles.microBadge,
                  {
                    backgroundColor: story.highlight ? ringHex : theme.card,
                    borderColor: story.highlight ? theme.background : theme.border,
                  },
                ]}>
                <Text
                  style={[
                    styles.microBadgeText,
                    { color: story.highlight ? theme.accentOnFill : theme.text },
                  ]}
                  numberOfLines={1}>
                  {story.badge}
                </Text>
              </View>
            </View>
            <Text style={[styles.label, { color: theme.textSecondary }]} numberOfLines={1}>
              {story.label}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
});

const styles = StyleSheet.create({
  rail: {
    gap: 12,
    paddingHorizontal: 2,
    paddingVertical: 2,
  },
  item: {
    width: 68,
    alignItems: 'center',
    gap: 6,
  },
  ringWrap: {
    position: 'relative',
    alignItems: 'center',
    paddingBottom: 6,
  },
  ringOuter: {
    width: 58,
    height: 58,
    borderRadius: 29,
    borderWidth: 2,
    padding: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ringInner: {
    width: '100%',
    height: '100%',
    borderRadius: 25,
    alignItems: 'center',
    justifyContent: 'center',
  },
  microBadge: {
    position: 'absolute',
    bottom: 0,
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: Radius.pill,
    borderWidth: 1,
    maxWidth: 66,
  },
  microBadgeText: {
    fontSize: 9.5,
    fontWeight: '800',
    letterSpacing: -0.1,
  },
  label: {
    fontSize: 11,
    fontWeight: '600',
    textAlign: 'center',
  },
  pressed: {
    opacity: 0.78,
    transform: [{ scale: 0.96 }],
  },
});
