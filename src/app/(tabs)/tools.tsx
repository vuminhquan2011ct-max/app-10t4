import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { useDeferredValue, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { CategoryBars } from '@/components/charts/category-bars';
import { useCommandPalette } from '@/components/command-palette';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Screen } from '@/components/ui/screen';
import { useToast } from '@/components/ui/toast';
import { MASCOTS, STICKER_CATALOG } from '@/constants/decor-meta';
import { STUDENT_MISSIONS } from '@/constants/rewards-meta';
import { Radius, Shadow, Spacing, type ThemeColor } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { currentSchoolWeekday, todayIso } from '@/lib/date';
import { buildClassSummaryReport, formatVnd, shareOrCopyText } from '@/lib/export';
import { computeClassHealth, getLivePeriodStatus, stripVietnamese } from '@/lib/intelligence';
import { useClassStore } from '@/store/class-store';
import { useDecor } from '@/store/decor-store';
import { useSaved } from '@/store/saved-store';

type IoniconName = keyof typeof Ionicons.glyphMap;

type ToolRowItem = {
  title: string;
  desc: string;
  kpi: string;
  icon: IoniconName;
  color: ThemeColor;
  soft: ThemeColor;
  route: string;
  tag?: string;
  onPress?: () => void;
};

type ToolSection = {
  key: string;
  title: string;
  items: ToolRowItem[];
};

export default function ToolsScreen() {
  const store = useClassStore();
  const {
    classInfo,
    students,
    totals,
    ranking,
    isTeacher,
    isSubjectTeacher,
    canViewAll,
    canEditClass,
    canAddStudents,
    classStreak,
    categoryStats,
    announcements,
    fundSummary,
    schedule,
    todayDutyGroup,
    polls,
    tasks,
    doneTaskIds,
    feedback,
    kudos,
    resources,
    seating,
    attendanceOfDate,
    getStudyParticipationReport,
    pullNow,
  } = store;
  const theme = useTheme();
  const { openPalette } = useCommandPalette();
  const { showToast } = useToast();
  const decor = useDecor();
  const { count: savedCount } = useSaved();
  const mascot = MASCOTS[decor.mascotId] ?? MASCOTS.foxy;

  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);

  const health = useMemo(() => computeClassHealth(store), [store]);
  const livePeriod = useMemo(() => getLivePeriodStatus(schedule), [schedule]);
  const studyReport = getStudyParticipationReport();

  const today = todayIso();
  const todayAtt = attendanceOfDate(today);
  const presentToday = todayAtt
    ? Object.values(todayAtt.records).filter((r) => r.status === 'present' || r.status === 'late')
        .length
    : null;

  const weekday = currentSchoolWeekday();
  const todayLessons = schedule.filter((s) => s.day === weekday).length;
  const pinnedCount = announcements.filter((a) => a.pinned).length;
  const openPolls = polls.filter((p) => !p.closed).length;
  const todoTasks = tasks.filter((t) => !doneTaskIds[t.id]).length;
  const seatedCount = Object.keys(seating.seats).length;

  const learningTools: ToolRowItem[] = [
    {
      title: 'Học tập & Phát biểu Môn',
      desc: 'Ghi nhận 1 chạm phát biểu theo từng môn, thống kê Tuần & Cộng dồn cuối Học kỳ I',
      kpi: `Tuần: ${studyReport.weekly.totalSpeeches} · HK I: ${studyReport.semester1.totalSpeeches} stamps`,
      icon: 'book',
      color: 'success',
      soft: 'successSoft',
      route: '/study',
      tag: 'MỚI',
    },
    {
      title: 'Kho Ảnh & File Drive',
      desc: 'Tải ảnh, video, tài liệu lên Google Drive K8T4_app',
      kpi: 'Google Drive · K8T4_app',
      icon: 'cloud-upload',
      color: 'accentText',
      soft: 'accentSoft',
      route: '/gallery',
      tag: 'HOT',
    },
    {
      title: 'Trợ lý Thông minh',
      desc: 'Điểm sức khoẻ lớp, cảnh báo sớm & hỏi đáp tiếng Việt tức thì',
      kpi: health.isFreshStart ? 'Khởi động tuần đầu' : `Hạng ${health.grade} · ${health.score}/100 điểm`,
      icon: 'sparkles',
      color: 'purple',
      soft: 'purpleSoft',
      route: '/insights',
      tag: 'AI',
    },
    {
      title: 'Kho Đã Lưu',
      desc: 'Lưu trữ thông báo, ảnh Drive, tài liệu & bài viết quan trọng của riêng bạn',
      kpi: savedCount > 0 ? `${savedCount} mục đã đánh dấu` : 'Chưa lưu mục nào',
      icon: 'bookmark',
      color: 'purple',
      soft: 'purpleSoft',
      route: '/saved',
    },
    {
      title: 'Kho Tài liệu & Đề cương',
      desc: 'Lưu trữ đề cương ôn thi, slide bài giảng & tài liệu chung',
      kpi: `${resources.length} tài liệu học tập`,
      icon: 'library',
      color: 'accentText',
      soft: 'accentSoft',
      route: '/resources',
    },
    {
      title: 'Phòng Tập trung',
      desc: 'Pomodoro 25p, đồng hồ kiểm tra 15p & thảo luận nhóm',
      kpi: livePeriod.badge,
      icon: 'timer',
      color: 'warning',
      soft: 'warningSoft',
      route: '/focus',
    },
    {
      title: 'Nhiệm vụ & Deadline',
      desc: 'Theo dõi bài tập, dự án nhóm & tích hoàn thành cá nhân',
      kpi:
        tasks.length === 0
          ? 'Chưa có nhiệm vụ nào'
          : todoTasks > 0
            ? `Còn ${todoTasks} việc cần làm`
            : 'Đã hoàn thành hết',
      icon: 'list-circle',
      color: 'success',
      soft: 'successSoft',
      route: '/tasks',
    },
  ];

  const coreTools: ToolRowItem[] = [
    ...(isTeacher || isSubjectTeacher
      ? [
          {
            title: 'Tạo Tài khoản Giáo viên',
            desc: 'Tạo tài khoản mới cho GV Chủ nhiệm / GV Bộ môn với Mã ID & mật khẩu riêng',
            kpi: 'Mã ID & mật khẩu riêng',
            icon: 'person-add' as IoniconName,
            color: 'warning' as ThemeColor,
            soft: 'warningSoft' as ThemeColor,
            route: '/teacher-form',
            tag: 'MỚI',
          },
        ]
      : []),
    ...(isTeacher
      ? [
          {
            title: 'Tài khoản & Nhật ký lớp',
            desc: 'Quản lý tài khoản Giáo viên, Học sinh (ID & MK) và lịch sử chỉnh sửa lớp',
            kpi: 'Quản lý GV & Học sinh',
            icon: 'shield-checkmark' as IoniconName,
            color: 'accentText' as ThemeColor,
            soft: 'accentSoft' as ThemeColor,
            route: '/members',
          },
        ]
      : []),
    {
      title: 'Sơ đồ chỗ ngồi',
      desc: 'Sơ đồ bàn ghế tương tác, đảo chỗ & ghép đôi bạn cùng tiến',
      kpi: `${seatedCount}/${students.length} đã xếp chỗ`,
      icon: 'grid',
      color: 'purple',
      soft: 'purpleSoft',
      route: '/seating',
    },
    {
      title: 'Điểm danh ngày',
      desc: 'Chấm chuyên cần 1 chạm, ghi lý do vắng & xuất báo cáo Zalo',
      kpi:
        presentToday === null
          ? 'Chưa điểm danh hôm nay'
          : `${presentToday}/${students.length} có mặt`,
      icon: 'checkbox',
      color: 'success',
      soft: 'successSoft',
      route: '/attendance',
    },
    {
      title: 'Quỹ lớp minh bạch',
      desc: 'Sổ thu chi rõ ràng & đánh dấu học sinh đã đóng quỹ',
      kpi: formatVnd(fundSummary.balance),
      icon: 'wallet',
      color: 'warning',
      soft: 'warningSoft',
      route: '/fund',
    },
    {
      title: 'Thời khóa biểu',
      desc: 'Lịch học T2–T7 & phân công trực nhật theo từng Tổ',
      kpi: `${todayLessons} tiết hôm nay · Trực ${todayDutyGroup}`,
      icon: 'calendar',
      color: 'accentText',
      soft: 'accentSoft',
      route: '/schedule',
    },
    ...(canAddStudents
      ? [
          {
            title: 'Thêm học sinh',
            desc: 'Tạo tài khoản học sinh mới kèm Số ID & mật khẩu riêng tự đặt',
            kpi: canViewAll ? `${students.length} học sinh` : 'Tạo ID & mật khẩu riêng',
            icon: 'person-add' as IoniconName,
            color: 'accentText' as ThemeColor,
            soft: 'accentSoft' as ThemeColor,
            route: '/student-form',
          },
        ]
      : []),
    ...(isTeacher
      ? [
          {
            title: 'Nhập nhanh cả lớp',
            desc: 'Dán danh sách tên nhiều học sinh để thêm tự động',
            kpi: 'Tự tạo mã & chia tổ nhanh',
            icon: 'people-circle' as IoniconName,
            color: 'success' as ThemeColor,
            soft: 'successSoft' as ThemeColor,
            route: '/bulk-students',
          },
        ]
      : []),
    ...(!canEditClass
      ? [
          {
            title: 'Ghi thành tích mới',
            desc: 'Gửi thành tích học tập, CLB lên để giáo viên duyệt',
            kpi: `${totals.approved} mục đã duyệt`,
            icon: 'trophy' as IoniconName,
            color: 'accentText' as ThemeColor,
            soft: 'accentSoft' as ThemeColor,
            route: '/entry-form',
          },
        ]
      : []),
  ];

  const adminTools: ToolRowItem[] = [
    {
      title: 'Bức tường Kudos',
      desc: 'Gửi thiệp khen, cảm ơn & lan toả năng lượng tích cực',
      kpi: `${kudos.length} lời khen`,
      icon: 'heart',
      color: 'danger',
      soft: 'dangerSoft',
      route: '/kudos',
      tag: 'HOT',
    },
    ...(canViewAll
      ? [
          {
            title: 'Gọi tên & Chia nhóm',
            desc: 'Vòng quay ngẫu nhiên kiểm tra bài cũ, cộng điểm ngay',
            kpi: `${students.length} học sinh sẵn sàng`,
            icon: 'shuffle' as IoniconName,
            color: 'purple' as ThemeColor,
            soft: 'purpleSoft' as ThemeColor,
            route: '/randomizer',
          },
        ]
      : []),
    {
      title: 'Bình chọn lớp',
      desc: 'Lấy ý kiến tập thể nhanh chóng, biểu quyết trực tuyến',
      kpi: openPolls > 0 ? `${openPolls} khảo sát đang mở` : `${polls.length} cuộc bình chọn`,
      icon: 'bar-chart',
      color: 'accentText',
      soft: 'accentSoft',
      route: '/polls',
    },
    {
      title: 'Bảng tin & GV Bộ môn',
      desc: 'Thông báo từ GVCN, Giáo viên bộ môn, lịch kiểm tra & sự kiện lớp',
      kpi: `${announcements.length} tin · ${pinnedCount} ghim`,
      icon: 'megaphone',
      color: 'warning',
      soft: 'warningSoft',
      route: '/announcements',
    },
    {
      title: 'Hộp thư góp ý',
      desc: 'Nhắn riêng hoặc góp ý ẩn danh trực tiếp tới GVCN',
      kpi: isTeacher
        ? `${feedback.filter((f) => !f.resolved).length} chưa trả lời`
        : `${feedback.length} tin riêng của bạn`,
      icon: 'mail-unread',
      color: 'danger',
      soft: 'dangerSoft',
      route: '/feedback',
    },
  ];

  const creativeTools: ToolRowItem[] = [
    {
      title: 'Nhiệm vụ Săn Sticker',
      desc: 'Hoàn thành nhiệm vụ thật trong lớp để mở Sticker Hiếm - Thần Thoại & kiếm Xu',
      kpi:
        decor.claimableMissionCount > 0
          ? `${decor.claimableMissionCount} phần thưởng sẵn sàng`
          : `${decor.claimedMissions.length}/${STUDENT_MISSIONS.length} NV · ${decor.coins} Xu`,
      icon: 'trophy',
      color: 'warning',
      soft: 'warningSoft',
      route: '__missions__',
      tag: 'HOT',
      onPress: () => router.push({ pathname: '/creative', params: { tab: 'missions' } } as never),
    },
    {
      title: 'Kho Sticker & Rương Xu',
      desc: '45 Sticker, Rương Vàng/Vũ Trụ, Bảng dán kéo-thả & Xưởng làm Thiệp',
      kpi: decor.canClaimLoginReward
        ? 'Có Quà Đăng Nhập hôm nay'
        : `${decor.unlockedStickers.length}/${STICKER_CATALOG.length} Sticker`,
      icon: 'sparkles',
      color: 'danger',
      soft: 'dangerSoft',
      route: '/creative',
      tag: 'MỚI',
      onPress: () => router.push({ pathname: '/creative', params: { tab: 'vault' } } as never),
    },
    {
      title: 'Quà Đăng Nhập 7 Ngày',
      desc: 'Điểm danh mỗi ngày thưởng Xu và Sticker Hiếm, Sử Thi, Huyền Thoại',
      kpi: decor.canClaimLoginReward
        ? 'Chưa nhận hôm nay'
        : `Chuỗi ${decor.loginStreak} ngày`,
      icon: 'gift',
      color: 'success',
      soft: 'successSoft',
      route: '__daily_login__',
      onPress: () => decor.openLoginRewardModal(),
    },
    {
      title: 'Studio Trang Trí App',
      desc: '10 bảng màu, họa tiết nền, hiệu ứng hoa/tuyết, kiểu thẻ & khung Avatar',
      kpi: `Linh vật ${mascot.name} ${mascot.emoji}`,
      icon: 'color-wand',
      color: 'purple',
      soft: 'purpleSoft',
      route: '/studio',
    },
    {
      title: 'Hướng dẫn viên 7 bước',
      desc: 'Linh vật trực tiếp dẫn bạn tham quan từng khu vực & bật mí mẹo pro',
      kpi: decor.tourCompleted ? 'Đã hoàn thành' : 'Nhận Sticker Explorer',
      icon: 'compass',
      color: 'success',
      soft: 'successSoft',
      route: '__tour__',
      tag: 'TOUR',
      onPress: () => decor.startTour(),
    },
    {
      title: 'Trợ lý Linh vật Chat',
      desc: 'Hỏi đáp dữ liệu lớp, soạn tin Zalo & ra lệnh đổi theme trong 1 câu',
      kpi: `${mascot.emoji} Luôn sẵn sàng`,
      icon: 'chatbubbles',
      color: 'accentText',
      soft: 'accentSoft',
      route: '__assistant__',
      tag: 'AI',
      onPress: () => decor.openAssistant('chat'),
    },
  ];

  const sections: ToolSection[] = [
    { key: 'learning', title: 'Học tập & Trí tuệ', items: learningTools },
    { key: 'core', title: 'Điều hành lớp học', items: coreTools },
    { key: 'community', title: 'Cộng đồng & Tương tác', items: adminTools },
    { key: 'creative', title: 'Sáng tạo & Trang trí', items: creativeTools },
  ];

  const normalizedQuery = stripVietnamese(deferredQuery);
  const filteredSections = normalizedQuery
    ? sections
        .map((sec) => ({
          ...sec,
          items: sec.items.filter((item) =>
            stripVietnamese(`${item.title} ${item.desc} ${item.kpi} ${item.tag ?? ''}`).includes(
              normalizedQuery,
            ),
          ),
        }))
        .filter((sec) => sec.items.length > 0)
    : sections;

  const getTagTone = (tag?: string): { soft: ThemeColor; fg: ThemeColor } => {
    if (tag === 'HOT') return { soft: 'dangerSoft', fg: 'danger' };
    if (tag === 'AI') return { soft: 'purpleSoft', fg: 'purple' };
    if (tag === 'TOUR') return { soft: 'successSoft', fg: 'success' };
    return { soft: 'accentSoft', fg: 'accentText' };
  };

  const renderSection = (section: ToolSection) => (
    <View key={section.key} style={styles.sectionBlock}>
      <Text style={[styles.sectionTitle, { color: theme.textMuted }]}>{section.title}</Text>
      <View
        style={[
          styles.groupCard,
          Shadow.card,
          { backgroundColor: theme.card, borderColor: theme.border },
        ]}>
        {section.items.map((item, idx) => {
          const isLast = idx === section.items.length - 1;
          const tagTone = getTagTone(item.tag);
          return (
            <View key={item.route}>
              <Pressable
                onPress={() => {
                  if (item.onPress) item.onPress();
                  else router.push(item.route as never);
                }}
                accessibilityRole="button"
                accessibilityLabel={`${item.title}: ${item.kpi}`}
                style={({ pressed }) => [
                  styles.menuRow,
                  pressed && { backgroundColor: theme.backgroundElement },
                ]}>
                <View style={[styles.rowIconBox, { backgroundColor: theme[item.soft] }]}>
                  <Ionicons name={item.icon} size={20} color={theme[item.color]} />
                </View>

                <View style={styles.rowBody}>
                  <View style={styles.rowTitleLine}>
                    <Text style={[styles.rowTitle, { color: theme.text }]} numberOfLines={1}>
                      {item.title}
                    </Text>
                    {item.tag ? (
                      <View
                        style={[
                          styles.softTag,
                          { backgroundColor: theme[tagTone.soft] },
                        ]}>
                        <Text style={[styles.softTagText, { color: theme[tagTone.fg] }]}>
                          {item.tag}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                  <Text style={[styles.rowSubtitle, { color: theme.textSecondary }]} numberOfLines={1}>
                    {item.kpi}
                  </Text>
                </View>

                <Ionicons name="chevron-forward" size={16} color={theme.textMuted} />
              </Pressable>
              {!isLast ? (
                <View style={[styles.rowDivider, { backgroundColor: theme.border }]} />
              ) : null}
            </View>
          );
        })}
      </View>
    </View>
  );

  const handleExportReport = async () => {
    const text = buildClassSummaryReport({
      classInfo,
      totals,
      ranking,
      fundBalance: fundSummary.balance,
      streak: classStreak,
    });
    const res = await shareOrCopyText(text, `Báo cáo lớp ${classInfo.name}`);
    if (res === 'copied') showToast('Đã sao chép báo cáo lớp 10T4!');
    else if (res === 'shared') showToast('Đã mở hộp thoại chia sẻ!');
    else showToast('Không thể sao chép báo cáo', 'danger');
  };

  return (
    <Screen onRefresh={pullNow}>
      {/* Clean Compact Explore Header */}
      <View style={styles.headerRow}>
        <View style={styles.headerTexts}>
          <Text style={[styles.headerTitle, { color: theme.text }]} numberOfLines={1}>
            {`Khám phá lớp ${classInfo.name}`}
          </Text>
          <Text style={[styles.headerSub, { color: theme.textMuted }]} numberOfLines={1}>
            {`${livePeriod.badge} · Trực ${todayDutyGroup}`}
          </Text>
        </View>
        <Pressable
          onPress={openPalette}
          accessibilityRole="button"
          accessibilityLabel="Mở tìm kiếm nhanh toàn lớp"
          style={({ pressed }) => [
            styles.palettePill,
            { backgroundColor: theme.card, borderColor: theme.border },
            pressed && styles.pressedSoft,
          ]}>
          <Ionicons name="search" size={14} color={theme.textSecondary} />
          <Text style={[styles.palettePillText, { color: theme.textSecondary }]}>⌘K</Text>
        </Pressable>
      </View>

      {/* Clean Search Bar */}
      <View
        style={[
          styles.searchPill,
          { backgroundColor: theme.card, borderColor: theme.border },
        ]}>
        <Ionicons name="search" size={17} color={theme.textMuted} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Tìm tiện ích, điểm danh, quỹ lớp, sơ đồ..."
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

      {/* Compact Live Status Card (no gradients, no decorative noise) */}
      {!normalizedQuery ? (
        <Card style={styles.statusCard}>
          <View style={styles.statusTopRow}>
            <View style={styles.statusLiveLead}>
              <View style={[styles.liveDot, { backgroundColor: theme.success }]} />
              <Text style={[styles.statusLiveTitle, { color: theme.text }]} numberOfLines={1}>
                {livePeriod.title}
              </Text>
            </View>
            <Pressable
              onPress={() => router.push('/insights' as never)}
              accessibilityRole="button"
              accessibilityLabel={`Xem sức khoẻ lớp hạng ${health.grade}`}
              style={({ pressed }) => [
                styles.healthBadge,
                { backgroundColor: theme.accentSoft },
                pressed && styles.pressedSoft,
              ]}>
              <Ionicons name="shield-checkmark-outline" size={13} color={theme.accentText} />
              <Text style={[styles.healthBadgeText, { color: theme.accentText }]}>
                {health.isFreshStart ? 'Khởi động' : `Hạng ${health.grade} · ${health.score}đ`}
              </Text>
            </Pressable>
          </View>

          <View style={styles.statusMetaRow}>
            <View style={[styles.statusChip, { backgroundColor: theme.backgroundElement }]}>
              <Ionicons name="calendar-outline" size={12} color={theme.textSecondary} />
              <Text style={[styles.statusChipText, { color: theme.textSecondary }]}>
                {`${todayLessons} tiết`}
              </Text>
            </View>
            <View style={[styles.statusChip, { backgroundColor: theme.backgroundElement }]}>
              <Ionicons name="flame-outline" size={12} color={theme.warning} />
              <Text style={[styles.statusChipText, { color: theme.textSecondary }]}>
                {`Chuỗi ${classStreak} ngày`}
              </Text>
            </View>
            <View style={[styles.statusChip, { backgroundColor: theme.backgroundElement }]}>
              <Ionicons name="sparkles" size={12} color={theme.purple} />
              <Text style={[styles.statusChipText, { color: theme.textSecondary }]}>
                {`${decor.coins} Xu`}
              </Text>
            </View>
          </View>
        </Card>
      ) : null}

      {/* Grouped Utility Sections */}
      {filteredSections.length > 0 ? (
        filteredSections.map(renderSection)
      ) : (
        <View style={styles.emptyWrap}>
          <EmptyState
            icon={'search-outline'}
            title={'Không tìm thấy tiện ích phù hợp'}
            message={'Thử từ khoá khác hoặc mở tìm kiếm nhanh toàn lớp (⌘K).'}
          />
          <Button
            label={'Mở tìm kiếm toàn lớp (⌘K)'}
            variant={'soft'}
            size={'sm'}
            icon={'search'}
            onPress={openPalette}
          />
        </View>
      )}

      {/* Category Distribution Analytics */}
      {!normalizedQuery ? (
        <CategoryBars stats={categoryStats} title={'Thống kê thành tích theo lĩnh vực'} />
      ) : null}

      {/* 1-Tap Report Export (GVCN only) */}
      {canViewAll && !normalizedQuery ? (
        <Card style={styles.reportCard}>
          <View style={styles.reportHead}>
            <View style={[styles.rowIconBox, { backgroundColor: theme.accentSoft }]}>
              <Ionicons name="document-text-outline" size={20} color={theme.accentText} />
            </View>
            <View style={styles.flex}>
              <Text style={[styles.reportTitle, { color: theme.text }]}>
                Xuất báo cáo tổng kết lớp
              </Text>
              <Text style={[styles.reportSub, { color: theme.textSecondary }]}>
                Tạo bản tóm tắt Top thi đua, điểm & quỹ lớp để gửi nhanh nhóm Zalo.
              </Text>
            </View>
          </View>
          <Pressable
            onPress={handleExportReport}
            accessibilityRole="button"
            accessibilityLabel="Sao chép hoặc chia sẻ báo cáo tổng kết lớp"
            style={({ pressed }) => [
              styles.exportBtn,
              { backgroundColor: theme.accent },
              pressed && styles.pressedSoft,
            ]}>
            <Ionicons name="share-social-outline" size={16} color={theme.accentOnFill} />
            <Text style={[styles.exportBtnText, { color: theme.accentOnFill }]}>
              Sao chép / Chia sẻ báo cáo
            </Text>
          </Pressable>
        </Card>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  pressedSoft: { opacity: 0.76 },

  /* Header */
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  headerTexts: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  headerTitle: {
    fontSize: 24,
    fontWeight: '800',
    letterSpacing: -0.5,
  },
  headerSub: {
    fontSize: 12.5,
    fontWeight: '500',
  },
  palettePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    height: 34,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  palettePillText: {
    fontSize: 12,
    fontWeight: '700',
  },

  /* Search Bar */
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

  /* Compact Live Status Card */
  statusCard: {
    gap: 10,
    padding: 14,
  },
  statusTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  statusLiveLead: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
  },
  liveDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  statusLiveTitle: {
    flex: 1,
    fontSize: 15,
    fontWeight: '700',
  },
  healthBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: Radius.pill,
  },
  healthBadgeText: {
    fontSize: 12,
    fontWeight: '700',
  },
  statusMetaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  statusChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: Radius.pill,
  },
  statusChipText: {
    fontSize: 12,
    fontWeight: '600',
  },

  /* Grouped Menu Sections */
  sectionBlock: {
    gap: 8,
  },
  sectionTitle: {
    fontSize: 12.5,
    fontWeight: '700',
    letterSpacing: 0.2,
    paddingHorizontal: 4,
  },
  groupCard: {
    borderRadius: 18,
    borderWidth: 1,
    overflow: 'hidden',
  },
  menuRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  rowIconBox: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  rowTitleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  rowTitle: {
    fontSize: 14.5,
    fontWeight: '700',
    flexShrink: 1,
  },
  softTag: {
    paddingHorizontal: 6.5,
    paddingVertical: 2,
    borderRadius: Radius.pill,
  },
  softTagText: {
    fontSize: 9.5,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  rowSubtitle: {
    fontSize: 12.5,
    fontWeight: '500',
  },
  rowDivider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 66,
  },

  /* Empty & Report Export */
  emptyWrap: {
    alignItems: 'center',
    gap: Spacing.two,
  },
  reportCard: {
    gap: 12,
    padding: 14,
  },
  reportHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  reportTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  reportSub: {
    fontSize: 12.5,
    lineHeight: 17.5,
    marginTop: 2,
  },
  exportBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    height: 42,
    borderRadius: Radius.pill,
  },
  exportBtnText: {
    fontSize: 14,
    fontWeight: '700',
  },
});
