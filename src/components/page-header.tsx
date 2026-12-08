import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type IoniconName = keyof typeof Ionicons.glyphMap;

export type PageHeaderProps = {
  title: string;
  subtitle?: string;
  rightIcon?: IoniconName;
  rightLabel?: string;
  onRightPress?: () => void;
};

/** Clean, minimal top navigation bar for sub-pages outside the main tabs. */
export function PageHeader({
  title,
  subtitle,
  rightIcon,
  rightLabel,
  onRightPress,
}: PageHeaderProps) {
  const theme = useTheme();

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/' as never);
    }
  };

  return (
    <View style={styles.row}>
      <Pressable
        onPress={handleBack}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel="Quay lại"
        style={({ pressed }) => [
          styles.backBtn,
          { backgroundColor: theme.card, borderColor: theme.border },
          pressed && styles.pressed,
        ]}>
        <Ionicons name="chevron-back" size={20} color={theme.text} />
      </Pressable>

      <View style={styles.texts}>
        <Text style={[styles.title, { color: theme.text }]} numberOfLines={1}>
          {title}
        </Text>
        {subtitle ? (
          <Text style={[styles.subtitle, { color: theme.textMuted }]} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
      </View>

      {onRightPress && (rightIcon || rightLabel) ? (
        <Pressable
          onPress={onRightPress}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={rightLabel ?? 'Tùy chọn'}
          style={({ pressed }) => [
            styles.rightBtn,
            { backgroundColor: theme.accentSoft },
            pressed && styles.pressed,
          ]}>
          {rightIcon ? <Ionicons name={rightIcon} size={16} color={theme.accentText} /> : null}
          {rightLabel ? (
            <Text style={[styles.rightText, { color: theme.accentText }]} numberOfLines={1}>
              {rightLabel}
            </Text>
          ) : null}
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two + 4,
    paddingVertical: 2,
  },
  backBtn: {
    width: 38,
    height: 38,
    borderRadius: Radius.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  texts: { flex: 1, gap: 1 },
  title: {
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: -0.4,
    lineHeight: 25,
  },
  subtitle: {
    fontSize: 13,
    fontWeight: '400',
    lineHeight: 18,
  },
  rightBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 36,
    paddingHorizontal: 13,
    borderRadius: Radius.pill,
  },
  rightText: {
    fontSize: 13,
    fontWeight: '600',
  },
  pressed: {
    opacity: 0.78,
    transform: [{ scale: 0.96 }],
  },
});
