import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Avatar } from '@/components/ui/avatar';
import { Card } from '@/components/ui/card';
import { DriveAttachmentList } from '@/components/ui/drive-attachment-list';
import { ENTRY_KINDS, formatSignedPoints } from '@/constants/entry-meta';
import { Radius, Spacing } from '@/constants/theme';
import { ANNOUNCEMENT_TAGS, KUDOS_STICKERS } from '@/constants/utilities-meta';
import { useTheme } from '@/hooks/use-theme';
import { relativeDay } from '@/lib/date';
import type { Announcement, Entry, KudosItem, Poll, Student } from '@/types/models';

export type SocialFeedFilter = 'all' | 'announcement' | 'entry' | 'kudos';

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
}): SocialFeedItem[] {
  const { announcements, polls, kudos, entries, filter } = params;
  const list: SocialFeedItem[] = [];

  if (filter === 'all' || filter === 'announcement') {
    for (const ann of announcements.slice(0, 14)) {
      list.push({
        kind: 'announcement',
        id: `ann:${ann.id}`,
        sortTs: parseIsoMs(ann.createdAt),
        pinned: ann.pinned,
        data: ann,
      });
    }
  }

  if (filter === 'all') {
    for (const poll of polls.filter((p) => !p.closed).slice(0, 2)) {
      list.push({
        kind: 'poll',
        id: `poll:${poll.id}`,
        sortTs: parseIsoMs(poll.createdAt),
        data: poll,
      });
    }
  }

  if (filter === 'all' || filter === 'kudos') {
    for (const item of kudos.slice(0, 10)) {
      list.push({
        kind: 'kudos',
        id: `kudos:${item.id}`,
        sortTs: parseIsoMs(item.createdAt),
        data: item,
      });
    }
  }

  if (filter === 'all' || filter === 'entry') {
    const approvedEntries = entries.filter((e) => e.status === 'approved').slice(0, 14);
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
  getStudent: (id: string) => Student | undefined;
  studentNameById: Record<string, string>;
  onLikeAnnouncement: (id: string) => void;
  onAcknowledgeAnnouncement: (id: string) => void;
  onClapKudos: (id: string) => void;
  onVotePoll: (pollId: string, optionId: string) => void;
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

/**
 * Clean, airy Threads / modern Facebook post card for the unified Home stream
 * supporting class announcements, kudos shoutouts, approved entries, and live polls.
 */
export const SocialFeedPost = memo(function SocialFeedPost({
  item,
  nowMs,
  voterKey,
  canViewAll,
  currentStudentId,
  getStudent,
  studentNameById,
  onLikeAnnouncement,
  onAcknowledgeAnnouncement,
  onClapKudos,
  onVotePoll,
}: SocialFeedPostProps) {
  const theme = useTheme();

  if (item.kind === 'announcement') {
    const ann = item.data;
    const tagMeta = ANNOUNCEMENT_TAGS[ann.tag] ?? ANNOUNCEMENT_TAGS.reminder;
    const roleLabel = authorRoleBadgeLabel(ann);
    const ackList = ann.acknowledgedBy ?? [];
    const isAcked = Boolean(voterKey && ackList.includes(voterKey));
    const replyCount = ann.replies?.length ?? 0;

    return (
      <Card style={styles.postCard}>
        <Pressable
          onPress={() => router.push('/announcements' as never)}
          style={({ pressed }) => [styles.postInner, pressed && styles.pressedSoft]}>
          <View style={styles.headerRow}>
            <Avatar name={ann.author || 'GVCN'} size={40} />
            <View style={styles.headerMeta}>
              <View style={styles.nameLine}>
                <Text style={[styles.authorName, { color: theme.text }]} numberOfLines={1}>
                  {ann.author || 'Giáo viên chủ nhiệm'}
                </Text>
                <View style={[styles.rolePill, { backgroundColor: theme.accentSoft }]}>
                  <Text style={[styles.rolePillText, { color: theme.accentText }]} numberOfLines={1}>
                    {roleLabel}
                  </Text>
                </View>
                {ann.pinned ? (
                  <Ionicons name="pin" size={13} color={theme.accent} />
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

        {ann.attachments && ann.attachments.length > 0 ? (
          <View style={styles.attachmentsWrap}>
            <DriveAttachmentList attachments={ann.attachments} />
          </View>
        ) : null}

        <View style={[styles.footerRow, { borderTopColor: theme.border }]}>
          <Pressable
            onPress={() => onLikeAnnouncement(ann.id)}
            accessibilityRole="button"
            accessibilityLabel="Thích thông báo"
            style={({ pressed }) => [styles.footerAction, pressed && styles.pressed]}>
            <Ionicons
              name={ann.likes > 0 ? 'heart' : 'heart-outline'}
              size={16}
              color={ann.likes > 0 ? theme.danger : theme.textMuted}
            />
            <Text style={[styles.footerText, { color: theme.textSecondary }]}>
              {ann.likes > 0 ? String(ann.likes) : 'Thích'}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => router.push('/announcements' as never)}
            accessibilityRole="button"
            accessibilityLabel="Phản hồi thông báo"
            style={({ pressed }) => [styles.footerAction, pressed && styles.pressed]}>
            <Ionicons name="chatbubble-outline" size={15} color={theme.textMuted} />
            <Text style={[styles.footerText, { color: theme.textSecondary }]}>
              {replyCount > 0 ? String(replyCount) : 'Phản hồi'}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => onAcknowledgeAnnouncement(ann.id)}
            accessibilityRole="button"
            accessibilityLabel="Xác nhận đã xem"
            style={({ pressed }) => [styles.footerAction, pressed && styles.pressed]}>
            <Ionicons
              name={isAcked ? 'checkmark-done' : 'checkmark-done-outline'}
              size={16}
              color={isAcked ? theme.accent : theme.textMuted}
            />
            <Text
              style={[
                styles.footerText,
                { color: isAcked ? theme.accentText : theme.textSecondary },
              ]}>
              {ackList.length > 0 ? `Đã xem (${ackList.length})` : 'Đã xem'}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => router.push('/announcements' as never)}
            hitSlop={6}
            style={({ pressed }) => [styles.openLink, pressed && styles.pressed]}>
            <Ionicons name="chevron-forward" size={16} color={theme.textMuted} />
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

    return (
      <Card style={styles.postCard}>
        <View style={styles.headerRow}>
          <Avatar name={senderName} size={38} />
          <View style={styles.headerMeta}>
            <View style={styles.nameLine}>
              <Text style={[styles.authorName, { color: theme.text }]} numberOfLines={1}>
                {senderName}
              </Text>
              <Ionicons name="arrow-forward" size={12} color={theme.textMuted} />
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

        <View style={[styles.footerRow, { borderTopColor: theme.border }]}>
          <Pressable
            onPress={() => onClapKudos(k.id)}
            accessibilityRole="button"
            accessibilityLabel="Vỗ tay khen ngợi"
            style={({ pressed }) => [styles.footerAction, pressed && styles.pressed]}>
            <Ionicons
              name={k.claps > 0 ? 'heart' : 'heart-outline'}
              size={16}
              color={k.claps > 0 ? theme.danger : theme.textMuted}
            />
            <Text style={[styles.footerText, { color: theme.textSecondary }]}>
              {k.claps > 0 ? `${k.claps} vỗ tay` : 'Vỗ tay'}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => router.push('/kudos' as never)}
            style={({ pressed }) => [styles.footerAction, pressed && styles.pressed]}>
            <Ionicons name="sparkles-outline" size={15} color={theme.textMuted} />
            <Text style={[styles.footerText, { color: theme.textSecondary }]}>Gửi lời khen</Text>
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

    return (
      <Card style={styles.postCard}>
        <View style={styles.headerRow}>
          <Avatar name={poll.author || '10T4'} size={38} />
          <View style={styles.headerMeta}>
            <View style={styles.nameLine}>
              <Text style={[styles.authorName, { color: theme.text }]} numberOfLines={1}>
                {poll.author || 'Lớp 10T4'}
              </Text>
              <View style={[styles.rolePill, { backgroundColor: theme.purpleSoft }]}>
                <Text style={[styles.rolePillText, { color: theme.purple }]}>Bình chọn</Text>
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
                    size={16}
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

        <View style={[styles.footerRow, { borderTopColor: theme.border }]}>
          <Pressable
            onPress={() => router.push('/polls' as never)}
            style={({ pressed }) => [styles.footerAction, pressed && styles.pressed]}>
            <Ionicons name="bar-chart-outline" size={15} color={theme.accentText} />
            <Text style={[styles.footerText, { color: theme.accentText }]}>Mở trang bình chọn</Text>
          </Pressable>
        </View>
      </Card>
    );
  }

  // Approved Entry social card
  const entry = item.data;
  const student = getStudent(entry.studentId);
  const studentName = student?.name ?? studentNameById[entry.studentId] ?? 'Thành viên lớp';
  const kindMeta = ENTRY_KINDS[entry.kind] ?? ENTRY_KINDS.achievement;
  const isNegative = entry.points < 0;
  const canOpenStudent = Boolean(canViewAll || entry.studentId === currentStudentId);

  return (
    <Card style={styles.postCard}>
      <Pressable
        onPress={() => router.push('/feed' as never)}
        style={({ pressed }) => [styles.postInner, pressed && styles.pressedSoft]}>
        <View style={styles.headerRow}>
          <Pressable
            disabled={!canOpenStudent}
            onPress={(e) => {
              e.stopPropagation?.();
              router.push({ pathname: '/student/[id]', params: { id: entry.studentId } } as never);
            }}>
            <Avatar name={studentName} size={38} />
          </Pressable>
          <View style={styles.headerMeta}>
            <View style={styles.nameLine}>
              <Pressable
                disabled={!canOpenStudent}
                onPress={(e) => {
                  e.stopPropagation?.();
                  router.push({
                    pathname: '/student/[id]',
                    params: { id: entry.studentId },
                  } as never);
                }}
                style={styles.nameFlex}>
                <Text style={[styles.authorName, { color: theme.text }]} numberOfLines={1}>
                  {studentName}
                </Text>
              </Pressable>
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
                  <Text style={[styles.timeText, { color: theme.textSecondary }]} numberOfLines={1}>
                    {entry.subject}
                  </Text>
                </>
              ) : null}
            </View>
          </View>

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

        <View style={styles.bodyBlock}>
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
        </View>
      </Pressable>
    </Card>
  );
});

const styles = StyleSheet.create({
  postCard: {
    paddingVertical: 14,
    paddingHorizontal: 15,
    gap: 10,
  },
  postInner: {
    gap: 10,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  headerMeta: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  nameLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'nowrap',
  },
  nameFlex: {
    flexShrink: 1,
    minWidth: 0,
  },
  authorName: {
    fontSize: 14.5,
    fontWeight: '800',
    letterSpacing: -0.2,
    flexShrink: 1,
  },
  rolePill: {
    paddingHorizontal: 7,
    paddingVertical: 1.5,
    borderRadius: Radius.pill,
    flexShrink: 0,
  },
  rolePillText: {
    fontSize: 10,
    fontWeight: '800',
  },
  subLine: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 5,
  },
  timeText: {
    fontSize: 11.5,
    fontWeight: '600',
  },
  dotSep: {
    fontSize: 11,
    fontWeight: '700',
  },
  tagChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 7,
    paddingVertical: 1.5,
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
    fontSize: 11,
    fontWeight: '700',
  },
  bodyBlock: {
    gap: 4,
  },
  postTitle: {
    fontSize: 15.5,
    fontWeight: '800',
    lineHeight: 21,
    letterSpacing: -0.2,
  },
  entryTitle: {
    fontSize: 14.5,
    fontWeight: '700',
    lineHeight: 20,
  },
  postBody: {
    fontSize: 13.5,
    lineHeight: 20,
  },
  recorderText: {
    fontSize: 11.5,
    fontWeight: '600',
    marginTop: 2,
  },
  attachmentsWrap: {
    marginTop: 2,
  },
  pointsPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: Radius.pill,
    flexShrink: 0,
  },
  pointsPillText: {
    fontSize: 13,
    fontWeight: '900',
    fontVariant: ['tabular-nums'],
  },
  kudosQuote: {
    borderRadius: Radius.md,
    borderLeftWidth: 3,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  kudosText: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '500',
  },
  pollOptions: {
    gap: 7,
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
    gap: 8,
    paddingHorizontal: 11,
    paddingVertical: 9,
  },
  pollOptionLabel: {
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
  },
  pollOptionPct: {
    fontSize: 12,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 9,
    marginTop: 2,
  },
  footerAction: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingVertical: 2,
  },
  footerText: {
    fontSize: 12,
    fontWeight: '700',
  },
  openLink: {
    marginLeft: 'auto',
    padding: 2,
  },
  pressed: {
    opacity: 0.72,
  },
  pressedSoft: {
    opacity: 0.9,
  },
});
