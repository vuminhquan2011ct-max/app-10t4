/**
 * Study Vault & Exam Prep Resources Hub (Kho Tài liệu & Đề cương Lớp 10T4).
 *
 * Crisp modern social archive with diacritic-insensitive search, subject & type
 * filter pills, Google Drive direct file upload, strict `sanitizeHttpUrl` link
 * validation, and 1-tap Bookmarks synced with the Personal Archive Vault (`/saved`).
 */

import Ionicons from '@expo/vector-icons/Ionicons';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  DriveAttachmentList,
  type DriveAttachmentItem,
} from '@/components/ui/drive-attachment-list';
import {
  DriveUploadButton,
  type PendingUploadPreview,
  type UploadedDriveFile,
} from '@/components/ui/drive-upload-button';
import { EmptyState } from '@/components/ui/empty-state';
import { FadeIn } from '@/components/ui/fade-in';
import { OptionPicker } from '@/components/ui/option-picker';
import { Screen } from '@/components/ui/screen';
import { TextField } from '@/components/ui/text-field';
import { useToast } from '@/components/ui/toast';
import { Radius, Spacing } from '@/constants/theme';
import {
  RESOURCE_SUBJECT_PRESETS,
  RESOURCE_TYPES,
  RESOURCE_TYPE_LIST,
} from '@/constants/utilities-meta';
import { useTheme } from '@/hooks/use-theme';
import {
  DRIVE_CONFIG,
  extractDriveFileIdFromUrl,
  formatBytes,
  getLocalPreviewUri,
} from '@/lib/drive';
import { saveUploadedFilesToGallery } from '@/lib/drive-gallery';
import { shareOrCopyText } from '@/lib/export';
import { stripVietnamese } from '@/lib/intelligence';
import { sanitizeHttpUrl } from '@/lib/url-safety';
import { useAuth } from '@/store/auth-store';
import { useClassStore } from '@/store/class-store';
import { useDecor } from '@/store/decor-store';
import { useSaved } from '@/store/saved-store';
import type { ClassResource, ResourceType } from '@/types/models';

function inferResourceType(file: UploadedDriveFile): ResourceType {
  if (file.kind === 'video') return 'video';
  const lower = file.name.toLowerCase();
  if (/\.(ppt|pptx|key)$/i.test(lower)) return 'slide';
  if (/(bai.?tap|de.?thi|kiem.?tra|exercise)/i.test(lower)) return 'exercise';
  if (/\.(pdf|doc|docx|xls|xlsx|txt|md)$/i.test(lower)) return 'outline';
  return 'link';
}

function normalizeSafeHttpUrl(rawUrl: string): string | undefined {
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
  return sanitizeHttpUrl(candidate);
}

export default function ResourcesScreen() {
  const auth = useAuth();
  const {
    classInfo,
    resources,
    savedResourceIds,
    memberRole,
    isTeacher,
    isSubjectTeacher,
    subjectName,
    currentStudentId,
    currentStudent,
    canEditClass,
    toggleResourceSaved,
    addResource,
    togglePinResource,
    removeResource,
    deleteUploadedFileEverywhere,
    pullNow,
  } = useClassStore();
  const {
    count: totalSavedCount,
    isSaved,
    toggleSaved,
    removeSaved,
  } = useSaved();
  const theme = useTheme();
  const decor = useDecor();
  const { showToast } = useToast();

  const [query, setQuery] = useState('');
  const [subjectFilter, setSubjectFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | ResourceType>('all');
  const [composerOpen, setComposerOpen] = useState(false);

  // Composer fields
  const [title, setTitle] = useState('');
  const [subject, setSubject] = useState(RESOURCE_SUBJECT_PRESETS[0]);
  const [type, setType] = useState<ResourceType>('outline');
  const [url, setUrl] = useState('');
  const [description, setDescription] = useState('');
  const [pinned, setPinned] = useState(false);
  const [uploadedPreview, setUploadedPreview] = useState<DriveAttachmentItem | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const confirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (confirmTimerRef.current) {
        clearTimeout(confirmTimerRef.current);
        confirmTimerRef.current = null;
      }
    };
  }, []);

  const isResourceBookmarked = useCallback(
    (resourceId: string) => isSaved('resource', resourceId),
    [isSaved],
  );

  const savedCount = useMemo(
    () => resources.filter((r) => isResourceBookmarked(r.id)).length,
    [resources, isResourceBookmarked],
  );
  const pinnedCount = useMemo(() => resources.filter((r) => r.pinned).length, [resources]);

  const distinctSubjectCount = useMemo(() => {
    const set = new Set<string>();
    for (const r of resources) {
      if (r.subject.trim()) set.add(r.subject.trim());
    }
    return set.size;
  }, [resources]);

  const subjects = useMemo(() => {
    const set = new Set<string>(RESOURCE_SUBJECT_PRESETS);
    for (const r of resources) {
      if (r.subject.trim()) set.add(r.subject.trim());
    }
    return ['all', 'saved', ...Array.from(set)];
  }, [resources]);

  const visible = useMemo(() => {
    const q = stripVietnamese(query);
    return resources.filter((item) => {
      const matchSub =
        subjectFilter === 'all'
          ? true
          : subjectFilter === 'saved'
            ? isResourceBookmarked(item.id)
            : item.subject.trim() === subjectFilter;
      const matchType = typeFilter === 'all' || item.type === typeFilter;
      const typeLabel = RESOURCE_TYPES[item.type]?.label ?? '';
      const matchQ =
        !q ||
        stripVietnamese(
          `${item.title} ${item.subject} ${typeLabel} ${item.description ?? ''} ${item.author}`,
        ).includes(q);
      return matchSub && matchType && matchQ;
    });
  }, [resources, subjectFilter, typeFilter, query, isResourceBookmarked]);

  const hasActiveFilters =
    subjectFilter !== 'all' || typeFilter !== 'all' || Boolean(query.trim());

  const openUrl = (rawUrl: string) => {
    const safe = normalizeSafeHttpUrl(rawUrl);
    if (!safe) {
      showToast('Liên kết tài liệu không hợp lệ hoặc không an toàn', 'warning');
      return;
    }
    Linking.openURL(safe).catch(() => showToast('Không thể mở liên kết này', 'warning'));
  };

  const handleToggleBookmark = (item: ClassResource) => {
    const meta = RESOURCE_TYPES[item.type] ?? RESOURCE_TYPES.link;
    const safeUrl = normalizeSafeHttpUrl(item.url);
    const savedNow = toggleSaved({
      kind: 'resource',
      refId: item.id,
      title: item.title,
      subtitle: `${item.subject} · ${meta.label}`,
      preview: item.description?.trim() || undefined,
      author: item.author,
      url: safeUrl,
      route: '/resources',
      tag: 'study',
    });
    if (Boolean(savedResourceIds[item.id]) !== savedNow) {
      toggleResourceSaved(item.id);
    }
    if (savedNow) {
      decor.recordMissionProgress('save_resource', 1);
    }
    if (Platform.OS !== 'web') {
      Haptics.selectionAsync().catch(() => {});
    }
    showToast(
      savedNow ? 'Đã lưu tài liệu vào Kho Đã Lưu' : 'Đã bỏ lưu tài liệu',
      savedNow ? 'success' : 'info',
    );
  };

  const uploaderDisplayName =
    auth.profile?.displayName?.trim() ||
    (isTeacher
      ? classInfo.teacherName
      : isSubjectTeacher
        ? `GV ${subjectName ?? 'Bộ môn'}`
        : currentStudent?.name || 'Thành viên 10T4');

  const handleDriveSelectionStart = (pending: PendingUploadPreview[]) => {
    const first = pending[0];
    if (!first) return;
    if (!title.trim()) {
      setTitle(first.fileName.replace(/\.[^.]+$/, ''));
    }
    setUploadedPreview({
      id: first.tempId,
      name: first.fileName,
      url: '',
      thumbnailUrl: first.localUri ?? null,
      localUri: first.localUri ?? null,
      mimeType: first.mimeType,
      sizeBytes: first.sizeBytes,
      kind: first.kind === 'image' ? 'photo' : first.kind,
      pending: true,
    });
  };

  const handleDriveItemUploaded = (first: UploadedDriveFile) => {
    setUrl(first.url);
    if (!title.trim()) {
      setTitle(first.name.replace(/\.[^.]+$/, ''));
    }
    setType(inferResourceType(first));
    if (!description.trim() && first.sizeBytes > 0) {
      setDescription(
        `Tệp lưu trên Google Drive ${DRIVE_CONFIG.folderName} (${formatBytes(first.sizeBytes)})`,
      );
    }
    setUploadedPreview({
      id: first.id,
      name: first.name,
      url: first.url,
      thumbnailUrl: first.thumbnailUrl,
      localUri: getLocalPreviewUri(first.id),
      downloadUrl: first.downloadUrl,
      mimeType: first.mimeType,
      sizeBytes: first.sizeBytes,
      kind: first.kind,
      pending: false,
    });
    // Non-blocking mirror to shared Gallery + Realtime Broadcast
    void saveUploadedFilesToGallery([first], {
      uploaderName: uploaderDisplayName,
      uploaderRole: memberRole,
      uploaderSubject: isSubjectTeacher ? subjectName : null,
      caption: `${subject} · ${title.trim() || first.name}`,
      category: first.kind === 'photo' ? 'class_photo' : 'lecture',
    }).catch(() => {});
    showToast(`Đã tải "${first.name}" lên Google Drive ${DRIVE_CONFIG.folderName}! ⚡`);
  };

  const handleDriveItemFailed = (tempId: string) => {
    setUploadedPreview((prev) => (prev && prev.id === tempId && prev.pending ? null : prev));
  };

  const handleRemoveDraftUpload = () => {
    const target = uploadedPreview;
    setUploadedPreview(null);
    setUrl('');
    if (target && !target.pending) {
      const driveFileId = extractDriveFileIdFromUrl(target.url) || target.id;
      void deleteUploadedFileEverywhere({
        driveFileId,
        fileUrl: target.url,
        fileName: target.name,
      }).catch(() => {});
      showToast('Đã xoá tệp khỏi bài soạn, Drive & Excel', 'info');
    }
  };

  const canDeleteResource = (item: ClassResource): boolean => {
    if (canEditClass) return true;
    if (currentStudentId && item.ownerStudentId && item.ownerStudentId === currentStudentId) {
      return true;
    }
    const myNorm = uploaderDisplayName.trim().toLowerCase();
    return Boolean(myNorm) && item.author.trim().toLowerCase() === myNorm;
  };

  const handleDeleteResource = (item: ClassResource) => {
    if (confirmDeleteId !== item.id) {
      if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
      setConfirmDeleteId(item.id);
      confirmTimerRef.current = setTimeout(() => {
        confirmTimerRef.current = null;
        setConfirmDeleteId(null);
      }, 3_500);
      showToast('Bấm lại lần nữa để xoá tài liệu khỏi App, Drive & Excel', 'warning');
      return;
    }
    if (confirmTimerRef.current) {
      clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
    setConfirmDeleteId(null);
    removeResource(item.id);
    removeSaved('resource', item.id);
    showToast('Đã xoá tài liệu khỏi Kho lớp, Drive & Excel!', 'warning');
  };

  const handlePublish = async () => {
    if (uploadedPreview?.pending) {
      showToast('Đợi vài giây để tệp hoàn tất tải lên Drive nhé!', 'info');
      return;
    }
    if (!title.trim() || !url.trim()) {
      showToast('Hãy nhập tiêu đề và đường link tài liệu', 'warning');
      return;
    }
    const safeUrl = normalizeSafeHttpUrl(url);
    if (!safeUrl) {
      showToast('Đường link tài liệu phải là liên kết http:// hoặc https:// hợp lệ', 'warning');
      return;
    }
    try {
      await addResource({
        title,
        subject,
        type,
        url: safeUrl,
        description,
        pinned: canEditClass ? pinned : false,
      });
      decor.recordMissionProgress('save_resource', 2);
      setTitle('');
      setUrl('');
      setDescription('');
      setPinned(false);
      setUploadedPreview(null);
      setComposerOpen(false);
      showToast('Đã chia sẻ tài liệu vào Kho học tập 10T4! 📚');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không thể lưu tài liệu', 'danger');
    }
  };

  return (
    <Screen withTabBar={false} onRefresh={pullNow}>
      <PageHeader
        title={'Kho Tài liệu & Đề cương'}
        subtitle={`Thư viện học tập lớp ${classInfo.name}`}
        rightIcon={composerOpen ? 'close' : 'add'}
        rightLabel={composerOpen ? 'Đóng' : 'Đóng góp'}
        onRightPress={() => setComposerOpen((v) => !v)}
      />

      {/* Crisp Social Study Archive Overview Strip */}
      <FadeIn index={0}>
        <Card style={styles.overviewCard}>
          <View style={styles.overviewHead}>
            <View style={styles.overviewIdentity}>
              <View style={[styles.libraryIcon, { backgroundColor: theme.accentSoft }]}>
                <Ionicons name="library-outline" size={20} color={theme.accent} />
              </View>
              <View style={styles.flex}>
                <Text style={[styles.overviewTitle, { color: theme.text }]} numberOfLines={1}>
                  {`Thư viện học tập ${classInfo.name}`}
                </Text>
                <Text style={[styles.overviewSub, { color: theme.textMuted }]} numberOfLines={1}>
                  {`${resources.length} tài liệu · ${pinnedCount} đề cương ghim · Đồng bộ Drive`}
                </Text>
              </View>
            </View>

            <View style={styles.overviewActions}>
              <Pressable
                onPress={() => router.push('/saved' as never)}
                accessibilityRole="button"
                accessibilityLabel="Mở Kho Đã Lưu"
                style={({ pressed }) => [
                  styles.vaultPill,
                  { backgroundColor: theme.accentSoft, borderColor: `${theme.accent}35` },
                  pressed && styles.pressed,
                ]}>
                <Ionicons name="bookmark" size={13.5} color={theme.accentText} />
                <Text style={[styles.vaultPillText, { color: theme.accentText }]}>
                  {totalSavedCount > 0 ? `Kho Đã Lưu (${totalSavedCount})` : 'Kho Đã Lưu'}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => router.push('/gallery' as never)}
                accessibilityRole="button"
                accessibilityLabel="Mở Kho Ảnh và File Drive"
                style={({ pressed }) => [
                  styles.secondaryPill,
                  { backgroundColor: theme.backgroundElement, borderColor: theme.border },
                  pressed && styles.pressed,
                ]}>
                <Ionicons name="cloud-outline" size={13.5} color={theme.textSecondary} />
                <Text style={[styles.secondaryPillText, { color: theme.textSecondary }]}>
                  {`Drive ${DRIVE_CONFIG.folderName} →`}
                </Text>
              </Pressable>
            </View>
          </View>

          <View style={styles.metricsRow}>
            <Pressable
              onPress={() => setSubjectFilter('all')}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.metricTile,
                {
                  backgroundColor:
                    subjectFilter === 'all' ? theme.accentSoft : theme.backgroundElement,
                  borderColor:
                    subjectFilter === 'all' ? `${theme.accent}55` : 'transparent',
                },
                pressed && styles.pressed,
              ]}>
              <Text
                style={[
                  styles.metricVal,
                  { color: subjectFilter === 'all' ? theme.accentText : theme.text },
                ]}>
                {resources.length}
              </Text>
              <Text
                style={[
                  styles.metricLab,
                  { color: subjectFilter === 'all' ? theme.accentText : theme.textMuted },
                ]}>
                Tài liệu
              </Text>
            </Pressable>

            <View
              style={[
                styles.metricTile,
                { backgroundColor: theme.backgroundElement, borderColor: 'transparent' },
              ]}>
              <Text style={[styles.metricVal, { color: theme.text }]}>{pinnedCount}</Text>
              <Text style={[styles.metricLab, { color: theme.textMuted }]}>Đã ghim</Text>
            </View>

            <View
              style={[
                styles.metricTile,
                { backgroundColor: theme.backgroundElement, borderColor: 'transparent' },
              ]}>
              <Text style={[styles.metricVal, { color: theme.text }]}>{distinctSubjectCount}</Text>
              <Text style={[styles.metricLab, { color: theme.textMuted }]}>Môn học</Text>
            </View>

            <Pressable
              onPress={() =>
                setSubjectFilter((cur) => (cur === 'saved' ? 'all' : 'saved'))
              }
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.metricTile,
                {
                  backgroundColor:
                    subjectFilter === 'saved' ? theme.accentSoft : theme.backgroundElement,
                  borderColor:
                    subjectFilter === 'saved' ? `${theme.accent}55` : 'transparent',
                },
                pressed && styles.pressed,
              ]}>
              <Text
                style={[
                  styles.metricVal,
                  { color: subjectFilter === 'saved' ? theme.accentText : theme.text },
                ]}>
                {savedCount}
              </Text>
              <Text
                style={[
                  styles.metricLab,
                  { color: subjectFilter === 'saved' ? theme.accentText : theme.textMuted },
                ]}>
                Đã lưu
              </Text>
            </Pressable>
          </View>
        </Card>
      </FadeIn>

      {/* Composer */}
      {composerOpen ? (
        <FadeIn index={0}>
          <Card style={styles.composer}>
            <Text style={[styles.compTitle, { color: theme.text }]}>Chia sẻ tài liệu mới 📚</Text>
            <TextField
              label={'Tiêu đề tài liệu'}
              placeholder={'Ví dụ: Đề cương ôn tập Giữa kỳ 1 môn Hóa'}
              value={title}
              onChangeText={setTitle}
            />
            <OptionPicker
              label={'Môn học'}
              layout={'row'}
              options={RESOURCE_SUBJECT_PRESETS.map((s) => ({ value: s, label: s }))}
              value={subject}
              onChange={setSubject}
            />
            <OptionPicker
              label={'Loại tài liệu'}
              columns={3}
              options={RESOURCE_TYPE_LIST.map((t) => ({
                value: t,
                label: RESOURCE_TYPES[t].label,
                icon: RESOURCE_TYPES[t].icon,
              }))}
              value={type}
              onChange={setType}
            />
            <TextField
              label={'Đường link (Google Drive, PDF, YouTube...)'}
              icon={'link-outline'}
              placeholder={'https://drive.google.com/... hoặc tải file trực tiếp bên dưới'}
              value={url}
              onChangeText={(val) => {
                setUrl(val);
                if (uploadedPreview && val.trim() !== uploadedPreview.url) {
                  setUploadedPreview(null);
                }
              }}
              autoCapitalize={'none'}
            />
            <DriveUploadButton
              mode={'both'}
              compact
              multiple={false}
              mediaLabel={'Tải ảnh/video lên Drive'}
              fileLabel={`Tải file lên ${DRIVE_CONFIG.folderName}`}
              uploaderName={uploaderDisplayName}
              uploaderRole={memberRole}
              category={'lecture'}
              onSelectionStart={handleDriveSelectionStart}
              onItemUploaded={handleDriveItemUploaded}
              onItemFailed={handleDriveItemFailed}
            />
            {uploadedPreview ? (
              <DriveAttachmentList
                attachments={[uploadedPreview]}
                editable
                onRemove={handleRemoveDraftUpload}
              />
            ) : null}
            <TextField
              label={'Mô tả ngắn (tuỳ chọn)'}
              placeholder={'Nội dung chính, chương nào, lưu ý khi ôn tập...'}
              value={description}
              onChangeText={setDescription}
              multiline
            />
            {canEditClass ? (
              <Pressable
                onPress={() => setPinned((v) => !v)}
                style={[styles.pinRow, { backgroundColor: theme.backgroundElement }]}>
                <Ionicons name={pinned ? 'pin' : 'pin-outline'} size={18} color={theme.accent} />
                <Text style={[styles.pinText, { color: theme.text }]}>
                  Ghim lên đầu kho tài liệu
                </Text>
                <Ionicons
                  name={pinned ? 'checkmark-circle' : 'ellipse-outline'}
                  size={20}
                  color={pinned ? theme.accent : theme.textMuted}
                />
              </Pressable>
            ) : null}
            <Button label={'Đăng tài liệu lên kho lớp'} icon={'cloud-upload'} onPress={handlePublish} />
          </Card>
        </FadeIn>
      ) : null}

      {/* Prominent Rounded Pill Search Bar */}
      <FadeIn index={1}>
        <View
          style={[
            styles.searchPill,
            { backgroundColor: theme.card, borderColor: theme.border },
          ]}>
          <Ionicons name="search" size={18} color={theme.textMuted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={'Tìm đề cương, môn học, bài giảng, người chia sẻ...'}
            placeholderTextColor={theme.textMuted}
            style={[styles.searchInput, { color: theme.text }]}
          />
          {query.length > 0 ? (
            <Pressable
              onPress={() => setQuery('')}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Xoá tìm kiếm">
              <Ionicons name="close-circle" size={18} color={theme.textMuted} />
            </Pressable>
          ) : null}
        </View>
      </FadeIn>

      {/* Subject Filter Pills (including `Đã lưu`) */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.chips}>
        {subjects.map((sub) => {
          const active = subjectFilter === sub;
          const isSavedChip = sub === 'saved';
          return (
            <Pressable
              key={sub}
              onPress={() => setSubjectFilter(sub)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              style={({ pressed }) => [
                styles.filterPill,
                {
                  backgroundColor: active ? theme.accent : theme.card,
                  borderColor: active ? theme.accent : theme.border,
                },
                pressed && styles.pressed,
              ]}>
              {isSavedChip ? (
                <Ionicons
                  name={active ? 'bookmark' : 'bookmark-outline'}
                  size={13}
                  color={active ? theme.accentOnFill : theme.textSecondary}
                />
              ) : null}
              <Text
                style={[
                  styles.filterPillText,
                  { color: active ? theme.accentOnFill : theme.textSecondary },
                ]}>
                {sub === 'all'
                  ? 'Tất cả môn'
                  : isSavedChip
                    ? `Đã lưu${savedCount > 0 ? ` (${savedCount})` : ''}`
                    : sub}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {/* Type Filter Pills */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.chips}>
        <Pressable
          onPress={() => setTypeFilter('all')}
          accessibilityRole="button"
          accessibilityState={{ selected: typeFilter === 'all' }}
          style={({ pressed }) => [
            styles.subPill,
            {
              backgroundColor:
                typeFilter === 'all' ? theme.accentSoft : theme.backgroundElement,
            },
            pressed && styles.pressed,
          ]}>
          <Text
            style={[
              styles.subPillText,
              { color: typeFilter === 'all' ? theme.accentText : theme.textSecondary },
            ]}>
            Mọi định dạng
          </Text>
        </Pressable>
        {RESOURCE_TYPE_LIST.map((t) => {
          const meta = RESOURCE_TYPES[t];
          const active = typeFilter === t;
          return (
            <Pressable
              key={t}
              onPress={() => setTypeFilter(t)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              style={({ pressed }) => [
                styles.subPill,
                {
                  backgroundColor: active ? theme[meta.soft] : theme.backgroundElement,
                },
                pressed && styles.pressed,
              ]}>
              <Ionicons
                name={meta.icon}
                size={12.5}
                color={active ? theme[meta.color] : theme.textMuted}
              />
              <Text
                style={[
                  styles.subPillText,
                  { color: active ? theme[meta.color] : theme.textSecondary },
                ]}>
                {meta.label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {/* Resource List */}
      {visible.length === 0 ? (
        <View style={styles.emptyWrap}>
          <EmptyState
            icon={subjectFilter === 'saved' ? 'bookmark-outline' : 'folder-open-outline'}
            title={
              subjectFilter === 'saved'
                ? 'Chưa có tài liệu nào được lưu'
                : hasActiveFilters
                  ? 'Chưa có tài liệu phù hợp'
                  : 'Kho tài liệu lớp đang chờ tài liệu đầu tiên'
            }
            message={
              subjectFilter === 'saved'
                ? 'Chạm biểu tượng dấu trang trên bất kỳ tài liệu nào để lưu nhanh vào Kho Đã Lưu.'
                : hasActiveFilters
                  ? 'Thử đặt lại bộ lọc hoặc đổi từ khoá tìm kiếm nhé.'
                  : 'Chia sẻ đề cương ôn thi, slide bài giảng hoặc bộ bài tập hay cho cả lớp cùng học!'
            }
          />
          {hasActiveFilters ? (
            <Button
              label={'Đặt lại bộ lọc'}
              variant={'soft'}
              size={'sm'}
              icon={'refresh-outline'}
              onPress={() => {
                setQuery('');
                setSubjectFilter('all');
                setTypeFilter('all');
              }}
            />
          ) : !composerOpen ? (
            <Button
              label={'Đóng góp tài liệu đầu tiên'}
              size={'sm'}
              icon={'cloud-upload-outline'}
              onPress={() => setComposerOpen(true)}
            />
          ) : null}
        </View>
      ) : (
        visible.map((item, idx) => {
          const meta = RESOURCE_TYPES[item.type] ?? RESOURCE_TYPES.link;
          const bookmarked = isResourceBookmarked(item.id);

          return (
            <FadeIn key={item.id} index={Math.min(idx + 2, 8)}>
              <Card
                style={[
                  styles.resCard,
                  item.pinned && { borderColor: `${theme.accent}66`, borderWidth: 1.2 },
                ]}>
                <View style={styles.resHead}>
                  <View style={[styles.typeIcon, { backgroundColor: theme[meta.soft] }]}>
                    <Ionicons name={meta.icon} size={20} color={theme[meta.color]} />
                  </View>
                  <View style={styles.flex}>
                    <Text style={[styles.resTitle, { color: theme.text }]}>{item.title}</Text>
                    <View style={styles.badgeRow}>
                      <View style={[styles.softPill, { backgroundColor: theme.purpleSoft }]}>
                        <Text style={[styles.softPillText, { color: theme.purple }]}>
                          {item.subject}
                        </Text>
                      </View>
                      <View style={[styles.softPill, { backgroundColor: theme[meta.soft] }]}>
                        <Text style={[styles.softPillText, { color: theme[meta.color] }]}>
                          {meta.label}
                        </Text>
                      </View>
                      {item.pinned ? (
                        <View style={[styles.softPill, { backgroundColor: theme.goldSoft }]}>
                          <Ionicons name="pin" size={10.5} color={theme.gold} />
                          <Text style={[styles.softPillText, { color: theme.gold }]}>Ghim</Text>
                        </View>
                      ) : null}
                    </View>
                  </View>

                  <Pressable
                    onPress={() => handleToggleBookmark(item)}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel={
                      bookmarked ? `Bỏ lưu ${item.title}` : `Lưu ${item.title} vào Kho Đã Lưu`
                    }
                    style={({ pressed }) => [
                      styles.bookmarkBtn,
                      {
                        backgroundColor: bookmarked
                          ? theme.accentSoft
                          : theme.backgroundElement,
                      },
                      pressed && styles.pressed,
                    ]}>
                    <Ionicons
                      name={bookmarked ? 'bookmark' : 'bookmark-outline'}
                      size={17}
                      color={bookmarked ? theme.accent : theme.textSecondary}
                    />
                  </Pressable>
                </View>

                {item.description ? (
                  <Text style={[styles.resDesc, { color: theme.textSecondary }]}>
                    {item.description}
                  </Text>
                ) : null}

                <View style={[styles.resFooter, { borderColor: theme.border }]}>
                  <Text style={{ color: theme.textMuted, fontSize: 12, flex: 1 }} numberOfLines={1}>
                    {`Chia sẻ bởi ${item.author}`}
                  </Text>
                  <View style={styles.footerBtns}>
                    <Pressable
                      onPress={async () => {
                        const safe = normalizeSafeHttpUrl(item.url) ?? item.url;
                        const res = await shareOrCopyText(safe, item.title);
                        showToast(
                          res === 'copied' ? 'Đã sao chép đường link!' : 'Đã mở chia sẻ!',
                        );
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={`Chia sẻ hoặc sao chép ${item.title}`}
                      style={({ pressed }) => [
                        styles.miniBtn,
                        { backgroundColor: theme.backgroundElement },
                        pressed && styles.pressed,
                      ]}>
                      <Ionicons name="copy-outline" size={14} color={theme.textSecondary} />
                    </Pressable>
                    <Pressable
                      onPress={() => openUrl(item.url)}
                      style={({ pressed }) => [
                        styles.openBtn,
                        { backgroundColor: theme.accentSoft },
                        pressed && styles.pressed,
                      ]}>
                      <Ionicons name="open-outline" size={14} color={theme.accentText} />
                      <Text style={{ color: theme.accentText, fontSize: 12, fontWeight: '700' }}>
                        Mở ngay
                      </Text>
                    </Pressable>
                    {canEditClass ? (
                      <Pressable
                        onPress={() => togglePinResource(item.id)}
                        accessibilityRole="button"
                        accessibilityLabel={item.pinned ? 'Bỏ ghim tài liệu' : 'Ghim tài liệu'}
                        style={({ pressed }) => [
                          styles.miniBtn,
                          {
                            backgroundColor: item.pinned
                              ? theme.accentSoft
                              : theme.backgroundElement,
                          },
                          pressed && styles.pressed,
                        ]}>
                        <Ionicons
                          name={item.pinned ? 'pin' : 'pin-outline'}
                          size={14}
                          color={item.pinned ? theme.accent : theme.textSecondary}
                        />
                      </Pressable>
                    ) : null}
                    {canDeleteResource(item) ? (
                      <Pressable
                        onPress={() => handleDeleteResource(item)}
                        accessibilityRole="button"
                        accessibilityLabel={
                          confirmDeleteId === item.id
                            ? `Xác nhận xoá ${item.title}`
                            : `Xoá ${item.title}`
                        }
                        style={({ pressed }) => [
                          confirmDeleteId === item.id
                            ? [styles.confirmDeleteBtn, { backgroundColor: theme.danger }]
                            : [styles.miniBtn, { backgroundColor: theme.dangerSoft }],
                          pressed && styles.pressed,
                        ]}>
                        <Ionicons
                          name={confirmDeleteId === item.id ? 'trash' : 'trash-outline'}
                          size={14}
                          color={confirmDeleteId === item.id ? '#FFFFFF' : theme.danger}
                        />
                        {confirmDeleteId === item.id ? (
                          <Text style={styles.confirmDeleteText}>Xoá?</Text>
                        ) : null}
                      </Pressable>
                    ) : null}
                  </View>
                </View>
              </Card>
            </FadeIn>
          );
        })
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  pressed: { opacity: 0.8, transform: [{ scale: 0.985 }] },

  /* Overview Strip */
  overviewCard: {
    gap: 12,
    padding: 14,
  },
  overviewHead: {
    gap: 10,
  },
  overviewIdentity: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  libraryIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  overviewTitle: {
    fontSize: 15.5,
    fontWeight: '800',
    letterSpacing: -0.2,
  },
  overviewSub: {
    fontSize: 12,
    fontWeight: '500',
    marginTop: 2,
  },
  overviewActions: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  vaultPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    height: 34,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  vaultPillText: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  secondaryPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    height: 34,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  secondaryPillText: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  metricsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  metricTile: {
    flex: 1,
    borderRadius: Radius.md,
    borderWidth: 1,
    paddingVertical: 9,
    paddingHorizontal: 6,
    alignItems: 'center',
    gap: 1,
  },
  metricVal: {
    fontSize: 16,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  metricLab: {
    fontSize: 11,
    fontWeight: '600',
  },

  /* Search & Filter Pills */
  searchPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    height: 44,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    paddingVertical: 0,
    ...({ outlineStyle: 'none' } as object),
  },
  chips: { gap: 7, paddingRight: Spacing.two },
  filterPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 13,
    height: 35,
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
    gap: 5,
    paddingHorizontal: 11,
    height: 30,
    borderRadius: Radius.pill,
  },
  subPillText: {
    fontSize: 12,
    fontWeight: '700',
  },

  /* Composer */
  composer: { gap: Spacing.two + 2, padding: 14 },
  compTitle: { fontSize: 15.5, fontWeight: '800' },
  pinRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    padding: Spacing.three,
    borderRadius: Radius.md,
  },
  pinText: { flex: 1, fontSize: 13, fontWeight: '700' },

  /* Resource Social Cards */
  emptyWrap: {
    alignItems: 'center',
    gap: Spacing.two,
  },
  resCard: { gap: 10, padding: 14 },
  resHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  typeIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  resTitle: { fontSize: 15, fontWeight: '800', lineHeight: 21, letterSpacing: -0.2 },
  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 5 },
  softPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: Radius.pill,
  },
  softPillText: { fontSize: 11, fontWeight: '700' },
  bookmarkBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  resDesc: { fontSize: 13.5, lineHeight: 20 },
  resFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerBtns: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  miniBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmDeleteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    height: 32,
    borderRadius: Radius.pill,
  },
  confirmDeleteText: { color: '#FFFFFF', fontSize: 11.5, fontWeight: '800' },
  openBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    height: 32,
    borderRadius: Radius.pill,
  },
});
