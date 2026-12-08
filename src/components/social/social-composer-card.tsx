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
  isSubjectTeacher?: boolean;
};

type ComposerAction = {
  key: string;
  label: string;
  icon: IoniconName;
  color: ThemeColor;
  route: string;
};

/**
 * Crisp Facebook-style social status composer card with 42px user avatar,
 * rounded prompt pill, hairline divider, and 4 role-aware quick-post buttons.
 */
export const SocialComposerCard = memo(function SocialComposerCard({
  displayName,
  avatarUrl,
  className,
  canPostAnnouncements,
  canSubmit,
  canRecordBonus,
  isSubjectTeacher = false,
}: SocialComposerCardProps) {
  const theme = useTheme();
  const shortClass = className.trim() || '10T4';

  const primaryRoute = canPostAnnouncements
    ? '/announcements'
    : canSubmit || canRecordBonus
      ? '/entry-form'
      : '/kudos';

  const promptCopy = canPostAnnouncements
    ? `Bạn muốn thông báo gì tới lớp ${shortClass}?`
    : canSubmit || canRecordBonus
      ? `Ghi nhận hoạt động hoặc chia sẻ với lớp ${shortClass}...`
      : `Gửi lời khen Kudos hoặc chia sẻ ảnh lớp ${shortClass}...`;

  const actions: ComposerAction[] = canPostAnnouncements
    ? [
        { key: 'post', label: 'Đăng tin', icon: 'megaphone', color: 'accent', route: '/announcements' },
        isSubjectTeacher
          ? { key: 'study', label: 'Phát biểu', icon: 'book', color: 'success', route: '/study' }
          : { key: 'points', label: 'Ghi điểm', icon: 'add-circle', color: 'success', route: '/entry-form' },
        { key: 'photos', label: 'Ảnh lớp', icon: 'images', color: 'purple', route: '/gallery' },
        isSubjectTeacher
          ? { key: 'resources', label: 'Tài liệu', icon: 'folder-open', color: 'warning', route: '/resources' }
          : { key: 'kudos', label: 'Kudos', icon: 'heart', color: 'danger', route: '/kudos' },
      ]
    : [
        ...(canSubmit || canRecordBonus
          ? [{ key: 'points', label: 'Ghi nhận', icon: 'add-circle' as IoniconName, color: 'success' as ThemeColor, route: '/entry-form' }]
          : [{ key: 'study', label: 'Phát biểu', icon: 'book' as IoniconName, color: 'success' as ThemeColor, route: '/study' }]),
        { key: 'kudos', label: 'Gửi Kudos', icon: 'heart', color: 'danger', route: '/kudos' },
        { key: 'photos', label: 'Đăng ảnh', icon: 'images', color: 'purple', route: '/gallery' },
        { key: 'resources', label: 'Tài liệu', icon: 'folder-open', color: 'accent', route: '/resources' },
      ];

  return (
    <Card style={styles.card}>
      <View style={styles.topRow}>
        <Avatar name={displayName} imageUrl={avatarUrl} size={42} />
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
            {promptCopy}
          </Text>
        </Pressable>
      </View>

      <View style={[styles.divider, { backgroundColor: theme.border }]} />

      <View style={styles.actionsRow}>
        {actions.map((action) => (
          <Pressable
            key={action.key}
            onPress={() => router.push(action.route as never)}
            accessibilityRole="button"
            accessibilityLabel={action.label}
            style={({ pressed }) => [
              styles.actionBtn,
              pressed && { backgroundColor: theme.backgroundElement },
            ]}>
            <Ionicons name={action.icon} size={18} color={theme[action.color]} />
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
    padding: 14,
    gap: 11,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  promptPill: {
    flex: 1,
    minHeight: 42,
    borderRadius: Radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    justifyContent: 'center',
  },
  promptText: {
    fontSize: 14,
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
    gap: 4,
  },
  actionBtn: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 4,
    borderRadius: Radius.sm,
  },
  actionLabel: {
    fontSize: 12.5,
    fontWeight: '700',
    flexShrink: 1,
  },
  pressed: {
    opacity: 0.82,
  },
});
