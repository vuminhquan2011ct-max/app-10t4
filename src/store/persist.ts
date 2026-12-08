/**
 * Initial state, defensive parsing, memoized hydration, and idle-coalesced
 * async persistence for the Class 10T4 store.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

import { DEFAULT_CLASS, buildInitialEntries, buildInitialStudents } from '@/data/seed';
import {
  DEFAULT_DUTY_ROSTER,
  DEFAULT_FUND_CYCLE_AMOUNT,
  DEFAULT_FUND_CYCLE_LABEL,
  buildInitialAnnouncements,
  buildInitialFeedback,
  buildInitialFund,
  buildInitialKudos,
  buildInitialPolls,
  buildInitialResources,
  buildInitialSchedule,
  buildInitialSeating,
  buildInitialTasks,
} from '@/data/seed-extras';
import { reportNonFatal } from '@/lib/logger';
import {
  formatPositionsDisplay,
  normalizeCustomGrants,
  normalizePositionsList,
} from '@/lib/officer-roles';
import { sanitizeHttpUrl } from '@/lib/url-safety';
import type {
  ActivityLogItem,
  Announcement,
  AnnouncementAuthorRole,
  AnnouncementReply,
  AnnouncementVisibility,
  AttendanceDay,
  ClassResource,
  ClassTask,
  DriveAttachment,
  DutyCompletionStatus,
  DutyDayLog,
  DutyRoster,
  DutyStudentRecord,
  Entry,
  FeedbackItem,
  FundTransaction,
  KudosItem,
  Poll,
  RegisteredTeacherPublic,
  Role,
  ScheduleSlot,
  SeatingPlan,
  Student,
} from '@/types/models';

import type { PersistedState } from './types';

export const STORAGE_KEY = 'class10t4:state:v1';
export const CLEAR_STUDENTS_MIGRATION_KEY = 'class10t4:students-cleared:v1';

/** WeakSet tracking already-normalized `PersistedState` instances to skip redundant re-hydration. */
const hydratedStates = new WeakSet<PersistedState>();

function markHydrated(state: PersistedState): PersistedState {
  hydratedStates.add(state);
  return state;
}

export function freshState(): PersistedState {
  const students = buildInitialStudents();
  const initialSeating = buildInitialSeating(students);
  const seating: SeatingPlan =
    students.length === 0 ? { ...initialSeating, updatedAt: '' } : initialSeating;
  return markHydrated({
    version: 1,
    classInfo: { ...DEFAULT_CLASS, goalPoints: DEFAULT_CLASS.goalPoints ?? 200 },
    students,
    entries: buildInitialEntries(students),
    role: 'teacher',
    currentStudentId: null,
    attendance: {},
    announcements: buildInitialAnnouncements(DEFAULT_CLASS.teacherName),
    fundTransactions: buildInitialFund(),
    fundPaid: {},
    fundCycleLabel: DEFAULT_FUND_CYCLE_LABEL,
    fundCycleAmount: DEFAULT_FUND_CYCLE_AMOUNT,
    schedule: buildInitialSchedule(),
    dutyRoster: { ...DEFAULT_DUTY_ROSTER },
    dutyLogs: {},
    polls: buildInitialPolls(DEFAULT_CLASS.teacherName),
    tasks: buildInitialTasks(DEFAULT_CLASS.teacherName),
    feedback: buildInitialFeedback(),
    activityLog: [],
    kudos: buildInitialKudos(students, DEFAULT_CLASS.teacherName),
    resources: buildInitialResources(DEFAULT_CLASS.teacherName),
    seating,
    registeredTeachers: [],
    deletedStudentIds: {},
    deletedTeacherIds: {},
    deletedDriveFileIds: {},
    deletedItemIds: {},
    accountsResetAt: null,
    contentResetAt: null,
  });
}

function isRole(value: unknown): value is Role {
  return value === 'teacher' || value === 'student';
}

function sanitizeRegisteredTeachers(raw: unknown): RegisteredTeacherPublic[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (item): item is RegisteredTeacherPublic =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as RegisteredTeacherPublic).id === 'string' &&
        typeof (item as RegisteredTeacherPublic).name === 'string' &&
        ((item as RegisteredTeacherPublic).role === 'teacher' ||
          (item as RegisteredTeacherPublic).role === 'subject_teacher'),
    )
    .map((item) => ({
      id: item.id,
      loginId: typeof item.loginId === 'string' ? item.loginId : '',
      name: item.name,
      role: item.role,
      subject: typeof item.subject === 'string' ? item.subject : null,
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : new Date().toISOString(),
    }));
}

function sanitizeTombstones(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof key === 'string' && key && typeof value === 'string' && value) {
      out[key] = value;
    }
  }
  return out;
}

function isDutyCompletionStatus(value: unknown): value is DutyCompletionStatus {
  return value === 'pending' || value === 'completed' || value === 'missed';
}

function isAnnouncementVisibility(value: unknown): value is AnnouncementVisibility {
  return value === 'public' || value === 'private' || value === 'selected';
}

function isAnnouncementReplyRole(
  value: unknown,
): value is AnnouncementAuthorRole | 'student' {
  return (
    value === 'teacher' ||
    value === 'subject_teacher' ||
    value === 'editor' ||
    value === 'officer' ||
    value === 'student'
  );
}

function sanitizeStringIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function sanitizeAnnouncementReplies(raw: unknown): AnnouncementReply[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map<string, AnnouncementReply>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Partial<AnnouncementReply>;
    const id = typeof r.id === 'string' ? r.id.trim() : '';
    const content = typeof r.content === 'string' ? r.content.trim() : '';
    if (!id || !content) continue;
    byId.set(id, {
      id,
      authorName:
        typeof r.authorName === 'string' && r.authorName.trim()
          ? r.authorName.trim()
          : 'Thành viên 10T4',
      authorRole: isAnnouncementReplyRole(r.authorRole) ? r.authorRole : 'student',
      authorPosition:
        typeof r.authorPosition === 'string' && r.authorPosition.trim()
          ? r.authorPosition.trim()
          : null,
      authorStudentId:
        typeof r.authorStudentId === 'string' && r.authorStudentId.trim()
          ? r.authorStudentId.trim()
          : null,
      content,
      createdAt:
        typeof r.createdAt === 'string' && r.createdAt.trim()
          ? r.createdAt.trim()
          : new Date().toISOString(),
    });
  }
  return Array.from(byId.values()).sort(
    (a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0),
  );
}

function sanitizeDriveAttachments(raw: unknown): DriveAttachment[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: DriveAttachment[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const att = item as Partial<DriveAttachment>;
    if (typeof att.id !== 'string' || !att.id.trim()) continue;
    const safeUrl = sanitizeHttpUrl(att.url);
    if (!safeUrl) continue;
    const safeThumb =
      typeof att.thumbnailUrl === 'string' && att.thumbnailUrl.trim()
        ? (sanitizeHttpUrl(att.thumbnailUrl) ?? null)
        : (att.thumbnailUrl ?? null);
    const safeDownload =
      typeof att.downloadUrl === 'string' && att.downloadUrl.trim()
        ? (sanitizeHttpUrl(att.downloadUrl) ?? null)
        : (att.downloadUrl ?? null);
    out.push({
      id: att.id.trim(),
      name: typeof att.name === 'string' && att.name.trim() ? att.name.trim() : 'Tệp đính kèm',
      url: safeUrl,
      ...(safeThumb !== undefined ? { thumbnailUrl: safeThumb } : {}),
      ...(safeDownload !== undefined ? { downloadUrl: safeDownload } : {}),
      ...(att.mimeType !== undefined ? { mimeType: att.mimeType ?? null } : {}),
      ...(typeof att.sizeBytes === 'number' && Number.isFinite(att.sizeBytes)
        ? { sizeBytes: att.sizeBytes }
        : {}),
      kind:
        att.kind === 'photo' || att.kind === 'video' || att.kind === 'document'
          ? att.kind
          : 'document',
    });
  }
  return out;
}

function sanitizeAnnouncements(raw: unknown, fallback: Announcement[]): Announcement[] {
  if (!Array.isArray(raw)) return fallback;
  return (raw as Announcement[])
    .filter(
      (item): item is Announcement =>
        Boolean(item) && typeof item === 'object' && typeof item.id === 'string',
    )
    .map((ann) => {
      const visibility: AnnouncementVisibility = isAnnouncementVisibility(ann.visibility)
        ? ann.visibility
        : 'public';
      const visibleToStudentIds =
        visibility === 'selected' ? sanitizeStringIdList(ann.visibleToStudentIds) : [];
      const authorStudentId =
        typeof ann.authorStudentId === 'string' && ann.authorStudentId.trim()
          ? ann.authorStudentId.trim()
          : null;
      const acknowledgedBy = sanitizeStringIdList(ann.acknowledgedBy);
      const replies = sanitizeAnnouncementReplies(ann.replies);
      const attachments = sanitizeDriveAttachments(ann.attachments);
      const updatedAt =
        typeof ann.updatedAt === 'string' && ann.updatedAt.trim() ? ann.updatedAt.trim() : undefined;

      return {
        ...ann,
        visibility,
        visibleToStudentIds,
        authorStudentId,
        acknowledgedBy,
        replies,
        ...(attachments !== undefined ? { attachments } : {}),
        ...(updatedAt ? { updatedAt } : {}),
      };
    });
}

function sanitizeDutyLogs(raw: unknown): Record<string, DutyDayLog> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, DutyDayLog> = {};

  for (const [dateKey, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!dateKey || !value || typeof value !== 'object' || Array.isArray(value)) continue;
    const item = value as Partial<DutyDayLog>;
    const date = typeof item.date === 'string' && item.date.trim() ? item.date.trim() : dateKey;

    const assignedSet = new Set<string>();
    if (Array.isArray(item.assignedStudentIds)) {
      for (const sid of item.assignedStudentIds) {
        if (typeof sid === 'string' && sid.trim()) assignedSet.add(sid.trim());
      }
    }

    const records: Record<string, DutyStudentRecord> = {};
    if (item.records && typeof item.records === 'object' && !Array.isArray(item.records)) {
      for (const [recKey, recVal] of Object.entries(item.records as Record<string, unknown>)) {
        if (!recVal || typeof recVal !== 'object' || Array.isArray(recVal)) continue;
        const r = recVal as Partial<DutyStudentRecord>;
        const sid =
          typeof r.studentId === 'string' && r.studentId.trim() ? r.studentId.trim() : recKey;
        if (!sid) continue;
        assignedSet.add(sid);
        records[sid] = {
          studentId: sid,
          status: isDutyCompletionStatus(r.status) ? r.status : 'pending',
          note: typeof r.note === 'string' && r.note.trim() ? r.note.trim() : null,
          evaluatedBy:
            typeof r.evaluatedBy === 'string' && r.evaluatedBy.trim() ? r.evaluatedBy.trim() : null,
          evaluatedByPosition:
            typeof r.evaluatedByPosition === 'string' && r.evaluatedByPosition.trim()
              ? r.evaluatedByPosition.trim()
              : null,
          evaluatedAt:
            typeof r.evaluatedAt === 'string' && r.evaluatedAt.trim() ? r.evaluatedAt.trim() : null,
          entryId: typeof r.entryId === 'string' && r.entryId.trim() ? r.entryId.trim() : null,
        };
      }
    }

    out[date] = {
      date,
      assignedGroup:
        typeof item.assignedGroup === 'string' && item.assignedGroup.trim()
          ? item.assignedGroup.trim()
          : null,
      assignedStudentIds: Array.from(assignedSet),
      records,
      note: typeof item.note === 'string' && item.note.trim() ? item.note.trim() : null,
      assignedBy:
        typeof item.assignedBy === 'string' && item.assignedBy.trim()
          ? item.assignedBy.trim()
          : null,
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : '',
    };
  }

  return out;
}

/** Backfill any missing fields so older saved / synced states upgrade cleanly. */
export function hydrateState(parsed: Partial<PersistedState> | null | undefined): PersistedState {
  if (!parsed || parsed.version !== 1) return freshState();
  if (hydratedStates.has(parsed as PersistedState)) {
    return parsed as PersistedState;
  }
  if (!Array.isArray(parsed.students) || !Array.isArray(parsed.entries)) return freshState();

  const customPositions = Array.isArray(parsed.classInfo?.customPositions)
    ? normalizePositionsList(parsed.classInfo.customPositions)
    : undefined;
  const semester1Start =
    typeof parsed.classInfo?.semester1Start === 'string' && parsed.classInfo.semester1Start.trim()
      ? parsed.classInfo.semester1Start.trim()
      : null;
  const semester1End =
    typeof parsed.classInfo?.semester1End === 'string' && parsed.classInfo.semester1End.trim()
      ? parsed.classInfo.semester1End.trim()
      : null;
  const classInfoUpdatedAt =
    typeof parsed.classInfo?.updatedAt === 'string' && parsed.classInfo.updatedAt.trim()
      ? parsed.classInfo.updatedAt.trim()
      : null;

  const classInfo = {
    ...DEFAULT_CLASS,
    goalPoints: 200,
    ...parsed.classInfo,
    teacherName: parsed.classInfo?.teacherName?.trim() || DEFAULT_CLASS.teacherName,
    ...(customPositions ? { customPositions } : {}),
    ...(semester1Start ? { semester1Start } : {}),
    ...(semester1End ? { semester1End } : {}),
    ...(classInfoUpdatedAt ? { updatedAt: classInfoUpdatedAt } : {}),
  };

  return markHydrated({
    version: 1,
    classInfo,
    students: (parsed.students as Student[]).map((s) => {
      const positions = normalizePositionsList(s.positions, s.position);
      const customPermissions = normalizeCustomGrants(s.customPermissions);
      return {
        ...s,
        position: formatPositionsDisplay(positions),
        positions,
        ...(customPermissions.length > 0 ? { customPermissions } : { customPermissions: [] }),
        phone: s.phone ?? null,
        email: s.email ?? null,
        address: s.address ?? null,
        note: s.note ?? null,
      };
    }),
    entries: (parsed.entries as Entry[]).map((e) => ({
      ...e,
      proofUrl: e.proofUrl ? (sanitizeHttpUrl(e.proofUrl) ?? null) : null,
      ...(typeof e.subject === 'string' && e.subject.trim()
        ? { subject: e.subject.trim() }
        : e.subject === null
          ? { subject: null }
          : {}),
      ...(typeof e.speechCount === 'number' && Number.isFinite(e.speechCount) && e.speechCount > 0
        ? { speechCount: Math.max(1, Math.round(e.speechCount)) }
        : {}),
    })),
    role: isRole(parsed.role) ? parsed.role : 'teacher',
    currentStudentId: parsed.currentStudentId ?? null,
    attendance:
      parsed.attendance && typeof parsed.attendance === 'object'
        ? (parsed.attendance as Record<string, AttendanceDay>)
        : {},
    announcements: sanitizeAnnouncements(
      parsed.announcements,
      buildInitialAnnouncements(classInfo.teacherName),
    ),
    fundTransactions: Array.isArray(parsed.fundTransactions)
      ? (parsed.fundTransactions as FundTransaction[])
      : buildInitialFund(),
    fundPaid:
      parsed.fundPaid && typeof parsed.fundPaid === 'object'
        ? (parsed.fundPaid as Record<string, boolean>)
        : {},
    fundCycleLabel:
      typeof parsed.fundCycleLabel === 'string' && parsed.fundCycleLabel.trim()
        ? parsed.fundCycleLabel
        : DEFAULT_FUND_CYCLE_LABEL,
    fundCycleAmount:
      typeof parsed.fundCycleAmount === 'number' && Number.isFinite(parsed.fundCycleAmount)
        ? parsed.fundCycleAmount
        : DEFAULT_FUND_CYCLE_AMOUNT,
    schedule: Array.isArray(parsed.schedule)
      ? (parsed.schedule as ScheduleSlot[])
      : buildInitialSchedule(),
    dutyRoster:
      parsed.dutyRoster && typeof parsed.dutyRoster === 'object'
        ? ({ ...DEFAULT_DUTY_ROSTER, ...parsed.dutyRoster } as DutyRoster)
        : { ...DEFAULT_DUTY_ROSTER },
    dutyLogs: sanitizeDutyLogs(parsed.dutyLogs),
    polls: Array.isArray(parsed.polls)
      ? (parsed.polls as Poll[])
      : buildInitialPolls(classInfo.teacherName),
    tasks: Array.isArray(parsed.tasks)
      ? (parsed.tasks as ClassTask[]).map((t) => {
          const safeAttachments = sanitizeDriveAttachments(t.attachments);
          return safeAttachments !== undefined ? { ...t, attachments: safeAttachments } : t;
        })
      : buildInitialTasks(classInfo.teacherName),
    feedback: Array.isArray(parsed.feedback)
      ? (parsed.feedback as FeedbackItem[])
      : buildInitialFeedback(),
    activityLog: Array.isArray(parsed.activityLog)
      ? (parsed.activityLog as ActivityLogItem[])
      : [],
    kudos: Array.isArray(parsed.kudos)
      ? (parsed.kudos as KudosItem[])
      : buildInitialKudos(parsed.students as Student[], classInfo.teacherName),
    resources: Array.isArray(parsed.resources)
      ? (parsed.resources as ClassResource[]).map((r) => ({
          ...r,
          url: sanitizeHttpUrl(r.url) ?? '',
        }))
      : buildInitialResources(classInfo.teacherName),
    seating:
      parsed.seating &&
      typeof parsed.seating === 'object' &&
      typeof parsed.seating.rows === 'number' &&
      typeof parsed.seating.cols === 'number' &&
      parsed.seating.seats &&
      typeof parsed.seating.seats === 'object'
        ? (parsed.seating as SeatingPlan)
        : (parsed.students as Student[]).length === 0
          ? { ...buildInitialSeating([]), updatedAt: '' }
          : buildInitialSeating(parsed.students as Student[]),
    registeredTeachers: sanitizeRegisteredTeachers(parsed.registeredTeachers),
    deletedStudentIds: sanitizeTombstones(parsed.deletedStudentIds),
    deletedTeacherIds: sanitizeTombstones(parsed.deletedTeacherIds),
    deletedDriveFileIds: sanitizeTombstones(parsed.deletedDriveFileIds),
    deletedItemIds: sanitizeTombstones(parsed.deletedItemIds),
    accountsResetAt:
      typeof parsed.accountsResetAt === 'string' && parsed.accountsResetAt.trim()
        ? parsed.accountsResetAt.trim()
        : null,
    contentResetAt:
      typeof parsed.contentResetAt === 'string' && parsed.contentResetAt.trim()
        ? parsed.contentResetAt.trim()
        : null,
  });
}

/** Anything unexpected falls back to the seed data. */
export function parseState(raw: string): PersistedState {
  try {
    const parsed = JSON.parse(raw) as Partial<PersistedState> | null;
    return hydrateState(parsed);
  } catch {
    return freshState();
  }
}

/* ---------- Coalesced Idle Async Storage Writer (Zero Main-Thread Thrashing) ---------- */

/** Fast 32-bit FNV-1a hash + length digest to skip redundant identical storage writes. */
export function fastContentDigest(raw: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${raw.length}:${(hash >>> 0).toString(36)}`;
}

export function isStorageQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: unknown; code?: unknown; message?: unknown };
  if (
    e.name === 'QuotaExceededError' ||
    e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    e.code === 22 ||
    e.code === 1014
  ) {
    return true;
  }
  const msg = typeof e.message === 'string' ? e.message.toLowerCase() : '';
  return msg.includes('quota') || msg.includes('storage full') || msg.includes('disk full');
}

type IdleHandle = { kind: 'ric'; id: number } | { kind: 'timeout'; id: ReturnType<typeof setTimeout> };

function scheduleIdleCallback(task: () => void, timeoutMs = 1_200): IdleHandle {
  if (
    Platform.OS === 'web' &&
    typeof window !== 'undefined' &&
    typeof (window as Window & { requestIdleCallback?: unknown }).requestIdleCallback === 'function'
  ) {
    const ric = (
      window as Window & {
        requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => number;
      }
    ).requestIdleCallback;
    return { kind: 'ric', id: ric(task, { timeout: timeoutMs }) };
  }
  return { kind: 'timeout', id: setTimeout(task, 0) };
}

function cancelIdleCallbackSafe(handle: IdleHandle | null): void {
  if (!handle) return;
  if (handle.kind === 'ric') {
    if (
      typeof window !== 'undefined' &&
      typeof (window as Window & { cancelIdleCallback?: unknown }).cancelIdleCallback === 'function'
    ) {
      (
        window as Window & { cancelIdleCallback: (id: number) => void }
      ).cancelIdleCallback(handle.id);
    }
  } else {
    clearTimeout(handle.id);
  }
}

export interface DebouncedStorageWriterOptions<T> {
  key: string;
  delayMs?: number;
  maxWaitMs?: number;
  serialize?: (value: T) => string;
  onError?: (err: unknown) => void;
  /** Optional fallback reducer returning a smaller payload when storage quota is exceeded. */
  onQuotaExceeded?: (value: T) => T | null;
}

export interface DebouncedStorageWriter<T> {
  schedule: (value: T, overrideDelayMs?: number) => void;
  flush: () => Promise<boolean>;
  writeNow: (value: T) => Promise<boolean>;
  markPersisted: (value: T, rawJson?: string) => void;
  cancel: () => void;
  hasPending: () => boolean;
}

export function createDebouncedStorageWriter<T>(
  options: DebouncedStorageWriterOptions<T>,
): DebouncedStorageWriter<T> {
  const {
    key,
    delayMs = 500,
    maxWaitMs = 2_500,
    serialize = (v: T) => JSON.stringify(v),
    onError,
    onQuotaExceeded,
  } = options;

  let pendingValue: T | null = null;
  let hasPendingValue = false;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let maxWaitTimer: ReturnType<typeof setTimeout> | null = null;
  let idleHandle: IdleHandle | null = null;

  let lastWrittenRef: T | null = null;
  let lastWrittenDigest: string | null = null;
  let writeChain: Promise<boolean> = Promise.resolve(true);

  const clearTimers = () => {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (maxWaitTimer) {
      clearTimeout(maxWaitTimer);
      maxWaitTimer = null;
    }
    if (idleHandle) {
      cancelIdleCallbackSafe(idleHandle);
      idleHandle = null;
    }
  };

  const executeWrite = (value: T): Promise<boolean> => {
    const run = async (): Promise<boolean> => {
      if (value === lastWrittenRef) return true;

      let raw: string;
      try {
        raw = serialize(value);
      } catch (err) {
        onError?.(err);
        return false;
      }

      const digest = fastContentDigest(raw);
      if (digest === lastWrittenDigest) {
        lastWrittenRef = value;
        return true;
      }

      try {
        await AsyncStorage.setItem(key, raw);
        lastWrittenRef = value;
        lastWrittenDigest = digest;
        return true;
      } catch (err) {
        if (isStorageQuotaError(err) && onQuotaExceeded) {
          try {
            const trimmed = onQuotaExceeded(value);
            if (trimmed !== null) {
              const trimmedRaw = serialize(trimmed);
              const trimmedDigest = fastContentDigest(trimmedRaw);
              await AsyncStorage.setItem(key, trimmedRaw);
              lastWrittenRef = value;
              lastWrittenDigest = trimmedDigest;
              return true;
            }
          } catch (retryErr) {
            onError?.(retryErr);
            return false;
          }
        }
        onError?.(err);
        return false;
      }
    };

    const next = writeChain.then(run, run);
    writeChain = next.catch(() => false);
    return next;
  };

  const flushPendingNow = (): Promise<boolean> => {
    clearTimers();
    if (!hasPendingValue) return writeChain;

    const target = pendingValue as T;
    pendingValue = null;
    hasPendingValue = false;
    return executeWrite(target);
  };

  const scheduleIdleDrain = (): void => {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (maxWaitTimer) {
      clearTimeout(maxWaitTimer);
      maxWaitTimer = null;
    }
    if (!hasPendingValue || idleHandle) return;

    // Keep `pendingValue` & `hasPendingValue` intact until execution begins so a
    // synchronous `flush()` (e.g. on `pagehide`) never drops an idle-queued write!
    idleHandle = scheduleIdleCallback(() => {
      idleHandle = null;
      void flushPendingNow();
    });
  };

  return {
    schedule(value: T, overrideDelayMs?: number) {
      if (value === lastWrittenRef && !hasPendingValue) return;
      pendingValue = value;
      hasPendingValue = true;

      if (debounceTimer) {
        clearTimeout(debounceTimer);
      }
      if (idleHandle) {
        cancelIdleCallbackSafe(idleHandle);
        idleHandle = null;
      }

      const wait = Math.max(0, overrideDelayMs ?? delayMs);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        scheduleIdleDrain();
      }, wait);

      if (!maxWaitTimer && maxWaitMs > wait) {
        maxWaitTimer = setTimeout(() => {
          maxWaitTimer = null;
          scheduleIdleDrain();
        }, maxWaitMs);
      }
    },

    flush() {
      return flushPendingNow();
    },

    writeNow(value: T) {
      clearTimers();
      pendingValue = null;
      hasPendingValue = false;
      return executeWrite(value);
    },

    markPersisted(value: T, rawJson?: string) {
      lastWrittenRef = value;
      if (typeof rawJson === 'string') {
        lastWrittenDigest = fastContentDigest(rawJson);
      }
    },

    cancel() {
      clearTimers();
      pendingValue = null;
      hasPendingValue = false;
    },

    hasPending() {
      return hasPendingValue;
    },
  };
}

function trimStateForQuota(state: PersistedState): PersistedState {
  // Preserve all core student/entry/grade/fund/announcement data; trim non-critical logs & old tombstones.
  const trimRecord = (rec: Record<string, string> | undefined, maxEntries: number) => {
    if (!rec) return {};
    const entries = Object.entries(rec);
    if (entries.length <= maxEntries) return rec;
    entries.sort((a, b) => (b[1] || '').localeCompare(a[1] || ''));
    return Object.fromEntries(entries.slice(0, maxEntries));
  };

  return {
    ...state,
    activityLog: state.activityLog.slice(0, 10),
    kudos: state.kudos.slice(0, 60),
    deletedItemIds: trimRecord(state.deletedItemIds, 200),
    deletedDriveFileIds: trimRecord(state.deletedDriveFileIds, 200),
  };
}

const classStateWriter = createDebouncedStorageWriter<PersistedState>({
  key: STORAGE_KEY,
  delayMs: 500,
  maxWaitMs: 2_500,
  onQuotaExceeded: trimStateForQuota,
  onError: (err) => reportNonFatal('persist', err, 'persist-class-state'),
});

/**
 * Debounced, coalesced, idle-scheduled persistence for `PersistedState`.
 * Skips redundant writes via reference + content digest comparison and recovers
 * safely from `QuotaExceededError`.
 */
export function schedulePersistState(
  state: PersistedState,
  options?: { delayMs?: number },
): void {
  classStateWriter.schedule(state, options?.delayMs);
}

/** Immediately flush any queued `PersistedState` write (for `pagehide` / backgrounding). */
export async function flushPersistState(): Promise<void> {
  await classStateWriter.flush();
}

/** Cancel any scheduled (not yet flushed) `PersistedState` write. */
export function cancelScheduledPersist(): void {
  classStateWriter.cancel();
}

/** Immediately persist `state` bypassing debounce timers. */
export async function persistStateNow(state: PersistedState): Promise<boolean> {
  return classStateWriter.writeNow(state);
}

/** Record an already-hydrated snapshot so initial hydration does not re-write identical JSON. */
export function markStatePersisted(state: PersistedState, rawJson?: string): void {
  classStateWriter.markPersisted(state, rawJson);
}
