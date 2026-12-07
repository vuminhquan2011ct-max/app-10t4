import { useCallback, useState, type ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
  type RefreshControlProps,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { WallpaperLayer } from '@/components/decor/wallpaper-layer';
import { MaxContentWidth, Spacing, TabBarSpace } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useDecorAppearance } from '@/store/decor-store';

export type ScreenProps = {
  children: ReactNode;
  /** Reserve room for the bottom tab bar (tab screens only). */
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
 * optional Studio wallpaper texture, and a centered, readable column.
 */
export function Screen({
  children,
  withTabBar = true,
  refreshControl,
  onRefresh,
  scrollEnabled = true,
  scrollable = true,
}: ScreenProps) {
  const theme = useTheme();
  const { wallpaper } = useDecorAppearance();
  const insets = useSafeAreaInsets();
  const [refreshing, setRefreshing] = useState(false);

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

  const bottomPadding = withTabBar
    ? TabBarSpace + insets.bottom
    : Math.max(24, insets.bottom + Spacing.three);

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
      <View style={styles.column}>{children}</View>
    </ScrollView>
  ) : (
    children
  );

  return (
    <View style={[styles.root, { backgroundColor: theme.background }]}>
      {wallpaper !== 'none' ? <WallpaperLayer pattern={wallpaper} /> : null}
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
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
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
});
