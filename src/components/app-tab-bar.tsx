import Ionicons from '@expo/vector-icons/Ionicons';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { memo, useSyncExternalStore } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useCommandPalette } from '@/components/command-palette';
import { DESKTOP_SIDEBAR_BREAKPOINT, DESKTOP_SIDEBAR_WIDTH } from '@/components/ui/screen';
import { MaxContentWidth, Radius, Shadow } from '@/constants/theme';
import { useIsDark, useTheme } from '@/hooks/use-theme';
import { isProVaultUnlocked, subscribeProVault } from '@/lib/pro-vault';
import { useClassStore } from '@/store/class-store';
import { useSaved } from '@/store/saved-store';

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
 * Responsive Social Navigation Shell shared across mobile and web:
 * - Desktop Web (`>= 1024px`): fixed Left Social Navigation Sidebar (`232px` wide)
 *   with Brand header, Search pill (`⌘K`), 7 nav tabs, Kho Đã Lưu link, and primary CTA.
 * - Tablet Web (`720..1023px`): centered floating frosted social dock (`maxWidth 680`).
 * - Mobile (`< 720px`): full-width frosted bottom navigation bar (zero clipping at 360px+).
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
  const { openPalette } = useCommandPalette();
  const { count: savedCount } = useSaved();
  const { classInfo, role, totals, unreadAnnouncementsCount, canPostAnnouncements } =
    useClassStore();
  const proUnlocked = useSyncExternalStore(
    subscribeProVault,
    isProVaultUnlocked,
    isProVaultUnlocked,
  );

  const isWeb = Platform.OS === 'web';
  const isDesktopSidebar = isWeb && width >= DESKTOP_SIDEBAR_BREAKPOINT;
  const isDesktopDock = isWeb && width >= 720 && !isDesktopSidebar;
  const isCompact = width < 380;

  const barBg = isDark ? 'rgba(19, 23, 32, 0.93)' : 'rgba(255, 255, 255, 0.94)';

  if (isDesktopSidebar) {
    const classShortName = classInfo?.name?.trim() || '10T4';

    return (
      <View
        style={[
          styles.sidebarWrap,
          WEB_FROST_STYLE,
          {
            backgroundColor: barBg,
            borderRightColor: theme.border,
          },
        ]}>
        {/* Brand Header */}
        <Pressable
          onPress={() => router.navigate('/' as never)}
          accessibilityRole="button"
          accessibilityLabel={`Trang chủ ${classShortName}`}
          style={({ pressed }) => [styles.brandHeader, pressed && styles.itemPressed]}>
          <View style={[styles.brandBadge, { backgroundColor: theme.accent }]}>
            <Text style={[styles.brandBadgeText, { color: theme.accentOnFill }]}>
              {classShortName.slice(0, 4)}
            </Text>
          </View>
          <View style={styles.brandTexts}>
            <Text style={[styles.brandTitle, { color: theme.text }]} numberOfLines={1}>
              {classShortName}
            </Text>
            <Text style={[styles.brandSubtitle, { color: theme.textMuted }]} numberOfLines={1}>
              Mạng xã hội lớp học
            </Text>
          </View>
        </Pressable>

        {/* 1-Tap Universal Search Trigger Pill */}
        <Pressable
          onPress={() => openPalette()}
          accessibilityRole="button"
          accessibilityLabel="Mở tìm kiếm toàn ứng dụng"
          style={({ pressed }) => [
            styles.sidebarSearchPill,
            {
              backgroundColor: theme.backgroundElement,
              borderColor: theme.border,
            },
            pressed && styles.itemPressed,
          ]}>
          <Ionicons name="search" size={16} color={theme.textMuted} />
          <Text style={[styles.sidebarSearchText, { color: theme.textMuted }]} numberOfLines={1}>
            Tìm kiếm...
          </Text>
          <View style={[styles.shortcutKeycap, { backgroundColor: theme.card, borderColor: theme.border }]}>
            <Text style={[styles.shortcutKeycapText, { color: theme.textSecondary }]}>⌘K</Text>
          </View>
        </Pressable>

        {/* Navigation List */}
        <ScrollView
          style={styles.sidebarNavScroll}
          contentContainerStyle={styles.sidebarNavContent}
          showsVerticalScrollIndicator={false}>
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
              router.navigate((route.name === 'index' ? '/' : '/' + route.name) as never);
            };

            return (
              <Pressable
                key={route.key}
                onPress={onPress}
                accessibilityRole="button"
                accessibilityLabel={item.label}
                accessibilityState={focused ? { selected: true } : {}}
                style={({ pressed }) => [
                  styles.sidebarItem,
                  focused && { backgroundColor: activePillBg },
                  pressed && styles.itemPressed,
                ]}>
                <Ionicons
                  name={focused ? item.activeIcon : item.icon}
                  size={20}
                  color={focused ? activeIconColor : theme.textSecondary}
                />
                <Text
                  numberOfLines={1}
                  style={[
                    styles.sidebarItemLabel,
                    {
                      color: focused ? activeLabelColor : theme.text,
                      fontWeight: focused ? '700' : '500',
                    },
                  ]}>
                  {item.label}
                </Text>

                {isPro && !proUnlocked ? (
                  <View
                    style={[
                      styles.sidebarLockPill,
                      { backgroundColor: theme.backgroundElement, borderColor: theme.border },
                    ]}>
                    <Ionicons
                      name="lock-closed"
                      size={11}
                      color={focused ? theme.gold : theme.textMuted}
                    />
                  </View>
                ) : null}

                {badgeCount > 0 ? (
                  <View style={[styles.sidebarBadge, { backgroundColor: theme.danger }]}>
                    <Text style={styles.sidebarBadgeText}>
                      {badgeCount > 99 ? '99+' : badgeCount}
                    </Text>
                  </View>
                ) : null}
              </Pressable>
            );
          })}

          <View style={[styles.sidebarDivider, { backgroundColor: theme.border }]} />

          {/* Dedicated Kho Đã Lưu Vault Link */}
          <Pressable
            onPress={() => router.push('/saved' as never)}
            accessibilityRole="button"
            accessibilityLabel={`Kho Đã Lưu, ${savedCount} mục`}
            style={({ pressed }) => [
              styles.sidebarItem,
              pressed && styles.itemPressed,
            ]}>
            <Ionicons name="bookmarks-outline" size={20} color={theme.accent} />
            <Text
              numberOfLines={1}
              style={[styles.sidebarItemLabel, { color: theme.text, fontWeight: '600' }]}>
              Kho Đã Lưu
            </Text>
            {savedCount > 0 ? (
              <View style={[styles.sidebarCountPill, { backgroundColor: theme.accentSoft }]}>
                <Text style={[styles.sidebarCountPillText, { color: theme.accentText }]}>
                  {savedCount > 99 ? '99+' : savedCount}
                </Text>
              </View>
            ) : null}
          </Pressable>
        </ScrollView>

        {/* Bottom Primary CTA */}
        <View style={[styles.sidebarFooter, { borderTopColor: theme.border }]}>
          <Pressable
            onPress={() =>
              router.push((canPostAnnouncements ? '/announcements' : '/entry-form') as never)
            }
            accessibilityRole="button"
            accessibilityLabel="Tạo bài viết mới"
            style={({ pressed }) => [
              styles.sidebarCta,
              { backgroundColor: theme.accent },
              pressed && styles.itemPressed,
            ]}>
            <Ionicons name="add" size={18} color={theme.accentOnFill} />
            <Text style={[styles.sidebarCtaText, { color: theme.accentOnFill }]}>
              Tạo bài viết
            </Text>
          </Pressable>
        </View>
      </View>
    );
  }

  /* Mobile (< 720px) & Tablet Dock (720..1023px) — untouched frosted social bottom bar */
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
  /* Desktop Left Social Sidebar (>= 1024px Web) */
  sidebarWrap: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    width: DESKTOP_SIDEBAR_WIDTH,
    borderRightWidth: 1,
    paddingTop: 20,
    paddingHorizontal: 14,
    paddingBottom: 16,
    gap: 14,
    zIndex: 20,
  },
  brandHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  brandBadge: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandBadgeText: {
    fontSize: 13,
    fontWeight: '900',
    letterSpacing: -0.4,
  },
  brandTexts: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  brandTitle: {
    fontSize: 17,
    fontWeight: '800',
    letterSpacing: -0.4,
    lineHeight: 21,
  },
  brandSubtitle: {
    fontSize: 11.5,
    fontWeight: '500',
    lineHeight: 15,
  },
  sidebarSearchPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 38,
    paddingHorizontal: 12,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  sidebarSearchText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '500',
  },
  shortcutKeycap: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
  },
  shortcutKeycapText: {
    fontSize: 10.5,
    fontWeight: '700',
  },
  sidebarNavScroll: {
    flex: 1,
  },
  sidebarNavContent: {
    gap: 3,
    paddingBottom: 8,
  },
  sidebarItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    height: 44,
    paddingHorizontal: 12,
    borderRadius: 13,
  },
  sidebarItemLabel: {
    flex: 1,
    fontSize: 14.5,
    letterSpacing: -0.15,
  },
  sidebarLockPill: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sidebarBadge: {
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sidebarBadgeText: {
    color: '#FFFFFF',
    fontSize: 10.5,
    fontWeight: '800',
  },
  sidebarDivider: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 8,
    marginHorizontal: 8,
  },
  sidebarCountPill: {
    minWidth: 22,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sidebarCountPillText: {
    fontSize: 11,
    fontWeight: '800',
  },
  sidebarFooter: {
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  sidebarCta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 44,
    borderRadius: Radius.pill,
    paddingHorizontal: 16,
  },
  sidebarCtaText: {
    fontSize: 14,
    fontWeight: '700',
    letterSpacing: -0.1,
  },

  /* Mobile & Tablet Bottom Bar */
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
