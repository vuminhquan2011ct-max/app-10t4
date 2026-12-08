/**
 * Kho Ảnh & File Google Drive `K8T4_app` (/gallery) — Social Media Archive Hub.
 *
 * - Both Students (`student`) and Teachers (`teacher` / `subject_teacher` / `editor`)
 *   can upload photos, videos, PDFs, Office slides, exercises, and archives.
 * - Instant (<50ms) optimistic previews on pick, client-side image compression,
 *   concurrent uploads (concurrency=3), cached `expo-image` (`lh3` CDN + fallback),
 *   sub-second cross-device updates via Supabase Realtime Broadcast + `postgres_changes`,
 *   instant diacritic-insensitive search, album filtering, and 1-tap Bookmarks (`/saved`).
 */

import Ionicons from '@expo/vector-icons/Ionicons';
import * as Haptics from 'expo-haptics';
import { router, useFocusEffect } from 'expo-router';
import { memo, useCallback, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Linking,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PageHeader } from '@/components/page-header';
import { Avatar } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ConfirmActionButton } from '@/components/ui/confirm-action-button';
import { DriveImage } from '@/components/ui/drive-attachment-list';
import {
  DriveUploadButton,
  type PendingUploadPreview,
  type UploadedDriveFile,
} from '@/components/ui/drive-upload-button';
import { EmptyState } from '@/components/ui/empty-state';
import { FadeIn } from '@/components/ui/fade-in';
import { OptionPicker } from '@/components/ui/option-picker';
import { Screen } from '@/components/ui/screen';
import { SkeletonCard } from '@/components/ui/skeleton';
import { TextField } from '@/components/ui/text-field';
import { useToast } from '@/components/ui/toast';
import { MaxContentWidth, Radius, Spacing, type ThemeColor } from '@/constants/theme';
import { useIsDark, useTheme } from '@/hooks/use-theme';
import {
  DRIVE_CONFIG,
  DRIVE_FOLDER_URL,
  buildDriveThumbnailUrl,
  formatBytes,
  formatUploaderRoleLabel,
  getFileVisualMeta,
  isDriveUploadConfigured,
  type DriveMediaKind,
  type DriveUploaderRole,
} from '@/lib/drive';
import {
  DRIVE_MEDIA_CATEGORIES,
  DRIVE_MEDIA_CATEGORY_LIST,
  buildOptimisticDriveMediaItem,
  canDeleteDriveMediaItem,
  computeDriveStorageStats,
  isTimetablePhotoItem,
  pruneOlderTimetableItemsLocally,
  saveExternalDriveLinkToGallery,
  saveUploadedFilesToGallery,
  stripTimetableTag,
  useDriveGallery,
  type DriveMediaCategory,
  type DriveMediaItem,
  type SaveDriveMediaMeta,
} from '@/lib/drive-gallery';
import {
  buildDriveMediaExcelCsv,
  downloadOrShareExcelCsv,
  shareOrCopyText,
} from '@/lib/export';
import { stripVietnamese } from '@/lib/intelligence';
import { sanitizeHttpUrl } from '@/lib/url-safety';
import { useAuth } from '@/store/auth-store';
import { useClassStore } from '@/store/class-store';
import { useSaved } from '@/store/saved-store';

type AlbumFilter = 'all' | 'timetable' | 'class_photo' | 'document' | 'saved';
type RoleFilter = 'all' | 'teachers' | 'students';
type IoniconName = keyof typeof Ionicons.glyphMap;

function roleBadgeStyle(role: DriveUploaderRole): {
  color: ThemeColor;
  soft: ThemeColor;
  icon: IoniconName;
} {
  if (role === 'teacher') {
    return { color: 'danger', soft: 'dangerSoft', icon: 'shield-checkmark' };
  }
  if (role === 'subject_teacher') {
    return { color: 'success', soft: 'successSoft', icon: 'book' };
  }
  if (role === 'editor') {
    return { color: 'warning', soft: 'warningSoft', icon: 'star' };
  }
  return { color: 'accentText', soft: 'accentSoft', icon: 'school' };
}

function getMediaSaveRefId(item: Pick<DriveMediaItem, 'id' | 'driveFileId'>): string {
  return item.driveFileId || item.id;
}

function getMediaPreviewUrl(item: DriveMediaItem): string | undefined {
  const direct = sanitizeHttpUrl(item.imageUrl);
  if (direct) return direct;
  if (item.itemType === 'photo' && item.driveFileId) {
    return sanitizeHttpUrl(buildDriveThumbnailUrl(item.driveFileId, 800));
  }
  return undefined;
}

const GALLERY_PAGE_SIZE = 24;
const MAX_DIRECT_UPLOAD_MB = Math.round(DRIVE_CONFIG.maxDirectUploadBytes / (1024 * 1024));

function ListItemGap() {
  return <View style={styles.itemGap} />;
}

type GalleryMediaCardProps = {
  item: DriveMediaItem;
  deletable: boolean;
  bookmarked: boolean;
  isDeletingThis: boolean;
  anyDeleting: boolean;
  onToggleSave: (item: DriveMediaItem) => void;
  onPreview: (item: DriveMediaItem) => void;
  onOpenLink: (url: string) => void;
  onCopyLink: (item: DriveMediaItem) => void;
  onDelete: (item: DriveMediaItem) => void;
};

const GalleryMediaCard = memo(function GalleryMediaCard({
  item,
  deletable,
  bookmarked,
  isDeletingThis,
  anyDeleting,
  onToggleSave,
  onPreview,
  onOpenLink,
  onCopyLink,
  onDelete,
}: GalleryMediaCardProps) {
  const theme = useTheme();
  const isPhoto = item.itemType === 'photo';
  const isTkb = isTimetablePhotoItem(item);
  const roleMeta = roleBadgeStyle(item.uploaderRole);
  const catMeta = DRIVE_MEDIA_CATEGORIES[item.category] ?? DRIVE_MEDIA_CATEGORIES.other;
  const fileVisual = getFileVisualMeta(item.fileName, item.mimeType);
  const fileSoftKey = `${fileVisual.tone}Soft` as
    | 'accentSoft'
    | 'dangerSoft'
    | 'successSoft'
    | 'warningSoft'
    | 'purpleSoft';

  return (
    <Card
      style={[
        styles.itemCard,
        item.pending && { borderColor: theme.accent, borderWidth: 1.2 },
      ]}>
      {/* Header: Avatar + Uploader + Role Badge + 1-Tap Bookmark */}
      <View style={styles.itemHead}>
        <Avatar name={item.uploaderName} size={38} />
        <View style={styles.flex}>
          <View style={styles.uploaderRow}>
            <Text style={[styles.uploaderName, { color: theme.text }]} numberOfLines={1}>
              {item.uploaderName}
            </Text>
            <View style={[styles.softPill, { backgroundColor: theme[roleMeta.soft] }]}>
              <Ionicons name={roleMeta.icon} size={11} color={theme[roleMeta.color]} />
              <Text
                style={[styles.softPillText, { color: theme[roleMeta.color] }]}
                numberOfLines={1}>
                {formatUploaderRoleLabel(item.uploaderRole, item.uploaderSubject)}
              </Text>
            </View>
          </View>
          <Text style={{ color: theme.textMuted, fontSize: 11.5, fontWeight: '500' }} numberOfLines={1}>
            {item.pending
              ? `Đang đồng bộ nhanh lên Google Drive ${item.folderName}...`
              : [
                  new Date(item.createdAt).toLocaleString('vi-VN', {
                    day: '2-digit',
                    month: '2-digit',
                    year: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  }),
                  item.sizeBytes > 0 ? formatBytes(item.sizeBytes) : null,
                  `Drive ${item.folderName}`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
          </Text>
        </View>

        {!item.pending ? (
          <Pressable
            onPress={() => onToggleSave(item)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={
              bookmarked ? `Bỏ lưu ${item.fileName}` : `Lưu ${item.fileName} vào Kho Đã Lưu`
            }
            style={({ pressed }) => [
              styles.bookmarkBtn,
              {
                backgroundColor: bookmarked ? theme.accentSoft : theme.backgroundElement,
              },
              pressed && styles.pressed,
            ]}>
            <Ionicons
              name={bookmarked ? 'bookmark' : 'bookmark-outline'}
              size={17}
              color={bookmarked ? theme.accent : theme.textSecondary}
            />
          </Pressable>
        ) : null}
      </View>

      {/* Clean Category + Status Pills */}
      <View style={styles.metaBadges}>
        <View
          style={[
            styles.softPill,
            { backgroundColor: isTkb ? theme.accentSoft : theme[catMeta.soft] },
          ]}>
          <Ionicons
            name={isTkb ? 'calendar-outline' : catMeta.icon}
            size={11.5}
            color={isTkb ? theme.accentText : theme[catMeta.color]}
          />
          <Text
            style={[
              styles.softPillText,
              { color: isTkb ? theme.accentText : theme[catMeta.color] },
            ]}>
            {isTkb ? 'Thời khóa biểu' : catMeta.label}
          </Text>
        </View>

        {item.pending ? (
          <View style={[styles.softPill, { backgroundColor: theme.accentSoft }]}>
            <Ionicons name="cloud-upload-outline" size={11.5} color={theme.accentText} />
            <Text style={[styles.softPillText, { color: theme.accentText }]}>Đang tải lên...</Text>
          </View>
        ) : item.localOnly ? (
          <View style={[styles.softPill, { backgroundColor: theme.warningSoft }]}>
            <Ionicons name="phone-portrait-outline" size={11.5} color={theme.warning} />
            <Text style={[styles.softPillText, { color: theme.warning }]}>Lưu cục bộ</Text>
          </View>
        ) : null}
      </View>

      {item.caption ? (
        <Text style={[styles.caption, { color: theme.text }]}>{item.caption}</Text>
      ) : null}

      {/* Media Body */}
      {isPhoto ? (
        <Pressable
          disabled={Boolean(item.pending)}
          onPress={() => onPreview(item)}
          accessibilityRole="button"
          accessibilityLabel={`Xem ảnh ${item.caption || item.fileName}`}
          style={({ pressed }) => [
            styles.photoFrame,
            { backgroundColor: theme.backgroundElement, borderColor: theme.border },
            pressed && styles.pressed,
          ]}>
          <DriveImage
            driveFileId={item.driveFileId}
            primaryUri={item.imageUrl}
            localUri={item.localPreviewUri}
            width={800}
            contentFit="cover"
            style={styles.photo}
          />
          {item.pending ? (
            <View style={styles.pendingBanner}>
              <ActivityIndicator size="small" color="#FFFFFF" />
              <Text style={styles.photoOverlayText} numberOfLines={1}>
                {`Đang đồng bộ "${item.fileName}"...`}
              </Text>
            </View>
          ) : (
            <View style={styles.photoOverlay}>
              <Ionicons name="expand-outline" size={13} color="#FFFFFF" />
              <Text style={styles.photoOverlayText} numberOfLines={1}>
                {item.fileName}
              </Text>
            </View>
          )}
        </Pressable>
      ) : (
        <View
          style={[
            styles.docBox,
            { backgroundColor: theme.backgroundElement, borderColor: theme.border },
          ]}>
          <View style={[styles.docIcon, { backgroundColor: theme[fileSoftKey] }]}>
            {item.pending ? (
              <ActivityIndicator size="small" color={theme[fileVisual.tone]} />
            ) : (
              <Ionicons name={fileVisual.icon} size={22} color={theme[fileVisual.tone]} />
            )}
          </View>
          <View style={styles.flex}>
            <Text style={[styles.docName, { color: theme.text }]} numberOfLines={2}>
              {item.fileName}
            </Text>
            <Text style={{ color: theme.textMuted, fontSize: 11.5, fontWeight: '600' }}>
              {item.pending
                ? `Đang chuyển lên Google Drive ${DRIVE_CONFIG.folderName}...`
                : [
                    fileVisual.badge,
                    item.sizeBytes > 0
                      ? formatBytes(item.sizeBytes)
                      : 'Lưu trên Google Drive',
                  ].join(' · ')}
            </Text>
          </View>
        </View>
      )}

      {/* Footer Actions */}
      {!item.pending ? (
        <View style={[styles.itemFooter, { borderColor: theme.border }]}>
          <Pressable
            onPress={() => onOpenLink(item.driveUrl)}
            style={({ pressed }) => [
              styles.footerPill,
              { backgroundColor: theme.accentSoft },
              pressed && styles.pressed,
            ]}>
            <Ionicons name="open-outline" size={14} color={theme.accentText} />
            <Text style={[styles.footerPillText, { color: theme.accentText }]}>Mở Drive</Text>
          </Pressable>

          <Pressable
            onPress={() => onOpenLink(item.downloadUrl)}
            style={({ pressed }) => [
              styles.footerPill,
              { backgroundColor: theme.successSoft },
              pressed && styles.pressed,
            ]}>
            <Ionicons name="download-outline" size={14} color={theme.success} />
            <Text style={[styles.footerPillText, { color: theme.success }]}>Tải về</Text>
          </Pressable>

          <Pressable
            onPress={() => onCopyLink(item)}
            accessibilityRole="button"
            accessibilityLabel={`Sao chép link ${item.fileName}`}
            style={({ pressed }) => [
              styles.footerIconBtn,
              { backgroundColor: theme.backgroundElement },
              pressed && styles.pressed,
            ]}>
            <Ionicons name="copy-outline" size={15} color={theme.textSecondary} />
          </Pressable>

          {deletable ? (
            isDeletingThis ? (
              <View style={[styles.deletingPill, { backgroundColor: theme.dangerSoft }]}>
                <ActivityIndicator size="small" color={theme.danger} />
                <Text style={[styles.deletingText, { color: theme.danger }]}>Đang xoá...</Text>
              </View>
            ) : (
              <ConfirmActionButton
                onConfirm={() => onDelete(item)}
                confirmLabel={'Xoá sạch?'}
                accessibilityLabel={`Xoá ${item.fileName} khỏi thư viện và Google Drive`}
                confirmAccessibilityLabel={`Nhấn lại để xoá sạch ${item.fileName} khỏi thư viện và Google Drive`}
                disabled={anyDeleting}
              />
            )
          ) : null}
        </View>
      ) : null}
    </Card>
  );
});

export default function GalleryScreen() {
  const auth = useAuth();
  const {
    classInfo,
    memberRole,
    isTeacher,
    isSubjectTeacher,
    isOfficer,
    canManageTimetablePhoto,
    subjectName,
    currentStudent,
    deleteUploadedFileEverywhere,
  } = useClassStore();
  const {
    items: savedVaultItems,
    count: totalSavedCount,
    isSaved,
    toggleSaved,
    removeSaved,
  } = useSaved();
  const theme = useTheme();
  const isDark = useIsDark();
  const insets = useSafeAreaInsets();
  const { showToast } = useToast();
  const [refreshing, setRefreshing] = useState(false);

  const {
    items,
    loading,
    error: syncError,
    refresh,
    prependOptimistic,
    linkOptimisticDriveId,
    resolveOptimistic,
    failOptimistic,
  } = useDriveGallery({ pollMs: 5000 });

  const defaultUploaderName = useMemo(() => {
    const profileName = auth.profile?.displayName?.trim();
    if (profileName) return profileName;
    if (isTeacher) return classInfo.teacherName;
    if (isSubjectTeacher) return subjectName ? `GV ${subjectName}` : 'Giáo viên bộ môn';
    if (currentStudent?.name) return currentStudent.name;
    return 'Thành viên 10T4';
  }, [
    auth.profile?.displayName,
    isTeacher,
    classInfo.teacherName,
    isSubjectTeacher,
    subjectName,
    currentStudent?.name,
  ]);

  const [savingLarge, setSavingLarge] = useState(false);
  const [actionError, setActionError] = useState('');
  const bannerError = actionError || syncError;

  // Composer state (`null` tracks the signed-in account name automatically)
  const [composerOptionsOpen, setComposerOptionsOpen] = useState(false);
  const [uploaderNameDraft, setUploaderNameDraft] = useState<string | null>(null);
  const uploaderName = uploaderNameDraft ?? defaultUploaderName;
  const [caption, setCaption] = useState('');
  const [category, setCategory] = useState<DriveMediaCategory>(
    isTeacher || isSubjectTeacher ? 'lecture' : 'class_photo',
  );

  // Large-file (>25MB / GB) direct Drive K8T4_app attach panel
  const [largePanelOpen, setLargePanelOpen] = useState(false);
  const [largeUrl, setLargeUrl] = useState('');
  const [largeName, setLargeName] = useState('');
  const [largeSizeMb, setLargeSizeMb] = useState('');
  const [largeKind, setLargeKind] = useState<DriveMediaKind>('video');

  // Filters & search
  const [query, setQuery] = useState('');
  const [albumFilter, setAlbumFilter] = useState<AlbumFilter>('all');
  const [roleFilter, setRoleFilter] = useState<RoleFilter>('all');
  const [previewItem, setPreviewItem] = useState<DriveMediaItem | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [exportingExcel, setExportingExcel] = useState(false);

  // Snapshot metadata per tempId so concurrent uploads keep exact caption/category.
  const pendingMetaRef = useRef<Map<string, SaveDriveMediaMeta>>(new Map());
  const listRef = useRef<FlatList<DriveMediaItem>>(null);

  // Refresh silently whenever the screen regains navigation focus (conditional marker check).
  useFocusEffect(
    useCallback(() => {
      void refresh({ silent: true, conditional: true });
    }, [refresh]),
  );

  const handlePullRefresh = useCallback(async () => {
    setActionError('');
    setRefreshing(true);
    try {
      await refresh();
    } finally {
      setRefreshing(false);
    }
  }, [refresh]);

  const stats = useMemo(() => computeDriveStorageStats(items), [items]);
  const driveReady = isDriveUploadConfigured();

  const albumCounts = useMemo(() => {
    let timetable = 0;
    let classPhoto = 0;
    let documents = 0;
    let saved = 0;
    for (const item of items) {
      if (isTimetablePhotoItem(item)) {
        timetable += 1;
      } else if (item.itemType === 'photo') {
        classPhoto += 1;
      } else {
        documents += 1;
      }
      if (isSaved('photo', getMediaSaveRefId(item))) {
        saved += 1;
      }
    }
    return { timetable, classPhoto, documents, saved };
  }, [items, isSaved]);

  const filteredItems = useMemo(() => {
    const q = stripVietnamese(query);
    return items.filter((item) => {
      if (albumFilter === 'timetable' && !isTimetablePhotoItem(item)) return false;
      if (
        albumFilter === 'class_photo' &&
        (item.itemType !== 'photo' || isTimetablePhotoItem(item))
      ) {
        return false;
      }
      if (albumFilter === 'document' && item.itemType === 'photo') return false;
      if (albumFilter === 'saved' && !isSaved('photo', getMediaSaveRefId(item))) return false;

      if (roleFilter === 'teachers') {
        if (item.uploaderRole !== 'teacher' && item.uploaderRole !== 'subject_teacher') {
          return false;
        }
      } else if (roleFilter === 'students') {
        if (item.uploaderRole === 'teacher' || item.uploaderRole === 'subject_teacher') {
          return false;
        }
      }

      if (!q) return true;
      const hay = stripVietnamese(
        `${item.fileName} ${item.caption} ${item.uploaderName} ${item.uploaderSubject ?? ''} ${DRIVE_MEDIA_CATEGORIES[item.category].label}`,
      );
      return hay.includes(q);
    });
  }, [items, albumFilter, roleFilter, query, isSaved]);

  const handleToggleSaveItem = useCallback(
    (item: DriveMediaItem) => {
      if (item.pending) return;
      const refId = getMediaSaveRefId(item);
      const previewUrl = getMediaPreviewUrl(item);
      const title = item.caption?.trim() || item.fileName;
      const savedNow = toggleSaved({
        kind: 'photo',
        refId,
        title,
        subtitle: item.uploaderName,
        preview:
          title !== item.fileName
            ? item.fileName
            : formatUploaderRoleLabel(item.uploaderRole, item.uploaderSubject),
        author: item.uploaderName,
        imageUrl: previewUrl,
        url: sanitizeHttpUrl(item.driveUrl),
        route: '/gallery',
        tag: 'media',
      });
      if (Platform.OS !== 'web') {
        Haptics.selectionAsync().catch(() => {});
      }
      showToast(
        savedNow ? 'Đã lưu vào Kho Đã Lưu' : 'Đã bỏ lưu khỏi Kho Đã Lưu',
        savedNow ? 'success' : 'info',
      );
    },
    [toggleSaved, showToast],
  );

  const handleSelectionStart = useCallback(
    (pending: PendingUploadPreview[]) => {
      setActionError('');
      const safeCaption = canManageTimetablePhoto ? caption : stripTimetableTag(caption);
      const meta: SaveDriveMediaMeta = {
        uploaderUid: auth.userId,
        uploaderName: uploaderName.trim() || defaultUploaderName,
        uploaderRole: memberRole,
        uploaderSubject: isSubjectTeacher ? subjectName : null,
        caption: safeCaption,
        category,
      };
      const optItems = pending.map((p) => {
        pendingMetaRef.current.set(p.tempId, meta);
        return buildOptimisticDriveMediaItem({
          tempId: p.tempId,
          fileName: p.fileName,
          mimeType: p.mimeType,
          sizeBytes: p.sizeBytes,
          localUri: p.localUri,
          kind: p.kind,
          uploaderName: meta.uploaderName,
          uploaderRole: meta.uploaderRole,
          uploaderSubject: meta.uploaderSubject,
          caption: meta.caption,
          category: meta.category,
        });
      });
      prependOptimistic(optItems);
    },
    [
      canManageTimetablePhoto,
      auth.userId,
      uploaderName,
      defaultUploaderName,
      memberRole,
      isSubjectTeacher,
      subjectName,
      caption,
      category,
      prependOptimistic,
    ],
  );

  const handleItemUploaded = useCallback(
    async (file: UploadedDriveFile, tempId: string) => {
      linkOptimisticDriveId(tempId, file.id);
      const safeCaption = canManageTimetablePhoto ? caption : stripTimetableTag(caption);
      const meta = pendingMetaRef.current.get(tempId) ?? {
        uploaderUid: auth.userId,
        uploaderName: uploaderName.trim() || defaultUploaderName,
        uploaderRole: memberRole,
        uploaderSubject: isSubjectTeacher ? subjectName : null,
        caption: safeCaption,
        category,
      };
      pendingMetaRef.current.delete(tempId);

      try {
        const result = await saveUploadedFilesToGallery([file], meta);
        if (result.warning) {
          setActionError(result.warning);
        }
        const saved = result.items[0];
        if (saved) {
          resolveOptimistic(tempId, saved);
          if (isTimetablePhotoItem(saved)) {
            void pruneOlderTimetableItemsLocally(file.id, saved.id);
          }
        } else {
          failOptimistic(tempId);
        }
      } catch (err) {
        failOptimistic(tempId);
        const msg = err instanceof Error ? err.message : 'Không lưu được thông tin tệp';
        setActionError(msg);
      }
    },
    [
      canManageTimetablePhoto,
      auth.userId,
      linkOptimisticDriveId,
      uploaderName,
      defaultUploaderName,
      memberRole,
      isSubjectTeacher,
      subjectName,
      caption,
      category,
      resolveOptimistic,
      failOptimistic,
    ],
  );

  const handleItemFailed = useCallback(
    (tempId: string, errMsg: string) => {
      pendingMetaRef.current.delete(tempId);
      failOptimistic(tempId);
      setActionError(errMsg);
    },
    [failOptimistic],
  );

  const handleBatchComplete = useCallback(
    (files: UploadedDriveFile[]) => {
      if (files.length === 0) return;
      setCaption('');
      showToast(
        `Đã cập nhật ${files.length} tệp tức thì lên Google Drive ${DRIVE_CONFIG.folderName}! ⚡`,
        'success',
      );
    },
    [showToast],
  );

  const handleAttachLargeDriveFile = async () => {
    if (!largeUrl.trim()) {
      showToast('Hãy dán link chia sẻ file từ Google Drive', 'warning');
      return;
    }
    setSavingLarge(true);
    setActionError('');
    try {
      const parsedMb = Number.parseFloat(largeSizeMb.replace(',', '.'));
      // Strip `[TKB]` on external link paste so official timetable uploads always go through
      // the atomic server-side replacement path (`drive-proxy` + `ThoiKhoaBieu_Lop`).
      const safeExternalCaption = stripTimetableTag(caption);
      const res = await saveExternalDriveLinkToGallery({
        driveUrl: largeUrl,
        fileName: largeName.trim() || 'Tệp dung lượng lớn (GB)',
        sizeMb: Number.isFinite(parsedMb) && parsedMb > 0 ? parsedMb : undefined,
        mediaKind: largeKind,
        meta: {
          uploaderUid: auth.userId,
          uploaderName: uploaderName.trim() || defaultUploaderName,
          uploaderRole: memberRole,
          uploaderSubject: isSubjectTeacher ? subjectName : null,
          caption: safeExternalCaption,
          category: largeKind === 'video' ? 'media' : category,
        },
      });
      if (res.warning) setActionError(res.warning);
      setLargeUrl('');
      setLargeName('');
      setLargeSizeMb('');
      setCaption('');
      setLargePanelOpen(false);
      showToast(`Đã gắn tệp vào Kho lớp (${DRIVE_CONFIG.folderName})!`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Link Google Drive chưa hợp lệ';
      showToast(msg, 'danger');
    } finally {
      setSavingLarge(false);
    }
  };

  const canDeleteItem = useCallback(
    (item: DriveMediaItem): boolean =>
      canDeleteDriveMediaItem(item, {
        isTeacher,
        isOfficer,
        memberRole,
        authUserId: auth.userId,
      }),
    [isTeacher, isOfficer, memberRole, auth.userId],
  );

  const handleDeleteConfirmed = useCallback(
    async (item: DriveMediaItem) => {
      if (deletingId) return;
      setActionError('');
      setDeletingId(item.id);
      try {
        const isTkb = isTimetablePhotoItem(item);
        const res = await deleteUploadedFileEverywhere({
          id: item.id,
          driveFileId: item.driveFileId,
          fileUrl: item.driveUrl || item.imageUrl,
          fileName: item.fileName,
          category: isTkb ? 'timetable' : item.category,
          caption: item.caption,
          isTimetable: isTkb,
          localOnly: item.localOnly,
        });
        if (!res.ok) {
          const errMsg =
            res.error || 'Không thể xoá ảnh khỏi Google Drive. Vui lòng thử lại sau.';
          setActionError(errMsg);
          showToast(errMsg, 'danger');
          return;
        }
        removeSaved('photo', getMediaSaveRefId(item));
        setPreviewItem((cur) => (cur?.id === item.id ? null : cur));
        showToast(
          res.permanentlyDeleted
            ? 'Đã xoá sạch vĩnh viễn ảnh khỏi thư viện và Google Drive!'
            : res.driveDeleted || res.trashedDrive || res.removedSheetRows > 0
              ? 'Đã xoá sạch ảnh khỏi thư viện và Google Drive!'
              : 'Đã xoá ảnh khỏi kho lớp và đồng bộ mọi thiết bị!',
          'success',
        );
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Lỗi khi xoá ảnh trên Google Drive.';
        setActionError(msg);
        showToast(msg, 'danger');
      } finally {
        setDeletingId(null);
      }
    },
    [deletingId, deleteUploadedFileEverywhere, removeSaved, showToast],
  );

  const handleExportExcel = async () => {
    if (exportingExcel) return;
    const exportable = items.filter((i) => !i.pending);
    if (exportable.length === 0) {
      showToast('Chưa có ảnh hoặc tệp nào để xuất Excel', 'warning');
      return;
    }
    setExportingExcel(true);
    try {
      const csv = buildDriveMediaExcelCsv(
        exportable.map((i) => ({
          id: i.id,
          fileName: i.fileName,
          itemType: i.itemType,
          uploaderName: i.uploaderName,
          uploaderRole: formatUploaderRoleLabel(i.uploaderRole, i.uploaderSubject),
          caption: i.caption,
          category: DRIVE_MEDIA_CATEGORIES[i.category]?.label ?? i.category,
          fileSize: i.sizeBytes,
          driveFileId: i.driveFileId,
          driveUrl: i.driveUrl,
          createdAt: i.createdAt,
        })),
      );
      await downloadOrShareExcelCsv('kho-anh-file-10t4.csv', csv);
      showToast(`Đã xuất file Excel (${exportable.length} ảnh & tệp hiện có)! 📊`, 'success');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Không thể xuất file Excel lúc này',
        'danger',
      );
    } finally {
      setExportingExcel(false);
    }
  };

  const openDriveFolder = useCallback(() => {
    Linking.openURL(DRIVE_FOLDER_URL).catch(() =>
      showToast('Không thể mở thư mục Google Drive', 'warning'),
    );
  }, [showToast]);

  const openLink = useCallback(
    (url: string) => {
      const safe = sanitizeHttpUrl(url);
      if (!safe) {
        showToast('Liên kết tệp không hợp lệ hoặc không an toàn', 'warning');
        return;
      }
      Linking.openURL(safe).catch(() => showToast('Không thể mở liên kết tệp', 'warning'));
    },
    [showToast],
  );

  const handleCopyItemLink = useCallback(
    (item: DriveMediaItem) => {
      void shareOrCopyText(item.driveUrl, item.fileName).then((res) => {
        showToast(res === 'copied' ? 'Đã sao chép link Google Drive!' : 'Đã mở chia sẻ link!');
      });
    },
    [showToast],
  );

  const handleDeleteItem = useCallback(
    (item: DriveMediaItem) => {
      void handleDeleteConfirmed(item);
    },
    [handleDeleteConfirmed],
  );

  const filterKey = `${query}|${albumFilter}|${roleFilter}`;
  const [pageState, setPageState] = useState({ key: filterKey, limit: GALLERY_PAGE_SIZE });
  const visibleLimit = pageState.key === filterKey ? pageState.limit : GALLERY_PAGE_SIZE;
  const pagedItems = filteredItems.slice(0, visibleLimit);
  const remainingCount = Math.max(0, filteredItems.length - pagedItems.length);
  const isInitialLoading = loading && items.length === 0;
  const listData = isInitialLoading ? [] : pagedItems;

  const hasActiveFilters = albumFilter !== 'all' || roleFilter !== 'all' || Boolean(query.trim());
  const myRoleBadge = roleBadgeStyle(memberRole);
  const flatListExtraData = `${deletingId ?? ''}|${savedVaultItems.length}|${savedVaultItems[0]?.id ?? ''}`;

  const previewSaved = previewItem ? isSaved('photo', getMediaSaveRefId(previewItem)) : false;

  const listHeader = (
    <View style={styles.listHeader}>
      <PageHeader
        title={`Kho Ảnh & Lưu Trữ ${classInfo.name}`}
        subtitle={`Google Drive · ${DRIVE_CONFIG.folderName}`}
        rightIcon={'grid-outline'}
        rightLabel={exportingExcel ? 'Đang xuất...' : 'Xuất Excel'}
        onRightPress={() => void handleExportExcel()}
      />

      {/* Sleek Social Storage & Archive Overview Strip (100% useTheme(), zero heavy gradients) */}
      <FadeIn index={0}>
        <Card style={styles.overviewCard}>
          <View style={styles.overviewHead}>
            <View style={styles.overviewIdentity}>
              <View style={[styles.driveIconWell, { backgroundColor: theme.accentSoft }]}>
                <Ionicons name="cloud-done-outline" size={20} color={theme.accent} />
              </View>
              <View style={styles.flex}>
                <View style={styles.driveStatusRow}>
                  <View
                    style={[
                      styles.statusDot,
                      { backgroundColor: driveReady ? theme.success : theme.warning },
                    ]}
                  />
                  <Text style={[styles.overviewTitle, { color: theme.text }]} numberOfLines={1}>
                    {`Lưu trữ Drive · ${DRIVE_CONFIG.folderName}`}
                  </Text>
                </View>
                <Text style={[styles.overviewSub, { color: theme.textMuted }]} numberOfLines={1}>
                  {stats.totalBytes > 0
                    ? `${formatBytes(stats.totalBytes)} đã đồng bộ · Học sinh & Thầy Cô dùng chung`
                    : 'Đồng bộ ảnh & tài liệu trực tiếp cho cả lớp'}
                </Text>
              </View>
            </View>

            <View style={styles.overviewActions}>
              <Pressable
                onPress={() => router.push('/saved' as never)}
                accessibilityRole="button"
                accessibilityLabel="Mở Kho Đã Lưu"
                style={({ pressed }) => [
                  styles.savedVaultPill,
                  { backgroundColor: theme.accentSoft, borderColor: `${theme.accent}35` },
                  pressed && styles.pressed,
                ]}>
                <Ionicons name="bookmark" size={13.5} color={theme.accentText} />
                <Text style={[styles.savedVaultPillText, { color: theme.accentText }]}>
                  {totalSavedCount > 0 ? `Kho Đã Lưu (${totalSavedCount})` : 'Kho Đã Lưu'}
                </Text>
              </Pressable>

              {isTeacher ? (
                <Pressable
                  onPress={openDriveFolder}
                  accessibilityRole="button"
                  accessibilityLabel="Mở thư mục Google Drive"
                  style={({ pressed }) => [
                    styles.driveFolderPill,
                    { backgroundColor: theme.backgroundElement, borderColor: theme.border },
                    pressed && styles.pressed,
                  ]}>
                  <Ionicons name="folder-open-outline" size={13.5} color={theme.textSecondary} />
                  <Text style={[styles.driveFolderPillText, { color: theme.textSecondary }]}>
                    Drive ↗
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>

          <View style={styles.metricsRow}>
            {(
              [
                {
                  key: 'all' as AlbumFilter,
                  label: 'Tổng tệp',
                  value: stats.totalCount,
                  icon: 'layers-outline' as IoniconName,
                  tone: 'accentText' as ThemeColor,
                },
                {
                  key: 'class_photo' as AlbumFilter,
                  label: 'Ảnh lớp',
                  value: stats.photoCount,
                  icon: 'images-outline' as IoniconName,
                  tone: 'success' as ThemeColor,
                },
                {
                  key: 'document' as AlbumFilter,
                  label: 'Tài liệu',
                  value: stats.documentCount + stats.videoCount,
                  icon: 'document-text-outline' as IoniconName,
                  tone: 'purple' as ThemeColor,
                },
                {
                  key: 'saved' as AlbumFilter,
                  label: 'Đã lưu',
                  value: albumCounts.saved,
                  icon: 'bookmark-outline' as IoniconName,
                  tone: 'warning' as ThemeColor,
                },
              ] as const
            ).map((metric) => {
              const selected = albumFilter === metric.key;
              return (
                <Pressable
                  key={metric.key}
                  onPress={() => setAlbumFilter(metric.key)}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  accessibilityLabel={`${metric.label}: ${metric.value}`}
                  style={({ pressed }) => [
                    styles.metricTile,
                    {
                      backgroundColor: selected ? theme.accentSoft : theme.backgroundElement,
                      borderColor: selected ? `${theme.accent}55` : 'transparent',
                    },
                    pressed && styles.pressed,
                  ]}>
                  <Text
                    style={[
                      styles.metricVal,
                      { color: selected ? theme.accentText : theme.text },
                    ]}>
                    {metric.value}
                  </Text>
                  <Text
                    style={[
                      styles.metricLab,
                      { color: selected ? theme.accentText : theme.textMuted },
                    ]}
                    numberOfLines={1}>
                    {metric.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </Card>
      </FadeIn>

      {/* Prominent Instant Search Bar (Rounded Pill, Diacritic-Insensitive) */}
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
            placeholder={'Tìm chú thích, tên tệp, người đăng...'}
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

      {/* Clean Album Filter Pills */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.filterStrip}>
        {(
          [
            { key: 'all', label: `Tất cả (${stats.totalCount})`, icon: 'apps-outline' },
            {
              key: 'timetable',
              label: `Thời khóa biểu${albumCounts.timetable > 0 ? ` (${albumCounts.timetable})` : ''}`,
              icon: 'calendar-outline',
            },
            {
              key: 'class_photo',
              label: `Ảnh lớp (${albumCounts.classPhoto})`,
              icon: 'images-outline',
            },
            {
              key: 'document',
              label: `Tài liệu (${albumCounts.documents})`,
              icon: 'document-text-outline',
            },
            {
              key: 'saved',
              label: `Đã lưu${albumCounts.saved > 0 ? ` (${albumCounts.saved})` : ''}`,
              icon: albumFilter === 'saved' ? 'bookmark' : 'bookmark-outline',
            },
          ] as { key: AlbumFilter; label: string; icon: IoniconName }[]
        ).map((tab) => {
          const active = albumFilter === tab.key;
          return (
            <Pressable
              key={tab.key}
              onPress={() => setAlbumFilter(tab.key)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              style={({ pressed }) => [
                styles.albumPill,
                {
                  backgroundColor: active ? theme.accent : theme.card,
                  borderColor: active ? theme.accent : theme.border,
                },
                pressed && styles.pressed,
              ]}>
              <Ionicons
                name={tab.icon}
                size={13.5}
                color={active ? theme.accentOnFill : theme.textSecondary}
              />
              <Text
                style={[
                  styles.albumPillText,
                  { color: active ? theme.accentOnFill : theme.textSecondary },
                ]}>
                {tab.label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {/* Secondary Role Filter Pills */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.filterStrip}>
        {(
          [
            { key: 'all', label: 'Mọi người', icon: 'people-outline' },
            {
              key: 'teachers',
              label: `Thầy / Cô (${stats.teacherCount})`,
              icon: 'shield-checkmark-outline',
            },
            {
              key: 'students',
              label: `Học sinh (${stats.studentCount})`,
              icon: 'school-outline',
            },
          ] as { key: RoleFilter; label: string; icon: IoniconName }[]
        ).map((r) => {
          const active = roleFilter === r.key;
          return (
            <Pressable
              key={r.key}
              onPress={() => setRoleFilter(r.key)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              style={({ pressed }) => [
                styles.subPill,
                {
                  backgroundColor: active ? theme.accentSoft : theme.backgroundElement,
                },
                pressed && styles.pressed,
              ]}>
              <Ionicons
                name={r.icon}
                size={12.5}
                color={active ? theme.accentText : theme.textMuted}
              />
              <Text
                style={[
                  styles.subPillText,
                  { color: active ? theme.accentText : theme.textSecondary },
                ]}>
                {r.label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {/* Crisp Unified Upload Composer for BOTH Students & Teachers */}
      <FadeIn index={2}>
        <Card style={styles.composer}>
          <View style={styles.composerHead}>
            <View style={[styles.composerIcon, { backgroundColor: theme.accentSoft }]}>
              <Ionicons name="cloud-upload-outline" size={20} color={theme.accent} />
            </View>
            <View style={styles.flex}>
              <Text style={[styles.composerTitle, { color: theme.text }]}>
                {`Đăng ảnh / tệp lên Drive ${DRIVE_CONFIG.folderName}`}
              </Text>
              <Text style={{ color: theme.textMuted, fontSize: 12 }} numberOfLines={1}>
                Tự nén ảnh siêu nhanh · Đồng bộ tức thì mọi thiết bị
              </Text>
            </View>
            <Pressable
              onPress={() => setComposerOptionsOpen((v) => !v)}
              accessibilityRole="button"
              accessibilityLabel="Tuỳ chọn đăng tải"
              style={({ pressed }) => [
                styles.optionsTogglePill,
                {
                  backgroundColor: composerOptionsOpen
                    ? theme.accentSoft
                    : theme.backgroundElement,
                },
                pressed && styles.pressed,
              ]}>
              <Ionicons
                name="options-outline"
                size={14}
                color={composerOptionsOpen ? theme.accentText : theme.textSecondary}
              />
              <Text
                style={[
                  styles.optionsToggleText,
                  { color: composerOptionsOpen ? theme.accentText : theme.textSecondary },
                ]}>
                {composerOptionsOpen ? 'Thu gọn' : 'Tuỳ chọn'}
              </Text>
            </Pressable>
          </View>

          <TextField
            icon={'chatbox-ellipses-outline'}
            placeholder={'Thêm chú thích / môn học (VD: Ảnh dã ngoại 10T4, Đề cương Toán...)'}
            value={caption}
            onChangeText={setCaption}
          />

          <DriveUploadButton
            mode={'both'}
            mediaLabel={'Tải Ảnh / Video'}
            fileLabel={'Tải File / Tài liệu'}
            multiple={!/\[tkb\]/i.test(caption)}
            accept="*/*"
            uploaderName={uploaderName.trim() || defaultUploaderName}
            uploaderRole={memberRole}
            category={/\[tkb\]/i.test(caption) ? 'timetable' : category}
            onSelectionStart={handleSelectionStart}
            onItemUploaded={handleItemUploaded}
            onItemFailed={handleItemFailed}
            onUploaded={handleBatchComplete}
            onLargeFileDetected={(name, size) => {
              setLargeName(name);
              setLargeSizeMb((size / (1024 * 1024)).toFixed(1));
              setComposerOptionsOpen(true);
              setLargePanelOpen(true);
            }}
          />

          {composerOptionsOpen ? (
            <View style={[styles.optionsBox, { borderTopColor: theme.border }]}>
              <View style={styles.roleStrip}>
                <Badge
                  label={formatUploaderRoleLabel(memberRole, subjectName)}
                  color={myRoleBadge.color}
                  soft={myRoleBadge.soft}
                  icon={myRoleBadge.icon}
                />
                {currentStudent?.code ? (
                  <Badge
                    label={`ID: ${currentStudent.code}`}
                    color={'purple'}
                    soft={'purpleSoft'}
                    icon={'id-card-outline'}
                  />
                ) : null}
                <Badge
                  label={`Thư mục: ${DRIVE_CONFIG.folderName}`}
                  color={'success'}
                  soft={'successSoft'}
                  icon={'cloud-done-outline'}
                />
              </View>

              <TextField
                label={'Người đăng (tự động nhận diện theo tài khoản)'}
                icon={'person-outline'}
                placeholder={'VD: Minh Quân / Thầy Ngô Vũ Hảo / Cô Minh Anh...'}
                value={uploaderName}
                onChangeText={setUploaderNameDraft}
              />

              <OptionPicker
                label={'Phân loại nội dung'}
                layout={'row'}
                options={DRIVE_MEDIA_CATEGORY_LIST.map((cat) => ({
                  value: cat,
                  label: DRIVE_MEDIA_CATEGORIES[cat].label,
                  icon: DRIVE_MEDIA_CATEGORIES[cat].icon,
                }))}
                value={category}
                onChange={setCategory}
              />

              {/* Large-File (>12MB -> Multi-GB) External Google Drive Link Panel */}
              <Pressable
                onPress={() => setLargePanelOpen((v) => !v)}
                style={[
                  styles.largeToggle,
                  { backgroundColor: theme.backgroundElement, borderColor: theme.border },
                ]}>
                <Ionicons name="rocket-outline" size={16} color={theme.purple} />
                <Text style={[styles.largeToggleText, { color: theme.text }]}>
                  {`File siêu lớn (> ${MAX_DIRECT_UPLOAD_MB} MB / hàng GB)? Dán link Google Drive`}
                </Text>
                <Ionicons
                  name={largePanelOpen ? 'chevron-up' : 'chevron-down'}
                  size={16}
                  color={theme.textMuted}
                />
              </Pressable>

              {largePanelOpen ? (
                <View
                  style={[
                    styles.largeBox,
                    {
                      backgroundColor: theme.backgroundElement,
                      borderColor: `${theme.purple}44`,
                    },
                  ]}>
                  <Text style={{ color: theme.textSecondary, fontSize: 12, lineHeight: 18 }}>
                    {isTeacher
                      ? `Với video kỷ yếu hoặc file nén nặng (> ${MAX_DIRECT_UPLOAD_MB} MB), hãy tải trực tiếp vào Google Drive "${DRIVE_CONFIG.folderName}" (chế độ chia sẻ Xem) rồi dán link vào đây:`
                      : `Với video kỷ yếu hoặc file nén nặng (> ${MAX_DIRECT_UPLOAD_MB} MB), hãy tải lên Google Drive cá nhân (bật quyền "Bất kỳ ai có liên kết đều xem được") rồi dán link chia sẻ vào đây:`}
                  </Text>
                  {isTeacher ? (
                    <Button
                      label={`1. Mở thư mục Google Drive ${DRIVE_CONFIG.folderName}`}
                      icon={'folder-open'}
                      variant={'soft'}
                      size={'sm'}
                      onPress={openDriveFolder}
                    />
                  ) : null}
                  <TextField
                    label={'2. Dán link tệp từ Google Drive'}
                    icon={'link-outline'}
                    placeholder={'https://drive.google.com/file/d/.../view'}
                    value={largeUrl}
                    onChangeText={setLargeUrl}
                    autoCapitalize={'none'}
                  />
                  <View style={styles.inlineInputs}>
                    <View style={styles.flex}>
                      <TextField
                        label={'Tên hiển thị của file'}
                        placeholder={'VD: Video Ky Yeu 10T4.mp4'}
                        value={largeName}
                        onChangeText={setLargeName}
                      />
                    </View>
                    <View style={{ width: 112 }}>
                      <TextField
                        label={'Dung lượng (MB)'}
                        placeholder={'VD: 520'}
                        value={largeSizeMb}
                        onChangeText={setLargeSizeMb}
                        keyboardType={'decimal-pad'}
                      />
                    </View>
                  </View>
                  <OptionPicker
                    label={'Định dạng tệp lớn'}
                    columns={3}
                    options={[
                      { value: 'video', label: 'Video', icon: 'videocam-outline' },
                      { value: 'document', label: 'Tài liệu / ZIP', icon: 'document-outline' },
                      { value: 'photo', label: 'Ảnh gốc', icon: 'image-outline' },
                    ]}
                    value={largeKind}
                    onChange={setLargeKind}
                  />
                  <Button
                    label={
                      savingLarge ? 'Đang lưu...' : `Lưu vào kho lớp (${DRIVE_CONFIG.folderName})`
                    }
                    icon={'checkmark-circle'}
                    size={'sm'}
                    disabled={savingLarge}
                    onPress={handleAttachLargeDriveFile}
                  />
                </View>
              ) : null}
            </View>
          ) : null}

          {bannerError ? (
            <View
              style={[
                styles.errorBox,
                { backgroundColor: theme.dangerSoft, borderColor: `${theme.danger}44` },
              ]}>
              <Ionicons name="alert-circle" size={16} color={theme.danger} />
              <Text style={{ color: theme.danger, fontSize: 12, fontWeight: '700', flex: 1 }}>
                {bannerError}
              </Text>
            </View>
          ) : null}
        </Card>
      </FadeIn>
    </View>
  );

  const listEmpty = isInitialLoading ? (
    <View style={styles.skeletonList}>
      <Text style={[styles.skeletonHint, { color: theme.textSecondary }]}>
        {`Đang tải kho dữ liệu Google Drive ${DRIVE_CONFIG.folderName}...`}
      </Text>
      <SkeletonCard lines={3} showAvatar />
      <SkeletonCard lines={2} showAvatar />
      <SkeletonCard lines={3} showAvatar />
    </View>
  ) : (
    <View style={styles.emptyWrap}>
      <EmptyState
        icon={albumFilter === 'saved' ? 'bookmark-outline' : 'cloud-upload-outline'}
        title={
          albumFilter === 'saved'
            ? 'Chưa có ảnh hoặc tệp nào được lưu'
            : 'Chưa có ảnh hoặc tệp phù hợp'
        }
        message={
          albumFilter === 'saved'
            ? 'Chạm biểu tượng dấu trang trên bất kỳ ảnh hoặc tệp nào để lưu nhanh vào Kho Đã Lưu.'
            : hasActiveFilters
              ? 'Thử đổi bộ lọc album hoặc xoá từ khoá tìm kiếm nhé.'
              : `Cả Học sinh và Thầy/Cô đều có thể tải ảnh, đề cương, bài tập hoặc video lên thư mục Google Drive "${DRIVE_CONFIG.folderName}" ở khung phía trên!`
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
            setAlbumFilter('all');
            setRoleFilter('all');
          }}
        />
      ) : (
        <Button
          label={'Đăng ảnh / tài liệu đầu tiên'}
          variant={'soft'}
          size={'sm'}
          icon={'cloud-upload-outline'}
          onPress={() => {
            setComposerOptionsOpen(true);
            listRef.current?.scrollToOffset({ offset: 0, animated: true });
          }}
        />
      )}
    </View>
  );

  const listFooter =
    !isInitialLoading && remainingCount > 0 ? (
      <View style={styles.loadMoreWrap}>
        <Text style={[styles.loadMoreHint, { color: theme.textMuted }]}>
          {`Đang hiển thị ${pagedItems.length} / ${filteredItems.length} mục`}
        </Text>
        <Button
          label={`Tải thêm ${Math.min(GALLERY_PAGE_SIZE, remainingCount)} mục (còn ${remainingCount})`}
          variant={'soft'}
          icon={'chevron-down-circle-outline'}
          onPress={() =>
            setPageState({ key: filterKey, limit: visibleLimit + GALLERY_PAGE_SIZE })
          }
        />
      </View>
    ) : undefined;

  const renderMediaItem = useCallback(
    ({ item }: { item: DriveMediaItem }) => (
      <GalleryMediaCard
        item={item}
        deletable={canDeleteItem(item)}
        bookmarked={isSaved('photo', getMediaSaveRefId(item))}
        isDeletingThis={deletingId === item.id}
        anyDeleting={Boolean(deletingId)}
        onToggleSave={handleToggleSaveItem}
        onPreview={setPreviewItem}
        onOpenLink={openLink}
        onCopyLink={handleCopyItemLink}
        onDelete={handleDeleteItem}
      />
    ),
    [
      canDeleteItem,
      isSaved,
      deletingId,
      handleToggleSaveItem,
      openLink,
      handleCopyItemLink,
      handleDeleteItem,
    ],
  );

  return (
    <Screen scrollable={false} withTabBar={false}>
      {/* Virtualized Feed List — instant cached render, ZERO full-screen spinner during uploads */}
      <FlatList
        ref={listRef}
        data={listData}
        keyExtractor={(item) => item.id}
        renderItem={renderMediaItem}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={listEmpty}
        ListFooterComponent={listFooter}
        ItemSeparatorComponent={ListItemGap}
        extraData={flatListExtraData}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={handlePullRefresh}
            tintColor={theme.accent}
            colors={[theme.accent]}
          />
        }
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        windowSize={5}
        initialNumToRender={10}
        maxToRenderPerBatch={8}
        removeClippedSubviews={Platform.OS !== 'web'}
        style={styles.list}
        contentContainerStyle={[
          styles.listContent,
          {
            paddingTop: insets.top + Spacing.three,
            paddingBottom: Math.max(24, insets.bottom + Spacing.three),
          },
        ]}
      />

      {/* Fullscreen Photo Preview Modal */}
      <Modal
        visible={Boolean(previewItem)}
        transparent
        animationType="fade"
        onRequestClose={() => setPreviewItem(null)}>
        <View
          style={[
            styles.modalBackdrop,
            { backgroundColor: isDark ? 'rgba(2, 6, 23, 0.92)' : 'rgba(15, 23, 42, 0.86)' },
          ]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setPreviewItem(null)} />
          {previewItem ? (
            <View
              style={[
                styles.modalCard,
                { backgroundColor: theme.card, borderColor: theme.border },
              ]}>
              <View style={styles.modalHead}>
                <View style={styles.flex}>
                  <Text style={[styles.modalTitle, { color: theme.text }]} numberOfLines={1}>
                    {previewItem.caption?.trim() || previewItem.fileName}
                  </Text>
                  <Text style={{ color: theme.textSecondary, fontSize: 12 }} numberOfLines={1}>
                    {`${previewItem.uploaderName} · ${formatUploaderRoleLabel(previewItem.uploaderRole, previewItem.uploaderSubject)}`}
                  </Text>
                </View>

                <Pressable
                  onPress={() => handleToggleSaveItem(previewItem)}
                  accessibilityRole="button"
                  accessibilityLabel={previewSaved ? 'Bỏ lưu ảnh' : 'Lưu ảnh vào Kho Đã Lưu'}
                  style={({ pressed }) => [
                    styles.modalBookmarkBtn,
                    {
                      backgroundColor: previewSaved
                        ? theme.accentSoft
                        : theme.backgroundElement,
                    },
                    pressed && styles.pressed,
                  ]}>
                  <Ionicons
                    name={previewSaved ? 'bookmark' : 'bookmark-outline'}
                    size={16}
                    color={previewSaved ? theme.accent : theme.textSecondary}
                  />
                  <Text
                    style={[
                      styles.modalBookmarkText,
                      { color: previewSaved ? theme.accentText : theme.textSecondary },
                    ]}>
                    {previewSaved ? 'Đã lưu' : 'Lưu'}
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() => setPreviewItem(null)}
                  accessibilityRole="button"
                  accessibilityLabel="Đóng xem ảnh"
                  style={[styles.closeCircle, { backgroundColor: theme.backgroundElement }]}>
                  <Ionicons name="close" size={18} color={theme.text} />
                </Pressable>
              </View>

              <DriveImage
                driveFileId={previewItem.driveFileId}
                primaryUri={previewItem.imageUrl}
                localUri={previewItem.localPreviewUri}
                width={1600}
                contentFit="contain"
                style={[styles.modalImage, { backgroundColor: isDark ? '#0B1120' : '#0F172A' }]}
              />

              {previewItem.caption ? (
                <Text style={{ color: theme.textSecondary, fontSize: 13.5, lineHeight: 20 }}>
                  {previewItem.caption}
                </Text>
              ) : null}

              <View style={styles.modalActions}>
                <Button
                  label={'Mở Drive'}
                  icon={'open-outline'}
                  size={'sm'}
                  style={styles.flex}
                  onPress={() => openLink(previewItem.driveUrl)}
                />
                <Button
                  label={'Tải về'}
                  variant={'soft'}
                  icon={'download-outline'}
                  size={'sm'}
                  onPress={() => openLink(previewItem.downloadUrl)}
                />
                {canDeleteItem(previewItem) ? (
                  deletingId === previewItem.id ? (
                    <View style={[styles.deletingPill, { backgroundColor: theme.dangerSoft }]}>
                      <ActivityIndicator size="small" color={theme.danger} />
                      <Text style={[styles.deletingText, { color: theme.danger }]}>Đang xoá...</Text>
                    </View>
                  ) : (
                    <ConfirmActionButton
                      label={'Xoá sạch'}
                      confirmLabel={'Xác nhận xoá?'}
                      size={'md'}
                      onConfirm={() => void handleDeleteConfirmed(previewItem)}
                      accessibilityLabel={`Xoá sạch ${previewItem.fileName} khỏi thư viện và Google Drive`}
                      confirmAccessibilityLabel={`Nhấn lại để xoá sạch ${previewItem.fileName}`}
                      disabled={Boolean(deletingId)}
                    />
                  )
                ) : null}
              </View>
            </View>
          ) : null}
        </View>
      </Modal>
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
  loadMoreWrap: {
    marginTop: Spacing.three,
    gap: Spacing.two,
    alignItems: 'center',
  },
  loadMoreHint: {
    fontSize: 12,
    fontWeight: '700',
  },
  emptyWrap: {
    alignItems: 'center',
    gap: Spacing.two,
  },
  flex: { flex: 1, minWidth: 0 },

  /* Social Storage & Archive Overview Strip */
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
  driveIconWell: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  driveStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  overviewTitle: {
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: -0.2,
    flexShrink: 1,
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
  savedVaultPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    height: 34,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  savedVaultPillText: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  driveFolderPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    height: 34,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  driveFolderPillText: {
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

  /* Search Pill & Album Filter Strips */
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
  filterStrip: {
    gap: 7,
    paddingRight: Spacing.two,
  },
  albumPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 13,
    height: 35,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  albumPillText: {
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
  composer: { gap: 11, padding: 14 },
  composerHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  composerIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  composerTitle: { fontSize: 14.5, fontWeight: '800', letterSpacing: -0.2 },
  optionsTogglePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    height: 30,
    borderRadius: Radius.pill,
  },
  optionsToggleText: { fontSize: 12, fontWeight: '700' },
  optionsBox: {
    gap: 10,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  roleStrip: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  largeToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: Radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  largeToggleText: { flex: 1, fontSize: 12.5, fontWeight: '700' },
  largeBox: {
    padding: Spacing.three,
    borderRadius: Radius.lg,
    borderWidth: 1,
    gap: Spacing.two + 2,
  },
  inlineInputs: { flexDirection: 'row', gap: Spacing.two },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 10,
    borderRadius: Radius.md,
    borderWidth: 1,
  },

  /* Media Social Cards */
  skeletonList: { gap: Spacing.three },
  skeletonHint: { fontSize: 12.5, fontWeight: '700', textAlign: 'center' },
  itemCard: { gap: 10, padding: 14 },
  itemHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  uploaderRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  uploaderName: { fontSize: 14.5, fontWeight: '800', letterSpacing: -0.2, flexShrink: 1 },
  softPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: Radius.pill,
  },
  softPillText: {
    fontSize: 11,
    fontWeight: '700',
  },
  bookmarkBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  metaBadges: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  caption: { fontSize: 14, lineHeight: 20, fontWeight: '600' },
  photoFrame: {
    width: '100%',
    height: 260,
    borderRadius: Radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  photo: { width: '100%', height: '100%' },
  pendingBanner: {
    position: 'absolute',
    left: 10,
    right: 10,
    bottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(15, 23, 42, 0.82)',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: Radius.pill,
  },
  photoOverlay: {
    position: 'absolute',
    left: 10,
    right: 10,
    bottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: Radius.pill,
  },
  photoOverlayText: { color: '#FFFFFF', fontSize: 11.5, fontWeight: '700', flex: 1 },
  docBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    padding: Spacing.three,
    borderRadius: Radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  docIcon: {
    width: 44,
    height: 44,
    borderRadius: Radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  docName: { fontSize: 14, fontWeight: '800', lineHeight: 20 },
  itemFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerPill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    height: 36,
    paddingHorizontal: 10,
    borderRadius: Radius.pill,
  },
  footerPillText: { fontSize: 12.5, fontWeight: '700' },
  footerIconBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deletingPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 10,
    minHeight: 32,
    borderRadius: Radius.pill,
  },
  deletingText: {
    fontSize: 11.5,
    fontWeight: '800',
  },

  /* Preview Modal */
  modalBackdrop: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: Spacing.three,
  },
  modalCard: {
    width: '100%',
    maxWidth: 680,
    borderRadius: Radius.xl,
    borderWidth: 1,
    padding: Spacing.three,
    gap: Spacing.three,
    maxHeight: '90%',
  },
  modalHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  modalTitle: { fontSize: 15.5, fontWeight: '800' },
  modalBookmarkBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 11,
    height: 34,
    borderRadius: Radius.pill,
  },
  modalBookmarkText: {
    fontSize: 12,
    fontWeight: '700',
  },
  closeCircle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalImage: {
    width: '100%',
    height: Platform.OS === 'web' ? 420 : 340,
    borderRadius: Radius.lg,
  },
  modalActions: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  pressed: { opacity: 0.82, transform: [{ scale: 0.985 }] },
});
