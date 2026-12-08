import { memo, type ReactNode } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { Shadow, Spacing } from '@/constants/theme';
import { useIsDark, useTheme } from '@/hooks/use-theme';
import { useDecorAppearance } from '@/store/decor-store';

export type CardProps = {
  children: ReactNode;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
  /** Kept for backward compatibility with existing callers. */
  ornate?: boolean;
};

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return `rgba(37, 99, 235, ${alpha})`;
  const r = Number.parseInt(full.slice(0, 2), 16);
  const g = Number.parseInt(full.slice(2, 4), 16);
  const b = Number.parseInt(full.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** Crisp, modern social post card surface respecting Studio card-style preferences. */
export const Card = memo(function Card({ children, onPress, style }: CardProps) {
  const theme = useTheme();
  const isDark = useIsDark();
  const { cardStyle } = useDecorAppearance();

  let surfaceStyle: ViewStyle;
  let innerGlowColor: string | null = null;

  switch (cardStyle) {
    case 'glass':
      // Crisp translucent glass surface without continuous GPU backdrop-filter repaints during scroll.
      surfaceStyle = {
        backgroundColor: isDark ? 'rgba(19, 23, 32, 0.84)' : 'rgba(255, 255, 255, 0.88)',
        borderColor: isDark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(15, 23, 42, 0.08)',
        borderWidth: 1,
      };
      break;
    case 'neon':
      surfaceStyle = {
        backgroundColor: theme.card,
        borderColor: theme.accent,
        borderWidth: 1.5,
        shadowColor: theme.accent,
        shadowOpacity: isDark ? 0.28 : 0.14,
        shadowRadius: 14,
        shadowOffset: { width: 0, height: 4 },
        elevation: 3,
      };
      innerGlowColor = hexToRgba(theme.accent, isDark ? 0.06 : 0.04);
      break;
    case 'pastel':
      surfaceStyle = {
        backgroundColor: isDark ? theme.card : theme.accentSoft,
        borderColor: hexToRgba(theme.accent, isDark ? 0.28 : 0.18),
        borderWidth: 1,
      };
      innerGlowColor = isDark ? hexToRgba(theme.accent, 0.08) : null;
      break;
    case 'sketch':
      surfaceStyle = {
        backgroundColor: theme.card,
        borderColor: theme.text,
        borderWidth: 1.75,
        shadowColor: isDark ? theme.accent : theme.text,
        shadowOpacity: isDark ? 0.28 : 0.16,
        shadowRadius: 0,
        shadowOffset: { width: 2, height: 3 },
        elevation: 2,
      };
      break;
    default:
      surfaceStyle = {
        backgroundColor: theme.card,
        borderColor: theme.border,
        borderWidth: 1,
      };
      break;
  }

  const base = [styles.card, Shadow.card, surfaceStyle, style];

  const content = (
    <>
      {innerGlowColor ? (
        <View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, styles.innerTint, { backgroundColor: innerGlowColor }]}
        />
      ) : null}
      {children}
    </>
  );

  if (!onPress) {
    return <View style={base}>{content}</View>;
  }

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => [base, pressed && styles.pressed]}>
      {content}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  card: {
    borderRadius: 18,
    borderWidth: 1,
    padding: Spacing.three,
  },
  innerTint: {
    borderRadius: 17,
  },
  pressed: {
    opacity: 0.92,
    transform: [{ scale: 0.992 }],
  },
});
