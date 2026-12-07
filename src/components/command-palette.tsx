/**
 * Universal Social Search Hub & Spotlight Command Palette (Cmd/Ctrl + K on web, 1-tap pill anywhere).
 *
 * Indexes students, announcements, cached Google Drive media, saved vault items,
 * kudos, polls, recent entries, tasks, study resources, and all class tools with
 * fast diacritic-insensitive Vietnamese matching, persisted recent searches,
 * category tabs, and full Web keyboard navigation (Up / Down / Enter / Esc).
 */

import Ionicons from '@expo/vector-icons/Ionicons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
} from 'react';
import {
  type GestureResponderEvent,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated';

import { Avatar } from '@/components/ui/avatar';
import { useToast } from '@/components/ui/toast';
import { formatPoints } from '@/constants/entry-meta';
import { Radius, Shadow, Spacing, type ThemeColor } from '@/constants/theme';
import { useIsDark, useTheme, useThemePreference } from '@/hooks/use-theme';
import {
  DRIVE_MEDIA_CATEGORIES,
  getCachedDriveMediaItems,
  getMemoryDriveMediaItems,
  subscribeDriveGallery,
  type DriveMediaItem,
} from '@/lib/drive-gallery';
import { buildClassSummaryReport, shareOrCopyText } from '@/lib/export';
import { stripVietnamese } from '@/lib/intelligence';
import { sanitizeHttpUrl } from '@/lib/url-safety';
import { useAuth } from '@/store/auth-store';
import { useClassStore } from '@/store/class-store';
import { useDecor } from '@/store/decor-store';
import { useSaved, type SavedCollectionTag, type SavedItemKind } from '@/store/saved-store';

type IoniconName = keyof typeof Ionicons.glyphMap;

export type SearchCategory =
  | 'all'
  | 'posts'
  | 'students'
  | 'media'
  | 'resources'
  | 'saved'
  | 'tools';

type CommandPaletteContextValue = {
  openPalette: (initialCategory?: SearchCategory | GestureResponderEvent) => void;
  closePalette: () => void;
};

const CommandPaletteContext = createContext<CommandPaletteContextValue>({
  openPalette: () => {},
  closePalette: () => {},
});

export function useCommandPalette() {
  return useContext(CommandPaletteContext);
}

const RECENT_SEARCHES_PREFIX = 'class10t4:recent-searches:v1:';
const MAX_RECENT_SEARCHES = 6;

const CATEGORY_TABS: { key: SearchCategory; label: string; icon: IoniconName }[] = [
  { key: 'all', label: 'Tất cả', icon: 'sparkles-outline' },
  { key: 'posts', label: 'Bài viết', icon: 'newspaper-outline' },
  { key: 'students', label: 'Học sinh', icon: 'people-outline' },
  { key: 'media', label: 'Ảnh & Drive', icon: 'images-outline' },
  { key: 'resources', label: 'Tài liệu', icon: 'library-outline' },
  { key: 'saved', label: 'Đã lưu', icon: 'bookmarks-outline' },
  { key: 'tools', label: 'Tiện ích', icon: 'grid-outline' },
];

const VALID_SEARCH_CATEGORIES = new Set<string>(CATEGORY_TABS.map((t) => t.key));

function isSearchCategory(value: unknown): value is SearchCategory {
  return typeof value === 'string' && VALID_SEARCH_CATEGORIES.has(value);
}

const SAVED_KIND_ICON: Record<SavedItemKind, IoniconName> = {
  announcement: 'megaphone-outline',
  photo: 'images-outline',
  resource: 'library-outline',
  kudos: 'heart-outline',
  entry: 'sparkles-outline',
  poll: 'bar-chart-outline',
};

const SAVED_TAG_LABEL: Record<SavedCollectionTag, string> = {
  important: 'Quan trọng',
  exam: 'Ôn thi',
  media: 'Ảnh đẹp',
  study: 'Học tập',
};

type CommandEntry = {
  id: string;
  category: Exclude<SearchCategory, 'all'>;
  section: string;
  title: string;
  subtitle: string;
  searchHaystack: string;
  titleNormalized: string;
  icon?: IoniconName;
  avatarName?: string;
  imageUrl?: string;
  color: ThemeColor;
  soft: ThemeColor;
  badge?: string;
  onSelect: () => void;
};

function makeSearchEntry(
  raw: Omit<CommandEntry, 'searchHaystack' | 'titleNormalized'> & { keywords?: string },
): CommandEntry {
  const { keywords = '', ...rest } = raw;
  return {
    ...rest,
    titleNormalized: stripVietnamese(raw.title),
    searchHaystack: stripVietnamese(`${raw.title} ${raw.subtitle} ${keywords}`),
  };
}

function parseRecentSearches(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      const clean = item.trim().slice(0, 60);
      if (clean.length < 2) continue;
      const key = stripVietnamese(clean);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
      if (out.length >= MAX_RECENT_SEARCHES) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function CommandPaletteProvider({ children }: { children: ReactNode }) {
  const [visible, setVisible] = useState(false);
  const [initialCategory, setInitialCategory] = useState<SearchCategory>('all');
  const [openSeq, setOpenSeq] = useState(0);

  const openPalette = useCallback((category?: SearchCategory | GestureResponderEvent) => {
    setInitialCategory(isSearchCategory(category) ? category : 'all');
    setOpenSeq((seq) => seq + 1);
    setVisible(true);
  }, []);

  const closePalette = useCallback(() => setVisible(false), []);

  // Global Cmd/Ctrl + K keyboard shortcut on Web
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setInitialCategory('all');
        setOpenSeq((seq) => seq + 1);
        setVisible((prev) => !prev);
      } else if (event.key === 'Escape') {
        setVisible(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const value = useMemo(
    () => ({ openPalette, closePalette }),
    [openPalette, closePalette],
  );

  return (
    <CommandPaletteContext.Provider value={value}>
      {children}
      {visible ? (
        <CommandPaletteModal
          key={openSeq}
          initialCategory={initialCategory}
          onClose={closePalette}
        />
      ) : null}
    </CommandPaletteContext.Provider>
  );
}

function CommandPaletteModal({
  initialCategory,
  onClose,
}: {
  initialCategory: SearchCategory;
  onClose: () => void;
}) {
  const theme = useTheme();
  const isDark = useIsDark();
  const { toggleDark } = useThemePreference();
  const { showToast } = useToast();
  const auth = useAuth();
  const decor = useDecor();
  const saved = useSaved();
  const {
    classInfo,
    ranking,
    classRosterPublic,
    tasks,
    announcements,
    resources,
    kudos,
    polls,
    entries,
    getStudent,
    totals,
    fundSummary,
    classStreak,
    isTeacher,
    isSubjectTeacher,
    canViewAll,
    canEditClass,
    canAddStudents,
  } = useClassStore();

  const recentStorageKey = `${RECENT_SEARCHES_PREFIX}${auth.userId || 'local'}`;

  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<SearchCategory>(initialCategory);
  const [activeIndex, setActiveIndex] = useState(0);
  const [recentSearches, setRecentSearches] = useState<string[]>([]);
  const [driveItems, setDriveItems] = useState<DriveMediaItem[]>(() =>
    getMemoryDriveMediaItems(),
  );
  const [failedThumbIds, setFailedThumbIds] = useState<Record<string, true>>({});
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);

  useEffect(() => {
    const t = setTimeout(() => inputRef.current?.focus(), 60);
    return () => clearTimeout(t);
  }, []);

  // Hydrate recent searches + cached Drive media items safely
  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(recentStorageKey)
      .then((raw) => {
        if (!cancelled) setRecentSearches(parseRecentSearches(raw));
      })
      .catch(() => {});

    getCachedDriveMediaItems()
      .then((cached) => {
        if (!cancelled && cached.length > 0) setDriveItems(cached);
      })
      .catch(() => {});

    const unsub = subscribeDriveGallery((nextItems) => {
      if (!cancelled) setDriveItems(nextItems);
    });

    return () => {
      cancelled = true;
      unsub();
    };
  }, [recentStorageKey]);

  const recordRecentSearch = useCallback(
    (term: string) => {
      const clean = term.trim().slice(0, 60);
      if (clean.length < 2) return;
      const cleanKey = stripVietnamese(clean);
      setRecentSearches((prev) => {
        const next = [
          clean,
          ...prev.filter((item) => stripVietnamese(item) !== cleanKey),
        ].slice(0, MAX_RECENT_SEARCHES);
        void AsyncStorage.setItem(recentStorageKey, JSON.stringify(next)).catch(() => {});
        return next;
      });
    },
    [recentStorageKey],
  );

  const clearRecentSearches = useCallback(() => {
    setRecentSearches([]);
    void AsyncStorage.removeItem(recentStorageKey).catch(() => {});
  }, [recentStorageKey]);

  const go = useCallback(
    (route: string, params?: Record<string, string>) => {
      onClose();
      if (params && Object.keys(params).length > 0) {
        router.push({ pathname: route, params } as never);
      } else {
        router.push(route as never);
      }
    },
    [onClose],
  );

  const allItems = useMemo<CommandEntry[]>(() => {
    const actions: CommandEntry[] = [
      makeSearchEntry({
        id: 'act-saved-vault',
        category: 'tools',
        section: 'Lệnh nhanh & Lưu trữ',
        title: 'Kho Lưu Trữ cá nhân (Đã lưu)',
        subtitle:
          saved.count > 0
            ? `${saved.count} mục đã đánh dấu: bài viết, ảnh Drive & tài liệu`
            : 'Xem lại thông báo, ảnh Drive & tài liệu bạn đã đánh dấu',
        keywords: 'kho luu tru da luu bookmark saved archive yeu thich',
        icon: 'bookmarks',
        color: 'accent',
        soft: 'accentSoft',
        badge: saved.count > 0 ? `${saved.count} mục` : 'Mới',
        onSelect: () => go('/saved'),
      }),
      makeSearchEntry({
        id: 'act-gallery-drive',
        category: 'tools',
        section: 'Lệnh nhanh & Lưu trữ',
        title: 'Kho Ảnh & File Google Drive K8T4_app',
        subtitle:
          driveItems.length > 0
            ? `${driveItems.length} ảnh, video & tài liệu đã đồng bộ`
            : 'Học sinh & Thầy Cô cùng tải ảnh, video, tài liệu lên Drive K8T4_app',
        keywords: 'drive google drive anh file tai len upload gallery k8t4_app album video pdf',
        icon: 'cloud-upload',
        color: 'purple',
        soft: 'purpleSoft',
        badge: 'K8T4_app',
        onSelect: () => go('/gallery'),
      }),
      makeSearchEntry({
        id: 'act-resources',
        category: 'tools',
        section: 'Lệnh nhanh & Lưu trữ',
        title: 'Kho Tài liệu & Đề cương',
        subtitle: `${resources.length} đề cương, slide & tài liệu ôn thi`,
        keywords: 'tai lieu de cuong slide on thi bai tap resources',
        icon: 'library',
        color: 'accent',
        soft: 'accentSoft',
        badge: resources.length > 0 ? `${resources.length}` : undefined,
        onSelect: () => go('/resources'),
      }),
      makeSearchEntry({
        id: 'act-study',
        category: 'tools',
        section: 'Lệnh nhanh & Lưu trữ',
        title: 'Phát biểu & Điểm học tập',
        subtitle: 'Ghi nhận phát biểu, bài tập & xếp hạng học tập lớp',
        keywords: 'phat bieu hoc tap stamp diem cong study',
        icon: 'school',
        color: 'success',
        soft: 'successSoft',
        onSelect: () => go('/study'),
      }),
      makeSearchEntry({
        id: 'act-attendance',
        category: 'tools',
        section: 'Lệnh nhanh & Lưu trữ',
        title: 'Điểm danh hôm nay',
        subtitle: 'Chấm chuyên cần 1 chạm & xuất báo cáo Zalo',
        keywords: 'diem danh chuyen can vang muon attendance',
        icon: 'checkbox',
        color: 'success',
        soft: 'successSoft',
        onSelect: () => go('/attendance'),
      }),
      makeSearchEntry({
        id: 'act-entry',
        category: 'tools',
        section: 'Lệnh nhanh & Lưu trữ',
        title: 'Ghi thành tích / Cộng điểm mới',
        subtitle: canEditClass
          ? 'Ghi điểm trực tiếp cho học sinh'
          : 'Gửi thành tích chờ GVCN duyệt',
        keywords: 'ghi diem thanh tich cong diem moi entry',
        icon: 'add-circle',
        color: 'accent',
        soft: 'accentSoft',
        onSelect: () => go('/entry-form'),
      }),
      makeSearchEntry({
        id: 'act-missions',
        category: 'tools',
        section: 'Lệnh nhanh & Lưu trữ',
        title: 'Đấu trường Nhiệm vụ & Sticker Hiếm',
        subtitle: 'Làm nhiệm vụ nhận Tiền Xu & mở khóa 16 Sticker Hiếm - Thần Thoại',
        keywords: 'nhiem vu sticker hiem xu tien xu than thoai huyen thoai mission chest',
        icon: 'trophy',
        color: 'warning',
        soft: 'warningSoft',
        badge: `${decor.coins} Xu`,
        onSelect: () => go('/creative', { tab: 'missions' }),
      }),
      makeSearchEntry({
        id: 'act-login-reward',
        category: 'tools',
        section: 'Lệnh nhanh & Lưu trữ',
        title: 'Quà Đăng Nhập 7 Ngày & Ví Xu 10T4',
        subtitle: 'Điểm danh nhận Tiền Xu & Sticker Hiếm miễn phí mỗi ngày',
        keywords: 'dang nhap qua xu diem danh 7 ngay streak coin reward',
        icon: 'gift',
        color: 'danger',
        soft: 'dangerSoft',
        badge: decor.canClaimLoginReward ? 'Nhận ngay' : `Ngày ${decor.loginStreak}`,
        onSelect: () => {
          onClose();
          decor.openLoginRewardModal();
        },
      }),
      makeSearchEntry({
        id: 'act-studio',
        category: 'tools',
        section: 'Lệnh nhanh & Lưu trữ',
        title: 'Studio Trang Trí App',
        subtitle: '10 bảng màu, họa tiết nền, hiệu ứng hạt bay, khung Avatar & linh vật',
        keywords: 'trang tri studio mau nen hieu ung hoa anh dao tuyet avatar decor',
        icon: 'color-wand',
        color: 'purple',
        soft: 'purpleSoft',
        onSelect: () => go('/studio'),
      }),
      makeSearchEntry({
        id: 'act-creative',
        category: 'tools',
        section: 'Lệnh nhanh & Lưu trữ',
        title: 'Góc Sáng Tạo & Bảng Sticker',
        subtitle: 'Dán Sticker kéo-thả, thiết kế Thiệp/Poster & Hộp quà Sticker mỗi ngày',
        keywords: 'sticker sang tao bang dan thiep poster hop qua creative album',
        icon: 'sparkles',
        color: 'danger',
        soft: 'dangerSoft',
        onSelect: () => go('/creative'),
      }),
      makeSearchEntry({
        id: 'act-tour',
        category: 'tools',
        section: 'Lệnh nhanh & Lưu trữ',
        title: 'Bắt đầu Tour Hướng dẫn viên 7 bước',
        subtitle: 'Linh vật trực tiếp dẫn bạn tham quan toàn bộ tính năng App 10T4',
        keywords: 'huong dan vien tour tham quan linh vat foxy mochi nova hoo',
        icon: 'compass',
        color: 'success',
        soft: 'successSoft',
        badge: 'Tour',
        onSelect: () => {
          onClose();
          decor.startTour();
        },
      }),
      makeSearchEntry({
        id: 'act-assistant',
        category: 'tools',
        section: 'Lệnh nhanh & Lưu trữ',
        title: 'Mở Trợ lý Linh vật & Chat thông minh',
        subtitle: 'Hỏi đáp dữ liệu lớp, soạn tin Zalo & ra lệnh đổi giao diện tức thì',
        keywords: 'tro ly linh vat chat bot huong dan hoi dap zalo',
        icon: 'chatbubbles',
        color: 'accent',
        soft: 'accentSoft',
        onSelect: () => {
          onClose();
          decor.openAssistant('chat');
        },
      }),
      makeSearchEntry({
        id: 'act-insights',
        category: 'tools',
        section: 'Lệnh nhanh & Lưu trữ',
        title: 'Trợ lý Thông minh 10T4',
        subtitle: 'Sức khoẻ lớp, cảnh báo sớm & hỏi đáp nhanh',
        keywords: 'ai tro ly thong minh insights suc khoe hoi dap copilot',
        icon: 'sparkles',
        color: 'accent',
        soft: 'accentSoft',
        onSelect: () => go('/insights'),
      }),
      ...(canAddStudents
        ? [
            makeSearchEntry({
              id: 'act-add-student',
              category: 'tools',
              section: 'Lệnh nhanh & Lưu trữ',
              title: 'Thêm học sinh mới',
              subtitle: 'Tạo tài khoản học sinh kèm Số ID & mật khẩu riêng',
              keywords: 'them hoc sinh moi tao ho so thanh vien student add id mat khau',
              icon: 'person-add',
              color: 'success',
              soft: 'successSoft',
              onSelect: () => go('/student-form'),
            }),
          ]
        : []),
      ...(isTeacher || isSubjectTeacher
        ? [
            makeSearchEntry({
              id: 'act-add-teacher',
              category: 'tools',
              section: 'Lệnh nhanh & Lưu trữ',
              title: 'Tạo tài khoản giáo viên mới',
              subtitle: 'Cấp Mã ID & mật khẩu riêng cho GV Chủ nhiệm / GV Bộ môn',
              keywords: 'tao tai khoan giao vien moi gvcn gvbm teacher add id mat khau',
              icon: 'shield-checkmark',
              color: 'warning',
              soft: 'warningSoft',
              onSelect: () => go('/teacher-form'),
            }),
          ]
        : []),
      ...(isTeacher
        ? [
            makeSearchEntry({
              id: 'act-bulk-students',
              category: 'tools',
              section: 'Lệnh nhanh & Lưu trữ',
              title: 'Nhập nhanh danh sách học sinh',
              subtitle: 'Dán danh sách tên nhiều học sinh để thêm cùng lúc',
              keywords: 'nhap nhanh danh sach nhieu hoc sinh bulk student import',
              icon: 'people-circle',
              color: 'accent',
              soft: 'accentSoft',
              onSelect: () => go('/bulk-students'),
            }),
          ]
        : []),
      makeSearchEntry({
        id: 'act-seating',
        category: 'tools',
        section: 'Lệnh nhanh & Lưu trữ',
        title: 'Sơ đồ chỗ ngồi lớp học',
        subtitle: 'Xem vị trí bàn, đổi chỗ & chia đôi bạn cùng tiến',
        keywords: 'so do cho ngoi ban ghe seating map',
        icon: 'grid',
        color: 'purple',
        soft: 'purpleSoft',
        onSelect: () => go('/seating'),
      }),
      makeSearchEntry({
        id: 'act-kudos',
        category: 'tools',
        section: 'Lệnh nhanh & Lưu trữ',
        title: 'Bức tường Vinh danh & Gửi Kudos',
        subtitle: `${kudos.length} lời khen, cảm ơn & chúc mừng bạn cùng lớp`,
        keywords: 'kudos loi khen vinh danh chuc mung cam on',
        icon: 'heart',
        color: 'danger',
        soft: 'dangerSoft',
        onSelect: () => go('/kudos'),
      }),
      makeSearchEntry({
        id: 'act-focus',
        category: 'tools',
        section: 'Lệnh nhanh & Lưu trữ',
        title: 'Phòng Tập trung Pomodoro',
        subtitle: 'Đồng hồ đếm ngược tiết học, kiểm tra 15p & ôn thi',
        keywords: 'pomodoro tap trung dong ho dem nguoc focus timer',
        icon: 'timer',
        color: 'warning',
        soft: 'warningSoft',
        onSelect: () => go('/focus'),
      }),
      makeSearchEntry({
        id: 'act-theme',
        category: 'tools',
        section: 'Lệnh nhanh & Lưu trữ',
        title: isDark ? 'Chuyển sang Giao diện Sáng' : 'Chuyển sang Giao diện Tối',
        subtitle: 'Đổi chế độ màu ngay lập tức',
        keywords: 'dark light sang toi theme giao dien',
        icon: isDark ? 'sunny' : 'moon',
        color: 'purple',
        soft: 'purpleSoft',
        onSelect: () => {
          toggleDark();
          onClose();
          showToast(isDark ? 'Đã bật chế độ Sáng' : 'Đã bật chế độ Tối', 'info');
        },
      }),
      ...(canViewAll
        ? [
            makeSearchEntry({
              id: 'act-report',
              category: 'tools',
              section: 'Lệnh nhanh & Lưu trữ',
              title: 'Sao chép Báo cáo Tổng kết Lớp',
              subtitle: 'Tạo bản tóm tắt gửi ngay vào nhóm Zalo lớp / phụ huynh',
              keywords: 'bao cao xuat zalo tong ket report export',
              icon: 'share-social',
              color: 'success',
              soft: 'successSoft',
              onSelect: async () => {
                onClose();
                const report = buildClassSummaryReport({
                  classInfo,
                  totals,
                  ranking,
                  fundBalance: fundSummary.balance,
                  streak: classStreak,
                });
                const res = await shareOrCopyText(report, `Báo cáo lớp ${classInfo.name}`);
                showToast(
                  res === 'copied' ? 'Đã sao chép báo cáo lớp!' : 'Đã mở chia sẻ báo cáo!',
                );
              },
            }),
          ]
        : []),
    ];

    const nav: CommandEntry[] = [
      makeSearchEntry({
        id: 'nav-schedule',
        category: 'tools',
        section: 'Tiện ích lớp học',
        title: 'Thời khóa biểu & Trực nhật',
        subtitle: 'Lịch học Thứ 2 – Thứ 7 và phân công tổ trực',
        keywords: 'thoi khoa bieu tkb lich hoc truc nhat schedule',
        icon: 'calendar',
        color: 'accent',
        soft: 'accentSoft',
        onSelect: () => go('/schedule'),
      }),
      makeSearchEntry({
        id: 'nav-announcements',
        category: 'tools',
        section: 'Tiện ích lớp học',
        title: 'Bảng tin & Sự kiện',
        subtitle: `${announcements.length} thông báo lớp`,
        keywords: 'bang tin thong bao su kien lich thi announcements',
        icon: 'megaphone',
        color: 'danger',
        soft: 'dangerSoft',
        onSelect: () => go('/announcements'),
      }),
      makeSearchEntry({
        id: 'nav-polls',
        category: 'tools',
        section: 'Tiện ích lớp học',
        title: 'Bình chọn & Khảo sát',
        subtitle: `${polls.length} cuộc biểu quyết ý kiến tập thể`,
        keywords: 'binh chon khao sat bo phieu polls',
        icon: 'bar-chart',
        color: 'accent',
        soft: 'accentSoft',
        onSelect: () => go('/polls'),
      }),
      makeSearchEntry({
        id: 'nav-tasks',
        category: 'tools',
        section: 'Tiện ích lớp học',
        title: 'Nhiệm vụ & Deadline',
        subtitle: `${tasks.length} bài tập & dự án lớp`,
        keywords: 'nhiem vu bai tap deadline tasks',
        icon: 'list-circle',
        color: 'purple',
        soft: 'purpleSoft',
        onSelect: () => go('/tasks'),
      }),
      makeSearchEntry({
        id: 'nav-fund',
        category: 'tools',
        section: 'Tiện ích lớp học',
        title: 'Quỹ lớp minh bạch',
        subtitle: 'Sổ thu chi & theo dõi đóng quỹ học kỳ',
        keywords: 'quy lop thu chi tien dong quy fund',
        icon: 'wallet',
        color: 'warning',
        soft: 'warningSoft',
        onSelect: () => go('/fund'),
      }),
      ...(canViewAll
        ? [
            makeSearchEntry({
              id: 'nav-randomizer',
              category: 'tools',
              section: 'Tiện ích lớp học',
              title: 'Gọi tên ngẫu nhiên & Chia nhóm',
              subtitle: 'Vòng quay kiểm tra bài cũ & tách nhóm công bằng',
              keywords: 'goi ten ngau nhien chia nhom quay randomizer',
              icon: 'shuffle',
              color: 'purple',
              soft: 'purpleSoft',
              onSelect: () => go('/randomizer'),
            }),
          ]
        : []),
      makeSearchEntry({
        id: 'nav-feedback',
        category: 'tools',
        section: 'Tiện ích lớp học',
        title: 'Hộp thư Góp ý Bảo mật',
        subtitle: 'Nhắn riêng hoặc ẩn danh tới GVCN',
        keywords: 'hop thu gop y an danh bao mat feedback',
        icon: 'mail-unread',
        color: 'danger',
        soft: 'dangerSoft',
        onSelect: () => go('/feedback'),
      }),
      ...(isTeacher
        ? [
            makeSearchEntry({
              id: 'nav-members',
              category: 'tools',
              section: 'Tiện ích lớp học',
              title: 'Bảo mật & Nhật ký chỉnh sửa',
              subtitle: 'Xem lịch sử chỉnh sửa dữ liệu và trạng thái bảo mật lớp',
              keywords: 'thanh vien bao mat nhat ky chinh sua mat khau members',
              icon: 'shield-checkmark',
              color: 'accent',
              soft: 'accentSoft',
              onSelect: () => go('/members'),
            }),
          ]
        : []),
    ];

    /* Saved Vault Items */
    const savedEntries: CommandEntry[] = saved.items.map((item) =>
      makeSearchEntry({
        id: `sav-${item.id}`,
        category: 'saved',
        section: 'Kho Lưu Trữ đã đánh dấu',
        title: item.title,
        subtitle: [item.subtitle || item.preview || 'Mục đã lưu', item.author]
          .filter(Boolean)
          .join(' · '),
        keywords: `${item.preview ?? ''} ${item.author ?? ''} ${item.kind} ${SAVED_TAG_LABEL[item.tag]} da luu`,
        icon: SAVED_KIND_ICON[item.kind],
        imageUrl: sanitizeHttpUrl(item.imageUrl),
        color: 'accent',
        soft: 'accentSoft',
        badge: SAVED_TAG_LABEL[item.tag],
        onSelect: () => go(item.route, item.routeParams),
      }),
    );

    /* Students (privacy-safe: full profile from ranking + public directory fallback) */
    const rankedStudentIds = new Set(ranking.map((r) => r.student.id));
    const studentItems: CommandEntry[] = ranking.map((row) =>
      makeSearchEntry({
        id: `stu-${row.student.id}`,
        category: 'students',
        section: 'Học sinh lớp ' + classInfo.name,
        title: row.student.name,
        subtitle: [row.student.code, row.student.group, row.student.position]
          .filter(Boolean)
          .join(' · '),
        keywords: `${row.student.code} ${row.student.group ?? ''} ${row.student.position ?? ''} hoc sinh`,
        avatarName: row.student.name,
        color: 'accent',
        soft: 'accentSoft',
        badge: `#${row.rank} · ${row.points}đ`,
        onSelect: () => go('/student/[id]', { id: row.student.id }),
      }),
    );

    if (!canViewAll && classRosterPublic.length > 0) {
      for (const pub of classRosterPublic) {
        if (rankedStudentIds.has(pub.id)) continue;
        studentItems.push(
          makeSearchEntry({
            id: `pubstu-${pub.id}`,
            category: 'students',
            section: 'Danh bạ lớp ' + classInfo.name,
            title: pub.name,
            subtitle: [pub.code, pub.group, pub.position].filter(Boolean).join(' · ') || 'Thành viên lớp',
            keywords: `${pub.code ?? ''} ${pub.group ?? ''} ${pub.position ?? ''} thanh vien lop`,
            avatarName: pub.name,
            color: 'accent',
            soft: 'accentSoft',
            badge: pub.group || 'Thành viên',
            onSelect: () => go('/students'),
          }),
        );
      }
    }

    /* Cached Drive Photos & Files */
    const mediaItems: CommandEntry[] = driveItems.slice(0, 40).map((item) => {
      const catMeta = DRIVE_MEDIA_CATEGORIES[item.category] ?? DRIVE_MEDIA_CATEGORIES.other;
      const safeThumb = item.itemType === 'photo' ? sanitizeHttpUrl(item.imageUrl) : undefined;
      const isPdf =
        item.mimeType?.toLowerCase().includes('pdf') ||
        item.fileName?.toLowerCase().endsWith('.pdf');
      const typeLabel =
        item.itemType === 'photo'
          ? 'Ảnh'
          : item.itemType === 'video'
            ? 'Video'
            : isPdf
              ? 'PDF'
              : 'Tệp';
      return makeSearchEntry({
        id: `drv-${item.id}`,
        category: 'media',
        section: 'Ảnh & File Google Drive',
        title: item.caption?.trim() || item.fileName || 'Tệp Google Drive',
        subtitle: `${catMeta.label} · ${item.uploaderName}${item.fileName ? ` · ${item.fileName}` : ''}`,
        keywords: `${item.fileName} ${item.caption} ${item.uploaderName} ${catMeta.label} drive anh file`,
        icon: catMeta.icon,
        imageUrl: safeThumb,
        color: catMeta.color,
        soft: catMeta.soft,
        badge: typeLabel,
        onSelect: () => go('/gallery'),
      });
    });

    /* Study Resources */
    const resourceItems: CommandEntry[] = resources.slice(0, 35).map((r) =>
      makeSearchEntry({
        id: `res-${r.id}`,
        category: 'resources',
        section: 'Kho Tài liệu & Đề cương',
        title: r.title,
        subtitle: [r.subject, r.author, r.description].filter(Boolean).join(' · '),
        keywords: `${r.subject} ${r.type} ${r.description ?? ''} ${r.author} tai lieu de cuong`,
        icon: r.type === 'video' ? 'play-circle-outline' : 'document-text-outline',
        color: 'accent',
        soft: 'accentSoft',
        badge: r.subject,
        onSelect: () => go('/resources'),
      }),
    );

    /* Announcements, Polls, Tasks, Kudos, Recent Entries */
    const annItems: CommandEntry[] = announcements.slice(0, 25).map((a) =>
      makeSearchEntry({
        id: `ann-${a.id}`,
        category: 'posts',
        section: 'Bảng tin & Thông báo',
        title: a.title,
        subtitle: `Bảng tin · ${a.author}${a.subject ? ` (${a.subject})` : ''}`,
        keywords: `${a.content} ${a.author} ${a.subject ?? ''} thong bao bang tin`,
        icon: a.pinned ? 'pin' : 'megaphone-outline',
        color: 'danger',
        soft: 'dangerSoft',
        badge: a.pinned ? 'Ghim' : undefined,
        onSelect: () => go('/announcements'),
      }),
    );

    const pollItems: CommandEntry[] = polls.slice(0, 12).map((p) => {
      const voteCount = Object.keys(p.votes ?? {}).length;
      return makeSearchEntry({
        id: `poll-${p.id}`,
        category: 'posts',
        section: 'Bình chọn & Khảo sát',
        title: p.question,
        subtitle: `${voteCount} phiếu · ${p.author}${p.description ? ` · ${p.description}` : ''}`,
        keywords: `${p.description ?? ''} ${p.options.map((o) => o.label).join(' ')} binh chon khao sat`,
        icon: 'bar-chart-outline',
        color: 'warning',
        soft: 'warningSoft',
        badge: p.closed ? 'Đã đóng' : 'Đang mở',
        onSelect: () => go('/polls'),
      });
    });

    const taskItems: CommandEntry[] = tasks.slice(0, 20).map((t) =>
      makeSearchEntry({
        id: `tsk-${t.id}`,
        category: 'posts',
        section: 'Nhiệm vụ & Deadline',
        title: t.title,
        subtitle: `${t.subject} · Hạn ${t.dueDate}${t.author ? ` · ${t.author}` : ''}`,
        keywords: `${t.subject} ${t.note ?? ''} ${t.dueDate} nhiem vu bai tap deadline`,
        icon: 'list-circle-outline',
        color: 'purple',
        soft: 'purpleSoft',
        badge: t.subject,
        onSelect: () => go('/tasks'),
      }),
    );

    const kudosItems: CommandEntry[] = kudos.slice(0, 15).map((k) => {
      const target = getStudent(k.toStudentId)?.name ?? 'Thành viên 10T4';
      const sender = k.anonymous ? 'Ẩn danh' : k.fromName;
      return makeSearchEntry({
        id: `kud-${k.id}`,
        category: 'posts',
        section: 'Bức tường Kudos',
        title: `Gửi ${target}: ${k.message}`,
        subtitle: `Từ ${sender} · ${k.claps} vỗ tay`,
        keywords: `${target} ${sender} ${k.message} kudos loi khen vinh danh`,
        icon: 'heart-outline',
        color: 'danger',
        soft: 'dangerSoft',
        badge: 'Kudos',
        onSelect: () => go('/kudos'),
      });
    });

    const entryItems: CommandEntry[] = entries.slice(0, 20).map((e) => {
      const stu = getStudent(e.studentId)?.name ?? 'Học sinh';
      const pts = formatPoints(e.points);
      return makeSearchEntry({
        id: `ent-${e.id}`,
        category: 'posts',
        section: 'Nhật ký thi đua',
        title: e.title,
        subtitle: `${stu} · ${e.date}${e.description ? ` · ${e.description}` : ''}`,
        keywords: `${stu} ${e.description ?? ''} ${e.category} ${e.kind} nhat ky thanh tich diem`,
        icon: e.points >= 0 ? 'sparkles-outline' : 'alert-circle-outline',
        color: e.points >= 0 ? 'success' : 'danger',
        soft: e.points >= 0 ? 'successSoft' : 'dangerSoft',
        badge: pts,
        onSelect: () => go('/feed'),
      });
    });

    return [
      ...savedEntries,
      ...annItems,
      ...pollItems,
      ...taskItems,
      ...kudosItems,
      ...entryItems,
      ...studentItems,
      ...mediaItems,
      ...resourceItems,
      ...actions,
      ...nav,
    ];
  }, [
    saved.items,
    saved.count,
    driveItems,
    resources,
    announcements,
    polls,
    tasks,
    kudos,
    entries,
    ranking,
    classRosterPublic,
    getStudent,
    classInfo,
    totals,
    fundSummary.balance,
    classStreak,
    isTeacher,
    isSubjectTeacher,
    canViewAll,
    canEditClass,
    canAddStudents,
    isDark,
    toggleDark,
    onClose,
    showToast,
    decor,
    go,
  ]);

  const filtered = useMemo(() => {
    const byCategory =
      category === 'all' ? allItems : allItems.filter((item) => item.category === category);

    const normalizedQuery = stripVietnamese(query);
    if (!normalizedQuery) {
      if (category === 'all') {
        // Balanced social default mix across saved, posts, media, tools
        const curated: CommandEntry[] = [];
        const take = (cat: Exclude<SearchCategory, 'all'>, max: number) => {
          let count = 0;
          for (const item of allItems) {
            if (item.category !== cat) continue;
            curated.push(item);
            count += 1;
            if (count >= max) break;
          }
        };
        take('saved', 3);
        take('posts', 4);
        take('media', 3);
        take('tools', 6);
        return curated;
      }
      return byCategory.slice(0, 24);
    }

    const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
    const matched: { item: CommandEntry; score: number }[] = [];

    for (const item of byCategory) {
      if (!tokens.every((t) => item.searchHaystack.includes(t))) continue;
      let score = 1;
      if (item.titleNormalized.startsWith(normalizedQuery)) score = 4;
      else if (item.titleNormalized.includes(normalizedQuery)) score = 3;
      else if (tokens.every((t) => item.titleNormalized.includes(t))) score = 2;
      matched.push({ item, score });
    }

    matched.sort((a, b) => b.score - a.score);
    return matched.slice(0, 28).map((m) => m.item);
  }, [allItems, category, query]);

  const safeActiveIndex =
    filtered.length > 0 ? Math.min(activeIndex, filtered.length - 1) : 0;

  const handleQueryChange = useCallback((next: string) => {
    setQuery(next);
    setActiveIndex(0);
  }, []);

  const handleCategoryChange = useCallback((next: SearchCategory) => {
    setCategory(next);
    setActiveIndex(0);
  }, []);

  const handleSelectItem = useCallback(
    (item: CommandEntry) => {
      if (query.trim().length >= 2) {
        recordRecentSearch(query);
      }
      item.onSelect();
    },
    [query, recordRecentSearch],
  );

  // Keyboard Up / Down / Enter / Esc navigation on Web
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setActiveIndex((prev) => (filtered.length > 0 ? (prev + 1) % filtered.length : 0));
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setActiveIndex((prev) =>
          filtered.length > 0 ? (prev - 1 + filtered.length) % filtered.length : 0,
        );
      } else if (event.key === 'Enter') {
        if (filtered.length > 0) {
          event.preventDefault();
          const target = filtered[safeActiveIndex];
          if (target) handleSelectItem(target);
        }
      } else if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [filtered, safeActiveIndex, handleSelectItem, onClose]);

  // Group filtered items by section preserving flat index for keyboard highlight
  const sections = useMemo(() => {
    const map = new Map<string, { item: CommandEntry; flatIndex: number }[]>();
    filtered.forEach((item, flatIndex) => {
      const list = map.get(item.section);
      if (list) list.push({ item, flatIndex });
      else map.set(item.section, [{ item, flatIndex }]);
    });
    return Array.from(map.entries());
  }, [filtered]);

  const quickDiscoveryChips = useMemo(
    () => [
      {
        key: 'schedule',
        label: 'Thời khóa biểu',
        icon: 'calendar-outline' as IoniconName,
        color: 'accent' as ThemeColor,
        onPress: () => go('/schedule'),
      },
      {
        key: 'saved',
        label: saved.count > 0 ? `Kho đã lưu (${saved.count})` : 'Kho đã lưu',
        icon: 'bookmarks-outline' as IoniconName,
        color: 'purple' as ThemeColor,
        onPress: () => go('/saved'),
      },
      {
        key: 'drive',
        label: 'Ảnh Drive',
        icon: 'images-outline' as IoniconName,
        color: 'purple' as ThemeColor,
        onPress: () => go('/gallery'),
      },
      {
        key: 'attendance',
        label: 'Điểm danh',
        icon: 'checkbox-outline' as IoniconName,
        color: 'success' as ThemeColor,
        onPress: () => go('/attendance'),
      },
      {
        key: 'study',
        label: 'Phát biểu',
        icon: 'school-outline' as IoniconName,
        color: 'warning' as ThemeColor,
        onPress: () => go('/study'),
      },
    ],
    [go, saved.count],
  );

  const isQueryEmpty = query.trim().length === 0;

  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose}>
      <Animated.View
        entering={FadeIn.duration(150)}
        style={[
          styles.backdrop,
          { backgroundColor: isDark ? 'rgba(4, 7, 15, 0.78)' : 'rgba(11, 18, 32, 0.45)' },
          Platform.OS === 'web' &&
            ({ backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)' } as object),
        ]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />

        <Animated.View
          entering={FadeInDown.springify().damping(22)}
          style={[
            styles.sheet,
            Shadow.floating,
            { backgroundColor: theme.card, borderColor: theme.border },
          ]}>
          {/* 1. Search Input Header */}
          <View style={[styles.searchRow, { borderColor: theme.border }]}>
            <Ionicons name="search" size={20} color={theme.accent} />
            <TextInput
              ref={inputRef}
              value={query}
              onChangeText={handleQueryChange}
              placeholder="Tìm bài viết, học sinh, ảnh Drive, tài liệu, đã lưu..."
              placeholderTextColor={theme.textMuted}
              returnKeyType="search"
              autoCorrect={false}
              onSubmitEditing={
                Platform.OS === 'web'
                  ? undefined
                  : () => {
                      const target = filtered[safeActiveIndex];
                      if (target) handleSelectItem(target);
                    }
              }
              style={[styles.input, { color: theme.text }]}
            />
            {query.length > 0 ? (
              <Pressable
                onPress={() => handleQueryChange('')}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel="Xoá từ khoá">
                <Ionicons name="close-circle" size={18} color={theme.textMuted} />
              </Pressable>
            ) : null}
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="Đóng tìm kiếm"
              style={[styles.escBadge, { backgroundColor: theme.backgroundElement }]}>
              <Text style={[styles.escText, { color: theme.textSecondary }]}>
                {Platform.OS === 'web' ? 'ESC' : 'Đóng'}
              </Text>
            </Pressable>
          </View>

          {/* 2. Category Tabs */}
          <View style={[styles.tabsWrap, { borderColor: theme.border }]}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.tabsScroll}>
              {CATEGORY_TABS.map((tab) => {
                const active = category === tab.key;
                const badgeNum =
                  tab.key === 'saved' && saved.count > 0
                    ? saved.count
                    : tab.key === 'media' && driveItems.length > 0
                      ? driveItems.length
                      : 0;
                return (
                  <Pressable
                    key={tab.key}
                    onPress={() => handleCategoryChange(tab.key)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    style={({ pressed }) => [
                      styles.catPill,
                      {
                        backgroundColor: active ? theme.accent : theme.backgroundElement,
                      },
                      pressed && styles.pressedSoft,
                    ]}>
                    <Ionicons
                      name={tab.icon}
                      size={13}
                      color={active ? theme.accentOnFill : theme.textSecondary}
                    />
                    <Text
                      style={[
                        styles.catPillText,
                        { color: active ? theme.accentOnFill : theme.textSecondary },
                      ]}>
                      {tab.label}
                    </Text>
                    {badgeNum > 0 ? (
                      <View
                        style={[
                          styles.catBadge,
                          {
                            backgroundColor: active
                              ? 'rgba(255,255,255,0.22)'
                              : theme.card,
                          },
                        ]}>
                        <Text
                          style={[
                            styles.catBadgeText,
                            { color: active ? theme.accentOnFill : theme.textMuted },
                          ]}>
                          {badgeNum > 99 ? '99+' : badgeNum}
                        </Text>
                      </View>
                    ) : null}
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>

          {/* 3. Results Body */}
          <ScrollView
            style={styles.results}
            contentContainerStyle={styles.resultsContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}>
            {/* Recent Searches + Quick Discovery Chips when query is empty */}
            {isQueryEmpty ? (
              <View style={styles.discoveryBlock}>
                {recentSearches.length > 0 ? (
                  <View style={styles.chipGroup}>
                    <View style={styles.chipHeaderRow}>
                      <Text style={[styles.sectionTitle, { color: theme.textMuted }]}>
                        Tìm kiếm gần đây
                      </Text>
                      <Pressable onPress={clearRecentSearches} hitSlop={8}>
                        <Text style={[styles.clearText, { color: theme.accentText }]}>
                          Xoá lịch sử
                        </Text>
                      </Pressable>
                    </View>
                    <View style={styles.chipWrap}>
                      {recentSearches.map((term) => (
                        <Pressable
                          key={term}
                          onPress={() => handleQueryChange(term)}
                          style={({ pressed }) => [
                            styles.recentChip,
                            {
                              backgroundColor: theme.backgroundElement,
                              borderColor: theme.border,
                            },
                            pressed && styles.pressedSoft,
                          ]}>
                          <Ionicons name="time-outline" size={13} color={theme.textMuted} />
                          <Text
                            style={[styles.recentChipText, { color: theme.text }]}
                            numberOfLines={1}>
                            {term}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  </View>
                ) : null}

                {category === 'all' ? (
                  <View style={styles.chipGroup}>
                    <Text style={[styles.sectionTitle, { color: theme.textMuted }]}>
                      Khám phá nhanh
                    </Text>
                    <View style={styles.chipWrap}>
                      {quickDiscoveryChips.map((chip) => (
                        <Pressable
                          key={chip.key}
                          onPress={chip.onPress}
                          style={({ pressed }) => [
                            styles.quickChip,
                            {
                              backgroundColor: theme.backgroundElement,
                              borderColor: theme.border,
                            },
                            pressed && styles.pressedSoft,
                          ]}>
                          <Ionicons name={chip.icon} size={13} color={theme[chip.color]} />
                          <Text style={[styles.quickChipText, { color: theme.text }]}>
                            {chip.label}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  </View>
                ) : null}
              </View>
            ) : null}

            {/* Filtered Section Results */}
            {sections.length === 0 ? (
              <View style={styles.empty}>
                <Ionicons name="search-outline" size={28} color={theme.textMuted} />
                <Text style={[styles.emptyTitle, { color: theme.text }]}>
                  Không tìm thấy kết quả phù hợp
                </Text>
                <Text style={[styles.emptySub, { color: theme.textSecondary }]}>
                  {category === 'saved'
                    ? 'Chưa có mục nào khớp trong Kho Lưu Trữ. Chạm biểu tượng Bookmark trên bài viết hoặc ảnh để lưu.'
                    : 'Thử tìm không dấu tên học sinh, “thời khóa biểu”, “ảnh drive”, “tài liệu” hoặc “đã lưu”.'}
                </Text>
              </View>
            ) : (
              sections.map(([sectionTitle, entriesInSection]) => (
                <View key={sectionTitle} style={styles.section}>
                  <Text style={[styles.sectionTitle, { color: theme.textMuted }]}>
                    {sectionTitle}
                  </Text>
                  {entriesInSection.map(({ item, flatIndex }) => {
                    const isActive = Platform.OS === 'web' && flatIndex === safeActiveIndex;
                    const safeThumb =
                      item.imageUrl && !failedThumbIds[item.id] ? item.imageUrl : undefined;

                    return (
                      <Pressable
                        key={item.id}
                        onPress={() => handleSelectItem(item)}
                        onHoverIn={
                          Platform.OS === 'web' ? () => setActiveIndex(flatIndex) : undefined
                        }
                        style={({ pressed }) => [
                          styles.row,
                          {
                            backgroundColor: pressed
                              ? theme.backgroundElement
                              : isActive
                                ? theme.accentSoft
                                : 'transparent',
                          },
                        ]}>
                        {item.avatarName ? (
                          <Avatar name={item.avatarName} size={36} />
                        ) : safeThumb ? (
                          <View
                            style={[
                              styles.thumbBox,
                              {
                                backgroundColor: theme.backgroundElement,
                                borderColor: theme.border,
                              },
                            ]}>
                            <Image
                              source={{ uri: safeThumb }}
                              contentFit="cover"
                              cachePolicy="memory-disk"
                              onError={() =>
                                setFailedThumbIds((prev) =>
                                  prev[item.id] ? prev : { ...prev, [item.id]: true },
                                )
                              }
                              style={styles.thumbImg}
                            />
                          </View>
                        ) : (
                          <View style={[styles.iconBox, { backgroundColor: theme[item.soft] }]}>
                            <Ionicons
                              name={item.icon ?? 'sparkles'}
                              size={18}
                              color={theme[item.color]}
                            />
                          </View>
                        )}

                        <View style={styles.rowBody}>
                          <Text
                            style={[styles.rowTitle, { color: theme.text }]}
                            numberOfLines={1}>
                            {item.title}
                          </Text>
                          <Text
                            style={[styles.rowSub, { color: theme.textSecondary }]}
                            numberOfLines={1}>
                            {item.subtitle}
                          </Text>
                        </View>

                        {item.badge ? (
                          <View style={[styles.pill, { backgroundColor: theme[item.soft] }]}>
                            <Text
                              style={[styles.pillText, { color: theme[item.color] }]}
                              numberOfLines={1}>
                              {item.badge}
                            </Text>
                          </View>
                        ) : (
                          <Ionicons
                            name="return-down-back"
                            size={14}
                            color={isActive ? theme.accent : theme.textMuted}
                          />
                        )}
                      </Pressable>
                    );
                  })}
                </View>
              ))
            )}
          </ScrollView>

          {/* 4. Footer Hint */}
          <View style={[styles.footer, { borderColor: theme.border }]}>
            <Ionicons name="sparkles" size={13} color={theme.accent} />
            <Text style={[styles.footerText, { color: theme.textMuted }]}>
              {Platform.OS === 'web'
                ? '↑↓ chọn · Enter mở · Esc đóng · Ctrl+K / ⌘K bất kỳ lúc nào'
                : 'Chạm kết quả để mở tức thì · Hỗ trợ tìm tiếng Việt không dấu'}
            </Text>
          </View>
        </Animated.View>
      </Animated.View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-start',
    alignItems: 'center',
    paddingTop: Platform.OS === 'web' ? 58 : 48,
    paddingHorizontal: Spacing.three,
    paddingBottom: Spacing.four,
  },
  sheet: {
    width: '100%',
    maxWidth: 620,
    maxHeight: '85%',
    borderRadius: Radius.xl,
    borderWidth: 1,
    overflow: 'hidden',
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two + 2,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two + 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  input: {
    flex: 1,
    fontSize: 15,
    fontWeight: '600',
    paddingVertical: 4,
    ...({ outlineStyle: 'none' } as object),
  },
  escBadge: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: Radius.xs,
  },
  escText: { fontSize: 11, fontWeight: '800' },

  /* Category Tabs */
  tabsWrap: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 8,
  },
  tabsScroll: {
    paddingHorizontal: Spacing.three,
    gap: 6,
  },
  catPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: Radius.pill,
  },
  catPillText: {
    fontSize: 12,
    fontWeight: '700',
  },
  catBadge: {
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: Radius.pill,
  },
  catBadgeText: {
    fontSize: 10,
    fontWeight: '800',
  },

  /* Results */
  results: { maxHeight: 460 },
  resultsContent: { padding: Spacing.two + 4, gap: Spacing.three },
  discoveryBlock: { gap: Spacing.two + 4 },
  chipGroup: { gap: 6 },
  chipHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingRight: Spacing.two,
  },
  clearText: {
    fontSize: 11.5,
    fontWeight: '700',
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    paddingHorizontal: Spacing.one,
  },
  recentChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: Radius.pill,
    borderWidth: 1,
    maxWidth: 180,
  },
  recentChipText: {
    fontSize: 12,
    fontWeight: '600',
  },
  quickChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  quickChipText: {
    fontSize: 12,
    fontWeight: '700',
  },

  section: { gap: 2 },
  sectionTitle: {
    fontSize: 11,
    fontWeight: '800',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    paddingHorizontal: Spacing.two,
    marginBottom: 4,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two + 2,
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.two + 1,
    borderRadius: Radius.md,
  },
  iconBox: {
    width: 36,
    height: 36,
    borderRadius: Radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbBox: {
    width: 36,
    height: 36,
    borderRadius: Radius.sm,
    borderWidth: 1,
    overflow: 'hidden',
  },
  thumbImg: {
    width: '100%',
    height: '100%',
  },
  rowBody: { flex: 1, minWidth: 0, gap: 1 },
  rowTitle: { fontSize: 14, fontWeight: '700' },
  rowSub: { fontSize: 12 },
  pill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: Radius.pill,
    maxWidth: 112,
  },
  pillText: { fontSize: 11, fontWeight: '800' },
  empty: { alignItems: 'center', gap: Spacing.two, paddingVertical: Spacing.five },
  emptyTitle: { fontSize: 15, fontWeight: '800' },
  emptySub: { fontSize: 12.5, textAlign: 'center', lineHeight: 18, paddingHorizontal: Spacing.three },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: Spacing.three,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerText: {
    fontSize: 11.5,
    fontWeight: '600',
    flex: 1,
  },
  pressedSoft: {
    opacity: 0.78,
  },
});
