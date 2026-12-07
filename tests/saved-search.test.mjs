/**
 * Unit & Integration Test Suite for Personal Archive Vault, Universal Search &
 * Responsive Social Shell (`node --test tests/saved-search.test.mjs`).
 *
 * Uses Node's built-in `node:test`, `node:module` (`registerHooks`), and the
 * workspace `typescript` package to test real production helpers from
 * `src/store/saved-store.tsx` plus integration markers & Shield v3 secret hygiene.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

import { scanTextForSecrets } from '../scripts/ship.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT_DIR, 'src');

/* ---------- Lightweight In-Memory Shims for Pure Node Testing ---------- */

globalThis.__DEV__ = false;
const memoryStorage = new Map();
globalThis.__SAVED_TEST_STORAGE__ = memoryStorage;

const VIRTUAL_PREFIX = 'saved-test-shim:';
const VIRTUAL_SHIMS = {
  'react-native': `
    export const Platform = { OS: 'web', select: (obj) => obj.web ?? obj.default };
  `,
  '@react-native-async-storage/async-storage': `
    const store = globalThis.__SAVED_TEST_STORAGE__;
    const AsyncStorage = {
      getItem: async (k) => (store.has(k) ? store.get(k) : null),
      setItem: async (k, v) => { store.set(k, String(v)); },
      removeItem: async (k) => { store.delete(k); },
      clear: async () => { store.clear(); },
    };
    export default AsyncStorage;
  `,
  '@/store/auth-store': `
    export function useAuth() {
      return { userId: 'test-student-01' };
    }
  `,
};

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

/* ---------- Load Real Production Module ---------- */

const {
  SAVED_COLLECTION_TAGS,
  SAVED_ITEM_KINDS,
  SAVED_STORAGE_PREFIX,
  defaultTagForKind,
  filterSavedItems,
  makeSavedKey,
  normalizeSavedItems,
} = await import('@/store/saved-store');

function readRel(relPath) {
  const abs = path.join(ROOT_DIR, relPath);
  assert.ok(fs.existsSync(abs), `Expected file to exist: ${relPath}`);
  return fs.readFileSync(abs, 'utf8');
}

/* ---------- 1. makeSavedKey & defaultTagForKind ---------- */

describe('makeSavedKey & defaultTagForKind (src/store/saved-store.tsx)', () => {
  it('builds deterministic trimmed keys and isolates distinct kinds sharing the same refId', () => {
    assert.equal(makeSavedKey('announcement', 'ann-101'), 'announcement:ann-101');
    assert.equal(makeSavedKey('photo', '  drv_abc_99  '), 'photo:drv_abc_99');
    assert.notEqual(makeSavedKey('photo', 'shared-id'), makeSavedKey('resource', 'shared-id'));
    assert.equal(SAVED_STORAGE_PREFIX, 'class10t4:saved:v1:');
    assert.deepEqual(SAVED_ITEM_KINDS, [
      'announcement',
      'photo',
      'resource',
      'kudos',
      'entry',
      'poll',
    ]);
    assert.deepEqual(SAVED_COLLECTION_TAGS, ['important', 'exam', 'media', 'study']);
  });

  it('assigns sensible default collection tags for every saved kind', () => {
    assert.equal(defaultTagForKind('photo'), 'media');
    assert.equal(defaultTagForKind('resource'), 'study');
    assert.equal(defaultTagForKind('entry'), 'study');
    assert.equal(defaultTagForKind('announcement'), 'important');
    assert.equal(defaultTagForKind('kudos'), 'important');
    assert.equal(defaultTagForKind('poll'), 'important');
  });
});

/* ---------- 2. normalizeSavedItems ---------- */

describe('normalizeSavedItems (src/store/saved-store.tsx)', () => {
  it('rejects malformed payloads, invalid kinds, unsafe routes, and dangerous URLs', () => {
    assert.deepEqual(normalizeSavedItems(null), []);
    assert.deepEqual(normalizeSavedItems(''), []);
    assert.deepEqual(normalizeSavedItems('{not valid json'), []);
    assert.deepEqual(normalizeSavedItems({ kind: 'photo' }), []);

    const raw = [
      null,
      'string-item',
      { kind: 'invalid_kind', refId: '1', title: 'Bad kind', route: '/bulletin' },
      { kind: 'announcement', refId: '   ', title: 'Missing ref', route: '/bulletin' },
      { kind: 'announcement', refId: 'a1', title: '   ', route: '/bulletin' },
      { kind: 'announcement', refId: 'a2', title: 'No leading slash', route: 'bulletin' },
      { kind: 'announcement', refId: 'a3', title: 'Control char route', route: '/bad\nroute' },
      {
        kind: 'resource',
        refId: 'res-safe',
        title: '  Đề cương Toán HK1  ',
        subtitle: 'Tổ 1 biên soạn',
        preview: 'Tổng hợp công thức hàm số',
        imageUrl: 'javascript:alert(1)',
        url: 'data:text/html,<script>evil()</script>',
        author: 'Cô Lan',
        route: '/resources',
        routeParams: { id: 'res-safe', badNum: 123 },
        tag: 'nonexistent_tag',
        savedAt: '2026-12-06T08:00:00.000Z',
      },
      {
        kind: 'photo',
        refId: 'drv-1',
        title: 'Ảnh dã ngoại 10T4',
        imageUrl: 'https://drive.google.com/thumbnail?id=drv-1',
        url: 'https://drive.google.com/file/d/drv-1/view',
        route: '/gallery',
        tag: 'media',
        savedAt: '2026-12-07T09:30:00.000Z',
      },
    ];

    const normalized = normalizeSavedItems(JSON.stringify(raw));
    assert.equal(normalized.length, 2, 'Only the 2 valid entries should survive normalization');

    // Sorted newest-first: photo (Dec 7) before resource (Dec 6)
    assert.equal(normalized[0].id, 'photo:drv-1');
    assert.equal(normalized[0].tag, 'media');
    assert.equal(normalized[0].imageUrl, 'https://drive.google.com/thumbnail?id=drv-1');
    assert.equal(normalized[0].url, 'https://drive.google.com/file/d/drv-1/view');

    assert.equal(normalized[1].id, 'resource:res-safe');
    assert.equal(normalized[1].title, 'Đề cương Toán HK1');
    assert.equal(normalized[1].tag, 'study', 'Invalid tag should fall back to defaultTagForKind');
    assert.equal(normalized[1].imageUrl, undefined, 'javascript: imageUrl must be stripped');
    assert.equal(normalized[1].url, undefined, 'data: url must be stripped');
    assert.deepEqual(normalized[1].routeParams, { id: 'res-safe' });
  });

  it('deduplicates colliding (kind, refId) entries keeping the newest timestamp and enforces cap', () => {
    const older = {
      kind: 'announcement',
      refId: 'ann-dup',
      title: 'Bản cũ',
      route: '/bulletin',
      tag: 'important',
      savedAt: '2026-12-01T08:00:00.000Z',
    };
    const newer = {
      kind: 'announcement',
      refId: '  ann-dup ',
      title: 'Bản mới nhất',
      route: '/bulletin',
      tag: 'exam',
      savedAt: '2026-12-05T10:00:00.000Z',
    };
    const distinctKind = {
      kind: 'poll',
      refId: 'ann-dup',
      title: 'Bình chọn áo lớp',
      route: '/polls',
      tag: 'important',
      savedAt: '2026-12-03T12:00:00.000Z',
    };

    const res = normalizeSavedItems([older, distinctKind, newer]);
    assert.equal(res.length, 2);
    assert.equal(res[0].id, 'announcement:ann-dup');
    assert.equal(res[0].title, 'Bản mới nhất');
    assert.equal(res[0].tag, 'exam');
    assert.equal(res[1].id, 'poll:ann-dup');

    // Enforce MAX_SAVED_ITEMS (300)
    const huge = Array.from({ length: 340 }, (_, i) => ({
      kind: 'entry',
      refId: `ent-${i}`,
      title: `Ghi nhận #${i}`,
      route: '/feed',
      savedAt: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(),
    }));
    const capped = normalizeSavedItems(huge);
    assert.equal(capped.length, 300);
    assert.equal(capped[0].refId, 'ent-339', 'Newest item must be preserved first');
  });
});

/* ---------- 3. filterSavedItems ---------- */

describe('filterSavedItems (src/store/saved-store.tsx)', () => {
  const sampleItems = normalizeSavedItems([
    {
      kind: 'announcement',
      refId: 'ann-1',
      title: 'Lịch kiểm tra giữa kỳ môn Toán & Vật lý',
      subtitle: 'GVCN nhắc nhở ôn tập',
      preview: 'Học sinh chuẩn bị đầy đủ máy tính và thước kẻ',
      author: 'Cô Nguyễn Thị Minh',
      route: '/bulletin',
      tag: 'exam',
      savedAt: '2026-12-07T08:00:00.000Z',
    },
    {
      kind: 'photo',
      refId: 'drv-tkb',
      title: 'Thời khóa biểu lớp 10T4 tuần 14',
      subtitle: 'Ảnh Google Drive K8T4_app',
      preview: 'Cập nhật tiết Tin học sáng thứ Tư',
      author: 'Nguyễn Minh Quân',
      route: '/gallery',
      tag: 'media',
      savedAt: '2026-12-06T14:00:00.000Z',
    },
    {
      kind: 'resource',
      refId: 'res-van',
      title: 'Đề cương Ngữ văn học kỳ I',
      subtitle: 'Tài liệu ôn thi',
      preview: 'Phân tích các tác phẩm trọng tâm',
      author: 'Trần Thảo Vy',
      route: '/resources',
      tag: 'study',
      savedAt: '2026-12-05T10:00:00.000Z',
    },
    {
      kind: 'kudos',
      refId: 'kud-1',
      title: 'Cảm ơn đội trực nhật Tổ 2 siêu sạch sẽ',
      preview: 'Lớp học gọn gàng trước giờ truy bài',
      author: 'Lê Hoàng Nam',
      route: '/kudos',
      tag: 'important',
      savedAt: '2026-12-04T07:30:00.000Z',
    },
  ]);

  it('filters by kind, collection tag, and combined kind + tag', () => {
    assert.equal(filterSavedItems(sampleItems).length, 4);
    assert.deepEqual(
      filterSavedItems(sampleItems, { kind: 'photo' }).map((i) => i.refId),
      ['drv-tkb'],
    );
    assert.deepEqual(
      filterSavedItems(sampleItems, { tag: 'exam' }).map((i) => i.refId),
      ['ann-1'],
    );
    assert.deepEqual(
      filterSavedItems(sampleItems, { kind: 'resource', tag: 'study' }).map((i) => i.refId),
      ['res-van'],
    );
    assert.deepEqual(filterSavedItems(sampleItems, { kind: 'resource', tag: 'media' }), []);
  });

  it('matches Vietnamese queries without diacritics, handles Đ/đ, and supports multi-token matching', () => {
    // Matches "Đề cương Ngữ văn" with plain ASCII + mixed case + extra whitespace
    const q1 = filterSavedItems(sampleItems, { query: '  de   CUONG  ngu van  ' });
    assert.deepEqual(
      q1.map((i) => i.refId),
      ['res-van'],
    );

    // Matches across title + author fields with multi-token query
    const q2 = filterSavedItems(sampleItems, { query: 'thoi khoa bieu quan' });
    assert.deepEqual(
      q2.map((i) => i.refId),
      ['drv-tkb'],
    );

    // Matches "Đội trực nhật" including Vietnamese đ -> d
    const q3 = filterSavedItems(sampleItems, { query: 'doi truc nhat to 2' });
    assert.deepEqual(
      q3.map((i) => i.refId),
      ['kud-1'],
    );

    // Matches preview + author combined with tag filter
    const q4 = filterSavedItems(sampleItems, { query: 'may tinh co nguyen', tag: 'exam' });
    assert.deepEqual(
      q4.map((i) => i.refId),
      ['ann-1'],
    );

    // Non-matching multi-token returns empty
    assert.deepEqual(filterSavedItems(sampleItems, { query: 'toan tieng phap' }), []);
  });
});

/* ---------- 4. Integration Markers Across Social Shell & Archive Vault ---------- */

describe('Integration Markers: SavedProvider, useSaved & Responsive Desktop Sidebar', () => {
  it('registers SavedProvider and /saved route inside authenticated-workspace.tsx', () => {
    const ws = readRel('src/components/authenticated-workspace.tsx');
    assert.match(ws, /import\s*\{[^}]*\bSavedProvider\b[^}]*\}\s*from\s*['"]@\/store\/saved-store['"]/);
    assert.match(ws, /<SavedProvider>/);
    assert.match(ws, /<Stack\.Screen[^>]*name=(?:\{["']saved["']\}|["']saved["'])/);
  });

  it('wires useSaved() across Vault, Command Palette, Social Feed, Gallery, Resources, Announcements & Profile Hub', () => {
    const expectedFiles = [
      'src/app/saved.tsx',
      'src/components/command-palette.tsx',
      'src/components/social/social-feed-post.tsx',
      'src/app/gallery.tsx',
      'src/app/resources.tsx',
      'src/components/announcements-hub.tsx',
      'src/app/(tabs)/settings.tsx',
    ];

    for (const rel of expectedFiles) {
      const src = readRel(rel);
      assert.match(
        src,
        /\buseSaved\s*\(/,
        `${rel} must consume useSaved() from @/store/saved-store`,
      );
      assert.match(
        src,
        /@\/store\/saved-store/,
        `${rel} must import from @/store/saved-store`,
      );
    }
  });

  it('wires responsive desktop sidebar breakpoint (>=1024px) in app-tab-bar.tsx, screen.tsx & students.tsx', () => {
    const tabBar = readRel('src/components/app-tab-bar.tsx');
    const screen = readRel('src/components/ui/screen.tsx');
    const students = readRel('src/app/(tabs)/students.tsx');
    const settings = readRel('src/app/(tabs)/settings.tsx');

    assert.match(
      screen,
      /DESKTOP_SIDEBAR_BREAKPOINT\s*=\s*1024/,
      'screen.tsx must export DESKTOP_SIDEBAR_BREAKPOINT = 1024',
    );
    assert.match(
      screen,
      /paddingLeft:\s*DESKTOP_SIDEBAR_WIDTH/,
      'screen.tsx must reserve left desktop sidebar clearance for both scrollable & FlatList screens',
    );
    assert.match(
      tabBar,
      /1024|DESKTOP_SIDEBAR_BREAKPOINT/,
      'app-tab-bar.tsx must switch to desktop left sidebar at >=1024px',
    );
    assert.match(
      students,
      /useWindowDimensions/,
      'students.tsx must adapt FlatList bottom spacing via useWindowDimensions',
    );
    assert.match(
      students,
      /OfficerPositionEditor/,
      'students.tsx must preserve OfficerPositionEditor',
    );
    assert.match(
      settings,
      /['"]\/saved['"]/,
      'settings.tsx must link to Personal Archive Vault (/saved)',
    );
    assert.match(
      settings,
      /['"]\/studio['"]/,
      'settings.tsx must link to Studio (/studio)',
    );
  });
});

/* ---------- 5. Shield v3 Secret & Legacy URL Leak Audit ---------- */

describe('Shield v3 Secret & Legacy URL Hygiene Across Upgrade Files', () => {
  const CANDIDATE_FILES = [
    'src/store/saved-store.tsx',
    'src/app/saved.tsx',
    'src/components/authenticated-workspace.tsx',
    'src/components/command-palette.tsx',
    'src/components/app-tab-bar.tsx',
    'src/components/ui/screen.tsx',
    'src/app/(tabs)/index.tsx',
    'src/components/social/social-feed-post.tsx',
    'src/components/social/social-top-bar.tsx',
    'src/components/social/social-photo-lightbox.tsx',
    'src/app/gallery.tsx',
    'src/app/resources.tsx',
    'src/components/announcements-hub.tsx',
    'src/components/live-recent-photos-strip.tsx',
    'src/app/(tabs)/settings.tsx',
    'src/app/(tabs)/students.tsx',
    'tests/saved-search.test.mjs',
  ];

  it('contains zero hardcoded Drive secrets, GAS exec URLs, or legacy credential leaks', () => {
    const legacyGasPattern = new RegExp('https?://script\\.google\\.com/macros/s/[A-Za-z0-9_-]+/exec', 'i');
    const legacySupabaseKeyPattern = /eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.[A-Za-z0-9_-]{20,}/;

    let scanned = 0;
    for (const rel of CANDIDATE_FILES) {
      const abs = path.join(ROOT_DIR, rel);
      if (!fs.existsSync(abs)) continue;
      scanned += 1;
      const src = fs.readFileSync(abs, 'utf8');
      const hits = scanTextForSecrets(src, rel);
      assert.deepEqual(hits, [], `Secret leak detected in ${rel}: ${JSON.stringify(hits)}`);
      assert.equal(
        legacyGasPattern.test(src),
        false,
        `${rel} must never embed a Google Apps Script /exec URL`,
      );
      assert.equal(
        legacySupabaseKeyPattern.test(src),
        false,
        `${rel} must never embed a hardcoded JWT/Supabase key`,
      );
    }

    assert.ok(scanned >= 10, `Expected to scan upgrade files, scanned ${scanned}`);
  });
});
