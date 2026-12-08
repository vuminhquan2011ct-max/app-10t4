/**
 * Foundation Unit Test Suite (`node --test tests/core.test.mjs`).
 *
 * Uses Node's built-in `node:test`, `node:module` (`registerHooks`), and the
 * workspace's existing `typescript` package to import & test REAL production
 * modules from `src/` directly — zero extra npm dependencies required.
 */

import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT_DIR, 'src');

/* ---------- Lightweight In-Memory Native Shims for Pure Node Testing ---------- */

const memoryStorage = new Map();
const revokedUrls = [];

globalThis.__DEV__ = false;

const originalRevokeObjectURL = URL.revokeObjectURL;
URL.revokeObjectURL = (uri) => {
  revokedUrls.push(uri);
  if (typeof originalRevokeObjectURL === 'function') {
    try {
      originalRevokeObjectURL(uri);
    } catch {
      // Ignore synthetic blob URLs in Node tests.
    }
  }
};

const VIRTUAL_PREFIX = 'virtual-shim:';

const VIRTUAL_SHIMS = {
  'react-native': `
    export const Platform = { OS: 'web', select: (obj) => obj.web ?? obj.default };
    export const AppState = {
      currentState: 'active',
      addEventListener: () => ({ remove() {} }),
    };
    export const Share = { share: async () => ({ action: 'sharedAction' }) };
  `,
  '@react-native-async-storage/async-storage': `
    const store = globalThis.__TEST_ASYNC_STORAGE__;
    const AsyncStorage = {
      getItem: async (k) => (store.has(k) ? store.get(k) : null),
      setItem: async (k, v) => { store.set(k, String(v)); },
      removeItem: async (k) => { store.delete(k); },
      clear: async () => { store.clear(); },
    };
    export default AsyncStorage;
  `,
  'expo-crypto': `
    import { randomBytes } from 'node:crypto';
    export function getRandomBytes(length) {
      return new Uint8Array(randomBytes(length));
    }
  `,
  'expo-file-system': `
    export const Paths = { cache: '/tmp' };
    export class File {
      constructor(...parts) { this.uri = parts.join('/'); }
      create() {}
      async write() {}
      async base64() { return ''; }
    }
  `,
  'expo-sharing': `
    export async function isAvailableAsync() { return false; }
    export async function shareAsync() {}
  `,
  'expo-auth-session': `
    export function makeRedirectUri() { return 'app10t4://auth-callback'; }
  `,
  'react-native-url-polyfill/auto': `export {};`,
};

globalThis.__TEST_ASYNC_STORAGE__ = memoryStorage;

function resolveTsFile(basePath) {
  const candidates = [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    `${basePath}.js`,
    `${basePath}.mjs`,
    path.join(basePath, 'index.ts'),
    path.join(basePath, 'index.tsx'),
    path.join(basePath, 'index.js'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (Object.prototype.hasOwnProperty.call(VIRTUAL_SHIMS, specifier)) {
      return { url: `${VIRTUAL_PREFIX}${specifier}`, shortCircuit: true };
    }
    if (specifier.startsWith('@/')) {
      const target = resolveTsFile(path.join(SRC_DIR, specifier.slice(2)));
      if (target) {
        return { url: pathToFileURL(target).href, shortCircuit: true };
      }
    }
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      context.parentURL?.startsWith('file://')
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const target = resolveTsFile(path.resolve(parentDir, specifier));
      if (target) {
        return { url: pathToFileURL(target).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith(VIRTUAL_PREFIX)) {
      const key = url.slice(VIRTUAL_PREFIX.length);
      return { format: 'module', source: VIRTUAL_SHIMS[key], shortCircuit: true };
    }
    if (url.startsWith('file://') && (url.endsWith('.ts') || url.endsWith('.tsx'))) {
      const filePath = fileURLToPath(url);
      const raw = fs.readFileSync(filePath, 'utf8');
      const transpiled = ts.transpileModule(raw, {
        fileName: filePath,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
          esModuleInterop: true,
          verbatimModuleSyntax: false,
        },
      });
      return { format: 'module', source: transpiled.outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

/* ---------- Load Real Production Modules ---------- */

const { freshState } = await import('@/store/persist');
const { mergeClassStates } = await import('@/store/remote');
const { computeOfficerPermissions } = await import('@/lib/officer-roles');
const { buildStudyParticipationStats, statsFor } = await import('@/lib/stats');
const { STUDY_STAMP_POINTS } = await import('@/constants/entry-meta');
const {
  hashPasswordV2,
  sha256HexPure,
  verifyPasswordHash,
  verifyPasswordHashSync,
} = await import('@/lib/password-crypto');
const {
  PRO_MAX_ATTEMPTS,
  getProLockoutRemainingMs,
  isProVaultUnlocked,
  lockProVault,
  verifyProVaultCredential,
} = await import('@/lib/pro-vault');
const { escapeCsvCell } = await import('@/lib/export');
const { isSafeHttpUrl, sanitizeHttpUrl } = await import('@/lib/url-safety');
const {
  cacheLocalPreviewUri,
  deleteFileFromDrive,
  evictLocalPreviewUri,
  extractDriveFileIdFromUrl,
  formatUploaderRoleLabel,
  getLocalPreviewUri,
  revokeAllLocalPreviewUris,
} = await import('@/lib/drive');
const {
  TIMETABLE_PHOTO_TAG,
  canDeleteDriveMediaItem,
  deleteDriveFileEverywhere,
  getCachedDriveMediaItems,
  isTimetablePhotoItem,
  saveUploadedFilesToGallery,
  stripTimetableTag,
} = await import('@/lib/drive-gallery');
const {
  activateShieldLock,
  clearShieldLock,
  computeSessionIntegrityTag,
  detectClientAutomationSignals,
  detectSessionStorageTamper,
  getShieldLockState,
  isHoneypotDecoyPath,
  isShieldLocked,
  registerShieldShredHook,
} = await import('@/lib/client-shield');
const {
  __resetDeviceIdentityCacheForTests,
  computeDeterministicFingerprint,
  formatShortDeviceTag,
  getDeviceIdentity,
  getDeviceSecurityHeaders,
} = await import('@/lib/device-identity');
const { isAccountTombstoned, isBeforeResetEpoch } = await import('@/lib/account-core');
const { buildWeeklyZaloReport } = await import('@/lib/weekly-zalo-report');
const edgeCrypto = await import(
  pathToFileURL(path.join(ROOT_DIR, 'supabase', 'functions', '_shared', 'crypto.ts')).href
);
const edgeCors = await import(
  pathToFileURL(path.join(ROOT_DIR, 'supabase', 'functions', '_shared', 'cors.ts')).href
);
const edgeDefense = await import(
  pathToFileURL(path.join(ROOT_DIR, 'supabase', 'functions', '_shared', 'security-defense.ts')).href
);

/* ---------- 1. Cloud Merge & Announcement Privacy / Replies / Pinned ---------- */

describe('mergeClassStates & announcement merging (src/store/remote.ts)', () => {
  it('preserves newer visibility & pinned updates across devices without stale overwrite', () => {
    const base = freshState();
    const olderPublic = {
      id: 'ann-priv-1',
      title: 'Họp Ban cán sự',
      content: 'Thảo luận nội bộ',
      tag: 'important',
      eventDate: null,
      pinned: false,
      likes: 2,
      author: 'GVCN',
      visibility: 'public',
      visibleToStudentIds: [],
      acknowledgedBy: ['stu-1'],
      replies: [
        {
          id: 'rep-1',
          authorName: 'An',
          authorRole: 'student',
          content: 'Em đã rõ',
          createdAt: '2026-11-26T08:00:00.000Z',
        },
        {
          id: 'rep-deleted',
          authorName: 'Bình',
          authorRole: 'student',
          content: 'Tin đã xoá',
          createdAt: '2026-11-26T08:05:00.000Z',
        },
      ],
      createdAt: '2026-11-26T07:00:00.000Z',
      updatedAt: '2026-11-26T07:00:00.000Z',
    };

    const newerSelectedPinned = {
      ...olderPublic,
      pinned: true,
      likes: 5,
      visibility: 'selected',
      visibleToStudentIds: ['stu-1', 'stu-2', 'stu-1'],
      acknowledgedBy: ['stu-2'],
      replies: [
        {
          id: 'rep-2',
          authorName: 'Chi',
          authorRole: 'officer',
          content: 'Đã nhận lịch',
          createdAt: '2026-11-26T08:10:00.000Z',
        },
      ],
      updatedAt: '2026-11-26T09:00:00.000Z',
    };

    const remoteState = {
      ...base,
      announcements: [newerSelectedPinned],
      deletedItemIds: { 'rep-deleted': '2026-11-26T09:05:00.000Z' },
    };
    const localState = {
      ...base,
      announcements: [olderPublic],
      deletedItemIds: {},
    };

    // Even when `prefer: 'local'`, newer `updatedAt` wins visibility & pinned!
    const merged = mergeClassStates(remoteState, localState, { prefer: 'local' });
    const mergedAnn = merged.announcements.find((a) => a.id === 'ann-priv-1');

    assert.ok(mergedAnn);
    assert.equal(mergedAnn.visibility, 'selected');
    assert.deepEqual(mergedAnn.visibleToStudentIds, ['stu-1', 'stu-2']);
    assert.equal(mergedAnn.pinned, true);
    assert.equal(mergedAnn.likes, 5);
    assert.deepEqual(new Set(mergedAnn.acknowledgedBy), new Set(['stu-1', 'stu-2']));
    assert.deepEqual(
      mergedAnn.replies.map((r) => r.id),
      ['rep-1', 'rep-2'],
      'Tombstoned reply must stay deleted and surviving replies must sort ascending',
    );
  });

  it('never collides distinct user posts with attachments and default title', () => {
    const base = freshState();
    const postA = {
      id: 'ann-photo-a',
      title: 'Chia sẻ ảnh / tệp tin',
      content: '',
      tag: 'event',
      eventDate: null,
      pinned: false,
      likes: 0,
      author: 'Minh',
      authorStudentId: 'stu-1',
      visibility: 'private',
      attachments: [
        {
          id: 'drv-a',
          name: 'a.jpg',
          url: 'https://drive.google.com/file/d/drv-a/view',
          kind: 'photo',
        },
      ],
      createdAt: '2026-11-26T10:00:00.000Z',
    };
    const postB = {
      ...postA,
      id: 'ann-photo-b',
      attachments: [
        {
          id: 'drv-b',
          name: 'b.jpg',
          url: 'https://drive.google.com/file/d/drv-b/view',
          kind: 'photo',
        },
      ],
      createdAt: '2026-11-26T10:05:00.000Z',
    };

    const merged = mergeClassStates(
      { ...base, announcements: [postA] },
      { ...base, announcements: [postB] },
      { prefer: 'remote' },
    );
    const ids = merged.announcements.map((a) => a.id);
    assert.ok(ids.includes('ann-photo-a'));
    assert.ok(ids.includes('ann-photo-b'));
  });

  it('discards stale pre-reset posts/messages via contentResetAt while keeping students & post-reset posts', () => {
    const base = freshState();
    const resetAt = '2026-12-08T09:00:00.000Z';
    const student = {
      id: 'stu-keep-1',
      name: 'Nguyễn Minh Quân',
      code: '10T4-01',
      gender: 'male',
      birthDate: null,
      phone: null,
      email: null,
      address: null,
      group: 'Tổ 1',
      position: null,
      note: null,
      createdAt: '2026-11-25T08:00:00.000Z',
      updatedAt: '2026-11-25T08:00:00.000Z',
    };
    const oldPost = {
      id: 'ann-stale-local',
      title: 'Bài mẫu cũ trong localStorage',
      content: 'Không được hồi sinh',
      tag: 'important',
      eventDate: null,
      pinned: true,
      likes: 5,
      author: 'GVCN',
      createdAt: '2026-12-01T08:00:00.000Z',
    };
    const newPost = {
      id: 'ann-fresh-1',
      title: 'Bài mới sau khi reset',
      content: 'Học sinh bắt đầu đăng lại',
      tag: 'event',
      eventDate: null,
      pinned: false,
      likes: 0,
      author: 'Nguyễn Minh Quân',
      createdAt: '2026-12-08T09:05:00.000Z',
    };

    const remoteClean = {
      ...base,
      students: [student],
      announcements: [newPost],
      entries: [],
      kudos: [],
      polls: [],
      tasks: [],
      feedback: [],
      resources: [],
      fundTransactions: [],
      activityLog: [],
      contentResetAt: resetAt,
    };
    const staleLocal = {
      ...base,
      students: [student],
      announcements: [oldPost],
      polls: [
        {
          id: 'pol-stale',
          question: 'Khảo sát mẫu cũ',
          description: null,
          options: [{ id: 'a', label: 'A' }],
          votes: {},
          closed: false,
          deadline: null,
          author: 'GVCN',
          createdAt: '2026-12-01T08:00:00.000Z',
        },
      ],
      activityLog: [
        {
          id: 'log-stale',
          actor: 'GVCN',
          action: 'Hoạt động cũ',
          createdAt: '2026-12-01T08:00:00.000Z',
        },
      ],
      contentResetAt: null,
    };

    const merged = mergeClassStates(remoteClean, staleLocal, { prefer: 'local' });
    assert.equal(merged.contentResetAt, resetAt);
    assert.equal(merged.students.length, 1, 'Students roster must stay 100% preserved');
    assert.deepEqual(
      merged.announcements.map((a) => a.id),
      ['ann-fresh-1'],
      'Stale pre-reset announcement must be discarded while post-reset announcement survives',
    );
    assert.equal(merged.polls.length, 0, 'Stale pre-reset poll must be discarded');
    assert.equal(merged.activityLog.length, 0, 'Stale pre-reset activity log must be discarded');
  });
});

/* ---------- 2. Officer Roles RBAC ---------- */

describe('computeOfficerPermissions (src/lib/officer-roles.ts)', () => {
  it('grants announcement posting to ALL GVCN-assigned positions and blocks regular students', () => {
    const officerPositions = [
      ['Lớp trưởng'],
      ['Lớp phó lao động'],
      ['Tổ trưởng'],
      ['Thủ quỹ lớp (Tự ghi)'],
    ];

    for (const positions of officerPositions) {
      const perms = computeOfficerPermissions({
        isTeacher: false,
        isSubjectTeacher: false,
        memberRole: 'student',
        currentStudent: { id: 'stu-1', positions, group: 'Tổ 1' },
      });
      assert.equal(perms.isOfficer, true);
      assert.equal(
        perms.canPostAnnouncements,
        true,
        `Position ${positions[0]} must be allowed to post announcements`,
      );
      assert.equal(perms.canRecordStudy, true);
      assert.equal(perms.canRecordStudyForStudent({ id: 'stu-2', group: 'Tổ 1' }), true);
      assert.equal(perms.canRecordStudyForStudent({ id: 'stu-3', group: 'Tổ 2' }), false);
    }

    const regular = computeOfficerPermissions({
      isTeacher: false,
      isSubjectTeacher: false,
      memberRole: 'student',
      currentStudent: { id: 'stu-9', positions: [], position: null, group: 'Tổ 1' },
    });
    assert.equal(regular.isOfficer, false);
    assert.equal(regular.canPostAnnouncements, false);
    assert.equal(regular.canRecordStudy, false);
    assert.equal(regular.canRecordStudyForStudent({ id: 'stu-2', group: 'Tổ 1' }), false);
  });

  it('grants class-wide stamp permission to GVCN & explicit record_study grant', () => {
    const teacher = computeOfficerPermissions({
      isTeacher: true,
      isSubjectTeacher: false,
      memberRole: 'teacher',
      currentStudent: null,
    });
    assert.equal(teacher.canRecordStudyClassWide, true);
    assert.equal(teacher.canRecordStudyForStudent({ id: 'stu-x', group: 'Tổ 4' }), true);
    assert.equal(teacher.canPostAnnouncements, true);
    assert.equal(teacher.canManageTimetablePhoto, true);
  });

  it('allows ALL authenticated class members to upload Timetable photos while keeping officer-only permissions gated', () => {
    const allowedCases = [
      {
        label: 'GVCN',
        params: { isTeacher: true, isSubjectTeacher: false, memberRole: 'teacher', currentStudent: null },
      },
      {
        label: 'Editor role (Ban cán sự)',
        params: { isTeacher: false, isSubjectTeacher: false, memberRole: 'editor', currentStudent: null },
      },
      {
        label: 'Lớp trưởng',
        params: {
          isTeacher: false,
          isSubjectTeacher: false,
          memberRole: 'student',
          currentStudent: { id: 'stu-1', positions: ['Lớp trưởng'], group: 'Tổ 1' },
        },
      },
      {
        label: 'Lớp phó học tập',
        params: {
          isTeacher: false,
          isSubjectTeacher: false,
          memberRole: 'student',
          currentStudent: { id: 'stu-2', positions: ['Lớp phó học tập'], group: 'Tổ 2' },
        },
      },
      {
        label: 'Tổ trưởng',
        params: {
          isTeacher: false,
          isSubjectTeacher: false,
          memberRole: 'student',
          currentStudent: { id: 'stu-3', positions: ['Tổ trưởng'], group: 'Tổ 3' },
        },
      },
      {
        label: 'Custom officer position',
        params: {
          isTeacher: false,
          isSubjectTeacher: false,
          memberRole: 'student',
          currentStudent: { id: 'stu-4', positions: ['Thủ quỹ lớp'], group: 'Tổ 4' },
        },
      },
      {
        label: 'Regular student',
        params: {
          isTeacher: false,
          isSubjectTeacher: false,
          memberRole: 'student',
          currentStudent: { id: 'stu-9', positions: [], position: null, group: 'Tổ 1' },
        },
      },
      {
        label: 'Subject teacher (GV Bộ môn)',
        params: {
          isTeacher: false,
          isSubjectTeacher: true,
          memberRole: 'subject_teacher',
          currentStudent: null,
        },
      },
    ];

    for (const c of allowedCases) {
      const perms = computeOfficerPermissions(c.params);
      assert.equal(
        perms.canManageTimetablePhoto,
        true,
        `${c.label} must be allowed to upload/update timetable photo`,
      );
    }

    // Regular students keep officer-only capabilities strictly locked
    const regularStudent = computeOfficerPermissions({
      isTeacher: false,
      isSubjectTeacher: false,
      memberRole: 'student',
      currentStudent: { id: 'stu-9', positions: [], position: null, group: 'Tổ 1' },
    });
    assert.equal(regularStudent.canManageTimetablePhoto, true);
    assert.equal(regularStudent.canPostAnnouncements, false);
    assert.equal(regularStudent.canRecordStudy, false);
    assert.equal(regularStudent.canManageDuty, false);
    assert.equal(regularStudent.canRecordViolation, false);
    assert.equal(regularStudent.canAssignPositions, false);

    // Unauthenticated / empty role stays blocked
    const unauthenticated = computeOfficerPermissions({
      isTeacher: false,
      isSubjectTeacher: false,
      memberRole: '',
      currentStudent: null,
    });
    assert.equal(unauthenticated.canManageTimetablePhoto, false);

    assert.equal(formatUploaderRoleLabel('editor', 'Lớp trưởng'), 'Ban cán sự · Lớp trưởng');
    assert.equal(formatUploaderRoleLabel('editor', null), 'Ban cán sự');
    assert.equal(
      isTimetablePhotoItem({
        itemType: 'photo',
        caption: `${TIMETABLE_PHOTO_TAG} Thời khóa biểu lớp 10T4`,
        category: 'class_photo',
      }),
      true,
    );
    assert.equal(
      isTimetablePhotoItem({
        itemType: 'photo',
        caption: 'Ảnh sinh hoạt lớp',
        category: 'class_photo',
      }),
      false,
    );
    assert.equal(stripTimetableTag('[TKB] Ảnh lớp [tkb] vui vẻ'), 'Ảnh lớp vui vẻ');
  });
});

/* ---------- 3. Study Stamp Stats (0.25đ/stamp, Weekly vs HK I, Zero Crossover) ---------- */

describe('statsFor & buildStudyParticipationStats (src/lib/stats.ts)', () => {
  it('computes 1 stamp = 0.25đ accurately across weeks & HK I with zero achievement crossover', () => {
    assert.equal(STUDY_STAMP_POINTS, 0.25);

    const students = [
      { id: 's1', name: 'Nguyễn An', code: '10T4-01', group: 'Tổ 1' },
      { id: 's2', name: 'Trần Bình', code: '10T4-02', group: 'Tổ 2' },
    ];
    const entries = [
      {
        id: 'e1',
        studentId: 's1',
        title: 'Phát biểu Toán',
        kind: 'study',
        category: 'study',
        level: 'class',
        date: '2026-10-06',
        description: null,
        proofUrl: null,
        points: 0.25,
        status: 'approved',
        submittedBy: 'student',
        reviewNote: null,
        subject: 'Toán',
        speechCount: 1,
        createdAt: '2026-10-06T08:00:00.000Z',
        updatedAt: '2026-10-06T08:00:00.000Z',
      },
      {
        id: 'e2',
        studentId: 's1',
        title: 'Phát biểu Vật lý',
        kind: 'study',
        category: 'study',
        level: 'class',
        date: '2026-10-14',
        description: null,
        proofUrl: null,
        points: 0.5,
        status: 'approved',
        submittedBy: 'student',
        reviewNote: null,
        subject: 'Vật lý',
        speechCount: 2,
        createdAt: '2026-10-14T08:00:00.000Z',
        updatedAt: '2026-10-14T08:00:00.000Z',
      },
      {
        id: 'e3',
        studentId: 's1',
        title: 'Giải Nhất HSG Tin học',
        kind: 'achievement',
        category: 'academic',
        level: 'city',
        date: '2026-10-14',
        description: null,
        proofUrl: null,
        points: 20,
        status: 'approved',
        submittedBy: 'teacher',
        reviewNote: null,
        createdAt: '2026-10-14T09:00:00.000Z',
        updatedAt: '2026-10-14T09:00:00.000Z',
      },
    ];

    const stuStats = statsFor(entries, 's1');
    assert.equal(stuStats.studySpeeches, 3);
    assert.equal(stuStats.studyPoints, 0.75);
    assert.equal(stuStats.achievements, 1);
    assert.equal(stuStats.academicAchievements, 1);
    assert.equal(stuStats.points, 20.75);

    const report = buildStudyParticipationStats({
      entries,
      students,
      selectedWeekStart: '2026-10-12',
      semester1Start: '2026-09-05',
      semester1End: '2027-01-15',
    });

    assert.equal(report.weekly.totalSpeeches, 2);
    assert.equal(report.weekly.totalPoints, 0.5);
    assert.equal(report.semester1.totalSpeeches, 3);
    assert.equal(report.semester1.totalPoints, 0.75);
    assert.equal(report.studentRows[0].studentId, 's1');
    assert.equal(report.studentRows[0].hk1Speeches, 3);
    assert.equal(report.studentRows[0].weeklySpeeches, 2);
  });
});

/* ---------- 4. Password Crypto & Pro Vault ---------- */

describe('password-crypto.ts & pro-vault.ts', () => {
  it('hashes with CSPRNG PBKDF2-SHA256, verifies exact password, and upgrades legacy SHA-256', async () => {
    const hash1 = await hashPasswordV2('TestPass#2026');
    const hash2 = await hashPasswordV2('TestPass#2026');
    assert.ok(hash1.startsWith('pbkdf2_sha256$'));
    assert.notEqual(hash1, hash2, 'CSPRNG salt must differ across identical passwords');

    const okRes = await verifyPasswordHash('TestPass#2026', hash1);
    assert.deepEqual(okRes, { ok: true, needsRehash: false });

    const wrongRes = await verifyPasswordHash('testpass#2026', hash1);
    assert.equal(wrongRes.ok, false);

    // Legacy `<salt>:<sha256>` format must still verify and flag `needsRehash: true`
    const legacySalt = 'legacy-salt-01';
    const legacyHash = `${legacySalt}:${sha256HexPure(`class10t4:${legacySalt}:OldSecret99`)}`;
    const legacyVerify = await verifyPasswordHash('OldSecret99', legacyHash);
    assert.deepEqual(legacyVerify, { ok: true, needsRehash: true });

    const syncOk = verifyPasswordHashSync('OldSecret99', legacyHash);
    assert.equal(syncOk.ok, true);
  });

  it('enforces server-only Pro Vault verification with zero hardcoded client secrets/hashes', async () => {
    memoryStorage.clear();
    lockProVault();
    assert.equal(isProVaultUnlocked(), false);
    assert.equal(getProLockoutRemainingMs(), 0);

    const emptyPin = await verifyProVaultCredential('', 'pin');
    assert.equal(emptyPin.ok, false);

    const badPinFormat = await verifyProVaultCredential('123', 'pin');
    assert.equal(badPinFormat.ok, false);

    // Without EXPO_PUBLIC_SERVER_SECURITY_MODE=1, valid-shaped credentials MUST fail closed
    // with server-required error and NEVER perform local hash verification.
    const pinAttempt = await verifyProVaultCredential('0000000', 'pin');
    assert.equal(pinAttempt.ok, false);
    assert.match(pinAttempt.error ?? '', /EXPO_PUBLIC_SERVER_SECURITY_MODE=1/);
    assert.equal(pinAttempt.remainingAttempts, PRO_MAX_ATTEMPTS);

    const pwdAttempt = await verifyProVaultCredential('NotAValidSecret#2026', 'password');
    assert.equal(pwdAttempt.ok, false);
    assert.match(pwdAttempt.error ?? '', /EXPO_PUBLIC_SERVER_SECURITY_MODE=1/);
    assert.equal(isProVaultUnlocked(), false);

    // Static source-scan: zero hardcoded hashes or legacy passwords remain in client bundles
    const proVaultSrc = fs.readFileSync(path.join(SRC_DIR, 'lib', 'pro-vault.ts'), 'utf8');
    for (const forbidden of [
      'EXPECTED_PASSWORD_HASH',
      'EXPECTED_PIN_HASH',
      'PWD_SALT',
      'PIN_SALT',
      'PRO_PBKDF2_ITERATIONS',
    ]) {
      assert.equal(
        proVaultSrc.includes(forbidden),
        false,
        `src/lib/pro-vault.ts must not contain ${forbidden}`,
      );
    }

    const authStoreSrc = fs.readFileSync(path.join(SRC_DIR, 'store', 'auth-store.tsx'), 'utf8');
    for (const forbidden of ['APP_ACCESS_PASSWORD', 'TEACHER_ACCESS_PASSWORD']) {
      assert.equal(
        authStoreSrc.includes(forbidden),
        false,
        `src/store/auth-store.tsx must not contain ${forbidden}`,
      );
    }
    const legacyLiteralPattern = new RegExp(`'${'vu'}${'quan'}'`, 'i');
    assert.equal(
      legacyLiteralPattern.test(authStoreSrc),
      false,
      'src/store/auth-store.tsx must not contain legacy hardcoded access password',
    );

    memoryStorage.clear();
  });
});

/* ---------- 5. CSV Formula Injection Defense ---------- */

describe('escapeCsvCell (src/lib/export.ts)', () => {
  it('neutralizes formula prefixes while preserving numeric and Vietnamese values', () => {
    assert.equal(
      escapeCsvCell('=HYPERLINK("https://evil.test","Open")'),
      `"'=HYPERLINK(""https://evil.test"",""Open"")"`,
    );
    assert.equal(escapeCsvCell('+1+1'), `'+1+1`);
    assert.equal(escapeCsvCell('-2+cmd|calc'), `'-2+cmd|calc`);
    assert.equal(escapeCsvCell('@SUM(A1:A5)'), `'@SUM(A1:A5)`);
    assert.equal(escapeCsvCell('\t=1+1'), `'\t=1+1`);
    assert.equal(escapeCsvCell('  =1+1'), `'  =1+1`);
    assert.equal(escapeCsvCell(-5), '-5');
    assert.equal(escapeCsvCell('-5'), '-5');
    assert.equal(escapeCsvCell('-0,25'), `"-0,25"`);
    assert.equal(escapeCsvCell('+0.25'), '+0.25');
    assert.equal(escapeCsvCell('Nguyễn Minh Quân'), 'Nguyễn Minh Quân');
  });
});

/* ---------- 6. URL Safety Sanitizer ---------- */

describe('url-safety.ts (isSafeHttpUrl & sanitizeHttpUrl)', () => {
  it('allows only valid http/https URLs and blocks dangerous schemes', () => {
    assert.equal(isSafeHttpUrl('https://drive.google.com/file/d/abc123/view'), true);
    assert.equal(isSafeHttpUrl('http://localhost:8081/test'), true);
    assert.equal(sanitizeHttpUrl('  https://example.com/doc.pdf  '), 'https://example.com/doc.pdf');

    assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
    assert.equal(isSafeHttpUrl('JAVASCRIPT:void(0)'), false);
    assert.equal(isSafeHttpUrl('data:text/html,<script>alert(1)</script>'), false);
    assert.equal(isSafeHttpUrl('vbscript:msgbox(1)'), false);
    assert.equal(isSafeHttpUrl('file:///etc/passwd'), false);
    assert.equal(isSafeHttpUrl('https://example.com/\nEvil'), false);
    assert.equal(sanitizeHttpUrl('javascript:alert(1)'), undefined);
  });
});

/* ---------- 7. Account Core & Blob URL Memory-Leak Revocation ---------- */

describe('account-core.ts & drive.ts blob lifecycle', () => {
  it('enforces reset epoch & tombstone predicates accurately', () => {
    const resetMs = Date.parse('2026-11-24T01:54:00.000Z');
    assert.equal(
      isBeforeResetEpoch('2026-11-23T23:00:00.000Z', '2026-11-20T00:00:00.000Z', resetMs),
      true,
    );
    assert.equal(
      isBeforeResetEpoch('2026-11-24T02:00:00.000Z', '2026-11-20T00:00:00.000Z', resetMs),
      false,
    );
    assert.equal(
      isAccountTombstoned(
        '2026-11-25T10:00:00.000Z',
        '2026-11-25T09:00:00.000Z',
        '2026-11-24T09:00:00.000Z',
      ),
      true,
    );
    assert.equal(
      isAccountTombstoned(
        '2026-11-25T08:00:00.000Z',
        '2026-11-25T09:00:00.000Z',
        '2026-11-24T09:00:00.000Z',
      ),
      false,
    );
  });

  it('revokes Web blob: URLs on replace, eviction, and bulk clear', () => {
    revokedUrls.length = 0;
    revokeAllLocalPreviewUris();
    revokedUrls.length = 0;

    cacheLocalPreviewUri('drv-1', 'blob:https://app/preview-1');
    assert.equal(getLocalPreviewUri('drv-1'), 'blob:https://app/preview-1');

    // Replacing drv-1 with a new blob must revoke the old blob
    cacheLocalPreviewUri('drv-1', 'blob:https://app/preview-2');
    assert.deepEqual(revokedUrls, ['blob:https://app/preview-1']);

    // Evicting drv-1 must revoke preview-2
    evictLocalPreviewUri('drv-1');
    assert.equal(getLocalPreviewUri('drv-1'), null);
    assert.deepEqual(revokedUrls, ['blob:https://app/preview-1', 'blob:https://app/preview-2']);
  });
});

/* ---------- 8. 1-Tap Weekly Zalo Class Summary Report ---------- */

describe('buildWeeklyZaloReport (src/lib/weekly-zalo-report.ts)', () => {
  it('aggregates attendance, duty, 0.25đ stamps, fund totals & upcoming tasks across both presets', () => {
    const base = freshState();
    const students = [
      {
        id: 'stu-1',
        name: 'Nguyễn An',
        code: '10T4-01',
        gender: 'male',
        birthDate: null,
        phone: null,
        email: null,
        address: null,
        group: 'Tổ 1',
        position: 'Lớp trưởng',
        positions: ['Lớp trưởng'],
        note: null,
        createdAt: '2026-09-05T00:00:00.000Z',
        updatedAt: '2026-09-05T00:00:00.000Z',
      },
      {
        id: 'stu-2',
        name: 'Trần Bình',
        code: '10T4-02',
        gender: 'female',
        birthDate: null,
        phone: null,
        email: null,
        address: null,
        group: 'Tổ 2',
        position: null,
        positions: [],
        note: null,
        createdAt: '2026-09-05T00:00:00.000Z',
        updatedAt: '2026-09-05T00:00:00.000Z',
      },
    ];

    const entries = [
      {
        id: 'st-1',
        studentId: 'stu-1',
        title: 'Phát biểu Toán',
        kind: 'study',
        category: 'study',
        level: 'class',
        date: '2026-10-13',
        description: null,
        proofUrl: null,
        points: 0.75,
        status: 'approved',
        submittedBy: 'student',
        reviewNote: null,
        subject: 'Toán',
        speechCount: 3,
        createdAt: '2026-10-13T08:00:00.000Z',
        updatedAt: '2026-10-13T08:00:00.000Z',
      },
      {
        id: 'st-prev',
        studentId: 'stu-2',
        title: 'Phát biểu Văn',
        kind: 'study',
        category: 'study',
        level: 'class',
        date: '2026-10-06',
        description: null,
        proofUrl: null,
        points: 0.25,
        status: 'approved',
        submittedBy: 'student',
        reviewNote: null,
        subject: 'Ngữ văn',
        speechCount: 1,
        createdAt: '2026-10-06T08:00:00.000Z',
        updatedAt: '2026-10-06T08:00:00.000Z',
      },
      {
        id: 'vio-1',
        studentId: 'stu-2',
        title: 'Quên thẻ học sinh',
        kind: 'violation',
        category: 'other',
        level: 'class',
        date: '2026-10-14',
        description: null,
        proofUrl: null,
        points: -2,
        status: 'approved',
        submittedBy: 'teacher',
        reviewNote: null,
        createdAt: '2026-10-14T08:00:00.000Z',
        updatedAt: '2026-10-14T08:00:00.000Z',
      },
    ];

    const sharedInput = {
      classInfo: {
        ...base.classInfo,
        name: '10T4',
        semester1Start: '2026-09-05',
        semester1End: '2027-01-15',
      },
      students,
      entries,
      attendance: {
        '2026-10-13': {
          date: '2026-10-13',
          records: {
            'stu-1': { status: 'present' },
            'stu-2': { status: 'absent' },
          },
          updatedAt: '2026-10-13T07:30:00.000Z',
        },
      },
      dutyLogs: {
        '2026-10-13': {
          date: '2026-10-13',
          assignedGroup: 'Tổ 1',
          assignedStudentIds: ['stu-1'],
          records: {
            'stu-1': { studentId: 'stu-1', status: 'completed' },
          },
          updatedAt: '2026-10-13T16:30:00.000Z',
        },
      },
      fundTransactions: [
        {
          id: 'tx-1',
          title: 'Thu quỹ HK I',
          kind: 'income',
          category: 'dues',
          amount: 500_000,
          date: '2026-10-12',
          note: null,
          createdAt: '2026-10-12T08:00:00.000Z',
        },
        {
          id: 'tx-2',
          title: 'Mua phấn bảng',
          kind: 'expense',
          category: 'supplies',
          amount: 120_000,
          date: '2026-10-14',
          note: null,
          createdAt: '2026-10-14T08:00:00.000Z',
        },
      ],
      fundPaid: { 'stu-1': true },
      tasks: [
        {
          id: 't-1',
          title: 'Nộp bài tập Toán Chương 2',
          subject: 'Toán',
          dueDate: '2026-10-18',
          priority: 'high',
          note: null,
          author: 'GV Toán',
          createdAt: '2026-10-13T08:00:00.000Z',
        },
      ],
      selectedWeekStart: '2026-10-12',
      referenceDate: '2026-10-14',
    };

    const parentReport = buildWeeklyZaloReport({ ...sharedInput, preset: 'parents' });
    assert.equal(parentReport.metrics.weeklySpeeches, 3);
    assert.equal(parentReport.metrics.weeklyStudyPoints, 0.75);
    assert.equal(parentReport.metrics.hk1Speeches, 4);
    assert.equal(parentReport.metrics.hk1StudyPoints, 1);
    assert.equal(parentReport.metrics.attendanceRate, 50);
    assert.equal(parentReport.metrics.dutyCompleted, 1);
    assert.equal(parentReport.metrics.fundIncome, 500_000);
    assert.equal(parentReport.metrics.fundExpense, 120_000);
    assert.equal(parentReport.metrics.fundBalance, 380_000);
    assert.equal(parentReport.metrics.violationCount, 1);
    assert.equal(parentReport.metrics.upcomingTasksCount, 1);
    assert.match(parentReport.text, /Kính gửi Quý Phụ huynh/);
    assert.match(parentReport.text, /380\.000 ₫/);
    assert.match(parentReport.text, /\+0,75đ/);
    assert.match(parentReport.text, /Nộp bài tập Toán Chương 2/);
    // Parent preset must NOT publicly name-shame the student for the violation
    assert.doesNotMatch(parentReport.text, /Quên thẻ học sinh/);

    const classReport = buildWeeklyZaloReport({ ...sharedInput, preset: 'class' });
    assert.match(classReport.text, /TỔNG KẾT TUẦN LỚP 10T4/);
    assert.match(classReport.text, /Top Stamp Tuần/);
    assert.match(classReport.text, /Nguyễn An/);
  });

  it('handles an empty week cleanly without NaN or crashes', () => {
    const base = freshState();
    const empty = buildWeeklyZaloReport({
      classInfo: base.classInfo,
      students: [],
      entries: [],
      attendance: {},
      dutyLogs: {},
      fundTransactions: [],
      tasks: [],
      selectedWeekStart: '2026-10-12',
      referenceDate: '2026-10-14',
      preset: 'parents',
    });

    assert.equal(empty.metrics.studentCount, 0);
    assert.equal(empty.metrics.attendanceRate, null);
    assert.equal(empty.metrics.weeklySpeeches, 0);
    assert.equal(empty.metrics.fundBalance, 0);
    assert.equal(empty.metrics.upcomingTasksCount, 0);
    assert.match(empty.text, /0 ₫/);
    assert.doesNotMatch(empty.text, /NaN/);
  });
});

/* ---------- 9. P0-B Edge Functions Shared Crypto Parity & CORS Allowlist ---------- */

describe('supabase/functions/_shared/crypto.ts & cors.ts (P0-B parity)', () => {
  it('maintains 100% PBKDF2-SHA256 & legacy SHA-256 format parity with src/lib/password-crypto.ts', async () => {
    // Client hash -> Edge verify
    const clientHash = await hashPasswordV2('Lop10T4#2026!');
    const edgeChecksClient = await edgeCrypto.verifyPasswordHash('Lop10T4#2026!', clientHash);
    assert.deepEqual(edgeChecksClient, { ok: true, needsRehash: false });

    const edgeRejectsWrong = await edgeCrypto.verifyPasswordHash('wrong-pass', clientHash);
    assert.equal(edgeRejectsWrong.ok, false);

    // Edge hash -> Client verify (both async & sync)
    const edgeHash = await edgeCrypto.hashPasswordV2('EdgeSecret#99', 15_000);
    assert.ok(edgeHash.startsWith('pbkdf2_sha256$15000$'));
    const clientChecksEdge = await verifyPasswordHash('EdgeSecret#99', edgeHash);
    assert.deepEqual(clientChecksEdge, { ok: true, needsRehash: false });
    assert.equal(verifyPasswordHashSync('EdgeSecret#99', edgeHash).ok, true);

    // Legacy `<salt>:<sha256>` hash -> Edge verifies & flags `needsRehash: true`
    const legacySalt = 'salt-legacy-edge';
    const legacyHash = `${legacySalt}:${sha256HexPure(`class10t4:${legacySalt}:LegacyPass42`)}`;
    const edgeLegacy = await edgeCrypto.verifyPasswordHash('LegacyPass42', legacyHash);
    assert.deepEqual(edgeLegacy, { ok: true, needsRehash: true });

    // Pro Vault PBKDF2 secret verification (both full v2 format & raw 64-hex domain format)
    const vaultV2 = await edgeCrypto.hashPasswordV2('9876543', 15_000);
    assert.equal(await edgeCrypto.verifyProVaultSecret('pin', '9876543', vaultV2), true);
    assert.equal(await edgeCrypto.verifyProVaultSecret('pin', '0000000', vaultV2), false);

    const rawHex = await edgeCrypto.derivePbkdf2Sha256Hex('9876543', 'k8t4-pro-vault-v2:pin:', 60_000);
    assert.equal(await edgeCrypto.verifyProVaultSecret('pin', '9876543', rawHex), true);
    assert.equal(await edgeCrypto.verifyProVaultSecret('pin', '1111111', rawHex), false);
  });

  it('enforces strict CORS origin allowlist & blocks disallowed origins on preflight', () => {
    const primaryProdOrigin = 'https://app-10t4.vuminhquan2011ct.workers.dev';

    // Default allowed origins (real production Cloudflare origin MUST be first)
    assert.equal(edgeCors.DEFAULT_ALLOWED_ORIGINS[0], primaryProdOrigin);
    assert.equal(edgeCors.isOriginAllowed(primaryProdOrigin), true);
    assert.equal(edgeCors.isOriginAllowed('https://app-10t4.lop10t4-fpt.workers.dev'), true);
    assert.equal(edgeCors.isOriginAllowed('http://localhost:8081'), true);
    assert.equal(edgeCors.isOriginAllowed('http://localhost:19006'), true);
    assert.equal(edgeCors.isOriginAllowed('https://app-10t4.vercel.app'), false);

    const allowedHeaders = edgeCors.buildCorsHeaders(primaryProdOrigin);
    assert.equal(allowedHeaders['Access-Control-Allow-Origin'], primaryProdOrigin);
    assert.equal(allowedHeaders.Vary, 'Origin');

    // Custom ALLOWED_ORIGINS CSV
    assert.equal(
      edgeCors.isOriginAllowed('https://staging.class10t4.edu.vn', 'https://staging.class10t4.edu.vn, https://other.test'),
      true,
    );

    // Disallowed origin must NEVER receive Access-Control-Allow-Origin (nor wildcard *)
    assert.equal(edgeCors.isOriginAllowed('https://evil.example'), false);
    const evilHeaders = edgeCors.buildCorsHeaders('https://evil.example');
    assert.equal(evilHeaders['Access-Control-Allow-Origin'], undefined);

    // OPTIONS preflight checks
    const okPreflight = edgeCors.handleCorsPreflight(
      new Request('https://fn.local/pro-vault-verify', {
        method: 'OPTIONS',
        headers: { Origin: primaryProdOrigin },
      }),
    );
    assert.ok(okPreflight);
    assert.equal(okPreflight.status, 204);
    assert.equal(okPreflight.headers.get('Access-Control-Allow-Origin'), primaryProdOrigin);

    const badPreflight = edgeCors.handleCorsPreflight(
      new Request('https://fn.local/pro-vault-verify', {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.example' },
      }),
    );
    assert.ok(badPreflight);
    assert.equal(badPreflight.status, 403);
    assert.equal(badPreflight.headers.get('Access-Control-Allow-Origin'), null);
  });
});

/* ---------- 10. 5-Layer Active Defense Engine (security-defense.ts) ---------- */

describe('supabase/functions/_shared/security-defense.ts (5-Layer Active Defense)', () => {
  function createMockClients() {
    const bansTable = new Map();
    const lockoutsTable = new Map();
    const auditLogs = [];
    const profileUpdates = [];
    const authBans = [];
    const signOuts = [];

    const privateClient = {
      from(table) {
        if (table === 'security_bans') {
          return {
            select() {
              return {
                in: async (_col, keys) => ({
                  data: keys.map((k) => bansTable.get(k)).filter(Boolean),
                  error: null,
                }),
                eq: (_col, key) => ({
                  maybeSingle: async () => ({ data: bansTable.get(key) ?? null, error: null }),
                }),
              };
            },
            upsert: async (row) => {
              bansTable.set(row.ban_key, { ...row });
              return { error: null };
            },
          };
        }
        if (table === 'security_lockouts') {
          return {
            select() {
              return {
                eq: (_col, key) => ({
                  maybeSingle: async () => ({
                    data: lockoutsTable.get(key) ?? null,
                    error: null,
                  }),
                }),
              };
            },
            upsert: async (row) => {
              lockoutsTable.set(row.lock_key, { ...row });
              return { error: null };
            },
            delete() {
              return {
                eq: async (_col, key) => {
                  lockoutsTable.delete(key);
                  return { error: null };
                },
              };
            },
          };
        }
        if (table === 'security_audit_logs') {
          return {
            insert: async (row) => {
              auditLogs.push(row);
              return { error: null };
            },
          };
        }
        throw new Error(`Unexpected private table: ${table}`);
      },
    };

    const adminClient = {
      from(table) {
        if (table === 'profiles') {
          return {
            update(patch) {
              return {
                eq: async (col, val) => {
                  profileUpdates.push({ col, val, patch });
                  return { error: null };
                },
              };
            },
          };
        }
        throw new Error(`Unexpected public table: ${table}`);
      },
      auth: {
        admin: {
          updateUserById: async (uid, attrs) => {
            authBans.push({ uid, attrs });
            return { data: null, error: null };
          },
          signOut: async (jwt, scope) => {
            signOuts.push({ jwt, scope });
            return { data: null, error: null };
          },
        },
      },
    };

    return {
      privateClient,
      adminClient,
      bansTable,
      lockoutsTable,
      auditLogs,
      profileUpdates,
      authBans,
      signOuts,
    };
  }

  it('extractTrustedClientIp resists leading X-Forwarded-For spoofing and normalizes IPv4/IPv6', () => {
    // 1. Prefers cf-connecting-ip over x-real-ip & x-forwarded-for
    const reqCf = new Request('https://fn.local/test', {
      headers: {
        'cf-connecting-ip': '198.51.100.42',
        'x-real-ip': '203.0.113.10',
        'x-forwarded-for': '1.2.3.4, 203.0.113.99',
      },
    });
    assert.equal(edgeDefense.extractTrustedClientIp(reqCf), '198.51.100.42');

    // 2. Prefers x-real-ip when cf-connecting-ip is absent/invalid
    const reqReal = new Request('https://fn.local/test', {
      headers: {
        'cf-connecting-ip': 'not-an-ip',
        'x-real-ip': '203.0.113.10:54321',
        'x-forwarded-for': '1.2.3.4, 203.0.113.99',
      },
    });
    assert.equal(edgeDefense.extractTrustedClientIp(reqReal), '203.0.113.10');

    // 3. Uses LAST valid IP in x-forwarded-for so spoofed leading attacker IPs cannot bypass bans
    const reqXffSpoof = new Request('https://fn.local/test', {
      headers: {
        'x-forwarded-for': '1.2.3.4, 10.0.0.1, 203.0.113.9',
      },
    });
    assert.equal(edgeDefense.extractTrustedClientIp(reqXffSpoof), '203.0.113.9');

    // 4. Skips trailing garbage and normalizes bracketed IPv6 with port
    const reqIpv6 = new Request('https://fn.local/test', {
      headers: {
        'x-forwarded-for': '1.1.1.1, [2001:DB8::1]:443, garbage',
      },
    });
    assert.equal(edgeDefense.extractTrustedClientIp(reqIpv6), '2001:db8::1');

    // 5. Safe fallback when no valid headers exist
    const reqEmpty = new Request('https://fn.local/test');
    assert.equal(edgeDefense.extractTrustedClientIp(reqEmpty), 'unknown-ip');
  });

  it('enforces escalating bans, DB lockouts, and active kill-switch revocation', async () => {
    const mocks = createMockClients();
    const ipHash1 = await edgeDefense.hashClientIp('203.0.113.9');
    const ipHash2 = await edgeDefense.hashClientIp('  203.0.113.9  ');
    assert.equal(ipHash1, ipHash2);
    assert.match(ipHash1, /^[0-9a-f]{64}$/);

    // Escalating bans: 1x -> 3x -> 7x duration across repeat strikes
    const banKey = `ip:test-esc-${Date.now()}`;
    const baseMs = 60_000;
    const s1 = await edgeDefense.banEntity(mocks.privateClient, {
      banKey,
      banType: 'ip',
      reason: 'strike-1',
      durationMs: baseMs,
    });
    assert.equal(s1.strikeCount, 1);

    const active1 = await edgeDefense.checkActiveBan(mocks.privateClient, [banKey]);
    assert.equal(active1.banned, true);
    assert.equal(active1.banKey, banKey);

    const s2 = await edgeDefense.banEntity(mocks.privateClient, {
      banKey,
      banType: 'ip',
      reason: 'strike-2',
      durationMs: baseMs,
    });
    assert.equal(s2.strikeCount, 2);
    assert.ok(s2.bannedUntilMs - s1.bannedUntilMs >= baseMs * 1.5);

    const s3 = await edgeDefense.banEntity(mocks.privateClient, {
      banKey,
      banType: 'ip',
      reason: 'strike-3',
      durationMs: baseMs,
    });
    assert.equal(s3.strikeCount, 3);
    assert.ok(s3.bannedUntilMs - s2.bannedUntilMs >= baseMs * 3.5);

    // Persistent DB lockouts: write -> read -> clear
    const lockKey = `test_lock_${Date.now()}`;
    const lockedUntilMs = Date.now() + 30_000;
    await edgeDefense.writeDbLockout(mocks.privateClient, lockKey, {
      failedAttempts: 5,
      lockoutCount: 1,
      lockedUntilMs,
      updatedAtMs: Date.now(),
    });
    const readBack = await edgeDefense.readDbLockout(mocks.privateClient, lockKey);
    assert.equal(readBack.failedAttempts, 5);
    assert.equal(readBack.lockoutCount, 1);
    assert.equal(readBack.lockedUntilMs, lockedUntilMs);

    await edgeDefense.clearDbLockout(mocks.privateClient, lockKey);
    const afterClear = await edgeDefense.readDbLockout(mocks.privateClient, lockKey);
    assert.equal(afterClear.failedAttempts, 0);
    assert.equal(afterClear.lockedUntilMs, 0);

    // Active kill-switch: bans user + IP, blocks profile, bans GoTrue user, signs out JWT, logs critical
    const userId = `uid-idor-${Date.now()}`;
    const fakeJwt = 'eyJhbGciOiJIUzI1NiJ9.payload.sig';
    await edgeDefense.blockAndRevokeUser(mocks.adminClient, mocks.privateClient, {
      userId,
      userJwt: fakeJwt,
      ipHash: ipHash1,
      endpoint: 'drive-proxy',
      eventType: 'unauthorized_drive_delete',
      reason: 'IDOR test',
      detail: { driveFileId: 'drv-victim-1' },
    });

    assert.equal(mocks.bansTable.has(`user:${userId}`), true);
    assert.equal(mocks.bansTable.has(`ip:${ipHash1}`), true);
    assert.equal(mocks.profileUpdates.length, 1);
    assert.equal(mocks.profileUpdates[0].val, userId);
    assert.equal(mocks.profileUpdates[0].patch.status, 'blocked');
    assert.equal(mocks.authBans.length, 1);
    assert.equal(mocks.authBans[0].uid, userId);
    assert.equal(mocks.authBans[0].attrs.ban_duration, '24h');
    assert.equal(mocks.signOuts.length, 1);
    assert.equal(mocks.signOuts[0].jwt, fakeJwt);
    assert.equal(mocks.signOuts[0].scope, 'global');
    assert.equal(mocks.auditLogs.length, 1);
    assert.equal(mocks.auditLogs[0].severity, 'critical');
    assert.equal(mocks.auditLogs[0].event_type, 'unauthorized_drive_delete');
  });
});

/* ---------- 11. Shield v2 AI-Bot Catcher, Rate Limiter, Honeypot & Anti-AI Headers ---------- */

describe('Shield v2 AI-Bot Detection, Rate Limiter & Client Lockout', () => {
  it('catches AI scrapers, headless browsers, exploit scanners, SQLi/XSS & honeypots with zero human false positives', () => {
    // Normal Chrome student browser -> clean (score 0)
    const cleanChrome = edgeDefense.inspectRequestThreat(
      new Request('https://fn.local/auth-gateway', {
        method: 'POST',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        },
      }),
      { action: 'login_by_id', loginId: '10T4-01', password: 'normal-password' },
    );
    assert.equal(cleanChrome.shouldBan, false);
    assert.equal(cleanChrome.category, 'none');

    // Normal Expo / Android OkHttp mobile app -> clean (score 0)
    const cleanMobile = edgeDefense.inspectRequestThreat(
      new Request('https://fn.local/drive-proxy', {
        method: 'POST',
        headers: { 'User-Agent': 'okhttp/4.12.0' },
      }),
      { action: 'upload', fileName: 'tkb.jpg', fileBase64: 'AAA' },
    );
    assert.equal(cleanMobile.shouldBan, false);

    // AI scraper User-Agent (GPTBot / ClaudeBot / Firecrawl) -> instant ban
    const aiBot = edgeDefense.inspectRequestThreat(
      new Request('https://fn.local/auth-gateway', {
        method: 'POST',
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)' },
      }),
    );
    assert.equal(aiBot.shouldBan, true);
    assert.equal(aiBot.category, 'ai_bot');

    // Headless Playwright / Puppeteer / Selenium -> instant ban
    const headless = edgeDefense.inspectRequestThreat(
      new Request('https://fn.local/auth-gateway', {
        method: 'POST',
        headers: { 'User-Agent': 'Mozilla/5.0 HeadlessChrome/130.0.0.0 Playwright/1.48' },
      }),
    );
    assert.equal(headless.shouldBan, true);
    assert.equal(headless.category, 'headless_automation');

    // Exploit scanner (sqlmap / nuclei) -> instant ban
    const scanner = edgeDefense.inspectRequestThreat(
      new Request('https://fn.local/auth-gateway', {
        method: 'POST',
        headers: { 'User-Agent': 'sqlmap/1.8.4#stable' },
      }),
    );
    assert.equal(scanner.shouldBan, true);
    assert.equal(scanner.category, 'exploit_scanner');

    // Invisible Honeypot field filled by bot -> instant ban
    const hpTrip = edgeDefense.inspectRequestThreat(
      new Request('https://fn.local/auth-gateway', {
        method: 'POST',
        headers: { 'User-Agent': 'Mozilla/5.0 Chrome/131.0' },
      }),
      { action: 'login_by_id', loginId: '10T4-01', _hp_field: 'https://bot-spam.example' },
    );
    assert.equal(hpTrip.shouldBan, true);
    assert.equal(hpTrip.category, 'honeypot_trap');

    // SQLi / XSS payload -> instant ban
    const sqli = edgeDefense.inspectRequestThreat(
      new Request('https://fn.local/auth-gateway', {
        method: 'POST',
        headers: { 'User-Agent': 'Mozilla/5.0 Chrome/131.0' },
      }),
      { action: 'login_by_id', loginId: "admin' UNION SELECT password FROM users--" },
    );
    assert.equal(sqli.shouldBan, true);
    assert.equal(sqli.category, 'injection_payload');

    assert.match(edgeDefense.generateIncidentId(), /^SHD-[0-9A-F]{8}$/);
  });

  it('enforces sliding-window rate limits per IP cleanly', async () => {
    const key = `rl:test:${Date.now()}`;
    const r1 = await edgeDefense.checkRateLimit(null, key, 2, 60_000);
    const r2 = await edgeDefense.checkRateLimit(null, key, 2, 60_000);
    const r3 = await edgeDefense.checkRateLimit(null, key, 2, 60_000);

    assert.equal(r1.allowed, true);
    assert.equal(r2.allowed, true);
    assert.equal(r3.allowed, false);
    assert.equal(r3.count, 3);
    assert.ok(r3.retryAfterSec >= 1);
  });

  it('detects client automation signals, honeypot decoy routes, lockdown store & anti-AI headers', () => {
    assert.deepEqual(
      detectClientAutomationSignals({
        userAgent: 'Mozilla/5.0 Chrome/131.0 Safari/537.36',
        webdriver: false,
        windowKeys: ['localStorage', 'fetch'],
        documentKeys: ['title', 'body'],
      }),
      [],
    );

    const botSignals = detectClientAutomationSignals({
      userAgent: 'Mozilla/5.0 HeadlessChrome/131.0',
      webdriver: true,
      windowKeys: ['__playwright'],
      documentKeys: ['$cdc_asdjflasutopfhvcZLmcfl_'],
    });
    assert.ok(botSignals.includes('navigator_webdriver'));
    assert.ok(botSignals.includes('win___playwright'));
    assert.ok(botSignals.includes('doc_chromedriver_cdc'));

    // Decoy hacker routes trigger trap; normal app routes & typos do NOT
    assert.equal(isHoneypotDecoyPath('/wp-admin'), true);
    assert.equal(isHoneypotDecoyPath('/.env.production'), true);
    assert.equal(isHoneypotDecoyPath('/phpmyadmin/index.php'), true);
    assert.equal(isHoneypotDecoyPath('/api/internal-admin-dump'), true);
    assert.equal(isHoneypotDecoyPath('/schedule'), false);
    assert.equal(isHoneypotDecoyPath('/gallery'), false);
    assert.equal(isHoneypotDecoyPath('/typo-page-123'), false);

    // Shield lockdown reactive store
    clearShieldLock();
    assert.equal(isShieldLocked(), false);
    const locked = activateShieldLock({
      category: 'honeypot_trap',
      reason: 'Decoy test',
      bannedUntilMs: Date.now() + 60_000,
    });
    assert.equal(isShieldLocked(), true);
    assert.equal(getShieldLockState()?.incidentId, locked.incidentId);
    clearShieldLock();
    assert.equal(isShieldLocked(), false);

    // Anti-AI robots.txt & X-Robots-Tag headers present
    const robots = fs.readFileSync(path.join(ROOT_DIR, 'public', 'robots.txt'), 'utf8');
    assert.match(robots, /User-agent:\s*GPTBot/i);
    assert.match(robots, /User-agent:\s*ClaudeBot/i);
    const vercelCfg = fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf8');
    assert.match(vercelCfg, /X-Robots-Tag/);
    assert.match(vercelCfg, /noai/);
  });
});

/* ---------- 12. Accounts-Reset Spoofing Hardening & Private Realtime Channel ---------- */

describe('Accounts-reset spoofing defense & private Realtime channel authorization', () => {
  it('never trusts broadcast event.resetAt in use-remote-sync.ts or auth-store.tsx', () => {
    const syncSrc = fs.readFileSync(path.join(SRC_DIR, 'store', 'use-remote-sync.ts'), 'utf8');
    const authSrc = fs.readFileSync(path.join(SRC_DIR, 'store', 'auth-store.tsx'), 'utf8');

    // use-remote-sync.ts must NOT read event.resetAt on broadcast and must pull authoritative class_state
    const syncResetBranch = syncSrc.match(
      /if\s*\(\s*event\.type\s*===\s*'accounts-reset'\s*\)\s*\{([\s\S]*?)\n\s{8}\}/,
    );
    assert.ok(syncResetBranch, 'use-remote-sync.ts must handle accounts-reset broadcast');
    const syncResetCode = syncResetBranch[1].replace(/\/\/.*$/gm, '');
    assert.equal(
      /event\.resetAt/.test(syncResetCode),
      false,
      'use-remote-sync.ts must NEVER trust or reference broadcast event.resetAt in code',
    );
    assert.equal(
      /onAccountsResetRef/.test(syncResetCode),
      false,
      'use-remote-sync.ts must NOT trigger onAccountsReset directly from broadcast event',
    );
    assert.match(
      syncResetCode,
      /scheduleCoalescedPull\(/,
      'use-remote-sync.ts must trigger a DB pull of class_state on accounts-reset',
    );

    // auth-store.tsx must NOT read event.resetAt and must fetch authoritative class_state from DB
    const authLiveIdx = authSrc.indexOf("if (event.type === 'accounts-reset')");
    assert.ok(authLiveIdx >= 0, 'auth-store.tsx must handle accounts-reset broadcast');
    const authResetSlice = authSrc.slice(Math.max(0, authLiveIdx - 1200), authLiveIdx + 400);
    assert.equal(
      /applyAccountsResetIfNeeded\s*\(\s*event\.resetAt/.test(authSrc),
      false,
      'auth-store.tsx must NEVER pass broadcast event.resetAt directly into applyAccountsResetIfNeeded',
    );
    assert.match(
      authResetSlice,
      /fetchClassStateRemote\s*\(\s*\{\s*bypassCache:\s*true\s*\}\s*\)/,
      'auth-store.tsx must fetch fresh class_state from DB on accounts-reset',
    );
    assert.match(
      authResetSlice,
      /remote\?\.state\?\.accountsResetAt/,
      'auth-store.tsx must read authoritative accountsResetAt from fetched class_state',
    );
  });

  it('enforces targetMs <= Date.now() + 5 * 60_000 in applyAccountsResetInternal', () => {
    const authSrc = fs.readFileSync(path.join(SRC_DIR, 'store', 'auth-store.tsx'), 'utf8');
    assert.match(
      authSrc,
      /const\s+MAX_ACCOUNTS_RESET_FUTURE_SKEW_MS\s*=\s*5\s*\*\s*60_000/,
      'auth-store.tsx must define 5-minute future clock-skew cap (5 * 60_000)',
    );
    const fnIdx = authSrc.indexOf('const applyAccountsResetInternal = useCallback(');
    assert.ok(fnIdx >= 0, 'applyAccountsResetInternal must exist');
    const fnHead = authSrc.slice(fnIdx, fnIdx + 600);
    assert.match(
      fnHead,
      /targetMs\s*>\s*Date\.now\(\)\s*\+\s*MAX_ACCOUNTS_RESET_FUTURE_SKEW_MS/,
      'applyAccountsResetInternal must reject timestamps beyond Date.now() + 5 * 60_000',
    );
  });

  it('configures private: true on Realtime broadcast channel and secures realtime.messages for app_is_member()', () => {
    const busSrc = fs.readFileSync(path.join(SRC_DIR, 'lib', 'realtime-bus.ts'), 'utf8');
    const channelIdx = busSrc.indexOf('supabase.channel(SUPABASE_CHANNEL_NAME');
    assert.ok(channelIdx >= 0, 'realtime-bus.ts must open SUPABASE_CHANNEL_NAME channel');
    const channelConfigSlice = busSrc.slice(channelIdx, channelIdx + 220);
    assert.match(
      channelConfigSlice,
      /private:\s*true/,
      'realtime-bus.ts must set config.private = true on the broadcast channel',
    );
    assert.match(
      busSrc,
      /supabase\.realtime\?\.setAuth/,
      'realtime-bus.ts must sync Realtime auth token before subscribing to private channel',
    );

    const sqlPath = path.join(
      ROOT_DIR,
      'supabase',
      'migrations',
      '20261201_accounts_reset_private_realtime.sql',
    );
    assert.ok(fs.existsSync(sqlPath), '20261201_accounts_reset_private_realtime.sql must exist');
    const sql = fs.readFileSync(sqlPath, 'utf8');
    const sqlNoComments = sql.replace(/--.*$/gm, '');
    assert.match(sqlNoComments, /on\s+realtime\.messages[\s\S]*?for\s+select[\s\S]*?public\.app_is_member\(\)/i);
    assert.match(sqlNoComments, /on\s+realtime\.messages[\s\S]*?for\s+insert[\s\S]*?public\.app_is_member\(\)/i);
    assert.match(sqlNoComments, /realtime\.topic\(\)\s*=\s*'class10t4-live-v1'/i);
    assert.equal(
      /alter\s+table\s+realtime\.messages/i.test(sqlNoComments),
      false,
      'migration must NOT run ALTER TABLE realtime.messages (table ownership error)',
    );
  });
});

/* ---------- 13. Shield v3 FORTRESS — 4D Device Quarantine, Anti-Tamper, WAF & Kernel RLS ---------- */

describe('Shield v3 FORTRESS (12-Layer Active Defense & Device Quarantine)', () => {
  it('generates deterministic hardware/browser fingerprints & CSPRNG persistent device identity', async () => {
    __resetDeviceIdentityCacheForTests();
    memoryStorage.clear();

    const fp1 = computeDeterministicFingerprint({
      platform: 'web:Win32',
      userAgentFamily: 'chrome',
      language: 'vi-VN',
      timezone: 'Asia/Ho_Chi_Minh',
      hardwareConcurrency: 8,
      deviceMemory: 16,
      screenSpec: '1920x1080x24@100',
      webglVendor: 'NVIDIA',
      webglRenderer: 'RTX 4070',
      canvasHash: 'abc123',
    });
    const fp2 = computeDeterministicFingerprint({
      platform: 'web:Win32',
      userAgentFamily: 'chrome',
      language: 'vi-VN',
      timezone: 'Asia/Ho_Chi_Minh',
      hardwareConcurrency: 8,
      deviceMemory: 16,
      screenSpec: '1920x1080x24@100',
      webglVendor: 'NVIDIA',
      webglRenderer: 'RTX 4070',
      canvasHash: 'abc123',
    });
    const fpDifferentMachine = computeDeterministicFingerprint({
      platform: 'web:MacIntel',
      userAgentFamily: 'safari',
      language: 'vi-VN',
      timezone: 'Asia/Ho_Chi_Minh',
      hardwareConcurrency: 10,
      deviceMemory: 16,
      screenSpec: '2560x1600x24@200',
      webglVendor: 'Apple',
      webglRenderer: 'Apple M3',
      canvasHash: 'xyz789',
    });

    assert.equal(fp1, fp2);
    assert.match(fp1, /^[0-9a-f]{64}$/);
    assert.notEqual(fp1, fpDifferentMachine);

    const id1 = await getDeviceIdentity();
    assert.match(id1.deviceId, /^dev_[0-9a-f]{32}$/);
    assert.match(id1.deviceFp, /^[0-9a-f]{64}$/);
    assert.match(id1.shortTag, /^DEV-[0-9A-F]{8}$/);
    assert.equal(formatShortDeviceTag(id1.deviceId), id1.shortTag);

    // Second call returns identical cached/persisted identity
    const id2 = await getDeviceIdentity();
    assert.equal(id2.deviceId, id1.deviceId);

    const headers = await getDeviceSecurityHeaders(['dom_tamper']);
    assert.equal(headers['X-10T4-Device-Id'], id1.deviceId);
    assert.equal(headers['X-10T4-Device-Fp'], id1.deviceFp);
    assert.equal(headers['X-10T4-Integrity'], 'dom_tamper');
  });

  it('detects stealth WebDriver spoofing, DevTools role forgery & executes zero-trace local shred', async () => {
    // Stealth webdriver own-property override + headless GPU zero-viewport combo
    const stealthSignals = detectClientAutomationSignals({
      userAgent: 'Mozilla/5.0 Chrome/131.0',
      webdriver: false,
      webdriverOwnProp: true,
      webglRenderer: 'Google SwiftShader',
      pluginsLength: 0,
      outerWidth: 0,
      outerHeight: 0,
    });
    assert.ok(stealthSignals.includes('stealth_webdriver_override'));
    assert.ok(stealthSignals.includes('stealth_headless_gpu_viewport'));

    // DevTools localStorage teacher escalation detection
    const forgedStudent = detectSessionStorageTamper({
      rawStorageValue: JSON.stringify({ unlocked: true, accountRole: 'teacher' }),
      expectedRole: 'student',
      expectedAuthUserId: 'uid-stu-1',
      isSignedIn: true,
      serverSecurityEnabled: true,
    });
    assert.ok(forgedStudent.includes('devtools_role_escalation_teacher'));

    const forgedAnon = detectSessionStorageTamper({
      rawStorageValue: JSON.stringify({ unlocked: true, accountRole: 'teacher' }),
      expectedRole: null,
      expectedAuthUserId: null,
      isSignedIn: false,
      serverSecurityEnabled: false,
    });
    assert.ok(forgedAnon.includes('forged_unauthenticated_teacher_session'));

    // Integrity tag changes if role is tampered
    const tagStu = computeSessionIntegrityTag({
      accountRole: 'student',
      authUserId: 'uid-1',
      signedInAt: '2026-12-06T00:00:00Z',
      deviceId: 'dev_1111222233334444',
    });
    const tagTch = computeSessionIntegrityTag({
      accountRole: 'teacher',
      authUserId: 'uid-1',
      signedInAt: '2026-12-06T00:00:00Z',
      deviceId: 'dev_1111222233334444',
    });
    assert.notEqual(tagStu, tagTch);

    // Zero-trace shredder wipes sensitive storage & calls registered hooks on activateShieldLock
    memoryStorage.set('class10t4:pass-auth:v1', '{"unlocked":true}');
    memoryStorage.set('class10t4:state:v1', '{"students":[]}');
    let shredCalled = false;
    const unreg = registerShieldShredHook(() => {
      shredCalled = true;
    });
    try {
      clearShieldLock();
      activateShieldLock({
        category: 'device_quarantine',
        reason: 'Unit test 4D quarantine',
        permanent: true,
      });
      // Give microtask shredder a tick to clear async storage keys
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(shredCalled, true);
      assert.equal(memoryStorage.has('class10t4:pass-auth:v1'), false);
      assert.equal(memoryStorage.has('class10t4:state:v1'), false);
      assert.equal(getShieldLockState()?.permanent, true);
      assert.equal(getShieldLockState()?.bannedUntilMs, null);
    } finally {
      unreg();
      clearShieldLock();
    }
  });

  it('enforces 4D quarantine, permanent strike-4 escalation, WAF v3, magic-byte check & HMAC Vault tokens', async () => {
    const bansTable = new Map();
    const devicesTable = new Map();
    const auditLogs = [];
    const profileUpdates = [];
    const signOuts = [];

    const mockPrivate = {
      from(table) {
        if (table === 'security_bans') {
          return {
            select() {
              return {
                in: async (_c, keys) => ({ data: keys.map((k) => bansTable.get(k)).filter(Boolean), error: null }),
                eq: (_c, key) => ({ maybeSingle: async () => ({ data: bansTable.get(key) ?? null, error: null }) }),
              };
            },
            upsert: async (row) => {
              bansTable.set(row.ban_key, { ...row });
              return { error: null };
            },
          };
        }
        if (table === 'security_devices') {
          return {
            upsert: async (row) => {
              devicesTable.set(row.device_hash, { ...row });
              return { error: null };
            },
          };
        }
        if (table === 'security_audit_logs') {
          return {
            insert: async (row) => {
              auditLogs.push(row);
              return { error: null };
            },
          };
        }
        if (table === 'security_system_state') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { lockdown_active: true, lockdown_reason: 'Panic Drill', activated_at: '2026-12-06T00:00:00Z' },
                  error: null,
                }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected mock private table: ${table}`);
      },
    };
    const mockAdmin = {
      from: () => ({
        update: (patch) => ({
          eq: async (_c, val) => {
            profileUpdates.push({ val, patch });
            return { error: null };
          },
        }),
      }),
      auth: {
        admin: {
          updateUserById: async () => ({ data: null, error: null }),
          signOut: async (jwt, scope) => {
            signOuts.push({ jwt, scope });
            return { data: null, error: null };
          },
        },
      },
    };

    // 1. 4D Client Identity extraction & simultaneous quarantine across IP + Device + FP + User
    const req = new Request('https://fn.local/security-trap', {
      method: 'POST',
      headers: {
        'cf-connecting-ip': '198.51.100.77',
        'x-10t4-device-id': 'dev_aabbccdd11223344556677889900aabb',
        'x-10t4-device-fp': '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        'x-10t4-platform': 'web',
        'User-Agent': 'Mozilla/5.0 Chrome/131.0',
      },
    });
    const identity = await edgeDefense.extractClientIdentity(req);
    assert.equal(identity.banKeys.length, 3);
    assert.ok(identity.deviceBanKey?.startsWith('device:'));
    assert.ok(identity.fpBanKey?.startsWith('fp:'));

    const q = await edgeDefense.quarantineAttacker(mockAdmin, mockPrivate, {
      identity,
      userId: 'uid-hacker-4d',
      userJwt: 'jwt-stolen-123',
      endpoint: 'security-trap',
      eventType: 'trap_storage_tamper',
      reason: 'Spoof-safe quarantine test',
    });
    assert.equal(bansTable.has(identity.ipBanKey), true);
    assert.equal(bansTable.get(identity.ipBanKey)?.permanent, false);
    assert.equal(bansTable.has(identity.deviceBanKey), false, 'Spoofable device header must not be auto-banned by default');
    assert.equal(bansTable.has(identity.fpBanKey), false, 'Spoofable fp header must not be auto-banned by default');
    assert.equal(bansTable.has('user:uid-hacker-4d'), true);
    assert.equal(devicesTable.size, 0, 'Untrusted header must not auto-quarantine device rows by default');
    assert.equal(profileUpdates[0]?.patch.status, 'blocked');
    assert.equal(signOuts[0]?.scope, 'global');
    assert.equal(q.strikeCount, 1);

    // 2. Strike-4 auto-escalation to PERMANENT lock
    const escKey = `device:esc-perm-${Date.now()}`;
    await edgeDefense.banEntity(mockPrivate, { banKey: escKey, banType: 'device', reason: 's1', durationMs: 1000 });
    await edgeDefense.banEntity(mockPrivate, { banKey: escKey, banType: 'device', reason: 's2', durationMs: 1000 });
    await edgeDefense.banEntity(mockPrivate, { banKey: escKey, banType: 'device', reason: 's3', durationMs: 1000 });
    const s4 = await edgeDefense.banEntity(mockPrivate, { banKey: escKey, banType: 'device', reason: 's4', durationMs: 1000 });
    assert.equal(s4.strikeCount, 4);
    assert.equal(s4.permanent, true);
    assert.equal(s4.bannedUntilMs, null);

    // 3. Global Panic Lockdown check
    const ld = await edgeDefense.checkGlobalLockdown(mockPrivate, { bypassCache: true });
    assert.equal(ld.active, true);
    assert.equal(ld.reason, 'Panic Drill');

    // 4. Expanded WAF v3 catches Sec-CH-UA headless, Command Injection, SSRF, JNDI, and Client Tamper
    const secChHeadless = edgeDefense.inspectRequestThreat(
      new Request('https://fn.local/auth-gateway', {
        headers: { 'User-Agent': 'Mozilla/5.0 Chrome/131.0', 'Sec-CH-UA': '"HeadlessChrome";v="131"' },
      }),
    );
    assert.equal(secChHeadless.shouldBan, true);
    assert.equal(secChHeadless.category, 'headless_automation');

    const cmdInj = edgeDefense.inspectRequestThreat(
      new Request('https://fn.local/auth-gateway', { headers: { 'User-Agent': 'Mozilla/5.0' } }),
      { fullName: 'test; whoami' },
    );
    assert.equal(cmdInj.shouldBan, true);
    assert.equal(cmdInj.category, 'command_injection');

    const ssrf = edgeDefense.inspectRequestThreat(
      new Request('https://fn.local/auth-gateway', { headers: { 'User-Agent': 'Mozilla/5.0' } }),
      { url: 'http://169.254.169.254/latest/meta-data/' },
    );
    assert.equal(ssrf.shouldBan, true);
    assert.equal(ssrf.category, 'ssrf_probe');

    const tamperHdr = edgeDefense.inspectRequestThreat(
      new Request('https://fn.local/security-trap', {
        headers: { 'User-Agent': 'Mozilla/5.0', 'X-10T4-Integrity': 'devtools_role_escalation_teacher' },
      }),
    );
    assert.equal(tamperHdr.shouldBan, true);
    assert.equal(tamperHdr.category, 'client_tamper');

    // 5. Magic-byte upload inspection blocks disguised EXE/ELF/HTML/SVG while allowing real JPEG/PNG
    assert.equal(edgeDefense.verifyUploadMagicBytes(Buffer.from('MZ\x90\x00fake-exe').toString('base64')).safe, false);
    assert.equal(edgeDefense.verifyUploadMagicBytes(Buffer.from('\x7fELF\x02\x01').toString('base64')).safe, false);
    assert.equal(edgeDefense.verifyUploadMagicBytes(Buffer.from('<!DOCTYPE html><script>alert(1)</script>').toString('base64')).safe, false);
    assert.equal(edgeDefense.verifyUploadMagicBytes(Buffer.from('<svg onload=alert(1)>').toString('base64')).safe, false);
    assert.equal(edgeDefense.verifyUploadMagicBytes(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString('base64')).safe, true);
    assert.equal(edgeDefense.verifyUploadMagicBytes(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64')).safe, true);

    // 6. HMAC-SHA256 Pro Vault session tokens bind strictly to deviceHash + userId
    const signed = await edgeDefense.signProVaultToken({
      mode: 'pin',
      deviceHash: identity.deviceHash,
      userId: 'uid-gvcn',
      ttlMs: 60_000,
    });
    assert.equal(
      await edgeDefense.verifyProVaultToken(signed.token, { deviceHash: identity.deviceHash, userId: 'uid-gvcn' }),
      true,
    );
    assert.equal(
      await edgeDefense.verifyProVaultToken(signed.token, { deviceHash: 'other-device-hash-000000000', userId: 'uid-gvcn' }),
      false,
    );
    assert.equal(
      await edgeDefense.verifyProVaultToken(`${signed.token.slice(0, -2)}ff`, { deviceHash: identity.deviceHash }),
      false,
    );
  });

  it('closes legacy auth bypasses, URL query token fixation, and enforces strict CSP across all deploy configs', () => {
    const authSrc = fs.readFileSync(path.join(SRC_DIR, 'store', 'auth-store.tsx'), 'utf8');
    const supaAuthSrc = fs.readFileSync(path.join(SRC_DIR, 'lib', 'supabase-auth.ts'), 'utf8');
    const sqlPath = path.join(ROOT_DIR, 'supabase', 'migrations', '20261206_shield_v3_fortress.sql');
    assert.ok(fs.existsSync(sqlPath), '20261206_shield_v3_fortress.sql must exist');
    const sql = fs.readFileSync(sqlPath, 'utf8');

    // No legacy unverified teacher localStorage restore fallback
    assert.equal(/Teacher session without personal teacherId/i.test(authSrc), false);
    assert.match(authSrc, /lockProVault\(\)/);
    assert.match(authSrc, /detectSessionStorageTamper/);

    // No URL query-string session fixation (`query.access_token` / `query.refresh_token`)
    assert.equal(/query\.access_token/.test(supaAuthSrc), false);
    assert.equal(/query\.refresh_token/.test(supaAuthSrc), false);

    // Shield v3 Fortress SQL kernel tables & RPCs present
    assert.match(sql, /create table if not exists private\.security_system_state/i);
    assert.match(sql, /create table if not exists private\.security_devices/i);
    assert.match(sql, /create or replace function private\.increment_rate_limit/i);
    assert.match(sql, /create or replace function public\.app_security_quarantine_device/i);
    assert.match(sql, /create or replace function public\.app_security_toggle_lockdown/i);

    // Strict CSP without `script-src 'unsafe-inline'` synchronized across all 4 deploy configs
    for (const rel of ['vercel.json', 'public/vercel.json', 'netlify.toml', 'public/_headers']) {
      const content = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
      assert.match(content, /Content-Security-Policy/i, `${rel} must define Content-Security-Policy`);
      assert.match(content, /Cross-Origin-Resource-Policy/i, `${rel} must define Cross-Origin-Resource-Policy`);
      assert.equal(
        /script-src[^;]*'unsafe-inline'/i.test(content),
        false,
        `${rel} must NOT allow 'unsafe-inline' in script-src`,
      );
      assert.equal(
        /script\.google\.com/i.test(content),
        false,
        `${rel} must NOT expose script.google.com in browser CSP connect-src`,
      );
    }
  });

  it('guarantees ZERO client Drive API key/URL leaks & verifies server-to-server HMAC-SHA256 Apps Script signing', async () => {
    const driveSrc = fs.readFileSync(path.join(SRC_DIR, 'lib', 'drive.ts'), 'utf8');
    const legacyStub = fs.readFileSync(path.join(ROOT_DIR, 'driveUpload.js'), 'utf8');
    const envExample = fs.readFileSync(path.join(ROOT_DIR, '.env.example'), 'utf8');
    const gasSrc = fs.readFileSync(
      path.join(ROOT_DIR, 'scripts', 'google-apps-script-k8t4-drive.gs'),
      'utf8',
    );
    const proxySrc = fs.readFileSync(
      path.join(ROOT_DIR, 'supabase', 'functions', 'drive-proxy', 'index.ts'),
      'utf8',
    );

    // 1. Client code & .env.example must NEVER read or declare EXPO_PUBLIC_DRIVE_API_KEY / URL
    for (const [label, src] of [
      ['src/lib/drive.ts', driveSrc],
      ['driveUpload.js', legacyStub],
      ['.env.example', envExample],
    ]) {
      assert.equal(
        /EXPO_PUBLIC_DRIVE_API_KEY|EXPO_PUBLIC_DRIVE_API_URL/.test(src),
        false,
        `${label} must NEVER reference EXPO_PUBLIC_DRIVE_API_KEY or EXPO_PUBLIC_DRIVE_API_URL`,
      );
    }
    assert.match(envExample, /EXPO_PUBLIC_SERVER_SECURITY_MODE=1/);

    // 2. Compromised legacy key rejected at both drive-proxy & Apps Script
    assert.equal(edgeDefense.isCompromisedDriveKey('K8T4_SUPER_SECRET_KEY_2026'), true);
    assert.equal(edgeDefense.isCompromisedDriveKey('short'), true);
    assert.equal(
      edgeDefense.isCompromisedDriveKey('a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4'),
      false,
    );

    // 3. HMAC-SHA256 signing helper binds action, actorUid, actorRole, category, target & contentSeal
    const secret = 'f0e1d2c3b4a5968778695a4b3c2d1e0ff0e1d2c3b4a59687';
    const contentSeal = await edgeDefense.computeDriveContentSeal('AAAA_TEST_BASE64_PAYLOAD');
    const sig1 = await edgeDefense.signDriveProxyEnvelope({
      hmacSecret: secret,
      action: 'delete',
      actorUid: 'uid-gvcn-1',
      actorRole: 'teacher',
      category: 'timetable',
      target: '1AbCdEfGhIjKlMnOpQrStUvWx',
      timestampMs: 1796570000000,
      nonce: '0123456789abcdef0123456789abcdef',
    });
    const sigTamperedRole = await edgeDefense.signDriveProxyEnvelope({
      hmacSecret: secret,
      action: 'delete',
      actorUid: 'uid-gvcn-1',
      actorRole: 'student',
      category: 'timetable',
      target: '1AbCdEfGhIjKlMnOpQrStUvWx',
      timestampMs: 1796570000000,
      nonce: '0123456789abcdef0123456789abcdef',
    });
    assert.match(sig1.proxySignature, /^[0-9a-f]{64}$/);
    assert.notEqual(sig1.proxySignature, sigTamperedRole.proxySignature);
    assert.match(contentSeal, /^\d+:[0-9a-f]{64}$/);

    // 4. Apps Script enforces Script Properties, HMAC-SHA256, anti-replay CacheService & magic bytes
    assert.match(gasSrc, /PropertiesService\.getScriptProperties\(\)/);
    assert.match(gasSrc, /Utilities\.computeHmacSha256Signature/);
    assert.match(gasSrc, /CacheService\.getScriptCache\(\)/);
    assert.match(gasSrc, /K8T4_SUPER_SECRET_KEY_2026/);
    assert.match(gasSrc, /verifyUploadedMagicBytes/);
    assert.match(proxySrc, /signDriveProxyEnvelope/);
    assert.match(proxySrc, /isCompromisedDriveKey/);

    // 5. Built `dist/` (deployed by wrangler.json / Netlify / Vercel) must have ZERO leaks & full CSP
    const distDir = path.join(ROOT_DIR, 'dist');
    if (fs.existsSync(distDir)) {
      const distHeadersPath = path.join(distDir, '_headers');
      assert.ok(fs.existsSync(distHeadersPath), 'dist/_headers must exist for Cloudflare/Netlify');
      const distHeaders = fs.readFileSync(distHeadersPath, 'utf8');
      assert.match(distHeaders, /Content-Security-Policy/i);
      assert.equal(/script\.google\.com/i.test(distHeaders), false);

      const walk = (dir) => {
        const out = [];
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) out.push(...walk(full));
          else if (/\.(js|html|json|txt)$/i.test(entry.name) || entry.name === '_headers') {
            out.push(full);
          }
        }
        return out;
      };
      for (const file of walk(distDir)) {
        const text = fs.readFileSync(file, 'utf8');
        assert.equal(
          /K8T4_SUPER_SECRET|script\.google\.com\/macros\/s\//i.test(text),
          false,
          `Built artifact ${path.relative(ROOT_DIR, file)} must NOT leak Drive key or Apps Script URL`,
        );
      }
    }
  });
});

/* ---------- 14. Drive-First Photo Deletion & Open Timetable End-to-End Parity ---------- */

describe('Drive-First Photo Deletion & Open Timetable (drive.ts, drive-gallery.ts, UI & Backend)', () => {
  it('extracts Google Drive file IDs from URLs and validates deleteFileFromDrive responses strictly', async () => {
    assert.equal(
      extractDriveFileIdFromUrl('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWx/view?usp=sharing'),
      '1AbCdEfGhIjKlMnOpQrStUvWx',
    );
    assert.equal(
      extractDriveFileIdFromUrl('https://lh3.googleusercontent.com/d/1XyZ9876543210AbCdEfGhIj=w800'),
      '1XyZ9876543210AbCdEfGhIj',
    );
    assert.equal(
      extractDriveFileIdFromUrl('https://drive.google.com/uc?export=download&id=1DownloadFileId1234567890'),
      '1DownloadFileId1234567890',
    );
    assert.equal(
      extractDriveFileIdFromUrl('1RawGoogleDriveId1234567890'),
      '1RawGoogleDriveId1234567890',
    );

    // 1. Auto-extracts fileId from fileUrl, forwards photoId + category, and handles full Drive + DB wipe
    let sentPayload = null;
    const okRes = await deleteFileFromDrive(
      {
        photoId: '550e8400-e29b-41d4-a716-446655440000',
        fileUrl: 'https://lh3.googleusercontent.com/d/1TimetableDriveId123456789=w1600',
        fileName: 'tkb-tuan-12.jpg',
        category: 'timetable',
      },
      {
        isServerSecurityEnabled: () => true,
        isSupabaseConfigured: true,
        retryDelayMs: 0,
        callDriveProxy: async (input) => {
          sentPayload = input.payload;
          return {
            ok: true,
            status: 200,
            networkError: false,
            data: {
              ok: true,
              status: 'success',
              deleted: true,
              driveDeleted: true,
              permanentlyDeleted: true,
              trashedDrive: true,
              alreadyGone: false,
              dbDeleted: true,
              dbDeletedCount: 1,
              removedSheetRows: 1,
              fileId: '1TimetableDriveId123456789',
            },
          };
        },
      },
    );
    assert.equal(okRes.ok, true);
    assert.equal(okRes.permanentlyDeleted, true);
    assert.equal(okRes.driveDeleted, true);
    assert.equal(okRes.dbDeleted, true);
    assert.equal(okRes.removedSheetRows, 1);
    assert.equal(sentPayload?.fileId, '1TimetableDriveId123456789');
    assert.equal(sentPayload?.photoId, '550e8400-e29b-41d4-a716-446655440000');
    assert.equal(sentPayload?.category, 'timetable');

    // 2. Handles `alreadyGone: true` cleanly (including DB-only cleanup where driveDeleted=false)
    const goneRes = await deleteFileFromDrive(
      { fileId: '1AlreadyGoneDriveId1234567' },
      {
        isServerSecurityEnabled: () => true,
        isSupabaseConfigured: true,
        retryDelayMs: 0,
        callDriveProxy: async () => ({
          ok: true,
          status: 200,
          networkError: false,
          data: {
            ok: true,
            status: 'success',
            deleted: true,
            driveDeleted: false,
            alreadyGone: true,
            dbDeleted: true,
            removedSheetRows: 0,
          },
        }),
      },
    );
    assert.equal(goneRes.ok, true);
    assert.equal(goneRes.alreadyGone, true);
    assert.equal(goneRes.dbDeleted, true);

    // 3. Rejects Drive delete failure (HTTP 502 drive_delete_failed / ok:false) with clear error
    const failRes = await deleteFileFromDrive(
      { fileId: '1LockedDriveFileId12345678' },
      {
        isServerSecurityEnabled: () => true,
        isSupabaseConfigured: true,
        retryDelayMs: 0,
        callDriveProxy: async () => ({
          ok: false,
          status: 502,
          networkError: false,
          data: {
            ok: false,
            status: 'error',
            driveDeleted: false,
            error: 'drive_delete_failed',
            message: 'Không thể xoá tệp khỏi Google Drive K8T4_app.',
          },
        }),
      },
    );
    assert.equal(failRes.ok, false);
    assert.equal(failRes.driveDeleted, false);
    assert.match(failRes.error ?? '', /Google Drive/);

    // 4. Rejects 403 delete_not_permitted cleanly with Vietnamese error
    const deniedRes = await deleteFileFromDrive(
      { fileId: '1OtherOwnerFileId123456789' },
      {
        isServerSecurityEnabled: () => true,
        isSupabaseConfigured: true,
        retryDelayMs: 0,
        callDriveProxy: async () => ({
          ok: false,
          status: 403,
          networkError: false,
          data: {
            ok: false,
            status: 'error',
            error: 'delete_not_permitted',
          },
        }),
      },
    );
    assert.equal(deniedRes.ok, false);
    assert.match(deniedRes.error ?? '', /không có quyền/i);
  });

  it('executes Drive delete strictly BEFORE Supabase DB cleanup, aborts on Drive failure, and revokes blob URLs on success', async () => {
    memoryStorage.clear();
    revokedUrls.length = 0;

    // Seed two real cached items (non-localOnly cloud items simulated via cache write)
    const tkbId = '1DriveFirstTkbFileId123456';
    const failId = '1DriveFailFileId1234567890';
    await saveUploadedFilesToGallery(
      [
        {
          id: tkbId,
          name: 'tkb.jpg',
          url: `https://drive.google.com/file/d/${tkbId}/view`,
          thumbnailUrl: `https://lh3.googleusercontent.com/d/${tkbId}=w800`,
          downloadUrl: `https://drive.google.com/uc?export=download&id=${tkbId}`,
          mimeType: 'image/jpeg',
          sizeBytes: 12345,
          kind: 'photo',
          folderId: '1mjTLnW1ztWKD2PvKJ0aW8uowiLD5eR_D',
          folderName: 'K8T4_app',
          createdAt: '2026-12-07T08:00:00.000Z',
        },
        {
          id: failId,
          name: 'keep-me.jpg',
          url: `https://drive.google.com/file/d/${failId}/view`,
          thumbnailUrl: `https://lh3.googleusercontent.com/d/${failId}=w800`,
          downloadUrl: `https://drive.google.com/uc?export=download&id=${failId}`,
          mimeType: 'image/jpeg',
          sizeBytes: 54321,
          kind: 'photo',
          folderId: '1mjTLnW1ztWKD2PvKJ0aW8uowiLD5eR_D',
          folderName: 'K8T4_app',
          createdAt: '2026-12-07T08:05:00.000Z',
        },
      ],
      {
        uploaderUid: 'uid-stu-1',
        uploaderName: 'Nguyễn An',
        uploaderRole: 'student',
        caption: `${TIMETABLE_PHOTO_TAG} Thời khóa biểu lớp 10T4`,
        category: 'class_photo',
      },
    );
    cacheLocalPreviewUri(tkbId, 'blob:https://app/tkb-preview');

    // A. When Drive delete fails -> DB delete is NEVER called and cached item remains intact!
    const failOrder = [];
    const failed = await deleteDriveFileEverywhere(
      {
        id: '101',
        driveFileId: failId,
        fileUrl: `https://drive.google.com/file/d/${failId}/view`,
        fileName: 'keep-me.jpg',
        localOnly: false,
      },
      {
        isSupabaseConfigured: true,
        deleteFileFromDrive: async () => {
          failOrder.push('drive');
          return {
            ok: false,
            trashedDrive: false,
            driveDeleted: false,
            removedSheetRows: 0,
            error: 'Drive từ chối xoá tệp.',
          };
        },
        deleteSupabaseRows: async () => {
          failOrder.push('db');
          return { ok: true };
        },
      },
    );
    assert.equal(failed.ok, false);
    assert.deepEqual(failOrder, ['drive'], 'DB delete must NEVER run when Drive delete fails');
    assert.match(failed.error ?? '', /Drive từ chối/);
    const afterFail = await getCachedDriveMediaItems();
    assert.equal(
      afterFail.some((x) => x.driveFileId === failId),
      true,
      'Failed Drive delete must NOT silently hide the photo from local cache',
    );

    // B. When Drive delete succeeds with dbDeleted=false -> calls Drive FIRST, then DB fallback, removes cache & revokes blob!
    const okOrder = [];
    let capturedDriveParams = null;
    const succeeded = await deleteDriveFileEverywhere(
      {
        id: '202',
        driveFileId: tkbId,
        fileUrl: `https://drive.google.com/file/d/${tkbId}/view`,
        fileName: 'tkb.jpg',
        caption: `${TIMETABLE_PHOTO_TAG} Thời khóa biểu lớp 10T4`,
        localOnly: false,
      },
      {
        isSupabaseConfigured: true,
        deleteFileFromDrive: async (p) => {
          okOrder.push('drive');
          capturedDriveParams = p;
          return {
            ok: true,
            trashedDrive: true,
            driveDeleted: true,
            permanentlyDeleted: true,
            dbDeleted: false,
            removedSheetRows: 1,
          };
        },
        deleteSupabaseRows: async () => {
          okOrder.push('db');
          return { ok: true };
        },
      },
    );
    assert.equal(succeeded.ok, true);
    assert.equal(succeeded.permanentlyDeleted, true);
    assert.equal(succeeded.dbDeleted, true);
    assert.deepEqual(okOrder, ['drive', 'db'], 'Drive delete must strictly precede Supabase DB delete');
    assert.equal(capturedDriveParams?.category, 'timetable');
    assert.equal(capturedDriveParams?.photoId, '202');
    assert.equal(getLocalPreviewUri(tkbId), null);
    assert.ok(revokedUrls.includes('blob:https://app/tkb-preview'));
    const afterOk = await getCachedDriveMediaItems();
    assert.equal(afterOk.some((x) => x.driveFileId === tkbId), false);

    // C. When drive-proxy already deleted DB atomically (dbDeleted=true) -> client skips redundant DB delete
    const atomicOrder = [];
    const atomicRes = await deleteDriveFileEverywhere(
      {
        id: '303',
        driveFileId: failId,
        fileUrl: `https://drive.google.com/file/d/${failId}/view`,
        fileName: 'keep-me.jpg',
        localOnly: false,
      },
      {
        isSupabaseConfigured: true,
        deleteFileFromDrive: async () => {
          atomicOrder.push('drive');
          return {
            ok: true,
            trashedDrive: true,
            driveDeleted: true,
            alreadyGone: true,
            dbDeleted: true,
            removedSheetRows: 0,
          };
        },
        deleteSupabaseRows: async () => {
          atomicOrder.push('db');
          return { ok: true };
        },
      },
    );
    assert.equal(atomicRes.ok, true);
    assert.equal(atomicRes.alreadyGone, true);
    assert.equal(atomicRes.dbDeleted, true);
    assert.deepEqual(atomicOrder, ['drive'], 'Must skip redundant client DB delete when proxy reports dbDeleted=true');
    const afterAtomic = await getCachedDriveMediaItems();
    assert.equal(afterAtomic.some((x) => x.driveFileId === failId), false);
  });

  it('verifies end-to-end Drive purge & open Timetable parity across UI, drive-proxy, Apps Script, and SQL RLS', () => {
    // 0. Strict `canDeleteDriveMediaItem` RBAC — NEVER falls back to display-name matching for regular students
    assert.equal(
      canDeleteDriveMediaItem(
        { pending: false, uploaderUid: null, driveFileId: '1LegacyNoUidFileId12345', localOnly: false },
        { isTeacher: false, isOfficer: false, memberRole: 'student', authUserId: 'uid-stu-1' },
      ),
      false,
      'Regular student must NOT see Delete on legacy uploader_uid=null photo',
    );
    assert.equal(
      canDeleteDriveMediaItem(
        { pending: false, uploaderUid: 'uid-stu-other', driveFileId: '1OtherStudentFileId1234', localOnly: false },
        { isTeacher: false, isOfficer: false, memberRole: 'student', authUserId: 'uid-stu-1' },
      ),
      false,
    );
    assert.equal(
      canDeleteDriveMediaItem(
        { pending: false, uploaderUid: 'uid-stu-1', driveFileId: '1OwnPhotoFileId12345678', localOnly: false },
        { isTeacher: false, isOfficer: false, memberRole: 'student', authUserId: 'uid-stu-1' },
      ),
      true,
    );
    assert.equal(
      canDeleteDriveMediaItem(
        { pending: false, uploaderUid: null, driveFileId: '1LegacyNoUidFileId12345', localOnly: false },
        { isTeacher: false, isOfficer: true, memberRole: 'student', authUserId: 'uid-officer-1' },
      ),
      false,
      'Regular student officer must NOT delete legacy/other classmates photos (least-privilege RBAC)',
    );
    assert.equal(
      canDeleteDriveMediaItem(
        { pending: false, uploaderUid: null, driveFileId: '1LegacyNoUidFileId12345', localOnly: false },
        { isTeacher: false, isOfficer: false, memberRole: 'editor', authUserId: 'uid-editor-1' },
      ),
      true,
      'Explicit GVCN-appointed editor must be able to moderate legacy photos',
    );
    assert.equal(
      canDeleteDriveMediaItem(
        { pending: false, uploaderUid: null, driveFileId: '', localOnly: true },
        { isTeacher: false, isOfficer: false, memberRole: 'student', authUserId: 'uid-stu-1' },
      ),
      true,
    );
    assert.equal(
      canDeleteDriveMediaItem(
        { pending: true, uploaderUid: 'uid-stu-1', driveFileId: '1OwnPhotoFileId12345678', localOnly: false },
        { isTeacher: true, isOfficer: false, memberRole: 'teacher', authUserId: 'uid-gvcn' },
      ),
      false,
    );

    const gallerySrc = fs.readFileSync(path.join(SRC_DIR, 'app', 'gallery.tsx'), 'utf8');
    const stripSrc = fs.readFileSync(
      path.join(SRC_DIR, 'components', 'live-recent-photos-strip.tsx'),
      'utf8',
    );
    const driveGallerySrc = fs.readFileSync(
      path.join(SRC_DIR, 'lib', 'drive-gallery.ts'),
      'utf8',
    );
    const proxySrc = fs.readFileSync(
      path.join(ROOT_DIR, 'supabase', 'functions', 'drive-proxy', 'index.ts'),
      'utf8',
    );
    const gasSrc = fs.readFileSync(
      path.join(ROOT_DIR, 'scripts', 'google-apps-script-k8t4-drive.gs'),
      'utf8',
    );
    const sqlPath = path.join(
      ROOT_DIR,
      'supabase',
      'migrations',
      '20261207_photo_delete_and_open_timetable.sql',
    );
    assert.ok(fs.existsSync(sqlPath), '20261207_photo_delete_and_open_timetable.sql must exist');
    const sql = fs.readFileSync(sqlPath, 'utf8');

    // 1. UI uses cross-platform ConfirmActionButton (no broken Web Alert.alert), checks !res.ok, opens TKB upload,
    //    prunes local TKB duplicates from /gallery too, and uses strict UID-based delete visibility + schema v2 legacy11
    assert.match(driveGallerySrc, /class10t4:drive-gallery-schema:v2/);
    assert.match(driveGallerySrc, /LEGACY11_SELECT_COLUMNS[\s\S]*uploader_uid/);
    assert.match(gallerySrc, /ConfirmActionButton/);
    assert.equal(/Alert\.alert/.test(gallerySrc), false);
    assert.match(gallerySrc, /if\s*\(\s*!res\.ok\s*\)/);
    assert.match(gallerySrc, /pruneOlderTimetableItemsLocally/);
    assert.match(gallerySrc, /canDeleteDriveMediaItem/);
    assert.equal(/uploaderName\.trim\(\)\.toLowerCase\(\)\s*===/.test(gallerySrc), false);
    assert.match(stripSrc, /ConfirmActionButton/);
    assert.equal(/Alert\.alert/.test(stripSrc), false);
    assert.match(stripSrc, /if\s*\(\s*!res\.ok\s*\)/);
    assert.equal(/Chỉ Ban cán sự & GVCN được đăng/.test(stripSrc), false);
    assert.match(stripSrc, /pruneOlderTimetableItemsLocally/);
    assert.match(stripSrc, /canDeleteDriveMediaItem/);
    assert.equal(/uploaderName\.trim\(\)\.toLowerCase\(\)\s*===/.test(stripSrc), false);

    // 2. drive-proxy: open timetable upload + Drive-first atomic DB delete + zero false-positive bans on missing rows
    assert.equal(/forbidden_timetable_upload/.test(proxySrc), false);
    assert.match(proxySrc, /deleteClassPhotoRows/);
    assert.match(proxySrc, /cleanupOlderTimetableRows/);
    assert.match(proxySrc, /photo_not_found/);
    assert.match(proxySrc, /delete_not_permitted/);
    assert.match(proxySrc, /drive_file_owners/);

    // 3. Apps Script: open timetable roles + permanent/trash/shared-folder purge + truthful failure reporting
    assert.match(gasSrc, /function\s+isAuthorizedTimetableRole[\s\S]*?'student'/);
    assert.match(gasSrc, /function\s+purgeDriveFileCleanly/);
    assert.match(gasSrc, /removeFile/);
    assert.match(gasSrc, /alreadyGone/);
    assert.match(gasSrc, /drive_delete_failed/);

    // 4. SQL migration: private.drive_file_owners + open timetable insert + aligned owner/officer/teacher delete
    assert.match(sql, /create table if not exists private\.drive_file_owners/i);
    assert.match(sql, /create policy "class_photos member insert"/i);
    assert.match(sql, /create policy "class_photos owner or teacher delete"/i);
    assert.match(sql, /app_is_class_officer\(\)/i);
  });
});
