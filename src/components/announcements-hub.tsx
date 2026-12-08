/**
 * Social Wall "Bảng Tin Lớp 10T4" Hub — Shared by the `Bảng tin` tab
 * (`/bulletin`) and the backward-compatible `/announcements` screen.
 *
 * Preserves 100% of functionality:
 * - Posting by GVCN, Subject Teachers, Editors, and GVCN-assigned Class Officers
 *   (`canPostAnnouncements`), including multi-photos, videos & files to Google Drive.
 * - 3 Visibility Modes (`public`, `selected`, `private`) with live inline Audience
 *   Switcher (`updateAnnouncementAudience`), Read-Receipts (`toggleAnnouncementAcknowledge`
 *   + readers drawer), and inline Discussion Replies (`addAnnouncementReply` /
 *   `removeAnnouncementReply` with 2-tap confirm).
 * - Subject Teacher quick unlock portal for viewers without posting rights.
 */

import Ionicons from '@expo/vector-icons/Ionicons';
import * as Haptics from 'expo-haptics';
import { useLocalSearchParams } from 'expo-router';
import { memo, useCallback, useDeferredValue, useMemo, useRef, useState } from 'react';
import {
  FlatList,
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
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { DatePickerField } from '@/components/ui/date-picker-field';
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
import { Screen } from '@/components/ui/screen';
import { TextField } from '@/components/ui/text-field';
import { useToast } from '@/components/ui/toast';
import { GROUP_PRESETS } from '@/constants/entry-meta';
import {
  MaxContentWidth,
  Radius,
  Spacing,
  TabBarSpace,
  type ThemeColor,
} from '@/constants/theme';
import {
  ANNOUNCEMENT_TAGS,
  ANNOUNCEMENT_TAG_LIST,
  SUBJECT_TEACHER_PRESETS,
} from '@/constants/utilities-meta';
import { useTheme } from '@/hooks/use-theme';
import { useTwoTapConfirm } from '@/hooks/use-two-tap-confirm';
import { formatDate, relativeDay } from '@/lib/date';
import {
  DRIVE_CONFIG,
  buildDriveThumbnailUrl,
  extractDriveFileIdFromUrl,
  getLocalPreviewUri,
} from '@/lib/drive';
import { saveUploadedFilesToGallery } from '@/lib/drive-gallery';
import { shareOrCopyText } from '@/lib/export';
import { stripVietnamese } from '@/lib/intelligence';
import {
  OFFICER_DEPARTMENTS,
  getOfficerDepartmentMeta,
  normalizePositionsList,
  type OfficerDepartmentKey,
} from '@/lib/officer-roles';
import { sanitizeHttpUrl } from '@/lib/url-safety';
import { useAuth } from '@/store/auth-store';
import { useClassStore } from '@/store/class-store';
import { useDecor } from '@/store/decor-store';
import { useSaved } from '@/store/saved-store';
import type {
  Announcement,
  AnnouncementReply,
  AnnouncementTag,
  AnnouncementVisibility,
  DriveAttachment,
  PublicStudentRosterItem,
} from '@/types/models';

type IoniconName = keyof typeof Ionicons.glyphMap;
type HubFilter = 'all' | 'saved' | 'public' | 'selected' | 'private' | 'media' | 'pinned';

const VISIBILITY_OPTIONS: {
  key: AnnouncementVisibility;
  title: string;
  shortTitle: string;
  desc: string;
  icon: IoniconName;
  color: ThemeColor;
  soft: ThemeColor;
}[] = [
  {
    key: 'public',
    title: 'Công khai',
    shortTitle: 'Công khai',
    desc: 'Mọi thành viên trong lớp đều xem được',
    icon: 'globe-outline',
    color: 'success',
    soft: 'successSoft',
  },
  {
    key: 'selected',
    title: 'Chọn thành viên',
    shortTitle: 'Chọn người',
    desc: 'Chỉ thành viên được chọn & GVCN xem',
    icon: 'people-outline',
    color: 'purple',
    soft: 'purpleSoft',
  },
  {
    key: 'private',
    title: 'Không công khai',
    shortTitle: 'Riêng tư',
    desc: 'Riêng tư — chỉ bạn & GVCN xem được',
    icon: 'lock-closed-outline',
    color: 'warning',
    soft: 'warningSoft',
  },
];

function formatShortTimestamp(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => (n < 10 ? `0${n}` : String(n));
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} · ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/* ==================== REUSABLE 3-MODE AUDIENCE SELECTOR ==================== */

function AudienceSelector({
  visibility,
  selectedIds,
  roster,
  compact = false,
  onChangeVisibility,
  onChangeSelectedIds,
}: {
  visibility: AnnouncementVisibility;
  selectedIds: string[];
  roster: PublicStudentRosterItem[];
  compact?: boolean;
  onChangeVisibility: (next: AnnouncementVisibility) => void;
  onChangeSelectedIds: (next: string[]) => void;
}) {
  const theme = useTheme();
  const [search, setSearch] = useState('');

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const activeOption =
    VISIBILITY_OPTIONS.find((opt) => opt.key === visibility) ?? VISIBILITY_OPTIONS[0];

  const filteredRoster = useMemo(() => {
    const q = stripVietnamese(search);
    return roster
      .filter((s) => {
        if (!q) return true;
        const pos = normalizePositionsList(s.positions, s.position).join(' ');
        return stripVietnamese(`${s.name} ${s.code} ${s.group ?? ''} ${pos}`).includes(q);
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'vi'));
  }, [roster, search]);

  const toggleMember = (studentId: string) => {
    if (selectedSet.has(studentId)) {
      onChangeSelectedIds(selectedIds.filter((id) => id !== studentId));
    } else {
      onChangeSelectedIds([...selectedIds, studentId]);
    }
  };

  const toggleGroupShortcut = (groupLabel: string) => {
    const groupMembers = roster.filter(
      (s) => (s.group?.trim().toLowerCase() ?? '') === groupLabel.toLowerCase(),
    );
    if (groupMembers.length === 0) return;
    const allIn = groupMembers.every((m) => selectedSet.has(m.id));
    if (allIn) {
      const drop = new Set(groupMembers.map((m) => m.id));
      onChangeSelectedIds(selectedIds.filter((id) => !drop.has(id)));
    } else {
      const next = new Set(selectedIds);
      for (const m of groupMembers) next.add(m.id);
      onChangeSelectedIds(Array.from(next));
    }
  };

  const toggleOfficersShortcut = () => {
    const officers = roster.filter(
      (s) => Boolean(s.position?.trim()) || Boolean(s.positions && s.positions.length > 0),
    );
    if (officers.length === 0) return;
    const allIn = officers.every((m) => selectedSet.has(m.id));
    if (allIn) {
      const drop = new Set(officers.map((m) => m.id));
      onChangeSelectedIds(selectedIds.filter((id) => !drop.has(id)));
    } else {
      const next = new Set(selectedIds);
      for (const m of officers) next.add(m.id);
      onChangeSelectedIds(Array.from(next));
    }
  };

  return (
    <View style={styles.audienceWrap}>
      <View style={styles.audienceSegmentRow}>
        {VISIBILITY_OPTIONS.map((opt) => {
          const active = visibility === opt.key;
          return (
            <Pressable
              key={opt.key}
              onPress={() => onChangeVisibility(opt.key)}
              accessibilityRole="radio"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`${opt.title}: ${opt.desc}`}
              style={({ pressed }) => [
                styles.visSegmentBtn,
                compact && styles.visSegmentBtnCompact,
                {
                  backgroundColor: active ? theme[opt.soft] : theme.backgroundElement,
                  borderColor: active ? theme[opt.color] : 'transparent',
                },
                pressed && styles.pressedSoft,
              ]}>
              <Ionicons
                name={opt.icon}
                size={14}
                color={active ? theme[opt.color] : theme.textMuted}
              />
              <Text
                style={[
                  styles.visSegmentText,
                  { color: active ? theme[opt.color] : theme.textSecondary },
                ]}
                numberOfLines={1}>
                {opt.shortTitle}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <Text style={[styles.audienceHint, { color: theme.textMuted }]}>
        {activeOption.desc}
      </Text>

      {visibility === 'selected' ? (
        <View
          style={[
            styles.pickerBox,
            { backgroundColor: theme.backgroundElement, borderColor: theme.border },
          ]}>
          <View style={styles.pickerHeadRow}>
            <Text style={[styles.pickerTitle, { color: theme.text }]}>
              Chọn thành viên được xem
            </Text>
            <View style={[styles.countPill, { backgroundColor: theme.purpleSoft }]}>
              <Text style={[styles.countPillText, { color: theme.purple }]}>
                {`${selectedIds.length} đã chọn`}
              </Text>
            </View>
          </View>

          {/* 1-tap Group & Officer Shortcuts */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chips}>
            {GROUP_PRESETS.map((grp) => {
              const members = roster.filter(
                (s) => (s.group?.trim().toLowerCase() ?? '') === grp.toLowerCase(),
              );
              const allIn = members.length > 0 && members.every((m) => selectedSet.has(m.id));
              return (
                <Pressable
                  key={grp}
                  onPress={() => toggleGroupShortcut(grp)}
                  hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                  accessibilityRole="button"
                  accessibilityLabel={`Chọn nhanh ${grp}`}
                  style={({ pressed }) => [
                    styles.shortcutPill,
                    {
                      backgroundColor: allIn ? theme.purple : theme.card,
                      borderColor: allIn ? theme.purple : theme.border,
                    },
                    pressed && styles.pressedSoft,
                  ]}>
                  <Text
                    style={[
                      styles.shortcutPillText,
                      { color: allIn ? '#FFFFFF' : theme.textSecondary },
                    ]}>
                    {`${grp} (${members.length})`}
                  </Text>
                </Pressable>
              );
            })}
            <Pressable
              onPress={toggleOfficersShortcut}
              hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
              accessibilityRole="button"
              accessibilityLabel="Chọn nhanh Ban cán sự"
              style={({ pressed }) => [
                styles.shortcutPill,
                { backgroundColor: theme.accentSoft, borderColor: 'transparent' },
                pressed && styles.pressedSoft,
              ]}>
              <Text style={[styles.shortcutPillText, { color: theme.accentText }]}>
                Ban cán sự
              </Text>
            </Pressable>
            {selectedIds.length > 0 ? (
              <Pressable
                onPress={() => onChangeSelectedIds([])}
                hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                accessibilityRole="button"
                accessibilityLabel="Bỏ chọn hết thành viên"
                style={({ pressed }) => [
                  styles.shortcutPill,
                  { backgroundColor: theme.dangerSoft, borderColor: 'transparent' },
                  pressed && styles.pressedSoft,
                ]}>
                <Text style={[styles.shortcutPillText, { color: theme.danger }]}>
                  Bỏ chọn hết
                </Text>
              </Pressable>
            ) : null}
          </ScrollView>

          <TextField
            icon={'search'}
            placeholder={'Tìm thành viên theo tên, Số ID, tổ, chức vụ...'}
            value={search}
            onChangeText={setSearch}
            clearable
          />

          {filteredRoster.length === 0 ? (
            <Text style={{ color: theme.textMuted, fontSize: 12 }}>
              Không tìm thấy thành viên phù hợp.
            </Text>
          ) : (
            <View style={styles.memberChipWrap}>
              {filteredRoster.map((member) => {
                const picked = selectedSet.has(member.id);
                const posList = normalizePositionsList(member.positions, member.position);
                const metaLine = [member.group || null, posList[0] || null]
                  .filter(Boolean)
                  .join(' · ');
                return (
                  <Pressable
                    key={member.id}
                    onPress={() => toggleMember(member.id)}
                    hitSlop={{ top: 5, bottom: 5, left: 4, right: 4 }}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: picked }}
                    accessibilityLabel={`Chọn ${member.name}`}
                    style={({ pressed }) => [
                      styles.memberChip,
                      {
                        backgroundColor: picked ? theme.purpleSoft : theme.card,
                        borderColor: picked ? theme.purple : theme.border,
                      },
                      pressed && styles.pressedSoft,
                    ]}>
                    <Ionicons
                      name={picked ? 'checkmark-circle' : 'ellipse-outline'}
                      size={15}
                      color={picked ? theme.purple : theme.textMuted}
                    />
                    <View style={styles.memberChipTexts}>
                      <Text
                        style={[
                          styles.memberChipName,
                          { color: picked ? theme.purple : theme.text },
                        ]}
                        numberOfLines={1}>
                        {member.name}
                      </Text>
                      {metaLine ? (
                        <Text
                          style={{ color: theme.textMuted, fontSize: 10 }}
                          numberOfLines={1}>
                          {metaLine}
                        </Text>
                      ) : null}
                    </View>
                  </Pressable>
                );
              })}
            </View>
          )}
        </View>
      ) : null}
    </View>
  );
}

/* ==================== SOCIAL WALL COMPOSER ==================== */

function AnnouncementComposer({
  initialTitle,
  initialBody,
  initialTag,
  initialDept,
  initialEventDate,
  initialEventId,
  onPublished,
  onClose,
}: {
  initialTitle: string;
  initialBody: string;
  initialTag: AnnouncementTag;
  initialDept: OfficerDepartmentKey | null;
  initialEventDate: string | null;
  initialEventId: string | null;
  onPublished: () => void;
  onClose: () => void;
}) {
  const auth = useAuth();
  const theme = useTheme();
  const { showToast } = useToast();
  const {
    classInfo,
    classRosterPublic,
    memberRole,
    isTeacher,
    isSubjectTeacher,
    isOfficer,
    isClassMonitor,
    officerPositionLabel,
    currentStudent,
    currentStudentId,
    subjectName,
    addAnnouncement,
    deleteUploadedFileEverywhere,
  } = useClassStore();

  const isOfficerPublisher = !isTeacher && !isSubjectTeacher && isOfficer;
  const subjectTeacherActorLabel = (() => {
    const base = auth.profile?.displayName?.trim() || 'GV Bộ môn';
    return subjectName ? `${base} (${subjectName})` : base;
  })();

  const [title, setTitle] = useState(initialTitle);
  const [content, setContent] = useState(initialBody);
  const [tag, setTag] = useState<AnnouncementTag>(initialTag);
  const [composerDept, setComposerDept] = useState<OfficerDepartmentKey | null>(initialDept);
  const [composerSubject, setComposerSubject] = useState<string>(
    subjectName || SUBJECT_TEACHER_PRESETS[0].subject,
  );
  const [composerAuthor, setComposerAuthor] = useState<string>(
    auth.profile?.displayName?.trim() || classInfo.teacherName,
  );
  const [eventDate, setEventDate] = useState<string | null>(initialEventDate);
  const [pinned, setPinned] = useState(isTeacher);
  const [visibility, setVisibility] = useState<AnnouncementVisibility>('public');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [attachments, setAttachments] = useState<DriveAttachmentItem[]>([]);
  const [showMoreOptions, setShowMoreOptions] = useState(Boolean(initialEventDate));
  const uploadedFilesRef = useRef<Map<string, UploadedDriveFile>>(new Map());

  const actorDisplayName = isTeacher
    ? composerAuthor.trim() || auth.profile?.displayName?.trim() || classInfo.teacherName
    : isSubjectTeacher
      ? subjectTeacherActorLabel
      : currentStudent?.name || auth.profile?.displayName?.trim() || officerPositionLabel || 'Ban cán sự';

  const roleBadgeLabel = isTeacher
    ? 'GV Chủ nhiệm'
    : isSubjectTeacher
      ? `GV ${composerSubject}`
      : officerPositionLabel || 'Ban cán sự';
  const roleBadgeColor: ThemeColor = isSubjectTeacher
    ? 'success'
    : isOfficerPublisher
      ? 'purple'
      : 'accentText';
  const roleBadgeSoft: ThemeColor = isSubjectTeacher
    ? 'successSoft'
    : isOfficerPublisher
      ? 'purpleSoft'
      : 'accentSoft';

  const handleAttachmentSelectionStart = (pending: PendingUploadPreview[]) => {
    const optimistic: DriveAttachmentItem[] = pending.map((p) => ({
      id: p.tempId,
      name: p.fileName,
      url: '',
      thumbnailUrl: p.localUri ?? null,
      localUri: p.localUri ?? null,
      mimeType: p.mimeType,
      sizeBytes: p.sizeBytes,
      kind: p.kind === 'image' ? 'photo' : p.kind,
      pending: true,
    }));
    setAttachments((prev) => [...prev, ...optimistic]);
  };

  const handleAttachmentItemUploaded = (f: UploadedDriveFile, tempId: string) => {
    uploadedFilesRef.current.set(f.id, f);
    const confirmed: DriveAttachmentItem = {
      id: f.id,
      name: f.name,
      url: f.url,
      thumbnailUrl: f.thumbnailUrl,
      localUri: getLocalPreviewUri(f.id),
      downloadUrl: f.downloadUrl,
      mimeType: f.mimeType,
      sizeBytes: f.sizeBytes,
      kind: f.kind,
      pending: false,
    };
    setAttachments((prev) => {
      const exists = prev.some((a) => a.id === tempId);
      if (exists) {
        return prev.map((a) => (a.id === tempId ? confirmed : a));
      }
      return [...prev, confirmed];
    });
  };

  const handleAttachmentItemFailed = (tempId: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== tempId));
  };

  const handleAttachmentUploaded = (files: UploadedDriveFile[]) => {
    if (files.length > 0) {
      showToast(`Đã đính kèm ${files.length} ảnh/tệp!`);
    }
  };

  const handleRemoveDraftAttachment = async (id: string) => {
    const target = attachments.find((a) => a.id === id);
    uploadedFilesRef.current.delete(id);
    setAttachments((prev) => prev.filter((a) => a.id !== id));
    if (target && !target.pending) {
      const driveFileId = extractDriveFileIdFromUrl(target.url) || target.id;
      try {
        const res = await deleteUploadedFileEverywhere({
          driveFileId,
          fileUrl: target.url,
          fileName: target.name,
        });
        if (res.ok) {
          showToast('Đã xoá tệp đính kèm khỏi bài soạn & Google Drive', 'info');
        } else {
          showToast(
            'Đã gỡ tệp khỏi bài soạn (chưa xoá được bản lưu trên Google Drive)',
            'warning',
          );
        }
      } catch {
        showToast('Đã gỡ tệp khỏi bài soạn (chưa xoá được bản lưu trên Google Drive)', 'warning');
      }
    }
  };

  const handlePublish = () => {
    const trimmedTitle = title.trim();
    const trimmedContent = content.trim();
    if (!trimmedTitle && !trimmedContent && attachments.length === 0) {
      showToast('Hãy nhập nội dung tin nhắn hoặc đính kèm ảnh/tệp trước khi đăng', 'warning');
      return;
    }
    if (attachments.some((a) => a.pending)) {
      showToast('Đợi vài giây để ảnh/tệp hoàn tất đồng bộ lên Drive nhé!', 'info');
      return;
    }
    if (visibility === 'selected' && selectedIds.length === 0) {
      showToast(
        'Hãy chọn ít nhất 1 thành viên được xem (hoặc chuyển sang Không công khai)',
        'warning',
      );
      return;
    }

    const autoTitle =
      trimmedTitle ||
      (trimmedContent
        ? trimmedContent.length > 60
          ? `${trimmedContent.slice(0, 60)}…`
          : trimmedContent
        : 'Chia sẻ ảnh / tệp tin');

    const cleanAttachments: DriveAttachment[] = attachments.map(
      ({ pending: _p, localUri: _l, ...rest }) => rest,
    );
    const effectiveSubject = isSubjectTeacher
      ? subjectName || composerSubject.trim() || 'Bộ môn'
      : tag === 'subject'
        ? composerSubject.trim() || null
        : null;
    const effectiveAuthor = actorDisplayName;

    const effectiveAuthorRole: Announcement['authorRole'] = isTeacher
      ? 'teacher'
      : isSubjectTeacher
        ? 'subject_teacher'
        : isOfficerPublisher
          ? 'officer'
          : 'editor';

    addAnnouncement({
      title: autoTitle,
      content:
        trimmedContent ||
        (cleanAttachments.length > 0 ? `Đã chia sẻ ${cleanAttachments.length} tệp đính kèm.` : autoTitle),
      tag,
      eventDate,
      eventId: initialEventId,
      pinned: isTeacher || isClassMonitor ? pinned : false,
      author: effectiveAuthor,
      subject: effectiveSubject,
      authorRole: effectiveAuthorRole,
      authorStudentId: isTeacher || isSubjectTeacher ? null : currentStudentId,
      department: composerDept,
      authorPosition: isOfficerPublisher ? officerPositionLabel : null,
      attachments: cleanAttachments,
      visibility,
      visibleToStudentIds: visibility === 'selected' ? selectedIds : [],
    });

    // Strictly publish attachments to the public class gallery ONLY for 'public' posts
    if (visibility === 'public' && cleanAttachments.length > 0) {
      const publicFiles = cleanAttachments
        .map((att) => uploadedFilesRef.current.get(att.id))
        .filter((f): f is UploadedDriveFile => Boolean(f));
      if (publicFiles.length > 0) {
        void saveUploadedFilesToGallery(publicFiles, {
          uploaderName: effectiveAuthor,
          uploaderRole: memberRole,
          uploaderSubject: isSubjectTeacher ? effectiveSubject : null,
          caption: autoTitle,
          category: publicFiles.every((f) => f.kind === 'photo') ? 'class_photo' : 'lecture',
        }).catch(() => {});
      }
    }
    uploadedFilesRef.current.clear();

    if (Platform.OS !== 'web') {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    }

    showToast(
      visibility === 'private'
        ? 'Đã lưu tin riêng tư (chỉ bạn & GVCN xem được)!'
        : visibility === 'selected'
          ? `Đã gửi tin tới ${selectedIds.length} thành viên được chọn!`
          : `Đã đăng công khai lên Bảng tin lớp ${classInfo.name}!`,
    );
    onPublished();
  };

  const publishBtnLabel =
    visibility === 'private'
      ? 'Đăng riêng tư'
      : visibility === 'selected'
        ? `Gửi ${selectedIds.length} người`
        : 'Đăng bài viết';

  return (
    <Card style={styles.composer}>
      {/* Composer Header: Author Avatar + Role Pill + Close */}
      <View style={styles.compHead}>
        <View style={styles.compAuthorLead}>
          <Avatar name={actorDisplayName} size={36} />
          <View style={styles.flex}>
            <View style={styles.compAuthorRow}>
              <Text style={[styles.compAuthorName, { color: theme.text }]} numberOfLines={1}>
                {actorDisplayName}
              </Text>
              <View style={[styles.rolePill, { backgroundColor: theme[roleBadgeSoft] }]}>
                <Text style={[styles.rolePillText, { color: theme[roleBadgeColor] }]}>
                  {roleBadgeLabel}
                </Text>
              </View>
            </View>
            <Text style={{ color: theme.textMuted, fontSize: 11.5 }}>
              Tạo bài viết / thông báo mới
            </Text>
          </View>
        </View>
        <Pressable
          onPress={onClose}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="Đóng khung soạn bài viết"
          style={({ pressed }) => [
            styles.closeCircleBtn,
            { backgroundColor: theme.backgroundElement },
            pressed && styles.pressedSoft,
          ]}>
          <Ionicons name="close" size={17} color={theme.textSecondary} />
        </Pressable>
      </View>

      {/* Clean Social Inputs */}
      <View
        style={[
          styles.composerInputBox,
          { backgroundColor: theme.backgroundElement, borderColor: theme.border },
        ]}>
        <TextInput
          value={title}
          onChangeText={setTitle}
          placeholder="Tiêu đề ngắn (tuỳ chọn)..."
          placeholderTextColor={theme.textMuted}
          style={[styles.composerTitleInput, { color: theme.text }]}
        />
        <View style={[styles.inputHairline, { backgroundColor: theme.border }]} />
        <TextInput
          value={content}
          onChangeText={setContent}
          placeholder={`Bạn muốn thông báo hoặc chia sẻ gì với lớp ${classInfo.name}?`}
          placeholderTextColor={theme.textMuted}
          multiline
          textAlignVertical="top"
          style={[styles.composerBodyInput, { color: theme.text }]}
        />
      </View>

      {/* Clean Tag Selector Pills */}
      <View style={styles.blockGap}>
        <Text style={[styles.fieldLabel, { color: theme.textMuted }]}>Chủ đề bài viết</Text>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chips}>
          {ANNOUNCEMENT_TAG_LIST.map((t) => {
            const meta = ANNOUNCEMENT_TAGS[t];
            const active = tag === t;
            return (
              <Pressable
                key={t}
                onPress={() => setTag(t)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={({ pressed }) => [
                  styles.tagOptionPill,
                  {
                    backgroundColor: active ? theme[meta.soft] : theme.backgroundElement,
                    borderColor: active ? theme[meta.color] : 'transparent',
                  },
                  pressed && styles.pressedSoft,
                ]}>
                <Ionicons
                  name={meta.icon}
                  size={13}
                  color={active ? theme[meta.color] : theme.textMuted}
                />
                <Text
                  style={[
                    styles.tagOptionText,
                    { color: active ? theme[meta.color] : theme.textSecondary },
                  ]}>
                  {meta.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {/* Subject Selector (when Subject Teacher or tag === 'subject') */}
      {isSubjectTeacher || tag === 'subject' ? (
        <View style={styles.blockGap}>
          <Text style={[styles.fieldLabel, { color: theme.textMuted }]}>Môn học gắn thẻ</Text>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chips}>
            {SUBJECT_TEACHER_PRESETS.map((item) => (
              <Chip
                key={item.subject}
                label={`${item.emoji} ${item.subject}`}
                selected={composerSubject === item.subject}
                onPress={() => setComposerSubject(item.subject)}
              />
            ))}
          </ScrollView>
        </View>
      ) : null}

      {/* Drive Attachment Uploader */}
      <View style={styles.blockGap}>
        <Text style={[styles.fieldLabel, { color: theme.textMuted }]}>
          {`Ảnh, video & tệp Drive (${DRIVE_CONFIG.folderName})`}
        </Text>
        <DriveUploadButton
          mode={'both'}
          compact
          multiple
          mediaLabel={'Chọn ảnh / video'}
          fileLabel={'Chọn tệp / tài liệu'}
          uploaderName={composerAuthor.trim() || classInfo.teacherName}
          uploaderRole={memberRole}
          category={'lecture'}
          onSelectionStart={handleAttachmentSelectionStart}
          onItemUploaded={handleAttachmentItemUploaded}
          onItemFailed={handleAttachmentItemFailed}
          onUploaded={handleAttachmentUploaded}
        />
        <DriveAttachmentList
          attachments={attachments}
          editable
          confirmBeforeRemove
          onRemove={(id) => void handleRemoveDraftAttachment(id)}
        />
        {visibility !== 'public' ? (
          <View
            style={[
              styles.privateDriveHint,
              { backgroundColor: theme.warningSoft, borderColor: `${theme.warning}35` },
            ]}>
            <Ionicons name="information-circle-outline" size={14} color={theme.warning} />
            <Text style={[styles.privateDriveHintText, { color: theme.warning }]}>
              {`Lưu ý: Tệp đính kèm không hiển thị trên Kho ảnh công khai, nhưng vẫn lưu trong Google Drive lớp (${DRIVE_CONFIG.folderName}) — không đính kèm tài liệu mật.`}
            </Text>
          </View>
        ) : null}
      </View>

      {/* 3-Mode Visibility & Audience Selector */}
      <View style={styles.blockGap}>
        <Text style={[styles.fieldLabel, { color: theme.textMuted }]}>Quyền xem bài viết</Text>
        <AudienceSelector
          visibility={visibility}
          selectedIds={selectedIds}
          roster={classRosterPublic}
          onChangeVisibility={setVisibility}
          onChangeSelectedIds={setSelectedIds}
        />
      </View>

      {/* Compact Optional Settings Toggle (Department, Event Date, Author Name) */}
      <View style={styles.compExtraRow}>
        {isTeacher || isClassMonitor ? (
          <Pressable
            onPress={() => setPinned((p) => !p)}
            accessibilityRole="switch"
            accessibilityState={{ checked: pinned }}
            accessibilityLabel="Ghim lên đầu bảng tin"
            style={({ pressed }) => [
              styles.inlineTogglePill,
              {
                backgroundColor: pinned ? theme.accentSoft : theme.backgroundElement,
              },
              pressed && styles.pressedSoft,
            ]}>
            <Ionicons
              name={pinned ? 'pin' : 'pin-outline'}
              size={14}
              color={pinned ? theme.accentText : theme.textSecondary}
            />
            <Text
              style={[
                styles.inlineToggleText,
                { color: pinned ? theme.accentText : theme.textSecondary },
              ]}>
              {pinned ? 'Đang ghim' : 'Ghim bài'}
            </Text>
          </Pressable>
        ) : null}

        <Pressable
          onPress={() => setShowMoreOptions((v) => !v)}
          accessibilityRole="button"
          accessibilityLabel="Mở tuỳ chọn thêm cho bài viết"
          style={({ pressed }) => [
            styles.inlineTogglePill,
            {
              backgroundColor: showMoreOptions ? theme.accentSoft : theme.backgroundElement,
            },
            pressed && styles.pressedSoft,
          ]}>
          <Ionicons
            name="options-outline"
            size={14}
            color={showMoreOptions ? theme.accentText : theme.textSecondary}
          />
          <Text
            style={[
              styles.inlineToggleText,
              { color: showMoreOptions ? theme.accentText : theme.textSecondary },
            ]}>
            {showMoreOptions ? 'Ẩn tuỳ chọn' : 'Ngày & phòng ban'}
          </Text>
        </Pressable>
      </View>

      {showMoreOptions ? (
        <View
          style={[
            styles.moreOptionsBox,
            { backgroundColor: theme.backgroundElement, borderColor: theme.border },
          ]}>
          {!isSubjectTeacher ? (
            <View style={styles.blockGap}>
              <Text style={[styles.fieldLabel, { color: theme.textMuted }]}>
                Phòng ban / Ban chuyên trách
              </Text>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.chips}>
                <Chip
                  label={'Chung cả lớp'}
                  selected={composerDept === null}
                  onPress={() => setComposerDept(null)}
                />
                {OFFICER_DEPARTMENTS.map((dept) => (
                  <Chip
                    key={dept.key}
                    label={dept.short}
                    icon={dept.icon as IoniconName}
                    selected={composerDept === dept.key}
                    onPress={() => setComposerDept(dept.key)}
                  />
                ))}
              </ScrollView>
            </View>
          ) : null}

          {isTeacher ? (
            <TextField
              label={'Tên giáo viên đăng tin'}
              icon={'person-outline'}
              value={composerAuthor}
              onChangeText={setComposerAuthor}
            />
          ) : null}

          <DatePickerField
            label={'Ngày kiểm tra / Hạn nộp / Sự kiện (tuỳ chọn)'}
            value={eventDate}
            onChange={setEventDate}
            clearable
            onClear={() => setEventDate(null)}
          />
        </View>
      ) : null}

      {/* Primary Blue Post Button */}
      <Pressable
        onPress={handlePublish}
        accessibilityRole="button"
        accessibilityLabel={publishBtnLabel}
        style={({ pressed }) => [
          styles.primaryPostBtn,
          { backgroundColor: theme.accent },
          pressed && styles.pressedSoft,
        ]}>
        <Ionicons
          name={
            visibility === 'private'
              ? 'lock-closed'
              : visibility === 'selected'
                ? 'people'
                : 'send'
          }
          size={16}
          color={theme.accentOnFill}
        />
        <Text style={[styles.primaryPostBtnText, { color: theme.accentOnFill }]}>
          {publishBtnLabel}
        </Text>
      </Pressable>
    </Card>
  );
}

/* ==================== ISOLATED REPLY COMPOSER & LIST HELPERS ==================== */

const keyByAnnouncementId = (item: Announcement) => item.id;

const ListItemGap = memo(function ListItemGap() {
  return <View style={styles.itemGap} />;
});

/**
 * Isolated reply input so typing a message never re-renders the announcements
 * feed or any sibling post card.
 */
const AnnouncementReplyComposer = memo(function AnnouncementReplyComposer({
  announcementId,
  onSend,
}: {
  announcementId: string;
  onSend: (announcementId: string, text: string) => void;
}) {
  const theme = useTheme();
  const [draft, setDraft] = useState('');
  const trimmed = draft.trim();

  const submit = useCallback(() => {
    const clean = draft.trim();
    if (!clean) return;
    onSend(announcementId, clean);
    setDraft('');
  }, [announcementId, draft, onSend]);

  return (
    <View
      style={[
        styles.replyComposerRow,
        { backgroundColor: theme.card, borderColor: theme.border },
      ]}>
      <TextInput
        value={draft}
        onChangeText={setDraft}
        placeholder={'Viết bình luận hoặc phản hồi...'}
        placeholderTextColor={theme.textMuted}
        returnKeyType="send"
        onSubmitEditing={submit}
        style={[styles.replyInput, { color: theme.text }]}
      />
      <Pressable
        disabled={!trimmed}
        onPress={submit}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel="Gửi tin nhắn phản hồi"
        style={({ pressed }) => [
          styles.replySendBtn,
          {
            backgroundColor: trimmed ? theme.accent : theme.backgroundElement,
          },
          pressed && styles.pressedSoft,
        ]}>
        <Ionicons
          name="send"
          size={14}
          color={trimmed ? theme.accentOnFill : theme.textMuted}
        />
      </Pressable>
    </View>
  );
});

/* ==================== MAIN SHARED HUB COMPONENT ==================== */

export function AnnouncementsHub({
  withTabBar = false,
  showBackButton = false,
}: {
  withTabBar?: boolean;
  showBackButton?: boolean;
}) {
  const params = useLocalSearchParams<{
    prefillTitle?: string;
    prefillBody?: string;
    prefillDept?: string;
    prefillTag?: string;
    prefillEventDate?: string;
    prefillEventId?: string;
  }>();

  const auth = useAuth();
  const decor = useDecor();
  const { items: savedVaultItems, isSaved, toggleSaved, removeSaved } = useSaved();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { showToast } = useToast();

  const {
    announcements,
    classRosterPublic,
    classInfo,
    voterKey,
    currentStudent,
    currentStudentId,
    isTeacher,
    isSubjectTeacher,
    isOfficer,
    isClassMonitor,
    officerPositionLabel,
    defaultDepartment,
    subjectName,
    canPostAnnouncements,
    togglePinAnnouncement,
    likeAnnouncement,
    removeAnnouncement,
    removeAnnouncementAttachment,
    updateAnnouncementAudience,
    toggleAnnouncementAcknowledge,
    addAnnouncementReply,
    removeAnnouncementReply,
    pullNow,
  } = useClassStore();

  const isOfficerPublisher = !isTeacher && !isSubjectTeacher && isOfficer && canPostAnnouncements;
  const ackKey = currentStudentId ?? voterKey;

  const prefillSig =
    params.prefillTitle ||
    params.prefillBody ||
    params.prefillEventId ||
    params.prefillEventDate
      ? [
          params.prefillTitle ?? '',
          params.prefillBody ?? '',
          params.prefillDept ?? '',
          params.prefillTag ?? '',
          params.prefillEventDate ?? '',
          params.prefillEventId ?? '',
        ].join('||')
      : '';

  const [composerToggle, setComposerToggle] = useState<{ sig: string; open: boolean }>({
    sig: prefillSig,
    open: Boolean(prefillSig && canPostAnnouncements),
  });
  const composerOpen =
    composerToggle.sig === prefillSig
      ? composerToggle.open
      : Boolean(prefillSig && canPostAnnouncements);

  const setComposerOpen = (next: boolean) => {
    setComposerToggle({ sig: prefillSig, open: next });
  };

  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [filter, setFilter] = useState<HubFilter>('all');
  const [tagFilter, setTagFilter] = useState<'all' | AnnouncementTag>('all');
  const [likedIds, setLikedIds] = useState<Record<string, boolean>>({});
  const [deletingAttachmentIds, setDeletingAttachmentIds] = useState<Record<string, boolean>>({});

  // Inline post menu, audience editor, readers drawer & reply threads
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [editingAudienceId, setEditingAudienceId] = useState<string | null>(null);
  const [audienceDraftVis, setAudienceDraftVis] = useState<AnnouncementVisibility>('public');
  const [audienceDraftIds, setAudienceDraftIds] = useState<string[]>([]);
  const [openReadersId, setOpenReadersId] = useState<string | null>(null);
  const [openRepliesIds, setOpenRepliesIds] = useState<Record<string, boolean>>({});

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await pullNow();
    } finally {
      setRefreshing(false);
    }
  }, [pullNow]);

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

  const listContentStyle = useMemo(
    () => [
      styles.listContent,
      {
        paddingTop: insets.top + Spacing.three,
        paddingBottom: withTabBar
          ? TabBarSpace + insets.bottom
          : Math.max(24, insets.bottom + Spacing.three),
      },
    ],
    [insets.top, insets.bottom, withTabBar],
  );

  // 2-tap safe deletion for announcements AND replies
  const { isArmed: isDeleteArmed, armOrConfirm: armOrConfirmTwoTap } = useTwoTapConfirm(3_500);

  // Subject teacher quick unlock portal (for viewers without post access)
  const [portalOpen, setPortalOpen] = useState(false);
  const [portalSubject, setPortalSubject] = useState(
    subjectName || SUBJECT_TEACHER_PRESETS[0].subject,
  );
  const [portalCustomSubject, setPortalCustomSubject] = useState('');
  const [portalLoginId, setPortalLoginId] = useState('');
  const [portalName, setPortalName] = useState(auth.profile?.displayName ?? '');
  const [portalPassword, setPortalPassword] = useState('');
  const [showPortalPass, setShowPortalPass] = useState(false);
  const [portalError, setPortalError] = useState<string | null>(null);

  const rosterById = useMemo(
    () => new Map(classRosterPublic.map((s) => [s.id, s])),
    [classRosterPublic],
  );

  const counts = useMemo(() => {
    let pub = 0;
    let sel = 0;
    let priv = 0;
    let media = 0;
    let pinned = 0;
    let saved = 0;
    for (const a of announcements) {
      const vis = a.visibility ?? 'public';
      if (vis === 'public') pub += 1;
      else if (vis === 'selected') sel += 1;
      else if (vis === 'private') priv += 1;
      if ((a.attachments?.length ?? 0) > 0) media += 1;
      if (a.pinned) pinned += 1;
      if (isSaved('announcement', a.id)) saved += 1;
    }
    return {
      all: announcements.length,
      saved,
      public: pub,
      selected: sel,
      private: priv,
      media,
      pinned,
    };
  }, [announcements, isSaved]);

  const visibleList = useMemo(() => {
    const q = stripVietnamese(deferredQuery);
    return announcements.filter((item) => {
      const vis = item.visibility ?? 'public';
      if (filter === 'saved' && !isSaved('announcement', item.id)) return false;
      if (filter === 'public' && vis !== 'public') return false;
      if (filter === 'selected' && vis !== 'selected') return false;
      if (filter === 'private' && vis !== 'private') return false;
      if (filter === 'media' && (item.attachments?.length ?? 0) === 0) return false;
      if (filter === 'pinned' && !item.pinned) return false;
      if (tagFilter !== 'all' && item.tag !== tagFilter) return false;
      if (!q) return true;
      const tagLabel = ANNOUNCEMENT_TAGS[item.tag]?.label ?? '';
      const attNames = (item.attachments ?? []).map((a) => a.name).join(' ');
      const replyTexts = (item.replies ?? []).map((r) => `${r.authorName} ${r.content}`).join(' ');
      return stripVietnamese(
        `${item.title} ${item.content} ${tagLabel} ${item.author} ${item.authorPosition ?? ''} ${item.subject ?? ''} ${attNames} ${replyTexts}`,
      ).includes(q);
    });
  }, [announcements, filter, tagFilter, deferredQuery, isSaved]);

  const resolvedPrefillTag: AnnouncementTag =
    params.prefillTag && ANNOUNCEMENT_TAG_LIST.includes(params.prefillTag as AnnouncementTag)
      ? (params.prefillTag as AnnouncementTag)
      : isSubjectTeacher
        ? 'subject'
        : isOfficerPublisher
          ? 'event'
          : 'important';

  const resolvedPrefillDept: OfficerDepartmentKey | null =
    getOfficerDepartmentMeta(params.prefillDept)?.key ??
    defaultDepartment ??
    (isTeacher ? 'class_board' : null);

  const subjectTeacherActorLabel = (() => {
    const base = auth.profile?.displayName?.trim() || 'GV Bộ môn';
    return subjectName ? `${base} (${subjectName})` : base;
  })();

  const currentUserDisplayName =
    auth.profile?.displayName?.trim() ||
    currentStudent?.name ||
    (isTeacher ? classInfo.teacherName : 'Thành viên');

  const currentRoleLabel = isTeacher
    ? 'GV Chủ nhiệm'
    : isSubjectTeacher
      ? `GV ${subjectName ?? 'Bộ môn'}`
      : isOfficerPublisher
        ? officerPositionLabel || 'Ban cán sự'
        : 'Thành viên lớp';

  const isAuthorOf = (item: Announcement): boolean => {
    if (currentStudentId && item.authorStudentId === currentStudentId) {
      return true;
    }
    if (
      isSubjectTeacher &&
      item.authorRole === 'subject_teacher' &&
      item.author === subjectTeacherActorLabel
    ) {
      return true;
    }
    return false;
  };

  const canManageItem = (item: Announcement): boolean => {
    return isTeacher || isClassMonitor || isAuthorOf(item);
  };

  const canDeleteReply = (item: Announcement, reply: AnnouncementReply): boolean => {
    if (isTeacher || isClassMonitor || isAuthorOf(item)) return true;
    if (currentStudentId && reply.authorStudentId === currentStudentId) {
      return true;
    }
    if (
      isSubjectTeacher &&
      reply.authorRole === 'subject_teacher' &&
      reply.authorName === subjectTeacherActorLabel
    ) {
      return true;
    }
    return false;
  };

  const armOrConfirmDelete = (key: string, warnMessage: string, onConfirmed: () => void) => {
    const wasArmed = isDeleteArmed(key);
    armOrConfirmTwoTap(key, onConfirmed);
    if (!wasArmed) {
      if (Platform.OS !== 'web') {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      }
      showToast(warnMessage, 'warning');
    }
  };

  const handleOpenAudienceEditor = (item: Announcement) => {
    if (editingAudienceId === item.id) {
      setEditingAudienceId(null);
      return;
    }
    setEditingAudienceId(item.id);
    setAudienceDraftVis(item.visibility ?? 'public');
    setAudienceDraftIds(item.visibleToStudentIds ?? []);
  };

  const handleSaveAudience = (announcementId: string) => {
    if (audienceDraftVis === 'selected' && audienceDraftIds.length === 0) {
      showToast('Hãy chọn ít nhất 1 thành viên được xem', 'warning');
      return;
    }
    updateAnnouncementAudience(
      announcementId,
      audienceDraftVis,
      audienceDraftVis === 'selected' ? audienceDraftIds : [],
    );
    setEditingAudienceId(null);
    setOpenMenuId(null);
    showToast(
      audienceDraftVis === 'public'
        ? 'Đã đổi bài đăng sang Công khai'
        : audienceDraftVis === 'private'
          ? 'Đã đổi bài đăng sang Không công khai'
          : `Đã cập nhật quyền xem cho ${audienceDraftIds.length} thành viên`,
      'info',
    );
  };

  const handleLike = (id: string) => {
    if (likedIds[id]) return;
    if (Platform.OS !== 'web') Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setLikedIds((prev) => ({ ...prev, [id]: true }));
    likeAnnouncement(id);
    decor.recordMissionProgress('like_announcement', 1);
  };

  const handleAcknowledge = (id: string, alreadyAcked: boolean) => {
    if (Platform.OS !== 'web') Haptics.selectionAsync().catch(() => {});
    toggleAnnouncementAcknowledge(id);
    showToast(alreadyAcked ? 'Đã bỏ đánh dấu Đã xem' : 'Đã xác nhận xem thông tin ✓', 'info');
  };

  const handleToggleSavePost = (item: Announcement) => {
    const tagMeta = ANNOUNCEMENT_TAGS[item.tag] ?? ANNOUNCEMENT_TAGS.important;
    const firstPhoto = (item.attachments ?? []).find((a) => a.kind === 'photo');
    let previewImg: string | undefined;
    if (firstPhoto) {
      previewImg = sanitizeHttpUrl(firstPhoto.thumbnailUrl);
      if (!previewImg) {
        const fileId = extractDriveFileIdFromUrl(firstPhoto.url);
        if (fileId) {
          previewImg = sanitizeHttpUrl(buildDriveThumbnailUrl(fileId, 800));
        }
      }
    }
    const savedNow = toggleSaved({
      kind: 'announcement',
      refId: item.id,
      title: item.title,
      subtitle: [item.author, tagMeta.label, item.subject ? `Môn ${item.subject}` : null]
        .filter(Boolean)
        .join(' · '),
      preview:
        item.content && item.content.trim() !== item.title.trim()
          ? item.content.trim()
          : undefined,
      author: item.author,
      imageUrl: previewImg,
      route: '/announcements',
      tag: item.tag === 'exam' ? 'exam' : 'important',
    });
    if (Platform.OS !== 'web') Haptics.selectionAsync().catch(() => {});
    showToast(
      savedNow ? 'Đã lưu thông báo vào Kho Đã Lưu' : 'Đã bỏ lưu thông báo',
      savedNow ? 'success' : 'info',
    );
  };

  const handleSharePost = async (item: Announcement) => {
    const shareText = [
      `📢 ${item.title}`,
      item.content && item.content.trim() !== item.title.trim() ? item.content.trim() : null,
      item.eventDate ? `📅 ${relativeDay(item.eventDate)} (${formatDate(item.eventDate)})` : null,
      `— ${item.author} · Lớp ${classInfo.name}`,
    ]
      .filter(Boolean)
      .join('\n\n');
    const res = await shareOrCopyText(shareText, item.title);
    if (res === 'copied') {
      showToast('Đã sao chép nội dung thông báo!', 'success');
    } else if (res === 'shared') {
      showToast('Đã mở chia sẻ thông báo!', 'success');
    } else {
      showToast('Không thể sao chép nội dung lúc này', 'warning');
    }
  };

  const handleSendReply = useCallback(
    (announcementId: string, content: string) => {
      const draft = content.trim();
      if (!draft) return;
      addAnnouncementReply(announcementId, draft);
      if (Platform.OS !== 'web') Haptics.selectionAsync().catch(() => {});
    },
    [addAnnouncementReply],
  );

  const handleRemovePublishedAttachment = async (announcementId: string, att: DriveAttachment) => {
    setDeletingAttachmentIds((prev) => ({ ...prev, [att.id]: true }));
    try {
      const driveFileId = extractDriveFileIdFromUrl(att.url) || att.id;
      await removeAnnouncementAttachment(announcementId, {
        id: att.id,
        driveFileId,
        url: att.url,
        name: att.name,
      });
      showToast('Đã gỡ tệp đính kèm khỏi bài đăng!', 'info');
    } finally {
      setDeletingAttachmentIds((prev) => {
        const next = { ...prev };
        delete next[att.id];
        return next;
      });
    }
  };

  const handleUnlockSubjectTeacher = async () => {
    setPortalError(null);
    const chosenSubject = portalCustomSubject.trim() || portalSubject;
    const usingPersonalId = Boolean(portalLoginId.trim());
    if (!usingPersonalId && !chosenSubject) {
      setPortalError('Vui lòng chọn hoặc nhập bộ môn giảng dạy.');
      return;
    }
    const cleanName = portalName.trim() || `GV Bộ môn ${chosenSubject}`;
    const res = await auth.switchAccountRole('subject_teacher', {
      loginId: portalLoginId.trim() || undefined,
      password: portalPassword,
      subjectName: chosenSubject,
      displayName: cleanName,
    });
    if (!res.ok) {
      setPortalError(res.error ?? 'Mật khẩu tài khoản giáo viên không chính xác!');
      return;
    }
    setPortalLoginId('');
    setPortalPassword('');
    setPortalOpen(false);
    setComposerOpen(true);
    showToast(`Chào mừng ${res.account?.name || cleanName}! Đã mở quyền đăng tin`);
  };

  const resolveAckName = (key: string): string => {
    const stu = rosterById.get(key);
    if (stu) return stu.group ? `${stu.name} (${stu.group})` : stu.name;
    if (key === ackKey) {
      return auth.profile?.displayName?.trim() || currentStudent?.name || 'Bạn';
    }
    return key.startsWith('teacher') || key.startsWith('local-teacher')
      ? classInfo.teacherName
      : 'Thành viên lớp';
  };

  const hasActiveFilters = filter !== 'all' || tagFilter !== 'all' || Boolean(query.trim());

  const listHeader = (
    <View style={styles.listHeader}>
      {/* Clean Top Bar */}
      {showBackButton ? (
        <PageHeader
          title={`Bảng tin lớp ${classInfo.name}`}
          subtitle={`${counts.all} bài viết · ${counts.pinned} ghim`}
          rightIcon={canPostAnnouncements ? (composerOpen ? 'close' : 'create-outline') : undefined}
          rightLabel={canPostAnnouncements ? (composerOpen ? 'Đóng' : 'Đăng bài') : undefined}
          onRightPress={
            canPostAnnouncements ? () => setComposerOpen(!composerOpen) : undefined
          }
        />
      ) : (
        <View style={styles.wallHeaderRow}>
          <View style={styles.wallHeaderTexts}>
            <Text style={[styles.wallTitle, { color: theme.text }]} numberOfLines={1}>
              {`Bảng tin ${classInfo.name}`}
            </Text>
            <Text style={[styles.wallSubtitle, { color: theme.textMuted }]} numberOfLines={1}>
              {`${counts.all} bài viết · ${counts.public} công khai${counts.pinned > 0 ? ` · ${counts.pinned} ghim` : ''}`}
            </Text>
          </View>
          <View
            style={[
              styles.headerRoleChip,
              {
                backgroundColor: canPostAnnouncements
                  ? theme.accentSoft
                  : theme.backgroundElement,
              },
            ]}>
            <Ionicons
              name={canPostAnnouncements ? 'shield-checkmark' : 'eye-outline'}
              size={12}
              color={canPostAnnouncements ? theme.accentText : theme.textSecondary}
            />
            <Text
              style={[
                styles.headerRoleChipText,
                { color: canPostAnnouncements ? theme.accentText : theme.textSecondary },
              ]}
              numberOfLines={1}>
              {currentRoleLabel}
            </Text>
          </View>
        </View>
      )}

      {/* Compact Social Composer Prompt OR Expanded Composer */}
      {canPostAnnouncements ? (
        composerOpen ? (
          <AnnouncementComposer
            key={prefillSig || 'manual'}
            initialTitle={params.prefillTitle ?? ''}
            initialBody={params.prefillBody ?? ''}
            initialTag={resolvedPrefillTag}
            initialDept={resolvedPrefillDept}
            initialEventDate={params.prefillEventDate?.trim() || null}
            initialEventId={params.prefillEventId?.trim() || null}
            onPublished={() => setComposerOpen(false)}
            onClose={() => setComposerOpen(false)}
          />
        ) : (
          <Card style={styles.promptCard}>
            <View style={styles.promptTopRow}>
              <Avatar name={currentUserDisplayName} size={38} />
              <Pressable
                onPress={() => setComposerOpen(true)}
                accessibilityRole="button"
                accessibilityLabel="Mở khung tạo bài viết hoặc thông báo mới"
                style={({ pressed }) => [
                  styles.promptInputPill,
                  { backgroundColor: theme.backgroundElement },
                  pressed && styles.pressedSoft,
                ]}>
                <Text style={[styles.promptPlaceholder, { color: theme.textMuted }]} numberOfLines={1}>
                  Tạo bài viết / thông báo mới...
                </Text>
              </Pressable>
            </View>
            <View style={[styles.promptActionsRow, { borderTopColor: theme.border }]}>
              <Pressable
                onPress={() => setComposerOpen(true)}
                style={({ pressed }) => [styles.promptActionBtn, pressed && styles.pressedSoft]}>
                <Ionicons name="images-outline" size={16} color={theme.success} />
                <Text style={[styles.promptActionText, { color: theme.textSecondary }]}>
                  Ảnh / Drive
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setComposerOpen(true)}
                style={({ pressed }) => [styles.promptActionBtn, pressed && styles.pressedSoft]}>
                <Ionicons name="pricetag-outline" size={16} color={theme.accentText} />
                <Text style={[styles.promptActionText, { color: theme.textSecondary }]}>
                  Chủ đề
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setComposerOpen(true)}
                style={({ pressed }) => [styles.promptActionBtn, pressed && styles.pressedSoft]}>
                <Ionicons name="people-outline" size={16} color={theme.purple} />
                <Text style={[styles.promptActionText, { color: theme.textSecondary }]}>
                  Quyền xem
                </Text>
              </Pressable>
            </View>
          </Card>
        )
      ) : null}

      {/* Collapsible Subject Teacher Portal (for non-posting users) */}
      {!canPostAnnouncements ? (
        <Card style={styles.portalCard}>
          <Pressable
            onPress={() => setPortalOpen((v) => !v)}
            accessibilityRole="button"
            accessibilityLabel="Mở cổng Giáo viên Bộ môn"
            style={styles.portalHead}>
            <View style={[styles.portalIcon, { backgroundColor: theme.accentSoft }]}>
              <Ionicons name="book-outline" size={18} color={theme.accentText} />
            </View>
            <View style={styles.flex}>
              <Text style={[styles.portalTitle, { color: theme.text }]}>
                Cổng Giáo viên Bộ môn đăng bài
              </Text>
              <Text style={{ color: theme.textMuted, fontSize: 12 }} numberOfLines={1}>
                Xác thực để gửi thông báo & tài liệu cho lớp
              </Text>
            </View>
            <Ionicons
              name={portalOpen ? 'chevron-up' : 'chevron-down'}
              size={18}
              color={theme.textMuted}
            />
          </Pressable>

          {portalOpen ? (
            <View style={[styles.portalForm, { borderTopColor: theme.border }]}>
              <TextField
                label={'Mã ID giáo viên (tuỳ chọn)'}
                icon={'id-card-outline'}
                placeholder={'VD: GVBM-01'}
                value={portalLoginId}
                onChangeText={(t) => {
                  if (portalError) setPortalError(null);
                  setPortalLoginId(t);
                }}
                autoCapitalize={'characters'}
                autoCorrect={false}
              />
              {!portalLoginId.trim() ? (
                <>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.chips}>
                    {SUBJECT_TEACHER_PRESETS.map((item) => (
                      <Chip
                        key={item.subject}
                        label={`${item.emoji} ${item.subject}`}
                        selected={!portalCustomSubject.trim() && portalSubject === item.subject}
                        onPress={() => {
                          setPortalSubject(item.subject);
                          setPortalCustomSubject('');
                        }}
                      />
                    ))}
                  </ScrollView>
                  <TextField
                    label={'Hoặc nhập môn khác'}
                    value={portalCustomSubject}
                    onChangeText={setPortalCustomSubject}
                  />
                  <TextField
                    label={'Tên Thầy / Cô'}
                    icon={'person-outline'}
                    value={portalName}
                    onChangeText={setPortalName}
                  />
                </>
              ) : null}
              <View
                style={[
                  styles.passBox,
                  {
                    backgroundColor: theme.backgroundElement,
                    borderColor: portalError ? theme.danger : theme.border,
                  },
                ]}>
                <Ionicons name="shield-outline" size={18} color={theme.accentText} />
                <TextInput
                  value={portalPassword}
                  onChangeText={(t) => {
                    if (portalError) setPortalError(null);
                    setPortalPassword(t);
                  }}
                  placeholder={'Nhập mật khẩu giáo viên...'}
                  placeholderTextColor={theme.textMuted}
                  secureTextEntry={!showPortalPass}
                  autoCapitalize="none"
                  autoCorrect={false}
                  onSubmitEditing={() => void handleUnlockSubjectTeacher()}
                  style={[styles.passInput, { color: theme.text }]}
                />
                <Pressable
                  onPress={() => setShowPortalPass((v) => !v)}
                  hitSlop={14}
                  accessibilityRole="button"
                  accessibilityLabel={showPortalPass ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}>
                  <Ionicons
                    name={showPortalPass ? 'eye-off-outline' : 'eye-outline'}
                    size={18}
                    color={theme.textSecondary}
                  />
                </Pressable>
              </View>
              {portalError ? (
                <Text style={{ color: theme.danger, fontSize: 12, fontWeight: '700' }}>
                  {portalError}
                </Text>
              ) : null}
              <Button
                label={'Xác thực & Mở quyền đăng tin'}
                icon={'lock-open'}
                onPress={() => void handleUnlockSubjectTeacher()}
              />
            </View>
          ) : null}
        </Card>
      ) : null}

      {/* Clean Search Bar + Horizontal Filter Strips */}
      <View
        style={[
          styles.searchPill,
          { backgroundColor: theme.card, borderColor: theme.border },
        ]}>
        <Ionicons name="search" size={17} color={theme.textMuted} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Tìm nhanh thông báo, thẻ, người đăng..."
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

      {/* Primary Filter Strip: Visibility / Saved / Media / Pinned */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.filterStrip}>
        {(
          [
            { key: 'all', label: `Tất cả · ${counts.all}` },
            {
              key: 'saved',
              label: `Đã lưu${counts.saved > 0 ? ` (${counts.saved})` : ''}`,
              icon: filter === 'saved' ? 'bookmark' : 'bookmark-outline',
            },
            { key: 'pinned', label: `Đã ghim${counts.pinned > 0 ? ` (${counts.pinned})` : ''}` },
            { key: 'media', label: `Ảnh / File${counts.media > 0 ? ` (${counts.media})` : ''}` },
            { key: 'public', label: `Công khai (${counts.public})` },
            { key: 'selected', label: `Riêng cho tôi (${counts.selected})` },
            { key: 'private', label: `Không công khai (${counts.private})` },
          ] as { key: HubFilter; label: string; icon?: IoniconName }[]
        ).map((f) => {
          const active = filter === f.key;
          return (
            <Pressable
              key={f.key}
              onPress={() => setFilter(f.key)}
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
              {f.icon ? (
                <Ionicons
                  name={f.icon}
                  size={13}
                  color={active ? theme.accentOnFill : theme.textSecondary}
                />
              ) : null}
              <Text
                style={[
                  styles.filterPillText,
                  { color: active ? theme.accentOnFill : theme.textSecondary },
                ]}>
                {f.label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {/* Secondary Tag Filter Strip */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.filterStrip}>
        <Pressable
          onPress={() => setTagFilter('all')}
          accessibilityRole="button"
          accessibilityState={{ selected: tagFilter === 'all' }}
          style={({ pressed }) => [
            styles.subTagPill,
            {
              backgroundColor:
                tagFilter === 'all' ? theme.accentSoft : theme.backgroundElement,
            },
            pressed && styles.pressedSoft,
          ]}>
          <Text
            style={[
              styles.subTagPillText,
              { color: tagFilter === 'all' ? theme.accentText : theme.textSecondary },
            ]}>
            Mọi chủ đề
          </Text>
        </Pressable>
        {ANNOUNCEMENT_TAG_LIST.map((t) => {
          const meta = ANNOUNCEMENT_TAGS[t];
          const active = tagFilter === t;
          return (
            <Pressable
              key={t}
              onPress={() => setTagFilter(t)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              style={({ pressed }) => [
                styles.subTagPill,
                {
                  backgroundColor: active ? theme[meta.soft] : theme.backgroundElement,
                },
                pressed && styles.pressedSoft,
              ]}>
              <Ionicons
                name={meta.icon}
                size={12.5}
                color={active ? theme[meta.color] : theme.textMuted}
              />
              <Text
                style={[
                  styles.subTagPillText,
                  { color: active ? theme[meta.color] : theme.textSecondary },
                ]}>
                {meta.label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );

  const listEmpty = (
    <View style={styles.emptyWrap}>
      <EmptyState
        icon={filter === 'saved' ? 'bookmark-outline' : 'newspaper-outline'}
        title={filter === 'saved' ? 'Chưa có thông báo nào được lưu' : 'Chưa có bài đăng phù hợp'}
        message={
          filter === 'saved'
            ? 'Chạm biểu tượng dấu trang ở cuối mỗi bài thông báo để lưu nhanh vào Kho Đã Lưu.'
            : hasActiveFilters
              ? 'Thử đổi bộ lọc hoặc xoá từ khoá tìm kiếm nhé.'
              : canPostAnnouncements
                ? 'Chạm vào ô “Tạo bài viết / thông báo mới” ở trên để chia sẻ với cả lớp.'
                : 'Các thông báo công khai và tin nhắn gửi riêng cho bạn sẽ hiển thị tại đây.'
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
            setFilter('all');
            setTagFilter('all');
          }}
        />
      ) : canPostAnnouncements ? (
        <Button
          label={'Tạo bài viết đầu tiên'}
          variant={'soft'}
          size={'sm'}
          icon={'create-outline'}
          onPress={() => setComposerOpen(true)}
        />
      ) : null}
    </View>
  );

  const renderPostItem = ({ item }: { item: Announcement }) => {
    const meta = ANNOUNCEMENT_TAGS[item.tag] ?? ANNOUNCEMENT_TAGS.important;
    const vis: AnnouncementVisibility = item.visibility ?? 'public';
    const selectedCount = (item.visibleToStudentIds ?? []).length;
    const isFromSubjectTeacher =
      item.authorRole === 'subject_teacher' || Boolean(item.subject);
    const isFromOfficer = item.authorRole === 'officer' || Boolean(item.authorPosition);
    const deptMeta = getOfficerDepartmentMeta(item.department);
    const isAuthor = isAuthorOf(item);
    const manageable = canManageItem(item);
    const canEditAudience = isTeacher || isClassMonitor || isAuthor;
    const liked = Boolean(likedIds[item.id]);
    const bookmarked = isSaved('announcement', item.id);
    const ackList = item.acknowledgedBy ?? [];
    const hasAcked = ackList.includes(ackKey);
    const replies = item.replies ?? [];
    const repliesOpen = Boolean(openRepliesIds[item.id]);
    const readersOpen = openReadersId === item.id;
    const audienceOpen = editingAudienceId === item.id;
    const delPostKey = `ann:${item.id}`;
    const confirmingDelPost = isDeleteArmed(delPostKey);
    const menuExpanded = openMenuId === item.id || audienceOpen || confirmingDelPost;

    const recipientNames = (item.visibleToStudentIds ?? [])
      .map((sid) => rosterById.get(sid)?.name ?? 'Thành viên')
      .filter(Boolean);

    const visLabel =
      vis === 'private'
        ? 'Riêng tư'
        : vis === 'selected'
          ? `Chọn ${selectedCount} người`
          : 'Công khai';
    const visIcon: IoniconName =
      vis === 'private'
        ? 'lock-closed-outline'
        : vis === 'selected'
          ? 'people-outline'
          : 'globe-outline';

    const authorBadge = item.subject
      ? { label: `GV ${item.subject}`, color: 'success' as ThemeColor, soft: 'successSoft' as ThemeColor, verified: true }
      : isFromOfficer
        ? { label: item.authorPosition || 'Ban cán sự', color: 'purple' as ThemeColor, soft: 'purpleSoft' as ThemeColor, verified: false }
        : { label: 'GVCN', color: 'accentText' as ThemeColor, soft: 'accentSoft' as ThemeColor, verified: true };

    return (
      <Card style={styles.postCard}>
        {/* Clean Social Post Header: Avatar + Name + Subtle Role Badge + Timestamp + Pinned + Menu */}
        <View style={styles.postHeader}>
          <Avatar name={item.author} size={40} />
          <View style={styles.postHeaderBody}>
            <View style={styles.authorTitleRow}>
              <Text style={[styles.authorName, { color: theme.text }]} numberOfLines={1}>
                {item.author}
              </Text>
              <View style={[styles.verifiedBadge, { backgroundColor: theme[authorBadge.soft] }]}>
                {authorBadge.verified ? (
                  <Ionicons name="checkmark-circle" size={11} color={theme[authorBadge.color]} />
                ) : null}
                <Text
                  style={[styles.verifiedBadgeText, { color: theme[authorBadge.color] }]}
                  numberOfLines={1}>
                  {authorBadge.label}
                </Text>
              </View>
            </View>

            <View style={styles.postMetaLine}>
              <Text style={[styles.metaMutedText, { color: theme.textMuted }]} numberOfLines={1}>
                {[
                  formatShortTimestamp(item.createdAt),
                  isFromSubjectTeacher && item.subject ? null : deptMeta?.short ?? null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </Text>
              <Text style={[styles.metaMutedText, { color: theme.textMuted }]}>·</Text>
              <Ionicons
                name={visIcon}
                size={11.5}
                color={
                  vis === 'private'
                    ? theme.warning
                    : vis === 'selected'
                      ? theme.purple
                      : theme.textMuted
                }
              />
              <Text
                style={[
                  styles.metaMutedText,
                  {
                    color:
                      vis === 'private'
                        ? theme.warning
                        : vis === 'selected'
                          ? theme.purple
                          : theme.textMuted,
                  },
                ]}
                numberOfLines={1}>
                {visLabel}
              </Text>
            </View>
          </View>

          <View style={styles.postHeaderRight}>
            {item.pinned ? (
              <View style={[styles.pinnedPill, { backgroundColor: theme.accentSoft }]}>
                <Ionicons name="pin" size={11} color={theme.accentText} />
                <Text style={[styles.pinnedPillText, { color: theme.accentText }]}>Ghim</Text>
              </View>
            ) : null}

            {canEditAudience || manageable ? (
              <Pressable
                onPress={() =>
                  setOpenMenuId((cur) => (cur === item.id ? null : item.id))
                }
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel="Tuỳ chọn bài đăng"
                style={({ pressed }) => [
                  styles.moreIconBtn,
                  {
                    backgroundColor: menuExpanded ? theme.backgroundElement : 'transparent',
                  },
                  pressed && styles.pressedSoft,
                ]}>
                <Ionicons name="ellipsis-horizontal" size={18} color={theme.textSecondary} />
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* Subtle Expandable Management Bar (opened via `...`) */}
        {menuExpanded && (canEditAudience || manageable) ? (
          <View style={[styles.manageBar, { backgroundColor: theme.backgroundElement }]}>
            {canEditAudience ? (
              <Pressable
                onPress={() => handleOpenAudienceEditor(item)}
                hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                accessibilityRole="button"
                accessibilityLabel="Chỉnh quyền xem bài đăng"
                style={({ pressed }) => [
                  styles.manageBtn,
                  {
                    backgroundColor: audienceOpen ? theme.purple : theme.card,
                  },
                  pressed && styles.pressedSoft,
                ]}>
                <Ionicons
                  name="eye-outline"
                  size={13}
                  color={audienceOpen ? '#FFFFFF' : theme.purple}
                />
                <Text
                  style={[
                    styles.manageBtnText,
                    { color: audienceOpen ? '#FFFFFF' : theme.purple },
                  ]}>
                  {audienceOpen ? 'Đóng quyền xem' : 'Quyền xem'}
                </Text>
              </Pressable>
            ) : null}

            {manageable && (isTeacher || isClassMonitor) ? (
              <Pressable
                onPress={() => {
                  togglePinAnnouncement(item.id);
                  showToast(item.pinned ? 'Đã bỏ ghim bài đăng' : 'Đã ghim bài đăng', 'info');
                }}
                hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                accessibilityRole="button"
                accessibilityLabel={item.pinned ? 'Bỏ ghim bài đăng' : 'Ghim bài đăng'}
                style={({ pressed }) => [
                  styles.manageBtn,
                  {
                    backgroundColor: item.pinned ? theme.accentSoft : theme.card,
                  },
                  pressed && styles.pressedSoft,
                ]}>
                <Ionicons
                  name={item.pinned ? 'pin' : 'pin-outline'}
                  size={13}
                  color={item.pinned ? theme.accentText : theme.textSecondary}
                />
                <Text
                  style={[
                    styles.manageBtnText,
                    { color: item.pinned ? theme.accentText : theme.textSecondary },
                  ]}>
                  {item.pinned ? 'Bỏ ghim' : 'Ghim bài'}
                </Text>
              </Pressable>
            ) : null}

            {manageable ? (
              <Pressable
                onPress={() =>
                  armOrConfirmDelete(
                    delPostKey,
                    'Bấm lại lần nữa để xoá bài đăng & tệp đính kèm',
                    () => {
                      removeAnnouncement(item.id);
                      removeSaved('announcement', item.id);
                      setOpenMenuId(null);
                      showToast(
                        'Đã xoá bài đăng & tệp đính kèm khỏi App, Drive & Excel',
                        'warning',
                      );
                    },
                  )
                }
                hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                accessibilityRole="button"
                accessibilityLabel={confirmingDelPost ? 'Xác nhận xoá bài đăng' : 'Xoá bài đăng'}
                style={({ pressed }) => [
                  styles.manageBtn,
                  {
                    backgroundColor: confirmingDelPost ? theme.danger : theme.dangerSoft,
                  },
                  pressed && styles.pressedSoft,
                ]}>
                <Ionicons
                  name={confirmingDelPost ? 'alert-circle' : 'trash-outline'}
                  size={13}
                  color={confirmingDelPost ? '#FFFFFF' : theme.danger}
                />
                <Text
                  style={[
                    styles.manageBtnText,
                    { color: confirmingDelPost ? '#FFFFFF' : theme.danger },
                  ]}>
                  {confirmingDelPost ? 'Xác nhận xoá?' : 'Xoá bài'}
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {/* Recipient Info for Selected-Audience Posts */}
        {(isAuthor || isTeacher) && vis === 'selected' && recipientNames.length > 0 ? (
          <View style={[styles.recipientsBar, { backgroundColor: theme.purpleSoft }]}>
            <Ionicons name="people-outline" size={13} color={theme.purple} />
            <Text style={[styles.recipientsLabel, { color: theme.purple }]} numberOfLines={2}>
              {`Người xem: ${recipientNames.slice(0, 6).join(', ')}${recipientNames.length > 6 ? ` +${recipientNames.length - 6} khác` : ''}`}
            </Text>
          </View>
        ) : null}

        {/* Crisp Readable Post Content */}
        <View style={styles.postBodyWrap}>
          <Text style={[styles.postTitle, { color: theme.text }]}>{item.title}</Text>
          {item.content && item.content.trim() !== item.title.trim() ? (
            <Text style={[styles.postBody, { color: theme.textSecondary }]}>{item.content}</Text>
          ) : null}
        </View>

        {/* Drive Attachments (Photos, Videos, Documents) */}
        {item.attachments && item.attachments.length > 0 ? (
          <DriveAttachmentList
            attachments={item.attachments}
            editable={manageable}
            confirmBeforeRemove
            deletingIds={deletingAttachmentIds}
            onRemove={(attId) => {
              const found = item.attachments?.find((a) => a.id === attId);
              if (found) {
                void handleRemovePublishedAttachment(item.id, found);
              }
            }}
          />
        ) : null}

        {/* Subtle Bottom Meta Strip: Tag Pill + Event Date + Views */}
        <View style={styles.postMetaFooter}>
          <View style={styles.postMetaChips}>
            <View style={[styles.softTagPill, { backgroundColor: theme[meta.soft] }]}>
              <Ionicons name={meta.icon} size={11.5} color={theme[meta.color]} />
              <Text style={[styles.softTagText, { color: theme[meta.color] }]}>
                {meta.label}
              </Text>
            </View>
            {item.eventDate ? (
              <View style={[styles.softTagPill, { backgroundColor: theme.backgroundElement }]}>
                <Ionicons name="calendar-outline" size={11.5} color={theme.textSecondary} />
                <Text style={[styles.softTagText, { color: theme.textSecondary }]}>
                  {`${relativeDay(item.eventDate)} · ${formatDate(item.eventDate)}`}
                </Text>
              </View>
            ) : null}
          </View>

          {(isAuthor || isTeacher) && ackList.length > 0 ? (
            <Pressable
              onPress={() => setOpenReadersId((cur) => (cur === item.id ? null : item.id))}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={`Xem ${ackList.length} người đã xác nhận đọc`}
              style={({ pressed }) => [styles.readersCountBtn, pressed && styles.pressedSoft]}>
              <Ionicons
                name="eye-outline"
                size={13}
                color={readersOpen ? theme.accentText : theme.textMuted}
              />
              <Text
                style={[
                  styles.readersCountText,
                  { color: readersOpen ? theme.accentText : theme.textMuted },
                ]}>
                {`${ackList.length} đã xem`}
              </Text>
            </Pressable>
          ) : null}
        </View>

        {/* Inline Audience Switcher (Author / GVCN / Lớp trưởng) */}
        {audienceOpen && canEditAudience ? (
          <View
            style={[
              styles.inlineDrawer,
              { backgroundColor: theme.backgroundElement, borderColor: theme.border },
            ]}>
            <AudienceSelector
              compact
              visibility={audienceDraftVis}
              selectedIds={audienceDraftIds}
              roster={classRosterPublic}
              onChangeVisibility={setAudienceDraftVis}
              onChangeSelectedIds={setAudienceDraftIds}
            />
            <View style={styles.drawerBtns}>
              <Button
                label={'Lưu quyền xem'}
                size={'sm'}
                icon={'checkmark'}
                style={styles.flex}
                onPress={() => handleSaveAudience(item.id)}
              />
              <Button
                label={'Huỷ'}
                size={'sm'}
                variant={'soft'}
                onPress={() => setEditingAudienceId(null)}
              />
            </View>
          </View>
        ) : null}

        {/* Social Interaction Bar: Thích | Bình luận | Đã xem | Lưu | Chia sẻ */}
        <View style={[styles.footer, { borderTopColor: theme.border }]}>
          <Pressable
            onPress={() => handleLike(item.id)}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={`Thích bài đăng (${item.likes})`}
            style={({ pressed }) => [
              styles.footerAction,
              liked && { backgroundColor: theme.dangerSoft },
              pressed && styles.pressedSoft,
            ]}>
            <Ionicons
              name={liked ? 'heart' : 'heart-outline'}
              size={16}
              color={liked ? theme.danger : theme.textSecondary}
            />
            <Text
              style={[
                styles.footerActionText,
                { color: liked ? theme.danger : theme.textSecondary },
              ]}
              numberOfLines={1}>
              {item.likes > 0 ? String(item.likes) : 'Thích'}
            </Text>
          </Pressable>

          <Pressable
            onPress={() =>
              setOpenRepliesIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
            }
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={`Mở bình luận (${replies.length})`}
            style={({ pressed }) => [
              styles.footerAction,
              repliesOpen && { backgroundColor: theme.accentSoft },
              pressed && styles.pressedSoft,
            ]}>
            <Ionicons
              name={repliesOpen ? 'chatbubbles' : 'chatbubble-outline'}
              size={15.5}
              color={repliesOpen ? theme.accentText : theme.textSecondary}
            />
            <Text
              style={[
                styles.footerActionText,
                { color: repliesOpen ? theme.accentText : theme.textSecondary },
              ]}
              numberOfLines={1}>
              {replies.length > 0 ? String(replies.length) : 'Bình luận'}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => handleAcknowledge(item.id, hasAcked)}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={hasAcked ? 'Đã xác nhận xem' : 'Đánh dấu đã xem'}
            style={({ pressed }) => [
              styles.footerAction,
              hasAcked && { backgroundColor: theme.successSoft },
              pressed && styles.pressedSoft,
            ]}>
            <Ionicons
              name={hasAcked ? 'checkmark-done' : 'checkmark-outline'}
              size={16}
              color={hasAcked ? theme.success : theme.textSecondary}
            />
            <Text
              style={[
                styles.footerActionText,
                { color: hasAcked ? theme.success : theme.textSecondary },
              ]}
              numberOfLines={1}>
              {'Đã xem'}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => handleToggleSavePost(item)}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={bookmarked ? 'Bỏ lưu thông báo' : 'Lưu thông báo'}
            style={({ pressed }) => [
              styles.footerIconBtn,
              bookmarked && { backgroundColor: theme.accentSoft },
              pressed && styles.pressedSoft,
            ]}>
            <Ionicons
              name={bookmarked ? 'bookmark' : 'bookmark-outline'}
              size={16}
              color={bookmarked ? theme.accent : theme.textSecondary}
            />
          </Pressable>

          <Pressable
            onPress={() => void handleSharePost(item)}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Sao chép hoặc chia sẻ thông báo"
            style={({ pressed }) => [
              styles.footerIconBtn,
              pressed && styles.pressedSoft,
            ]}>
            <Ionicons name="share-social-outline" size={16} color={theme.textSecondary} />
          </Pressable>
        </View>

        {/* Readers Drawer (for Author & GVCN) */}
        {readersOpen && (isAuthor || isTeacher) ? (
          <View
            style={[
              styles.inlineDrawer,
              { backgroundColor: theme.backgroundElement, borderColor: theme.border },
            ]}>
            <Text style={[styles.drawerHeading, { color: theme.text }]}>
              {`Thành viên đã xác nhận xem (${ackList.length})`}
            </Text>
            <View style={styles.readersWrap}>
              {ackList.map((key) => (
                <View key={key} style={[styles.readerChip, { backgroundColor: theme.successSoft }]}>
                  <Ionicons name="checkmark-circle-outline" size={12} color={theme.success} />
                  <Text style={[styles.readerChipText, { color: theme.success }]}>
                    {resolveAckName(key)}
                  </Text>
                </View>
              ))}
            </View>
          </View>
        ) : null}

        {/* Inline Message / Reply Thread */}
        {repliesOpen ? (
          <View
            style={[
              styles.replySection,
              { backgroundColor: theme.backgroundElement, borderColor: theme.border },
            ]}>
            {replies.length === 0 ? (
              <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
                Chưa có bình luận nào — hãy gửi phản hồi đầu tiên nhé.
              </Text>
            ) : (
              <View style={styles.replyList}>
                {replies.map((rep) => {
                  const canDelRep = canDeleteReply(item, rep);
                  const delRepKey = `rep:${item.id}:${rep.id}`;
                  const confirmingRep = isDeleteArmed(delRepKey);
                  return (
                    <View key={rep.id} style={styles.replyRow}>
                      <Avatar name={rep.authorName} size={28} />
                      <View
                        style={[
                          styles.replyBubble,
                          { backgroundColor: theme.card, borderColor: theme.border },
                        ]}>
                        <View style={styles.replyHead}>
                          <Text
                            style={[styles.replyAuthor, { color: theme.text }]}
                            numberOfLines={1}>
                            {rep.authorName}
                          </Text>
                          {rep.authorPosition ? (
                            <Text
                              style={{ color: theme.purple, fontSize: 10.5, fontWeight: '700' }}
                              numberOfLines={1}>
                              {`· ${rep.authorPosition}`}
                            </Text>
                          ) : null}
                          <Text style={{ color: theme.textMuted, fontSize: 10.5 }}>
                            {formatShortTimestamp(rep.createdAt)}
                          </Text>
                        </View>
                        <Text style={[styles.replyContent, { color: theme.textSecondary }]}>
                          {rep.content}
                        </Text>
                      </View>
                      {canDelRep ? (
                        <Pressable
                          onPress={() =>
                            armOrConfirmDelete(
                              delRepKey,
                              'Bấm lại lần nữa để xoá tin nhắn này',
                              () => {
                                removeAnnouncementReply(item.id, rep.id);
                                showToast('Đã xoá tin nhắn', 'info');
                              },
                            )
                          }
                          hitSlop={10}
                          accessibilityRole="button"
                          accessibilityLabel={
                            confirmingRep ? 'Xác nhận xoá tin nhắn' : 'Xoá tin nhắn'
                          }
                          style={({ pressed }) => [
                            styles.replyDelBtn,
                            {
                              backgroundColor: confirmingRep
                                ? theme.danger
                                : theme.dangerSoft,
                            },
                            pressed && styles.pressedSoft,
                          ]}>
                          <Text
                            style={{
                              color: confirmingRep ? '#FFFFFF' : theme.danger,
                              fontSize: 10.5,
                              fontWeight: '700',
                            }}>
                            {confirmingRep ? 'Xác nhận?' : 'Xoá'}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  );
                })}
              </View>
            )}

            {/* Reply Input Row (isolated local draft state) */}
            <AnnouncementReplyComposer announcementId={item.id} onSend={handleSendReply} />
          </View>
        ) : null}
      </Card>
    );
  };

  return (
    <Screen withTabBar={withTabBar} scrollable={false}>
      <FlatList
        data={visibleList}
        keyExtractor={keyByAnnouncementId}
        renderItem={renderPostItem}
        ListHeaderComponent={listHeader}
        ListEmptyComponent={listEmpty}
        ItemSeparatorComponent={ListItemGap}
        extraData={`${savedVaultItems.length}|${savedVaultItems[0]?.id ?? ''}`}
        refreshControl={refreshControl}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        windowSize={5}
        initialNumToRender={8}
        maxToRenderPerBatch={6}
        removeClippedSubviews={Platform.OS !== 'web' && !editingAudienceId && !openReadersId}
        style={styles.list}
        contentContainerStyle={listContentStyle}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  pressedSoft: { opacity: 0.76 },

  /* Wall Header */
  wallHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  wallHeaderTexts: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  wallTitle: {
    fontSize: 24,
    fontWeight: '800',
    letterSpacing: -0.5,
  },
  wallSubtitle: {
    fontSize: 12.5,
    fontWeight: '500',
  },
  headerRoleChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: Radius.pill,
    maxWidth: 160,
  },
  headerRoleChipText: {
    fontSize: 11.5,
    fontWeight: '700',
  },

  /* Compact Composer Prompt Card */
  promptCard: {
    gap: 12,
    padding: 14,
  },
  promptTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  promptInputPill: {
    flex: 1,
    height: 40,
    borderRadius: Radius.pill,
    paddingHorizontal: 14,
    justifyContent: 'center',
  },
  promptPlaceholder: {
    fontSize: 14,
    fontWeight: '500',
  },
  promptActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  promptActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: Radius.pill,
  },
  promptActionText: {
    fontSize: 12.5,
    fontWeight: '600',
  },

  /* Subject Teacher Portal */
  portalCard: { gap: 10, padding: 14 },
  portalHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  portalIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  portalTitle: { fontSize: 14.5, fontWeight: '700' },
  portalForm: {
    gap: 10,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  passBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderRadius: Radius.md,
    borderWidth: 1,
    paddingHorizontal: Spacing.three,
    height: 46,
  },
  passInput: {
    flex: 1,
    fontSize: 14,
    fontWeight: '500',
    ...({ outlineStyle: 'none' } as object),
  },

  /* Expanded Composer */
  composer: { gap: 12, padding: Spacing.three },
  compHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  compAuthorLead: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minWidth: 0,
  },
  compAuthorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  compAuthorName: { fontSize: 14.5, fontWeight: '700', flexShrink: 1 },
  rolePill: {
    paddingHorizontal: 8,
    paddingVertical: 2.5,
    borderRadius: Radius.pill,
  },
  rolePillText: { fontSize: 11, fontWeight: '700' },
  closeCircleBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  composerInputBox: {
    borderRadius: 14,
    borderWidth: 1,
    overflow: 'hidden',
  },
  composerTitleInput: {
    paddingHorizontal: 13,
    paddingVertical: 10,
    fontSize: 15,
    fontWeight: '700',
    ...({ outlineStyle: 'none' } as object),
  },
  inputHairline: {
    height: StyleSheet.hairlineWidth,
    marginHorizontal: 13,
  },
  composerBodyInput: {
    paddingHorizontal: 13,
    paddingVertical: 10,
    fontSize: 14.5,
    lineHeight: 20,
    minHeight: 84,
    ...({ outlineStyle: 'none' } as object),
  },
  blockGap: { gap: 6 },
  fieldLabel: { fontSize: 12, fontWeight: '700' },
  chips: { gap: 7, paddingRight: Spacing.two },
  tagOptionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    height: 32,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  tagOptionText: { fontSize: 12.5, fontWeight: '700' },

  /* Audience Selector */
  audienceWrap: { gap: 6 },
  audienceSegmentRow: {
    flexDirection: 'row',
    gap: 6,
  },
  visSegmentBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    height: 36,
    paddingHorizontal: 8,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  visSegmentBtnCompact: { height: 32 },
  visSegmentText: { fontSize: 12, fontWeight: '700' },
  audienceHint: { fontSize: 11.5, paddingHorizontal: 2 },
  pickerBox: {
    gap: 8,
    padding: 10,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  pickerHeadRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  pickerTitle: { fontSize: 13, fontWeight: '700' },
  countPill: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: Radius.pill,
  },
  countPillText: { fontSize: 11.5, fontWeight: '700' },
  shortcutPill: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  shortcutPillText: { fontSize: 11.5, fontWeight: '700' },
  memberChipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  memberChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: Radius.md,
    borderWidth: 1,
    maxWidth: '100%',
  },
  memberChipTexts: { maxWidth: 180 },
  memberChipName: { fontSize: 12, fontWeight: '700' },
  compExtraRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  inlineTogglePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    height: 32,
    borderRadius: Radius.pill,
  },
  inlineToggleText: { fontSize: 12, fontWeight: '700' },
  moreOptionsBox: {
    gap: 10,
    padding: 12,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  primaryPostBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    height: 44,
    borderRadius: Radius.pill,
  },
  primaryPostBtnText: {
    fontSize: 14.5,
    fontWeight: '700',
  },

  /* Search & Filter Strip */
  searchPill: {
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
  filterStrip: { gap: 7, paddingRight: Spacing.three },
  filterPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 13,
    height: 34,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  filterPillText: { fontSize: 13, fontWeight: '700' },
  subTagPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 11,
    height: 30,
    borderRadius: Radius.pill,
  },
  subTagPillText: { fontSize: 12, fontWeight: '700' },

  /* Social Post Card */
  postCard: { gap: 11 },
  postHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  postHeaderBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  authorTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  authorName: {
    fontSize: 14.5,
    fontWeight: '700',
    flexShrink: 1,
  },
  verifiedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: Radius.pill,
    maxWidth: 140,
  },
  verifiedBadgeText: {
    fontSize: 10.5,
    fontWeight: '700',
  },
  postMetaLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexWrap: 'wrap',
  },
  metaMutedText: {
    fontSize: 11.5,
    fontWeight: '500',
  },
  postHeaderRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  pinnedPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 3.5,
    borderRadius: Radius.pill,
  },
  pinnedPillText: {
    fontSize: 11,
    fontWeight: '700',
  },
  moreIconBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },

  /* Expandable Management Strip */
  manageBar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    padding: 8,
    borderRadius: 12,
  },
  manageBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 30,
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: Radius.pill,
  },
  manageBtnText: { fontSize: 12, fontWeight: '700' },

  recipientsBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
  },
  recipientsLabel: { flex: 1, fontSize: 12, fontWeight: '600', lineHeight: 17 },
  postBodyWrap: { gap: 4 },
  postTitle: { fontSize: 16, fontWeight: '700', lineHeight: 22 },
  postBody: { fontSize: 14, lineHeight: 21 },

  /* Bottom Meta Row (Tag + Event Date + Readers) */
  postMetaFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },
  postMetaChips: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
    flex: 1,
  },
  softTagPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: Radius.pill,
  },
  softTagText: { fontSize: 11.5, fontWeight: '700' },
  readersCountBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 2,
  },
  readersCountText: { fontSize: 12, fontWeight: '600' },

  /* Inline Drawers */
  inlineDrawer: {
    gap: Spacing.two,
    padding: 11,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  drawerHeading: { fontSize: 12.5, fontWeight: '700' },
  drawerBtns: { flexDirection: 'row', gap: Spacing.two },
  readersWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  readerChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: Radius.pill,
  },
  readerChipText: { fontSize: 11.5, fontWeight: '700' },

  /* Social Interaction Bar */
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 4,
    paddingTop: 9,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerAction: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 34,
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 6,
    borderRadius: Radius.pill,
  },
  footerActionText: { fontSize: 12, fontWeight: '600' },
  footerIconBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },

  /* Replies Thread */
  replySection: {
    gap: 10,
    padding: 11,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  replyList: { gap: 8 },
  replyRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  replyBubble: {
    flex: 1,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  replyHead: { flexDirection: 'row', alignItems: 'center', gap: 5, flexWrap: 'wrap' },
  replyAuthor: { fontSize: 12.5, fontWeight: '700' },
  replyContent: { fontSize: 13, lineHeight: 18.5, marginTop: 2 },
  replyDelBtn: {
    minHeight: 28,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: Radius.pill,
    alignSelf: 'center',
  },
  replyComposerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingLeft: 14,
    paddingRight: 5,
    paddingVertical: 4,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  replyInput: {
    flex: 1,
    fontSize: 13.5,
    minHeight: 36,
    paddingVertical: 4,
    ...({ outlineStyle: 'none' } as object),
  },
  replySendBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },

  /* List Layout */
  privateDriveHint: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: Radius.md,
    borderWidth: 1,
  },
  privateDriveHintText: {
    flex: 1,
    fontSize: 11.5,
    lineHeight: 16.5,
    fontWeight: '600',
  },
  emptyWrap: { alignItems: 'center', gap: Spacing.two },
  list: { flex: 1 },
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
  itemGap: {
    height: 12,
  },
});
