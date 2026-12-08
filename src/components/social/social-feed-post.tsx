import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { memo, useCallback } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { LightboxPhotoItem } from '@/components/social/social-photo-lightbox';
import { Avatar } from '@/components/ui/avatar';
import { Card } from '@/components/ui/card';
import { DriveAttachmentList, DriveImage } from '@/components/ui/drive-attachment-list';
import { useToast } from '@/components/ui/toast';
import { ENTRY_KINDS, formatSignedPoints } from '@/constants/entry-meta';
import { Radius } from '@/constants/theme';
import { ANNOUNCEMENT_TAGS, KUDOS_STICKERS } from '@/constants/utilities-meta';
import { useTheme } from '@/hooks/use-theme';
import { relativeDay } from '@/lib/date';
import {
  DRIVE_CONFIG,
  buildDriveThumbnailUrl,
  buildDriveViewUrl,
  extractDriveFileId,
  formatBytes,
} from '@/lib/drive';
import { shareOrCopyText } from '@/lib/export';
import { sanitizeHttpUrl } from '@/lib/url-safety';
import { useSaved, type SavedItemKind } from '@/store/saved-store';
import type {
  Announcement,
  DriveAttachment,
  Entry,
  KudosItem,
  Poll,
  Student,
} from '@/types/models';

export type SocialFeedFilter =
  | 'all'
  | 'pinned'
  | 'announcement'
  | 'kudos'
  | 'entry'
  | 'poll'
  | 'saved';

export type SocialFeedItem =
  | { kind: 'announcement'; id: string; sortTs: number; pinned?: boolean; data: Announcement }
  | { kind: 'poll'; id: string; sortTs: number; data: Poll }
  | { kind: 'kudos'; id: string; sortTs: number; data: KudosItem }
  | { kind: 'entry'; id: string; sortTs: number; data: Entry };

function parseIsoMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const ts = Date.parse(iso);
  return Number.isFinite(ts) ? ts : 0;
}

/** Pure relative timestamp formatter taking an explicit reference `nowMs` for React 19 purity. */
export function formatSocialTime(iso: string | null | undefined, nowMs: number): string {
  const ts = parseIsoMs(iso);
  if (!ts) return 'Gần đây';
  const diffMin = Math.floor((nowMs - ts) / 60_000);
  if (diffMin < 1) return 'Vừa xong';
  if (diffMin < 60) return `${diffMin} phút`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} giờ`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay === 1) return 'Hôm qua';
  if (diffDay < 7) return `${diffDay} ngày`;
  const date = new Date(ts);
  const dd = date.getDate() < 10 ? `0${date.getDate()}` : String(date.getDate());
  const mm = date.getMonth() + 1 < 10 ? `0${date.getMonth() + 1}` : String(date.getMonth() + 1);
  return `${dd}/${mm}`;
}

export function buildUnifiedSocialFeed(params: {
  announcements: Announcement[];
  polls: Poll[];
  kudos: KudosItem[];
  entries: Entry[];
  filter: SocialFeedFilter;
  isSaved?: (kind: SavedItemKind, refId: string) => boolean;
}): SocialFeedItem[] {
  const { announcements, polls, kudos, entries, filter, isSaved } = params;
  const list: SocialFeedItem[] = [];

  if (filter === 'saved') {
    if (!isSaved) return [];

    for (const ann of announcements) {
      if (isSaved('announcement', ann.id)) {
        list.push({
          kind: 'announcement',
          id: `ann:${ann.id}`,
          sortTs: parseIsoMs(ann.createdAt),
          pinned: ann.pinned,
          data: ann,
        });
      }
    }
    for (const poll of polls) {
      if (isSaved('poll', poll.id)) {
        list.push({
          kind: 'poll',
          id: `poll:${poll.id}`,
          sortTs: parseIsoMs(poll.createdAt),
          data: poll,
        });
      }
    }
    for (const item of kudos) {
      if (isSaved('kudos', item.id)) {
        list.push({
          kind: 'kudos',
          id: `kudos:${item.id}`,
          sortTs: parseIsoMs(item.createdAt),
          data: item,
        });
      }
    }
    for (const entry of entries) {
      if (entry.status === 'approved' && isSaved('entry', entry.id)) {
        list.push({
          kind: 'entry',
          id: `entry:${entry.id}`,
          sortTs: parseIsoMs(entry.createdAt) || parseIsoMs(entry.date),
          data: entry,
        });
      }
    }

    return list.sort((a, b) => b.sortTs - a.sortTs);
  }

  if (filter === 'pinned') {
    for (const ann of announcements) {
      if (!ann.pinned) continue;
      list.push({
        kind: 'announcement',
        id: `ann:${ann.id}`,
        sortTs: parseIsoMs(ann.createdAt),
        pinned: true,
        data: ann,
      });
    }
    return list.sort((a, b) => b.sortTs - a.sortTs);
  }

  if (filter === 'all' || filter === 'announcement') {
    const cap = filter === 'announcement' ? 24 : 14;
    for (const ann of announcements.slice(0, cap)) {
      list.push({
        kind: 'announcement',
        id: `ann:${ann.id}`,
        sortTs: parseIsoMs(ann.createdAt),
        pinned: ann.pinned,
        data: ann,
      });
    }
  }

  if (filter === 'all' || filter === 'poll') {
    const sourcePolls =
      filter === 'poll'
        ? [...polls.filter((p) => !p.closed), ...polls.filter((p) => p.closed)].slice(0, 12)
        : polls.filter((p) => !p.closed).slice(0, 3);
    for (const poll of sourcePolls) {
      list.push({
        kind: 'poll',
        id: `poll:${poll.id}`,
        sortTs: parseIsoMs(poll.createdAt),
        data: poll,
      });
    }
  }

  if (filter === 'all' || filter === 'kudos') {
    const cap = filter === 'kudos' ? 18 : 10;
    for (const item of kudos.slice(0, cap)) {
      list.push({
        kind: 'kudos',
        id: `kudos:${item.id}`,
        sortTs: parseIsoMs(item.createdAt),
        data: item,
      });
    }
  }

  if (filter === 'all' || filter === 'entry') {
    const cap = filter === 'entry' ? 24 : 14;
    const approvedEntries = entries.filter((e) => e.status === 'approved').slice(0, cap);
    for (const entry of approvedEntries) {
      list.push({
        kind: 'entry',
        id: `entry:${entry.id}`,
        sortTs: parseIsoMs(entry.createdAt) || parseIsoMs(entry.date),
        data: entry,
      });
    }
  }

  return list.sort((a, b) => {
    const aPinned = a.kind === 'announcement' && a.pinned ? 1 : 0;
    const bPinned = b.kind === 'announcement' && b.pinned ? 1 : 0;
    if (aPinned !== bPinned) return bPinned - aPinned;
    return b.sortTs - a.sortTs;
  });
}

type SocialFeedPostProps = {
  item: SocialFeedItem;
  nowMs: number;
  voterKey: string;
  canViewAll: boolean;
  currentStudentId: string | null;
  bookmarked?: boolean;
  getStudent: (id: string) => Student | undefined;
  studentNameById: Record<string, string>;
  onLikeAnnouncement: (id: string) => void;
  onAcknowledgeAnnouncement: (id: string) => void;
  onClapKudos: (id: string) => void;
  onVotePoll: (pollId: string, optionId: string) => void;
  onOpenPhoto?: (photo: LightboxPhotoItem) => void;
};

function authorRoleBadgeLabel(ann: Announcement): string {
  if (ann.authorRole === 'teacher') return 'GVCN';
  if (ann.authorRole === 'subject_teacher') {
    return ann.subject ? `GV ${ann.subject}` : 'GV Bộ môn';
  }
  if (ann.authorPosition?.trim()) return ann.authorPosition.trim();
  if (ann.authorRole === 'editor' || ann.authorRole === 'officer') return 'Ban cán sự';
  return 'Thông báo';
}

function isVerifiedAnnouncementAuthor(ann: Announcement): boolean {
  return Boolean(
    ann.authorRole === 'teacher' ||
      ann.authorRole === 'subject_teacher' ||
      ann.authorRole === 'editor' ||
      ann.authorRole === 'officer' ||
      ann.authorPosition?.trim(),
  );
}

function buildLightboxItemFromAttachment(
  photo: DriveAttachment,
  ann: Announcement,
  nowMs: number,
): LightboxPhotoItem | null {
  const safeThumb = sanitizeHttpUrl(photo.thumbnailUrl);
  const safeUrl = sanitizeHttpUrl(photo.url);
  if (!safeThumb && !safeUrl) return null;

  const driveId =
    (safeUrl ? extractDriveFileId(safeUrl) : null) ||
    (safeThumb ? extractDriveFileId(safeThumb) : null) ||
    (/^[a-zA-Z0-9_-]{18,}$/.test(photo.id) ? photo.id : null);
  const safeCdn = driveId ? sanitizeHttpUrl(buildDriveThumbnailUrl(driveId, 1600)) : undefined;
  const imageUrl = safeCdn ?? safeThumb ?? safeUrl;
  if (!imageUrl) return null;

  const driveUrl = safeUrl ?? (driveId ? sanitizeHttpUrl(buildDriveViewUrl(driveId)) : undefined);
  return {
    id: driveId || photo.id,
    title: ann.title,
    caption: photo.name?.trim() ? `${ann.title} · ${photo.name.trim()}` : ann.title,
    imageUrl,
    driveUrl,
    driveFileId: driveId || null,
    author: ann.author || 'Giáo viên chủ nhiệm',
    dateLabel: formatSocialTime(ann.createdAt, nowMs),
    route: '/announcements',
  };
}

/**
 * Flagship modern Social Network post card (Facebook / X / Bluesky-grade) for the
 * unified Home stream: 42px avatar, bold name + verified badge for GVCN/Ban cán sự,
 * spacious copy, rounded media previews opening Lightbox, reaction summary row,
 * and a clean full-width hairline-separated 4-column Social Action Bar.
 * Strictly sibling Pressables everywhere (zero nested Pressables).
 */
export const SocialFeedPost = memo(function SocialFeedPost({
  item,
  nowMs,
  voterKey,
  canViewAll,
  currentStudentId,
  bookmarked,
  getStudent,
  studentNameById,
  onLikeAnnouncement,
  onAcknowledgeAnnouncement,
  onClapKudos,
  onVotePoll,
  onOpenPhoto,
}: SocialFeedPostProps) {
  const theme = useTheme();
  const { showToast } = useToast();
  const { isSaved, toggleSaved } = useSaved();

  const handleShareText = useCallback(
    async (text: string, title: string) => {
      const res = await shareOrCopyText(text, title);
      if (res === 'copied') {
        showToast('Đã sao chép nội dung bài viết!', 'info');
      } else if (res === 'shared') {
        showToast('Đã mở chia sẻ bài viết!', 'info');
      } else {
        showToast('Không thể sao chép nội dung lúc này', 'warning');
      }
    },
    [showToast],
  );

  if (item.kind === 'announcement') {
    const ann = item.data;
    const tagMeta = ANNOUNCEMENT_TAGS[ann.tag] ?? ANNOUNCEMENT_TAGS.reminder;
    const roleLabel = authorRoleBadgeLabel(ann);
    const verified = isVerifiedAnnouncementAuthor(ann);
    const ackList = ann.acknowledgedBy ?? [];
    const isAcked = Boolean(voterKey && ackList.includes(voterKey));
    const replyCount = ann.replies?.length ?? 0;
    const saved = bookmarked ?? isSaved('announcement', ann.id);

    const allAttachments = ann.attachments ?? [];
    const photoAttachments = allAttachments.filter((a) => a.kind === 'photo');
    const otherAttachments = allAttachments.filter((a) => a.kind !== 'photo');
    const visiblePhotos = photoAttachments.slice(0, 4);
    const extraPhotoCount = Math.max(0, photoAttachments.length - 4);
    const firstPhoto = photoAttachments[0];
    const firstPhotoDriveId = firstPhoto
      ? extractDriveFileId(firstPhoto.url) || extractDriveFileId(firstPhoto.thumbnailUrl ?? '')
      : null;
    const firstSafeImageUrl = firstPhoto
      ? sanitizeHttpUrl(firstPhoto.thumbnailUrl) ??
        (firstPhotoDriveId
          ? sanitizeHttpUrl(buildDriveThumbnailUrl(firstPhotoDriveId, 800))
          : undefined) ??
        sanitizeHttpUrl(firstPhoto.url)
      : undefined;
    const firstSafeAttachmentUrl = sanitizeHttpUrl(allAttachments[0]?.url);

    const handleToggleSaveAnn = () => {
      const nextSaved = toggleSaved({
        kind: 'announcement',
        refId: ann.id,
        title: ann.title,
        subtitle: `${roleLabel} · ${tagMeta.label}`,
        preview: ann.content?.trim() || undefined,
        imageUrl: firstSafeImageUrl,
        url: firstSafeAttachmentUrl,
        author: ann.author || 'Giáo viên chủ nhiệm',
        route: '/announcements',
        tag: ann.tag === 'exam' ? 'exam' : 'important',
      });
      showToast(
        nextSaved ? 'Đã lưu thông báo vào Kho Lưu Trữ!' : 'Đã bỏ lưu thông báo',
        nextSaved ? 'success' : 'info',
      );
    };

    const sharePayload = [
      `📢 ${ann.title}`,
      ann.content?.trim() || null,
      `— ${ann.author || 'GVCN'} (${roleLabel})`,
    ]
      .filter(Boolean)
      .join('\n');

    return (
      <Card style={styles.postCard}>
        <Pressable
          onPress={() => router.push('/announcements' as never)}
          style={({ pressed }) => [styles.postInner, pressed && styles.pressedSoft]}>
          <View style={styles.headerRow}>
            <Avatar name={ann.author || 'GVCN'} size={42} />
            <View style={styles.headerMeta}>
              <View style={styles.nameLine}>
                <Text style={[styles.authorName, { color: theme.text }]} numberOfLines={1}>
                  {ann.author || 'Giáo viên chủ nhiệm'}
                </Text>
                {verified ? (
                  <Ionicons name="checkmark-circle" size={15} color={theme.accent} />
                ) : null}
                <View style={[styles.rolePill, { backgroundColor: theme.accentSoft }]}>
                  <Text
                    style={[styles.rolePillText, { color: theme.accentText }]}
                    numberOfLines={1}>
                    {roleLabel}
                  </Text>
                </View>
                {ann.pinned ? (
                  <View style={[styles.pinBadge, { backgroundColor: theme.accentSoft }]}>
                    <Ionicons name="pin" size={11} color={theme.accent} />
                  </View>
                ) : null}
              </View>
              <View style={styles.subLine}>
                <Text style={[styles.timeText, { color: theme.textMuted }]}>
                  {formatSocialTime(ann.createdAt, nowMs)}
                </Text>
                <Text style={[styles.dotSep, { color: theme.textMuted }]}>·</Text>
                <View style={[styles.tagChip, { backgroundColor: theme[tagMeta.soft] }]}>
                  <Ionicons name={tagMeta.icon} size={11} color={theme[tagMeta.color]} />
                  <Text style={[styles.tagChipText, { color: theme[tagMeta.color] }]}>
                    {tagMeta.label}
                  </Text>
                </View>
                {ann.eventDate ? (
                  <>
                    <Text style={[styles.dotSep, { color: theme.textMuted }]}>·</Text>
                    <Text style={[styles.eventMeta, { color: theme.accentText }]}>
                      {relativeDay(ann.eventDate)}
                    </Text>
                  </>
                ) : null}
              </View>
            </View>
          </View>

          <View style={styles.bodyBlock}>
            <Text style={[styles.postTitle, { color: theme.text }]}>{ann.title}</Text>
            {ann.content?.trim() ? (
              <Text style={[styles.postBody, { color: theme.textSecondary }]} numberOfLines={5}>
                {ann.content}
              </Text>
            ) : null}
          </View>
        </Pressable>

        {/* Edge-to-Edge Rounded Media Preview Thumbnails -> opens SocialPhotoLightbox */}
        {visiblePhotos.length > 0 ? (
          <View style={styles.photoGrid}>
            {visiblePhotos.map((photo, idx) => {
              const safeUrl = sanitizeHttpUrl(photo.url);
              const safeThumb = sanitizeHttpUrl(photo.thumbnailUrl);
              const safePreview = safeThumb ?? safeUrl;
              const driveId =
                (safeUrl ? extractDriveFileId(safeUrl) : null) ||
                (safeThumb ? extractDriveFileId(safeThumb) : null) ||
                null;
              const lightboxItem = buildLightboxItemFromAttachment(photo, ann, nowMs);
              const isLastWithMore = idx === visiblePhotos.length - 1 && extraPhotoCount > 0;

              return (
                <Pressable
                  key={photo.id}
                  disabled={!lightboxItem}
                  onPress={() => {
                    if (lightboxItem) {
                      onOpenPhoto?.(lightboxItem);
                    }
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`Xem lớn ảnh ${photo.name || ann.title}`}
                  style={({ pressed }) => [
                    styles.photoTile,
                    visiblePhotos.length === 1 && styles.photoTileSingle,
                    { backgroundColor: theme.backgroundElement, borderColor: theme.border },
                    pressed && styles.pressedSoft,
                  ]}>
                  {safePreview || driveId ? (
                    <DriveImage
                      driveFileId={driveId}
                      primaryUri={safePreview}
                      width={visiblePhotos.length === 1 ? 1000 : 600}
                      contentFit="cover"
                      style={styles.photoImg}
                    />
                  ) : null}

                  <View pointerEvents="none" style={styles.photoPillLeft}>
                    <Ionicons name="cloud-done" size={10} color="#FFFFFF" />
                    <Text style={styles.photoPillText} numberOfLines={1}>
                      {photo.sizeBytes ? formatBytes(photo.sizeBytes) : DRIVE_CONFIG.folderName}
                    </Text>
                  </View>

                  <View pointerEvents="none" style={styles.photoExpandBadge}>
                    <Ionicons name="expand-outline" size={12} color="#FFFFFF" />
                  </View>

                  {isLastWithMore ? (
                    <View
                      pointerEvents="none"
                      style={[StyleSheet.absoluteFill, styles.morePhotosOverlay]}>
                      <Text style={styles.morePhotosText}>{`+${extraPhotoCount}`}</Text>
                    </View>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {otherAttachments.length > 0 ? (
          <View style={styles.attachmentsWrap}>
            <DriveAttachmentList attachments={otherAttachments} />
          </View>
        ) : null}

        {/* Reaction Summary + 1-Tap Read-Receipt Strip */}
        <View style={styles.summaryRow}>
          <View style={styles.summaryLeft}>
            {ann.likes > 0 ? (
              <View style={styles.reactionCountWrap}>
                <View style={[styles.reactionDot, { backgroundColor: theme.danger }]}>
                  <Ionicons name="heart" size={10} color="#FFFFFF" />
                </View>
                <Text style={[styles.summaryText, { color: theme.textSecondary }]}>
                  {`${ann.likes} lượt thích`}
                </Text>
              </View>
            ) : null}
            {replyCount > 0 ? (
              <Text style={[styles.summaryText, { color: theme.textMuted }]}>
                {`${replyCount} bình luận`}
              </Text>
            ) : null}
          </View>

          <Pressable
            onPress={() => onAcknowledgeAnnouncement(ann.id)}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityLabel="Xác nhận đã xem thông báo"
            style={({ pressed }) => [
              styles.ackChip,
              {
                backgroundColor: isAcked ? theme.accentSoft : theme.backgroundElement,
                borderColor: isAcked ? theme.accent : theme.border,
              },
              pressed && styles.pressed,
            ]}>
            <Ionicons
              name={isAcked ? 'checkmark-done' : 'checkmark-done-outline'}
              size={13}
              color={isAcked ? theme.accent : theme.textMuted}
            />
            <Text
              style={[
                styles.ackChipText,
                { color: isAcked ? theme.accentText : theme.textSecondary },
              ]}
              numberOfLines={1}>
              {ackList.length > 0 ? `Đã xem (${ackList.length})` : 'Xác nhận đã xem'}
            </Text>
          </Pressable>
        </View>

        {/* Full-Width 4-Column Social Action Bar */}
        <View style={[styles.actionBar, { borderTopColor: theme.border }]}>
          <Pressable
            onPress={() => onLikeAnnouncement(ann.id)}
            accessibilityRole="button"
            accessibilityLabel="Thích thông báo"
            style={({ pressed }) => [
              styles.actionCol,
              pressed && { backgroundColor: theme.backgroundElement },
            ]}>
            <Ionicons
              name={ann.likes > 0 ? 'heart' : 'heart-outline'}
              size={17}
              color={ann.likes > 0 ? theme.danger : theme.textSecondary}
            />
            <Text
              style={[
                styles.actionText,
                { color: ann.likes > 0 ? theme.danger : theme.textSecondary },
              ]}
              numberOfLines={1}>
              Thích
            </Text>
          </Pressable>

          <Pressable
            onPress={() => router.push('/announcements' as never)}
            accessibilityRole="button"
            accessibilityLabel="Bình luận thông báo"
            style={({ pressed }) => [
              styles.actionCol,
              pressed && { backgroundColor: theme.backgroundElement },
            ]}>
            <Ionicons name="chatbubble-outline" size={16} color={theme.textSecondary} />
            <Text style={[styles.actionText, { color: theme.textSecondary }]} numberOfLines={1}>
              Bình luận
            </Text>
          </Pressable>

          <Pressable
            onPress={handleToggleSaveAnn}
            accessibilityRole="button"
            accessibilityLabel={saved ? 'Bỏ lưu thông báo' : 'Lưu thông báo'}
            style={({ pressed }) => [
              styles.actionCol,
              pressed && { backgroundColor: theme.backgroundElement },
            ]}>
            <Ionicons
              name={saved ? 'bookmark' : 'bookmark-outline'}
              size={16}
              color={saved ? theme.accent : theme.textSecondary}
            />
            <Text
              style={[styles.actionText, { color: saved ? theme.accentText : theme.textSecondary }]}
              numberOfLines={1}>
              {saved ? 'Đã lưu' : 'Lưu'}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => void handleShareText(sharePayload, ann.title)}
            accessibilityRole="button"
            accessibilityLabel="Chia sẻ thông báo"
            style={({ pressed }) => [
              styles.actionCol,
              pressed && { backgroundColor: theme.backgroundElement },
            ]}>
            <Ionicons name="share-social-outline" size={16} color={theme.textSecondary} />
            <Text style={[styles.actionText, { color: theme.textSecondary }]} numberOfLines={1}>
              Chia sẻ
            </Text>
          </Pressable>
        </View>
      </Card>
    );
  }

  if (item.kind === 'kudos') {
    const k = item.data;
    const sticker = KUDOS_STICKERS[k.sticker] ?? KUDOS_STICKERS.thank_you;
    const recipient = getStudent(k.toStudentId);
    const recipientName = recipient?.name ?? studentNameById[k.toStudentId] ?? 'Bạn cùng lớp';
    const senderName = k.anonymous ? 'Bạn ẩn danh' : k.fromName || 'Thành viên 10T4';
    const canOpenRecipient = Boolean(canViewAll || k.toStudentId === currentStudentId);
    const saved = bookmarked ?? isSaved('kudos', k.id);

    const handleToggleSaveKudos = () => {
      const nextSaved = toggleSaved({
        kind: 'kudos',
        refId: k.id,
        title: `${senderName} → ${recipientName}`,
        subtitle: `${sticker.emoji} ${sticker.label}`,
        preview: k.message,
        author: senderName,
        route: '/kudos',
        tag: 'important',
      });
      showToast(
        nextSaved ? 'Đã lưu lời khen Kudos vào Kho Lưu Trữ!' : 'Đã bỏ lưu lời khen Kudos',
        nextSaved ? 'success' : 'info',
      );
    };

    const sharePayload = `${sticker.emoji} Kudos 10T4: ${senderName} gửi ${recipientName}\n“${k.message}”`;

    return (
      <Card style={styles.postCard}>
        <View style={styles.headerRow}>
          <Avatar name={senderName} size={42} />
          <View style={styles.headerMeta}>
            <View style={styles.nameLine}>
              <Text style={[styles.authorName, { color: theme.text }]} numberOfLines={1}>
                {senderName}
              </Text>
              <Ionicons name="arrow-forward" size={13} color={theme.textMuted} />
              <Pressable
                disabled={!canOpenRecipient}
                style={styles.nameFlex}
                onPress={() =>
                  router.push({ pathname: '/student/[id]', params: { id: k.toStudentId } } as never)
                }>
                <Text
                  style={[
                    styles.authorName,
                    { color: canOpenRecipient ? theme.accentText : theme.text },
                  ]}
                  numberOfLines={1}>
                  {recipientName}
                </Text>
              </Pressable>
            </View>
            <View style={styles.subLine}>
              <Text style={[styles.timeText, { color: theme.textMuted }]}>
                {formatSocialTime(k.createdAt, nowMs)}
              </Text>
              <Text style={[styles.dotSep, { color: theme.textMuted }]}>·</Text>
              <View style={[styles.tagChip, { backgroundColor: theme[sticker.soft] }]}>
                <Text style={styles.stickerEmoji}>{sticker.emoji}</Text>
                <Text style={[styles.tagChipText, { color: theme[sticker.color] }]}>
                  {sticker.label}
                </Text>
              </View>
            </View>
          </View>
        </View>

        <Pressable
          onPress={() => router.push('/kudos' as never)}
          style={({ pressed }) => [
            styles.kudosQuote,
            {
              backgroundColor: theme.backgroundElement,
              borderLeftColor: theme[sticker.color],
            },
            pressed && styles.pressedSoft,
          ]}>
          <Text style={[styles.kudosText, { color: theme.text }]} numberOfLines={4}>
            {`“${k.message}”`}
          </Text>
        </Pressable>

        {k.claps > 0 ? (
          <View style={styles.summaryRow}>
            <View style={styles.reactionCountWrap}>
              <View style={[styles.reactionDot, { backgroundColor: theme.danger }]}>
                <Ionicons name="heart" size={10} color="#FFFFFF" />
              </View>
              <Text style={[styles.summaryText, { color: theme.textSecondary }]}>
                {`${k.claps} lượt vỗ tay`}
              </Text>
            </View>
          </View>
        ) : null}

        <View style={[styles.actionBar, { borderTopColor: theme.border }]}>
          <Pressable
            onPress={() => onClapKudos(k.id)}
            accessibilityRole="button"
            accessibilityLabel="Thích và vỗ tay khen ngợi"
            style={({ pressed }) => [
              styles.actionCol,
              pressed && { backgroundColor: theme.backgroundElement },
            ]}>
            <Ionicons
              name={k.claps > 0 ? 'heart' : 'heart-outline'}
              size={17}
              color={k.claps > 0 ? theme.danger : theme.textSecondary}
            />
            <Text
              style={[
                styles.actionText,
                { color: k.claps > 0 ? theme.danger : theme.textSecondary },
              ]}
              numberOfLines={1}>
              Thích
            </Text>
          </Pressable>

          <Pressable
            onPress={() => router.push('/kudos' as never)}
            accessibilityRole="button"
            accessibilityLabel="Mở góc Kudos"
            style={({ pressed }) => [
              styles.actionCol,
              pressed && { backgroundColor: theme.backgroundElement },
            ]}>
            <Ionicons name="sparkles-outline" size={16} color={theme.textSecondary} />
            <Text style={[styles.actionText, { color: theme.textSecondary }]} numberOfLines={1}>
              Mở
            </Text>
          </Pressable>

          <Pressable
            onPress={handleToggleSaveKudos}
            accessibilityRole="button"
            accessibilityLabel={saved ? 'Bỏ lưu lời khen Kudos' : 'Lưu lời khen Kudos'}
            style={({ pressed }) => [
              styles.actionCol,
              pressed && { backgroundColor: theme.backgroundElement },
            ]}>
            <Ionicons
              name={saved ? 'bookmark' : 'bookmark-outline'}
              size={16}
              color={saved ? theme.accent : theme.textSecondary}
            />
            <Text
              style={[styles.actionText, { color: saved ? theme.accentText : theme.textSecondary }]}
              numberOfLines={1}>
              {saved ? 'Đã lưu' : 'Lưu'}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => void handleShareText(sharePayload, `Kudos gửi ${recipientName}`)}
            accessibilityRole="button"
            accessibilityLabel="Chia sẻ lời khen Kudos"
            style={({ pressed }) => [
              styles.actionCol,
              pressed && { backgroundColor: theme.backgroundElement },
            ]}>
            <Ionicons name="share-social-outline" size={16} color={theme.textSecondary} />
            <Text style={[styles.actionText, { color: theme.textSecondary }]} numberOfLines={1}>
              Chia sẻ
            </Text>
          </Pressable>
        </View>
      </Card>
    );
  }

  if (item.kind === 'poll') {
    const poll = item.data;
    const votes = poll.votes ?? {};
    const totalVotes = Object.keys(votes).length;
    const myVote = voterKey ? votes[voterKey] : undefined;
    const saved = bookmarked ?? isSaved('poll', poll.id);

    const handleToggleSavePoll = () => {
      const nextSaved = toggleSaved({
        kind: 'poll',
        refId: poll.id,
        title: poll.question,
        subtitle: `${totalVotes} phiếu bình chọn${poll.closed ? ' · Đã đóng' : ''}`,
        preview: poll.options.map((o) => o.label).join(' · '),
        author: poll.author || 'Lớp 10T4',
        route: '/polls',
        tag: 'important',
      });
      showToast(
        nextSaved ? 'Đã lưu bình chọn vào Kho Lưu Trữ!' : 'Đã bỏ lưu bình chọn',
        nextSaved ? 'success' : 'info',
      );
    };

    const sharePayload = [
      `📊 Bình chọn lớp 10T4: ${poll.question}`,
      ...poll.options.map((o, idx) => `${idx + 1}. ${o.label}`),
      `(${totalVotes} phiếu đã tham gia)`,
    ].join('\n');

    return (
      <Card style={styles.postCard}>
        <View style={styles.headerRow}>
          <Avatar name={poll.author || '10T4'} size={42} />
          <View style={styles.headerMeta}>
            <View style={styles.nameLine}>
              <Text style={[styles.authorName, { color: theme.text }]} numberOfLines={1}>
                {poll.author || 'Lớp 10T4'}
              </Text>
              <Ionicons name="checkmark-circle" size={15} color={theme.accent} />
              <View style={[styles.rolePill, { backgroundColor: theme.purpleSoft }]}>
                <Text style={[styles.rolePillText, { color: theme.purple }]}>
                  {poll.closed ? 'Đã kết thúc' : 'Bình chọn'}
                </Text>
              </View>
            </View>
            <Text style={[styles.timeText, { color: theme.textMuted }]}>
              {`${formatSocialTime(poll.createdAt, nowMs)} · ${totalVotes} phiếu`}
            </Text>
          </View>
        </View>

        <Text style={[styles.postTitle, { color: theme.text }]}>{poll.question}</Text>

        <View style={styles.pollOptions}>
          {poll.options.slice(0, 4).map((opt) => {
            const count = Object.values(votes).filter((v) => v === opt.id).length;
            const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
            const selected = myVote === opt.id;
            return (
              <Pressable
                key={opt.id}
                disabled={poll.closed}
                onPress={() => onVotePoll(poll.id, opt.id)}
                accessibilityRole="button"
                accessibilityLabel={`Bình chọn ${opt.label}`}
                style={({ pressed }) => [
                  styles.pollOption,
                  {
                    backgroundColor: theme.backgroundElement,
                    borderColor: selected ? theme.accent : theme.border,
                  },
                  pressed && styles.pressedSoft,
                ]}>
                <View
                  pointerEvents="none"
                  style={[
                    styles.pollFill,
                    {
                      backgroundColor: selected ? theme.accentSoft : theme.backgroundSelected,
                      width: `${Math.max(0, Math.min(100, pct))}%` as `${number}%`,
                    },
                  ]}
                />
                <View style={styles.pollOptionContent}>
                  <Ionicons
                    name={selected ? 'checkmark-circle' : 'ellipse-outline'}
                    size={17}
                    color={selected ? theme.accent : theme.textMuted}
                  />
                  <Text style={[styles.pollOptionLabel, { color: theme.text }]} numberOfLines={1}>
                    {opt.label}
                  </Text>
                  <Text
                    style={[
                      styles.pollOptionPct,
                      { color: selected ? theme.accentText : theme.textMuted },
                    ]}>
                    {`${pct}%`}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>

        <View style={[styles.actionBar, { borderTopColor: theme.border }]}>
          <Pressable
            onPress={() => router.push('/polls' as never)}
            accessibilityRole="button"
            accessibilityLabel="Bình chọn"
            style={({ pressed }) => [
              styles.actionCol,
              pressed && { backgroundColor: theme.backgroundElement },
            ]}>
            <Ionicons
              name={myVote ? 'checkmark-circle' : 'checkmark-circle-outline'}
              size={17}
              color={myVote ? theme.accent : theme.textSecondary}
            />
            <Text
              style={[
                styles.actionText,
                { color: myVote ? theme.accentText : theme.textSecondary },
              ]}
              numberOfLines={1}>
              {myVote ? 'Đã chọn' : 'Bình chọn'}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => router.push('/polls' as never)}
            accessibilityRole="button"
            accessibilityLabel="Mở trang bình chọn"
            style={({ pressed }) => [
              styles.actionCol,
              pressed && { backgroundColor: theme.backgroundElement },
            ]}>
            <Ionicons name="bar-chart-outline" size={16} color={theme.textSecondary} />
            <Text style={[styles.actionText, { color: theme.textSecondary }]} numberOfLines={1}>
              Mở
            </Text>
          </Pressable>

          <Pressable
            onPress={handleToggleSavePoll}
            accessibilityRole="button"
            accessibilityLabel={saved ? 'Bỏ lưu bình chọn' : 'Lưu bình chọn'}
            style={({ pressed }) => [
              styles.actionCol,
              pressed && { backgroundColor: theme.backgroundElement },
            ]}>
            <Ionicons
              name={saved ? 'bookmark' : 'bookmark-outline'}
              size={16}
              color={saved ? theme.accent : theme.textSecondary}
            />
            <Text
              style={[styles.actionText, { color: saved ? theme.accentText : theme.textSecondary }]}
              numberOfLines={1}>
              {saved ? 'Đã lưu' : 'Lưu'}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => void handleShareText(sharePayload, poll.question)}
            accessibilityRole="button"
            accessibilityLabel="Chia sẻ bình chọn"
            style={({ pressed }) => [
              styles.actionCol,
              pressed && { backgroundColor: theme.backgroundElement },
            ]}>
            <Ionicons name="share-social-outline" size={16} color={theme.textSecondary} />
            <Text style={[styles.actionText, { color: theme.textSecondary }]} numberOfLines={1}>
              Chia sẻ
            </Text>
          </Pressable>
        </View>
      </Card>
    );
  }

  // Approved Entry social card (strictly sibling Pressables — zero web nested-Pressable bubbling)
  const entry = item.data;
  const student = getStudent(entry.studentId);
  const studentName = student?.name ?? studentNameById[entry.studentId] ?? 'Thành viên lớp';
  const isOfficerStudent = Boolean(student?.position?.trim() || (student?.positions?.length ?? 0) > 0);
  const kindMeta = ENTRY_KINDS[entry.kind] ?? ENTRY_KINDS.achievement;
  const isNegative = entry.points < 0;
  const canOpenStudent = Boolean(canViewAll || entry.studentId === currentStudentId);
  const saved = bookmarked ?? isSaved('entry', entry.id);

  const handleToggleSaveEntry = () => {
    const nextSaved = toggleSaved({
      kind: 'entry',
      refId: entry.id,
      title: entry.title,
      subtitle: `${studentName} · ${formatSignedPoints(entry.points)}${entry.subject ? ` · ${entry.subject}` : ''}`,
      preview: entry.description?.trim() || undefined,
      url: sanitizeHttpUrl(entry.proofUrl),
      author: entry.recordedByName || studentName,
      route: '/feed',
      tag: entry.kind === 'study' || entry.category === 'academic' ? 'study' : 'important',
    });
    showToast(
      nextSaved ? 'Đã lưu mục điểm vào Kho Lưu Trữ!' : 'Đã bỏ lưu mục điểm',
      nextSaved ? 'success' : 'info',
    );
  };

  const sharePayload = [
    `🏅 ${studentName}: ${entry.title} (${formatSignedPoints(entry.points)})`,
    entry.subject ? `Môn: ${entry.subject}` : null,
    entry.description?.trim() || null,
    entry.recordedByName ? `Ghi nhận bởi ${entry.recordedByName}` : null,
  ]
    .filter(Boolean)
    .join('\n');

  const openStudentProfile = () => {
    if (!canOpenStudent) return;
    router.push({ pathname: '/student/[id]', params: { id: entry.studentId } } as never);
  };

  return (
    <Card style={styles.postCard}>
      <View style={styles.headerRow}>
        <Pressable
          disabled={!canOpenStudent}
          onPress={openStudentProfile}
          accessibilityRole={canOpenStudent ? 'button' : undefined}
          accessibilityLabel={canOpenStudent ? `Mở hồ sơ ${studentName}` : undefined}
          style={({ pressed }) => [
            styles.entryAuthorBtn,
            pressed && canOpenStudent && styles.pressedSoft,
          ]}>
          <Avatar name={studentName} size={42} />
          <View style={styles.headerMeta}>
            <View style={styles.nameLine}>
              <Text style={[styles.authorName, { color: theme.text }]} numberOfLines={1}>
                {studentName}
              </Text>
              {isOfficerStudent ? (
                <Ionicons name="checkmark-circle" size={14} color={theme.accent} />
              ) : null}
            </View>
            <View style={styles.subLine}>
              <Text style={[styles.timeText, { color: theme.textMuted }]}>
                {entry.createdAt
                  ? formatSocialTime(entry.createdAt, nowMs)
                  : relativeDay(entry.date)}
              </Text>
              <Text style={[styles.dotSep, { color: theme.textMuted }]}>·</Text>
              <View style={[styles.tagChip, { backgroundColor: theme[kindMeta.soft] }]}>
                <Ionicons name={kindMeta.icon} size={11} color={theme[kindMeta.color]} />
                <Text style={[styles.tagChipText, { color: theme[kindMeta.color] }]}>
                  {kindMeta.shortLabel}
                </Text>
              </View>
              {entry.subject ? (
                <>
                  <Text style={[styles.dotSep, { color: theme.textMuted }]}>·</Text>
                  <Text
                    style={[styles.timeText, { color: theme.textSecondary }]}
                    numberOfLines={1}>
                    {entry.subject}
                  </Text>
                </>
              ) : null}
            </View>
          </View>
        </Pressable>

        <View
          style={[
            styles.pointsPill,
            {
              backgroundColor: isNegative ? theme.dangerSoft : theme.successSoft,
            },
          ]}>
          <Text
            style={[
              styles.pointsPillText,
              { color: isNegative ? theme.danger : theme.success },
            ]}>
            {formatSignedPoints(entry.points)}
          </Text>
        </View>
      </View>

      <Pressable
        onPress={() => router.push('/feed' as never)}
        style={({ pressed }) => [styles.bodyBlock, pressed && styles.pressedSoft]}>
        <Text style={[styles.entryTitle, { color: theme.text }]}>{entry.title}</Text>
        {entry.description?.trim() ? (
          <Text style={[styles.postBody, { color: theme.textSecondary }]} numberOfLines={3}>
            {entry.description}
          </Text>
        ) : null}
        {entry.recordedByName ? (
          <Text style={[styles.recorderText, { color: theme.textMuted }]} numberOfLines={1}>
            {`Ghi nhận bởi ${entry.recordedByName}${entry.recordedByPosition ? ` (${entry.recordedByPosition})` : ''}`}
          </Text>
        ) : null}
      </Pressable>

      <View style={[styles.actionBar, { borderTopColor: theme.border }]}>
        <Pressable
          onPress={() => router.push('/feed' as never)}
          accessibilityRole="button"
          accessibilityLabel="Mở nhật ký thi đua"
          style={({ pressed }) => [
            styles.actionCol,
            pressed && { backgroundColor: theme.backgroundElement },
          ]}>
          <Ionicons name="newspaper-outline" size={16} color={theme.textSecondary} />
          <Text style={[styles.actionText, { color: theme.textSecondary }]} numberOfLines={1}>
            Mở
          </Text>
        </Pressable>

        <Pressable
          onPress={canOpenStudent ? openStudentProfile : () => router.push('/feed' as never)}
          accessibilityRole="button"
          accessibilityLabel={canOpenStudent ? `Mở hồ sơ ${studentName}` : 'Xem nhật ký lớp'}
          style={({ pressed }) => [
            styles.actionCol,
            pressed && { backgroundColor: theme.backgroundElement },
          ]}>
          <Ionicons
            name={canOpenStudent ? 'person-outline' : 'trophy-outline'}
            size={16}
            color={theme.textSecondary}
          />
          <Text style={[styles.actionText, { color: theme.textSecondary }]} numberOfLines={1}>
            {canOpenStudent ? 'Hồ sơ' : 'Nhật ký'}
          </Text>
        </Pressable>

        <Pressable
          onPress={handleToggleSaveEntry}
          accessibilityRole="button"
          accessibilityLabel={saved ? 'Bỏ lưu mục điểm' : 'Lưu mục điểm'}
          style={({ pressed }) => [
            styles.actionCol,
            pressed && { backgroundColor: theme.backgroundElement },
          ]}>
          <Ionicons
            name={saved ? 'bookmark' : 'bookmark-outline'}
            size={16}
            color={saved ? theme.accent : theme.textSecondary}
          />
          <Text
            style={[styles.actionText, { color: saved ? theme.accentText : theme.textSecondary }]}
            numberOfLines={1}>
            {saved ? 'Đã lưu' : 'Lưu'}
          </Text>
        </Pressable>

        <Pressable
          onPress={() => void handleShareText(sharePayload, entry.title)}
          accessibilityRole="button"
          accessibilityLabel="Chia sẻ mục điểm"
          style={({ pressed }) => [
            styles.actionCol,
            pressed && { backgroundColor: theme.backgroundElement },
          ]}>
          <Ionicons name="share-social-outline" size={16} color={theme.textSecondary} />
          <Text style={[styles.actionText, { color: theme.textSecondary }]} numberOfLines={1}>
            Chia sẻ
          </Text>
        </Pressable>
      </View>
    </Card>
  );
});

const styles = StyleSheet.create({
  postCard: {
    padding: 16,
    gap: 11,
  },
  postInner: {
    gap: 11,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
  },
  entryAuthorBtn: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
  },
  headerMeta: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  nameLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flexWrap: 'nowrap',
  },
  nameFlex: {
    flexShrink: 1,
    minWidth: 0,
  },
  authorName: {
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: -0.2,
    flexShrink: 1,
  },
  rolePill: {
    paddingHorizontal: 7.5,
    paddingVertical: 2,
    borderRadius: Radius.pill,
    flexShrink: 0,
  },
  rolePillText: {
    fontSize: 10.5,
    fontWeight: '800',
  },
  pinBadge: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  subLine: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 5,
  },
  timeText: {
    fontSize: 12,
    fontWeight: '600',
  },
  dotSep: {
    fontSize: 11,
    fontWeight: '700',
  },
  tagChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3.5,
    paddingHorizontal: 7.5,
    paddingVertical: 2,
    borderRadius: Radius.pill,
  },
  tagChipText: {
    fontSize: 10.5,
    fontWeight: '700',
  },
  stickerEmoji: {
    fontSize: 11,
  },
  eventMeta: {
    fontSize: 11.5,
    fontWeight: '700',
  },
  bodyBlock: {
    gap: 5,
  },
  postTitle: {
    fontSize: 16,
    fontWeight: '800',
    lineHeight: 22,
    letterSpacing: -0.25,
  },
  entryTitle: {
    fontSize: 15,
    fontWeight: '800',
    lineHeight: 21,
  },
  postBody: {
    fontSize: 14,
    lineHeight: 21,
  },
  recorderText: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 2,
  },
  photoGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 2,
  },
  photoTile: {
    width: '48%',
    flexGrow: 1,
    height: 168,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    position: 'relative',
  },
  photoTileSingle: {
    width: '100%',
    height: 248,
  },
  photoImg: {
    width: '100%',
    height: '100%',
  },
  photoPillLeft: {
    position: 'absolute',
    left: 8,
    bottom: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: Radius.pill,
  },
  photoPillText: {
    color: '#FFFFFF',
    fontSize: 10.5,
    fontWeight: '700',
  },
  photoExpandBadge: {
    position: 'absolute',
    right: 8,
    bottom: 8,
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  morePhotosOverlay: {
    backgroundColor: 'rgba(9, 13, 24, 0.56)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  morePhotosText: {
    color: '#FFFFFF',
    fontSize: 22,
    fontWeight: '900',
  },
  attachmentsWrap: {
    marginTop: 2,
  },
  pointsPill: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: Radius.pill,
    flexShrink: 0,
  },
  pointsPillText: {
    fontSize: 13.5,
    fontWeight: '900',
    fontVariant: ['tabular-nums'],
  },
  kudosQuote: {
    borderRadius: Radius.md,
    borderLeftWidth: 3.5,
    paddingHorizontal: 13,
    paddingVertical: 11,
  },
  kudosText: {
    fontSize: 14.5,
    lineHeight: 21,
    fontWeight: '500',
  },
  pollOptions: {
    gap: 8,
  },
  pollOption: {
    borderRadius: Radius.md,
    borderWidth: 1,
    overflow: 'hidden',
    position: 'relative',
  },
  pollFill: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
  },
  pollOptionContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  pollOptionLabel: {
    flex: 1,
    fontSize: 13.5,
    fontWeight: '700',
  },
  pollOptionPct: {
    fontSize: 12.5,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingTop: 2,
  },
  summaryLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
    minWidth: 0,
  },
  reactionCountWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  reactionDot: {
    width: 18,
    height: 18,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  summaryText: {
    fontSize: 12,
    fontWeight: '600',
  },
  ackChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4.5,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: Radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
    flexShrink: 0,
  },
  ackChipText: {
    fontSize: 11,
    fontWeight: '700',
  },
  actionBar: {
    flexDirection: 'row',
    alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 6,
    marginTop: 1,
    gap: 2,
  },
  actionCol: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4.5,
    paddingVertical: 8,
    paddingHorizontal: 2,
    borderRadius: 10,
  },
  actionText: {
    fontSize: 12,
    fontWeight: '700',
    flexShrink: 1,
  },
  pressed: {
    opacity: 0.72,
  },
  pressedSoft: {
    opacity: 0.9,
  },
});
