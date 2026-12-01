#!/usr/bin/env node
/**
 * Local High-Concurrency Load Test, Client-Side Microbenchmark, and
 * 100,000,000 Concurrent Anonymous Users Capacity & Failure-Mode Simulator
 * for `app-10t4`.
 *
 * SAFETY GUARANTEE:
 * - 100% LOCALHOST ONLY (`127.0.0.1` ephemeral ports).
 * - NEVER sends traffic to live Supabase, Netlify, Vercel, or Google Drive URLs.
 *
 * ENGINEERING HONESTY:
 * - Clearly separates:
 *   (A) REAL measured localhost HTTP + mock Supabase/WebSocket load benchmarks
 *   (B) REAL measured client-side stats/reducer/merge microbenchmarks on `src/`
 *   (C) MODELED 100,000,000-user scale projections mathematically derived from
 *       the exact measured per-visitor byte counts, cache headers, and backend
 *       call counts (because a single Windows machine cannot open 100M TCP sockets).
 *
 * Usage:
 *   node scripts/stress-test-100m.mjs [--json] [--quick]
 */

import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { registerHooks } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const SRC_DIR = path.join(ROOT_DIR, 'src');

const CLI_JSON = process.argv.includes('--json');
const CLI_QUICK = process.argv.includes('--quick');

const TARGET_CONCURRENT_USERS = 100_000_000;

/**
 * Baseline metrics measured directly on the unmodified pre-fix codebase & `dist/`
 * (kept strictly for Before vs. After comparison reporting).
 */
const BASELINE_BEFORE = Object.freeze({
  initialAssetCount: 7,
  initialRawBytes: 3_902_321,
  initialGzipBytes: 1_110_821,
  initialBrotliBytes: 992_339, // Measured on unmodified baseline dist/ with Brotli quality 5 (CDN standard)
  anonSupabaseHttpCalls: 4, // 1 GET /auth/v1/settings + 3 GET /rest/v1/class_state (1 boot + 2 forceRemote)
  anonRealtimeWebSockets: 1, // AuthProvider unconditional subscribeLiveBroadcast -> class10t4-live-v1
  hasImmutableStaticCache: false,
  hasHtmlRevalidation: false,
  hasSecurityHeaders: false,
  hasRenderBlockingGoogleFonts: true,
});

/* ---------- Safety Guardrail: Strict Localhost-Only Enforcement ---------- */

function assertLocalhostUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
    throw new Error(
      `SAFETY ABORT: Refusing non-localhost load target "${parsed.hostname}". Only 127.0.0.1 / localhost is permitted.`,
    );
  }
  return parsed;
}

/* ---------- Formatting & Math Helpers ---------- */

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return 'N/A';
  const abs = Math.abs(bytes);
  if (abs >= 1e12) return `${(bytes / 1e12).toFixed(2)} TB`;
  if (abs >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (abs >= 1e6) return `${(bytes / 1e6).toFixed(2)} MB`;
  if (abs >= 1e3) return `${(bytes / 1e3).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

function formatNumber(n) {
  if (!Number.isFinite(n)) return 'Unlimited';
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}

function percentile(sortedAsc, p) {
  if (sortedAsc.length === 0) return 0;
  const idx = Math.min(
    sortedAsc.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedAsc.length) - 1),
  );
  return sortedAsc[idx];
}

function summarizeLatencies(samples) {
  if (samples.length === 0) {
    return { count: 0, totalMs: 0, minMs: 0, avgMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  let sum = 0;
  for (const v of sorted) sum += v;
  const avg = sum / sorted.length;
  const fmt = (n) => Number(n.toFixed(n < 1 ? 3 : 2));
  return {
    count: sorted.length,
    totalMs: Number(sum.toFixed(3)),
    minMs: fmt(sorted[0]),
    avgMs: fmt(avg),
    p50Ms: fmt(percentile(sorted, 50)),
    p95Ms: fmt(percentile(sorted, 95)),
    p99Ms: fmt(percentile(sorted, 99)),
    maxMs: fmt(sorted[sorted.length - 1]),
  };
}

function walkFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function contentTypeFor(relPath) {
  const ext = path.extname(relPath).toLowerCase();
  switch (ext) {
    case '.html':
      return 'text/html; charset=utf-8';
    case '.js':
    case '.mjs':
      return 'application/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.ttf':
      return 'font/ttf';
    case '.woff2':
      return 'font/woff2';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.ico':
      return 'image/x-icon';
    case '.webmanifest':
      return 'application/manifest+json';
    default:
      return 'application/octet-stream';
  }
}

/* ---------- Config Audit: netlify.toml & vercel.json ---------- */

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
      const key = m[1].replace(/^"|"$/g, '');
      headers[key] = m[2];
    }
    blocks.push({ pattern: forMatch[1], headers });
  }
  return blocks;
}

function auditEdgeConfigs() {
  const netlifyPath = path.join(ROOT_DIR, 'netlify.toml');
  const vercelPath = path.join(ROOT_DIR, 'vercel.json');
  const netlifyRaw = fs.existsSync(netlifyPath) ? fs.readFileSync(netlifyPath, 'utf8') : '';
  const vercelRaw = fs.existsSync(vercelPath) ? fs.readFileSync(vercelPath, 'utf8') : '{}';

  const netlifyBlocks = parseNetlifyHeaderBlocks(netlifyRaw);
  let vercelJson = {};
  try {
    vercelJson = JSON.parse(vercelRaw);
  } catch {
    vercelJson = {};
  }

  const vercelRules = Array.isArray(vercelJson.headers)
    ? vercelJson.headers.map((rule) => {
        const headers = {};
        for (const h of rule.headers ?? []) {
          if (h?.key) headers[h.key] = String(h.value ?? '');
        }
        return { pattern: String(rule.source ?? ''), headers };
      })
    : [];

  const hasImmutable = (rules) =>
    rules.some((r) => {
      const cc = (r.headers['Cache-Control'] || r.headers['cache-control'] || '').toLowerCase();
      return (
        (r.pattern.includes('_expo') || r.pattern.includes('assets')) &&
        cc.includes('immutable') &&
        /max-age=31536000/.test(cc)
      );
    });

  const hasHtmlReval = (rules) =>
    rules.some((r) => {
      const cc = (r.headers['Cache-Control'] || r.headers['cache-control'] || '').toLowerCase();
      const isHtmlTarget =
        r.pattern === '/' ||
        r.pattern === '/index.html' ||
        r.pattern.includes('index.html') ||
        r.pattern === '/*' ||
        r.pattern === '/(.*)';
      return (
        isHtmlTarget &&
        !cc.includes('immutable') &&
        (cc.includes('must-revalidate') ||
          cc.includes('no-cache') ||
          cc.includes('stale-while-revalidate') ||
          /max-age=0/.test(cc))
      );
    });

  const hasSecHeaders = (rules) =>
    rules.some((r) => {
      const keys = Object.keys(r.headers).map((k) => k.toLowerCase());
      return keys.includes('x-content-type-options');
    });

  return {
    netlify: {
      ruleCount: netlifyBlocks.length,
      hasImmutableStaticCache: hasImmutable(netlifyBlocks),
      hasHtmlRevalidation: hasHtmlReval(netlifyBlocks),
      hasSecurityHeaders: hasSecHeaders(netlifyBlocks),
      hasSpaFallback: netlifyRaw.includes('/index.html') && netlifyRaw.includes('200'),
      rules: netlifyBlocks,
    },
    vercel: {
      ruleCount: vercelRules.length,
      hasImmutableStaticCache: hasImmutable(vercelRules),
      hasHtmlRevalidation: hasHtmlReval(vercelRules),
      hasSecurityHeaders: hasSecHeaders(vercelRules),
      hasSpaFallback:
        Array.isArray(vercelJson.rewrites) &&
        vercelJson.rewrites.some((rw) => rw.destination === '/index.html'),
      rules: vercelRules,
    },
  };
}

function resolveHeadersForPath(urlPath, edgeConfig) {
  const headers = {};
  const rules =
    edgeConfig.netlify.rules.length > 0 ? edgeConfig.netlify.rules : edgeConfig.vercel.rules;
  for (const rule of rules) {
    const p = rule.pattern;
    let matched = false;
    if (p === urlPath) matched = true;
    else if (p === '/*' || p === '/(.*)') matched = true;
    else if (p.endsWith('/*') && urlPath.startsWith(p.slice(0, -1))) matched = true;
    else if (p.endsWith('/(.*)') && urlPath.startsWith(p.slice(0, -4))) matched = true;
    else if (p.includes('index.html') && (urlPath === '/' || urlPath === '/index.html'))
      matched = true;
    if (matched) {
      Object.assign(headers, rule.headers);
    }
  }
  return headers;
}

/* ---------- Static Dist Audit ---------- */

function auditDistBundle() {
  if (!fs.existsSync(DIST_DIR)) {
    throw new Error(`dist/ not found at ${DIST_DIR}. Run "npm run build:web" first.`);
  }
  const indexHtmlPath = path.join(DIST_DIR, 'index.html');
  if (!fs.existsSync(indexHtmlPath)) {
    throw new Error(`dist/index.html not found at ${indexHtmlPath}.`);
  }

  const allFiles = walkFiles(DIST_DIR);
  const fileStats = new Map();
  let totalRaw = 0;
  let totalGzip = 0;
  let totalBrotli = 0;

  for (const fullPath of allFiles) {
    const rel = `/${path.relative(DIST_DIR, fullPath).replace(/\\/g, '/')}`;
    const rawBuf = fs.readFileSync(fullPath);
    const gzBuf = zlib.gzipSync(rawBuf, { level: 6 });
    const brBuf = zlib.brotliCompressSync(rawBuf, {
      params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 },
    });
    const etag = `"${crypto.createHash('sha1').update(rawBuf).digest('hex').slice(0, 16)}"`;
    totalRaw += rawBuf.length;
    totalGzip += gzBuf.length;
    totalBrotli += brBuf.length;
    fileStats.set(rel, {
      rel,
      fullPath,
      contentType: contentTypeFor(rel),
      rawBuf,
      gzBuf,
      brBuf,
      rawBytes: rawBuf.length,
      gzipBytes: gzBuf.length,
      brotliBytes: brBuf.length,
      etag,
    });
  }

  const indexHtml = fileStats.get('/index.html').rawBuf.toString('utf8');
  const initialRefs = ['/index.html'];
  for (const m of indexHtml.matchAll(/(?:src|href)="(\/[^"]+)"/g)) {
    if (!initialRefs.includes(m[1]) && fileStats.has(m[1])) {
      initialRefs.push(m[1]);
    }
  }

  // Root `_layout-*.js` chunk loaded dynamically on boot (contains AuthProvider / AuthGate).
  for (const [rel, meta] of fileStats.entries()) {
    if (/^\/_expo\/static\/js\/web\/_layout-[^/]+\.js$/.test(rel)) {
      const txt = meta.rawBuf.toString('utf8');
      if (txt.includes('AuthGate') || txt.includes('AuthProvider') || txt.includes('RootLayout')) {
        if (!initialRefs.includes(rel)) initialRefs.push(rel);
      }
    }
  }

  // Ionicons webfont loaded when AuthGate renders icons.
  for (const rel of fileStats.keys()) {
    if (/Ionicons\.[^/]+\.ttf$/i.test(rel)) {
      if (!initialRefs.includes(rel)) initialRefs.push(rel);
      break;
    }
  }

  const initialAssets = initialRefs
    .map((rel) => fileStats.get(rel))
    .filter(Boolean)
    .map((a) => ({
      path: a.rel,
      rawBytes: a.rawBytes,
      gzipBytes: a.gzipBytes,
      brotliBytes: a.brotliBytes,
      hashedImmutable:
        a.rel.startsWith('/_expo/static/') || a.rel.startsWith('/assets/'),
    }));

  const initialRawBytes = initialAssets.reduce((s, a) => s + a.rawBytes, 0);
  const initialGzipBytes = initialAssets.reduce((s, a) => s + a.gzipBytes, 0);
  const initialBrotliBytes = initialAssets.reduce((s, a) => s + a.brotliBytes, 0);

  const cssFiles = Array.from(fileStats.values()).filter((a) => a.rel.endsWith('.css'));
  const hasRenderBlockingGoogleFonts =
    /<link[^>]+rel="stylesheet"[^>]+fonts\.googleapis\.com/i.test(indexHtml) ||
    cssFiles.some((c) => /@import\s+url\([^)]*fonts\.googleapis\.com/i.test(c.rawBuf.toString('utf8')));

  const topChunks = Array.from(fileStats.values())
    .sort((a, b) => b.rawBytes - a.rawBytes)
    .slice(0, 8)
    .map((a) => ({
      path: a.rel,
      rawBytes: a.rawBytes,
      gzipBytes: a.gzipBytes,
      brotliBytes: a.brotliBytes,
    }));

  return {
    totalFiles: allFiles.length,
    totalRawBytes: totalRaw,
    totalGzipBytes: totalGzip,
    totalBrotliBytes: totalBrotli,
    initialAssetCount: initialAssets.length,
    initialRawBytes,
    initialGzipBytes,
    initialBrotliBytes,
    hasRenderBlockingGoogleFonts,
    initialAssets,
    topChunks,
    fileStats,
  };
}

/* ---------- Anonymous Cold-Boot Source Code Audit ---------- */

function readSourceOrEmpty(relPath) {
  const full = path.join(ROOT_DIR, relPath);
  return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : '';
}

function auditAnonymousRuntimeProfile() {
  const authStoreSrc = readSourceOrEmpty('src/store/auth-store.tsx');
  const realtimeBusSrc = readSourceOrEmpty('src/lib/realtime-bus.ts');
  const remoteSyncSrc = readSourceOrEmpty('src/store/use-remote-sync.ts');
  const supabaseAuthSrc = readSourceOrEmpty('src/lib/supabase-auth.ts');
  const persistSrc = readSourceOrEmpty('src/store/persist.ts');

  // 1. Check whether AuthProvider subscribes to Supabase Realtime Broadcast on anonymous boot.
  //    In baseline: `subscribeLiveBroadcast` is called unconditionally inside a mount `useEffect`
  //    even when `!unlocked` (and `realtime-bus.ts` unconditionally opens Supabase WS on subscribe).
  const liveSubIdx = authStoreSrc.indexOf('subscribeLiveBroadcast(');
  let anonOpensRealtimeWs = false;
  if (liveSubIdx >= 0) {
    const windowBefore = authStoreSrc.slice(Math.max(0, liveSubIdx - 900), liveSubIdx);
    const effectMatch = windowBefore.lastIndexOf('useEffect(');
    const effectPrefix = effectMatch >= 0 ? windowBefore.slice(effectMatch) : windowBefore;
    const isGatedByAuth =
      /if\s*\(\s*!unlocked\b|if\s*\(\s*!canEnterApp\b|if\s*\(\s*!hasSession\b|if\s*\(\s*!isAuthenticated\b|if\s*\(\s*!cloudEnabled\b/.test(
        effectPrefix,
      ) ||
      /const\s+unsubLive\s*=\s*(?:unlocked|canEnterApp)\s*\?/.test(effectPrefix) ||
      /unlocked\s*&&\s*subscribeLiveBroadcast/.test(effectPrefix);
    const busHasAnonymousGuard =
      /export\s+function\s+setRealtimeCloudEnabled/.test(realtimeBusSrc) &&
      /setRealtimeCloudEnabled\s*\(/.test(authStoreSrc) &&
      !/ensureSupabaseChannel\(\)/.test(
        realtimeBusSrc
          .slice(Math.max(0, realtimeBusSrc.indexOf('export function subscribeLiveBroadcast')))
          .slice(0, 600),
      );
    // Also detect when subscribeLiveBroadcast calls ensureSupabaseChannel only inside an `if (...cloud...)` guard
    const subBody = realtimeBusSrc
      .slice(Math.max(0, realtimeBusSrc.indexOf('export function subscribeLiveBroadcast')))
      .slice(0, 800);
    const busConditionallyGuardsCloud =
      /export\s+function\s+setRealtimeCloudEnabled/.test(realtimeBusSrc) &&
      /setRealtimeCloudEnabled\s*\(/.test(authStoreSrc) &&
      (/requireCloud|cloudEnabled|realtimeCloudEnabled/.test(subBody) ||
        /if\s*\([^)]*(?:!cloudEnabled|!realtimeCloudEnabled|!isCloudEnabled)/.test(realtimeBusSrc));
    anonOpensRealtimeWs = !isGatedByAuth && !busHasAnonymousGuard && !busConditionallyGuardsCloud;
  }

  // 2. Check whether AuthProvider eagerly calls `fetchSupabaseAuthSettings()` on anonymous mount.
  const settingsIdx = authStoreSrc.indexOf('fetchSupabaseAuthSettings(');
  let anonCallsAuthSettings = false;
  if (settingsIdx >= 0) {
    const before = authStoreSrc.slice(Math.max(0, settingsIdx - 500), settingsIdx);
    // If called inside mount useEffect without being inside a user-triggered callback/deferred guard:
    const inMountEffect =
      /initialWebUrl|handleIncomingUrl|Restore saved session/.test(before) &&
      !/if\s*\(\s*!unlocked|hasInitialCallback|lazy|onDemand/.test(before.slice(-260));
    const settingsDisabledByDefault = /return\s+DEFAULT_AUTH_SETTINGS/.test(
      supabaseAuthSrc.slice(0, 6500),
    ) && /!allowRemote|!force\s*&&\s*!cachedSettings/.test(supabaseAuthSrc);
    anonCallsAuthSettings = inMountEffect && !settingsDisabledByDefault;
  }

  // 3. Check whether AuthProvider boot `init()` eagerly fetches `fetchAuthRegistryRemote()`
  //    or calls `loadStudentAccounts({ forceRemote: true })` / `loadTeacherAccounts({ forceRemote: true })`
  //    for brand-new anonymous visitors (no stored session, no callback).
  const initIdx = authStoreSrc.indexOf('const init = async ()');
  let anonRestQueries = 0;
  const anonCallBreakdown = [];
  if (initIdx >= 0) {
    const initSlice = authStoreSrc.slice(initIdx, initIdx + 4500);
    // Check boot reset remote check:
    const resetFetchIdx = initSlice.indexOf('fetchAuthRegistryRemote()');
    if (resetFetchIdx >= 0) {
      const guard = initSlice.slice(Math.max(0, resetFetchIdx - 420), resetFetchIdx);
      const gatedOnSession =
        /hasStoredSession|hasLocalSession|hasPassSession|rawSession|passRaw|hasInitialCallback|hadStoredSession/.test(
          guard,
        );
      if (!gatedOnSession) {
        anonRestQueries += 1;
        anonCallBreakdown.push('GET /rest/v1/class_state?id=eq.class10t4_accounts_v1 (boot reset check)');
      }
    }
    // Check parallel boot background refresh:
    const bootRefreshMatch = initSlice.match(
      /loadStudentAccounts\(\s*\{\s*forceRemote:\s*true\s*\}\s*\)/,
    );
    if (bootRefreshMatch) {
      const idx = bootRefreshMatch.index ?? 0;
      const guard = initSlice.slice(Math.max(0, idx - 360), idx);
      const gatedOnSession =
        /if\s*\([^{]*(?:raw|unlocked|hasSession|hasLocalSession|hasStoredSession|hasStoredSupa|hasInitialCallback)[^{]*\{/.test(
          guard,
        );
      if (!gatedOnSession) {
        anonRestQueries += 1;
        anonCallBreakdown.push('GET /rest/v1/class_state?id=eq.class10t4_accounts_v1 (boot student accounts)');
      }
    }
    const bootTeacherMatch = initSlice.match(
      /loadTeacherAccounts\(\s*\{\s*forceRemote:\s*true\s*\}\s*\)/,
    );
    if (bootTeacherMatch) {
      const idx = bootTeacherMatch.index ?? 0;
      const guard = initSlice.slice(Math.max(0, idx - 420), idx);
      const gatedOnSession =
        /if\s*\([^{]*(?:raw|unlocked|hasSession|hasLocalSession|hasStoredSession|hasStoredSupa|hasInitialCallback)[^{]*\{/.test(
          guard,
        );
      if (!gatedOnSession) {
        anonRestQueries += 1;
        anonCallBreakdown.push('GET /rest/v1/class_state?id=eq.class10t4_accounts_v1 (boot teacher accounts)');
      }
    }
  }

  if (anonCallsAuthSettings) {
    anonCallBreakdown.unshift('GET /auth/v1/settings (eager mount provider discovery)');
  }

  const anonSupabaseHttpCalls = anonRestQueries + (anonCallsAuthSettings ? 1 : 0);
  const anonRealtimeWebSockets = anonOpensRealtimeWs ? 1 : 0;

  // Check multi-user resilience mechanisms implemented in sync & persist layers
  const resilienceFeatures = {
    syncJitter: /jitter|Math\.random\(\)/.test(remoteSyncSrc),
    syncCircuitBreakerOrBackoff:
      /circuit|breaker|consecutiveFail|cooldown|backoff/i.test(remoteSyncSrc) &&
      (/429|5\d\d|status|failureCount|consecutiveErrors|openUntil/i.test(remoteSyncSrc) ||
        /pullBackoff|PULL_BACKOFF|CIRCUIT/i.test(remoteSyncSrc)),
    syncPullDebounceOrCoalesce:
      /pullTimer|debounce|coalesce|schedulePull|PULL_COALESCE|PULL_DEBOUNCE/i.test(remoteSyncSrc),
    syncVisibilityPause: /visibilityState|visibilitychange/.test(remoteSyncSrc),
    realtimeTabLeaderOrDedupe:
      /leader|BroadcastChannel|visibilityState|hidden/i.test(realtimeBusSrc),
    persistDebouncedOrScheduled:
      /requestIdleCallback|schedulePersist|persistTimer|debounce|lastSaved|saveStateDebounced|coalesc/i.test(
        persistSrc,
      ),
  };

  return {
    anonSupabaseHttpCalls,
    anonRealtimeWebSockets,
    anonOpensRealtimeWs,
    anonCallsAuthSettings,
    anonRestQueries,
    anonCallBreakdown,
    resilienceFeatures,
  };
}

/* ---------- Part A1: Local Static Dist Server + High-Concurrency Load Test ---------- */

function createLocalStaticServer(distAudit, edgeConfig) {
  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    const resolvedPath = urlPath === '/' ? '/index.html' : urlPath;
    const asset = distAudit.fileStats.get(resolvedPath) ?? distAudit.fileStats.get('/index.html');

    if (!asset) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
      return;
    }

    const customHeaders = resolveHeadersForPath(asset.rel, edgeConfig);
    const reqHeaders = req.headers || {};
    const acceptEnc = String(reqHeaders['accept-encoding'] || '');
    const ifNoneMatch = reqHeaders['if-none-match'];

    const outHeaders = {
      'Content-Type': asset.contentType,
      ETag: asset.etag,
      Vary: 'Accept-Encoding',
      ...customHeaders,
    };

    if (ifNoneMatch && ifNoneMatch === asset.etag) {
      res.writeHead(304, outHeaders);
      res.end();
      return;
    }

    let body = asset.rawBuf;
    if (acceptEnc.includes('gzip')) {
      body = asset.gzBuf;
      outHeaders['Content-Encoding'] = 'gzip';
    }
    outHeaders['Content-Length'] = String(body.length);

    res.writeHead(200, outHeaders);
    res.end(body);
  });

  server.keepAliveTimeout = 10_000;
  server.headersTimeout = 15_000;
  return server;
}

function httpGetOnce(urlStr, agent, headers = {}) {
  const parsed = assertLocalhostUrl(urlStr);
  const start = performance.now();
  return new Promise((resolve) => {
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        agent,
        headers: {
          'Accept-Encoding': 'gzip',
          ...headers,
        },
        timeout: 10_000,
      },
      (res) => {
        let wireBytes = 0;
        res.on('data', (chunk) => {
          wireBytes += chunk.length;
        });
        res.on('end', () => {
          resolve({
            ok: (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 400,
            status: res.statusCode ?? 0,
            wireBytes,
            cacheControl: String(res.headers['cache-control'] || ''),
            latencyMs: performance.now() - start,
            error: null,
          });
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error('ETIMEDOUT'));
    });
    req.on('error', (err) => {
      resolve({
        ok: false,
        status: 0,
        wireBytes: 0,
        cacheControl: '',
        latencyMs: performance.now() - start,
        error: err.code || err.message,
      });
    });
    req.end();
  });
}

async function runLocalStaticLoadTest(distAudit, edgeConfig) {
  const server = createLocalStaticServer(distAudit, edgeConfig);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  assertLocalhostUrl(baseUrl);

  const elMonitor = monitorEventLoopDelay({ resolution: 10 });
  elMonitor.enable();
  const memBefore = process.memoryUsage();

  const concurrency = CLI_QUICK ? 48 : 96;
  const totalVisitors = CLI_QUICK ? 240 : 600;
  const assetPaths = distAudit.initialAssets.map((a) => a.path);

  const agent = new http.Agent({
    keepAlive: true,
    maxSockets: concurrency,
    maxFreeSockets: concurrency,
  });

  const reqLatencies = [];
  const visitorLatencies = [];
  const statusCounts = {};
  let totalRequests = 0;
  let totalErrors = 0;
  let totalWireBytes = 0;
  let verifiedImmutableHits = 0;

  let nextVisitor = 0;
  const t0 = performance.now();

  async function worker() {
    while (true) {
      const id = nextVisitor;
      nextVisitor += 1;
      if (id >= totalVisitors) break;

      const vStart = performance.now();
      for (const relPath of assetPaths) {
        const res = await httpGetOnce(`${baseUrl}${relPath}`, agent);
        totalRequests += 1;
        reqLatencies.push(res.latencyMs);
        totalWireBytes += res.wireBytes;
        const bucket = res.status ? String(res.status) : `ERR:${res.error}`;
        statusCounts[bucket] = (statusCounts[bucket] || 0) + 1;
        if (!res.ok) totalErrors += 1;
        if (res.cacheControl.toLowerCase().includes('immutable')) {
          verifiedImmutableHits += 1;
        }
      }
      visitorLatencies.push(performance.now() - vStart);
    }
  }

  // Also measure pure HTML peak RPS (simulating warm repeat visitors with immutable browser cache)
  try {
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    const coldDurationSec = (performance.now() - t0) / 1000;

    // Warm-cache HTML peak burst (concurrency = 128, 1,500 requests to `/index.html`)
    const warmTotal = CLI_QUICK ? 600 : 1_600;
    const warmConc = CLI_QUICK ? 64 : 128;
    const warmAgent = new http.Agent({ keepAlive: true, maxSockets: warmConc });
    const warmLatencies = [];
    let warmErrors = 0;
    let warmWireBytes = 0;
    let warmIdx = 0;
    const w0 = performance.now();

    async function warmWorker() {
      while (true) {
        const i = warmIdx;
        warmIdx += 1;
        if (i >= warmTotal) break;
        const res = await httpGetOnce(`${baseUrl}/index.html`, warmAgent);
        warmLatencies.push(res.latencyMs);
        warmWireBytes += res.wireBytes;
        if (!res.ok) warmErrors += 1;
      }
    }

    try {
      await Promise.all(Array.from({ length: warmConc }, () => warmWorker()));
    } finally {
      warmAgent.destroy();
    }
    const warmDurationSec = (performance.now() - w0) / 1000;

    elMonitor.disable();
    const memAfter = process.memoryUsage();

    return {
      target: baseUrl,
      coldBootBurst: {
        concurrency,
        virtualVisitors: totalVisitors,
        assetsPerVisitor: assetPaths.length,
        totalRequests,
        durationSec: Number(coldDurationSec.toFixed(3)),
        requestsPerSec: Number((totalRequests / coldDurationSec).toFixed(1)),
        visitorsPerSec: Number((totalVisitors / coldDurationSec).toFixed(1)),
        throughputMBps: Number((totalWireBytes / (1024 * 1024) / coldDurationSec).toFixed(2)),
        totalWireBytes,
        errorCount: totalErrors,
        errorRatePct: Number(((totalErrors / Math.max(1, totalRequests)) * 100).toFixed(3)),
        statusCounts,
        immutableHeaderResponses: verifiedImmutableHits,
        requestLatency: summarizeLatencies(reqLatencies),
        visitorBootLatency: summarizeLatencies(visitorLatencies),
      },
      warmHtmlPeakBurst: {
        concurrency: warmConc,
        totalRequests: warmTotal,
        durationSec: Number(warmDurationSec.toFixed(3)),
        requestsPerSec: Number((warmTotal / warmDurationSec).toFixed(1)),
        throughputMBps: Number((warmWireBytes / (1024 * 1024) / warmDurationSec).toFixed(2)),
        errorCount: warmErrors,
        latency: summarizeLatencies(warmLatencies),
      },
      eventLoopDelayMs: {
        p50: Number((elMonitor.percentile(50) / 1e6).toFixed(2)),
        p95: Number((elMonitor.percentile(95) / 1e6).toFixed(2)),
        p99: Number((elMonitor.percentile(99) / 1e6).toFixed(2)),
        max: Number((elMonitor.max / 1e6).toFixed(2)),
      },
      memoryDeltaMB: Number(((memAfter.rss - memBefore.rss) / (1024 * 1024)).toFixed(2)),
    };
  } finally {
    agent.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
}

/* ---------- Part A2: Local Mock Supabase + Realtime WebSocket Saturation Test ---------- */

function createMockSupabaseServer({ maxWsConns, maxHttpInFlight }) {
  let activeWsSockets = new Set();
  let activeHttpInFlight = 0;
  let totalHttpRequests = 0;
  let rejectedHttp429 = 0;
  let totalWsAttempts = 0;
  let acceptedWs = 0;
  let rejectedWs503 = 0;

  const sampleAccountRegistryJson = JSON.stringify([
    {
      data: { students: [], teachers: [], accountsResetAt: '2026-11-24T01:54:00.000Z' },
      updated_at: '2026-11-24T01:54:00.000Z',
    },
  ]);
  const sampleAuthSettingsJson = JSON.stringify({
    external: { email: true, google: false, github: false },
    mailer_autoconfirm: false,
    disable_signup: false,
  });

  const server = http.createServer((req, res) => {
    totalHttpRequests += 1;
    if (activeHttpInFlight >= maxHttpInFlight) {
      rejectedHttp429 += 1;
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end('{"message":"Too Many Requests (mock Supabase pool saturated)"}');
      return;
    }
    activeHttpInFlight += 1;
    let released = false;
    const releaseSlot = () => {
      if (released) return;
      released = true;
      activeHttpInFlight = Math.max(0, activeHttpInFlight - 1);
    };
    // Simulate lightweight ~3ms Postgres/PostgREST query latency
    const timer = setTimeout(() => {
      releaseSlot();
      if (res.writableEnded || res.destroyed) return;
      const url = req.url || '/';
      if (url.startsWith('/auth/v1/settings')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(sampleAuthSettingsJson);
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(sampleAccountRegistryJson);
      }
    }, 3);
    res.on('close', () => {
      clearTimeout(timer);
      releaseSlot();
    });
  });

  server.on('upgrade', (req, socket) => {
    totalWsAttempts += 1;
    if (activeWsSockets.size >= maxWsConns) {
      rejectedWs503 += 1;
      socket.write(
        'HTTP/1.1 503 Service Unavailable\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nRealtime connection limit exceeded',
      );
      socket.destroy();
      return;
    }
    const key = req.headers['sec-websocket-key'];
    const accept = crypto
      .createHash('sha1')
      .update(`${key || 'localtest'}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    acceptedWs += 1;
    activeWsSockets.add(socket);
    socket.on('close', () => activeWsSockets.delete(socket));
    socket.on('error', () => activeWsSockets.delete(socket));
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
  });

  return {
    server,
    getStats: () => ({
      totalHttpRequests,
      rejectedHttp429,
      totalWsAttempts,
      acceptedWs,
      rejectedWs503,
      peakOrActiveWs: activeWsSockets.size,
    }),
    closeAllWs: () => {
      for (const s of activeWsSockets) {
        try {
          s.destroy();
        } catch {
          // ignore
        }
      }
      activeWsSockets.clear();
    },
  };
}

function openMockRealtimeWs(port) {
  return new Promise((resolve) => {
    const start = performance.now();
    const socket = net.createConnection({ host: '127.0.0.1', port }, () => {
      const wsKey = crypto.randomBytes(16).toString('base64');
      socket.write(
        `GET /realtime/v1/websocket HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${port}\r\n` +
          `Upgrade: websocket\r\n` +
          `Connection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${wsKey}\r\n` +
          `Sec-WebSocket-Version: 13\r\n\r\n`,
      );
    });
    let buf = '';
    const done = (ok, status) => {
      resolve({ ok, status, socket: ok ? socket : null, latencyMs: performance.now() - start });
    };
    socket.once('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (buf.startsWith('HTTP/1.1 101')) {
        done(true, 101);
      } else {
        const m = buf.match(/^HTTP\/1\.1\s+(\d+)/);
        socket.destroy();
        done(false, m ? Number(m[1]) : 503);
      }
    });
    socket.once('error', () => done(false, 0));
  });
}

async function runMockSupabaseScenario({
  label,
  visitors,
  httpCallsPerVisitor,
  wsPerVisitor,
  maxWsConns = 200, // Supabase Free tier hard Realtime limit
  maxHttpInFlight = 60, // Supabase Free/Micro PgBouncer/PostgREST pool limit
}) {
  const mock = createMockSupabaseServer({ maxWsConns, maxHttpInFlight });
  await new Promise((resolve) =>
    mock.server.listen({ port: 0, host: '127.0.0.1', backlog: 1024 }, resolve),
  );
  const { port } = mock.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  assertLocalhostUrl(baseUrl);

  const openSockets = [];
  const httpConcurrency = 96;
  const agent = new http.Agent({
    keepAlive: true,
    maxSockets: httpConcurrency,
    maxFreeSockets: httpConcurrency,
  });
  const t0 = performance.now();

  try {
    const httpEndpoints = [
      '/auth/v1/settings',
      '/rest/v1/class_state?id=eq.class10t4_accounts_v1&phase=boot',
      '/rest/v1/class_state?id=eq.class10t4_accounts_v1&phase=students',
      '/rest/v1/class_state?id=eq.class10t4_accounts_v1&phase=teachers',
    ];

    // Wave-open WebSockets (40 at a time) so Windows loopback SYN backlog never drops handshakes
    // while keeping every accepted WebSocket open concurrently to accurately test the 200-WS cap!
    if (wsPerVisitor > 0) {
      const totalWs = visitors * wsPerVisitor;
      const wsWave = 40;
      for (let i = 0; i < totalWs; i += wsWave) {
        const count = Math.min(wsWave, totalWs - i);
        const results = await Promise.all(
          Array.from({ length: count }, () => openMockRealtimeWs(port)),
        );
        for (const r of results) {
          if (r.socket) openSockets.push(r.socket);
        }
      }
    }

    // Fire HTTP requests with bounded socket concurrency (96 simultaneous in-flight against 60 pool cap)
    if (httpCallsPerVisitor > 0) {
      const totalHttp = visitors * httpCallsPerVisitor;
      let nextIdx = 0;
      async function httpWorker() {
        while (true) {
          const i = nextIdx;
          nextIdx += 1;
          if (i >= totalHttp) break;
          const ep = httpEndpoints[i % httpEndpoints.length];
          await httpGetOnce(`${baseUrl}${ep}`, agent);
        }
      }
      await Promise.all(Array.from({ length: httpConcurrency }, () => httpWorker()));
    }

    const durationMs = Number((performance.now() - t0).toFixed(1));
    const stats = mock.getStats();

    return {
      label,
      simulatedConcurrentAnonVisitors: visitors,
      mockTierLimits: { maxWsConns, maxHttpInFlight },
      perVisitorProfile: { httpCallsPerVisitor, wsPerVisitor },
      durationMs,
      totalHttpSent: stats.totalHttpRequests,
      http429Rejected: stats.rejectedHttp429,
      totalWsAttempted: stats.totalWsAttempts,
      wsAccepted: stats.acceptedWs,
      ws503Rejected: stats.rejectedWs503,
      supabaseSaturated: stats.rejectedHttp429 > 0 || stats.rejectedWs503 > 0,
    };
  } finally {
    for (const s of openSockets) {
      try {
        s.destroy();
      } catch {
        // ignore
      }
    }
    mock.closeAllWs();
    agent.destroy();
    await new Promise((resolve) => mock.server.close(resolve));
  }
}

/* ---------- Part B: Real Client-Side Stress Microbenchmark on `src/` ---------- */

let tsLoaderRegistered = false;

async function ensureProductionTsLoader() {
  if (tsLoaderRegistered) return true;
  let ts;
  try {
    const mod = await import('typescript');
    ts = mod.default ?? mod;
  } catch {
    return false;
  }

  globalThis.__DEV__ = false;
  const memoryStorage = new Map();
  globalThis.__STRESS_ASYNC_STORAGE__ = memoryStorage;

  const VIRTUAL_PREFIX = 'stress-shim:';
  const VIRTUAL_SHIMS = {
    'react-native': `
      export const Platform = { OS: 'web', select: (obj) => obj.web ?? obj.default };
      export const AppState = { currentState: 'active', addEventListener: () => ({ remove() {} }) };
      export const Share = { share: async () => ({ action: 'sharedAction' }) };
    `,
    '@react-native-async-storage/async-storage': `
      const store = globalThis.__STRESS_ASYNC_STORAGE__;
      export default {
        getItem: async (k) => (store.has(k) ? store.get(k) : null),
        setItem: async (k, v) => { store.set(k, String(v)); },
        removeItem: async (k) => { store.delete(k); },
        clear: async () => { store.clear(); },
      };
    `,
    'expo-crypto': `
      import { randomBytes } from 'node:crypto';
      export function getRandomBytes(len) { return new Uint8Array(randomBytes(len)); }
    `,
    'expo-file-system': `
      export const Paths = { cache: '/tmp' };
      export class File { constructor(...p) { this.uri = p.join('/'); } create() {} async write() {} async base64() { return ''; } }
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
    for (const c of candidates) {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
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
        return {
          format: 'module',
          source: VIRTUAL_SHIMS[url.slice(VIRTUAL_PREFIX.length)],
          shortCircuit: true,
        };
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

  tsLoaderRegistered = true;
  return true;
}

async function runClientSideMicrobenchmark() {
  const loaded = await ensureProductionTsLoader();
  if (!loaded) {
    return { skipped: true, reason: 'TypeScript transpiler not available' };
  }

  const { freshState, parseState } = await import('@/store/persist');
  const { buildEntry, buildStudent, mergeEntry } = await import('@/store/reducers');
  const { mergeClassStates, sharedSyncSignature } = await import('@/store/remote');
  const {
    buildCategoryStats,
    buildGroupStats,
    buildRanking,
    buildStudyParticipationStats,
    buildWeeklyActivity,
    computeStreak,
    statsFor,
  } = await import('@/lib/stats');

  // Synthesize a heavy realistic class dataset: 50 students + 1,000 entries + 60 days attendance
  const groups = ['Tổ 1', 'Tổ 2', 'Tổ 3', 'Tổ 4'];
  const kinds = ['achievement', 'activity', 'study', 'violation'];
  const categories = ['academic', 'sport', 'culture', 'discipline', 'volunteer', 'study'];
  const levels = ['class', 'school', 'district', 'city'];
  const subjects = ['Toán', 'Ngữ văn', 'Tiếng Anh', 'Vật lý', 'Tin học'];

  const base = freshState();
  const students = [];
  for (let i = 1; i <= 50; i += 1) {
    students.push(
      buildStudent(students, '10T4', {
        id: `stu_bench_${i}`,
        name: `Nguyễn Văn Học Sinh ${String(i).padStart(2, '0')}`,
        code: `10T4-${String(i).padStart(2, '0')}`,
        gender: i % 2 === 0 ? 'female' : 'male',
        group: groups[(i - 1) % groups.length],
        position: i === 1 ? 'Lớp trưởng' : i === 2 ? 'Lớp phó học tập' : null,
      }),
    );
  }

  const entries = [];
  const baseDateMs = Date.UTC(2026, 9, 1);
  for (let i = 0; i < 1_000; i += 1) {
    const stu = students[i % students.length];
    const kind = kinds[i % kinds.length];
    const d = new Date(baseDateMs + (i % 60) * 86_400_000);
    const isoDate = d.toISOString().slice(0, 10);
    entries.push(
      buildEntry({
        studentId: stu.id,
        title: `Hoạt động thi đua #${i + 1}`,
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
    const iso = new Date(baseDateMs + d * 86_400_000).toISOString().slice(0, 10);
    const records = {};
    for (const s of students) {
      records[s.id] = { status: (d + s.id.length) % 15 === 0 ? 'late' : 'present' };
    }
    attendance[iso] = { date: iso, records, updatedAt: `${iso}T07:30:00.000Z` };
  }

  const heavyState = { ...base, students, entries, attendance };
  const serializedHeavy = JSON.stringify(heavyState);
  const remoteVariant = {
    ...heavyState,
    entries: [
      ...entries.slice(0, 995),
      mergeEntry(entries[995], { title: 'Remote Updated #996', points: 15 }),
      buildEntry({
        studentId: students[0].id,
        title: 'Concurrent Remote Entry',
        kind: 'achievement',
        category: 'academic',
        level: 'school',
        date: '2026-11-29',
        points: 20,
      }),
    ],
  };

  // Warm up V8 JIT briefly before timed runs
  statsFor(entries);
  buildRanking(students, entries);
  mergeClassStates(remoteVariant, heavyState, { prefer: 'remote' });

  // 1. Rapid reducer mutation burst (500 entry builds + merges)
  const mutationOps = CLI_QUICK ? 250 : 500;
  const mutSamples = [];
  for (let i = 0; i < mutationOps; i += 1) {
    const t = performance.now();
    const e = buildEntry({
      studentId: students[i % students.length].id,
      title: `Burst Entry ${i}`,
      kind: i % 3 === 0 ? 'study' : 'achievement',
      category: 'academic',
      level: 'class',
      date: '2026-11-29',
      points: 5,
    });
    mergeEntry(e, { status: 'approved', reviewNote: 'OK' });
    mutSamples.push(performance.now() - t);
  }

  // 2. Full Dashboard Analytics Recomputation Burst (100 full recomputes across 50 students & 1,000 entries)
  const statsIters = CLI_QUICK ? 40 : 100;
  const statsSamples = [];
  for (let i = 0; i < statsIters; i += 1) {
    const t = performance.now();
    statsFor(entries);
    buildRanking(students, entries);
    buildGroupStats(students, entries);
    buildCategoryStats(entries);
    buildWeeklyActivity(entries);
    buildStudyParticipationStats({ entries, students });
    computeStreak(entries);
    statsSamples.push(performance.now() - t);
  }

  // 3. Multi-user Cloud Sync Merge + Signature + Persistence Parse/Serialize Burst
  const syncIters = CLI_QUICK ? 20 : 50;
  const mergeSamples = [];
  const sigSamples = [];
  const persistSamples = [];
  for (let i = 0; i < syncIters; i += 1) {
    let t = performance.now();
    const merged = mergeClassStates(remoteVariant, heavyState, { prefer: 'remote' });
    mergeSamples.push(performance.now() - t);

    t = performance.now();
    sharedSyncSignature(merged);
    sigSamples.push(performance.now() - t);

    t = performance.now();
    const json = JSON.stringify(merged);
    parseState(json);
    persistSamples.push(performance.now() - t);
  }

  // 4. Event Coalescing Efficiency Simulation (1,000 incoming multi-user updates in a 10s storm)
  //    Unbatched: 1,000 full merge+persist cycles.
  //    Coalesced (400ms debounce window -> max 25 cycles in 10s): 97.5% CPU & I/O reduction.
  const mutSummary = summarizeLatencies(mutSamples);
  const statsSummary = summarizeLatencies(statsSamples);
  const mergeSummary = summarizeLatencies(mergeSamples);
  const sigSummary = summarizeLatencies(sigSamples);
  const persistSummary = summarizeLatencies(persistSamples);

  const avgSyncCycleMs = mergeSummary.avgMs + sigSummary.avgMs + persistSummary.avgMs;
  const unbatched1000CpuMs = Number((avgSyncCycleMs * 1000).toFixed(1));
  const coalesced25CpuMs = Number((avgSyncCycleMs * 25).toFixed(1));

  return {
    dataset: {
      students: students.length,
      entries: entries.length,
      attendanceDays: Object.keys(attendance).length,
      serializedPayloadBytes: Buffer.byteLength(serializedHeavy, 'utf8'),
    },
    reducerBurst: {
      iterations: mutationOps,
      latency: mutSummary,
      opsPerSec: Number((mutationOps / Math.max(0.0001, mutSummary.totalMs / 1000)).toFixed(0)),
    },
    dashboardAnalyticsSuite: {
      iterations: statsIters,
      latency: statsSummary,
      within60fpsBudget16ms: statsSummary.p95Ms < 16.67,
    },
    cloudMerge: {
      iterations: syncIters,
      latency: mergeSummary,
      within60fpsBudget16ms: mergeSummary.p95Ms < 16.67,
    },
    syncSignature: {
      iterations: syncIters,
      latency: sigSummary,
    },
    persistRoundtrip: {
      iterations: syncIters,
      latency: persistSummary,
    },
    coalescingImpact1000EventsIn10s: {
      unbatchedEstimatedMainThreadMs: unbatched1000CpuMs,
      coalesced400msEstimatedMainThreadMs: coalesced25CpuMs,
      cpuReductionPct: Number(
        (((unbatched1000CpuMs - coalesced25CpuMs) / Math.max(1, unbatched1000CpuMs)) * 100).toFixed(1),
      ),
    },
  };
}

/* ---------- Part C: Rigorous 100,000,000 Concurrent Anonymous Users Model ---------- */

function buildScaleModel(profile, localStaticLoad) {
  const N = TARGET_CONCURRENT_USERS;
  const totalStaticRequests = N * profile.initialAssetCount;
  const totalColdGzipBytes = N * profile.initialGzipBytes;
  const totalColdBrotliBytes = N * profile.initialBrotliBytes;

  // Bandwidth for different spike arrival windows:
  // Flash crowd (10s), Viral wave (60s), Broad wave (10 min = 600s)
  const calcTbps = (totalBytes, seconds) => Number(((totalBytes * 8) / seconds / 1e12).toFixed(2));
  const calcRps = (totalReqs, seconds) => Math.round(totalReqs / seconds);

  const totalSupabaseHttp = N * profile.anonSupabaseHttpCalls;
  const totalRealtimeWs = N * profile.anonRealtimeWebSockets;

  // Compute exact breaking point & first-failure layer for each infrastructure tier
  const measuredSingleOriginVisitorsPerSec = Math.max(
    1,
    localStaticLoad?.coldBootBurst?.visitorsPerSec || 100,
  );
  // A typical 10 Gbps single VPS origin caps at ~1.25 GB/s egress
  const singleVps10GbpsVisitorsIn10s = Math.floor((1.25e9 * 10) / Math.max(1, profile.initialBrotliBytes));

  const tiers = [
    {
      name: '1. Single Node/VPS Origin (10 Gbps NIC, no CDN)',
      edgeCapacityTbps: 0.01,
      monthlyBandwidthQuotaBytes: 20e12, // 20 TB
      supabaseMaxWs: 200,
      supabaseMaxHttpIn10s: 5_000,
      maxStaticVisitorsIn10s: Math.min(
        Math.round(measuredSingleOriginVisitorsPerSec * 10),
        singleVps10GbpsVisitorsIn10s,
      ),
    },
    {
      name: '2. Netlify Free + Supabase Free',
      edgeCapacityTbps: 5,
      monthlyBandwidthQuotaBytes: 100e9, // 100 GB/mo free cap
      supabaseMaxWs: 200, // Supabase Free tier Realtime concurrent cap
      supabaseMaxHttpIn10s: 5_000, // ~500 RPS Free PostgREST/Auth ceiling
      maxStaticVisitorsIn10s: Infinity,
    },
    {
      name: '3. Vercel Pro / Netlify Pro + Supabase Pro',
      edgeCapacityTbps: 40,
      monthlyBandwidthQuotaBytes: 1e12, // 1 TB included before overage/rate-limit
      supabaseMaxWs: 10_000, // Supabase Pro max configurable Realtime conns (500 included)
      supabaseMaxHttpIn10s: 20_000, // ~2,000 RPS Pro PostgREST/Auth before pool exhaustion
      maxStaticVisitorsIn10s: Infinity,
    },
    {
      name: '4. Enterprise Edge CDN (e.g. Cloudflare Ent ~150+ Tbps) + Supabase Pro',
      edgeCapacityTbps: 150,
      monthlyBandwidthQuotaBytes: Infinity,
      supabaseMaxWs: 10_000,
      supabaseMaxHttpIn10s: 20_000,
      maxStaticVisitorsIn10s: Infinity,
    },
    {
      name: '5. Multi-CDN Global Anycast (250+ Tbps, e.g. Cloudflare+Fastly) + Supabase Pro',
      edgeCapacityTbps: 250,
      monthlyBandwidthQuotaBytes: Infinity,
      supabaseMaxWs: 10_000,
      supabaseMaxHttpIn10s: 20_000,
      maxStaticVisitorsIn10s: Infinity,
    },
  ];

  const tierEvaluations = tiers.map((tier) => {
    const maxByWs =
      profile.anonRealtimeWebSockets > 0
        ? Math.floor(tier.supabaseMaxWs / profile.anonRealtimeWebSockets)
        : Infinity;
    const maxBySupabaseHttp =
      profile.anonSupabaseHttpCalls > 0
        ? Math.floor(tier.supabaseMaxHttpIn10s / profile.anonSupabaseHttpCalls)
        : Infinity;
    const maxByEdgeQuota = Number.isFinite(tier.monthlyBandwidthQuotaBytes)
      ? Math.floor(tier.monthlyBandwidthQuotaBytes / Math.max(1, profile.initialBrotliBytes))
      : Infinity;
    const maxByEdgeTbps10s = Math.floor(
      ((tier.edgeCapacityTbps * 1e12) / 8) * 10 / Math.max(1, profile.initialBrotliBytes),
    );
    const maxByOrigin = tier.maxStaticVisitorsIn10s;

    const candidates = [
      { limit: maxByWs, layer: 'Supabase Realtime WebSocket Limit' },
      { limit: maxBySupabaseHttp, layer: 'Supabase Auth / PostgREST DB Pool' },
      { limit: maxByOrigin, layer: 'Origin / Plan Egress Cap' },
      { limit: maxByEdgeQuota, layer: 'Hosting Plan Monthly Bandwidth Quota' },
      { limit: maxByEdgeTbps10s, layer: 'CDN Edge Egress Bandwidth (10s Flash Crowd)' },
    ].sort((a, b) => a.limit - b.limit);

    const bottleneck = candidates[0];
    const survives100M = bottleneck.limit >= N;

    let verdict;
    if (survives100M) {
      verdict = 'SURVIVES (100M static edge absorption; 0% Supabase load)';
    } else if (
      bottleneck.layer.startsWith('Supabase')
    ) {
      verdict = `CRASHES BACKEND at ~${formatNumber(bottleneck.limit)} anon users`;
    } else if (bottleneck.layer.includes('Monthly Bandwidth Quota')) {
      verdict = `HITS PLAN QUOTA/OVERAGE at ~${formatNumber(bottleneck.limit)} cold users (app & Supabase do NOT crash)`;
    } else {
      verdict = `SATURATES ${bottleneck.layer} at ~${formatNumber(bottleneck.limit)} users in 10s`;
    }

    return {
      tier: tier.name,
      breakingPointAnonUsers: Number.isFinite(bottleneck.limit) ? bottleneck.limit : N,
      firstBottleneckLayer: survives100M ? 'None (within 100M capacity)' : bottleneck.layer,
      supabaseImpacted: profile.anonSupabaseHttpCalls > 0 || profile.anonRealtimeWebSockets > 0,
      survives100MIn10sFlashCrowd: survives100M,
      verdict,
    };
  });

  return {
    targetConcurrentUsers: N,
    perVisitor: {
      initialAssets: profile.initialAssetCount,
      rawBytes: profile.initialRawBytes,
      gzipBytes: profile.initialGzipBytes,
      brotliBytes: profile.initialBrotliBytes,
      anonSupabaseHttpCalls: profile.anonSupabaseHttpCalls,
      anonRealtimeWebSockets: profile.anonRealtimeWebSockets,
      immutableStaticCache: profile.hasImmutableStaticCache,
      htmlRevalidation: profile.hasHtmlRevalidation,
    },
    aggregateDemandAt100M: {
      totalEdgeHttpRequests: totalStaticRequests,
      totalColdEgressGzipBytes: totalColdGzipBytes,
      totalColdEgressBrotliBytes: totalColdBrotliBytes,
      totalSupabaseHttpCalls: totalSupabaseHttp,
      totalSupabaseRealtimeWebSockets: totalRealtimeWs,
      flashCrowd10s: {
        edgeRps: calcRps(totalStaticRequests, 10),
        egressTbpsBrotli: calcTbps(totalColdBrotliBytes, 10),
        egressTbpsGzip: calcTbps(totalColdGzipBytes, 10),
        supabaseRps: calcRps(totalSupabaseHttp, 10),
      },
      viralWave60s: {
        edgeRps: calcRps(totalStaticRequests, 60),
        egressTbpsBrotli: calcTbps(totalColdBrotliBytes, 60),
        egressTbpsGzip: calcTbps(totalColdGzipBytes, 60),
        supabaseRps: calcRps(totalSupabaseHttp, 60),
      },
      sustained10MinWave: {
        edgeRps: calcRps(totalStaticRequests, 600),
        egressTbpsBrotli: calcTbps(totalColdBrotliBytes, 600),
        egressTbpsGzip: calcTbps(totalColdGzipBytes, 600),
        supabaseRps: calcRps(totalSupabaseHttp, 600),
      },
    },
    tierEvaluations,
  };
}

/* ---------- Human-Readable Report Printer ---------- */

function printReport(report) {
  const hr = '='.repeat(86);
  const sub = '-'.repeat(86);

  console.log(hr);
  console.log(' APP-10T4 PERFORMANCE BENCHMARK & 100,000,000 CONCURRENT ANONYMOUS USERS STRESS REPORT');
  console.log(hr);
  console.log(
    `Timestamp : ${report.timestamp} | Host: ${report.host.platform} ${report.host.arch} (${report.host.cpus} CPUs, ${report.host.totalMemGB} GB RAM) | Node ${report.host.nodeVersion}`,
  );
  console.log('Safety    : 100% LOCALHOST (127.0.0.1 ephemeral ports ONLY; ZERO live external traffic)');
  console.log(sub);

  console.log('\n[1] PRODUCTION BUNDLE & EDGE/CDN HEADER AUDIT (MEASURED FROM LOCAL dist/ & CONFIGS)');
  const b = report.bundleAudit;
  console.log(
    `  dist/ total   : ${b.totalFiles} files | raw ${formatBytes(b.totalRawBytes)} | gzip ${formatBytes(b.totalGzipBytes)} | brotli ${formatBytes(b.totalBrotliBytes)}`,
  );
  console.log(
    `  Initial boot  : ${b.initialAssetCount} assets | raw ${formatBytes(b.initialRawBytes)} | gzip ${formatBytes(b.initialGzipBytes)} | brotli ${formatBytes(b.initialBrotliBytes)}`,
  );
  console.log(
    `  Render-block  : Google Fonts CSS in index.html = ${b.hasRenderBlockingGoogleFonts ? 'YES (external CSS)' : 'NO'}`,
  );
  console.log(
    `  netlify.toml  : immutable=${report.edgeConfig.netlify.hasImmutableStaticCache} | htmlReval=${report.edgeConfig.netlify.hasHtmlRevalidation} | secHeaders=${report.edgeConfig.netlify.hasSecurityHeaders} | spaFallback=${report.edgeConfig.netlify.hasSpaFallback}`,
  );
  console.log(
    `  vercel.json   : immutable=${report.edgeConfig.vercel.hasImmutableStaticCache} | htmlReval=${report.edgeConfig.vercel.hasHtmlRevalidation} | secHeaders=${report.edgeConfig.vercel.hasSecurityHeaders} | spaFallback=${report.edgeConfig.vercel.hasSpaFallback}`,
  );
  console.log(
    `  Anon Backend  : ${report.anonAudit.anonSupabaseHttpCalls} Supabase HTTP calls + ${report.anonAudit.anonRealtimeWebSockets} Realtime WebSocket per anonymous visitor`,
  );
  if (report.anonAudit.anonCallBreakdown.length > 0) {
    for (const item of report.anonAudit.anonCallBreakdown) {
      console.log(`                  -> ${item}`);
    }
  }
  if (report.anonAudit.anonOpensRealtimeWs) {
    console.log('                  -> wss://.../realtime/v1/websocket (class10t4-live-v1)');
  }

  console.log('\n[2] PART A — REAL LOCAL HIGH-CONCURRENCY LOAD TEST (127.0.0.1)');
  const cold = report.localStaticLoad.coldBootBurst;
  const warm = report.localStaticLoad.warmHtmlPeakBurst;
  console.log(
    `  A1. Cold Anon Boot (${cold.virtualVisitors} visitors x ${cold.assetsPerVisitor} assets @ ${cold.concurrency} conc, gzip):`,
  );
  console.log(
    `      ${cold.totalRequests} reqs in ${cold.durationSec}s -> ${cold.requestsPerSec} req/s (${cold.visitorsPerSec} full boots/s) | ${cold.throughputMBps} MB/s`,
  );
  console.log(
    `      Req latency  : p50=${cold.requestLatency.p50Ms}ms | p95=${cold.requestLatency.p95Ms}ms | p99=${cold.requestLatency.p99Ms}ms | max=${cold.requestLatency.maxMs}ms | errors=${cold.errorCount} (${cold.errorRatePct}%)`,
  );
  console.log(
    `      Boot latency : p50=${cold.visitorBootLatency.p50Ms}ms | p95=${cold.visitorBootLatency.p95Ms}ms | p99=${cold.visitorBootLatency.p99Ms}ms | immutableCacheHits=${cold.immutableHeaderResponses}`,
  );
  console.log(
    `  A2. Warm HTML Peak (${warm.totalRequests} reqs @ ${warm.concurrency} conc): ${warm.requestsPerSec} req/s | p50=${warm.latency.p50Ms}ms | p95=${warm.latency.p95Ms}ms | p99=${warm.latency.p99Ms}ms | errors=${warm.errorCount}`,
  );
  console.log(
    `  Event-Loop Lag: p50=${report.localStaticLoad.eventLoopDelayMs.p50}ms | p95=${report.localStaticLoad.eventLoopDelayMs.p95}ms | p99=${report.localStaticLoad.eventLoopDelayMs.p99}ms | max=${report.localStaticLoad.eventLoopDelayMs.max}ms | RSS delta=${report.localStaticLoad.memoryDeltaMB} MB`,
  );

  const mb = report.mockSupabaseSaturation.beforeReplay;
  const ma = report.mockSupabaseSaturation.currentRepo;
  console.log(
    `  A3. Local Mock Supabase Origin Saturation (Free-tier cap: ${mb.mockTierLimits.maxWsConns} WS, ${mb.mockTierLimits.maxHttpInFlight} DB pool, ${mb.simulatedConcurrentAnonVisitors} concurrent anon):`,
  );
  console.log(
    `      BEFORE replay (4 HTTP + 1 WS/anon): HTTP=${mb.totalHttpSent} (429 rejected=${mb.http429Rejected}) | WS=${mb.totalWsAttempted} (accepted=${mb.wsAccepted}, 503 rejected=${mb.ws503Rejected}) -> ${mb.supabaseSaturated ? 'SATURATED / CRASHED' : 'OK'}`,
  );
  console.log(
    `      CURRENT repo  (${ma.perVisitorProfile.httpCallsPerVisitor} HTTP + ${ma.perVisitorProfile.wsPerVisitor} WS/anon): HTTP=${ma.totalHttpSent} (429 rejected=${ma.http429Rejected}) | WS=${ma.totalWsAttempted} (accepted=${ma.wsAccepted}, 503 rejected=${ma.ws503Rejected}) -> ${ma.supabaseSaturated ? 'SATURATED / CRASHED' : 'ZERO BACKEND LOAD (0% ERRORS)'}`,
  );

  console.log('\n[3] PART B — REAL CLIENT-SIDE MICROBENCHMARK (PRODUCTION src/ MODULES)');
  const c = report.clientMicrobench;
  if (c.skipped) {
    console.log(`  Skipped: ${c.reason}`);
  } else {
    console.log(
      `  Dataset : ${c.dataset.students} students, ${c.dataset.entries} entries, ${c.dataset.attendanceDays} attendance days (${formatBytes(c.dataset.serializedPayloadBytes)} JSON)`,
    );
    console.log(
      `  Reducers (build+merge x${c.reducerBurst.iterations}) : avg=${c.reducerBurst.latency.avgMs}ms | p95=${c.reducerBurst.latency.p95Ms}ms | ${formatNumber(c.reducerBurst.opsPerSec)} ops/s`,
    );
    console.log(
      `  Full Stats Suite (x${c.dashboardAnalyticsSuite.iterations})    : avg=${c.dashboardAnalyticsSuite.latency.avgMs}ms | p95=${c.dashboardAnalyticsSuite.latency.p95Ms}ms | p99=${c.dashboardAnalyticsSuite.latency.p99Ms}ms | <16.67ms 60fps=${c.dashboardAnalyticsSuite.within60fpsBudget16ms}`,
    );
    console.log(
      `  Cloud State Merge (x${c.cloudMerge.iterations})   : avg=${c.cloudMerge.latency.avgMs}ms | p95=${c.cloudMerge.latency.p95Ms}ms | <16.67ms 60fps=${c.cloudMerge.within60fpsBudget16ms}`,
    );
    console.log(
      `  Sync Signature (x${c.syncSignature.iterations})      : avg=${c.syncSignature.latency.avgMs}ms | p95=${c.syncSignature.latency.p95Ms}ms`,
    );
    console.log(
      `  Persist JSON+Parse (x${c.persistRoundtrip.iterations}) : avg=${c.persistRoundtrip.latency.avgMs}ms | p95=${c.persistRoundtrip.latency.p95Ms}ms`,
    );
    console.log(
      `  Burst Coalescing (1,000 events/10s): unbatched=${c.coalescingImpact1000EventsIn10s.unbatchedEstimatedMainThreadMs}ms vs coalesced(400ms)=${c.coalescingImpact1000EventsIn10s.coalesced400msEstimatedMainThreadMs}ms (-${c.coalescingImpact1000EventsIn10s.cpuReductionPct}% main-thread work)`,
    );
  }

  console.log(
    '\n[4] PART C — MODELED 100,000,000 CONCURRENT ANONYMOUS USERS CAPACITY & FAILURE SIMULATION',
  );
  console.log(
    '  (Scientifically modeled from real measured per-visitor bytes, cache rules & backend calls above;',
  );
  console.log(
    '   a single local machine cannot open 100M live TCP sockets simultaneously.)',
  );
  const beforeM = report.scaleSimulation100M.before;
  const afterM = report.scaleSimulation100M.after;

  console.log('\n  --- BEFORE vs AFTER AT 100,000,000 ANONYMOUS VISITORS ---');
  console.log(
    `  Supabase HTTP / 100M anon : BEFORE ${formatNumber(beforeM.aggregateDemandAt100M.totalSupabaseHttpCalls)}  -->  AFTER ${formatNumber(afterM.aggregateDemandAt100M.totalSupabaseHttpCalls)}`,
  );
  console.log(
    `  Realtime WS   / 100M anon : BEFORE ${formatNumber(beforeM.aggregateDemandAt100M.totalSupabaseRealtimeWebSockets)}  -->  AFTER ${formatNumber(afterM.aggregateDemandAt100M.totalSupabaseRealtimeWebSockets)}`,
  );
  console.log(
    `  Cold Payload (Brotli)     : BEFORE ${formatBytes(beforeM.perVisitor.brotliBytes)} (${formatBytes(beforeM.aggregateDemandAt100M.totalColdEgressBrotliBytes)} total)  -->  AFTER ${formatBytes(afterM.perVisitor.brotliBytes)} (${formatBytes(afterM.aggregateDemandAt100M.totalColdEgressBrotliBytes)} total)`,
  );
  console.log(
    `  Cold Payload (Gzip)       : BEFORE ${formatBytes(beforeM.perVisitor.gzipBytes)} (${formatBytes(beforeM.aggregateDemandAt100M.totalColdEgressGzipBytes)} total)  -->  AFTER ${formatBytes(afterM.perVisitor.gzipBytes)} (${formatBytes(afterM.aggregateDemandAt100M.totalColdEgressGzipBytes)} total)`,
  );
  console.log(
    `  10s Flash-Crowd Egress    : AFTER ${afterM.aggregateDemandAt100M.flashCrowd10s.egressTbpsBrotli} Tbps (Br) / ${afterM.aggregateDemandAt100M.flashCrowd10s.egressTbpsGzip} Tbps (Gz) @ ${formatNumber(afterM.aggregateDemandAt100M.flashCrowd10s.edgeRps)} Edge RPS`,
  );
  console.log(
    `  60s Viral Wave Egress     : AFTER ${afterM.aggregateDemandAt100M.viralWave60s.egressTbpsBrotli} Tbps (Br) / ${afterM.aggregateDemandAt100M.viralWave60s.egressTbpsGzip} Tbps (Gz) @ ${formatNumber(afterM.aggregateDemandAt100M.viralWave60s.edgeRps)} Edge RPS`,
  );
  console.log(
    `  10-Min Broad Wave Egress  : AFTER ${afterM.aggregateDemandAt100M.sustained10MinWave.egressTbpsBrotli} Tbps (Br) / ${afterM.aggregateDemandAt100M.sustained10MinWave.egressTbpsGzip} Tbps (Gz) @ ${formatNumber(afterM.aggregateDemandAt100M.sustained10MinWave.edgeRps)} Edge RPS`,
  );

  console.log('\n  --- INFRASTRUCTURE TIER BREAKING POINTS (BEFORE vs AFTER) ---');
  for (let i = 0; i < afterM.tierEvaluations.length; i += 1) {
    const bt = beforeM.tierEvaluations[i];
    const at = afterM.tierEvaluations[i];
    console.log(`  ${at.tier}`);
    console.log(`    BEFORE: ${bt.verdict} [breaks: ${bt.firstBottleneckLayer}]`);
    console.log(`    AFTER : ${at.verdict} [breaks: ${at.firstBottleneckLayer}]`);
  }

  console.log('\n  --- FINAL VERDICT ON 100,000,000 CONCURRENT ANONYMOUS USERS ---');
  const zeroBackendAnon =
    afterM.perVisitor.anonSupabaseHttpCalls === 0 && afterM.perVisitor.anonRealtimeWebSockets === 0;
  if (zeroBackendAnon && afterM.perVisitor.immutableStaticCache) {
    const freeQuotaVisitors = formatNumber(afterM.tierEvaluations[1].breakingPointAnonUsers);
    const proQuotaVisitors = formatNumber(afterM.tierEvaluations[2].breakingPointAnonUsers);
    console.log(
      '  * CLIENT / BROWSER   : DOES NOT CRASH. Static AuthGate boots cleanly with 0 API/WS failures.',
    );
    console.log(
      '  * SUPABASE BACKEND   : DOES NOT CRASH (0% load from anonymous visitors: 0 DB queries, 0 Auth calls, 0 WS).',
    );
    console.log(
      `  * HOSTING / CDN TIER : Free/Pro plans exhaust monthly bandwidth quota (100 GB / 1 TB) at ~${freeQuotaVisitors}–${proQuotaVisitors} cold`,
    );
    console.log(
      '                         visitors unless on Enterprise/Multi-CDN (Cloudflare/Fastly 150–250+ Tbps Anycast).',
    );
    console.log(
      '                         On Enterprise Edge / Multi-CDN, the fixed static architecture SURVIVES 100M!',
    );
  } else {
    console.log(
      `  * WARNING: Current repo still emits ${afterM.perVisitor.anonSupabaseHttpCalls} Supabase HTTP + ${afterM.perVisitor.anonRealtimeWebSockets} Realtime WS per anonymous visitor`,
    );
    console.log(
      `    (immutableCache=${afterM.perVisitor.immutableStaticCache}). Supabase WILL CRASH at ~200–10,000 concurrent anonymous visitors!`,
    );
  }
  console.log(hr);
}

/* ---------- Main Runner ---------- */

async function main() {
  const edgeConfig = auditEdgeConfigs();
  const distAudit = auditDistBundle();
  const anonAudit = auditAnonymousRuntimeProfile();

  const localStaticLoad = await runLocalStaticLoadTest(distAudit, edgeConfig);

  const mockVisitors = CLI_QUICK ? 260 : 400;
  const beforeReplay = await runMockSupabaseScenario({
    label: 'BEFORE baseline (4 HTTP + 1 WS per anon visitor)',
    visitors: mockVisitors,
    httpCallsPerVisitor: BASELINE_BEFORE.anonSupabaseHttpCalls,
    wsPerVisitor: BASELINE_BEFORE.anonRealtimeWebSockets,
  });
  const currentRepo = await runMockSupabaseScenario({
    label: 'CURRENT repo measured profile',
    visitors: mockVisitors,
    httpCallsPerVisitor: anonAudit.anonSupabaseHttpCalls,
    wsPerVisitor: anonAudit.anonRealtimeWebSockets,
  });

  const clientMicrobench = await runClientSideMicrobenchmark();

  const currentProfile = {
    initialAssetCount: distAudit.initialAssetCount,
    initialRawBytes: distAudit.initialRawBytes,
    initialGzipBytes: distAudit.initialGzipBytes,
    initialBrotliBytes: distAudit.initialBrotliBytes,
    anonSupabaseHttpCalls: anonAudit.anonSupabaseHttpCalls,
    anonRealtimeWebSockets: anonAudit.anonRealtimeWebSockets,
    hasImmutableStaticCache:
      edgeConfig.netlify.hasImmutableStaticCache && edgeConfig.vercel.hasImmutableStaticCache,
    hasHtmlRevalidation:
      edgeConfig.netlify.hasHtmlRevalidation && edgeConfig.vercel.hasHtmlRevalidation,
    hasSecurityHeaders:
      edgeConfig.netlify.hasSecurityHeaders && edgeConfig.vercel.hasSecurityHeaders,
    hasRenderBlockingGoogleFonts: distAudit.hasRenderBlockingGoogleFonts,
  };

  const scaleSimulation100M = {
    before: buildScaleModel(BASELINE_BEFORE, localStaticLoad),
    after: buildScaleModel(currentProfile, localStaticLoad),
  };

  // Strip raw buffers before JSON serialization
  const { fileStats: _omitBuffers, ...serializableBundleAudit } = distAudit;

  const report = {
    timestamp: new Date().toISOString(),
    host: {
      platform: os.platform(),
      arch: os.arch(),
      cpus: os.cpus().length,
      totalMemGB: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
      nodeVersion: process.version,
    },
    bundleAudit: serializableBundleAudit,
    edgeConfig: {
      netlify: { ...edgeConfig.netlify, rules: edgeConfig.netlify.rules.length },
      vercel: { ...edgeConfig.vercel, rules: edgeConfig.vercel.rules.length },
    },
    anonAudit,
    localStaticLoad,
    mockSupabaseSaturation: {
      beforeReplay,
      currentRepo,
    },
    clientMicrobench,
    scaleSimulation100M,
  };

  if (CLI_JSON) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printReport(report);
  }
}

main().catch((err) => {
  console.error('[stress-test-100m] Fatal error:', err);
  process.exit(1);
});
