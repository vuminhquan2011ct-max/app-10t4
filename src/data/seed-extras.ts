/**
 * Seed defaults for the extended classroom utilities (announcements, fund,
 * timetable, duty roster) plus quick achievement templates.
 */

import type {
  Announcement,
  ClassResource,
  ClassTask,
  DutyRoster,
  EntryCategory,
  EntryKind,
  EntryLevel,
  FeedbackItem,
  FundTransaction,
  KudosItem,
  Poll,
  ScheduleSlot,
  SeatingPlan,
  Student,
} from '@/types/models';

export const DEFAULT_DUTY_ROSTER: DutyRoster = {
  '2': 'Tổ 1',
  '3': 'Tổ 2',
  '4': 'Tổ 3',
  '5': 'Tổ 4',
  '6': 'Tổ 1',
  '7': 'Tổ 2',
};

export const DEFAULT_FUND_CYCLE_LABEL = 'Quỹ học kỳ I · 2026';
export const DEFAULT_FUND_CYCLE_AMOUNT = 100_000;

/** Khởi tạo trống để trang bảng tin luôn sạch, học sinh & giáo viên tự đăng mới từ đầu. */
export function buildInitialAnnouncements(_teacherName = 'Ngô Vũ Hảo'): Announcement[] {
  return [];
}

/** Khởi tạo sổ quỹ trống (không tạo giao dịch mẫu). */
export function buildInitialFund(): FundTransaction[] {
  return [];
}

export function buildInitialSchedule(): ScheduleSlot[] {
  const slots: Omit<ScheduleSlot, 'id'>[] = [
    // Thứ 2
    { day: 2, period: 1, session: 'morning', subject: 'Chào cờ & Sinh hoạt đầu tuần', room: 'Sân trường' },
    { day: 2, period: 2, session: 'morning', subject: 'Toán học', room: 'P.304' },
    { day: 2, period: 3, session: 'morning', subject: 'Toán học', room: 'P.304' },
    { day: 2, period: 4, session: 'morning', subject: 'Tiếng Anh', room: 'P.304' },
    { day: 2, period: 5, session: 'afternoon', subject: 'Tin học & Lập trình', room: 'Lab 02' },
    { day: 2, period: 6, session: 'afternoon', subject: 'Vovinam / GDTC', room: 'Nhà thi đấu' },
    // Thứ 3
    { day: 3, period: 1, session: 'morning', subject: 'Ngữ văn', room: 'P.304' },
    { day: 3, period: 2, session: 'morning', subject: 'Ngữ văn', room: 'P.304' },
    { day: 3, period: 3, session: 'morning', subject: 'Vật lý', room: 'P.304' },
    { day: 3, period: 4, session: 'morning', subject: 'Hóa học', room: 'P.304' },
    { day: 3, period: 5, session: 'afternoon', subject: 'Tiếng Anh giao tiếp', room: 'P.304' },
    // Thứ 4
    { day: 4, period: 1, session: 'morning', subject: 'Toán học', room: 'P.304' },
    { day: 4, period: 2, session: 'morning', subject: 'Tin học & AI', room: 'Lab 02' },
    { day: 4, period: 3, session: 'morning', subject: 'Lịch sử', room: 'P.304' },
    { day: 4, period: 4, session: 'morning', subject: 'Địa lý', room: 'P.304' },
    { day: 4, period: 5, session: 'afternoon', subject: 'STEM & Dự án lớp', room: 'Maker Space' },
    // Thứ 5
    { day: 5, period: 1, session: 'morning', subject: 'Tiếng Anh', room: 'P.304' },
    { day: 5, period: 2, session: 'morning', subject: 'Tiếng Anh', room: 'P.304' },
    { day: 5, period: 3, session: 'morning', subject: 'Vật lý', room: 'Lab Lý' },
    { day: 5, period: 4, session: 'morning', subject: 'GDKT & Pháp luật', room: 'P.304' },
    { day: 5, period: 5, session: 'afternoon', subject: 'Âm nhạc / Nhạc cụ dân tộc', room: 'P.Nghệ thuật' },
    // Thứ 6
    { day: 6, period: 1, session: 'morning', subject: 'Toán học', room: 'P.304' },
    { day: 6, period: 2, session: 'morning', subject: 'Ngữ văn', room: 'P.304' },
    { day: 6, period: 3, session: 'morning', subject: 'Hóa học', room: 'Lab Hóa' },
    { day: 6, period: 4, session: 'morning', subject: 'Sinh hoạt lớp 10T4', teacher: 'Ngô Vũ Hảo', room: 'P.304' },
    { day: 6, period: 5, session: 'afternoon', subject: 'Câu lạc bộ tự chọn', room: 'Khuôn viên trường' },
    // Thứ 7
    { day: 7, period: 1, session: 'morning', subject: 'Tự học / Bồi dưỡng đội tuyển', room: 'Thư viện' },
    { day: 7, period: 2, session: 'morning', subject: 'Hoạt động trải nghiệm & Kỹ năng', room: 'Hội trường' },
  ];

  return slots.map((slot, index) => ({ ...slot, id: `sch_init_${index + 1}` }));
}

export type EntryTemplate = {
  label: string;
  title: string;
  kind: EntryKind;
  category: EntryCategory;
  level: EntryLevel;
  points: number;
};

/** One-tap presets shown in the entry form and quick-reward bar. */
export const ENTRY_TEMPLATES: EntryTemplate[] = [
  {
    label: 'Phát biểu tốt (+1)',
    title: 'Tích cực phát biểu xây dựng bài',
    kind: 'activity',
    category: 'study',
    level: 'class',
    points: 1,
  },
  {
    label: 'Điểm 10 (+2)',
    title: 'Đạt điểm 10 kiểm tra trên lớp',
    kind: 'achievement',
    category: 'study',
    level: 'class',
    points: 2,
  },
  {
    label: 'Trực nhật tốt (+1)',
    title: 'Hoàn thành xuất sắc nhiệm vụ trực nhật',
    kind: 'activity',
    category: 'volunteer',
    level: 'class',
    points: 1,
  },
  {
    label: 'Giúp bạn học (+2)',
    title: 'Hỗ trợ bạn cùng lớp ôn tập hiệu quả',
    kind: 'activity',
    category: 'skill',
    level: 'class',
    points: 2,
  },
  {
    label: 'Văn nghệ / CLB (+3)',
    title: 'Tham gia biểu diễn văn nghệ & hoạt động CLB',
    kind: 'activity',
    category: 'art',
    level: 'school',
    points: 3,
  },
  {
    label: 'Giải cấp trường (+5)',
    title: 'Đạt giải thi đua học thuật / thể thao cấp trường',
    kind: 'achievement',
    category: 'sport',
    level: 'school',
    points: 5,
  },
];

/** Khởi tạo bình chọn trống (không tạo khảo sát mẫu). */
export function buildInitialPolls(_teacherName = 'Ngô Vũ Hảo'): Poll[] {
  return [];
}

/** Khởi tạo nhiệm vụ trống (không tạo nhiệm vụ mẫu). */
export function buildInitialTasks(_teacherName = 'Ngô Vũ Hảo'): ClassTask[] {
  return [];
}

/** Khởi tạo hộp thư góp ý trống. */
export function buildInitialFeedback(): FeedbackItem[] {
  return [];
}

/** Khởi tạo bức tường Kudos trống. */
export function buildInitialKudos(_students: Student[], _teacherName = 'Ngô Vũ Hảo'): KudosItem[] {
  return [];
}

/** Khởi tạo kho tài liệu trống. */
export function buildInitialResources(_teacherName = 'Ngô Vũ Hảo'): ClassResource[] {
  return [];
}

export function buildInitialSeating(students: Student[]): SeatingPlan {
  const cols = 4;
  const rows = Math.max(5, Math.ceil(students.length / cols));
  const seats: Record<string, string> = {};
  students.forEach((student, idx) => {
    const r = Math.floor(idx / cols);
    const c = idx % cols;
    seats[`${r}-${c}`] = student.id;
  });
  return {
    rows,
    cols,
    seats,
    updatedAt: new Date().toISOString(),
  };
}


