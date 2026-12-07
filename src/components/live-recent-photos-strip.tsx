import Ionicons from '@expo/vector-icons/Ionicons';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { memo, useCallback, useMemo, useRef, useState, type ReactElement } from 'react';
import {
  ActivityIndicator,
  Linking,
  Modal,
  Platform,
  Pressable,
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
import { Radius, Shadow, Spacing } from '@/constants/theme';
import { useBrandGradient, useIsDark, useTheme } from '@/hooks/use-theme';
import { sanitizeHttpUrl } from '@/lib/url-safety';
import { DRIVE_CONFIG, formatUploaderRoleLabel, type DriveUploaderRole } from '@/lib/drive';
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
import { useAuth } from '@/store/auth-store';
import { useClassStore } from '@/store/class-store';

function formatShortTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffMin = Math.floor((Date.now() - ts) / 60_000);
  if (diffMin < 1) return 'Vừa xong';
  if (diffMin < 60) return `${diffMin}p trước`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}g trước`;
  return new Date(ts).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' });
}

function isVeryRecent(iso: string): boolean {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return false;
  return Date.now() - ts < 15 * 60_000;
}

/**
 * Single Large Timetable Photo Board ("Bảng Thời Khóa Biểu Lớp 10T4") mounted on
 * the Overview (Tổng quan) tab.
 *
 * - Strictly 1 timetable image allowed at a time (`multiple={false}`, `accept="image/*"`).
 * - EVERY authenticated class member (Học sinh, Ban cán sự, GV Bộ môn, GVCN) may upload
 *   or replace the timetable photo; the server (`drive-proxy` + Apps Script) atomically
 *   purges older files in `ThoiKhoaBieu_Lop` and stale `[TKB]` rows so 1/1 stays clean.
 * - Photo owner, Ban cán sự (`isOfficer` / `editor`), and GVCN (`isTeacher`) may cleanly
 *   wipe the timetable photo from BOTH Google Drive and Supabase via 2-tap confirmation.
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
  const theme = useTheme();
  const isDark = useIsDark();
  const gradient = useBrandGradient();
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

  const [previewOpen, setPreviewOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const metaSnapshotsRef = useRef<Map<string, SaveDriveMediaMeta>>(new Map());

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

  const handleDeleteTimetablePhoto = useCallback(
    async (item: DriveMediaItem) => {
      if (!canDeleteItem(item) || deletingId) return;
      setDeletingId(item.id);
      try {
        const res = await deleteUploadedFileEverywhere({
          id: item.id,
          driveFileId: item.driveFileId,
          fileUrl: item.driveUrl || item.imageUrl,
          fileName: item.fileName,
          category: 'timetable',
          caption: item.caption,
          isTimetable: true,
          localOnly: item.localOnly,
        });
        if (!res.ok) {
          showToast(
            res.error || 'Không thể xoá ảnh Thời khóa biểu khỏi Google Drive. Vui lòng thử lại.',
            'danger',
          );
          return;
        }
        setPreviewOpen(false);
        showToast(
          res.permanentlyDeleted
            ? 'Đã xoá sạch vĩnh viễn ảnh Thời khóa biểu khỏi thư viện và Google Drive!'
            : res.driveDeleted || res.trashedDrive || res.removedSheetRows > 0
              ? 'Đã xoá sạch ảnh Thời khóa biểu khỏi thư viện và Google Drive!'
              : 'Đã xoá ảnh Thời khóa biểu — Mọi thành viên có thể đăng ảnh mới!',
          'success',
        );
      } catch (err) {
        showToast(
          err instanceof Error ? err.message : 'Lỗi khi xoá ảnh Thời khóa biểu trên Google Drive.',
          'danger',
        );
      } finally {
        setDeletingId(null);
      }
    },
    [canDeleteItem, deletingId, deleteUploadedFileEverywhere, showToast],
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
      Linking.openURL(safe).catch(() => showToast('Không thể mở liên kết ảnh trên Drive', 'warning'));
    },
    [showToast],
  );

  const canDeleteActive = activeTimetablePhoto ? canDeleteItem(activeTimetablePhoto) : false;
  const isDeletingActive = Boolean(
    activeTimetablePhoto && deletingId === activeTimetablePhoto.id,
  );
  const modalVisible =
    previewOpen && Boolean(activeTimetablePhoto && !activeTimetablePhoto.pending);
  const boardCanvasBg = isDark ? '#0B1120' : '#F8FAFC';

  return (
    <Card style={styles.card}>
      {/* Single Timetable Board Hero Header */}
      <LinearGradient
        colors={gradient}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={[styles.banner, Shadow.card, { shadowColor: gradient[0], shadowOpacity: 0.24 }]}>
        <View pointerEvents="none" style={styles.bannerOrbA} />
        <View pointerEvents="none" style={styles.bannerOrbB} />

        <View style={styles.bannerTop}>
          <View style={styles.livePill}>
            <View style={styles.liveDot} />
            <Text style={styles.livePillText}>
              {`BẢNG THỜI KHÓA BIỂU · ${activeTimetablePhoto ? '1/1 ẢNH' : '0/1 ẢNH'}`}
            </Text>
          </View>
          <Pressable
            onPress={() => router.push('/gallery' as never)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Mở Kho ảnh và tài liệu lớp"
            style={({ pressed }) => [styles.seeAllPill, pressed && styles.pressed]}>
            <Text style={styles.seeAllPillText}>Kho lớp →</Text>
          </Pressable>
        </View>

        <View style={styles.bannerBody}>
          <View style={styles.bannerIconWell}>
            <Ionicons name="calendar" size={22} color="#FFFFFF" />
          </View>
          <View style={styles.flex}>
            <Text style={styles.bannerTitle} numberOfLines={1}>
              {`Bảng Thời Khóa Biểu Lớp ${classInfo.name}`}
            </Text>
            <Text style={styles.bannerSub} numberOfLines={2}>
              {activeTimetablePhoto
                ? 'Hiển thị trọn vẹn 1 ảnh TKB rõ nét cho cả lớp — chạm vào ảnh để phóng to hoặc đăng ảnh mới để cập nhật.'
                : 'Mọi thành viên lớp (Học sinh, Ban cán sự, Thầy/Cô) đều có thể đăng 1 ảnh Thời khóa biểu rõ nét để cả lớp cùng xem.'}
            </Text>
          </View>
        </View>
      </LinearGradient>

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
              borderColor: canManageTimetablePhoto ? `${theme.accent}55` : theme.border,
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
              size={34}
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
              ? 'Bất kỳ thành viên nào trong lớp cũng có thể đăng 1 ảnh Thời khóa biểu rõ nét để cả lớp cùng xem ngay tại Tổng quan.'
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
                Chế độ xem chung của lớp · Đăng nhập tài khoản lớp 10T4 để đăng ảnh Thời khóa biểu mới nhất.
              </Text>
            </View>
          )}
        </View>
      ) : (
        <View style={styles.activeBoardWrap}>
          {/* Big Uncropped Timetable Photo Frame */}
          <Pressable
            disabled={Boolean(activeTimetablePhoto.pending) || isDeletingActive}
            onPress={() => setPreviewOpen(true)}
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
                  {isVeryRecent(activeTimetablePhoto.createdAt) ? (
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
                  : formatShortTime(activeTimetablePhoto.createdAt) || 'Đã lưu'
              }
              color={'accentText'}
              soft={'accentSoft'}
            />
          </View>

          {/* Open Timetable Info Notice */}
          <View
            style={[
              styles.lockNotice,
              { backgroundColor: theme.backgroundElement, borderColor: theme.border },
            ]}>
            <Ionicons
              name="people-outline"
              size={14}
              color={theme.accentText}
            />
            <Text style={[styles.lockNoticeText, { color: theme.textSecondary }]}>
              Đang hiển thị 1/1 ảnh Thời khóa biểu cho cả lớp — mọi thành viên đều có thể đăng ảnh mới để cập nhật (ảnh cũ tự động được thay thế gọn gàng).
            </Text>
          </View>

          {/* Action Bar: Zoom Fullscreen, Open Drive, Delete Timetable Photo */}
          {!activeTimetablePhoto.pending ? (
            <>
              <View style={styles.actionRow}>
                <Button
                  label={'Phóng to xem rõ'}
                  icon={'expand-outline'}
                  size={'sm'}
                  style={styles.flex}
                  disabled={isDeletingActive}
                  onPress={() => setPreviewOpen(true)}
                />
                <Button
                  label={'Mở trên Drive'}
                  variant={'soft'}
                  icon={'open-outline'}
                  size={'sm'}
                  disabled={isDeletingActive}
                  onPress={() => openLink(activeTimetablePhoto.driveUrl)}
                />
                {canDeleteActive ? (
                  isDeletingActive ? (
                    <View style={[styles.deletingPill, { backgroundColor: theme.dangerSoft }]}>
                      <ActivityIndicator size="small" color={theme.danger} />
                      <Text style={[styles.deletingText, { color: theme.danger }]}>Đang xoá...</Text>
                    </View>
                  ) : (
                    <ConfirmActionButton
                      label={'Xoá ảnh TKB'}
                      confirmLabel={'Xác nhận xoá?'}
                      size={'md'}
                      onConfirm={() => void handleDeleteTimetablePhoto(activeTimetablePhoto)}
                      accessibilityLabel={'Xoá sạch ảnh Thời khóa biểu khỏi thư viện và Google Drive'}
                      confirmAccessibilityLabel={'Nhấn lại để xoá sạch ảnh Thời khóa biểu khỏi thư viện và Google Drive'}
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

      {/* Fullscreen High-Clarity Timetable Viewer Modal */}
      <Modal
        visible={modalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setPreviewOpen(false)}>
        <View
          style={[
            styles.modalBackdrop,
            { backgroundColor: isDark ? 'rgba(2, 6, 23, 0.94)' : 'rgba(15, 23, 42, 0.88)' },
          ]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setPreviewOpen(false)} />
          {activeTimetablePhoto ? (
            <View style={[styles.modalCard, { backgroundColor: theme.card, borderColor: theme.border }]}>
              <View style={styles.modalHead}>
                <View style={styles.flex}>
                  <Text style={[styles.modalTitle, { color: theme.text }]} numberOfLines={1}>
                    {`Thời khóa biểu lớp ${classInfo.name}`}
                  </Text>
                  <Text style={{ color: theme.textSecondary, fontSize: 12 }}>
                    {`${activeTimetablePhoto.uploaderName} · ${formatUploaderRoleLabel(activeTimetablePhoto.uploaderRole, activeTimetablePhoto.uploaderSubject)}`}
                  </Text>
                </View>
                <Badge
                  label={formatShortTime(activeTimetablePhoto.createdAt) || '1/1 TKB'}
                  color={'accentText'}
                  soft={'accentSoft'}
                />
                <Pressable
                  onPress={() => setPreviewOpen(false)}
                  accessibilityRole="button"
                  accessibilityLabel="Đóng chế độ toàn màn hình"
                  style={[styles.closeCircle, { backgroundColor: theme.backgroundElement }]}>
                  <Ionicons name="close" size={18} color={theme.text} />
                </Pressable>
              </View>

              <DriveImage
                driveFileId={activeTimetablePhoto.driveFileId}
                primaryUri={activeTimetablePhoto.imageUrl}
                localUri={activeTimetablePhoto.localPreviewUri}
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
                  disabled={isDeletingActive}
                  onPress={() => openLink(activeTimetablePhoto.driveUrl)}
                />
                {canDeleteActive ? (
                  isDeletingActive ? (
                    <View style={[styles.deletingPill, { backgroundColor: theme.dangerSoft }]}>
                      <ActivityIndicator size="small" color={theme.danger} />
                      <Text style={[styles.deletingText, { color: theme.danger }]}>Đang xoá...</Text>
                    </View>
                  ) : (
                    <ConfirmActionButton
                      label={'Xoá ảnh TKB'}
                      confirmLabel={'Xác nhận xoá?'}
                      size={'md'}
                      onConfirm={() => void handleDeleteTimetablePhoto(activeTimetablePhoto)}
                      accessibilityLabel={'Xoá sạch ảnh Thời khóa biểu khỏi thư viện và Google Drive'}
                      confirmAccessibilityLabel={'Nhấn lại để xoá sạch ảnh Thời khóa biểu khỏi thư viện và Google Drive'}
                      disabled={isDeletingActive}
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
  flex: { flex: 1 },
  card: { gap: Spacing.two + 4 },
  banner: {
    borderRadius: Radius.lg,
    padding: Spacing.three,
    gap: Spacing.two + 2,
    overflow: 'hidden',
  },
  bannerOrbA: {
    position: 'absolute',
    width: 150,
    height: 150,
    borderRadius: 75,
    top: -60,
    right: -35,
    backgroundColor: 'rgba(255,255,255,0.16)',
  },
  bannerOrbB: {
    position: 'absolute',
    width: 110,
    height: 110,
    borderRadius: 55,
    bottom: -50,
    left: -25,
    backgroundColor: 'rgba(255,255,255,0.1)',
  },
  bannerTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  livePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(255,255,255,0.2)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.34)',
    paddingHorizontal: 9,
    paddingVertical: 3.5,
    borderRadius: Radius.pill,
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    backgroundColor: '#34D399',
  },
  livePillText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '900',
    letterSpacing: 0.5,
  },
  seeAllPill: {
    backgroundColor: 'rgba(0,0,0,0.22)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: Radius.pill,
  },
  seeAllPillText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '800',
  },
  bannerBody: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two + 2,
  },
  bannerIconWell: {
    width: 44,
    height: 44,
    borderRadius: Radius.md,
    backgroundColor: 'rgba(255,255,255,0.22)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.34)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  bannerTitle: {
    color: '#FFFFFF',
    fontSize: 16.5,
    fontWeight: '900',
    letterSpacing: -0.3,
  },
  bannerSub: {
    color: 'rgba(255,255,255,0.9)',
    fontSize: 12,
    lineHeight: 17,
    marginTop: 2,
  },
  emptyBoard: {
    minHeight: 340,
    borderRadius: Radius.xl,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    padding: Spacing.four,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.two + 2,
  },
  emptyIconCircle: {
    width: 68,
    height: 68,
    borderRadius: 34,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  emptyTitle: {
    fontSize: 16.5,
    fontWeight: '900',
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
    marginTop: Spacing.two,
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
  activeBoardWrap: {
    gap: Spacing.two + 2,
  },
  boardFrame: {
    width: '100%',
    height: Platform.OS === 'web' ? 420 : 360,
    borderRadius: Radius.xl,
    borderWidth: 1.5,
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
  lockNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: Radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  lockNoticeText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '600',
  },
  actionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: Spacing.two,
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
    gap: Spacing.two,
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: '900',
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
    height: Platform.OS === 'web' ? 540 : 440,
    borderRadius: Radius.lg,
  },
  modalActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  pressed: { opacity: 0.88, transform: [{ scale: 0.99 }] },
});
