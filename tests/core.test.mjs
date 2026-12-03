/**
 * Foundation Unit Test Suite (`node --test tests/core.test.mjs`).
 *
 * Uses Node's built-in `node:test`, `node:module` (`registerHooks`), and the
 * workspace's existing `typescript` package to import & test REAL production
 * modules from `src/` directly — zero extra npm dependencies required.
 */

import assert from 'node:assert/strict';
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
  evictLocalPreviewUri,
  formatUploaderRoleLabel,
  getLocalPreviewUri,
  revokeAllLocalPreviewUris,
} = await import('@/lib/drive');
const {
  TIMETABLE_PHOTO_TAG,
  isTimetablePhotoItem,
  stripTimetableTag,
} = await import('@/lib/drive-gallery');
const {
  activateShieldLock,
  clearShieldLock,
  detectClientAutomationSignals,
  getShieldLockState,
  isHoneypotDecoyPath,
  isShieldLocked,
} = await import('@/lib/client-shield');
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

  it('restricts Timetable photo management strictly to Ban cán sự (officers/editor) & GVCN', () => {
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
    ];

    for (const c of allowedCases) {
      const perms = computeOfficerPermissions(c.params);
      assert.equal(perms.canManageTimetablePhoto, true, `${c.label} must be allowed to upload/manage timetable photo`);
    }

    const regularStudent = computeOfficerPermissions({
      isTeacher: false,
      isSubjectTeacher: false,
      memberRole: 'student',
      currentStudent: { id: 'stu-9', positions: [], position: null, group: 'Tổ 1' },
    });
    assert.equal(regularStudent.canManageTimetablePhoto, false);

    const subjectTeacher = computeOfficerPermissions({
      isTeacher: false,
      isSubjectTeacher: true,
      memberRole: 'subject_teacher',
      currentStudent: null,
    });
    assert.equal(subjectTeacher.canManageTimetablePhoto, false);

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
    // Default allowed origins
    assert.equal(edgeCors.isOriginAllowed('https://app-10t4.vercel.app'), true);
    assert.equal(edgeCors.isOriginAllowed('http://localhost:8081'), true);
    assert.equal(edgeCors.isOriginAllowed('http://localhost:19006'), true);

    const allowedHeaders = edgeCors.buildCorsHeaders('https://app-10t4.vercel.app');
    assert.equal(allowedHeaders['Access-Control-Allow-Origin'], 'https://app-10t4.vercel.app');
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
        headers: { Origin: 'https://app-10t4.vercel.app' },
      }),
    );
    assert.ok(okPreflight);
    assert.equal(okPreflight.status, 204);
    assert.equal(okPreflight.headers.get('Access-Control-Allow-Origin'), 'https://app-10t4.vercel.app');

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
