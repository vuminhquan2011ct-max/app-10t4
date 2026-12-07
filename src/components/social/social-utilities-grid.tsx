import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { memo, useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Card } from '@/components/ui/card';
import { Radius, Spacing, type ThemeColor } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useSaved } from '@/store/saved-store';

type IoniconName = keyof typeof Ionicons.glyphMap;

export type QuickDockItem = {
  label: string;
  icon: IoniconName;
  route: string;
  params?: Record<string, string>;
  color: ThemeColor;
  soft: ThemeColor;
};

/** Complete 16-item quick-access utility catalog including Personal Saved Vault. */
export const QUICK_DOCK: QuickDockItem[] = [
  { label: 'Kho Đã Lưu', icon: 'bookmark-outline', route: '/saved', color: 'purple', soft: 'purpleSoft' },
  { label: 'Phát biểu Môn', icon: 'book-outline', route: '/study', color: 'success', soft: 'successSoft' },
  { label: 'Drive K8T4', icon: 'cloud-upload-outline', route: '/gallery', color: 'accent', soft: 'accentSoft' },
  { label: 'Nhiệm vụ', icon: 'trophy-outline', route: '/creative', params: { tab: 'missions' }, color: 'warning', soft: 'warningSoft' },
  { label: 'Kho Sticker', icon: 'sparkles-outline', route: '/creative', params: { tab: 'vault' }, color: 'danger', soft: 'dangerSoft' },
  { label: 'Bảng tin', icon: 'megaphone-outline', route: '/announcements', color: 'success', soft: 'successSoft' },
  { label: 'Trang trí', icon: 'color-wand-outline', route: '/studio', color: 'purple', soft: 'purpleSoft' },
  { label: 'Ghi điểm', icon: 'add-circle-outline', route: '/entry-form', color: 'accent', soft: 'accentSoft' },
  { label: 'Điểm danh', icon: 'checkbox-outline', route: '/attendance', color: 'success', soft: 'successSoft' },
  { label: 'Trợ lý 10T4', icon: 'analytics-outline', route: '/insights', color: 'purple', soft: 'purpleSoft' },
  { label: 'Sơ đồ lớp', icon: 'grid-outline', route: '/seating', color: 'accent', soft: 'accentSoft' },
  { label: 'Kudos', icon: 'heart-outline', route: '/kudos', color: 'danger', soft: 'dangerSoft' },
  { label: 'Tài liệu', icon: 'library-outline', route: '/resources', color: 'success', soft: 'successSoft' },
  { label: 'Tập trung', icon: 'timer-outline', route: '/focus', color: 'warning', soft: 'warningSoft' },
  { label: 'Gọi tên', icon: 'shuffle-outline', route: '/randomizer', color: 'purple', soft: 'purpleSoft' },
  { label: 'Quỹ lớp', icon: 'wallet-outline', route: '/fund', color: 'warning', soft: 'warningSoft' },
];

const EXTRA_SHORTCUTS: {
  label: string;
  subtitle: string;
  icon: IoniconName;
  route: string;
  color: ThemeColor;
  soft: ThemeColor;
}[] = [
  {
    label: 'Thời khóa biểu & Trực nhật',
    subtitle: 'Lịch học hôm nay & phân công trực',
    icon: 'calendar-outline',
    route: '/schedule',
    color: 'accent',
    soft: 'accentSoft',
  },
  {
    label: 'Bình chọn lớp',
    subtitle: 'Tham gia khảo sát & bỏ phiếu nhanh',
    icon: 'bar-chart-outline',
    route: '/polls',
    color: 'purple',
    soft: 'purpleSoft',
  },
  {
    label: 'Hạn chót & Sự kiện',
    subtitle: 'Theo dõi bài tập & lịch sự kiện',
    icon: 'list-outline',
    route: '/tasks',
    color: 'warning',
    soft: 'warningSoft',
  },
];

type SocialUtilitiesGridProps = {
  canViewAll: boolean;
};

/**
 * Clean 3-column minimalist icon grid exposing ALL 15 `QUICK_DOCK` utilities
 * plus secondary class shortcuts right from Home.
 */
export const SocialUtilitiesGrid = memo(function SocialUtilitiesGrid({
  canViewAll,
}: SocialUtilitiesGridProps) {
  const theme = useTheme();
  const { count: savedCount } = useSaved();

  const rows = useMemo(() => {
    const visible = QUICK_DOCK.filter((item) => canViewAll || item.route !== '/randomizer');
    const chunked: (QuickDockItem | null)[][] = [];
    for (let i = 0; i < visible.length; i += 3) {
      const slice: (QuickDockItem | null)[] = visible.slice(i, i + 3);
      while (slice.length < 3) slice.push(null);
      chunked.push(slice);
    }
    return chunked;
  }, [canViewAll]);

  return (
    <View style={styles.container}>
      <View style={styles.grid}>
        {rows.map((row, rowIdx) => (
          <View key={`row-${rowIdx}`} style={styles.gridRow}>
            {row.map((item, colIdx) => {
              if (!item) {
                return <View key={`empty-${rowIdx}-${colIdx}`} style={styles.tileSpacer} />;
              }
              const isSavedTile = item.route === '/saved';
              const showSavedBadge = isSavedTile && savedCount > 0;
              return (
                <Pressable
                  key={item.label}
                  onPress={() =>
                    item.params
                      ? router.push({ pathname: item.route, params: item.params } as never)
                      : router.push(item.route as never)
                  }
                  accessibilityRole="button"
                  accessibilityLabel={
                    showSavedBadge ? `${item.label}, ${savedCount} mục đã lưu` : item.label
                  }
                  style={({ pressed }) => [
                    styles.tile,
                    { backgroundColor: theme.card, borderColor: theme.border },
                    pressed && styles.pressed,
                  ]}>
                  <View style={[styles.iconBox, { backgroundColor: theme[item.soft] }]}>
                    <Ionicons
                      name={showSavedBadge ? 'bookmark' : item.icon}
                      size={22}
                      color={theme[item.color]}
                    />
                    {showSavedBadge ? (
                      <View
                        style={[
                          styles.tileBadge,
                          { backgroundColor: theme.accent, borderColor: theme.card },
                        ]}>
                        <Text style={[styles.tileBadgeText, { color: theme.accentOnFill }]}>
                          {savedCount > 99 ? '99+' : String(savedCount)}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                  <Text style={[styles.tileLabel, { color: theme.text }]} numberOfLines={1}>
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ))}
      </View>

      <Card style={styles.listCard}>
        {EXTRA_SHORTCUTS.map((sc, idx) => (
          <Pressable
            key={sc.route}
            onPress={() => router.push(sc.route as never)}
            style={({ pressed }) => [
              styles.listRow,
              idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.border },
              pressed && styles.pressedSoft,
            ]}>
            <View style={[styles.listIcon, { backgroundColor: theme[sc.soft] }]}>
              <Ionicons name={sc.icon} size={18} color={theme[sc.color]} />
            </View>
            <View style={styles.flex}>
              <Text style={[styles.listTitle, { color: theme.text }]} numberOfLines={1}>
                {sc.label}
              </Text>
              <Text style={[styles.listSub, { color: theme.textSecondary }]} numberOfLines={1}>
                {sc.subtitle}
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={16} color={theme.textMuted} />
          </Pressable>
        ))}
        <Pressable
          onPress={() => router.push('/tools' as never)}
          style={({ pressed }) => [
            styles.listRow,
            { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.border },
            pressed && styles.pressedSoft,
          ]}>
          <View style={[styles.listIcon, { backgroundColor: theme.accentSoft }]}>
            <Ionicons name="apps-outline" size={18} color={theme.accent} />
          </View>
          <View style={styles.flex}>
            <Text style={[styles.listTitle, { color: theme.accentText }]} numberOfLines={1}>
              Mở toàn bộ Trung tâm Tiện ích
            </Text>
            <Text style={[styles.listSub, { color: theme.textSecondary }]} numberOfLines={1}>
              Danh sách đầy đủ tất cả công cụ lớp học
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={16} color={theme.accentText} />
        </Pressable>
      </Card>
    </View>
  );
});

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: { gap: Spacing.three },
  grid: { gap: 10 },
  gridRow: { flexDirection: 'row', gap: 10 },
  tileSpacer: { flex: 1 },
  tile: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 14,
    paddingHorizontal: 6,
    borderRadius: Radius.lg,
    borderWidth: 1,
  },
  iconBox: {
    width: 44,
    height: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  tileBadge: {
    position: 'absolute',
    top: -5,
    right: -6,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    borderRadius: 9,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tileBadgeText: {
    fontSize: 9.5,
    fontWeight: '900',
    fontVariant: ['tabular-nums'],
  },
  tileLabel: {
    fontSize: 11.5,
    fontWeight: '700',
    textAlign: 'center',
  },
  listCard: {
    paddingVertical: 4,
    paddingHorizontal: 14,
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    paddingVertical: 11,
  },
  listIcon: {
    width: 36,
    height: 36,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  listTitle: {
    fontSize: 13.5,
    fontWeight: '700',
  },
  listSub: {
    fontSize: 11.5,
    marginTop: 1,
  },
  pressed: {
    opacity: 0.82,
    transform: [{ scale: 0.97 }],
  },
  pressedSoft: {
    opacity: 0.78,
  },
});
