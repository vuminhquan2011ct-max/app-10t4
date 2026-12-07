import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Avatar } from '@/components/ui/avatar';
import { Card } from '@/components/ui/card';
import { Radius, type ThemeColor } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type IoniconName = keyof typeof Ionicons.glyphMap;

type SocialComposerCardProps = {
  displayName: string;
  avatarUrl: string | null;
  className: string;
  canPostAnnouncements: boolean;
  canSubmit: boolean;
  canRecordBonus: boolean;
};

const COMPOSER_ACTIONS: {
  key: string;
  label: string;
  icon: IoniconName;
  color: ThemeColor;
  soft: ThemeColor;
  route: string;
}[] = [
  { key: 'post', label: 'Đăng tin', icon: 'megaphone-outline', color: 'accent', soft: 'accentSoft', route: '/announcements' },
  { key: 'points', label: 'Ghi điểm', icon: 'add-circle-outline', color: 'success', soft: 'successSoft', route: '/entry-form' },
  { key: 'photos', label: 'Ảnh lớp', icon: 'images-outline', color: 'purple', soft: 'purpleSoft', route: '/gallery' },
  { key: 'kudos', label: 'Kudos', icon: 'heart-outline', color: 'danger', soft: 'dangerSoft', route: '/kudos' },
];

/**
 * Clean Facebook / Threads-style quick social composer card with user avatar,
 * rounded prompt pill, hairline divider, and 4 concise single-row actions.
 */
export const SocialComposerCard = memo(function SocialComposerCard({
  displayName,
  avatarUrl,
  className,
  canPostAnnouncements,
  canSubmit,
  canRecordBonus,
}: SocialComposerCardProps) {
  const theme = useTheme();
  const primaryRoute = canPostAnnouncements
    ? '/announcements'
    : canSubmit || canRecordBonus
      ? '/entry-form'
      : '/kudos';

  return (
    <Card style={styles.card}>
      <View style={styles.topRow}>
        <Avatar name={displayName} imageUrl={avatarUrl} size={38} />
        <Pressable
          onPress={() => router.push(primaryRoute as never)}
          accessibilityRole="button"
          accessibilityLabel="Tạo bài viết hoặc ghi nhận mới"
          style={({ pressed }) => [
            styles.promptPill,
            { backgroundColor: theme.backgroundElement, borderColor: theme.border },
            pressed && styles.pressed,
          ]}>
          <Text style={[styles.promptText, { color: theme.textMuted }]} numberOfLines={1}>
            {`Thông báo, ghi điểm hoặc chia sẻ ảnh lớp ${className.trim() || '10T4'}...`}
          </Text>
        </Pressable>
      </View>

      <View style={[styles.divider, { backgroundColor: theme.border }]} />

      <View style={styles.actionsRow}>
        {COMPOSER_ACTIONS.map((action) => (
          <Pressable
            key={action.key}
            onPress={() => router.push(action.route as never)}
            accessibilityRole="button"
            accessibilityLabel={action.label}
            style={({ pressed }) => [
              styles.actionBtn,
              pressed && { backgroundColor: theme.backgroundElement },
            ]}>
            <View style={[styles.actionIconDot, { backgroundColor: theme[action.soft] }]}>
              <Ionicons name={action.icon} size={15} color={theme[action.color]} />
            </View>
            <Text style={[styles.actionLabel, { color: theme.textSecondary }]} numberOfLines={1}>
              {action.label}
            </Text>
          </Pressable>
        ))}
      </View>
    </Card>
  );
});

const styles = StyleSheet.create({
  card: {
    paddingVertical: 12,
    paddingHorizontal: 14,
    gap: 10,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  promptPill: {
    flex: 1,
    minHeight: 38,
    borderRadius: Radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    justifyContent: 'center',
  },
  promptText: {
    fontSize: 13,
    fontWeight: '500',
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    width: '100%',
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 3,
  },
  actionBtn: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 6,
    paddingHorizontal: 3,
    borderRadius: Radius.md,
  },
  actionIconDot: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  actionLabel: {
    fontSize: 11.5,
    fontWeight: '700',
    flexShrink: 1,
  },
  pressed: {
    opacity: 0.8,
  },
});
