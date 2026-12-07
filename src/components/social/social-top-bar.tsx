import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useCommandPalette } from '@/components/command-palette';
import { Avatar } from '@/components/ui/avatar';
import type { AvatarFrame } from '@/constants/decor-meta';
import { Radius, Spacing } from '@/constants/theme';
import { useIsDark, useTheme, useThemePreference } from '@/hooks/use-theme';
import { useClassSync } from '@/store/class-store';

type SocialTopBarProps = {
  className: string;
  displayName: string;
  avatarUrl: string | null;
  avatarFrame: AvatarFrame;
  unreadCount: number;
};

/**
 * Isolated live sync dot & label pill so periodic sync heartbeats never
 * force the rest of the Home screen to re-render.
 */
const SocialSyncPill = memo(function SocialSyncPill() {
  const { syncStatus } = useClassSync();
  const theme = useTheme();

  const dotColor =
    syncStatus === 'synced'
      ? theme.success
      : syncStatus === 'syncing'
        ? theme.warning
        : syncStatus === 'offline'
          ? theme.danger
          : theme.textMuted;

  const label =
    syncStatus === 'synced'
      ? 'Live'
      : syncStatus === 'syncing'
        ? 'Đang tải'
        : syncStatus === 'offline'
          ? 'Offline'
          : 'Local';

  return (
    <Pressable
      onPress={() => router.push('/settings' as never)}
      accessibilityRole="button"
      accessibilityLabel={`Trạng thái đồng bộ: ${label}`}
      style={({ pressed }) => [
        styles.syncPill,
        { backgroundColor: theme.backgroundElement, borderColor: theme.border },
        pressed && styles.pressed,
      ]}>
      <View style={[styles.syncDot, { backgroundColor: dotColor }]} />
      <Text style={[styles.syncLabel, { color: theme.textSecondary }]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
});

/**
 * Clean minimalist social top bar: `10T4` wordmark + live sync pill on the left;
 * Search, Light/Dark toggle, Bulletin notifications with unread dot, and compact
 * Avatar shortcut on the right.
 */
export const SocialTopBar = memo(function SocialTopBar({
  className,
  displayName,
  avatarUrl,
  avatarFrame,
  unreadCount,
}: SocialTopBarProps) {
  const theme = useTheme();
  const isDark = useIsDark();
  const { toggleDark } = useThemePreference();
  const { openPalette } = useCommandPalette();

  const hasFrame = Boolean(avatarFrame && avatarFrame !== 'none');
  const wordmark = className.trim() || '10T4';

  return (
    <View style={styles.bar}>
      <View style={styles.left}>
        <View style={styles.brandRow}>
          <Text style={[styles.wordmark, { color: theme.text }]} numberOfLines={1}>
            {wordmark}
          </Text>
          <View style={[styles.brandDot, { backgroundColor: theme.accent }]} />
        </View>
        <SocialSyncPill />
      </View>

      <View style={styles.right}>
        <Pressable
          onPress={openPalette}
          accessibilityRole="button"
          accessibilityLabel="Tìm kiếm nhanh"
          hitSlop={4}
          style={({ pressed }) => [
            styles.iconBtn,
            { backgroundColor: theme.backgroundElement, borderColor: theme.border },
            pressed && styles.pressed,
          ]}>
          <Ionicons name="search-outline" size={18} color={theme.text} />
        </Pressable>

        <Pressable
          onPress={toggleDark}
          accessibilityRole="button"
          accessibilityLabel="Đổi chế độ sáng tối"
          hitSlop={4}
          style={({ pressed }) => [
            styles.iconBtn,
            { backgroundColor: theme.backgroundElement, borderColor: theme.border },
            pressed && styles.pressed,
          ]}>
          <Ionicons
            name={isDark ? 'sunny-outline' : 'moon-outline'}
            size={18}
            color={theme.text}
          />
        </Pressable>

        <Pressable
          onPress={() => router.push('/bulletin' as never)}
          accessibilityRole="button"
          accessibilityLabel={
            unreadCount > 0
              ? `Bảng tin, có ${unreadCount} thông báo chưa đọc`
              : 'Mở bảng tin thông báo'
          }
          hitSlop={4}
          style={({ pressed }) => [
            styles.iconBtn,
            { backgroundColor: theme.backgroundElement, borderColor: theme.border },
            pressed && styles.pressed,
          ]}>
          <Ionicons name="notifications-outline" size={18} color={theme.text} />
          {unreadCount > 0 ? (
            <View
              style={[
                styles.unreadDot,
                { backgroundColor: theme.danger, borderColor: theme.background },
              ]}
            />
          ) : null}
        </Pressable>

        <Pressable
          onPress={() => router.push('/settings' as never)}
          accessibilityRole="button"
          accessibilityLabel="Cài đặt tài khoản"
          hitSlop={4}
          style={({ pressed }) => [styles.avatarBtn, pressed && styles.pressed]}>
          <Avatar
            name={displayName}
            imageUrl={avatarUrl}
            size={hasFrame ? 30 : 36}
            frame={avatarFrame}
          />
        </Pressable>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    paddingHorizontal: 2,
    paddingVertical: 2,
  },
  left: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    flexShrink: 1,
    minWidth: 0,
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 2,
  },
  wordmark: {
    fontSize: 24,
    fontWeight: '900',
    letterSpacing: -0.9,
    lineHeight: 28,
  },
  brandDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    marginBottom: 5,
  },
  syncPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: Radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  syncDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  syncLabel: {
    fontSize: 11,
    fontWeight: '700',
  },
  right: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  unreadDot: {
    position: 'absolute',
    top: 5,
    right: 6,
    width: 9,
    height: 9,
    borderRadius: 4.5,
    borderWidth: 1.5,
  },
  avatarBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    opacity: 0.78,
    transform: [{ scale: 0.96 }],
  },
});
