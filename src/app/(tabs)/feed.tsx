import Ionicons from '@expo/vector-icons/Ionicons';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Linking,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { EntryCard } from '@/components/entry-card';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { DESKTOP_SIDEBAR_BREAKPOINT, Screen } from '@/components/ui/screen';
import { useToast } from '@/components/ui/toast';
import { ENTRY_CATEGORIES, ENTRY_CATEGORY_LIST } from '@/constants/entry-meta';
import { MaxContentWidth, Radius, Spacing, TabBarSpace } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import {
  buildDriveFallbackThumbnailUrl,
  buildDriveThumbnailUrl,
  extractDriveFileId,
  getLocalPreviewUri,
  isGoogleDriveUrl,
} from '@/lib/drive';
import { stripVietnamese } from '@/lib/intelligence';
import { sanitizeHttpUrl } from '@/lib/url-safety';
import { useClassStore } from '@/store/class-store';
import type { Entry, EntryCategory, EntryStatus } from '@/types/models';

type IoniconName = keyof typeof Ionicons.glyphMap;

const FeedProofPreview = memo(function FeedProofPreview({
  proofUrl,
  onPress,
}: {
  proofUrl: string;
  onPress: () => void;
}) {
  const theme = useTheme();
  const [attempt, setAttempt] = useState({ url: proofUrl, index: 0 });

  const isDocLink = /\/(document|spreadsheets|presentation)\/d\//i.test(proofUrl);
  const driveId = isDocLink ? null : extractDriveFileId(proofUrl);
  if (!driveId) return null;

  const localUri = getLocalPreviewUri(driveId);
  const primary = buildDriveThumbnailUrl(driveId, 600);
  const fallback = buildDriveFallbackThumbnailUrl(driveId, 600);

  const candidates: string[] = [];
  for (const candidate of [localUri, primary, fallback]) {
    if (candidate && !candidates.includes(candidate)) {
      candidates.push(candidate);
    }
  }

  const activeIdx = attempt.url === proofUrl ? attempt.index : 0;
  if (activeIdx >= candidates.length) return null;

  const uri = candidates[activeIdx];

  return (
    <Pressable
      onPress={(e) => {
        e.stopPropagation?.();
        onPress();
      }}
      accessibilityRole="button"
      accessibilityLabel="Mở ảnh minh chứng"
      style={({ pressed }) => [
        styles.proofThumbWrap,
        { backgroundColor: theme.backgroundElement, borderColor: theme.border },
        pressed && styles.pressedSoft,
      ]}>
      <Image
        source={{ uri }}
        contentFit="cover"
        cachePolicy="memory-disk"
        transition={120}
        onError={() =>
          setAttempt((prev) => {
            const current = prev.url === proofUrl ? prev.index : 0;
            return { url: proofUrl, index: current + 1 };
          })
        }
        style={styles.proofThumbImg}
      />
      <View style={styles.proofThumbBadge}>
        <Ionicons name="image-outline" size={11} color="#FFFFFF" />
        <Text style={styles.proofThumbBadgeText}>Ảnh minh chứng · Chạm để mở</Text>
      </View>
    </Pressable>
  );
});

type Filter = 'all' | EntryStatus;
type CatFilter = 'all' | EntryCategory;
type KindFilter = 'all' | 'bonus' | 'violation' | 'study' | 'achievement' | 'academic' | 'duty';

const STATUS_FILTERS: { value: Filter; label: string; icon: IoniconName }[] = [
  { value: 'all', label: 'Tất cả', icon: 'layers-outline' },
  { value: 'pending', label: 'Chờ duyệt', icon: 'time-outline' },
  { value: 'approved', label: 'Đã duyệt', icon: 'checkmark-circle-outline' },
  { value: 'rejected', label: 'Từ chối', icon: 'close-circle-outline' },
];

const KIND_FILTERS: { value: KindFilter; label: string; icon: IoniconName }[] = [
  { value: 'all', label: 'Mọi loại', icon: 'apps-outline' },
  { value: 'bonus', label: 'Điểm cộng', icon: 'add-circle-outline' },
  { value: 'violation', label: 'Điểm trừ', icon: 'remove-circle-outline' },
  { value: 'study', label: 'Stamp phát biểu', icon: 'book-outline' },
  { value: 'achievement', label: 'Thành tích', icon: 'trophy-outline' },
  { value: 'academic', label: 'Học thuật', icon: 'school-outline' },
  { value: 'duty', label: 'Trực nhật', icon: 'leaf-outline' },
];

const FEED_PAGE_SIZE = 30;
const keyByEntryId = (item: Entry) => item.id;

const ListItemGap = memo(function ListItemGap() {
  return <View style={styles.itemGap} />;
});

export default function FeedScreen() {
  const {
    entries,
    role,
    canViewAll,
    canEditClass,
    isOfficer,
    officerPositionLabel,
    canRecordStudy,
    canRecordStudyClassWide,
    canRecordBonus,
    canRecordViolation,
    canDeleteStudyStamp,
    deleteStudyStamp,
    classRosterPublic,
    currentStudentId,
    getStudent,
    setEntryStatus,
    clearEntryProof,
    approveAllPending,
    pullNow,
  } = useClassStore();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { showToast } = useToast();
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [filter, setFilter] = useState<Filter>('all');
  const [kindFilter, setKindFilter] = useState<KindFilter>('all');
  const [catFilter, setCatFilter] = useState<CatFilter>('all');
  const [showCatRow, setShowCatRow] = useState(false);
  const [confirmProofEntryId, setConfirmProofEntryId] = useState<string | null>(null);
  const [deletingProofEntryId, setDeletingProofEntryId] = useState<string | null>(null);
  const [confirmStampEntryId, setConfirmStampEntryId] = useState<string | null>(null);
  const [deletingStampEntryId, setDeletingStampEntryId] = useState<string | null>(null);
  const confirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stampConfirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await pullNow();
    } finally {
      setRefreshing(false);
    }
  }, [pullNow]);

  const rosterById = useMemo(
    () => new Map(classRosterPublic.map((s) => [s.id, s])),
    [classRosterPublic],
  );

  useEffect(() => {
    return () => {
      if (confirmTimerRef.current) {
        clearTimeout(confirmTimerRef.current);
        confirmTimerRef.current = null;
      }
      if (stampConfirmTimerRef.current) {
        clearTimeout(stampConfirmTimerRef.current);
        stampConfirmTimerRef.current = null;
      }
    };
  }, []);

  const counts = useMemo(() => {
    const result: Record<Filter, number> = {
      all: entries.length,
      pending: 0,
      approved: 0,
      rejected: 0,
    };
    for (const entry of entries) result[entry.status] += 1;
    return result;
  }, [entries]);

  const kindCounts = useMemo(() => {
    const c: Record<KindFilter, number> = {
      all: entries.length,
      bonus: 0,
      violation: 0,
      study: 0,
      achievement: 0,
      academic: 0,
      duty: 0,
    };
    for (const entry of entries) {
      const isViol = entry.kind === 'violation' || entry.points < 0;
      const isBonus = !isViol && entry.points > 0;
      const isDuty = entry.source === 'duty_diligence';
      const isStudy = entry.kind === 'study';
      const isAcademic = entry.category === 'academic';
      if (isBonus) c.bonus += 1;
      if (isViol) c.violation += 1;
      if (isStudy) c.study += 1;
      if (entry.kind === 'achievement') c.achievement += 1;
      if (isAcademic) c.academic += 1;
      if (isDuty) c.duty += 1;
    }
    return c;
  }, [entries]);

  const sorted = useMemo(() => {
    const q = stripVietnamese(deferredQuery);
    return entries
      .filter((entry) => {
        const matchStatus = filter === 'all' || entry.status === filter;
        const matchCat = catFilter === 'all' || entry.category === catFilter;
        const isViol = entry.kind === 'violation' || entry.points < 0;
        const isBonus = !isViol && entry.points > 0;
        const isDuty = entry.source === 'duty_diligence';
        const isStudy = entry.kind === 'study';
        const matchKind =
          kindFilter === 'all'
            ? true
            : kindFilter === 'bonus'
              ? isBonus
              : kindFilter === 'violation'
                ? isViol
                : kindFilter === 'study'
                  ? isStudy
                  : kindFilter === 'achievement'
                    ? entry.kind === 'achievement'
                    : kindFilter === 'academic'
                      ? entry.category === 'academic'
                      : isDuty;
        const studentName =
          getStudent(entry.studentId)?.name ?? rosterById.get(entry.studentId)?.name ?? '';
        const matchQuery =
          !q ||
          stripVietnamese(
            `${entry.title} ${entry.subject ?? ''} ${studentName} ${entry.description ?? ''} ${entry.recordedByName ?? ''} ${entry.recordedByPosition ?? ''}`,
          ).includes(q);
        return matchStatus && matchCat && matchKind && matchQuery;
      })
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [entries, filter, kindFilter, catFilter, deferredQuery, getStudent, rosterById]);

  const handleApproveAll = () => {
    approveAllPending();
    showToast(`Đã duyệt tất cả ${counts.pending} mục chờ duyệt!`);
  };

  const openProof = useCallback(
    (url: string) => {
      const safe = sanitizeHttpUrl(url);
      if (!safe) {
        showToast('Liên kết minh chứng không hợp lệ', 'warning');
        return;
      }
      Linking.openURL(safe).catch(() => showToast('Không thể mở liên kết minh chứng', 'warning'));
    },
    [showToast],
  );

  const handleRemoveEntryProof = async (entryId: string) => {
    if (deletingProofEntryId) return;
    if (confirmProofEntryId !== entryId) {
      if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
      setConfirmProofEntryId(entryId);
      confirmTimerRef.current = setTimeout(() => {
        confirmTimerRef.current = null;
        setConfirmProofEntryId(null);
      }, 3_500);
      showToast('Bấm lại lần nữa để xoá tệp minh chứng khỏi bài, Drive & Excel', 'warning');
      return;
    }
    if (confirmTimerRef.current) {
      clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
    setConfirmProofEntryId(null);
    setDeletingProofEntryId(entryId);
    try {
      await clearEntryProof(entryId);
      showToast('Đã xoá tệp minh chứng khỏi bài đăng, Drive & Excel!', 'info');
    } finally {
      setDeletingProofEntryId(null);
    }
  };

  const handleDeleteStudyStamp = async (entry: Entry) => {
    if (deletingStampEntryId) return;
    if (confirmStampEntryId !== entry.id) {
      if (stampConfirmTimerRef.current) clearTimeout(stampConfirmTimerRef.current);
      setConfirmStampEntryId(entry.id);
      stampConfirmTimerRef.current = setTimeout(() => {
        stampConfirmTimerRef.current = null;
        setConfirmStampEntryId(null);
      }, 3_500);
      showToast('Bấm lại lần nữa để xoá stamp phát biểu này', 'warning');
      return;
    }
    if (stampConfirmTimerRef.current) {
      clearTimeout(stampConfirmTimerRef.current);
      stampConfirmTimerRef.current = null;
    }
    setConfirmStampEntryId(null);
    setDeletingStampEntryId(entry.id);
    try {
      const ok = await deleteStudyStamp(entry.id);
      showToast(
        ok ? 'Đã xoá stamp phát biểu!' : 'Bạn không có quyền xoá stamp này',
        ok ? 'info' : 'danger',
      );
    } finally {
      setDeletingStampEntryId(null);
    }
  };

  const primaryCtaMode =
    canRecordViolation && !canRecordBonus && !canEditClass
      ? 'violation'
      : canRecordStudy && !canRecordBonus && !canEditClass
        ? 'study'
        : undefined;

  const filterKey = `${query}|${filter}|${kindFilter}|${catFilter}`;
  const [pageState, setPageState] = useState({ key: filterKey, limit: FEED_PAGE_SIZE });
  const visibleLimit = pageState.key === filterKey ? pageState.limit : FEED_PAGE_SIZE;
  const pagedEntries = sorted.slice(0, visibleLimit);
  const remainingCount = Math.max(0, sorted.length - pagedEntries.length);

  const primaryCtaLabel =
    primaryCtaMode === 'violation'
      ? 'Ghi học sinh vi phạm'
      : primaryCtaMode === 'study'
        ? canRecordStudyClassWide
          ? 'Ghi Stamp toàn lớp'
          : 'Cộng Stamp Tổ'
        : canRecordBonus && !canEditClass && !canRecordViolation
          ? 'Ghi điểm cộng Tổ'
          : canRecordBonus && canRecordViolation && !canEditClass
            ? 'Ghi điểm / Vi phạm'
            : 'Ghi thành tích mới';

  const primaryShortLabel =
    primaryCtaMode === 'violation'
      ? 'Vi phạm'
      : primaryCtaMode === 'study'
        ? 'Cộng Stamp'
        : 'Ghi điểm';

  const hasActiveFilters =
    filter !== 'all' || kindFilter !== 'all' || catFilter !== 'all' || Boolean(query.trim());

  const resetFilters = () => {
    setQuery('');
    setFilter('all');
    setKindFilter('all');
    setCatFilter('all');
  };

  const openEntryComposer = () => {
    if (primaryCtaMode) {
      router.push({ pathname: '/entry-form', params: { mode: primaryCtaMode } } as never);
    } else {
      router.push('/entry-form' as never);
    }
  };

  const listHeader = (
    <View style={styles.listHeader}>
      {/* Clean Minimalist Social Timeline Header */}
      <View style={styles.topHeaderRow}>
        <View style={styles.topHeaderTexts}>
          <Text style={[styles.screenTitle, { color: theme.text }]} numberOfLines={1}>
            {canViewAll || isOfficer ? 'Nhật ký hoạt động' : 'Hoạt động của tôi'}
          </Text>
          <Text style={[styles.screenSubtitle, { color: theme.textMuted }]} numberOfLines={1}>
            {canViewAll
              ? `${sorted.length} / ${entries.length} ghi nhận · ${counts.approved} đã duyệt`
              : isOfficer
                ? `${sorted.length} mục · ${officerPositionLabel ?? 'Ban cán sự'}`
                : `${sorted.length} mục của bạn · Riêng tư với GVCN`}
          </Text>
        </View>

        <Pressable
          onPress={openEntryComposer}
          accessibilityRole="button"
          accessibilityLabel={primaryCtaLabel}
          style={({ pressed }) => [
            styles.primaryPillBtn,
            { backgroundColor: theme.accent },
            pressed && styles.pressedSoft,
          ]}>
          <Ionicons name="add" size={17} color={theme.accentOnFill} />
          <Text style={[styles.primaryPillText, { color: theme.accentOnFill }]}>
            {primaryShortLabel}
          </Text>
        </Pressable>
      </View>

      {/* Pending Teacher Review Banner (compact, subtle) */}
      {role === 'teacher' && counts.pending > 0 ? (
        <View
          style={[
            styles.pendingBar,
            { backgroundColor: theme.warningSoft, borderColor: `${theme.warning}38` },
          ]}>
          <View style={styles.pendingBarLead}>
            <Ionicons name="time" size={16} color={theme.warning} />
            <Text style={[styles.pendingBarText, { color: theme.text }]} numberOfLines={1}>
              {`${counts.pending} ghi nhận đang chờ duyệt`}
            </Text>
          </View>
          <Pressable
            onPress={handleApproveAll}
            accessibilityRole="button"
            accessibilityLabel={`Duyệt tất cả ${counts.pending} mục chờ duyệt`}
            style={({ pressed }) => [
              styles.pendingApproveBtn,
              { backgroundColor: theme.warning },
              pressed && styles.pressedSoft,
            ]}>
            <Ionicons name="checkmark-done" size={14} color="#0F172A" />
            <Text style={[styles.pendingApproveText, { color: '#0F172A' }]}>Duyệt hết</Text>
          </Pressable>
        </View>
      ) : null}

      {/* Clean Search Bar + Category Filter Toggle + Stamp Shortcut */}
      <View style={styles.searchRow}>
        <View
          style={[
            styles.searchPill,
            { backgroundColor: theme.card, borderColor: theme.border },
          ]}>
          <Ionicons name="search" size={17} color={theme.textMuted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Tìm học sinh, môn học, phát biểu, vi phạm..."
            placeholderTextColor={theme.textMuted}
            style={[styles.searchInput, { color: theme.text }]}
          />
          {query.length > 0 ? (
            <Pressable
              onPress={() => setQuery('')}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Xoá tìm kiếm">
              <Ionicons name="close-circle" size={17} color={theme.textMuted} />
            </Pressable>
          ) : null}
        </View>

        <Pressable
          onPress={() => setShowCatRow((v) => !v)}
          accessibilityRole="button"
          accessibilityLabel="Lọc theo lĩnh vực hoạt động"
          accessibilityState={{ selected: showCatRow || catFilter !== 'all' }}
          style={({ pressed }) => [
            styles.iconCircleBtn,
            {
              backgroundColor:
                showCatRow || catFilter !== 'all' ? theme.accentSoft : theme.card,
              borderColor:
                showCatRow || catFilter !== 'all' ? theme.accent : theme.border,
            },
            pressed && styles.pressedSoft,
          ]}>
          <Ionicons
            name="options-outline"
            size={18}
            color={showCatRow || catFilter !== 'all' ? theme.accentText : theme.textSecondary}
          />
        </Pressable>

        <Pressable
          onPress={() =>
            router.push({
              pathname: '/study',
              params: { tab: canRecordStudy ? 'record' : 'semester1' },
            } as never)
          }
          accessibilityRole="button"
          accessibilityLabel={
            canRecordStudy
              ? canRecordStudyClassWide
                ? 'Cộng & xem Stamp'
                : 'Cộng & xem Stamp Tổ'
              : 'Thống kê Stamp HK I'
          }
          style={({ pressed }) => [
            styles.iconCircleBtn,
            { backgroundColor: theme.successSoft, borderColor: 'transparent' },
            pressed && styles.pressedSoft,
          ]}>
          <Ionicons name="book-outline" size={18} color={theme.success} />
        </Pressable>
      </View>

      {/* Primary Horizontal Scrollable Filter Pills: Status */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.pillStrip}>
        {STATUS_FILTERS.map((item) => {
          const active = filter === item.value;
          return (
            <Pressable
              key={item.value}
              onPress={() => setFilter(item.value)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`${item.label} (${counts[item.value]})`}
              style={({ pressed }) => [
                styles.filterPill,
                {
                  backgroundColor: active ? theme.accent : theme.card,
                  borderColor: active ? theme.accent : theme.border,
                },
                pressed && styles.pressedSoft,
              ]}>
              <Text
                style={[
                  styles.filterPillText,
                  { color: active ? theme.accentOnFill : theme.textSecondary },
                ]}>
                {counts[item.value] > 0 || item.value === 'all'
                  ? `${item.label} · ${counts[item.value]}`
                  : item.label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {/* Secondary Horizontal Scrollable Filter Pills: Point Type / Kind */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.pillStrip}>
        {KIND_FILTERS.map((item) => {
          const active = kindFilter === item.value;
          const activeBg =
            item.value === 'bonus' || item.value === 'study'
              ? theme.successSoft
              : item.value === 'violation'
                ? theme.dangerSoft
                : theme.accentSoft;
          const activeFg =
            item.value === 'bonus' || item.value === 'study'
              ? theme.success
              : item.value === 'violation'
                ? theme.danger
                : theme.accentText;
          return (
            <Pressable
              key={item.value}
              onPress={() => setKindFilter(item.value)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`${item.label} (${kindCounts[item.value]})`}
              style={({ pressed }) => [
                styles.subPill,
                {
                  backgroundColor: active ? activeBg : theme.backgroundElement,
                },
                pressed && styles.pressedSoft,
              ]}>
              <Ionicons
                name={item.icon}
                size={13}
                color={active ? activeFg : theme.textMuted}
              />
              <Text
                style={[
                  styles.subPillText,
                  { color: active ? activeFg : theme.textSecondary },
                ]}>
                {`${item.label}${kindCounts[item.value] > 0 && item.value !== 'all' ? ` (${kindCounts[item.value]})` : ''}`}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {/* Collapsible Category Pill Strip */}
      {showCatRow || catFilter !== 'all' ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.pillStrip}>
          <Pressable
            onPress={() => setCatFilter('all')}
            accessibilityRole="button"
            accessibilityState={{ selected: catFilter === 'all' }}
            style={({ pressed }) => [
              styles.subPill,
              {
                backgroundColor:
                  catFilter === 'all' ? theme.accentSoft : theme.backgroundElement,
              },
              pressed && styles.pressedSoft,
            ]}>
            <Text
              style={[
                styles.subPillText,
                {
                  color: catFilter === 'all' ? theme.accentText : theme.textSecondary,
                },
              ]}>
              Mọi lĩnh vực
            </Text>
          </Pressable>
          {ENTRY_CATEGORY_LIST.map((cat) => {
            const active = catFilter === cat;
            return (
              <Pressable
                key={cat}
                onPress={() => setCatFilter(cat)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={({ pressed }) => [
                  styles.subPill,
                  {
                    backgroundColor: active ? theme.accentSoft : theme.backgroundElement,
                  },
                  pressed && styles.pressedSoft,
                ]}>
                <Ionicons
                  name={ENTRY_CATEGORIES[cat].icon}
                  size={13}
                  color={active ? theme.accentText : theme.textMuted}
                />
                <Text
                  style={[
                    styles.subPillText,
                    { color: active ? theme.accentText : theme.textSecondary },
                  ]}>
                  {ENTRY_CATEGORIES[cat].label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}
    </View>
  );

  const listEmpty = (
    <View style={styles.emptyWrap}>
      <EmptyState
        title={hasActiveFilters ? 'Chưa có mục phù hợp' : 'Chưa có hoạt động nào được ghi nhận'}
        message={
          hasActiveFilters
            ? 'Thử đặt lại bộ lọc hoặc tìm bằng từ khoá khác nhé.'
            : 'Bắt đầu ghi nhận thành tích, hoạt động hoặc phát biểu đầu tiên cho lớp!'
        }
      />
      {hasActiveFilters ? (
        <Button
          label={'Đặt lại bộ lọc'}
          variant={'soft'}
          size={'sm'}
          icon={'refresh-outline'}
          onPress={resetFilters}
        />
      ) : (
        <Button
          label={primaryCtaLabel}
          size={'sm'}
          icon={'add-circle-outline'}
          onPress={openEntryComposer}
        />
      )}
    </View>
  );

  const listFooter =
    remainingCount > 0 ? (
      <View style={styles.loadMoreWrap}>
        <Text style={[styles.loadMoreHint, { color: theme.textMuted }]}>
          {`Đang hiển thị ${pagedEntries.length} / ${sorted.length} mục`}
        </Text>
        <Button
          label={`Tải thêm ${Math.min(FEED_PAGE_SIZE, remainingCount)} mục (còn ${remainingCount})`}
          variant={'soft'}
          icon={'chevron-down-circle-outline'}
          onPress={() =>
            setPageState({ key: filterKey, limit: visibleLimit + FEED_PAGE_SIZE })
          }
        />
      </View>
    ) : undefined;

  const renderEntryItem = ({ item: entry }: { item: Entry }) => {
    const isStudy = entry.kind === 'study';
    const student = getStudent(entry.studentId);
    const pubStudent = rosterById.get(entry.studentId);
    const studentName = student?.name ?? pubStudent?.name ?? 'Học sinh';
    const studentGroup = student?.group ?? pubStudent?.group ?? null;
    const canDeleteStamp = isStudy && canDeleteStudyStamp(entry);
    const canOpenForm =
      canEditClass ||
      canDeleteStamp ||
      (entry.status === 'pending' && entry.studentId === currentStudentId);
    const canOpenStudent = canViewAll || entry.studentId === currentStudentId;
    const canRemoveProof =
      Boolean(entry.proofUrl) &&
      (canEditClass ||
        (Boolean(currentStudentId) &&
          entry.studentId === currentStudentId &&
          entry.status === 'pending'));
    const canReviewPending = role === 'teacher' && entry.status === 'pending';

    return (
      <EntryCard
        entry={entry}
        studentName={studentName}
        studentGroup={studentGroup}
        onPress={
          canOpenForm
            ? () =>
                router.push({ pathname: '/entry-form', params: { id: entry.id } } as never)
            : canOpenStudent
              ? () =>
                  router.push({
                    pathname: '/student/[id]',
                    params: { id: entry.studentId },
                  } as never)
              : undefined
        }
        onPressStudent={
          canOpenStudent
            ? () =>
                router.push({
                  pathname: '/student/[id]',
                  params: { id: entry.studentId },
                } as never)
            : undefined
        }
        proofPreview={
          entry.proofUrl && isGoogleDriveUrl(entry.proofUrl) ? (
            <FeedProofPreview
              proofUrl={entry.proofUrl}
              onPress={() => openProof(entry.proofUrl!)}
            />
          ) : undefined
        }
        onOpenProof={entry.proofUrl ? () => openProof(entry.proofUrl!) : undefined}
        onRemoveProof={canRemoveProof ? () => void handleRemoveEntryProof(entry.id) : undefined}
        removeProofConfirming={confirmProofEntryId === entry.id}
        removeProofLoading={deletingProofEntryId === entry.id}
        onApprove={
          canReviewPending
            ? () => {
                setEntryStatus(entry.id, 'approved');
                showToast('Đã duyệt thành tích!');
              }
            : undefined
        }
        onReject={
          canReviewPending
            ? () => {
                setEntryStatus(entry.id, 'rejected');
                showToast('Đã từ chối mục này', 'warning');
              }
            : undefined
        }
        onDelete={canDeleteStamp ? () => void handleDeleteStudyStamp(entry) : undefined}
        deleteLabel="Xoá stamp"
        deleteConfirming={confirmStampEntryId === entry.id}
        deleteLoading={deletingStampEntryId === entry.id}
      />
    );
  };

  const refreshControl = useMemo(
    () => (
      <RefreshControl
        refreshing={refreshing}
        onRefresh={handleRefresh}
        tintColor={theme.accent}
        colors={[theme.accent]}
      />
    ),
    [refreshing, handleRefresh, theme.accent],
  );

  const { width } = useWindowDimensions();
  const isDesktopSidebar = Platform.OS === 'web' && width >= DESKTOP_SIDEBAR_BREAKPOINT;

  const listContentStyle = useMemo(
    () => [
      styles.listContent,
      {
        paddingTop: insets.top + Spacing.three,
        paddingBottom: (isDesktopSidebar ? Spacing.four : TabBarSpace) + insets.bottom,
      },
    ],
    [insets.top, insets.bottom, isDesktopSidebar],
  );

  return (
    <Screen scrollable={false}>
      <FlatList
        data={pagedEntries}
        keyExtractor={keyByEntryId}
        renderItem={renderEntryItem}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={listEmpty}
        ListFooterComponent={listFooter}
        ItemSeparatorComponent={ListItemGap}
        extraData={`${confirmProofEntryId ?? ''}|${deletingProofEntryId ?? ''}|${confirmStampEntryId ?? ''}|${deletingStampEntryId ?? ''}`}
        refreshControl={refreshControl}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        windowSize={5}
        initialNumToRender={12}
        maxToRenderPerBatch={10}
        removeClippedSubviews={Platform.OS !== 'web'}
        style={styles.list}
        contentContainerStyle={listContentStyle}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  list: { flex: 1, width: '100%' },
  listContent: {
    width: '100%',
    maxWidth: MaxContentWidth + Spacing.three * 2,
    alignSelf: 'center',
    paddingHorizontal: Spacing.three,
  },
  listHeader: {
    gap: 12,
    marginBottom: 14,
  },
  itemGap: { height: 12 },

  /* Top Timeline Header */
  topHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  topHeaderTexts: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  screenTitle: {
    fontSize: 24,
    fontWeight: '800',
    letterSpacing: -0.5,
  },
  screenSubtitle: {
    fontSize: 12.5,
    fontWeight: '500',
  },
  primaryPillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: Radius.pill,
  },
  primaryPillText: {
    fontSize: 13.5,
    fontWeight: '700',
  },

  /* Pending Approval Bar */
  pendingBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 14,
    borderWidth: 1,
  },
  pendingBarLead: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
  },
  pendingBarText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
  },
  pendingApproveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: Radius.pill,
  },
  pendingApproveText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '700',
  },

  /* Search & Quick Actions */
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  searchPill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 13,
    height: 42,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    paddingVertical: 0,
    ...({ outlineStyle: 'none' } as object),
  },
  iconCircleBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },

  /* Horizontal Filter Pills */
  pillStrip: {
    gap: 7,
    paddingRight: Spacing.three,
  },
  filterPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 13,
    height: 34,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  filterPillText: {
    fontSize: 13,
    fontWeight: '700',
  },
  subPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 11,
    height: 30,
    borderRadius: Radius.pill,
  },
  subPillText: {
    fontSize: 12,
    fontWeight: '700',
  },

  /* Proof Thumbnail */
  proofThumbWrap: {
    width: '100%',
    height: 184,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  proofThumbImg: {
    width: '100%',
    height: '100%',
  },
  proofThumbBadge: {
    position: 'absolute',
    left: 10,
    bottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: Radius.pill,
  },
  proofThumbBadgeText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
  },

  /* Empty & Footer */
  emptyWrap: {
    alignItems: 'center',
    gap: Spacing.two,
  },
  loadMoreWrap: {
    marginTop: Spacing.three,
    gap: Spacing.two,
    alignItems: 'center',
  },
  loadMoreHint: {
    fontSize: 12,
    fontWeight: '600',
  },
  pressedSoft: {
    opacity: 0.76,
  },
});
