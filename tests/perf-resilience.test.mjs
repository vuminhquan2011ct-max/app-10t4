/**
 * Performance & Multi-User Resilience Test Suite (`node --test tests/perf-resilience.test.mjs`).
 *
 * Tests REAL production modules from `src/` (via Node's `node:module` `registerHooks`
 * + workspace `typescript` transpilation — zero extra npm packages), real CDN edge
 * configs (`netlify.toml`, `vercel.json`), anonymous zero-storm guardrails, sync
 * resilience primitives (circuit breaker, Retry-After, jittered backoff, coalesced
 * idle persistence, Realtime anonymous shield), client-side performance budgets,
 * and localhost-only load-test safety.
 */

import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import ts from 'typescript';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT_DIR, 'src');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

/* ---------- Configure Strictly-Localhost Env Before Importing Supabase ---------- */

process.env.EXPO_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321';
process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = 'local-test-anon-key-only';

/* ---------- Lightweight In-Memory Shims for Pure Node Testing ---------- */

const memoryStorage = new Map();
let asyncStorageSetCount = 0;
let simulateNextQuotaError = false;

globalThis.__DEV__ = false;
globalThis.__PERF_TEST_STORAGE__ = memoryStorage;
globalThis.__PERF_TEST_HOOKS__ = {
  onSet: (key, val) => {
    asyncStorageSetCount += 1;
    if (simulateNextQuotaError) {
      simulateNextQuotaError = false;
      const err = new Error('QuotaExceededError: simulated storage full');
      err.name = 'QuotaExceededError';
      throw err;
    }
    memoryStorage.set(key, String(val));
  },
};

const VIRTUAL_PREFIX = 'perf-shim:';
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
    const store = globalThis.__PERF_TEST_STORAGE__;
    const hooks = globalThis.__PERF_TEST_HOOKS__;
    const AsyncStorage = {
      getItem: async (k) => (store.has(k) ? store.get(k) : null),
      setItem: async (k, v) => { hooks.onSet(k, v); },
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
      if (target) return { url: pathToFileURL(target).href, shortCircuit: true };
    }
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      context.parentURL?.startsWith('file://')
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const target = resolveTsFile(path.resolve(parentDir, specifier));
      if (target) return { url: pathToFileURL(target).href, shortCircuit: true };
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

const supabaseMod = await import('@/lib/supabase');
const realtimeBusMod = await import('@/lib/realtime-bus');
const persistMod = await import('@/store/persist');
const reducersMod = await import('@/store/reducers');
const remoteMod = await import('@/store/remote');
const statsMod = await import('@/lib/stats');

/* ---------- Helpers ---------- */

function parseNetlifyHeaderBlocks(rawToml) {
  const blocks = [];
  const sections = rawToml.split(/\[\[headers\]\]/g).slice(1);
  for (const section of sections) {
    const forMatch = section.match(/^\s*for\s*=\s*"([^"]+)"/m);
    if (!forMatch) continue;
    const headers = {};
    const valuesBlock = section.split(/\[headers\.values\]/)[1] ?? '';
    const trimmedValues = valuesBlock.split(/^\s*\[/m)[0] ?? '';
    for (const line of trimmedValues.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z0-9-]+|"[^"]+")\s*=\s*"([^"]*)"/);
      if (!m) continue;
      headers[m[1].replace(/^"|"$/g, '')] = m[2];
    }
    blocks.push({ pattern: forMatch[1], headers });
  }
  return blocks;
}

function buildHeavyClassFixture() {
  const groups = ['Tổ 1', 'Tổ 2', 'Tổ 3', 'Tổ 4'];
  const kinds = ['achievement', 'activity', 'study', 'violation'];
  const categories = ['academic', 'sport', 'culture', 'discipline', 'volunteer', 'study'];
  const levels = ['class', 'school', 'district', 'city'];
  const subjects = ['Toán', 'Ngữ văn', 'Tiếng Anh', 'Vật lý', 'Tin học'];

  const base = persistMod.freshState();
  const students = [];
  for (let i = 1; i <= 50; i += 1) {
    students.push(
      reducersMod.buildStudent(students, '10T4', {
        id: `stu_perf_${i}`,
        name: `Nguyễn Văn Học Sinh ${String(i).padStart(2, '0')}`,
        code: `10T4-${String(i).padStart(2, '0')}`,
        gender: i % 2 === 0 ? 'female' : 'male',
        group: groups[(i - 1) % groups.length],
        position: i === 1 ? 'Lớp trưởng' : i === 2 ? 'Lớp phó học tập' : null,
      }),
    );
  }

  const entries = [];
  const startMs = Date.UTC(2026, 9, 1);
  for (let i = 0; i < 1_000; i += 1) {
    const stu = students[i % students.length];
    const kind = kinds[i % kinds.length];
    const isoDate = new Date(startMs + (i % 60) * 86_400_000).toISOString().slice(0, 10);
    entries.push(
      reducersMod.buildEntry({
        studentId: stu.id,
        title: `Hoạt động #${i + 1}`,
        kind,
        category: categories[i % categories.length],
        level: levels[i % levels.length],
        date: isoDate,
        points: kind === 'violation' ? -5 : kind === 'study' ? 2 : 10,
        status: i % 10 === 0 ? 'pending' : 'approved',
        subject: kind === 'study' ? subjects[i % subjects.length] : undefined,
      }),
    );
  }

  const attendance = {};
  for (let d = 0; d < 60; d += 1) {
    const iso = new Date(startMs + d * 86_400_000).toISOString().slice(0, 10);
    const records = {};
    for (const s of students) {
      records[s.id] = { status: (d + s.id.length) % 14 === 0 ? 'late' : 'present' };
    }
    attendance[iso] = { date: iso, records, updatedAt: `${iso}T07:30:00.000Z` };
  }

  return { ...base, students, entries, attendance };
}

/* ---------- 1. Edge / CDN Caching & Security Header Contracts ---------- */

describe('CDN & Edge Cache Headers (netlify.toml & vercel.json)', () => {
  it('configures 1-year immutable caching for hashed static bundles & assets in netlify.toml', () => {
    const raw = fs.readFileSync(path.join(ROOT_DIR, 'netlify.toml'), 'utf8');
    const blocks = parseNetlifyHeaderBlocks(raw);
    assert.ok(blocks.length >= 2, 'netlify.toml must define [[headers]] blocks for CDN caching');

    const expoBlock = blocks.find((b) => b.pattern.includes('_expo/static'));
    assert.ok(expoBlock, 'netlify.toml must have a [[headers]] rule for /_expo/static/*');
    const expoCc = (expoBlock.headers['Cache-Control'] || '').toLowerCase();
    assert.ok(
      expoCc.includes('public') && expoCc.includes('max-age=31536000') && expoCc.includes('immutable'),
      `/_expo/static/* Cache-Control must include public, max-age=31536000, immutable; got: "${expoCc}"`,
    );

    const assetsBlock = blocks.find((b) => b.pattern.includes('/assets'));
    assert.ok(assetsBlock, 'netlify.toml must have a [[headers]] rule for /assets/*');
    const assetsCc = (assetsBlock.headers['Cache-Control'] || '').toLowerCase();
    assert.ok(
      assetsCc.includes('immutable') && assetsCc.includes('max-age=31536000'),
      `/assets/* Cache-Control must include immutable + 1-year max-age; got: "${assetsCc}"`,
    );

    const htmlBlock = blocks.find(
      (b) => b.pattern === '/' || b.pattern === '/index.html' || b.pattern.includes('index.html'),
    );
    assert.ok(htmlBlock, 'netlify.toml must configure HTML revalidation headers');
    const htmlCc = (htmlBlock.headers['Cache-Control'] || '').toLowerCase();
    assert.ok(!htmlCc.includes('immutable'), 'HTML entry must never be marked immutable');
    assert.ok(
      htmlCc.includes('must-revalidate') ||
        htmlCc.includes('stale-while-revalidate') ||
        htmlCc.includes('no-cache') ||
        htmlCc.includes('max-age=0'),
      `HTML entry must configure revalidation/SWR; got: "${htmlCc}"`,
    );

    const hasNoSniff = blocks.some((b) =>
      Object.entries(b.headers).some(
        ([k, v]) => k.toLowerCase() === 'x-content-type-options' && v.toLowerCase().includes('nosniff'),
      ),
    );
    assert.ok(hasNoSniff, 'netlify.toml must preserve X-Content-Type-Options: nosniff');
    assert.ok(
      raw.includes('to = "/index.html"') && raw.includes('status = 200'),
      'netlify.toml must preserve SPA fallback redirect',
    );
  });

  it('configures 1-year immutable caching, HTML revalidation, security headers & SPA rewrite in vercel.json', () => {
    const raw = fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf8');
    const cfg = JSON.parse(raw);

    assert.ok(Array.isArray(cfg.headers) && cfg.headers.length >= 2, 'vercel.json must define headers[]');

    const findHeader = (sourcePred, headerKey) => {
      for (const rule of cfg.headers) {
        if (!sourcePred(String(rule.source || ''))) continue;
        const found = (rule.headers || []).find(
          (h) => String(h.key || '').toLowerCase() === headerKey.toLowerCase(),
        );
        if (found) return String(found.value || '');
      }
      return '';
    };

    const expoCc = findHeader((s) => s.includes('_expo/static'), 'Cache-Control').toLowerCase();
    assert.ok(
      expoCc.includes('public') && expoCc.includes('max-age=31536000') && expoCc.includes('immutable'),
      `vercel.json /_expo/static/* must be 1-year immutable; got: "${expoCc}"`,
    );

    const assetsCc = findHeader((s) => s.includes('assets'), 'Cache-Control').toLowerCase();
    assert.ok(
      assetsCc.includes('immutable') && assetsCc.includes('max-age=31536000'),
      `vercel.json /assets/* must be 1-year immutable; got: "${assetsCc}"`,
    );

    const htmlCc = findHeader(
      (s) => s === '/' || s === '/index.html' || s.includes('index.html'),
      'Cache-Control',
    ).toLowerCase();
    assert.ok(htmlCc.length > 0 && !htmlCc.includes('immutable'), 'vercel.json HTML must revalidate, not immutable');
    assert.ok(
      htmlCc.includes('must-revalidate') ||
        htmlCc.includes('stale-while-revalidate') ||
        htmlCc.includes('no-cache') ||
        htmlCc.includes('max-age=0'),
      `vercel.json HTML Cache-Control must revalidate/SWR; got: "${htmlCc}"`,
    );

    const noSniff = findHeader(() => true, 'X-Content-Type-Options').toLowerCase();
    assert.ok(noSniff.includes('nosniff'), 'vercel.json must set X-Content-Type-Options: nosniff');

    assert.ok(
      Array.isArray(cfg.rewrites) && cfg.rewrites.some((r) => r.destination === '/index.html'),
      'vercel.json must preserve SPA fallback rewrite to /index.html',
    );
  });

  it('keeps public/_headers and public/vercel.json aligned with root CDN cache rules', () => {
    const pubHeadersPath = path.join(ROOT_DIR, 'public', '_headers');
    const pubVercelPath = path.join(ROOT_DIR, 'public', 'vercel.json');
    assert.ok(fs.existsSync(pubHeadersPath), 'public/_headers must exist for static Netlify deploys');
    assert.ok(fs.existsSync(pubVercelPath), 'public/vercel.json must exist for static Vercel deploys');

    const headersTxt = fs.readFileSync(pubHeadersPath, 'utf8');
    assert.ok(headersTxt.includes('/_expo/static/*'), 'public/_headers must cover /_expo/static/*');
    assert.ok(headersTxt.includes('immutable'), 'public/_headers must set immutable caching');
    assert.ok(headersTxt.includes('stale-while-revalidate'), 'public/_headers must set SWR for HTML');

    const pubVercel = JSON.parse(fs.readFileSync(pubVercelPath, 'utf8'));
    assert.ok(Array.isArray(pubVercel.headers) && pubVercel.headers.length >= 2);
  });
});

/* ---------- 2. Anonymous Zero-Storm Guardrails (Runtime + Source Audit) ---------- */

describe('Anonymous Zero-Storm Guardrails (0 WS & 0 Supabase Boot Calls)', () => {
  it('realtime-bus opens ZERO Supabase channels for anonymous subscribers when cloud is disabled', () => {
    assert.equal(supabaseMod.isSupabaseConfigured, true, 'test env must simulate configured Supabase');

    // Ensure clean disabled state
    realtimeBusMod.setRealtimeCloudEnabled(false);
    assert.equal(realtimeBusMod.isRealtimeCloudEnabled(), false);

    let channelOpenCalls = 0;
    const origChannel = supabaseMod.supabase.channel.bind(supabaseMod.supabase);
    supabaseMod.supabase.channel = (...args) => {
      channelOpenCalls += 1;
      return origChannel(...args);
    };

    try {
      const received = [];
      const unsub = realtimeBusMod.subscribeLiveBroadcast((ev) => {
        received.push(ev);
      });

      assert.equal(
        channelOpenCalls,
        0,
        'Anonymous subscribeLiveBroadcast() must NOT open any Supabase Realtime WebSocket channel',
      );
      unsub();
    } finally {
      supabaseMod.supabase.channel = origChannel;
      realtimeBusMod.setRealtimeCloudEnabled(false);
    }
  });

  it('hasStoredSupabaseSession / hasAnyStoredWebSession return false on clean anonymous browser', () => {
    const fakeLocalStorage = new Map();
    const prevWindow = globalThis.window;
    globalThis.window = {
      localStorage: {
        get length() {
          return fakeLocalStorage.size;
        },
        key: (idx) => Array.from(fakeLocalStorage.keys())[idx] ?? null,
        getItem: (k) => (fakeLocalStorage.has(k) ? fakeLocalStorage.get(k) : null),
        setItem: (k, v) => fakeLocalStorage.set(k, String(v)),
        removeItem: (k) => fakeLocalStorage.delete(k),
      },
    };

    try {
      assert.equal(supabaseMod.hasStoredSupabaseSession(), false);
      assert.equal(supabaseMod.hasAnyStoredWebSession(), false);

      fakeLocalStorage.set('class10t4:pass-auth:v1', JSON.stringify({ unlocked: true }));
      assert.equal(supabaseMod.hasAnyStoredWebSession(), true);
      assert.equal(supabaseMod.hasStoredSupabaseSession(), false);

      fakeLocalStorage.clear();
      fakeLocalStorage.set('sb-localproj-auth-token', JSON.stringify({ access_token: 'jwt_test' }));
      assert.equal(supabaseMod.hasStoredSupabaseSession(), true);
      assert.equal(supabaseMod.hasAnyStoredWebSession(), true);
    } finally {
      globalThis.window = prevWindow;
    }
  });

  it('auth-store.tsx gates cloud Realtime & remote account registry fetches away from anonymous cold loads', () => {
    const authSrc = fs.readFileSync(path.join(SRC_DIR, 'store', 'auth-store.tsx'), 'utf8');

    // 1. Must wire setRealtimeCloudEnabled or gate subscribeLiveBroadcast on authenticated session
    assert.ok(
      /setRealtimeCloudEnabled\s*\(/.test(authSrc) ||
        /if\s*\(\s*!unlocked\b[^)]*\)\s*return/.test(authSrc),
      'auth-store.tsx must gate Supabase Realtime cloud activation behind authenticated session',
    );

    // 2. Must NOT fire eager unconditional fetchSupabaseAuthSettings() on anonymous mount
    const settingsCallIdx = authSrc.indexOf('fetchSupabaseAuthSettings(');
    if (settingsCallIdx >= 0) {
      const ctx = authSrc.slice(Math.max(0, settingsCallIdx - 400), settingsCallIdx);
      assert.ok(
        !/Restore saved session/.test(ctx) || /unlocked|canEnterApp|hasInitialCallback/.test(ctx),
        'auth-store.tsx must not eagerly call fetchSupabaseAuthSettings() on every anonymous cold load',
      );
    }

    // 3. Boot init() must check local session/callback BEFORE hitting fetchAuthRegistryRemote or forceRemote pulls
    const initIdx = authSrc.indexOf('const init = async ()');
    assert.ok(initIdx >= 0, 'auth-store.tsx should define boot init()');
    const initSlice = authSrc.slice(initIdx, initIdx + 5000);
    const bootRegIdx = initSlice.indexOf('fetchAuthRegistryRemote()');
    if (bootRegIdx >= 0) {
      const guard = initSlice.slice(Math.max(0, bootRegIdx - 500), bootRegIdx);
      assert.ok(
        /raw|hasStoredSession|hasLocalSession|hasPassSession|hasInitialCallback|hadStoredSession/.test(
          guard,
        ),
        'auth-store.tsx boot fetchAuthRegistryRemote() must be gated behind an existing session or callback',
      );
    }
    const forceStudentMatch = initSlice.match(/loadStudentAccounts\(\s*\{\s*forceRemote:\s*true/);
    if (forceStudentMatch) {
      const guard = initSlice.slice(Math.max(0, (forceStudentMatch.index ?? 0) - 400), forceStudentMatch.index ?? 0);
      assert.ok(
        /raw|unlocked|hasSession|hasLocalSession|hasStoredSession/.test(guard),
        'auth-store.tsx must not fire unconditional loadStudentAccounts({ forceRemote: true }) for anonymous visitors',
      );
    }
  });
});

/* ---------- 3. Resilience Primitives: Circuit Breaker, Jittered Backoff, Retry-After & Persistence ---------- */

describe('Circuit Breaker, Jittered Backoff & Retry-After (src/lib/supabase.ts)', () => {
  it('opens after threshold failures, enforces single half-open probe, and closes on success', () => {
    const cb = supabaseMod.createCircuitBreaker({
      failureThreshold: 3,
      baseCooldownMs: 2_000,
      maxCooldownMs: 30_000,
    });
    const t0 = 1_700_000_000_000;

    assert.equal(cb.getSnapshot(t0).state, 'closed');
    assert.equal(cb.canRequest(t0), true);

    assert.equal(cb.recordFailure({ status: 503, nowMs: t0 }), 0);
    assert.equal(cb.getSnapshot(t0).state, 'closed');
    assert.equal(cb.recordFailure({ status: 503, nowMs: t0 + 10 }), 0);
    assert.equal(cb.getSnapshot(t0 + 10).state, 'closed');

    // 3rd failure trips circuit open
    const cooldownMs = cb.recordFailure({ status: 503, nowMs: t0 + 20 });
    assert.ok(cooldownMs >= 1_000, `Expected open cooldown >= 1000ms, got ${cooldownMs}`);
    assert.equal(cb.getSnapshot(t0 + 20).state, 'open');
    assert.equal(cb.canRequest(t0 + 100), false);
    assert.equal(cb.beginAttempt(t0 + 100), false);

    // After cooldown expires -> half-open permits EXACTLY ONE probe
    const afterCooldown = t0 + 20 + cooldownMs + 1;
    assert.equal(cb.getSnapshot(afterCooldown).state, 'half-open');
    assert.equal(cb.beginAttempt(afterCooldown), true);
    assert.equal(
      cb.beginAttempt(afterCooldown + 1),
      false,
      'Half-open must block concurrent probes while first probe is in flight',
    );

    // Probe succeeds -> closes cleanly and resets failure count
    cb.recordSuccess();
    const snap = cb.getSnapshot(afterCooldown + 5);
    assert.equal(snap.state, 'closed');
    assert.equal(snap.failures, 0);
    assert.equal(cb.canRequest(afterCooldown + 5), true);
  });

  it('opens immediately on HTTP 429 and honors clamped Retry-After headers', () => {
    const cb = supabaseMod.createCircuitBreaker({
      failureThreshold: 5,
      baseCooldownMs: 1_000,
      maxCooldownMs: 30_000,
      minRetryAfterMs: 1_000,
      maxRetryAfterMs: 60_000,
    });
    const now = 1_700_000_000_000;

    const retryMs = supabaseMod.parseRetryAfterMs('12', now);
    assert.equal(retryMs, 12_000);
    assert.equal(supabaseMod.parseRetryAfterMs('999999', now), 120_000, 'huge Retry-After must clamp');
    assert.equal(supabaseMod.parseRetryAfterMs('not-a-date', now), null);

    const applied = cb.recordFailure({ status: 429, retryAfterMs: retryMs, nowMs: now });
    assert.ok(applied >= 12_000, `429 must honor Retry-After >= 12000ms, got ${applied}`);
    assert.equal(cb.getSnapshot(now + 100).state, 'open');
    assert.equal(cb.canRequest(now + 5_000), false);
  });

  it('computes bounded jittered exponential backoff and distinguishes transient vs client errors', () => {
    const low0 = supabaseMod.computeJitteredBackoffMs(0, {
      baseMs: 1_000,
      maxMs: 16_000,
      jitterRatio: 0.3,
      random: () => 0,
    });
    const high0 = supabaseMod.computeJitteredBackoffMs(0, {
      baseMs: 1_000,
      maxMs: 16_000,
      jitterRatio: 0.3,
      random: () => 1,
    });
    assert.equal(low0, 700);
    assert.equal(high0, 1_300);

    const capped = supabaseMod.computeJitteredBackoffMs(12, {
      baseMs: 1_000,
      maxMs: 16_000,
      jitterRatio: 0.35,
      random: () => 1,
    });
    assert.equal(capped, 16_000, 'Backoff must never exceed maxMs');

    assert.equal(supabaseMod.isTransientHttpStatus(429), true);
    assert.equal(supabaseMod.isTransientHttpStatus(503), true);
    assert.equal(supabaseMod.isTransientHttpStatus(408), true);
    assert.equal(supabaseMod.isTransientHttpStatus(400), false);
    assert.equal(supabaseMod.isTransientHttpStatus(401), false);
    assert.equal(supabaseMod.isTransientHttpStatus(403), false);
    assert.equal(supabaseMod.isTransientHttpStatus(404), false);
  });
});

describe('Coalesced Idle Persistence & Quota Recovery (src/store/persist.ts)', () => {
  it('coalesces rapid bursts into a single write, skips unchanged payloads, and recovers on QuotaExceededError', async () => {
    memoryStorage.clear();
    asyncStorageSetCount = 0;

    let quotaFallbackInvoked = false;
    const writer = persistMod.createDebouncedStorageWriter({
      key: 'perf-test:state',
      delayMs: 30,
      maxWaitMs: 200,
      onQuotaExceeded: (val) => {
        quotaFallbackInvoked = true;
        return { ...val, trimmed: true };
      },
    });

    // 1. Burst 25 rapid updates -> coalesced into 1 single AsyncStorage.setItem write
    for (let i = 1; i <= 25; i += 1) {
      writer.schedule({ seq: i, items: ['a', 'b'] });
    }
    assert.equal(writer.hasPending(), true);
    await writer.flush();
    assert.equal(asyncStorageSetCount, 1, '25 rapid mutations must coalesce into 1 storage write');
    assert.equal(JSON.parse(memoryStorage.get('perf-test:state')).seq, 25);

    // 2. Identical content (new object reference, identical JSON) skips redundant write via fastContentDigest
    writer.schedule({ seq: 25, items: ['a', 'b'] });
    await writer.flush();
    assert.equal(asyncStorageSetCount, 1, 'Identical serialized content must skip redundant write');

    // 3. QuotaExceededError triggers onQuotaExceeded fallback cleanly
    simulateNextQuotaError = true;
    const ok = await writer.writeNow({ seq: 26, items: ['a', 'b', 'c'] });
    assert.equal(ok, true, 'Writer must recover from QuotaExceededError via trimmed fallback');
    assert.equal(quotaFallbackInvoked, true);
    assert.equal(JSON.parse(memoryStorage.get('perf-test:state')).trimmed, true);

    // 4. cancel() prevents scheduled write from firing
    const beforeCancel = asyncStorageSetCount;
    writer.schedule({ seq: 99, items: [] }, 25);
    writer.cancel();
    assert.equal(writer.hasPending(), false);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(asyncStorageSetCount, beforeCancel, 'Cancelled write must not execute');
  });
});

describe('Multi-User Sync Resilience Architecture (src/store/use-remote-sync.ts)', () => {
  it('implements jittered scheduling, coalesced pulls, hidden-tab pause, and circuit-breaker awareness', () => {
    const syncSrc = fs.readFileSync(path.join(SRC_DIR, 'store', 'use-remote-sync.ts'), 'utf8');
    assert.ok(
      /jitter|computeJitteredBackoffMs|Math\.random\(\)/i.test(syncSrc),
      'use-remote-sync.ts must apply jitter to prevent synchronized thundering-herd polling/pulls',
    );
    assert.ok(
      /visibilityState|visibilitychange/.test(syncSrc),
      'use-remote-sync.ts must pause background sync when tab is hidden',
    );
    assert.ok(
      /circuit|supabaseCircuitBreaker|backoff/i.test(syncSrc),
      'use-remote-sync.ts must integrate circuit breaker / exponential backoff on transient failures',
    );
    assert.ok(
      /coalesce|debounce|schedulePull|pullTimer|PULL_/i.test(syncSrc),
      'use-remote-sync.ts must debounce/coalesce rapid realtime event bursts',
    );
  });
});

/* ---------- 4. Real Client-Side Performance Budgets (50 Students, 1,000 Entries) ---------- */

describe('Client-Side Performance Budgets (stats, reducers, mergeClassStates, parseState)', () => {
  const heavy = buildHeavyClassFixture();
  const remoteVariant = {
    ...heavy,
    entries: [
      ...heavy.entries.slice(0, 995),
      reducersMod.mergeEntry(heavy.entries[995], { title: 'Remote Edit', points: 25 }),
      reducersMod.buildEntry({
        studentId: heavy.students[0].id,
        title: 'Concurrent Addition',
        kind: 'achievement',
        category: 'academic',
        level: 'city',
        date: '2026-11-29',
        points: 30,
      }),
    ],
  };

  it('computes full analytics suite for 50 students & 1,000 entries within 50ms budget', () => {
    // Warm up JIT once
    statsMod.statsFor(heavy.entries);
    statsMod.buildRanking(heavy.students, heavy.entries);

    const t0 = performance.now();
    const s = statsMod.statsFor(heavy.entries);
    const ranking = statsMod.buildRanking(heavy.students, heavy.entries);
    const groups = statsMod.buildGroupStats(heavy.students, heavy.entries);
    const cats = statsMod.buildCategoryStats(heavy.entries);
    const weekly = statsMod.buildWeeklyActivity(heavy.entries);
    const study = statsMod.buildStudyParticipationStats({
      entries: heavy.entries,
      students: heavy.students,
    });
    const streak = statsMod.computeStreak(heavy.entries);
    const elapsedMs = performance.now() - t0;

    assert.equal(s.total, 1_000);
    assert.equal(ranking.length, 50);
    assert.ok(groups.length >= 4);
    assert.ok(cats.length > 0);
    assert.ok(weekly.length > 0);
    assert.ok(study.studentRows.length === 50);
    assert.ok(Number.isFinite(streak));
    assert.ok(
      elapsedMs < 50,
      `Full analytics suite exceeded 50ms budget: took ${elapsedMs.toFixed(2)}ms`,
    );
  });

  it('executes 500 rapid reducer mutations (buildEntry + mergeEntry) within 50ms', () => {
    const t0 = performance.now();
    let last = null;
    for (let i = 0; i < 500; i += 1) {
      const created = reducersMod.buildEntry({
        studentId: heavy.students[i % heavy.students.length].id,
        title: `Rapid Mutation ${i}`,
        kind: i % 4 === 0 ? 'violation' : 'achievement',
        category: 'academic',
        level: 'class',
        date: '2026-11-29',
        points: 5,
      });
      last = reducersMod.mergeEntry(created, { status: 'approved' });
    }
    const elapsedMs = performance.now() - t0;
    assert.ok(last && last.status === 'approved');
    assert.ok(
      elapsedMs < 50,
      `500 reducer mutations exceeded 50ms budget: took ${elapsedMs.toFixed(2)}ms`,
    );
  });

  it('merges concurrent 1,000-entry cloud states non-destructively within 60ms', () => {
    // Warm up JIT once
    remoteMod.mergeClassStates(remoteVariant, heavy, { prefer: 'remote' });

    const t0 = performance.now();
    const merged = remoteMod.mergeClassStates(remoteVariant, heavy, { prefer: 'remote' });
    const elapsedMs = performance.now() - t0;

    assert.equal(merged.students.length, 50);
    assert.ok(
      merged.entries.length >= 1_001,
      `Non-destructive merge must retain local & concurrent remote entries; got ${merged.entries.length}`,
    );
    assert.ok(
      elapsedMs < 60,
      `mergeClassStates exceeded 60ms budget: took ${elapsedMs.toFixed(2)}ms`,
    );
  });

  it('memoizes repeated sharedSyncSignature() calls in O(1) without redundant JSON.stringify', () => {
    const first = remoteMod.sharedSyncSignature(heavy);
    const t0 = performance.now();
    for (let i = 0; i < 200; i += 1) {
      assert.equal(remoteMod.sharedSyncSignature(heavy), first);
    }
    const elapsedMs = performance.now() - t0;
    assert.ok(
      elapsedMs < 5,
      `200 repeated sharedSyncSignature() cache hits should take <5ms; took ${elapsedMs.toFixed(2)}ms`,
    );
  });

  it('roundtrips JSON.stringify + parseState on 500KB class state within 60ms', () => {
    const raw = JSON.stringify(heavy);
    // Warm up JIT once
    persistMod.parseState(raw);

    const t0 = performance.now();
    const json = JSON.stringify(heavy);
    const parsed = persistMod.parseState(json);
    const elapsedMs = performance.now() - t0;

    assert.equal(parsed.students.length, 50);
    assert.equal(parsed.entries.length, 1_000);
    assert.ok(
      elapsedMs < 60,
      `Persist stringify+parseState exceeded 60ms budget: took ${elapsedMs.toFixed(2)}ms`,
    );
  });
});

/* ---------- 5. Load-Test Safety & Production Bundle Hygiene ---------- */

describe('Stress-Test Localhost Safety & Production Bundle Hygiene', () => {
  it('enforces strictly localhost-only load targets in scripts/stress-test-100m.mjs', () => {
    const scriptPath = path.join(ROOT_DIR, 'scripts', 'stress-test-100m.mjs');
    const src = fs.readFileSync(scriptPath, 'utf8');

    assert.ok(src.includes('assertLocalhostUrl'), 'stress-test-100m.mjs must enforce assertLocalhostUrl');
    assert.ok(src.includes("'127.0.0.1'"), 'stress-test-100m.mjs must bind strictly to 127.0.0.1');
    // Must NEVER contain hardcoded live external project/CDN target URLs
    assert.equal(
      /https?:\/\/[a-z0-9-]+\.supabase\.co/i.test(src),
      false,
      'stress-test-100m.mjs must never target any live *.supabase.co URL',
    );
    assert.equal(
      /https?:\/\/[^\s'"]*(?:netlify\.app|vercel\.app|script\.google\.com)/i.test(src),
      false,
      'stress-test-100m.mjs must never target live Netlify, Vercel, or Google Apps Script URLs',
    );
  });

  it('verifies dist/ web bundle integrity & initial gzip payload budget (when dist/ exists)', () => {
    const indexPath = path.join(DIST_DIR, 'index.html');
    if (!fs.existsSync(indexPath)) return;

    const html = fs.readFileSync(indexPath, 'utf8');
    const refs = [];
    for (const m of html.matchAll(/(?:src|href)="(\/[^"]+)"/g)) {
      if (!refs.includes(m[1])) refs.push(m[1]);
    }
    assert.ok(refs.length >= 2, 'dist/index.html must reference JS/CSS assets');

    let initialGzipBytes = zlib.gzipSync(Buffer.from(html, 'utf8')).length;
    for (const rel of refs) {
      const full = path.join(DIST_DIR, rel.replace(/^\//, ''));
      assert.ok(fs.existsSync(full), `Asset referenced in dist/index.html missing on disk: ${rel}`);
      initialGzipBytes += zlib.gzipSync(fs.readFileSync(full)).length;
    }

    assert.ok(
      initialGzipBytes < 1_500_000,
      `Initial gzip payload from index.html (${(initialGzipBytes / 1024).toFixed(1)} KB) exceeded 1.5 MB budget`,
    );
  });
});
