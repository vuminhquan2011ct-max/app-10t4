/**
 * Personal Archive / Bookmarks Vault Screen (`Kho Lưu Trữ`).
 *
 * Central flagship vault where students and teachers browse, search, organize
 * by collection tags, open, share, or remove saved announcements, Drive media,
 * study resources, kudos, entries, and polls.
 */

import Ionicons from '@expo/vector-icons/Ionicons';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { memo, useCallback, useMemo, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { Card } from '@/components/ui/card';
import { ConfirmActionButton } from '@/components/ui/confirm-action-button';
import { DriveImage } from '@/components/ui/drive-attachment-list';
import { EmptyState } from '@/components/ui/empty-state';
import { Screen } from '@/components/ui/screen';
import { useToast } from '@/components/ui/toast';
import { Radius, Spacing, type ThemeColor } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { extractDriveFileIdFromUrl, isGoogleDriveUrl } from '@/lib/drive';
import { shareOrCopyText } from '@/lib/export';
import { sanitizeHttpUrl } from '@/lib/url-safety';
import {
  SAVED_COLLECTION_TAGS,
  filterSavedItems,
  useSaved,
  type SavedCollectionTag,
  type SavedItem,
  type SavedItemKind,
} from '@/store/saved-store';

type IoniconName = keyof typeof Ionicons.glyphMap;

type KindMeta = {
  label: string;
  shortLabel: string;
  icon: IoniconName;
  color: ThemeColor;
  soft: ThemeColor;
};

const KIND_META: Record<SavedItemKind, KindMeta> = {
  announcement: {
    label: 'Thông báo',
    shortLabel: 'Thông báo',
    icon: 'megaphone-outline',
    color: 'danger',
    soft: 'dangerSoft',
  },
  photo: {
    label: 'Ảnh & File',
    shortLabel: 'Ảnh & File',
    icon: 'images-outline',
    color: 'purple',
    soft: 'purpleSoft',
  },
  resource: {
    label: 'Tài liệu',
    shortLabel: 'Tài liệu',
    icon: 'library-outline',
    color: 'accent',
    soft: 'accentSoft',
  },
  kudos: {
    label: 'Kudos',
    shortLabel: 'Kudos',
    icon: 'heart-outline',
    color: 'danger',
    soft: 'dangerSoft',
  },
  entry: {
    label: 'Nhật ký',
    shortLabel: 'Nhật ký',
    icon: 'sparkles-outline',
    color: 'success',
    soft: 'successSoft',
  },
  poll: {
    label: 'Bình chọn',
    shortLabel: 'Bình chọn',
    icon: 'bar-chart-outline',
    color: 'warning',
    soft: 'warningSoft',
  },
};

const KIND_FILTERS: { value: 'all' | SavedItemKind; label: string; icon: IoniconName }[] = [
  { value: 'all', label: 'Tất cả', icon: 'bookmarks-outline' },
  { value: 'announcement', label: 'Thông báo', icon: 'megaphone-outline' },
  { value: 'photo', label: 'Ảnh & File', icon: 'images-outline' },
  { value: 'resource', label: 'Tài liệu', icon: 'library-outline' },
  { value: 'kudos', label: 'Kudos', icon: 'heart-outline' },
  { value: 'entry', label: 'Nhật ký', icon: 'sparkles-outline' },
  { value: 'poll', label: 'Bình chọn', icon: 'bar-chart-outline' },
];

type TagMeta = {
  label: string;
  icon: IoniconName;
  color: ThemeColor;
  soft: ThemeColor;
};

const TAG_META: Record<SavedCollectionTag, TagMeta> = {
  important: {
    label: 'Quan trọng',
    icon: 'star-outline',
    color: 'danger',
    soft: 'dangerSoft',
  },
  exam: {
    label: 'Ôn thi',
    icon: 'school-outline',
    color: 'warning',
    soft: 'warningSoft',
  },
  media: {
    label: 'Ảnh đẹp',
    icon: 'sparkles-outline',
    color: 'purple',
    soft: 'purpleSoft',
  },
  study: {
    label: 'Học tập',
    icon: 'book-outline',
    color: 'success',
    soft: 'successSoft',
  },
};

const TAG_FILTERS: { value: 'all' | SavedCollectionTag; label: string }[] = [
  { value: 'all', label: 'Tất cả nhãn' },
  { value: 'important', label: 'Quan trọng' },
  { value: 'exam', label: 'Ôn thi' },
  { value: 'media', label: 'Ảnh đẹp' },
  { value: 'study', label: 'Học tập' },
];

function getNextTag(current: SavedCollectionTag): SavedCollectionTag {
  const idx = SAVED_COLLECTION_TAGS.indexOf(current);
  const nextIdx = idx < 0 ? 0 : (idx + 1) % SAVED_COLLECTION_TAGS.length;
  return SAVED_COLLECTION_TAGS[nextIdx];
}

function formatSavedTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'Đã lưu';
  const diffMin = Math.floor((Date.now() - ms) / 60_000);
  if (diffMin < 1) return 'Vừa lưu';
  if (diffMin < 60) return `${diffMin} phút trước`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} giờ trước`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay === 1) return 'Hôm qua';
  if (diffDay < 30) return `${diffDay} ngày trước`;
  const d = new Date(ms);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}/${d.getFullYear()}`;
}

type SavedVaultCardProps = {
  item: SavedItem;
  imageFailed: boolean;
  onImageError: (id: string) => void;
  onOpen: (item: SavedItem) => void;
  onCycleTag: (item: SavedItem) => void;
  onShare: (item: SavedItem) => void;
  onRemove: (item: SavedItem) => void;
};

const SavedVaultCard = memo(function SavedVaultCard({
  item,
  imageFailed,
  onImageError,
  onOpen,
  onCycleTag,
  onShare,
  onRemove,
}: SavedVaultCardProps) {
  const theme = useTheme();
  const kindMeta = KIND_META[item.kind];
  const tagMeta = TAG_META[item.tag];
  const safeImage = imageFailed ? undefined : sanitizeHttpUrl(item.imageUrl);
  const driveId =
    extractDriveFileIdFromUrl(item.url) ||
    extractDriveFileIdFromUrl(safeImage) ||
    (item.kind === 'photo' ? extractDriveFileIdFromUrl(item.refId) : null);
  const useDriveImage = Boolean(driveId || (safeImage && isGoogleDriveUrl(safeImage)));
  const snippet = item.preview || item.subtitle;

  return (
    <Card style={styles.vaultCard}>
      {/* Main tappable body (no nested interactive elements inside) */}
      <Pressable
        onPress={() => onOpen(item)}
        accessibilityRole="button"
        accessibilityLabel={`Mở ${item.title}`}
        style={({ pressed }) => [styles.cardBodyPressable, pressed && styles.pressedSoft]}>
        {useDriveImage ? (
          <View
            style={[
              styles.thumbBox,
              { backgroundColor: theme.backgroundElement, borderColor: theme.border },
            ]}>
            <DriveImage
              driveFileId={driveId}
              primaryUri={safeImage}
              width={240}
              contentFit="cover"
              style={styles.thumbImg}
            />
          </View>
        ) : safeImage ? (
          <View
            style={[
              styles.thumbBox,
              { backgroundColor: theme.backgroundElement, borderColor: theme.border },
            ]}>
            <Image
              source={{ uri: safeImage }}
              contentFit="cover"
              cachePolicy="memory-disk"
              transition={140}
              onError={() => onImageError(item.id)}
              style={styles.thumbImg}
            />
          </View>
        ) : (
          <View style={[styles.kindIconBox, { backgroundColor: theme[kindMeta.soft] }]}>
            <Ionicons name={kindMeta.icon} size={22} color={theme[kindMeta.color]} />
          </View>
        )}

        <View style={styles.cardTexts}>
          <View style={styles.metaTopRow}>
            <View style={[styles.kindBadge, { backgroundColor: theme[kindMeta.soft] }]}>
              <Ionicons name={kindMeta.icon} size={11} color={theme[kindMeta.color]} />
              <Text style={[styles.kindBadgeText, { color: theme[kindMeta.color] }]}>
                {kindMeta.shortLabel}
              </Text>
            </View>
            <Text style={[styles.savedTime, { color: theme.textMuted }]} numberOfLines={1}>
              {formatSavedTime(item.savedAt)}
            </Text>
          </View>

          <Text style={[styles.cardTitle, { color: theme.text }]} numberOfLines={2}>
            {item.title}
          </Text>

          {snippet ? (
            <Text style={[styles.cardSnippet, { color: theme.textSecondary }]} numberOfLines={2}>
              {snippet}
            </Text>
          ) : null}

          {item.author ? (
            <View style={styles.authorRow}>
              <Ionicons name="person-circle-outline" size={13} color={theme.textMuted} />
              <Text style={[styles.authorText, { color: theme.textMuted }]} numberOfLines={1}>
                {item.author}
              </Text>
            </View>
          ) : null}
        </View>
      </Pressable>

      {/* Hairline divider */}
      <View style={[styles.divider, { backgroundColor: theme.border }]} />

      {/* Action footer (sibling controls — zero Pressable nesting) */}
      <View style={styles.actionFooter}>
        <Pressable
          onPress={() => onCycleTag(item)}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel={`Đổi nhãn bộ sưu tập, hiện tại ${tagMeta.label}`}
          style={({ pressed }) => [
            styles.tagPill,
            { backgroundColor: theme[tagMeta.soft], borderColor: `${theme[tagMeta.color]}30` },
            pressed && styles.pressedSoft,
          ]}>
          <Ionicons name={tagMeta.icon} size={12} color={theme[tagMeta.color]} />
          <Text style={[styles.tagPillText, { color: theme[tagMeta.color] }]}>{tagMeta.label}</Text>
          <Ionicons name="swap-horizontal" size={11} color={theme[tagMeta.color]} />
        </Pressable>

        <View style={styles.footerActions}>
          <Pressable
            onPress={() => onOpen(item)}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={`Mở ${item.title}`}
            style={({ pressed }) => [
              styles.openBtn,
              { backgroundColor: theme.accentSoft },
              pressed && styles.pressedSoft,
            ]}>
            <Ionicons name="open-outline" size={14} color={theme.accentText} />
            <Text style={[styles.openBtnText, { color: theme.accentText }]}>Mở</Text>
          </Pressable>

          <Pressable
            onPress={() => onShare(item)}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={`Sao chép hoặc chia sẻ ${item.title}`}
            style={({ pressed }) => [
              styles.iconActionBtn,
              { backgroundColor: theme.backgroundElement },
              pressed && styles.pressedSoft,
            ]}>
            <Ionicons name="share-outline" size={15} color={theme.textSecondary} />
          </Pressable>

          <Pressable
            onPress={() => onRemove(item)}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={`Bỏ lưu ${item.title}`}
            style={({ pressed }) => [
              styles.iconActionBtn,
              { backgroundColor: theme.accentSoft },
              pressed && styles.pressedSoft,
            ]}>
            <Ionicons name="bookmark" size={15} color={theme.accent} />
          </Pressable>
        </View>
      </View>
    </Card>
  );
});

export default function SavedArchiveScreen() {
  const theme = useTheme();
  const { showToast } = useToast();
  const { items, count, removeSaved, setItemTag, clearSaved } = useSaved();

  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | SavedItemKind>('all');
  const [tagFilter, setTagFilter] = useState<'all' | SavedCollectionTag>('all');
  const [failedImageIds, setFailedImageIds] = useState<Record<string, true>>({});

  const countsByKind = useMemo(() => {
    const map: Record<SavedItemKind, number> = {
      announcement: 0,
      photo: 0,
      resource: 0,
      kudos: 0,
      entry: 0,
      poll: 0,
    };
    for (const item of items) {
      map[item.kind] += 1;
    }
    return map;
  }, [items]);

  const filteredItems = useMemo(
    () =>
      filterSavedItems(items, {
        query,
        kind: kindFilter,
        tag: tagFilter,
      }),
    [items, query, kindFilter, tagFilter],
  );

  const hasActiveFilters = query.trim().length > 0 || kindFilter !== 'all' || tagFilter !== 'all';

  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/' as never);
    }
  }, []);

  const handleImageError = useCallback((id: string) => {
    setFailedImageIds((prev) => (prev[id] ? prev : { ...prev, [id]: true }));
  }, []);

  const handleOpen = useCallback((item: SavedItem) => {
    if (!item.route || !item.route.startsWith('/')) return;
    if (item.routeParams && Object.keys(item.routeParams).length > 0) {
      router.push({ pathname: item.route, params: item.routeParams } as never);
    } else {
      router.push(item.route as never);
    }
  }, []);

  const handleCycleTag = useCallback(
    (item: SavedItem) => {
      if (Platform.OS !== 'web') Haptics.selectionAsync().catch(() => {});
      const nextTag = getNextTag(item.tag);
      setItemTag(item.kind, item.refId, nextTag);
      showToast(`Đã gắn nhãn “${TAG_META[nextTag].label}”`, 'info');
    },
    [setItemTag, showToast],
  );

  const handleShare = useCallback(
    async (item: SavedItem) => {
      const safeUrl = sanitizeHttpUrl(item.url) ?? sanitizeHttpUrl(item.imageUrl);
      const parts = [
        `[${KIND_META[item.kind].label}] ${item.title}`,
        item.subtitle,
        item.preview && item.preview !== item.subtitle ? item.preview : undefined,
        item.author ? `Nguồn: ${item.author}` : undefined,
        safeUrl,
      ].filter(Boolean);
      const result = await shareOrCopyText(parts.join('\n'), item.title);
      showToast(result === 'copied' ? 'Đã sao chép mục đã lưu!' : 'Đã mở chia sẻ!');
    },
    [showToast],
  );

  const handleRemove = useCallback(
    (item: SavedItem) => {
      if (Platform.OS !== 'web') Haptics.selectionAsync().catch(() => {});
      removeSaved(item.kind, item.refId);
      showToast('Đã bỏ khỏi Kho Lưu Trữ', 'info');
    },
    [removeSaved, showToast],
  );

  const handleClearAll = useCallback(() => {
    clearSaved();
    setQuery('');
    setKindFilter('all');
    setTagFilter('all');
    showToast('Đã làm sạch Kho Lưu Trữ', 'info');
  }, [clearSaved, showToast]);

  const resetFilters = useCallback(() => {
    setQuery('');
    setKindFilter('all');
    setTagFilter('all');
  }, []);

  const summaryCards: {
    key: 'all' | SavedItemKind;
    label: string;
    value: number;
    icon: IoniconName;
    color: ThemeColor;
    soft: ThemeColor;
  }[] = [
    {
      key: 'all',
      label: 'Tổng đã lưu',
      value: count,
      icon: 'bookmarks',
      color: 'accent',
      soft: 'accentSoft',
    },
    {
      key: 'announcement',
      label: 'Thông báo',
      value: countsByKind.announcement,
      icon: 'megaphone',
      color: 'danger',
      soft: 'dangerSoft',
    },
    {
      key: 'photo',
      label: 'Ảnh & File',
      value: countsByKind.photo,
      icon: 'images',
      color: 'purple',
      soft: 'purpleSoft',
    },
    {
      key: 'resource',
      label: 'Tài liệu',
      value: countsByKind.resource,
      icon: 'library',
      color: 'success',
      soft: 'successSoft',
    },
  ];

  return (
    <Screen withTabBar={false}>
      {/* 1. Crisp Social Vault Header */}
      <View style={styles.headerRow}>
        <Pressable
          onPress={handleBack}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="Quay lại"
          style={({ pressed }) => [
            styles.backBtn,
            { backgroundColor: theme.card, borderColor: theme.border },
            pressed && styles.pressedSoft,
          ]}>
          <Ionicons name="chevron-back" size={20} color={theme.text} />
        </Pressable>

        <View style={styles.headerTexts}>
          <View style={styles.headerTitleLine}>
            <Text style={[styles.headerTitle, { color: theme.text }]} numberOfLines={1}>
              Kho Lưu Trữ
            </Text>
            <View style={[styles.countPill, { backgroundColor: theme.accentSoft }]}>
              <Text style={[styles.countPillText, { color: theme.accentText }]}>{count}</Text>
            </View>
          </View>
          <Text style={[styles.headerSubtitle, { color: theme.textMuted }]} numberOfLines={1}>
            Bài viết, ảnh Drive & tài liệu đã đánh dấu riêng
          </Text>
        </View>

        {count > 0 ? (
          <ConfirmActionButton
            onConfirm={handleClearAll}
            icon="trash-outline"
            label="Xoá hết"
            confirmLabel="Xác nhận?"
            accessibilityLabel="Xoá toàn bộ mục đã lưu"
            size="sm"
          />
        ) : null}
      </View>

      {/* 2. Compact 4-Card Storage Summary Strip */}
      <View style={styles.summaryRow}>
        {summaryCards.map((card) => {
          const active = kindFilter === card.key;
          return (
            <Pressable
              key={card.key}
              onPress={() => setKindFilter(active && card.key !== 'all' ? 'all' : card.key)}
              accessibilityRole="button"
              accessibilityLabel={`${card.label}: ${card.value} mục`}
              accessibilityState={{ selected: active }}
              style={({ pressed }) => [
                styles.summaryCard,
                {
                  backgroundColor: active ? theme[card.soft] : theme.card,
                  borderColor: active ? theme[card.color] : theme.border,
                },
                pressed && styles.pressedSoft,
              ]}>
              <View style={[styles.summaryIconDot, { backgroundColor: theme[card.soft] }]}>
                <Ionicons name={card.icon} size={14} color={theme[card.color]} />
              </View>
              <Text style={[styles.summaryCount, { color: theme.text }]}>{card.value}</Text>
              <Text
                style={[
                  styles.summaryLabel,
                  { color: active ? theme[card.color] : theme.textMuted },
                ]}
                numberOfLines={1}>
                {card.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {/* 3. Rounded Pill Search Bar */}
      <View
        style={[
          styles.searchBar,
          { backgroundColor: theme.card, borderColor: theme.border },
        ]}>
        <Ionicons name="search" size={18} color={theme.textMuted} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Tìm trong mục đã lưu..."
          placeholderTextColor={theme.textMuted}
          returnKeyType="search"
          autoCorrect={false}
          style={[styles.searchInput, { color: theme.text }]}
        />
        {query.length > 0 ? (
          <Pressable
            onPress={() => setQuery('')}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Xoá từ khoá tìm kiếm">
            <Ionicons name="close-circle" size={18} color={theme.textMuted} />
          </Pressable>
        ) : null}
      </View>

      {/* 4. Category Filter Pills + Collection Tag Chips */}
      <View style={styles.filterBlock}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterScroll}>
          {KIND_FILTERS.map((f) => {
            const active = kindFilter === f.value;
            const kindCount = f.value === 'all' ? count : countsByKind[f.value];
            return (
              <Pressable
                key={f.value}
                onPress={() => setKindFilter(f.value)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={({ pressed }) => [
                  styles.filterPill,
                  {
                    backgroundColor: active ? theme.accent : theme.card,
                    borderColor: active ? theme.accent : theme.border,
                  },
                  pressed && styles.pressedSoft,
                ]}>
                <Ionicons
                  name={f.icon}
                  size={14}
                  color={active ? theme.accentOnFill : theme.textSecondary}
                />
                <Text
                  style={[
                    styles.filterPillText,
                    { color: active ? theme.accentOnFill : theme.textSecondary },
                  ]}>
                  {f.label}
                </Text>
                {kindCount > 0 ? (
                  <View
                    style={[
                      styles.filterPillBadge,
                      {
                        backgroundColor: active
                          ? 'rgba(255,255,255,0.22)'
                          : theme.backgroundElement,
                      },
                    ]}>
                    <Text
                      style={[
                        styles.filterPillBadgeText,
                        { color: active ? theme.accentOnFill : theme.textMuted },
                      ]}>
                      {kindCount}
                    </Text>
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </ScrollView>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.filterScroll}>
          {TAG_FILTERS.map((t) => {
            const active = tagFilter === t.value;
            const meta = t.value === 'all' ? null : TAG_META[t.value];
            const activeBg = meta ? theme[meta.soft] : theme.accentSoft;
            const activeColor = meta ? theme[meta.color] : theme.accentText;
            return (
              <Pressable
                key={t.value}
                onPress={() => setTagFilter(t.value)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={({ pressed }) => [
                  styles.tagChip,
                  {
                    backgroundColor: active ? activeBg : theme.backgroundElement,
                    borderColor: active ? activeColor : 'transparent',
                  },
                  pressed && styles.pressedSoft,
                ]}>
                {meta ? (
                  <Ionicons
                    name={meta.icon}
                    size={12}
                    color={active ? activeColor : theme.textMuted}
                  />
                ) : (
                  <Ionicons
                    name="pricetags-outline"
                    size={12}
                    color={active ? activeColor : theme.textMuted}
                  />
                )}
                <Text
                  style={[
                    styles.tagChipText,
                    { color: active ? activeColor : theme.textSecondary },
                  ]}>
                  {t.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {/* 5. Saved Items List or Friendly Empty States */}
      {count === 0 ? (
        <View style={styles.emptyWrap}>
          <EmptyState
            icon="bookmark-outline"
            title="Kho Lưu Trữ còn trống"
            message="Chạm vào biểu tượng đánh dấu (Bookmark) trên bất kỳ bài đăng, thông báo, ảnh Google Drive hay tài liệu nào để lưu lại xem nhanh bất cứ lúc nào."
            actionLabel="Khám phá Bảng tin"
            actionIcon="newspaper-outline"
            onAction={() => router.push('/announcements' as never)}
          />
          <View style={styles.emptyQuickLinks}>
            <Pressable
              onPress={() => router.push('/gallery' as never)}
              style={({ pressed }) => [
                styles.quickLinkPill,
                { backgroundColor: theme.card, borderColor: theme.border },
                pressed && styles.pressedSoft,
              ]}>
              <Ionicons name="images-outline" size={15} color={theme.purple} />
              <Text style={[styles.quickLinkText, { color: theme.text }]}>Kho Ảnh Drive</Text>
            </Pressable>
            <Pressable
              onPress={() => router.push('/resources' as never)}
              style={({ pressed }) => [
                styles.quickLinkPill,
                { backgroundColor: theme.card, borderColor: theme.border },
                pressed && styles.pressedSoft,
              ]}>
              <Ionicons name="library-outline" size={15} color={theme.accent} />
              <Text style={[styles.quickLinkText, { color: theme.text }]}>Kho Tài liệu</Text>
            </Pressable>
          </View>
        </View>
      ) : filteredItems.length === 0 ? (
        <EmptyState
          icon="search-outline"
          title="Không tìm thấy mục phù hợp"
          message="Thử từ khoá khác hoặc bỏ chọn bớt bộ lọc danh mục & nhãn."
          actionLabel={hasActiveFilters ? 'Xoá bộ lọc' : undefined}
          actionIcon="refresh-outline"
          onAction={hasActiveFilters ? resetFilters : undefined}
        />
      ) : (
        <View style={styles.listStack}>
          {hasActiveFilters ? (
            <View style={styles.resultCountRow}>
              <Text style={[styles.resultCountText, { color: theme.textMuted }]}>
                Hiển thị {filteredItems.length} / {count} mục đã lưu
              </Text>
              <Pressable onPress={resetFilters} hitSlop={8}>
                <Text style={[styles.clearFilterText, { color: theme.accentText }]}>
                  Đặt lại bộ lọc
                </Text>
              </Pressable>
            </View>
          ) : null}

          {filteredItems.map((item) => (
            <SavedVaultCard
              key={item.id}
              item={item}
              imageFailed={Boolean(failedImageIds[item.id])}
              onImageError={handleImageError}
              onOpen={handleOpen}
              onCycleTag={handleCycleTag}
              onShare={handleShare}
              onRemove={handleRemove}
            />
          ))}
        </View>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  headerRow: {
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
  headerTexts: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  headerTitleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerTitle: {
    fontSize: 21,
    fontWeight: '800',
    letterSpacing: -0.4,
    lineHeight: 26,
  },
  countPill: {
    paddingHorizontal: 9,
    paddingVertical: 2,
    borderRadius: Radius.pill,
  },
  countPillText: {
    fontSize: 12,
    fontWeight: '800',
  },
  headerSubtitle: {
    fontSize: 12.5,
    lineHeight: 17,
  },

  /* Summary 4-card strip */
  summaryRow: {
    flexDirection: 'row',
    gap: 8,
  },
  summaryCard: {
    flex: 1,
    minWidth: 0,
    borderRadius: Radius.md,
    borderWidth: 1,
    paddingVertical: 10,
    paddingHorizontal: 8,
    alignItems: 'center',
    gap: 4,
  },
  summaryIconDot: {
    width: 28,
    height: 28,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  summaryCount: {
    fontSize: 16,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
    lineHeight: 20,
  },
  summaryLabel: {
    fontSize: 10.5,
    fontWeight: '600',
    textAlign: 'center',
  },

  /* Search pill */
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: Radius.pill,
    borderWidth: 1,
    paddingHorizontal: 14,
    minHeight: 44,
  },
  searchInput: {
    flex: 1,
    fontSize: 14.5,
    fontWeight: '500',
    paddingVertical: 8,
    ...({ outlineStyle: 'none' } as object),
  },

  /* Filters */
  filterBlock: {
    gap: 8,
  },
  filterScroll: {
    gap: 7,
    paddingRight: 8,
  },
  filterPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  filterPillText: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  filterPillBadge: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: Radius.pill,
  },
  filterPillBadgeText: {
    fontSize: 10.5,
    fontWeight: '800',
  },
  tagChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  tagChipText: {
    fontSize: 11.5,
    fontWeight: '700',
  },

  /* List & Cards */
  listStack: {
    gap: 12,
  },
  resultCountRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
  },
  resultCountText: {
    fontSize: 12,
    fontWeight: '600',
  },
  clearFilterText: {
    fontSize: 12,
    fontWeight: '700',
  },
  vaultCard: {
    padding: 0,
    overflow: 'hidden',
  },
  cardBodyPressable: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    padding: 14,
  },
  thumbBox: {
    width: 64,
    height: 64,
    borderRadius: 14,
    borderWidth: 1,
    overflow: 'hidden',
  },
  thumbImg: {
    width: '100%',
    height: '100%',
  },
  kindIconBox: {
    width: 50,
    height: 50,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardTexts: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  metaTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  kindBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: Radius.pill,
  },
  kindBadgeText: {
    fontSize: 10.5,
    fontWeight: '700',
  },
  savedTime: {
    fontSize: 11,
    fontWeight: '500',
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '700',
    lineHeight: 20,
    letterSpacing: -0.2,
  },
  cardSnippet: {
    fontSize: 13,
    lineHeight: 18,
  },
  authorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 2,
  },
  authorText: {
    fontSize: 11.5,
    fontWeight: '500',
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    marginHorizontal: 14,
  },
  actionFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  tagPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  tagPillText: {
    fontSize: 11.5,
    fontWeight: '700',
  },
  footerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  openBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 11,
    height: 32,
    borderRadius: Radius.pill,
  },
  openBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  iconActionBtn: {
    width: 32,
    height: 32,
    borderRadius: Radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyWrap: {
    gap: 12,
  },
  emptyQuickLinks: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 10,
    flexWrap: 'wrap',
  },
  quickLinkPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  quickLinkText: {
    fontSize: 13,
    fontWeight: '700',
  },
  pressedSoft: {
    opacity: 0.78,
  },
});
