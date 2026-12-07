import { useCallback, useState, type ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type RefreshControlProps,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { WallpaperLayer } from '@/components/decor/wallpaper-layer';
import { MaxContentWidth, Spacing, TabBarSpace } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useDecorAppearance } from '@/store/decor-store';

/** Web viewport breakpoint at which `AppTabBar` switches from bottom bar to fixed left social sidebar. */
export const DESKTOP_SIDEBAR_BREAKPOINT = 1024;

/** Fixed width of the desktop web left social navigation sidebar. */
export const DESKTOP_SIDEBAR_WIDTH = 232;

/** Web viewport breakpoint at which a 3-column social layout (Left Sidebar + Center Feed + Right Rail) activates. */
export const DESKTOP_RIGHT_RAIL_BREAKPOINT = 1180;

/** Fixed width of the desktop web right sticky widgets rail. */
export const DESKTOP_RIGHT_RAIL_WIDTH = 320;

const WEB_STICKY_RAIL_STYLE: ViewStyle | undefined =
  Platform.OS === 'web'
    ? ({
        position: 'sticky',
        top: 16,
        alignSelf: 'flex-start',
        maxHeight: 'calc(100vh - 32px)',
        overflowY: 'auto',
        scrollbarWidth: 'none',
      } as unknown as ViewStyle)
    : undefined;

export type ScreenProps = {
  children: ReactNode;
  /** Optional sticky right sidebar rail rendered on Desktop Web (`>= 1180px`) next to the center social feed. */
  rightRail?: ReactNode;
  /** Reserve room for the bottom tab bar (or desktop left sidebar) on tab screens. */
  withTabBar?: boolean;
  refreshControl?: React.ReactElement<RefreshControlProps>;
  /** Shorthand pull-to-refresh handler wired to a themed RefreshControl. */
  onRefresh?: () => Promise<void> | void;
  /** Optional lock when an embedded interactive canvas is being dragged. */
  scrollEnabled?: boolean;
  /** Set to false on virtualized FlatList screens so the list owns scrolling without nesting inside a ScrollView. */
  scrollable?: boolean;
};

/**
 * Clean social-canvas page container with safe-area padding, keyboard avoidance,
 * optional Studio wallpaper texture, responsive desktop sidebar clearance, optional
 * 3-column desktop right widgets rail, and a centered, readable column.
 */
export function Screen({
  children,
  rightRail,
  withTabBar = true,
  refreshControl,
  onRefresh,
  scrollEnabled = true,
  scrollable = true,
}: ScreenProps) {
  const theme = useTheme();
  const { wallpaper } = useDecorAppearance();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [refreshing, setRefreshing] = useState(false);

  const hasDesktopSidebar =
    Platform.OS === 'web' && withTabBar && width >= DESKTOP_SIDEBAR_BREAKPOINT;

  const hasDesktopRightRail =
    Platform.OS === 'web' &&
    withTabBar &&
    Boolean(rightRail) &&
    width >= DESKTOP_RIGHT_RAIL_BREAKPOINT;

  const handleRefresh = useCallback(async () => {
    if (!onRefresh) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  }, [onRefresh]);

  const effectiveRefresh =
    refreshControl ??
    (onRefresh ? (
      <RefreshControl
        refreshing={refreshing}
        onRefresh={handleRefresh}
        tintColor={theme.accent}
        colors={[theme.accent]}
      />
    ) : undefined);

  const bottomPadding =
    withTabBar && !hasDesktopSidebar
      ? TabBarSpace + insets.bottom
      : Math.max(24, insets.bottom + Spacing.four);

  const body = scrollable ? (
    <ScrollView
      style={styles.scroll}
      scrollEnabled={scrollEnabled}
      refreshControl={effectiveRefresh}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      contentContainerStyle={[
        styles.content,
        {
          paddingTop: insets.top + Spacing.three,
          paddingBottom: bottomPadding,
        },
      ]}>
      {hasDesktopRightRail ? (
        <View style={styles.threeColRow}>
          <View style={styles.centerFeedCol}>{children}</View>
          <View style={[styles.rightRailCol, WEB_STICKY_RAIL_STYLE]}>{rightRail}</View>
        </View>
      ) : (
        <View style={styles.column}>{children}</View>
      )}
    </ScrollView>
  ) : (
    children
  );

  return (
    <View style={[styles.root, { backgroundColor: theme.background }]}>
      {wallpaper !== 'none' ? <WallpaperLayer pattern={wallpaper} /> : null}
      <View
        style={[
          styles.contentArea,
          hasDesktopSidebar && { paddingLeft: DESKTOP_SIDEBAR_WIDTH },
        ]}>
        {Platform.OS === 'web' ? (
          body
        ) : (
          <KeyboardAvoidingView
            style={styles.scroll}
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
            {body}
          </KeyboardAvoidingView>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  contentArea: { flex: 1 },
  scroll: { flex: 1 },
  content: {
    alignItems: 'center',
    paddingHorizontal: Spacing.three,
  },
  column: {
    width: '100%',
    maxWidth: MaxContentWidth,
    gap: 14,
  },
  threeColRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'center',
    gap: 24,
    maxWidth: 980,
    width: '100%',
  },
  centerFeedCol: {
    flex: 1,
    maxWidth: 624,
    minWidth: 0,
    gap: 14,
  },
  rightRailCol: {
    width: DESKTOP_RIGHT_RAIL_WIDTH,
    flexShrink: 0,
    gap: 14,
  },
});
