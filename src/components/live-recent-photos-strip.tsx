import Ionicons from '@expo/vector-icons/Ionicons';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import {
  ActivityIndicator,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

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
import { useToast } from '@/components/ui/toast';
import { Radius, Spacing } from '@/constants/theme';
import { useIsDark, useTheme } from '@/hooks/use-theme';
import {
  DRIVE_CONFIG,
  buildDriveThumbnailUrl,
  formatUploaderRoleLabel,
  type DriveUploaderRole,
} from '@/lib/drive';
import {
  TIMETABLE_PHOTO_TAG,
  buildOptimisticDriveMediaItem,
  canDeleteDriveMediaItem,
  isTimetablePhotoItem,
  pruneOlderTimetableItemsLocally,
  saveUploadedFilesToGallery,
  useDriveGallery,
  type DriveMediaItem,
  type SaveDriveMediaMeta,
} from '@/lib/drive-gallery';
import { sanitizeHttpUrl } from '@/lib/url-safety';
import { useAuth } from '@/store/auth-store';
import { useClassStore } from '@/store/class-store';
import { useSaved } from '@/store/saved-store';

function formatShortTime(iso: string, nowMs: number): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffMin = Math.floor((nowMs - ts) / 60_000);
  if (diffMin < 1) return 'Vừa xong';
  if (diffMin < 60) return `${diffMin}p trước`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}g trước`;
  return new Date(ts).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' });
}

function isVeryRecent(iso: string, nowMs: number): boolean {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return false;
  return nowMs - ts < 15 * 60_000;
}

function getPhotoSaveRefId(item: Pick<DriveMediaItem, 'id' | 'driveFileId'>): string {
  return item.driveFileId || item.id;
}

function getPhotoPreviewUrl(item: DriveMediaItem): string | undefined {
  const direct = sanitizeHttpUrl(item.imageUrl);
  if (direct) return direct;
  if (item.driveFileId) {
    return sanitizeHttpUrl(buildDriveThumbnailUrl(item.driveFileId, 800));
  }
  return undefined;
}

/**
 * Clean Social Timetable Photo Board ("Thời Khóa Biểu Lớp 10T4") & Recent Class Photos
 * Strip mounted on the Home Social Feed.
 *
 * - Strictly 1 timetable image allowed at a time (`multiple={false}`, `accept="image/*"`).
 * - EVERY authenticated class member (Học sinh, Ban cán sự, GV Bộ môn, GVCN) may upload
 *   or replace the timetable photo; the server (`drive-proxy` + Apps Script) atomically
 *   purges older files in `ThoiKhoaBieu_Lop` and stale `[TKB]` rows so 1/1 stays clean.
 * - Photo owner, explicit library editor (`editor`), and GVCN (`isTeacher`) may cleanly
 *   wipe photos from BOTH Google Drive and Supabase via 2-tap `ConfirmActionButton`.
 * - 1-tap Bookmark (`useSaved`) on both the active Timetable photo & recent class photos.
 */
export const LiveRecentPhotosStrip = memo(function LiveRecentPhotosStrip(): ReactElement | null {
  const auth = useAuth();
  const {
    classInfo,
    memberRole,
    isTeacher,
    isSubjectTeacher,
    isOfficer,
    officerPositionLabel,
    canManageTimetablePhoto,
    subjectName,
    currentStudent,
    deleteUploadedFileEverywhere,
  } = useClassStore();
  const { isSaved, toggleSaved, removeSaved } = useSaved();
  const theme = useTheme();
  const isDark = useIsDark();
  const { showToast } = useToast();

  const {
    items,
    loading,
    refresh,
    prependOptimistic,
    linkOptimisticDriveId,
    resolveOptimistic,
    failOptimistic,
  } = useDriveGallery();

  const [previewItem, setPreviewItem] = useState<DriveMediaItem | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const metaSnapshotsRef = useRef<Map<string, SaveDriveMediaMeta>>(new Map());

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  const uploaderName = useMemo(() => {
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

  const timetableCaption = `${TIMETABLE_PHOTO_TAG} Thời khóa biểu lớp ${classInfo.name}`;
  const effectiveUploaderRole: DriveUploaderRole = isTeacher
    ? 'teacher'
    : isOfficer || memberRole === 'editor'
      ? 'editor'
      : memberRole;
  const effectiveUploaderSubject = isTeacher
    ? null
    : isOfficer
      ? officerPositionLabel
      : isSubjectTeacher
        ? subjectName
        : null;
  const myRoleBadgeLabel = formatUploaderRoleLabel(
    effectiveUploaderRole,
    effectiveUploaderSubject,
  );

  const timetableItems = useMemo(() => items.filter(isTimetablePhotoItem), [items]);
  const activeTimetablePhoto = timetableItems[0] ?? null;

  const recentClassPhotos = useMemo(
    () =>
      items
        .filter((item) => item.itemType === 'photo' && !isTimetablePhotoItem(item) && !item.pending)
        .slice(0, 8),
    [items],
  );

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

  const handleToggleSavePhoto = useCallback(
    (item: DriveMediaItem) => {
      if (item.pending) return;
      const isTkb = isTimetablePhotoItem(item);
      const refId = getPhotoSaveRefId(item);
      const savedNow = toggleSaved({
        kind: 'photo',
        refId,
        title: isTkb
          ? `Thời khóa biểu lớp ${classInfo.name}`
          : item.caption?.trim() || item.fileName,
        subtitle: item.uploaderName,
        preview: isTkb
          ? 'Bảng Thời khóa biểu chính thức'
          : item.fileName !== (item.caption?.trim() || item.fileName)
            ? item.fileName
            : formatUploaderRoleLabel(item.uploaderRole, item.uploaderSubject),
        author: item.uploaderName,
        imageUrl: getPhotoPreviewUrl(item),
        url: sanitizeHttpUrl(item.driveUrl),
        route: '/gallery',
        tag: 'media',
      });
      if (Platform.OS !== 'web') {
        Haptics.selectionAsync().catch(() => {});
      }
      showToast(
        savedNow ? 'Đã lưu ảnh vào Kho Đã Lưu' : 'Đã bỏ lưu ảnh khỏi Kho Đã Lưu',
        savedNow ? 'success' : 'info',
      );
    },
    [classInfo.name, toggleSaved, showToast],
  );

  const handleDeletePhoto = useCallback(
    async (item: DriveMediaItem) => {
      if (!canDeleteItem(item) || deletingId) return;
      setDeletingId(item.id);
      const isTkb = isTimetablePhotoItem(item);
      try {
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
          showToast(
            res.error ||
              (isTkb
                ? 'Không thể xoá ảnh Thời khóa biểu khỏi Google Drive. Vui lòng thử lại.'
                : 'Không thể xoá ảnh khỏi Google Drive. Vui lòng thử lại.'),
            'danger',
          );
          return;
        }
        removeSaved('photo', getPhotoSaveRefId(item));
        if (previewItem?.id === item.id) {
          setPreviewItem(null);
        }
        showToast(
          isTkb
            ? res.permanentlyDeleted
              ? 'Đã xoá sạch vĩnh viễn ảnh Thời khóa biểu khỏi thư viện và Google Drive!'
              : res.driveDeleted || res.trashedDrive || res.removedSheetRows > 0
                ? 'Đã xoá sạch ảnh Thời khóa biểu khỏi thư viện và Google Drive!'
                : 'Đã xoá ảnh Thời khóa biểu — Mọi thành viên có thể đăng ảnh mới!'
            : 'Đã xoá sạch ảnh khỏi thư viện và Google Drive!',
          'success',
        );
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : 'Lỗi khi xoá ảnh trên Google Drive.',
          'danger',
        );
      } finally {
        setDeletingId(null);
      }
    },
    [canDeleteItem, deletingId, deleteUploadedFileEverywhere, removeSaved, previewItem, showToast],
  );

  const handleSelectionStart = useCallback(
    (pending: PendingUploadPreview[]) => {
      if (!canManageTimetablePhoto) return;
      const first = pending[0];
      if (!first) return;
      const meta: SaveDriveMediaMeta = {
        uploaderUid: auth.userId,
        uploaderName,
        uploaderRole: effectiveUploaderRole,
        uploaderSubject: effectiveUploaderSubject,
        caption: timetableCaption,
        category: 'class_photo',
      };
      metaSnapshotsRef.current.set(first.tempId, meta);
      const optItem = buildOptimisticDriveMediaItem({
        tempId: first.tempId,
        fileName: first.fileName,
        mimeType: first.mimeType,
        sizeBytes: first.sizeBytes,
        localUri: first.localUri,
        kind: 'image',
        uploaderName: meta.uploaderName,
        uploaderRole: meta.uploaderRole,
        uploaderSubject: meta.uploaderSubject,
        caption: meta.caption,
        category: meta.category,
      });
      prependOptimistic([optItem]);
    },
    [
      canManageTimetablePhoto,
      auth.userId,
      uploaderName,
      effectiveUploaderRole,
      effectiveUploaderSubject,
      timetableCaption,
      prependOptimistic,
    ],
  );

  const handleItemUploaded = useCallback(
    async (file: UploadedDriveFile, tempId: string) => {
      if (!canManageTimetablePhoto) {
        failOptimistic(tempId);
        return;
      }
      linkOptimisticDriveId(tempId, file.id);
      const meta = metaSnapshotsRef.current.get(tempId) ?? {
        uploaderUid: auth.userId,
        uploaderName,
        uploaderRole: effectiveUploaderRole,
        uploaderSubject: effectiveUploaderSubject,
        caption: timetableCaption,
        category: 'class_photo' as const,
      };
      metaSnapshotsRef.current.delete(tempId);

      try {
        const res = await saveUploadedFilesToGallery([file], meta);
        if (res.warning) {
          showToast(res.warning, 'warning');
        }
        const saved = res.items[0];
        if (saved) {
          resolveOptimistic(tempId, saved);
          void pruneOlderTimetableItemsLocally(file.id, saved.id);
        } else {
          failOptimistic(tempId);
        }
      } catch (err) {
        failOptimistic(tempId);
        showToast(
          err instanceof Error ? err.message : 'Không lưu được ảnh Thời khóa biểu lên Supabase.',
          'danger',
        );
      }
    },
    [
      canManageTimetablePhoto,
      auth.userId,
      linkOptimisticDriveId,
      uploaderName,
      effectiveUploaderRole,
      effectiveUploaderSubject,
      timetableCaption,
      resolveOptimistic,
      failOptimistic,
      showToast,
    ],
  );

  const handleItemFailed = useCallback(
    (tempId: string, errMsg: string) => {
      metaSnapshotsRef.current.delete(tempId);
      failOptimistic(tempId);
      showToast(errMsg, 'danger');
    },
    [failOptimistic, showToast],
  );

  const handleBatchDone = useCallback(
    (files: UploadedDriveFile[]) => {
      const latest = files[0];
      if (!latest) return;
      void pruneOlderTimetableItemsLocally(latest.id);
      void refresh({ silent: true });
      showToast('Đã đăng ảnh Thời khóa biểu mới lên bảng Tổng quan! 📅⚡', 'success');
    },
    [refresh, showToast],
  );

  const openLink = useCallback(
    (url: string) => {
      const safe = sanitizeHttpUrl(url);
      if (!safe) {
        showToast('Liên kết ảnh không hợp lệ hoặc không an toàn', 'warning');
        return;
      }
      Linking.openURL(safe).catch(() =>
        showToast('Không thể mở liên kết ảnh trên Drive', 'warning'),
      );
    },
    [showToast],
  );

  const canDeleteActive = activeTimetablePhoto ? canDeleteItem(activeTimetablePhoto) : false;
  const isDeletingActive = Boolean(
    activeTimetablePhoto && deletingId === activeTimetablePhoto.id,
  );
  const activeSaved = activeTimetablePhoto
    ? isSaved('photo', getPhotoSaveRefId(activeTimetablePhoto))
    : false;

  const modalVisible = Boolean(previewItem && !previewItem.pending);
  const previewIsTkb = previewItem ? isTimetablePhotoItem(previewItem) : false;
  const previewCanDelete = previewItem ? canDeleteItem(previewItem) : false;
  const isDeletingPreview = Boolean(previewItem && deletingId === previewItem.id);
  const previewSaved = previewItem ? isSaved('photo', getPhotoSaveRefId(previewItem)) : false;
  const boardCanvasBg = isDark ? '#0B1120' : '#F8FAFC';

  return (
    <Card style={styles.card}>
      {/* Clean Social Home Feed Card Header (zero heavy gradient clutter) */}
      <View style={styles.headerRow}>
        <View style={[styles.headerIconWell, { backgroundColor: theme.accentSoft }]}>
          <Ionicons name="calendar-outline" size={20} color={theme.accent} />
        </View>
        <View style={styles.flex}>
          <Text style={[styles.headerTitle, { color: theme.text }]} numberOfLines={1}>
            {`Thời khóa biểu lớp ${classInfo.name}`}
          </Text>
          <View style={styles.headerStatusRow}>
            <View
              style={[
                styles.liveDot,
                { backgroundColor: activeTimetablePhoto ? theme.success : theme.warning },
              ]}
            />
            <Text style={[styles.headerSub, { color: theme.textMuted }]} numberOfLines={1}>
              {activeTimetablePhoto
                ? `1/1 ảnh TKB · Drive ${DRIVE_CONFIG.folderName}`
                : '0/1 ảnh · Mọi thành viên có thể đăng'}
            </Text>
          </View>
        </View>
        <Pressable
          onPress={() => router.push('/gallery' as never)}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Mở Kho ảnh và tài liệu lớp"
          style={({ pressed }) => [
            styles.seeAllPill,
            { backgroundColor: theme.backgroundElement, borderColor: theme.border },
            pressed && styles.pressed,
          ]}>
          <Text style={[styles.seeAllPillText, { color: theme.textSecondary }]}>Kho ảnh →</Text>
        </Pressable>
      </View>

      {/* Main Big Single-Photo Board Frame */}
      {loading && !activeTimetablePhoto ? (
        <View
          style={[
            styles.emptyBoard,
            { backgroundColor: theme.backgroundElement, borderColor: theme.border },
          ]}>
          <ActivityIndicator size="large" color={theme.accent} />
          <Text style={[styles.emptyTitle, { color: theme.text }]}>
            Đang tải bảng Thời khóa biểu...
          </Text>
          <Text style={[styles.emptySub, { color: theme.textMuted }]}>
            {`Đồng bộ ảnh mới nhất từ Google Drive ${DRIVE_CONFIG.folderName}`}
          </Text>
        </View>
      ) : !activeTimetablePhoto ? (
        <View
          style={[
            styles.emptyBoard,
            {
              backgroundColor: isDark ? 'rgba(255,255,255,0.03)' : theme.backgroundElement,
              borderColor: canManageTimetablePhoto ? `${theme.accent}45` : theme.border,
            },
          ]}>
          <View
            style={[
              styles.emptyIconCircle,
              {
                backgroundColor: canManageTimetablePhoto ? theme.accentSoft : theme.warningSoft,
              },
            ]}>
            <Ionicons
              name={canManageTimetablePhoto ? 'calendar-outline' : 'shield-checkmark-outline'}
              size={30}
              color={canManageTimetablePhoto ? theme.accent : theme.warning}
            />
          </View>
          <Badge
            label={
              canManageTimetablePhoto
                ? `Mọi thành viên đều được đăng · ${myRoleBadgeLabel}`
                : 'Chế độ xem chung của lớp'
            }
            color={canManageTimetablePhoto ? 'success' : 'warning'}
            soft={canManageTimetablePhoto ? 'successSoft' : 'warningSoft'}
            icon={canManageTimetablePhoto ? 'people-outline' : 'eye-outline'}
          />
          <Text style={[styles.emptyTitle, { color: theme.text }]}>
            Chưa có ảnh Thời khóa biểu (0/1)
          </Text>
          <Text style={[styles.emptySub, { color: theme.textSecondary }]}>
            {canManageTimetablePhoto
              ? 'Bất kỳ thành viên nào trong lớp cũng có thể đăng 1 ảnh Thời khóa biểu rõ nét để cả lớp cùng xem ngay tại Trang chủ.'
              : 'Vui lòng đăng nhập tài khoản thành viên lớp để đăng ảnh Thời khóa biểu.'}
          </Text>
          {canManageTimetablePhoto ? (
            <View style={styles.uploadBtnWrap}>
              <DriveUploadButton
                mode="media"
                multiple={false}
                accept="image/*"
                label="Đăng ảnh Thời khóa biểu cho cả lớp"
                uploaderName={uploaderName}
                uploaderRole={effectiveUploaderRole}
                category="timetable"
                onSelectionStart={handleSelectionStart}
                onItemUploaded={handleItemUploaded}
                onItemFailed={handleItemFailed}
                onUploaded={handleBatchDone}
              />
            </View>
          ) : (
            <View
              style={[
                styles.readonlyNotice,
                { backgroundColor: theme.card, borderColor: theme.border },
              ]}>
              <Ionicons name="eye-outline" size={15} color={theme.accentText} />
              <Text style={[styles.readonlyNoticeText, { color: theme.textSecondary }]}>
                Chế độ xem chung của lớp · Đăng nhập tài khoản lớp 10T4 để đăng ảnh Thời khóa biểu
                mới nhất.
              </Text>
            </View>
          )}
        </View>
      ) : (
        <View style={styles.activeBoardWrap}>
          {/* Big Uncropped Timetable Photo Frame */}
          <Pressable
            disabled={Boolean(activeTimetablePhoto.pending) || isDeletingActive}
            onPress={() => setPreviewItem(activeTimetablePhoto)}
            accessibilityRole="button"
            accessibilityLabel="Phóng to xem rõ ảnh Thời khóa biểu"
            style={({ pressed }) => [
              styles.boardFrame,
              {
                backgroundColor: boardCanvasBg,
                borderColor: activeTimetablePhoto.pending ? theme.accent : theme.border,
              },
              pressed && styles.pressed,
            ]}>
            <DriveImage
              driveFileId={activeTimetablePhoto.driveFileId}
              primaryUri={activeTimetablePhoto.imageUrl}
              localUri={activeTimetablePhoto.localPreviewUri}
              width={1600}
              contentFit="contain"
              style={styles.boardImage}
            />

            {activeTimetablePhoto.pending ? (
              <View pointerEvents="none" style={styles.pendingPill}>
                <ActivityIndicator size="small" color="#FFFFFF" />
                <Text style={styles.pendingText}>Đang đồng bộ ảnh Thời khóa biểu...</Text>
              </View>
            ) : (
              <>
                <View pointerEvents="none" style={styles.topLeftBadge}>
                  {isVeryRecent(activeTimetablePhoto.createdAt, nowMs) ? (
                    <View style={styles.newPill}>
                      <Text style={styles.newPillText}>MỚI CẬP NHẬT</Text>
                    </View>
                  ) : (
                    <View style={styles.slotPill}>
                      <Ionicons name="checkmark-circle" size={12} color="#34D399" />
                      <Text style={styles.slotPillText}>1/1 ẢNH TKB</Text>
                    </View>
                  )}
                </View>

                <View pointerEvents="none" style={styles.zoomHintPill}>
                  <Ionicons name="expand-outline" size={13} color="#FFFFFF" />
                  <Text style={styles.zoomHintText}>Chạm để phóng to</Text>
                </View>
              </>
            )}
          </Pressable>

          {/* Uploader Metadata Row */}
          <View style={styles.metaRow}>
            <View style={styles.metaLeft}>
              <Ionicons name="person-circle-outline" size={16} color={theme.accent} />
              <Text style={[styles.metaAuthor, { color: theme.text }]} numberOfLines={1}>
                {activeTimetablePhoto.uploaderName}
              </Text>
              <Text style={[styles.metaRole, { color: theme.textMuted }]} numberOfLines={1}>
                {`· ${formatUploaderRoleLabel(activeTimetablePhoto.uploaderRole, activeTimetablePhoto.uploaderSubject)}`}
              </Text>
            </View>
            <Badge
              label={
                activeTimetablePhoto.pending
                  ? 'Đang tải...'
                  : formatShortTime(activeTimetablePhoto.createdAt, nowMs) || 'Đã lưu'
              }
              color={'accentText'}
              soft={'accentSoft'}
            />
          </View>

          {/* Action Bar: Zoom Fullscreen, 1-Tap Bookmark, Open Drive, Delete Timetable Photo */}
          {!activeTimetablePhoto.pending ? (
            <>
              <View style={styles.actionRow}>
                <Button
                  label={'Phóng to'}
                  icon={'expand-outline'}
                  size={'sm'}
                  style={styles.flex}
                  disabled={isDeletingActive}
                  onPress={() => setPreviewItem(activeTimetablePhoto)}
                />

                <Pressable
                  disabled={isDeletingActive}
                  onPress={() => handleToggleSavePhoto(activeTimetablePhoto)}
                  accessibilityRole="button"
                  accessibilityLabel={
                    activeSaved ? 'Bỏ lưu ảnh Thời khóa biểu' : 'Lưu ảnh Thời khóa biểu'
                  }
                  style={({ pressed }) => [
                    styles.savePillBtn,
                    {
                      backgroundColor: activeSaved
                        ? theme.accentSoft
                        : theme.backgroundElement,
                      borderColor: activeSaved ? `${theme.accent}55` : theme.border,
                    },
                    pressed && styles.pressed,
                  ]}>
                  <Ionicons
                    name={activeSaved ? 'bookmark' : 'bookmark-outline'}
                    size={15}
                    color={activeSaved ? theme.accent : theme.textSecondary}
                  />
                  <Text
                    style={[
                      styles.savePillText,
                      { color: activeSaved ? theme.accentText : theme.textSecondary },
                    ]}>
                    {activeSaved ? 'Đã lưu' : 'Lưu'}
                  </Text>
                </Pressable>

                <Pressable
                  disabled={isDeletingActive}
                  onPress={() => openLink(activeTimetablePhoto.driveUrl)}
                  accessibilityRole="button"
                  accessibilityLabel="Mở ảnh Thời khóa biểu trên Google Drive"
                  style={({ pressed }) => [
                    styles.iconPillBtn,
                    { backgroundColor: theme.backgroundElement, borderColor: theme.border },
                    pressed && styles.pressed,
                  ]}>
                  <Ionicons name="open-outline" size={16} color={theme.textSecondary} />
                </Pressable>

                {canDeleteActive ? (
                  isDeletingActive ? (
                    <View style={[styles.deletingPill, { backgroundColor: theme.dangerSoft }]}>
                      <ActivityIndicator size="small" color={theme.danger} />
                      <Text style={[styles.deletingText, { color: theme.danger }]}>Đang xoá...</Text>
                    </View>
                  ) : (
                    <ConfirmActionButton
                      label={'Xoá TKB'}
                      confirmLabel={'Xác nhận?'}
                      size={'md'}
                      onConfirm={() => void handleDeletePhoto(activeTimetablePhoto)}
                      accessibilityLabel={'Xoá sạch ảnh Thời khóa biểu khỏi thư viện và Google Drive'}
                      confirmAccessibilityLabel={
                        'Nhấn lại để xoá sạch ảnh Thời khóa biểu khỏi thư viện và Google Drive'
                      }
                      disabled={isDeletingActive}
                    />
                  )
                ) : null}
              </View>

              {canManageTimetablePhoto ? (
                <DriveUploadButton
                  compact
                  mode="media"
                  multiple={false}
                  accept="image/*"
                  label="Đăng / Đổi ảnh Thời khóa biểu mới"
                  uploaderName={uploaderName}
                  uploaderRole={effectiveUploaderRole}
                  category="timetable"
                  disabled={isDeletingActive}
                  onSelectionStart={handleSelectionStart}
                  onItemUploaded={handleItemUploaded}
                  onItemFailed={handleItemFailed}
                  onUploaded={handleBatchDone}
                />
              ) : null}
            </>
          ) : null}
        </View>
      )}

      {/* Compact Recent Class Photos Strip (each with 1-tap Bookmark — ZERO nested Pressables) */}
      {recentClassPhotos.length > 0 ? (
        <View style={[styles.recentSection, { borderTopColor: theme.border }]}>
          <View style={styles.recentHeader}>
            <View style={styles.recentTitleRow}>
              <Ionicons name="images-outline" size={14.5} color={theme.accent} />
              <Text style={[styles.recentTitle, { color: theme.text }]}>
                {`Ảnh lớp gần đây (${recentClassPhotos.length})`}
              </Text>
            </View>
            <Pressable
              onPress={() => router.push('/gallery' as never)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Xem tất cả ảnh lớp">
              <Text style={[styles.recentSeeAll, { color: theme.accentText }]}>Xem tất cả →</Text>
            </Pressable>
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.recentStrip}>
            {recentClassPhotos.map((photo) => {
              const saved = isSaved('photo', getPhotoSaveRefId(photo));
              return (
                <View
                  key={photo.id}
                  style={[
                    styles.recentCard,
                    { backgroundColor: theme.backgroundElement, borderColor: theme.border },
                  ]}>
                  <Pressable
                    onPress={() => setPreviewItem(photo)}
                    accessibilityRole="button"
                    accessibilityLabel={`Xem ảnh ${photo.caption || photo.fileName}`}
                    style={({ pressed }) => [styles.recentThumbPress, pressed && styles.pressed]}>
                    <DriveImage
                      driveFileId={photo.driveFileId}
                      primaryUri={photo.imageUrl}
                      localUri={photo.localPreviewUri}
                      width={480}
                      contentFit="cover"
                      style={styles.recentThumbImg}
                    />
                    <View pointerEvents="none" style={styles.recentCaptionBar}>
                      <Text style={styles.recentCaptionText} numberOfLines={1}>
                        {photo.caption?.trim() || photo.uploaderName}
                      </Text>
                    </View>
                  </Pressable>

                  <Pressable
                    onPress={() => handleToggleSavePhoto(photo)}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel={
                      saved
                        ? `Bỏ lưu ${photo.caption || photo.fileName}`
                        : `Lưu ${photo.caption || photo.fileName} vào Kho Đã Lưu`
                    }
                    style={({ pressed }) => [
                      styles.recentBookmarkBtn,
                      {
                        backgroundColor: saved
                          ? theme.accent
                          : 'rgba(15, 23, 42, 0.68)',
                      },
                      pressed && styles.pressed,
                    ]}>
                    <Ionicons
                      name={saved ? 'bookmark' : 'bookmark-outline'}
                      size={13.5}
                      color={saved ? theme.accentOnFill : '#FFFFFF'}
                    />
                  </Pressable>
                </View>
              );
            })}
          </ScrollView>
        </View>
      ) : null}

      {/* Fullscreen High-Clarity Photo Viewer Modal (Timetable OR Recent Photo) */}
      <Modal
        visible={modalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setPreviewItem(null)}>
        <View
          style={[
            styles.modalBackdrop,
            { backgroundColor: isDark ? 'rgba(2, 6, 23, 0.94)' : 'rgba(15, 23, 42, 0.88)' },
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
                    {previewIsTkb
                      ? `Thời khóa biểu lớp ${classInfo.name}`
                      : previewItem.caption?.trim() || previewItem.fileName}
                  </Text>
                  <Text style={{ color: theme.textSecondary, fontSize: 12 }} numberOfLines={1}>
                    {`${previewItem.uploaderName} · ${formatUploaderRoleLabel(previewItem.uploaderRole, previewItem.uploaderSubject)}`}
                  </Text>
                </View>

                <Pressable
                  onPress={() => handleToggleSavePhoto(previewItem)}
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
                  accessibilityLabel="Đóng chế độ toàn màn hình"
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
                style={[styles.modalImage, { backgroundColor: boardCanvasBg }]}
              />

              <View style={styles.modalActions}>
                <Button
                  label={'Mở trên Drive'}
                  icon={'open-outline'}
                  size={'sm'}
                  style={styles.flex}
                  disabled={isDeletingPreview}
                  onPress={() => openLink(previewItem.driveUrl)}
                />
                {previewCanDelete ? (
                  isDeletingPreview ? (
                    <View style={[styles.deletingPill, { backgroundColor: theme.dangerSoft }]}>
                      <ActivityIndicator size="small" color={theme.danger} />
                      <Text style={[styles.deletingText, { color: theme.danger }]}>Đang xoá...</Text>
                    </View>
                  ) : (
                    <ConfirmActionButton
                      label={previewIsTkb ? 'Xoá ảnh TKB' : 'Xoá ảnh'}
                      confirmLabel={'Xác nhận xoá?'}
                      size={'md'}
                      onConfirm={() => void handleDeletePhoto(previewItem)}
                      accessibilityLabel={'Xoá sạch ảnh khỏi thư viện và Google Drive'}
                      confirmAccessibilityLabel={
                        'Nhấn lại để xoá sạch ảnh khỏi thư viện và Google Drive'
                      }
                      disabled={isDeletingPreview}
                    />
                  )
                ) : null}
              </View>
            </View>
          ) : null}
        </View>
      </Modal>
    </Card>
  );
});

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  card: { gap: 12, padding: 14 },

  /* Clean Social Header */
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  headerIconWell: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    fontSize: 15.5,
    fontWeight: '800',
    letterSpacing: -0.2,
  },
  headerStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 2,
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  headerSub: {
    fontSize: 12,
    fontWeight: '500',
    flexShrink: 1,
  },
  seeAllPill: {
    paddingHorizontal: 11,
    height: 32,
    borderRadius: Radius.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  seeAllPillText: {
    fontSize: 12,
    fontWeight: '700',
  },

  /* Empty State */
  emptyBoard: {
    minHeight: 300,
    borderRadius: Radius.lg,
    borderWidth: 1.2,
    borderStyle: 'dashed',
    padding: Spacing.four,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.two + 2,
  },
  emptyIconCircle: {
    width: 60,
    height: 60,
    borderRadius: 30,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 2,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '800',
    textAlign: 'center',
  },
  emptySub: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
    maxWidth: 360,
  },
  uploadBtnWrap: {
    width: '100%',
    maxWidth: 340,
    marginTop: Spacing.one,
  },
  readonlyNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 13,
    paddingVertical: 10,
    borderRadius: Radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: 380,
    marginTop: Spacing.one,
  },
  readonlyNoticeText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '600',
  },

  /* Active Timetable Board */
  activeBoardWrap: {
    gap: 10,
  },
  boardFrame: {
    width: '100%',
    height: Platform.OS === 'web' ? 400 : 340,
    borderRadius: Radius.lg,
    borderWidth: 1,
    overflow: 'hidden',
  },
  boardImage: {
    width: '100%',
    height: '100%',
  },
  pendingPill: {
    position: 'absolute',
    top: 12,
    left: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: 'rgba(15, 23, 42, 0.84)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: Radius.pill,
  },
  pendingText: {
    color: '#FFFFFF',
    fontSize: 11.5,
    fontWeight: '800',
  },
  topLeftBadge: {
    position: 'absolute',
    top: 10,
    left: 10,
  },
  newPill: {
    backgroundColor: '#10B981',
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: Radius.pill,
  },
  newPillText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '900',
    letterSpacing: 0.4,
  },
  slotPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(15, 23, 42, 0.76)',
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: Radius.pill,
  },
  slotPillText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  zoomHintPill: {
    position: 'absolute',
    right: 10,
    bottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(15, 23, 42, 0.78)',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: Radius.pill,
  },
  zoomHintText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '800',
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 2,
  },
  metaLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  metaAuthor: {
    fontSize: 13,
    fontWeight: '800',
    flexShrink: 1,
  },
  metaRole: {
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 1,
  },
  actionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
  },
  savePillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    height: 38,
    paddingHorizontal: 12,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  savePillText: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  iconPillBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deletingPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 12,
    minHeight: 38,
    borderRadius: Radius.pill,
  },
  deletingText: {
    fontSize: 12.5,
    fontWeight: '800',
  },

  /* Recent Class Photos Horizontal Strip */
  recentSection: {
    gap: 10,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  recentHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  recentTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  recentTitle: {
    fontSize: 13.5,
    fontWeight: '700',
  },
  recentSeeAll: {
    fontSize: 12,
    fontWeight: '700',
  },
  recentStrip: {
    gap: 9,
    paddingRight: 4,
  },
  recentCard: {
    width: 148,
    height: 112,
    borderRadius: Radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    position: 'relative',
  },
  recentThumbPress: {
    width: '100%',
    height: '100%',
  },
  recentThumbImg: {
    width: '100%',
    height: '100%',
  },
  recentCaptionBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 8,
    paddingVertical: 5,
    backgroundColor: 'rgba(15, 23, 42, 0.64)',
  },
  recentCaptionText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '700',
  },
  recentBookmarkBtn: {
    position: 'absolute',
    top: 6,
    right: 6,
    zIndex: 2,
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },

  /* Fullscreen Modal */
  modalBackdrop: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: Spacing.three,
  },
  modalCard: {
    width: '100%',
    maxWidth: 820,
    borderRadius: Radius.xl,
    borderWidth: 1,
    padding: Spacing.three,
    gap: Spacing.three,
    maxHeight: '92%',
  },
  modalHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  modalTitle: {
    fontSize: 15.5,
    fontWeight: '800',
  },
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
    height: Platform.OS === 'web' ? 520 : 420,
    borderRadius: Radius.lg,
  },
  modalActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.two,
  },
  pressed: { opacity: 0.85, transform: [{ scale: 0.985 }] },
});
