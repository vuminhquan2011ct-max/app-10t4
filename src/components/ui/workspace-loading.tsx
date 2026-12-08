import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { BrandLogo } from '@/components/ui/brand-logo';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

export function WorkspaceLoading({
  label = 'Đang mở không gian Lớp 10T4...',
}: {
  label?: string;
}) {
  const theme = useTheme();

  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      style={[styles.wrap, { backgroundColor: theme.background }]}>
      <BrandLogo size={68} />
      <Text style={[styles.title, { color: theme.text }]}>Lớp 10T4 · THPT FPT</Text>
      <View style={styles.row}>
        <ActivityIndicator size="small" color={theme.accent} />
        <Text style={[styles.sub, { color: theme.textSecondary }]}>{label}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.two + 4,
    padding: Spacing.four,
  },
  title: {
    fontSize: 17,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  sub: {
    fontSize: 13,
    fontWeight: '600',
  },
});
