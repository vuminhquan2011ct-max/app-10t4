import Ionicons from '@expo/vector-icons/Ionicons';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { memo } from 'react';
import { Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { useCommandPalette } from '@/components/command-palette';
import { Avatar } from '@/components/ui/avatar';
import type { AvatarFrame } from '@/constants/decor-meta';
import { Radius, Shadow } from '@/constants/theme';
import { useBrandGradient, useIsDark, useTheme, useThemePreference } from '@/hooks/use-theme';
import { useClassSync } from '@/store/class-store';
import { useSaved } from '@/store/saved-store';

type SocialTopBarProps = {
  className: string;
  displayName: string;
  avatarUrl: string | null;
  avatarFrame: AvatarFrame;
  unreadCount: number;
  savedCount?: number;
};

/**
 * Isolated live sync status pill so periodic sync heartbeats never force
 * the rest of the Home Social Feed to re-render.
 */
const SocialSyncPill = memo(function SocialSyncPill() {
  const { syncStatus } = useClassSync();
  const theme = useTheme();

  const isLive = syncStatus === 'synced';
  const dotColor = isLive
    ? theme.success
    : syncStatus === 'syncing'
      ? theme.warning
      : syncStatus === 'offline'
        ? theme.danger
        : theme.textMuted;

  const pillBg = isLive
    ? theme.successSoft
    : syncStatus === 'syncing'
      ? theme.warningSoft
      : syncStatus === 'offline'
        ? theme.dangerSoft
        : theme.backgroundElement;

  const textColor = isLive
    ? theme.success
    : syncStatus === 'syncing'
      ? theme.warning
      : syncStatus === 'offline'
        ? theme.danger
        : theme.textSecondary;

  const label = isLive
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
        { backgroundColor: pillBg },
        pressed && styles.pressed,
      ]}>
      <View style={[styles.syncDot, { backgroundColor: dotColor }]} />
      <Text style={[styles.syncLabel, { color: textColor }]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
});

/**
 * Crisp full-card Facebook / Instagram-style social header bar:
 * - Left: Bold `10T4` gradient wordmark badge + live green sync pill
 * - Center (tablet/desktop): 1-tap rounded social search trigger (`⌘K`)
 * - Right: Circular Search (mobile), Saved Vault with badge, Dark/Light toggle,
 *   Notifications with unread badge, and Avatar shortcut.
 */
export const SocialTopBar = memo(function SocialTopBar({
  className,
  displayName,
  avatarUrl,
  avatarFrame,
  unreadCount,
  savedCount,
}: SocialTopBarProps) {
  const theme = useTheme();
  const brandGradient = useBrandGradient();
  const isDark = useIsDark();
  const { toggleDark } = useThemePreference();
  const { openPalette } = useCommandPalette();
  const { count: storeSavedCount } = useSaved();
  const { width } = useWindowDimensions();

  const effectiveSavedCount = savedCount ?? storeSavedCount;
  const savedBadgeLabel = effectiveSavedCount > 99 ? '99+' : String(effectiveSavedCount);
  const unreadBadgeLabel = unreadCount > 9 ? '9+' : String(unreadCount);
  const hasFrame = Boolean(avatarFrame && avatarFrame !== 'none');
  const wordmark = className.trim() || '10T4';
  const showInlineSearch = width >= 540;
  const isCompact = width < 420;

  return (
    <View
      style={[
        styles.barCard,
        isCompact && styles.barCardCompact,
        Shadow.card,
        { backgroundColor: theme.card, borderColor: theme.border },
      ]}>
      <View style={[styles.left, isCompact && styles.leftCompact]}>
        <LinearGradient
          colors={brandGradient}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={[styles.wordmarkGradient, isCompact && styles.wordmarkGradientCompact]}>
          <Text style={[styles.wordmarkText, isCompact && styles.wordmarkTextCompact]} numberOfLines={1}>
            {wordmark}
          </Text>
        </LinearGradient>
        <SocialSyncPill />
      </View>

      {showInlineSearch ? (
        <Pressable
          onPress={() => openPalette()}
          accessibilityRole="search"
          accessibilityLabel="Tìm kiếm học sinh, thông báo, ảnh Drive, tài liệu"
          style={({ pressed }) => [
            styles.inlineSearch,
            { backgroundColor: theme.backgroundElement, borderColor: theme.border },
            pressed && styles.pressedSoft,
          ]}>
          <Ionicons name="search-outline" size={15} color={theme.textMuted} />
          <Text style={[styles.inlineSearchText, { color: theme.textMuted }]} numberOfLines={1}>
            Tìm kiếm học sinh, thông báo, ảnh...
          </Text>
          {Platform.OS === 'web' ? (
            <View
              style={[
                styles.kbdBadge,
                { backgroundColor: theme.card, borderColor: theme.border },
              ]}>
              <Text style={[styles.kbdText, { color: theme.textSecondary }]}>⌘K</Text>
            </View>
          ) : null}
        </Pressable>
      ) : null}

      <View style={[styles.right, isCompact && styles.rightCompact]}>
        {!showInlineSearch ? (
          <Pressable
            onPress={() => openPalette()}
            accessibilityRole="button"
            accessibilityLabel="Tìm kiếm nhanh"
            hitSlop={4}
            style={({ pressed }) => [
              styles.iconBtn,
              isCompact && styles.iconBtnCompact,
              { backgroundColor: theme.backgroundElement },
              pressed && styles.pressed,
            ]}>
            <Ionicons name="search-outline" size={isCompact ? 16 : 18} color={theme.text} />
          </Pressable>
        ) : null}

        <Pressable
          onPress={() => router.push('/saved' as never)}
          accessibilityRole="button"
          accessibilityLabel={
            effectiveSavedCount > 0
              ? `Kho Đã Lưu, có ${effectiveSavedCount} mục đã lưu`
              : 'Mở Kho Đã Lưu'
          }
          hitSlop={4}
          style={({ pressed }) => [
            styles.iconBtn,
            isCompact && styles.iconBtnCompact,
            {
              backgroundColor:
                effectiveSavedCount > 0 ? theme.accentSoft : theme.backgroundElement,
            },
            pressed && styles.pressed,
          ]}>
          <Ionicons
            name={effectiveSavedCount > 0 ? 'bookmark' : 'bookmark-outline'}
            size={isCompact ? 15.5 : 17}
            color={effectiveSavedCount > 0 ? theme.accent : theme.text}
          />
          {effectiveSavedCount > 0 ? (
            <View
              style={[
                styles.countBadge,
                { backgroundColor: theme.accent, borderColor: theme.card },
              ]}>
              <Text style={[styles.countBadgeText, { color: theme.accentOnFill }]}>
                {savedBadgeLabel}
              </Text>
            </View>
          ) : null}
        </Pressable>

        <Pressable
          onPress={toggleDark}
          accessibilityRole="button"
          accessibilityLabel="Đổi chế độ sáng tối"
          hitSlop={4}
          style={({ pressed }) => [
            styles.iconBtn,
            isCompact && styles.iconBtnCompact,
            { backgroundColor: theme.backgroundElement },
            pressed && styles.pressed,
          ]}>
          <Ionicons
            name={isDark ? 'sunny-outline' : 'moon-outline'}
            size={isCompact ? 16 : 18}
            color={isDark ? theme.warning : theme.text}
          />
        </Pressable>

        <Pressable
          onPress={() => router.push('/bulletin' as never)}
          accessibilityRole="button"
          accessibilityLabel={
            unreadCount > 0
              ? `Thông báo, có ${unreadCount} mục chưa đọc`
              : 'Mở bảng tin thông báo'
          }
          hitSlop={4}
          style={({ pressed }) => [
            styles.iconBtn,
            isCompact && styles.iconBtnCompact,
            { backgroundColor: theme.backgroundElement },
            pressed && styles.pressed,
          ]}>
          <Ionicons name="notifications-outline" size={isCompact ? 16 : 18} color={theme.text} />
          {unreadCount > 0 ? (
            <View
              style={[
                styles.countBadge,
                { backgroundColor: theme.danger, borderColor: theme.card },
              ]}>
              <Text style={styles.unreadBadgeText}>{unreadBadgeLabel}</Text>
            </View>
          ) : null}
        </Pressable>

        <Pressable
          onPress={() => router.push('/settings' as never)}
          accessibilityRole="button"
          accessibilityLabel="Cài đặt tài khoản"
          hitSlop={4}
          style={({ pressed }) => [
            styles.avatarBtn,
            isCompact && styles.avatarBtnCompact,
            pressed && styles.pressed,
          ]}>
          <Avatar
            name={displayName}
            imageUrl={avatarUrl}
            size={isCompact ? (hasFrame ? 26 : 32) : hasFrame ? 30 : 36}
            frame={avatarFrame}
          />
        </Pressable>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  barCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 18,
    borderWidth: 1,
  },
  barCardCompact: {
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  left: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 0,
  },
  leftCompact: {
    gap: 6,
  },
  wordmarkGradient: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  wordmarkGradientCompact: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 10,
  },
  wordmarkText: {
    color: '#FFFFFF',
    fontSize: 17,
    fontWeight: '900',
    letterSpacing: -0.6,
    lineHeight: 20,
  },
  wordmarkTextCompact: {
    fontSize: 15.5,
    lineHeight: 18,
  },
  syncPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: Radius.pill,
  },
  syncDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  syncLabel: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: -0.1,
  },
  inlineSearch: {
    flex: 1,
    minWidth: 120,
    height: 36,
    borderRadius: Radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  inlineSearchText: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '600',
  },
  kbdBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
    flexShrink: 0,
  },
  kbdText: {
    fontSize: 10,
    fontWeight: '800',
  },
  right: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    flexShrink: 0,
  },
  rightCompact: {
    gap: 5,
  },
  iconBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  iconBtnCompact: {
    width: 32,
    height: 32,
    borderRadius: 16,
  },
  countBadge: {
    position: 'absolute',
    top: -3,
    right: -4,
    minWidth: 17,
    height: 17,
    paddingHorizontal: 4,
    borderRadius: 8.5,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  countBadgeText: {
    fontSize: 9.5,
    fontWeight: '900',
    lineHeight: 11,
    fontVariant: ['tabular-nums'],
  },
  unreadBadgeText: {
    color: '#FFFFFF',
    fontSize: 9.5,
    fontWeight: '900',
    lineHeight: 11,
    fontVariant: ['tabular-nums'],
  },
  avatarBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarBtnCompact: {
    width: 32,
    height: 32,
    borderRadius: 16,
  },
  pressed: {
    opacity: 0.78,
    transform: [{ scale: 0.96 }],
  },
  pressedSoft: {
    opacity: 0.86,
  },
});
