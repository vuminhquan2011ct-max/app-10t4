import Ionicons from '@expo/vector-icons/Ionicons';
import { memo, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { Avatar } from '@/components/ui/avatar';
import {
  ENTRY_CATEGORIES,
  ENTRY_KINDS,
  ENTRY_LEVELS,
  ENTRY_STATUSES,
  formatSignedPoints,
} from '@/constants/entry-meta';
import { Radius, Shadow, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { daysSince, formatDate, formatDayMonth, relativeDay } from '@/lib/date';
import { isGoogleDriveUrl } from '@/lib/drive';
import type { Entry } from '@/types/models';

type IoniconName = keyof typeof Ionicons.glyphMap;

export type EntryCardProps = {
  entry: Entry;
  /** Shown in the header when the list is not scoped to one student. */
  studentName?: string;
  /** Optional student group (e.g. "Tổ 1") shown subtly beside the student name. */
  studentGroup?: string | null;
  onPress?: () => void;
  /** Optional tap target for the student avatar & name in the header. */
  onPressStudent?: () => void;
  /** Optional media/thumbnail preview rendered inside the post body. */
  proofPreview?: ReactNode;
  /** Optional handler to open the entry's proof URL. */
  onOpenProof?: () => void;
  /** Optional handler to remove the entry's proof attachment. */
  onRemoveProof?: () => void;
  removeProofConfirming?: boolean;
  removeProofLoading?: boolean;
  /** Optional teacher review actions shown in the footer when provided. */
  onApprove?: () => void;
  onReject?: () => void;
  /** Optional delete action (e.g. removing a study stamp when permitted). */
  onDelete?: () => void;
  deleteLabel?: string;
  deleteConfirming?: boolean;
  deleteLoading?: boolean;
};

function formatSocialDate(iso: string | null | undefined): string {
  if (!iso) return 'Chưa cập nhật';
  const diff = daysSince(iso);
  if (diff !== null && diff >= 0 && diff <= 6) {
    if (diff === 0 || diff === 1) return relativeDay(iso);
    return `${relativeDay(iso)} · ${formatDayMonth(iso)}`;
  }
  return formatDate(iso);
}

/** Minimalist social feed card reused by the Activity Feed, student profile, and search. */
export const EntryCard = memo(function EntryCard({
  entry,
  studentName,
  studentGroup,
  onPress,
  onPressStudent,
  proofPreview,
  onOpenProof,
  onRemoveProof,
  removeProofConfirming = false,
  removeProofLoading = false,
  onApprove,
  onReject,
  onDelete,
  deleteLabel = 'Xoá',
  deleteConfirming = false,
  deleteLoading = false,
}: EntryCardProps) {
  const theme = useTheme();
  const isViolation = entry.kind === 'violation' || entry.points < 0;
  const isStudy = entry.kind === 'study';
  const isAcademic = entry.category === 'academic';
  const isDutyDiligence = entry.source === 'duty_diligence';
  const kind = ENTRY_KINDS[entry.kind] ?? ENTRY_KINDS.activity;
  const status = ENTRY_STATUSES[entry.status] ?? ENTRY_STATUSES.approved;
  const category = ENTRY_CATEGORIES[entry.category] ?? ENTRY_CATEGORIES.other;
  const levelLabel = ENTRY_LEVELS[entry.level]?.label ?? 'Cấp lớp';

  const iconBg = isViolation
    ? theme.dangerSoft
    : isStudy
      ? theme.successSoft
      : theme[kind.soft];
  const iconColor = isViolation
    ? theme.danger
    : isStudy
      ? theme.success
      : theme[kind.color];
  const iconName: IoniconName = isViolation ? 'alert-circle' : isStudy ? 'book' : kind.icon;
  const speechCount = isStudy ? Math.max(1, Math.round(entry.speechCount ?? 1)) : 0;

  const isPositivePoints = entry.points > 0;
  const pointBg = isPositivePoints ? theme.successSoft : theme.dangerSoft;
  const pointFg = isPositivePoints ? theme.success : theme.danger;

  const socialDate = formatSocialDate(entry.date);
  const kindSubtitle = isViolation
    ? 'Vi phạm'
    : isStudy
      ? entry.subject
        ? `Phát biểu · ${entry.subject}`
        : 'Học tập'
      : kind.shortLabel;

  const attributionLabel = isDutyDiligence
    ? 'Trực nhật · Chuyên cần'
    : entry.recordedByName
      ? entry.recordedByPosition
        ? `Ghi bởi ${entry.recordedByPosition}: ${entry.recordedByName}`
        : `Ghi bởi ${entry.recordedByName}`
      : entry.recordedByPosition
        ? `Ghi bởi ${entry.recordedByPosition}`
        : null;

  const hasReviewActions = Boolean(onApprove || onReject);
  const hasFooterActions = hasReviewActions || Boolean(onDelete);
  const isDriveProof = Boolean(entry.proofUrl && isGoogleDriveUrl(entry.proofUrl));

  const headerLeadContent = studentName ? (
    <>
      <Avatar name={studentName} size={36} />
      <View style={styles.headerTexts}>
        <View style={styles.nameRow}>
          <Text style={[styles.studentName, { color: theme.text }]} numberOfLines={1}>
            {studentName}
          </Text>
          {studentGroup ? (
            <Text style={[styles.metaMuted, { color: theme.textMuted }]} numberOfLines={1}>
              {`· ${studentGroup}`}
            </Text>
          ) : null}
        </View>
        <Text style={[styles.metaSub, { color: theme.textMuted }]} numberOfLines={1}>
          {`${socialDate} · ${kindSubtitle}`}
        </Text>
      </View>
    </>
  ) : (
    <>
      <View style={[styles.kindIconBox, { backgroundColor: iconBg }]}>
        <Ionicons name={iconName} size={18} color={iconColor} />
      </View>
      <View style={styles.headerTexts}>
        <Text style={[styles.studentName, { color: theme.text }]} numberOfLines={1}>
          {isStudy && entry.subject ? `Môn ${entry.subject}` : kind.shortLabel}
        </Text>
        <Text style={[styles.metaSub, { color: theme.textMuted }]} numberOfLines={1}>
          {`${socialDate} · ${levelLabel}`}
        </Text>
      </View>
    </>
  );

  const cardInner = (
    <>
      {/* Header Row: Avatar + Name + Time/Date + Right Point Pill */}
      <View style={styles.headerRow}>
        {studentName && onPressStudent ? (
          <Pressable
            onPress={(e) => {
              e.stopPropagation?.();
              onPressStudent();
            }}
            accessibilityRole="button"
            accessibilityLabel={`Xem hồ sơ ${studentName}`}
            style={({ pressed }) => [styles.headerLead, pressed && styles.pressedSoft]}>
            {headerLeadContent}
          </Pressable>
        ) : (
          <View style={styles.headerLead}>{headerLeadContent}</View>
        )}

        <View style={styles.headerRight}>
          {entry.points !== 0 ? (
            <View style={[styles.pointPill, { backgroundColor: pointBg }]}>
              <Text style={[styles.pointPillText, { color: pointFg }]}>
                {formatSignedPoints(entry.points)}
              </Text>
            </View>
          ) : onPress ? (
            <Ionicons name="chevron-forward" size={16} color={theme.textMuted} />
          ) : null}
        </View>
      </View>

      {/* Body: Crisp readable title, note, optional proof preview, subtle chips */}
      <View style={styles.body}>
        <Text style={[styles.title, { color: theme.text }]} numberOfLines={2}>
          {entry.title}
        </Text>

        {entry.description ? (
          <Text style={[styles.description, { color: theme.textSecondary }]} numberOfLines={3}>
            {entry.description}
          </Text>
        ) : null}

        {proofPreview ?? null}

        <View style={styles.chipsRow}>
          <View style={[styles.softChip, { backgroundColor: theme[status.soft] }]}>
            <Ionicons name={status.icon} size={11.5} color={theme[status.color]} />
            <Text style={[styles.softChipText, { color: theme[status.color] }]}>
              {status.label}
            </Text>
          </View>

          {isStudy ? (
            <View style={[styles.softChip, { backgroundColor: theme.successSoft }]}>
              <Ionicons name="book-outline" size={11.5} color={theme.success} />
              <Text style={[styles.softChipText, { color: theme.success }]}>
                {`${speechCount === 1 ? '1 stamp' : `${speechCount} stamps`}${entry.subject ? ` · ${entry.subject}` : ''}`}
              </Text>
            </View>
          ) : null}

          {isAcademic ? (
            <View style={[styles.softChip, { backgroundColor: theme.goldSoft }]}>
              <Ionicons name="school-outline" size={11.5} color={theme.gold} />
              <Text style={[styles.softChipText, { color: theme.gold }]}>Học thuật</Text>
            </View>
          ) : null}

          {isViolation ? (
            <View style={[styles.softChip, { backgroundColor: theme.dangerSoft }]}>
              <Ionicons name="alert-circle-outline" size={11.5} color={theme.danger} />
              <Text style={[styles.softChipText, { color: theme.danger }]}>Vi phạm</Text>
            </View>
          ) : null}

          {isDutyDiligence ? (
            <View style={[styles.softChip, { backgroundColor: theme.backgroundElement }]}>
              <Ionicons
                name="leaf-outline"
                size={11.5}
                color={entry.points < 0 ? theme.danger : theme.success}
              />
              <Text
                style={[
                  styles.softChipText,
                  { color: entry.points < 0 ? theme.danger : theme.textSecondary },
                ]}>
                Trực nhật
              </Text>
            </View>
          ) : null}

          {!isStudy && !isAcademic ? (
            <View style={[styles.softChip, { backgroundColor: theme.backgroundElement }]}>
              <Text style={[styles.softChipText, { color: theme.textSecondary }]}>
                {category.label}
              </Text>
            </View>
          ) : null}

          {studentName && entry.level ? (
            <View style={[styles.softChip, { backgroundColor: theme.backgroundElement }]}>
              <Text style={[styles.softChipText, { color: theme.textSecondary }]}>
                {levelLabel}
              </Text>
            </View>
          ) : null}

          {entry.proofUrl && onOpenProof ? (
            <Pressable
              onPress={(e) => {
                e.stopPropagation?.();
                onOpenProof();
              }}
              hitSlop={4}
              accessibilityRole="button"
              accessibilityLabel={isDriveProof ? 'Mở minh chứng Drive' : 'Mở minh chứng'}
              style={({ pressed }) => [
                styles.softChip,
                { backgroundColor: theme.accentSoft },
                pressed && styles.pressedSoft,
              ]}>
              <Ionicons
                name={isDriveProof ? 'cloud-done-outline' : 'link-outline'}
                size={12}
                color={theme.accentText}
              />
              <Text style={[styles.softChipText, { color: theme.accentText }]}>
                {isDriveProof ? 'Minh chứng Drive' : 'Minh chứng'}
              </Text>
            </Pressable>
          ) : null}

          {entry.proofUrl && onRemoveProof ? (
            <Pressable
              disabled={removeProofLoading}
              onPress={(e) => {
                e.stopPropagation?.();
                onRemoveProof();
              }}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={
                removeProofConfirming ? 'Xác nhận xoá tệp minh chứng' : 'Xoá tệp minh chứng'
              }
              style={({ pressed }) => [
                styles.softChip,
                {
                  backgroundColor: removeProofConfirming ? theme.danger : theme.dangerSoft,
                },
                pressed && styles.pressedSoft,
              ]}>
              {removeProofLoading ? (
                <ActivityIndicator size="small" color={theme.danger} />
              ) : (
                <Ionicons
                  name={removeProofConfirming ? 'trash' : 'trash-outline'}
                  size={11.5}
                  color={removeProofConfirming ? '#FFFFFF' : theme.danger}
                />
              )}
              <Text
                style={[
                  styles.softChipText,
                  { color: removeProofConfirming ? '#FFFFFF' : theme.danger },
                ]}>
                {removeProofLoading
                  ? 'Đang xoá...'
                  : removeProofConfirming
                    ? 'Xác nhận xoá?'
                    : 'Xoá tệp'}
              </Text>
            </Pressable>
          ) : null}
        </View>

        {attributionLabel ? (
          <View style={styles.attributionRow}>
            <Ionicons
              name={isDutyDiligence ? 'sparkles-outline' : 'shield-checkmark-outline'}
              size={12}
              color={theme.textMuted}
            />
            <Text style={[styles.attributionText, { color: theme.textMuted }]} numberOfLines={1}>
              {attributionLabel}
            </Text>
          </View>
        ) : null}

        {entry.reviewNote ? (
          <View style={[styles.noteBox, { backgroundColor: theme.backgroundElement }]}>
            <Ionicons name="chatbubble-ellipses-outline" size={13} color={theme.accentText} />
            <Text style={[styles.noteText, { color: theme.textSecondary }]}>
              {`Nhận xét GVCN: ${entry.reviewNote}`}
            </Text>
          </View>
        ) : null}
      </View>

      {/* Footer: Subtle hairline divider + crisp compact social action pills */}
      {hasFooterActions ? (
        <View style={[styles.footer, { borderTopColor: theme.border }]}>
          {onApprove ? (
            <Pressable
              onPress={(e) => {
                e.stopPropagation?.();
                onApprove();
              }}
              hitSlop={4}
              accessibilityRole="button"
              accessibilityLabel="Duyệt ngay"
              style={({ pressed }) => [
                styles.actionPill,
                hasReviewActions && styles.actionPillFlex,
                { backgroundColor: theme.successSoft },
                pressed && styles.pressedSoft,
              ]}>
              <Ionicons name="checkmark-circle" size={15} color={theme.success} />
              <Text style={[styles.actionPillText, { color: theme.success }]}>Duyệt ngay</Text>
            </Pressable>
          ) : null}

          {onReject ? (
            <Pressable
              onPress={(e) => {
                e.stopPropagation?.();
                onReject();
              }}
              hitSlop={4}
              accessibilityRole="button"
              accessibilityLabel="Từ chối"
              style={({ pressed }) => [
                styles.actionPill,
                hasReviewActions && styles.actionPillFlex,
                { backgroundColor: theme.dangerSoft },
                pressed && styles.pressedSoft,
              ]}>
              <Ionicons name="close-circle" size={15} color={theme.danger} />
              <Text style={[styles.actionPillText, { color: theme.danger }]}>Từ chối</Text>
            </Pressable>
          ) : null}

          {onDelete ? (
            <Pressable
              disabled={deleteLoading}
              onPress={(e) => {
                e.stopPropagation?.();
                onDelete();
              }}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={deleteConfirming ? `Xác nhận ${deleteLabel}` : deleteLabel}
              style={({ pressed }) => [
                styles.actionPill,
                hasReviewActions ? null : styles.actionPillCompact,
                {
                  backgroundColor: deleteConfirming ? theme.danger : theme.dangerSoft,
                },
                pressed && styles.pressedSoft,
              ]}>
              {deleteLoading ? (
                <ActivityIndicator size="small" color={theme.danger} />
              ) : (
                <Ionicons
                  name={deleteConfirming ? 'trash' : 'trash-outline'}
                  size={14}
                  color={deleteConfirming ? '#FFFFFF' : theme.danger}
                />
              )}
              <Text
                style={[
                  styles.actionPillText,
                  { color: deleteConfirming ? '#FFFFFF' : theme.danger },
                ]}>
                {deleteLoading
                  ? 'Đang xoá...'
                  : deleteConfirming
                    ? 'Xác nhận xoá?'
                    : deleteLabel}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </>
  );

  const containerStyle = [
    styles.card,
    Shadow.card,
    {
      backgroundColor: theme.card,
      borderColor: theme.border,
    },
  ];

  if (!onPress) {
    return <View style={containerStyle}>{cardInner}</View>;
  }

  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [...containerStyle, pressed && styles.pressedCard]}>
      {cardInner}
    </Pressable>
  );
});

const styles = StyleSheet.create({
  card: {
    borderRadius: 18,
    borderWidth: 1,
    padding: Spacing.three,
    gap: 10,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  headerLead: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minWidth: 0,
  },
  headerTexts: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  studentName: {
    fontSize: 14.5,
    fontWeight: '700',
    flexShrink: 1,
  },
  metaMuted: {
    fontSize: 12.5,
    fontWeight: '500',
  },
  metaSub: {
    fontSize: 12,
    fontWeight: '500',
  },
  kindIconBox: {
    width: 36,
    height: 36,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  pointPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: Radius.pill,
  },
  pointPillText: {
    fontSize: 13,
    fontWeight: '800',
    letterSpacing: -0.2,
  },
  body: {
    gap: 8,
  },
  title: {
    fontSize: 15,
    fontWeight: '700',
    lineHeight: 21,
  },
  description: {
    fontSize: 13.5,
    lineHeight: 19.5,
  },
  chipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
  },
  softChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: Radius.pill,
  },
  softChipText: {
    fontSize: 11.5,
    fontWeight: '700',
  },
  attributionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  attributionText: {
    flex: 1,
    fontSize: 11.5,
    fontWeight: '500',
  },
  noteBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 7,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: Radius.sm,
  },
  noteText: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 17.5,
    fontWeight: '500',
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingTop: 10,
    marginTop: 2,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  actionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: Radius.pill,
    minHeight: 34,
  },
  actionPillFlex: {
    flex: 1,
  },
  actionPillCompact: {
    alignSelf: 'flex-start',
  },
  actionPillText: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  pressedCard: {
    opacity: 0.92,
  },
  pressedSoft: {
    opacity: 0.72,
  },
});
