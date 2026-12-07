import Ionicons from '@expo/vector-icons/Ionicons';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { memo, useSyncExternalStore } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { MaxContentWidth, Radius, Shadow } from '@/constants/theme';
import { useIsDark, useTheme } from '@/hooks/use-theme';
import { isProVaultUnlocked, subscribeProVault } from '@/lib/pro-vault';
import { useClassStore } from '@/store/class-store';

type IoniconName = keyof typeof Ionicons.glyphMap;

type TabMeta = {
  name: string;
  label: string;
  icon: IoniconName;
  activeIcon: IoniconName;
};

const TAB_ITEMS: TabMeta[] = [
  { name: 'index', label: 'Trang chủ', icon: 'home-outline', activeIcon: 'home' },
  { name: 'bulletin', label: 'Bảng tin', icon: 'newspaper-outline', activeIcon: 'newspaper' },
  { name: 'students', label: 'Lớp', icon: 'people-outline', activeIcon: 'people' },
  { name: 'feed', label: 'Nhật ký', icon: 'sparkles-outline', activeIcon: 'sparkles' },
  { name: 'tools', label: 'Tiện ích', icon: 'grid-outline', activeIcon: 'grid' },
  { name: 'settings', label: 'Cài đặt', icon: 'settings-outline', activeIcon: 'settings' },
  { name: 'pro', label: 'Pro', icon: 'diamond-outline', activeIcon: 'diamond' },
];

const TAB_ITEMS_BY_NAME = new Map<string, TabMeta>(TAB_ITEMS.map((item) => [item.name, item]));

const WEB_FROST_STYLE: ViewStyle | undefined =
  Platform.OS === 'web'
    ? ({
        backdropFilter: 'blur(18px)',
        WebkitBackdropFilter: 'blur(18px)',
      } as unknown as ViewStyle)
    : undefined;

/**
 * Sleek, minimalist Social Bottom Navigation Bar shared across mobile and web.
 * Full-width frosted bar on mobile; centered floating social dock (maxWidth 680) on desktop web.
 */
export const AppTabBar = memo(function AppTabBar({
  state,
}: {
  state: { index: number; routes: { key: string; name: string }[] };
}) {
  const theme = useTheme();
  const isDark = useIsDark();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { role, totals, unreadAnnouncementsCount } = useClassStore();
  const proUnlocked = useSyncExternalStore(
    subscribeProVault,
    isProVaultUnlocked,
    isProVaultUnlocked,
  );

  const isWeb = Platform.OS === 'web';
  const isDesktopDock = isWeb && width >= 720;
  const isCompact = width < 380;

  const barBg = isDark ? 'rgba(19, 23, 32, 0.93)' : 'rgba(255, 255, 255, 0.94)';
  const labelFontSize = isCompact ? 9.5 : isDesktopDock ? 11 : 10;

  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.wrap,
        isDesktopDock
          ? [styles.wrapDock, { paddingBottom: Math.max(insets.bottom, 12) }]
          : styles.wrapMobile,
      ]}>
      <View
        style={[
          styles.bar,
          WEB_FROST_STYLE,
          isDesktopDock
            ? [
                styles.barDock,
                Shadow.floating,
                {
                  backgroundColor: barBg,
                  borderColor: theme.border,
                },
              ]
            : [
                styles.barMobile,
                {
                  backgroundColor: barBg,
                  borderTopColor: theme.border,
                  paddingHorizontal: isCompact ? 2 : 4,
                  paddingBottom: Math.max(insets.bottom, 6),
                },
              ],
        ]}>
        {state.routes.map((route, index) => {
          const item = TAB_ITEMS_BY_NAME.get(route.name);
          if (!item) return null;

          const focused = state.index === index;
          const isPro = route.name === 'pro';
          const badgeCount =
            route.name === 'feed' && role === 'teacher'
              ? totals.pending
              : route.name === 'bulletin'
                ? unreadAnnouncementsCount
                : 0;

          const activeIconColor = isPro ? theme.gold : theme.accent;
          const activeLabelColor = isPro ? theme.gold : theme.accentText;
          const activePillBg = isPro ? theme.goldSoft : theme.accentSoft;

          const onPress = () => {
            if (focused) return;
            if (!isWeb) Haptics.selectionAsync().catch(() => {});
            router.navigate((route.name === 'index' ? '/' : '/' + route.name) as never);
          };

          return (
            <Pressable
              key={route.key}
              onPress={onPress}
              accessibilityRole="button"
              accessibilityLabel={item.label}
              accessibilityState={focused ? { selected: true } : {}}
              style={({ pressed }) => [styles.item, pressed && styles.itemPressed]}>
              <View
                style={[
                  styles.iconPill,
                  isCompact && styles.iconPillCompact,
                  focused && { backgroundColor: activePillBg },
                ]}>
                <Ionicons
                  name={focused ? item.activeIcon : item.icon}
                  size={20}
                  color={focused ? activeIconColor : theme.textMuted}
                />
                {isPro && !proUnlocked ? (
                  <View
                    style={[
                      styles.proLockDot,
                      isCompact && styles.proLockDotCompact,
                      {
                        backgroundColor: theme.card,
                        borderColor: theme.border,
                      },
                    ]}>
                    <Ionicons
                      name="lock-closed"
                      size={7.5}
                      color={focused ? theme.gold : theme.textMuted}
                    />
                  </View>
                ) : null}
                {badgeCount > 0 ? (
                  <View
                    style={[
                      styles.badge,
                      isCompact && styles.badgeCompact,
                      {
                        backgroundColor: theme.danger,
                        borderColor: theme.card,
                      },
                    ]}>
                    <Text style={styles.badgeText}>{badgeCount > 9 ? '9+' : badgeCount}</Text>
                  </View>
                ) : null}
              </View>
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.85}
                style={[
                  styles.label,
                  {
                    fontSize: labelFontSize,
                    color: focused ? activeLabelColor : theme.textMuted,
                    fontWeight: focused ? '700' : '500',
                  },
                ]}>
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
  },
  wrapMobile: {
    alignItems: 'stretch',
  },
  wrapDock: {
    alignItems: 'center',
    paddingHorizontal: 16,
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  barMobile: {
    width: '100%',
    borderTopWidth: 1,
    paddingTop: 6,
  },
  barDock: {
    width: '100%',
    maxWidth: MaxContentWidth,
    borderRadius: 22,
    borderWidth: 1,
    paddingVertical: 7,
    paddingHorizontal: 8,
  },
  item: {
    flex: 1,
    minWidth: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    paddingVertical: 2,
  },
  itemPressed: {
    opacity: 0.72,
  },
  iconPill: {
    width: 44,
    height: 28,
    borderRadius: Radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconPillCompact: {
    width: 38,
    height: 26,
  },
  proLockDot: {
    position: 'absolute',
    bottom: 1,
    right: 6,
    width: 13,
    height: 13,
    borderRadius: 6.5,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  proLockDotCompact: {
    right: 3,
  },
  badge: {
    position: 'absolute',
    top: -3,
    right: 3,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 1.5,
    paddingHorizontal: 3.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeCompact: {
    right: 0,
  },
  badgeText: {
    color: '#FFFFFF',
    fontSize: 9,
    fontWeight: '800',
    lineHeight: 11,
  },
  label: {
    letterSpacing: -0.2,
    lineHeight: 13,
    textAlign: 'center',
    maxWidth: '100%',
  },
});
