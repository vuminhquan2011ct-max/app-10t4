import Ionicons from '@expo/vector-icons/Ionicons';
import { Image } from 'expo-image';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Linking,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/ui/avatar';
import { useToast } from '@/components/ui/toast';
import { Radius, Spacing } from '@/constants/theme';
import { useIsDark, useTheme } from '@/hooks/use-theme';
import {
  buildDriveFallbackThumbnailUrl,
  buildDriveThumbnailUrl,
  buildDriveViewUrl,
  extractDriveFileId,
} from '@/lib/drive';
import { sanitizeHttpUrl } from '@/lib/url-safety';
import { useSaved } from '@/store/saved-store';

export type LightboxPhotoItem = {
  id: string;
  title?: string;
  caption?: string;
  imageUrl: string;
  driveUrl?: string | null;
  driveFileId?: string | null;
  author?: string;
  dateLabel?: string;
  route?: string;
  routeParams?: Record<string, string>;
};

export type SocialPhotoLightboxProps = {
  photo: LightboxPhotoItem | null;
  visible: boolean;
  onClose: () => void;
};

/**
 * Full-screen dark-backdrop Social Photo Lightbox modal with `sanitizeHttpUrl`
 * validation, high-resolution Google Drive CDN fallback, 1-tap Bookmark/Save
 * into `useSaved()`, and validated external Drive opening.
 */
export const SocialPhotoLightbox = memo(function SocialPhotoLightbox({
  photo,
  visible,
  onClose,
}: SocialPhotoLightboxProps) {
  const theme = useTheme();
  const isDark = useIsDark();
  const insets = useSafeAreaInsets();
  const { showToast } = useToast();
  const { isSaved, toggleSaved } = useSaved();

  useEffect(() => {
    if (!visible || Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visible, onClose]);

  const resolvedMedia = useMemo(() => {
    if (!photo) {
      return {
        candidates: [] as string[],
        safeDriveUrl: undefined as string | undefined,
        primarySafeUrl: undefined as string | undefined,
      };
    }

    const safeInputImage = sanitizeHttpUrl(photo.imageUrl);
    const safeInputDrive = sanitizeHttpUrl(photo.driveUrl);
    const driveId =
      photo.driveFileId?.trim() ||
      (safeInputDrive ? extractDriveFileId(safeInputDrive) : null) ||
      (safeInputImage ? extractDriveFileId(safeInputImage) : null) ||
      '';

    const cdnPrimary = driveId ? sanitizeHttpUrl(buildDriveThumbnailUrl(driveId, 1600)) : undefined;
    const cdnFallback = driveId
      ? sanitizeHttpUrl(buildDriveFallbackThumbnailUrl(driveId, 1600))
      : undefined;

    const candidates: string[] = [];
    for (const candidate of [cdnPrimary, safeInputImage, cdnFallback]) {
      if (candidate && !candidates.includes(candidate)) {
        candidates.push(candidate);
      }
    }

    const safeDriveUrl =
      safeInputDrive ??
      (driveId ? sanitizeHttpUrl(buildDriveViewUrl(driveId)) : undefined) ??
      safeInputImage;

    return {
      candidates,
      safeDriveUrl,
      primarySafeUrl: candidates[0] ?? safeInputImage,
    };
  }, [photo]);

  const sourceKey = `${photo?.id ?? ''}|${resolvedMedia.candidates.join('|')}`;
  const [attempt, setAttempt] = useState({ key: sourceKey, index: 0 });
  const activeIdx = attempt.key === sourceKey ? attempt.index : 0;
  const activeImageUrl =
    resolvedMedia.candidates.length > 0
      ? resolvedMedia.candidates[Math.min(activeIdx, resolvedMedia.candidates.length - 1)]
      : undefined;

  const saved = photo ? isSaved('photo', photo.id) : false;

  const handleToggleSave = useCallback(() => {
    if (!photo) return;
    const label = photo.title?.trim() || photo.caption?.trim() || 'Ảnh lớp 10T4';
    const nextSaved = toggleSaved({
      kind: 'photo',
      refId: photo.id,
      title: label,
      subtitle: photo.author ? `Đăng bởi ${photo.author}` : 'Ảnh đính kèm bài viết',
      preview: photo.caption?.trim() || undefined,
      imageUrl: resolvedMedia.primarySafeUrl,
      url: resolvedMedia.safeDriveUrl,
      author: photo.author,
      route: photo.route || '/gallery',
      routeParams: photo.routeParams,
      tag: 'media',
    });
    showToast(
      nextSaved ? 'Đã lưu ảnh vào Kho Lưu Trữ!' : 'Đã bỏ lưu ảnh khỏi Kho Lưu Trữ',
      nextSaved ? 'success' : 'info',
    );
  }, [photo, resolvedMedia.primarySafeUrl, resolvedMedia.safeDriveUrl, toggleSaved, showToast]);

  const handleOpenDrive = useCallback(() => {
    const targetUrl = sanitizeHttpUrl(resolvedMedia.safeDriveUrl);
    if (!targetUrl) {
      showToast('Liên kết Google Drive không hợp lệ hoặc không an toàn', 'warning');
      return;
    }
    Linking.openURL(targetUrl).catch(() => {
      showToast('Không thể mở liên kết ảnh trên Drive', 'warning');
    });
  }, [resolvedMedia.safeDriveUrl, showToast]);

  if (!visible || !photo) return null;

  const authorLabel = photo.author?.trim() || 'Thành viên 10T4';
  const captionText = photo.caption?.trim() || photo.title?.trim() || 'Ảnh đính kèm lớp 10T4';
  const glassSurface = isDark ? 'rgba(19, 23, 32, 0.84)' : 'rgba(15, 23, 42, 0.78)';
  const glassBorder = 'rgba(255, 255, 255, 0.16)';

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View
        style={[
          styles.backdrop,
          { backgroundColor: isDark ? 'rgba(4, 7, 15, 0.96)' : 'rgba(9, 13, 24, 0.94)' },
        ]}>
        {/* Sibling backdrop dismiss target (zero nested Pressables) */}
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Đóng chế độ xem ảnh"
        />

        {/* Top Header Bar */}
        <View
          style={[
            styles.topBar,
            {
              paddingTop: Math.max(insets.top + 10, 16),
              backgroundColor: glassSurface,
              borderBottomColor: glassBorder,
            },
            Platform.OS === 'web' &&
              ({ backdropFilter: 'blur(14px)', WebkitBackdropFilter: 'blur(14px)' } as object),
          ]}>
          <View style={styles.authorWrap}>
            <Avatar name={authorLabel} size={34} ring />
            <View style={styles.authorMeta}>
              <Text style={styles.authorName} numberOfLines={1}>
                {authorLabel}
              </Text>
              {photo.dateLabel ? (
                <Text style={styles.dateText} numberOfLines={1}>
                  {photo.dateLabel}
                </Text>
              ) : null}
            </View>
          </View>

          <Pressable
            onPress={onClose}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="Đóng xem ảnh"
            style={({ pressed }) => [
              styles.closeBtn,
              { borderColor: glassBorder },
              pressed && styles.pressed,
            ]}>
            <Ionicons name="close" size={20} color="#FFFFFF" />
          </Pressable>
        </View>

        {/* Centered Crisp Image Stage */}
        <View style={styles.stage} pointerEvents="box-none">
          {activeImageUrl ? (
            <Image
              source={{ uri: activeImageUrl }}
              contentFit="contain"
              cachePolicy="memory-disk"
              transition={140}
              onError={() => {
                setAttempt((prev) => {
                  const current = prev.key === sourceKey ? prev.index : 0;
                  const maxIdx = Math.max(0, resolvedMedia.candidates.length - 1);
                  return current < maxIdx
                    ? { key: sourceKey, index: current + 1 }
                    : prev.key === sourceKey
                      ? prev
                      : { key: sourceKey, index: maxIdx };
                });
              }}
              style={styles.previewImage}
            />
          ) : (
            <View style={[styles.fallbackBox, { borderColor: glassBorder, backgroundColor: glassSurface }]}>
              <Ionicons name="image-outline" size={38} color="rgba(255,255,255,0.65)" />
              <Text style={styles.fallbackText}>Không thể tải xem trước ảnh này</Text>
            </View>
          )}
        </View>

        {/* Bottom Glass Caption & Actions Bar */}
        <View
          style={[
            styles.bottomBar,
            {
              paddingBottom: Math.max(insets.bottom + 14, 18),
              backgroundColor: glassSurface,
              borderTopColor: glassBorder,
            },
            Platform.OS === 'web' &&
              ({ backdropFilter: 'blur(16px)', WebkitBackdropFilter: 'blur(16px)' } as object),
          ]}>
          <View style={styles.bottomInner}>
            <Text style={styles.caption} numberOfLines={3}>
              {captionText}
            </Text>

            <View style={styles.actionsRow}>
              <Pressable
                onPress={handleToggleSave}
                accessibilityRole="button"
                accessibilityLabel={saved ? 'Bỏ lưu ảnh' : 'Lưu ảnh vào Kho Lưu Trữ'}
                style={({ pressed }) => [
                  styles.actionBtn,
                  saved
                    ? { backgroundColor: theme.accent, borderColor: theme.accent }
                    : { backgroundColor: 'rgba(255,255,255,0.12)', borderColor: glassBorder },
                  pressed && styles.pressed,
                ]}>
                <Ionicons
                  name={saved ? 'bookmark' : 'bookmark-outline'}
                  size={16}
                  color={saved ? theme.accentOnFill : '#FFFFFF'}
                />
                <Text
                  style={[
                    styles.actionText,
                    { color: saved ? theme.accentOnFill : '#FFFFFF' },
                  ]}>
                  {saved ? 'Đã lưu' : 'Lưu ảnh'}
                </Text>
              </Pressable>

              {resolvedMedia.safeDriveUrl ? (
                <Pressable
                  onPress={handleOpenDrive}
                  accessibilityRole="button"
                  accessibilityLabel="Mở ảnh trên Google Drive"
                  style={({ pressed }) => [
                    styles.actionBtn,
                    { backgroundColor: 'rgba(255,255,255,0.12)', borderColor: glassBorder },
                    pressed && styles.pressed,
                  ]}>
                  <Ionicons name="open-outline" size={16} color="#FFFFFF" />
                  <Text style={styles.actionText}>Mở Drive</Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        </View>
      </View>
    </Modal>
  );
});

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'space-between',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two + 4,
    paddingHorizontal: Spacing.three,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    zIndex: 2,
  },
  authorWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
    minWidth: 0,
  },
  authorMeta: {
    flex: 1,
    minWidth: 0,
  },
  authorName: {
    color: '#FFFFFF',
    fontSize: 14.5,
    fontWeight: '800',
    letterSpacing: -0.2,
  },
  dateText: {
    color: 'rgba(255, 255, 255, 0.72)',
    fontSize: 11.5,
    fontWeight: '600',
    marginTop: 1,
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stage: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.two + 4,
    paddingVertical: Spacing.three,
  },
  previewImage: {
    width: '100%',
    height: '100%',
    maxWidth: 960,
    borderRadius: Radius.sm,
  },
  fallbackBox: {
    paddingHorizontal: 28,
    paddingVertical: 24,
    borderRadius: Radius.lg,
    borderWidth: 1,
    alignItems: 'center',
    gap: 10,
  },
  fallbackText: {
    color: 'rgba(255, 255, 255, 0.8)',
    fontSize: 13.5,
    fontWeight: '700',
  },
  bottomBar: {
    paddingHorizontal: Spacing.three,
    paddingTop: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    zIndex: 2,
  },
  bottomInner: {
    width: '100%',
    maxWidth: 680,
    gap: 12,
  },
  caption: {
    color: '#FFFFFF',
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '600',
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  actionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  actionText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '800',
  },
  pressed: {
    opacity: 0.78,
    transform: [{ scale: 0.97 }],
  },
});
