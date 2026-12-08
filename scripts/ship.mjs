#!/usr/bin/env node
/**
 * 1-Command Terminal Deployer for `app-10t4` (Shield v3 FORTRESS).
 *
 * Pushes straight through to:
 *   1. Shield v3 Secret Leak Guard (.env.local + client source scan)
 *   2. Parallel Quality Checks (TypeScript + Core Tests + Perf Resilience Tests)
 *   3. GitHub Sync (git add -A -> staged secret guard -> smart commit -> git push)
 *   4. Supabase Backend (changed/--sql SQL migrations + 4 Edge Functions in parallel)
 *   5. Clean Web Export (dist/) + Leak & CSP _headers Audit
 *   6. Cloudflare Workers Deploy (wrangler whoami/login + wrangler deploy)
 *   7. Live Production Smoke Verification (Cloudflare 200+CSP + Supabase security-trap CORS)
 *
 * Pure Node.js built-ins only — zero external dependencies, OS-safe on Windows
 * with spaces and Unicode directory paths (e.g. `d:\Quản Lý lớp 10T4\app-10t4`).
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PROJECT_ROOT = path.resolve(__dirname, '..');
export const DEFAULT_CF_URL = 'https://app-10t4.vuminhquan2011ct.workers.dev';
export const CLOUDFLARE_LIVE_URL = DEFAULT_CF_URL;
export const EXPECTED_CF_ACCOUNT_SUBDOMAIN = 'vuminhquan2011ct.workers.dev';

export const SUPABASE_FUNCTIONS = [
  { name: 'pro-vault-verify', noVerifyJwt: true },
  { name: 'auth-gateway', noVerifyJwt: true },
  { name: 'security-trap', noVerifyJwt: true },
  { name: 'drive-proxy', noVerifyJwt: false },
];

export const DEFAULT_SCAN_ROOTS = [
  'src',
  'public',
  'vercel.json',
  'netlify.toml',
  'driveUpload.js',
  'app.json',
];

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.ico',
  '.bmp',
  '.avif',
  '.ttf',
  '.otf',
  '.woff',
  '.woff2',
  '.mp3',
  '.mp4',
  '.wav',
  '.ogg',
  '.webm',
  '.zip',
  '.gz',
  '.tar',
  '.7z',
  '.pdf',
  '.exe',
  '.dll',
  '.bin',
]);

// Split forbidden signatures so this script never false-matches itself.
export const FORBIDDEN_SECRET_SIGNATURES = [
  'K8T4_SUPER_' + 'SECRET_KEY_2026',
  'AKfycbx1T-' + 'yrqcdAbeWJoIT',
  'AKfycbxwqpfM_' + 'BWdKheni_xKtiuH',
];

const GAS_URL_REGEX = new RegExp(
  'script\\.google\\.com/macros/s/' + 'AKfy' + 'cb[A-Za-z0-9_-]{10,}/exec',
  'i',
);

const HARDCODED_DRIVE_ENV_REGEX = new RegExp(
  'EXPO_PUBLIC_' + 'DRIVE_API_(?:KEY|URL)\\s*[:=]\\s*[\'"`][^\'"`\\s]{6,}[\'"`]',
);

const ANSI_ESCAPE_REGEX = new RegExp(String.fromCharCode(27) + '\\[[0-9;]*m', 'g');

/* ---------- ANSI & Visual Helpers ---------- */

export function supportsColor(env = process.env, isTTY = Boolean(process.stdout.isTTY)) {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return false;
  if (env.FORCE_COLOR === '0') return false;
  if (env.FORCE_COLOR === '1' || env.FORCE_COLOR === 'true') return true;
  return Boolean(isTTY);
}

function createPalette(enabled) {
  const esc = String.fromCharCode(27);
  const wrap = (code) => (text) => (enabled ? `${esc}[${code}m${text}${esc}[0m` : String(text));
  return {
    bold: wrap('1'),
    dim: wrap('2'),
    red: wrap('31'),
    green: wrap('32'),
    yellow: wrap('33'),
    blue: wrap('34'),
    magenta: wrap('35'),
    cyan: wrap('36'),
    white: wrap('37'),
    brightCyan: wrap('96'),
    brightGreen: wrap('92'),
    gray: wrap('90'),
  };
}

export function stripAnsi(text) {
  return String(text ?? '').replace(ANSI_ESCAPE_REGEX, '');
}

export function formatDuration(ms) {
  const safeMs = Number.isFinite(ms) && ms >= 0 ? ms : 0;
  if (safeMs >= 60_000) {
    const minutes = Math.floor(safeMs / 60_000);
    const seconds = ((safeMs % 60_000) / 1000).toFixed(1);
    return `${minutes}m ${seconds}s`;
  }
  return `${(safeMs / 1000).toFixed(1)}s`;
}

function fitVisible(text, maxWidth) {
  const plain = stripAnsi(text);
  if (plain.length <= maxWidth) return text;
  if (maxWidth <= 1) return plain.slice(0, Math.max(0, maxWidth));
  return `${plain.slice(0, maxWidth - 1)}…`;
}

function padRightVisible(text, width) {
  const fitted = fitVisible(text, width);
  const pad = Math.max(0, width - stripAnsi(fitted).length);
  return `${fitted}${' '.repeat(pad)}`;
}

function padLeftVisible(text, width) {
  const fitted = fitVisible(text, width);
  const pad = Math.max(0, width - stripAnsi(fitted).length);
  return `${' '.repeat(pad)}${fitted}`;
}

export function renderBox(lines, { width = 74, borderColor = (s) => s } = {}) {
  const innerWidth = Math.max(24, width - 2);
  const top = borderColor(`╭${'─'.repeat(innerWidth)}╮`);
  const mid = borderColor(`├${'─'.repeat(innerWidth)}┤`);
  const bottom = borderColor(`╰${'─'.repeat(innerWidth)}╯`);
  const out = [top];

  for (const item of lines) {
    if (item === '---') {
      out.push(mid);
      continue;
    }
    const content = ` ${padRightVisible(item, innerWidth - 2)} `;
    out.push(`${borderColor('│')}${content}${borderColor('│')}`);
  }
  out.push(bottom);
  return out.join('\n');
}

export function extractErrorExcerpt(stdout = '', stderr = '', maxLines = 18) {
  const raw = [stderr, stdout]
    .map((s) => stripAnsi(String(s ?? '')).replace(/\r\n/g, '\n'))
    .filter((s) => s.trim().length > 0)
    .join('\n');

  const lines = raw
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0);

  if (lines.length === 0) return '(không có nội dung chi tiết từ tiến trình con)';
  const tail = lines.slice(-maxLines);
  const joined = tail.join('\n');
  if (joined.length <= 1800) return joined;
  return `…\n${joined.slice(-1800)}`;
}

/* ---------- CLI Argument Parser ---------- */

export function parseCliArgs(argv = []) {
  const opts = {
    fast: false,
    message: '',
    noGit: false,
    noSupabase: false,
    noCloudflare: false,
    viaGithub: false,
    skipChecks: false,
    noVerify: false,
    dryRun: false,
    pause: false,
    help: false,
    sqlFiles: [],
    unknownFlags: [],
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i] ?? '');
    if (!arg || arg === '--') continue;

    if (arg === '--fast' || arg === '-f') {
      opts.fast = true;
    } else if (arg === '--no-git') {
      opts.noGit = true;
    } else if (arg === '--no-supabase') {
      opts.noSupabase = true;
    } else if (arg === '--no-cloudflare') {
      opts.noCloudflare = true;
    } else if (arg === '--via-github') {
      opts.viaGithub = true;
    } else if (arg === '--skip-checks') {
      opts.skipChecks = true;
    } else if (arg === '--no-verify') {
      opts.noVerify = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--pause') {
      opts.pause = true;
    } else if (arg === '--no-pause') {
      opts.pause = false;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '-m' || arg === '--message') {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('-')) {
        throw new Error(`Thiếu nội dung commit sau cờ ${arg}. Ví dụ: -m "sua giao dien lich"`);
      }
      opts.message = next.trim();
      i += 1;
    } else if (arg.startsWith('--message=') || arg.startsWith('-m=')) {
      const eqIdx = arg.indexOf('=');
      const val = arg.slice(eqIdx + 1).trim();
      if (!val) {
        throw new Error(`Thiếu nội dung commit trong cờ ${arg}.`);
      }
      opts.message = val;
    } else if (arg === '--sql') {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('-')) {
        throw new Error('Thiếu đường dẫn file .sql sau cờ --sql.');
      }
      opts.sqlFiles.push(next.trim());
      i += 1;
    } else if (arg.startsWith('--sql=')) {
      const val = arg.slice('--sql='.length).trim();
      if (!val) {
        throw new Error('Thiếu đường dẫn file .sql trong cờ --sql=.');
      }
      opts.sqlFiles.push(val);
    } else {
      opts.unknownFlags.push(arg);
    }
  }

  return opts;
}

/* ---------- Shield v3 Guard: Env & Secret Leak Detection ---------- */

export function parseEnvFile(content) {
  const vars = {};
  const lines = String(content ?? '').split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;

    const key = trimmed.slice(0, eqIdx).trim();
    let value = trimmed.slice(eqIdx + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    vars[key] = value;
  }

  return vars;
}

export function auditEnvLocalContent(content, { requireServerSecurityMode = true, processEnv = {} } = {}) {
  const vars = parseEnvFile(content);
  const errors = [];
  const warnings = [];

  const forbiddenDriveKey = 'EXPO_PUBLIC_' + 'DRIVE_API_KEY';
  const forbiddenDriveUrl = 'EXPO_PUBLIC_' + 'DRIVE_API_URL';

  if (vars[forbiddenDriveKey] && vars[forbiddenDriveKey].trim().length > 0) {
    errors.push(`PHÁT HIỆN ${forbiddenDriveKey} trong .env.local! Phải xóa ngay (Shield v3).`);
  }
  if (vars[forbiddenDriveUrl] && vars[forbiddenDriveUrl].trim().length > 0) {
    errors.push(`PHÁT HIỆN ${forbiddenDriveUrl} trong .env.local! Phải xóa ngay (Shield v3).`);
  }
  if (processEnv[forbiddenDriveKey] && String(processEnv[forbiddenDriveKey]).trim().length > 0) {
    errors.push(`PHÁT HIỆN ${forbiddenDriveKey} trong biến môi trường shell!`);
  }
  if (processEnv[forbiddenDriveUrl] && String(processEnv[forbiddenDriveUrl]).trim().length > 0) {
    errors.push(`PHÁT HIỆN ${forbiddenDriveUrl} trong biến môi trường shell!`);
  }

  const securityMode = (vars.EXPO_PUBLIC_SERVER_SECURITY_MODE ?? '').trim();
  const serverSecurityMode = securityMode === '1';
  if (!serverSecurityMode) {
    const msg =
      '.env.local phải đặt EXPO_PUBLIC_SERVER_SECURITY_MODE=1 để bật Shield v3 FORTRESS (fail-closed).';
    if (requireServerSecurityMode) {
      errors.push(msg);
    } else {
      warnings.push(msg);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    serverSecurityMode,
    supabaseUrl: (vars.EXPO_PUBLIC_SUPABASE_URL || processEnv.EXPO_PUBLIC_SUPABASE_URL || '').trim(),
    supabaseAnonKey: (
      vars.EXPO_PUBLIC_SUPABASE_ANON_KEY ||
      processEnv.EXPO_PUBLIC_SUPABASE_ANON_KEY ||
      ''
    ).trim(),
  };
}

export function scanTextForSecrets(text, fileLabel = '') {
  const content = String(text ?? '');
  if (!content) return [];

  const hits = [];
  for (let idx = 0; idx < FORBIDDEN_SECRET_SIGNATURES.length; idx += 1) {
    const sig = FORBIDDEN_SECRET_SIGNATURES[idx];
    if (content.includes(sig)) {
      hits.push({
        file: fileLabel,
        rule: `forbidden_signature_${idx + 1}`,
        description: `Khớp chữ ký bí mật Drive bị cấm (#${idx + 1})`,
      });
    }
  }

  if (GAS_URL_REGEX.test(content)) {
    hits.push({
      file: fileLabel,
      rule: 'gas_exec_url',
      description: 'Phát hiện URL Google Apps Script (/macros/s/.../exec) trong mã client',
    });
  }

  if (HARDCODED_DRIVE_ENV_REGEX.test(content)) {
    hits.push({
      file: fileLabel,
      rule: 'hardcoded_drive_env',
      description: 'Phát hiện gán cứng biến khóa/URL Drive EXPO_PUBLIC_* trong mã nguồn',
    });
  }

  return hits;
}

function collectFilesRecursive(targetPath, out = []) {
  if (!fs.existsSync(targetPath)) return out;
  const stat = fs.statSync(targetPath);
  if (stat.isFile()) {
    out.push(targetPath);
    return out;
  }
  if (!stat.isDirectory()) return out;

  const entries = fs.readdirSync(targetPath, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const child = path.join(targetPath, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursive(child, out);
    } else if (entry.isFile()) {
      out.push(child);
    }
  }
  return out;
}

export function scanPathsForSecrets(rootDir = PROJECT_ROOT, relativeRoots = DEFAULT_SCAN_ROOTS) {
  const hits = [];
  let scannedFiles = 0;

  for (const rel of relativeRoots) {
    const full = path.join(rootDir, rel);
    if (!fs.existsSync(full)) continue;
    const files = collectFilesRecursive(full);
    for (const filePath of files) {
      const ext = path.extname(filePath).toLowerCase();
      if (BINARY_EXTENSIONS.has(ext)) continue;

      let raw = '';
      try {
        raw = fs.readFileSync(filePath, 'utf8');
      } catch {
        continue;
      }
      scannedFiles += 1;
      const relDisplay = path.relative(rootDir, filePath).replace(/\\/g, '/');
      const fileHits = scanTextForSecrets(raw, relDisplay);
      if (fileHits.length > 0) {
        hits.push(...fileHits);
      }
    }
  }

  return {
    ok: hits.length === 0,
    scannedFiles,
    hits,
  };
}

export function auditDistDirectory(distDir) {
  const errors = [];
  if (!fs.existsSync(distDir) || !fs.statSync(distDir).isDirectory()) {
    return {
      ok: false,
      jsFileCount: 0,
      leakHits: [],
      hasHeadersFile: false,
      hasCsp: false,
      errors: [`Thư mục build web không tồn tại: ${distDir}`],
    };
  }

  const allFiles = collectFilesRecursive(distDir);
  const jsFiles = allFiles.filter((f) => path.extname(f).toLowerCase() === '.js');
  const leakHits = [];

  for (const jf of jsFiles) {
    let raw = '';
    try {
      raw = fs.readFileSync(jf, 'utf8');
    } catch {
      continue;
    }
    const rel = path.relative(distDir, jf).replace(/\\/g, '/');
    const hits = scanTextForSecrets(raw, `dist/${rel}`);
    if (hits.length > 0) {
      leakHits.push(...hits);
    }
  }

  if (leakHits.length > 0) {
    errors.push(`PHÁT HIỆN ${leakHits.length} rò rỉ bí mật trong các file JS thuộc dist/!`);
  }

  const headersPath = path.join(distDir, '_headers');
  const hasHeadersFile = fs.existsSync(headersPath) && fs.statSync(headersPath).isFile();
  let hasCsp = false;
  if (!hasHeadersFile) {
    errors.push('Thiếu file dist/_headers (bắt buộc để áp dụng CSP & anti-AI headers trên Cloudflare).');
  } else {
    const headersText = fs.readFileSync(headersPath, 'utf8');
    hasCsp = /Content-Security-Policy\s*:/i.test(headersText);
    if (!hasCsp) {
      errors.push('File dist/_headers không chứa chỉ thị Content-Security-Policy!');
    }
  }

  return {
    ok: errors.length === 0,
    jsFileCount: jsFiles.length,
    leakHits,
    hasHeadersFile,
    hasCsp,
    errors,
  };
}

/* ---------- Git Staging Guard, Smart Commit & Migration Detection ---------- */

export function normalizeRepoPath(filePath) {
  let clean = String(filePath ?? '').trim();
  if (
    (clean.startsWith('"') && clean.endsWith('"') && clean.length >= 2) ||
    (clean.startsWith("'") && clean.endsWith("'") && clean.length >= 2)
  ) {
    clean = clean.slice(1, -1);
  }
  return clean.replace(/\\/g, '/').replace(/^\.\//, '');
}

export function parseGitStatusPorcelain(stdout) {
  const entries = [];
  const lines = String(stdout ?? '').split(/\r?\n/);

  for (const rawLine of lines) {
    if (!rawLine || rawLine.length < 4) continue;
    const status = rawLine.slice(0, 2);
    let pathPart = rawLine.slice(3).trim();

    if (pathPart.includes(' -> ')) {
      const parts = pathPart.split(' -> ');
      pathPart = parts[parts.length - 1].trim();
    }

    const normalized = normalizeRepoPath(pathPart);
    if (!normalized) continue;

    const isDeleted = status.includes('D');
    entries.push({ status, path: normalized, isDeleted });
  }

  return entries;
}

export function findForbiddenStagedFiles(stagedPaths) {
  const forbidden = [];
  for (const rawPath of stagedPaths) {
    const normalized = normalizeRepoPath(rawPath);
    if (!normalized) continue;

    const isEnvFile =
      /(^|\/)\.env(\.|$)/i.test(normalized) && !/(^|\/)\.env\.example$/i.test(normalized);
    const isPrivateKey =
      /\.(pem|key|jks|p12|pfx|keystore|mobileprovision)$/i.test(normalized) ||
      /(^|\/)(id_rsa|id_ed25519|id_ecdsa)(\.|$)/i.test(normalized);

    if (isEnvFile || isPrivateKey) {
      forbidden.push(normalized);
    }
  }
  return forbidden;
}

const AREA_PRIORITY = ['ui', 'core', 'backend', 'deploy', 'tests', 'docs', 'config'];

export function detectChangedAreas(filePaths) {
  const found = new Set();

  for (const raw of filePaths) {
    const p = normalizeRepoPath(raw).toLowerCase();
    if (!p) continue;

    if (
      p.startsWith('src/app/') ||
      p.startsWith('src/components/') ||
      p.startsWith('src/constants/') ||
      p.startsWith('public/') ||
      p.startsWith('assets/')
    ) {
      found.add('ui');
    } else if (
      p.startsWith('src/lib/') ||
      p.startsWith('src/hooks/') ||
      p.startsWith('src/types/') ||
      p.startsWith('src/context/') ||
      p.startsWith('src/store/') ||
      p.startsWith('src/')
    ) {
      found.add('core');
    } else if (p.startsWith('supabase/')) {
      found.add('backend');
    } else if (
      p.startsWith('scripts/') ||
      p.startsWith('.github/') ||
      p === 'wrangler.json' ||
      p === 'vercel.json' ||
      p === 'netlify.toml' ||
      p === 'cap-nhat-app.bat' ||
      p === 'package.json' ||
      p === 'package-lock.json' ||
      p === 'app.json'
    ) {
      found.add('deploy');
    } else if (p.startsWith('tests/')) {
      found.add('tests');
    } else if (p.endsWith('.md')) {
      found.add('docs');
    } else {
      found.add('config');
    }
  }

  return AREA_PRIORITY.filter((area) => found.has(area));
}

export function formatLocalTimestamp(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function generateSmartCommitMessage(filePaths, now = new Date()) {
  const uniquePaths = Array.from(
    new Set((filePaths ?? []).map(normalizeRepoPath).filter(Boolean)),
  );
  const stamp = formatLocalTimestamp(now);

  if (uniquePaths.length === 0) {
    return `update: cap nhat app-10t4 (${stamp})`;
  }

  const areas = detectChangedAreas(uniquePaths).slice(0, 3);
  const scope = areas.length > 0 ? `(${areas.join(',')})` : '';
  return `update${scope}: cap nhat ${uniquePaths.length} file (${stamp})`;
}

export function resolveSafeSqlPath(sqlArg, rootDir = PROJECT_ROOT) {
  const raw = String(sqlArg ?? '').trim();
  if (!raw || raw.includes('\0')) {
    throw new Error(`Đường dẫn SQL không hợp lệ: "${sqlArg}"`);
  }

  const resolvedRoot = path.resolve(rootDir);
  const absPath = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(resolvedRoot, raw);
  const relNative = path.relative(resolvedRoot, absPath);

  if (!relNative || relNative.startsWith('..') || path.isAbsolute(relNative)) {
    throw new Error(`File SQL phải nằm trong thư mục dự án: "${sqlArg}"`);
  }

  const relPosix = relNative.replace(/\\/g, '/');
  if (!relPosix.toLowerCase().endsWith('.sql')) {
    throw new Error(`File migration phải có đuôi .sql: "${relPosix}"`);
  }

  return { relPosix, absPath };
}

export function detectSupabaseChanges(
  changedPaths = [],
  { explicitSqlFiles = [], rootDir = PROJECT_ROOT, checkExists = true } = {},
) {
  const normalized = Array.from(
    new Set((changedPaths ?? []).map(normalizeRepoPath).filter(Boolean)),
  );

  const functionsChanged = normalized.some((p) => p.startsWith('supabase/functions/'));
  const gasChanged = normalized.some((p) => /(^|\/)google-apps-script-k8t4-drive\.gs$/i.test(p));

  const migrationSet = new Set();

  for (const p of normalized) {
    if (/^supabase\/migrations\/.+\.sql$/i.test(p)) {
      const abs = path.resolve(rootDir, p);
      if (!checkExists || fs.existsSync(abs)) {
        migrationSet.add(p);
      }
    }
  }

  for (const rawSql of explicitSqlFiles ?? []) {
    const { relPosix, absPath } = resolveSafeSqlPath(rawSql, rootDir);
    if (checkExists && !fs.existsSync(absPath)) {
      throw new Error(`Không tìm thấy file SQL đã chỉ định (--sql): ${relPosix}`);
    }
    migrationSet.add(relPosix);
  }

  const migrations = Array.from(migrationSet).sort((a, b) => a.localeCompare(b));

  return {
    functionsChanged,
    migrations,
    gasChanged,
  };
}

export function parseWranglerDeployOutput(output) {
  const clean = stripAnsi(String(output ?? ''));
  const urlMatch = clean.match(/https:\/\/[a-z0-9-]+\.[a-z0-9.-]*workers\.dev\b/i);
  const versionMatch = clean.match(/Current Version ID:\s*([0-9a-f-]+)/i);

  return {
    url: urlMatch ? urlMatch[0] : DEFAULT_CF_URL,
    versionId: versionMatch ? versionMatch[1] : null,
  };
}

export function checkCloudflareAccountUrl(deployedUrl, expectedUrl = DEFAULT_CF_URL) {
  const normalize = (raw) => String(raw ?? '').trim().replace(/\/+$/, '').toLowerCase();
  const actual = normalize(deployedUrl);
  const expected = normalize(expectedUrl);
  const expectedHost = expected.replace(/^https?:\/\//, '').split('/')[0];
  const actualHost = actual ? actual.replace(/^https?:\/\//, '').split('/')[0] : '';

  if (!actualHost) {
    return {
      ok: false,
      isMismatch: true,
      actualUrl: '',
      expectedUrl,
      actualHost: '',
      expectedHost,
      reason: `Không đọc được URL từ wrangler deploy (mong đợi ${expectedUrl}).`,
    };
  }

  const matchesProduction =
    actualHost === expectedHost ||
    actualHost === EXPECTED_CF_ACCOUNT_SUBDOMAIN ||
    actualHost.endsWith(`.${EXPECTED_CF_ACCOUNT_SUBDOMAIN}`);

  return {
    ok: matchesProduction,
    isMismatch: !matchesProduction,
    actualUrl: String(deployedUrl).trim().replace(/\/+$/, ''),
    expectedUrl,
    actualHost,
    expectedHost,
    reason: matchesProduction
      ? ''
      : `Wrangler cục bộ đang đăng nhập NHẦM tài khoản Cloudflare (${actualHost} != ${expectedHost})!`,
  };
}

export function formatWrongCloudflareAccountLines(deployedUrl, expectedUrl = DEFAULT_CF_URL, c) {
  const paint = c || createPalette(false);
  return [
    paint.bold(paint.red('!  CẢNH BÁO: WRANGLER ĐĂNG NHẬP NHẦM TÀI KHOẢN CLOUDFLARE!')),
    '---',
    `${paint.yellow('Đã deploy nhầm  :')} ${paint.red(deployedUrl || '(không rõ)')}`,
    `${paint.yellow('Production thật :')} ${paint.brightGreen(expectedUrl)}`,
    '---',
    paint.bold(paint.yellow('CÁCH SỬA NGAY (chọn 1 trong 2):')),
    `  1. Đổi tài khoản Wrangler cục bộ sang vuminhquan2011ct:`,
    `     ${paint.cyan('npx wrangler logout')} -> ${paint.cyan('npx wrangler login')}`,
    `  2. Hoặc dùng GitHub Actions tự deploy khi push main (khuyến nghị):`,
    `     ${paint.cyan('npm run up -- --via-github')} (hoặc git push origin main)`,
  ];
}

/* ---------- OS-Safe Process Spawning (Zero Shell Injection on Windows) ---------- */

function findNpmCliScript(toolName, env = process.env) {
  if (toolName === 'npm' && env.npm_execpath && env.npm_execpath.toLowerCase().endsWith('.js')) {
    if (fs.existsSync(env.npm_execpath)) return env.npm_execpath;
  }

  const candidateDirs = [path.dirname(process.execPath)];
  const pathEntries = String(env.PATH || env.Path || '')
    .split(path.delimiter)
    .filter(Boolean);
  for (const dir of pathEntries) {
    if (!candidateDirs.includes(dir)) candidateDirs.push(dir);
  }

  for (const dir of candidateDirs) {
    const cliPath = path.join(dir, 'node_modules', 'npm', 'bin', `${toolName}-cli.js`);
    if (fs.existsSync(cliPath)) return cliPath;
  }

  return null;
}

export function resolveCommandInvocation(command, args = [], platform = process.platform) {
  const safeArgs = args.map((a) => String(a));

  if (command === 'node') {
    return { bin: process.execPath, args: safeArgs, shell: false };
  }

  if (command === 'git') {
    return { bin: 'git', args: safeArgs, shell: false };
  }

  if (command === 'npm' || command === 'npx') {
    if (platform === 'win32') {
      const cliScript = findNpmCliScript(command);
      if (cliScript) {
        return { bin: process.execPath, args: [cliScript, ...safeArgs], shell: false };
      }
      // Fallback only if Node/npm layout lacks npm-cli.js; block shell metacharacters.
      const unsafe = safeArgs.find((a) => /[&|<>^%!\r\n]/.test(a));
      if (unsafe !== undefined) {
        throw new Error(`Tham số chứa ký tự không an toàn cho Windows shell fallback: ${unsafe}`);
      }
      return { bin: `${command}.cmd`, args: safeArgs, shell: true };
    }
    return { bin: command, args: safeArgs, shell: false };
  }

  return { bin: command, args: safeArgs, shell: false };
}

function runCommand(command, args = [], { cwd = PROJECT_ROOT, inheritStdio = false, stdinText } = {}) {
  const invocation = resolveCommandInvocation(command, args);
  const start = performance.now();

  const childEnv = { ...process.env };
  if (!inheritStdio && childEnv.CI === undefined) {
    childEnv.CI = '1';
  }

  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';

    const child = spawn(invocation.bin, invocation.args, {
      cwd,
      shell: invocation.shell,
      windowsHide: !inheritStdio,
      stdio: inheritStdio ? 'inherit' : ['pipe', 'pipe', 'pipe'],
      env: childEnv,
    });

    if (!inheritStdio && child.stdout) {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
      });
    }

    if (!inheritStdio && child.stderr) {
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });
    }

    if (!inheritStdio && child.stdin) {
      if (stdinText !== undefined) {
        child.stdin.write(stdinText, 'utf8');
      }
      child.stdin.end();
    }

    child.on('error', (err) => {
      resolve({
        ok: false,
        code: -1,
        stdout,
        stderr: `${stderr}\n${err.message}`.trim(),
        durationMs: performance.now() - start,
      });
    });

    child.on('close', (code) => {
      resolve({
        ok: code === 0,
        code: code ?? -1,
        stdout,
        stderr,
        durationMs: performance.now() - start,
      });
    });
  });
}

async function copyToWindowsClipboard(text) {
  if (process.platform !== 'win32') return false;
  const psScript =
    '[Console]::InputEncoding = [System.Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())';
  const res = await runCommand(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', psScript],
    { stdinText: text },
  );
  return res.ok;
}

/* ---------- Live Production Smoke Verification ---------- */

async function fetchWithRetry(url, init, { attempts = 2, delayMs = 1500 } = {}) {
  let lastError = null;
  let lastResponse = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(15_000),
      });
      lastResponse = response;
      if (response.ok || attempt === attempts) {
        return { ok: true, response };
      }
    } catch (err) {
      lastError = err;
    }

    if (attempt < attempts) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  if (lastResponse) return { ok: true, response: lastResponse };
  return { ok: false, error: lastError instanceof Error ? lastError.message : String(lastError) };
}

export async function runLiveSmokeVerification({
  cfUrl = DEFAULT_CF_URL,
  supabaseUrl = '',
  supabaseAnonKey = '',
  checkCloudflare = true,
  checkSupabase = true,
} = {}) {
  const tasks = [];
  const results = {
    ok: true,
    cloudflare: null,
    supabase: null,
    errors: [],
  };

  if (checkCloudflare) {
    tasks.push(
      (async () => {
        const start = performance.now();
        const target = `${cfUrl.replace(/\/+$/, '')}/`;
        const fetched = await fetchWithRetry(target, {
          method: 'GET',
          headers: { 'User-Agent': 'App10T4-DeploySmoke/1.0' },
        });
        const durationMs = performance.now() - start;

        if (!fetched.ok) {
          results.ok = false;
          results.cloudflare = { ok: false, status: 0, hasCsp: false, durationMs };
          results.errors.push(`Cloudflare không phản hồi (${target}): ${fetched.error}`);
          return;
        }

        const { response } = fetched;
        const csp = response.headers.get('content-security-policy') || '';
        const passed = response.status === 200 && csp.length > 0;
        results.cloudflare = {
          ok: passed,
          status: response.status,
          hasCsp: csp.length > 0,
          durationMs,
        };
        if (!passed) {
          results.ok = false;
          results.errors.push(
            `Cloudflare smoke thất bại: HTTP ${response.status}, CSP=${csp.length > 0 ? 'OK' : 'THIẾU'}`,
          );
        }
      })(),
    );
  }

  if (checkSupabase) {
    tasks.push(
      (async () => {
        const start = performance.now();
        const cleanBase = supabaseUrl.replace(/\/+$/, '');
        if (!cleanBase || !supabaseAnonKey) {
          results.supabase = {
            ok: false,
            skipped: true,
            reason: 'Thiếu EXPO_PUBLIC_SUPABASE_URL hoặc EXPO_PUBLIC_SUPABASE_ANON_KEY trong .env.local',
            durationMs: 0,
          };
          results.ok = false;
          results.errors.push(results.supabase.reason);
          return;
        }

        const origin = cfUrl.replace(/\/+$/, '');
        const trapUrl = `${cleanBase}/functions/v1/security-trap`;
        const fetched = await fetchWithRetry(trapUrl, {
          method: 'POST',
          headers: {
            apikey: supabaseAnonKey,
            Origin: origin,
            'Content-Type': 'application/json',
            'User-Agent': 'App10T4-DeploySmoke/1.0',
          },
          body: JSON.stringify({ action: 'check_status' }),
        });
        const durationMs = performance.now() - start;

        if (!fetched.ok) {
          results.ok = false;
          results.supabase = { ok: false, status: 0, corsMatched: false, banned: null, durationMs };
          results.errors.push(`Supabase security-trap không phản hồi: ${fetched.error}`);
          return;
        }

        const { response } = fetched;
        const acao = (response.headers.get('access-control-allow-origin') || '').trim();
        let payload = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }

        const corsMatched = acao === origin;
        const notBanned = Boolean(payload && payload.banned === false);
        const passed = response.status === 200 && corsMatched && notBanned;

        results.supabase = {
          ok: passed,
          status: response.status,
          corsOrigin: acao,
          corsMatched,
          banned: payload ? payload.banned : null,
          durationMs,
        };

        if (!passed) {
          results.ok = false;
          results.errors.push(
            `Supabase security-trap smoke thất bại: HTTP ${response.status}, CORS="${acao}" (cần "${origin}"), banned=${String(payload?.banned)}`,
          );
        }
      })(),
    );
  }

  await Promise.all(tasks);
  return results;
}

/* ---------- Help & Interactive Pause ---------- */

export function formatHelpText() {
  return [
    'CÁCH DÙNG — SHIP 10T4 (1-Command Auto-Deploy: GitHub + Supabase + Cloudflare)',
    `  Production URL: ${DEFAULT_CF_URL}`,
    '',
    '  npm run up                             Đẩy thẳng TẤT CẢ (GitHub + 4 Supabase Functions + SQL + Cloudflare + Verify)',
    '  npm run up -- --via-github             Push GitHub + Supabase, để GitHub Actions tự build & deploy Cloudflare',
    '  npm run up:fast                        Chế độ nhanh (bỏ qua 4 Edge Functions nếu supabase/functions/ không đổi)',
    '  npm run up -- -m "sua lich hoc"        Đẩy thẳng tất cả với ghi chú commit tùy chỉnh',
    '  npm run capnhat:cf                     Chỉ build web (dist/) & deploy lên Cloudflare',
    '  npm run deploy:supabase                Chỉ deploy Supabase (4 Edge Functions + SQL migration)',
    '  node scripts/ship.mjs --dry-run        Kiểm tra Shield v3 + Test song song, KHÔNG đẩy code thật',
    '',
    'CÁC CỜ HỖ TRỢ:',
    '  -m, --message "<ghi chú>"              Ghi chú commit tùy chỉnh (mặc định tự sinh thông minh theo vùng thay đổi)',
    '  --fast, -f                             Chế độ nhanh: chỉ deploy Supabase Edge Functions khi có thay đổi',
    '  --via-github                           Bỏ qua wrangler deploy cục bộ; để GitHub Actions tự deploy khi push main',
    '  --sql <đường_dẫn.sql>                  Chỉ định thêm file SQL migration chạy lên Supabase (có thể lặp lại)',
    '  --no-git                               Bỏ qua bước commit & push GitHub',
    '  --no-supabase                          Bỏ qua bước Supabase (SQL & 4 Edge Functions)',
    '  --no-cloudflare                        Bỏ qua bước build web (dist/) & deploy Cloudflare Workers',
    '  --skip-checks                          Bỏ qua bước kiểm tra song song TypeScript & Test',
    '  --no-verify                            Bỏ qua bước kiểm tra Live Production Smoke sau deploy',
    '  --dry-run                              Chỉ chạy Shield v3 Guard + Checks & xem trước kế hoạch (không đẩy)',
    '  --pause / --no-pause                   Dừng chờ nhấn Enter khi chạy qua 1-click .bat (tự tắt khi --dry-run/non-TTY)',
    '  -h, --help                             Hiển thị hướng dẫn này',
  ].join('\n');
}

async function maybePause(options) {
  if (!options.pause || options.dryRun) return;
  if (!process.stdin.isTTY || !process.stdout.isTTY) return;

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  await new Promise((resolve) => {
    rl.question('\nNhấn Enter để đóng cửa sổ...', () => {
      rl.close();
      resolve();
    });
  });
}

/* ---------- Main Orchestrator ---------- */

export async function runShip(argv = process.argv.slice(2)) {
  const totalStart = performance.now();
  const colorOn = supportsColor();
  const c = createPalette(colorOn);

  let options;
  try {
    options = parseCliArgs(argv);
  } catch (err) {
    console.error(c.red(`✗ Lỗi tham số: ${err.message}`));
    console.error(c.dim('  Chạy `node scripts/ship.mjs --help` để xem hướng dẫn.'));
    return 1;
  }

  if (options.help) {
    console.log(formatHelpText());
    return 0;
  }

  if (options.unknownFlags.length > 0) {
    console.error(c.red(`✗ Cờ không hợp lệ: ${options.unknownFlags.join(', ')}`));
    console.error(c.dim('  Chạy `node scripts/ship.mjs --help` để xem danh sách cờ hợp lệ.'));
    return 1;
  }

  const modeLabel = options.dryRun
    ? c.magenta('DRY-RUN (chỉ kiểm tra, KHÔNG đẩy code)')
    : options.viaGithub
      ? c.cyan('VIA-GITHUB (GitHub + Supabase -> GitHub Actions deploy CF)')
      : options.fast
        ? c.yellow('FAST (thông minh — bỏ qua Functions không đổi)')
        : c.brightGreen('FULL AUTO (đẩy thẳng GitHub + Supabase + Cloudflare)');

  console.log('');
  console.log(
    renderBox(
      [
        c.bold(c.brightCyan('◆  SHIP 10T4 — 1-COMMAND AUTO-DEPLOY (SHIELD v3 FORTRESS)')),
        c.dim('   GitHub (main)  ·  Supabase (4 Functions + SQL)  ·  Cloudflare'),
        '---',
        `${c.dim('Thư mục :')} ${PROJECT_ROOT}`,
        `${c.dim('Chế độ  :')} ${modeLabel}`,
      ],
      { width: 74, borderColor: c.cyan },
    ),
  );

  const stages = [
    { key: 'guard', label: '1. Shield v3 Guard', status: 'pending', detail: 'Chưa chạy', durationMs: 0 },
    { key: 'checks', label: '2. Quality Checks', status: 'pending', detail: 'Chưa chạy', durationMs: 0 },
    { key: 'github', label: '3. GitHub (main)', status: 'pending', detail: 'Chưa chạy', durationMs: 0 },
    { key: 'supabase', label: '4. Supabase Backend', status: 'pending', detail: 'Chưa chạy', durationMs: 0 },
    { key: 'build', label: '5. Web Build (dist/)', status: 'pending', detail: 'Chưa chạy', durationMs: 0 },
    { key: 'cloudflare', label: '6. Cloudflare Workers', status: 'pending', detail: 'Chưa chạy', durationMs: 0 },
    { key: 'verify', label: '7. Live Smoke Verify', status: 'pending', detail: 'Chưa chạy', durationMs: 0 },
  ];

  const setStage = (key, status, detail, durationMs) => {
    const st = stages.find((s) => s.key === key);
    if (!st) return;
    st.status = status;
    st.detail = detail;
    st.durationMs = durationMs;
  };

  const summaryMeta = {
    commitSha: '',
    commitMessage: '',
    supabaseFunctionsSummary: options.noSupabase ? 'Bỏ qua' : '0/4',
    sqlAppliedCount: 0,
    cloudflareUrl: DEFAULT_CF_URL,
    deployedCloudflareUrl: '',
    wrongCloudflareAccount: false,
    cloudflareVersionId: '',
    gasChanged: false,
    gasCopiedToClipboard: false,
  };

  const failAndSummarize = async (stageKey, stageStart, headline, excerpt = '') => {
    setStage(stageKey, 'fail', headline, performance.now() - stageStart);
    console.error(`\n  ${c.red('✗')} ${c.bold(c.red(headline))}`);
    if (excerpt) {
      console.error(c.gray('  ┌─ Chi tiết lỗi ──────────────────────────────────────────────'));
      for (const line of excerpt.split('\n')) {
        console.error(`  ${c.gray('│')} ${line}`);
      }
      console.error(c.gray('  └─────────────────────────────────────────────────────────────'));
    }

    const totalMs = performance.now() - totalStart;
    console.log('');
    console.log(
      renderBox(
        [
          c.bold(c.red('✗  CẬP NHẬT ĐÃ DỪNG LẠI ĐỂ BẢO VỆ HỆ THỐNG')),
          '---',
          ...stages.map((st) => formatStageRow(st, c)),
          '---',
          `${c.dim('Tổng thời gian :')} ${c.bold(formatDuration(totalMs))}`,
          `${c.dim('Bước lỗi       :')} ${c.red(headline)}`,
        ],
        { width: 74, borderColor: c.red },
      ),
    );
    await maybePause(options);
    return 1;
  };

  /* ==========================================================================
   * BƯỚC 1: SHIELD v3 SECRET LEAK GUARD
   * ========================================================================== */
  const s1Start = performance.now();
  console.log(`\n${c.bold(c.yellow('▸ [1/7]'))} ${c.bold('Shield v3 Secret Leak Guard')}`);

  const envLocalPath = path.join(PROJECT_ROOT, '.env.local');
  let envAudit = {
    ok: true,
    errors: [],
    warnings: [],
    serverSecurityMode: false,
    supabaseUrl: (process.env.EXPO_PUBLIC_SUPABASE_URL || '').trim(),
    supabaseAnonKey: (process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '').trim(),
  };

  if (fs.existsSync(envLocalPath)) {
    const envRaw = fs.readFileSync(envLocalPath, 'utf8');
    envAudit = auditEnvLocalContent(envRaw, {
      requireServerSecurityMode: true,
      processEnv: process.env,
    });
    if (!envAudit.ok) {
      return failAndSummarize('guard', s1Start, 'Chặn Shield v3: .env.local không đạt chuẩn bảo mật', envAudit.errors.join('\n'));
    }
    console.log(
      `  ${c.green('✓')} .env.local sạch khóa Drive & đã bật EXPO_PUBLIC_SERVER_SECURITY_MODE=1`,
    );
  } else {
    envAudit = auditEnvLocalContent('', {
      requireServerSecurityMode: false,
      processEnv: process.env,
    });
    if (!envAudit.ok) {
      return failAndSummarize('guard', s1Start, 'Chặn Shield v3: Biến môi trường chứa khóa Drive bị cấm', envAudit.errors.join('\n'));
    }
    console.log(`  ${c.yellow('!')} Không tìm thấy .env.local (dùng biến môi trường hệ thống)`);
  }

  const scanRes = scanPathsForSecrets(PROJECT_ROOT, DEFAULT_SCAN_ROOTS);
  if (!scanRes.ok) {
    const details = scanRes.hits.map((h) => `- ${h.file}: ${h.description} [${h.rule}]`).join('\n');
    return failAndSummarize(
      'guard',
      s1Start,
      `Phát hiện ${scanRes.hits.length} rò rỉ khóa/URL bí mật trong mã client`,
      details,
    );
  }

  const s1Duration = performance.now() - s1Start;
  console.log(
    `  ${c.green('✓')} Quét ${scanRes.scannedFiles} file nguồn client: 0 khóa bí mật / URL Apps Script (${c.dim(formatDuration(s1Duration))})`,
  );
  setStage('guard', 'ok', `Sạch 100% (${scanRes.scannedFiles} file)`, s1Duration);

  /* ==========================================================================
   * PHÂN TÍCH TRẠNG THÁI GIT & LẬP KẾ HOẠCH (READ-ONLY)
   * ========================================================================== */
  const [statusRes, aheadRes, shaRes] = await Promise.all([
    runCommand('git', ['-c', 'core.quotepath=false', 'status', '--porcelain', '-uall']),
    runCommand('git', ['rev-list', '--count', 'origin/main..HEAD']),
    runCommand('git', ['rev-parse', '--short', 'HEAD']),
  ]);

  if (!statusRes.ok) {
    return failAndSummarize(
      'github',
      performance.now(),
      'Không thể đọc trạng thái Git (kiểm tra git repo)',
      extractErrorExcerpt(statusRes.stdout, statusRes.stderr),
    );
  }

  const workingEntries = parseGitStatusPorcelain(statusRes.stdout);
  const workingPaths = workingEntries.map((e) => e.path);
  const activeWorkingPaths = workingEntries.filter((e) => !e.isDeleted).map((e) => e.path);
  const aheadCount = aheadRes.ok ? Number.parseInt(aheadRes.stdout.trim(), 10) || 0 : 0;
  summaryMeta.commitSha = shaRes.ok ? shaRes.stdout.trim() : '';

  let aheadPaths = [];
  if (aheadCount > 0) {
    const diffRes = await runCommand('git', [
      '-c',
      'core.quotepath=false',
      'diff',
      '--name-only',
      '--diff-filter=ACMR',
      'origin/main..HEAD',
    ]);
    if (diffRes.ok) {
      aheadPaths = diffRes.stdout
        .split(/\r?\n/)
        .map(normalizeRepoPath)
        .filter(Boolean);
    }
  }

  const allActiveChangedPaths = Array.from(new Set([...activeWorkingPaths, ...aheadPaths]));

  let supabaseChanges;
  try {
    supabaseChanges = detectSupabaseChanges(allActiveChangedPaths, {
      explicitSqlFiles: options.sqlFiles,
      rootDir: PROJECT_ROOT,
      checkExists: true,
    });
  } catch (err) {
    return failAndSummarize('supabase', performance.now(), err.message);
  }

  summaryMeta.gasChanged = supabaseChanges.gasChanged;
  const shouldDeployFunctions =
    !options.noSupabase && (!options.fast || supabaseChanges.functionsChanged);
  const migrationsToApply = options.noSupabase ? [] : supabaseChanges.migrations;

  console.log('');
  console.log(`  ${c.bold('Kế hoạch thực thi:')}`);
  console.log(
    `    ${c.dim('·')} GitHub (main)  : ${
      options.noGit
        ? c.dim('Bỏ qua (--no-git)')
        : workingPaths.length > 0
          ? c.cyan(`Commit ${workingPaths.length} file & push origin/main`)
          : aheadCount > 0
            ? c.cyan(`Push ${aheadCount} commit đang chờ lên origin/main`)
            : c.green('[ĐÃ ĐỒNG BỘ]')
    }`,
  );
  console.log(
    `    ${c.dim('·')} Supabase       : ${
      options.noSupabase
        ? c.dim('Bỏ qua (--no-supabase)')
        : `${
            shouldDeployFunctions
              ? c.cyan('4 Edge Functions (song song)')
              : c.dim('Bỏ qua Functions (--fast, không đổi)')
          }${
            migrationsToApply.length > 0
              ? ` + ${c.yellow(`${migrationsToApply.length} SQL migration`)}`
              : ''
          }`
    }`,
  );
  console.log(
    `    ${c.dim('·')} Cloudflare     : ${
      options.noCloudflare
        ? c.dim('Bỏ qua (--no-cloudflare)')
        : options.viaGithub
          ? c.cyan(`GitHub Actions auto-deploy -> ${DEFAULT_CF_URL}`)
          : c.cyan(`Build dist/ + Audit CSP + wrangler deploy -> ${DEFAULT_CF_URL}`)
    }`,
  );
  if (options.viaGithub && options.noGit) {
    console.log(
      `    ${c.yellow('!')} Lưu ý: đang bật cả --via-github và --no-git — GitHub Actions chỉ chạy khi có push lên main!`,
    );
  }
  console.log(
    `    ${c.dim('·')} Live Verify    : ${
      options.dryRun
        ? c.dim('Bỏ qua (--dry-run)')
        : options.noVerify
          ? c.dim('Bỏ qua (--no-verify)')
          : options.viaGithub
            ? c.cyan('Supabase security-trap CORS (CF smoke tự chạy trong GitHub Actions)')
            : c.cyan('Cloudflare HTTP 200/CSP + Supabase security-trap CORS')
    }`,
  );

  /* ==========================================================================
   * BƯỚC 2: PARALLEL QUALITY CHECKS (TS + CORE TESTS + PERF RESILIENCE)
   * ========================================================================== */
  const s2Start = performance.now();
  console.log(
    `\n${c.bold(c.yellow('▸ [2/7]'))} ${c.bold('Kiểm tra chất lượng song song (TypeScript + Core + Perf)')}`,
  );

  if (options.skipChecks) {
    console.log(`  ${c.dim('–')} Bỏ qua kiểm tra chất lượng (--skip-checks)`);
    setStage('checks', 'skip', 'Bỏ qua (--skip-checks)', performance.now() - s2Start);
  } else {
    const checkJobs = [
      { name: 'TypeScript (npx tsc --noEmit)', cmd: 'npx', args: ['tsc', '--noEmit'] },
      { name: 'Core & Shield v3 Tests (npm test)', cmd: 'npm', args: ['test'] },
      {
        name: 'Perf & Resilience Tests (tests/perf-resilience.test.mjs)',
        cmd: 'node',
        args: ['--test', 'tests/perf-resilience.test.mjs'],
      },
    ];

    const checkResults = await Promise.all(
      checkJobs.map(async (job) => {
        const res = await runCommand(job.cmd, job.args);
        const badge = res.ok ? c.green('✓') : c.red('✗');
        console.log(`  ${badge} ${job.name} (${c.dim(formatDuration(res.durationMs))})`);
        return { job, res };
      }),
    );

    const failedChecks = checkResults.filter((item) => !item.res.ok);
    const s2Duration = performance.now() - s2Start;

    if (failedChecks.length > 0) {
      const combinedExcerpt = failedChecks
        .map(
          ({ job, res }) =>
            `[${job.name} — exit ${res.code}]\n${extractErrorExcerpt(res.stdout, res.stderr, 12)}`,
        )
        .join('\n\n');
      return failAndSummarize(
        'checks',
        s2Start,
        `${failedChecks.length}/3 bước kiểm tra chất lượng thất bại`,
        combinedExcerpt,
      );
    }

    console.log(
      `  ${c.green('✓')} Tất cả 3/3 kiểm tra đạt 100% song song (${c.dim(formatDuration(s2Duration))})`,
    );
    setStage('checks', 'ok', '3/3 đạt (song song)', s2Duration);
  }

  /* ==========================================================================
   * BƯỚC 3: GITHUB SYNC (COMMIT THÔNG MINH & PUSH)
   * ========================================================================== */
  const s3Start = performance.now();
  console.log(`\n${c.bold(c.yellow('▸ [3/7]'))} ${c.bold('Đồng bộ mã nguồn lên GitHub (main)')}`);

  if (options.noGit) {
    console.log(`  ${c.dim('–')} Bỏ qua GitHub (--no-git)`);
    setStage('github', 'skip', 'Bỏ qua (--no-git)', performance.now() - s3Start);
  } else if (options.dryRun) {
    const forbiddenPreview = findForbiddenStagedFiles(workingPaths);
    if (forbiddenPreview.length > 0) {
      return failAndSummarize(
        'github',
        s3Start,
        `Phát hiện file bí mật có nguy cơ bị stage: ${forbiddenPreview.join(', ')}`,
      );
    }
    if (workingPaths.length > 0) {
      const previewMsg = options.message || generateSmartCommitMessage(workingPaths);
      summaryMeta.commitMessage = previewMsg;
      console.log(`  ${c.magenta('[DRY-RUN]')} Sẽ stage ${workingPaths.length} file, commit:`);
      console.log(`    ${c.dim(previewMsg)}`);
      console.log(`  ${c.magenta('[DRY-RUN]')} Sẽ chạy: git push origin main`);
      setStage('github', 'skip', `[DRY-RUN] ${workingPaths.length} file`, performance.now() - s3Start);
    } else if (aheadCount > 0) {
      console.log(`  ${c.magenta('[DRY-RUN]')} Sẽ push ${aheadCount} commit lên origin/main`);
      setStage('github', 'skip', `[DRY-RUN] Push ${aheadCount} commit`, performance.now() - s3Start);
    } else {
      console.log(`  ${c.green('✓')} [ĐÃ ĐỒNG BỘ] — Không có thay đổi Git chưa đẩy`);
      setStage('github', 'ok', '[ĐÃ ĐỒNG BỘ]', performance.now() - s3Start);
    }
  } else if (workingPaths.length > 0) {
    const addRes = await runCommand('git', ['add', '-A']);
    if (!addRes.ok) {
      return failAndSummarize(
        'github',
        s3Start,
        'Lỗi git add -A',
        extractErrorExcerpt(addRes.stdout, addRes.stderr),
      );
    }

    const stagedRes = await runCommand('git', [
      '-c',
      'core.quotepath=false',
      'diff',
      '--cached',
      '--name-only',
    ]);
    if (!stagedRes.ok) {
      return failAndSummarize(
        'github',
        s3Start,
        'Không kiểm tra được danh sách file staged',
        extractErrorExcerpt(stagedRes.stdout, stagedRes.stderr),
      );
    }

    const stagedFiles = stagedRes.stdout
      .split(/\r?\n/)
      .map(normalizeRepoPath)
      .filter(Boolean);

    const forbiddenStaged = findForbiddenStagedFiles(stagedFiles);
    if (forbiddenStaged.length > 0) {
      await runCommand('git', ['reset', 'HEAD', '--', ...forbiddenStaged]);
      return failAndSummarize(
        'github',
        s3Start,
        'ĐÃ CHẶN COMMIT: Phát hiện file bí mật trong git staging!',
        `Đã tự động unstage các file sau:\n${forbiddenStaged.map((f) => `- ${f}`).join('\n')}`,
      );
    }

    if (stagedFiles.length > 0) {
      const commitMsg = options.message || generateSmartCommitMessage(stagedFiles);
      summaryMeta.commitMessage = commitMsg;
      const commitRes = await runCommand('git', ['commit', '-m', commitMsg]);
      if (!commitRes.ok) {
        return failAndSummarize(
          'github',
          s3Start,
          'Tạo git commit thất bại',
          extractErrorExcerpt(commitRes.stdout, commitRes.stderr),
        );
      }
      console.log(`  ${c.green('✓')} Đã commit: ${c.dim(commitMsg)}`);
    }

    const pushRes = await runCommand('git', ['push', 'origin', 'main']);
    if (!pushRes.ok) {
      return failAndSummarize(
        'github',
        s3Start,
        'Push lên GitHub (origin/main) thất bại',
        extractErrorExcerpt(pushRes.stdout, pushRes.stderr),
      );
    }

    const newSha = await runCommand('git', ['rev-parse', '--short', 'HEAD']);
    if (newSha.ok) summaryMeta.commitSha = newSha.stdout.trim();
    const s3Duration = performance.now() - s3Start;
    console.log(
      `  ${c.green('✓')} Đã đẩy lên GitHub (main · ${c.bold(summaryMeta.commitSha)}) (${c.dim(formatDuration(s3Duration))})`,
    );
    setStage('github', 'ok', `Đã push (${summaryMeta.commitSha})`, s3Duration);
  } else if (aheadCount > 0) {
    const pushRes = await runCommand('git', ['push', 'origin', 'main']);
    if (!pushRes.ok) {
      return failAndSummarize(
        'github',
        s3Start,
        `Push ${aheadCount} commit lên GitHub thất bại`,
        extractErrorExcerpt(pushRes.stdout, pushRes.stderr),
      );
    }
    const newSha = await runCommand('git', ['rev-parse', '--short', 'HEAD']);
    if (newSha.ok) summaryMeta.commitSha = newSha.stdout.trim();
    const s3Duration = performance.now() - s3Start;
    console.log(
      `  ${c.green('✓')} Đã đẩy ${aheadCount} commit lên GitHub (${c.bold(summaryMeta.commitSha)}) (${c.dim(formatDuration(s3Duration))})`,
    );
    setStage('github', 'ok', `Push ${aheadCount} commit (${summaryMeta.commitSha})`, s3Duration);
  } else {
    const s3Duration = performance.now() - s3Start;
    console.log(`  ${c.green('✓')} [ĐÃ ĐỒNG BỘ] — Tiếp tục đẩy Supabase & Cloudflare`);
    setStage('github', 'ok', '[ĐÃ ĐỒNG BỘ]', s3Duration);
  }

  /* ==========================================================================
   * BƯỚC 4: SUPABASE PUSH (SQL MIGRATIONS + 4 EDGE FUNCTIONS SONG SONG)
   * ========================================================================== */
  const s4Start = performance.now();
  console.log(
    `\n${c.bold(c.yellow('▸ [4/7]'))} ${c.bold('Cập nhật Backend Supabase (SQL + 4 Edge Functions song song)')}`,
  );

  if (options.noSupabase) {
    console.log(`  ${c.dim('–')} Bỏ qua Supabase (--no-supabase)`);
    setStage('supabase', 'skip', 'Bỏ qua (--no-supabase)', performance.now() - s4Start);
  } else if (options.dryRun) {
    if (migrationsToApply.length > 0) {
      for (const sqlFile of migrationsToApply) {
        console.log(
          `  ${c.magenta('[DRY-RUN]')} Sẽ chạy SQL: npx supabase db query --remote --yes -f ${sqlFile}`,
        );
      }
    } else {
      console.log(`  ${c.dim('·')} Không có file SQL migration mới/thay đổi`);
    }

    if (shouldDeployFunctions) {
      console.log(
        `  ${c.magenta('[DRY-RUN]')} Sẽ deploy song song 4 Edge Functions (--use-api --yes): ${SUPABASE_FUNCTIONS.map((f) => f.name).join(', ')}`,
      );
      summaryMeta.supabaseFunctionsSummary = '[DRY-RUN] 4/4';
      setStage('supabase', 'skip', '[DRY-RUN] 4 Functions', performance.now() - s4Start);
    } else {
      console.log(`  ${c.dim('–')} [DRY-RUN] Bỏ qua 4 Edge Functions (--fast, không đổi supabase/functions/)`);
      summaryMeta.supabaseFunctionsSummary = 'Bỏ qua (--fast)';
      setStage('supabase', 'skip', '[DRY-RUN] Không đổi (--fast)', performance.now() - s4Start);
    }
  } else {
    // 4a. Apply changed / explicitly requested SQL migrations in sorted order.
    if (migrationsToApply.length > 0) {
      for (const sqlFile of migrationsToApply) {
        const { relPosix } = resolveSafeSqlPath(sqlFile, PROJECT_ROOT);
        const sqlRes = await runCommand('npx', [
          'supabase',
          'db',
          'query',
          '--remote',
          '--yes',
          '-f',
          relPosix,
        ]);
        if (!sqlRes.ok) {
          return failAndSummarize(
            'supabase',
            s4Start,
            `Chạy SQL migration thất bại: ${relPosix}`,
            extractErrorExcerpt(sqlRes.stdout, sqlRes.stderr),
          );
        }
        summaryMeta.sqlAppliedCount += 1;
        console.log(
          `  ${c.green('✓')} SQL migration: ${relPosix} (${c.dim(formatDuration(sqlRes.durationMs))})`,
        );
      }
    } else {
      console.log(`  ${c.dim('·')} Không có file SQL migration thay đổi`);
    }

    // 4b. Deploy all 4 Edge Functions in parallel (zero Docker via --use-api --yes).
    if (shouldDeployFunctions) {
      const fnResults = await Promise.all(
        SUPABASE_FUNCTIONS.map(async (fn) => {
          const fnArgs = ['supabase', 'functions', 'deploy', fn.name];
          if (fn.noVerifyJwt) fnArgs.push('--no-verify-jwt');
          fnArgs.push('--use-api', '--yes');

          const res = await runCommand('npx', fnArgs);
          const badge = res.ok ? c.green('✓') : c.red('✗');
          console.log(
            `  ${badge} Edge Function: ${fn.name} (${c.dim(formatDuration(res.durationMs))})`,
          );
          return { fn, res };
        }),
      );

      const failedFns = fnResults.filter((item) => !item.res.ok);
      if (failedFns.length > 0) {
        const excerpt = failedFns
          .map(
            ({ fn, res }) =>
              `[${fn.name} — exit ${res.code}]\n${extractErrorExcerpt(res.stdout, res.stderr, 10)}`,
          )
          .join('\n\n');
        return failAndSummarize(
          'supabase',
          s4Start,
          `Deploy Supabase thất bại (${failedFns.length}/${SUPABASE_FUNCTIONS.length} functions)`,
          excerpt,
        );
      }

      const s4Duration = performance.now() - s4Start;
      summaryMeta.supabaseFunctionsSummary = `${SUPABASE_FUNCTIONS.length}/${SUPABASE_FUNCTIONS.length} Functions`;
      const sqlPart =
        summaryMeta.sqlAppliedCount > 0 ? ` + ${summaryMeta.sqlAppliedCount} SQL` : '';
      console.log(
        `  ${c.green('✓')} Đã deploy xong ${SUPABASE_FUNCTIONS.length}/${SUPABASE_FUNCTIONS.length} Edge Functions${sqlPart} (${c.dim(formatDuration(s4Duration))})`,
      );
      setStage('supabase', 'ok', `${SUPABASE_FUNCTIONS.length}/4 Functions${sqlPart}`, s4Duration);
    } else {
      const s4Duration = performance.now() - s4Start;
      summaryMeta.supabaseFunctionsSummary = 'Không đổi (--fast)';
      console.log(`  ${c.dim('–')} Bỏ qua 4 Edge Functions (--fast, không đổi supabase/functions/)`);
      setStage(
        'supabase',
        summaryMeta.sqlAppliedCount > 0 ? 'ok' : 'skip',
        summaryMeta.sqlAppliedCount > 0
          ? `${summaryMeta.sqlAppliedCount} SQL (Functions --fast)`
          : 'Không đổi (--fast)',
        s4Duration,
      );
    }
  }

  /* ==========================================================================
   * BƯỚC 5: CLEAN WEB EXPORT (dist/) + LEAK & CSP AUDIT
   * ========================================================================== */
  const s5Start = performance.now();
  console.log(
    `\n${c.bold(c.yellow('▸ [5/7]'))} ${c.bold('Build Web sạch (dist/) & Kiểm tra Leak + CSP')}`,
  );

  const distDir = path.join(PROJECT_ROOT, 'dist');

  if (options.noCloudflare) {
    console.log(`  ${c.dim('–')} Bỏ qua Web Export (--no-cloudflare)`);
    setStage('build', 'skip', 'Bỏ qua (--no-cloudflare)', performance.now() - s5Start);
  } else if (options.viaGithub) {
    console.log(
      `  ${c.dim('–')} Bỏ qua Web Export cục bộ (--via-github — GitHub Actions sẽ tự build dist/ sạch)`,
    );
    setStage('build', 'skip', 'GitHub Actions (--via-github)', performance.now() - s5Start);
  } else if (options.dryRun) {
    console.log(`  ${c.magenta('[DRY-RUN]')} Sẽ chạy: npx expo export --platform web`);
    if (fs.existsSync(distDir)) {
      const currentDistAudit = auditDistDirectory(distDir);
      if (!currentDistAudit.ok) {
        return failAndSummarize(
          'build',
          s5Start,
          'Bản dist/ hiện tại không đạt chuẩn Shield v3 / CSP',
          currentDistAudit.errors.join('\n'),
        );
      }
      console.log(
        `  ${c.green('✓')} Bản dist/ hiện có sạch 100% (${currentDistAudit.jsFileCount} JS) & có CSP trong dist/_headers`,
      );
    }
    setStage('build', 'skip', '[DRY-RUN] expo export + audit', performance.now() - s5Start);
  } else {
    const buildRes = await runCommand('npx', ['expo', 'export', '--platform', 'web']);
    if (!buildRes.ok) {
      return failAndSummarize(
        'build',
        s5Start,
        'Build web (npx expo export --platform web) thất bại',
        extractErrorExcerpt(buildRes.stdout, buildRes.stderr),
      );
    }

    const distAudit = auditDistDirectory(distDir);
    if (!distAudit.ok) {
      const leakDetails = distAudit.leakHits.map((h) => `- ${h.file}: ${h.description}`);
      return failAndSummarize(
        'build',
        s5Start,
        'Chặn deploy Cloudflare: dist/ không đạt kiểm tra Leak/CSP',
        [...distAudit.errors, ...leakDetails].join('\n'),
      );
    }

    const s5Duration = performance.now() - s5Start;
    console.log(
      `  ${c.green('✓')} Build dist/ thành công: ${distAudit.jsFileCount} file JS sạch 100% & dist/_headers có CSP (${c.dim(formatDuration(s5Duration))})`,
    );
    setStage('build', 'ok', `Sạch (${distAudit.jsFileCount} JS) + CSP`, s5Duration);
  }

  /* ==========================================================================
   * BƯỚC 6: CLOUDFLARE WORKERS DEPLOY (WRANGLER)
   * ========================================================================== */
  const s6Start = performance.now();
  console.log(`\n${c.bold(c.yellow('▸ [6/7]'))} ${c.bold('Deploy lên Cloudflare Workers')}`);

  if (options.noCloudflare) {
    console.log(`  ${c.dim('–')} Bỏ qua Cloudflare Workers (--no-cloudflare)`);
    setStage('cloudflare', 'skip', 'Bỏ qua (--no-cloudflare)', performance.now() - s6Start);
  } else if (options.viaGithub) {
    console.log(
      `  ${c.cyan('→')} Bỏ qua wrangler deploy cục bộ (--via-github): GitHub Actions (.github/workflows/deploy-cloudflare.yml) sẽ tự động deploy lên ${DEFAULT_CF_URL}`,
    );
    setStage('cloudflare', 'skip', 'GitHub Actions (--via-github)', performance.now() - s6Start);
  } else if (options.dryRun) {
    console.log(`  ${c.magenta('[DRY-RUN]')} Sẽ kiểm tra đăng nhập (npx wrangler whoami)`);
    console.log(`  ${c.magenta('[DRY-RUN]')} Sẽ deploy: npx wrangler deploy -> ${DEFAULT_CF_URL}`);
    setStage('cloudflare', 'skip', '[DRY-RUN] wrangler deploy', performance.now() - s6Start);
  } else {
    const whoamiRes = await runCommand('npx', ['wrangler', 'whoami']);
    const whoamiOut = `${whoamiRes.stdout}\n${whoamiRes.stderr}`;
    if (!whoamiRes.ok || /not authenticated|you are not logged in/i.test(whoamiOut)) {
      console.log(
        `  ${c.yellow('!')} Chưa đăng nhập Cloudflare Wrangler — mở trình duyệt đăng nhập 1 lần...`,
      );
      const loginRes = await runCommand('npx', ['wrangler', 'login'], { inheritStdio: true });
      if (!loginRes.ok) {
        return failAndSummarize('cloudflare', s6Start, 'Đăng nhập Cloudflare (wrangler login) thất bại');
      }
    }

    const deployRes = await runCommand('npx', ['wrangler', 'deploy']);
    if (!deployRes.ok) {
      return failAndSummarize(
        'cloudflare',
        s6Start,
        'Deploy lên Cloudflare (npx wrangler deploy) thất bại',
        extractErrorExcerpt(deployRes.stdout, deployRes.stderr),
      );
    }

    const parsedCf = parseWranglerDeployOutput(`${deployRes.stdout}\n${deployRes.stderr}`);
    const accountCheck = checkCloudflareAccountUrl(parsedCf.url, DEFAULT_CF_URL);
    summaryMeta.deployedCloudflareUrl = parsedCf.url;
    summaryMeta.cloudflareVersionId = parsedCf.versionId || '';
    const s6Duration = performance.now() - s6Start;
    const verShort = summaryMeta.cloudflareVersionId
      ? summaryMeta.cloudflareVersionId.slice(0, 8)
      : 'live';

    if (accountCheck.isMismatch) {
      summaryMeta.wrongCloudflareAccount = true;
      summaryMeta.cloudflareUrl = DEFAULT_CF_URL;
      console.log('');
      console.log(
        renderBox(formatWrongCloudflareAccountLines(parsedCf.url, DEFAULT_CF_URL, c), {
          width: 74,
          borderColor: c.yellow,
        }),
      );
      setStage('cloudflare', 'warn', `NHẦM TÀI KHOẢN (${verShort})`, s6Duration);
    } else {
      summaryMeta.cloudflareUrl = parsedCf.url;
      console.log(
        `  ${c.green('✓')} Cloudflare live: ${c.cyan(summaryMeta.cloudflareUrl)} (version ${c.bold(verShort)}) (${c.dim(formatDuration(s6Duration))})`,
      );
      setStage('cloudflare', 'ok', `Live (ver ${verShort})`, s6Duration);
    }
  }

  /* ==========================================================================
   * BƯỚC 7: LIVE PRODUCTION SMOKE VERIFICATION (+ GAS CLIPBOARD)
   * ========================================================================== */
  const s7Start = performance.now();
  console.log(`\n${c.bold(c.yellow('▸ [7/7]'))} ${c.bold('Kiểm tra Live Production Smoke')}`);

  if (options.dryRun) {
    console.log(`  ${c.dim('–')} Bỏ qua kiểm tra live (--dry-run)`);
    setStage('verify', 'skip', 'Bỏ qua (--dry-run)', performance.now() - s7Start);
  } else if (options.noVerify) {
    console.log(`  ${c.dim('–')} Bỏ qua kiểm tra live (--no-verify)`);
    setStage('verify', 'skip', 'Bỏ qua (--no-verify)', performance.now() - s7Start);
  } else {
    const checkCloudflare = !options.noCloudflare && !options.viaGithub;
    const checkSupabase = !options.noSupabase || Boolean(envAudit.supabaseUrl && envAudit.supabaseAnonKey);

    if (options.viaGithub) {
      console.log(
        `  ${c.cyan('→')} Cloudflare smoke check sẽ tự chạy ở bước cuối GitHub Actions cho ${DEFAULT_CF_URL}`,
      );
    }

    const smoke = await runLiveSmokeVerification({
      cfUrl: summaryMeta.cloudflareUrl,
      supabaseUrl: envAudit.supabaseUrl,
      supabaseAnonKey: envAudit.supabaseAnonKey,
      checkCloudflare,
      checkSupabase,
    });

    if (smoke.cloudflare) {
      const badge = smoke.cloudflare.ok ? c.green('✓') : c.red('✗');
      console.log(
        `  ${badge} Cloudflare (${summaryMeta.cloudflareUrl}/): HTTP ${smoke.cloudflare.status}, CSP=${smoke.cloudflare.hasCsp ? 'OK' : 'THIẾU'} (${c.dim(formatDuration(smoke.cloudflare.durationMs))})`,
      );
    }

    if (smoke.supabase) {
      const badge = smoke.supabase.ok ? c.green('✓') : c.red('✗');
      console.log(
        `  ${badge} Supabase security-trap: HTTP ${smoke.supabase.status}, CORS=${smoke.supabase.corsMatched ? 'Khớp CF' : 'LỆCH'}, banned=${String(smoke.supabase.banned)} (${c.dim(formatDuration(smoke.supabase.durationMs))})`,
      );
    }

    if (!smoke.ok) {
      return failAndSummarize(
        'verify',
        s7Start,
        'Kiểm tra Live Production Smoke phát hiện bất thường',
        smoke.errors.join('\n'),
      );
    }

    const s7Duration = performance.now() - s7Start;
    const parts = [];
    if (smoke.cloudflare) parts.push('CF 200+CSP');
    if (smoke.supabase) parts.push('Shield 200 OK');
    setStage('verify', 'ok', parts.join(' · ') || 'Đạt', s7Duration);
  }

  // Optional Apps Script clipboard helper when GAS file changed in a real run.
  if (summaryMeta.gasChanged && !options.dryRun) {
    const gasPath = path.join(PROJECT_ROOT, 'scripts', 'google-apps-script-k8t4-drive.gs');
    if (fs.existsSync(gasPath)) {
      const gasCode = fs.readFileSync(gasPath, 'utf8');
      summaryMeta.gasCopiedToClipboard = await copyToWindowsClipboard(gasCode);
      console.log('');
      console.log(
        renderBox(
          [
            c.bold(c.yellow('!  NHẮC CẬP NHẬT GOOGLE APPS SCRIPT (DRIVE BRIDGE)')),
            summaryMeta.gasCopiedToClipboard
              ? c.green('   Đã tự động COPY mã mới của google-apps-script-k8t4-drive.gs vào Clipboard!')
              : c.yellow('   File scripts/google-apps-script-k8t4-drive.gs đã thay đổi!'),
            c.cyan('   Mở https://script.google.com -> Ctrl+A -> Ctrl+V -> Lưu -> Triển khai mới.'),
          ],
          { width: 74, borderColor: c.yellow },
        ),
      );
    }
  }

  /* ==========================================================================
   * BẢNG TỔNG KẾT CUỐI CÙNG
   * ========================================================================== */
  const totalMs = performance.now() - totalStart;
  const headerText = options.dryRun
    ? c.bold(c.magenta('✓  DRY-RUN HOÀN TẤT — MỌI KIỂM TRA ĐỀU ĐẠT 100%!'))
    : c.bold(c.brightGreen('✓  HOÀN TẤT CẬP NHẬT TOÀN BỘ HỆ THỐNG LỚP 10T4!'));

  const footerLines = [
    `${c.dim('Tổng thời gian :')} ${c.bold(formatDuration(totalMs))}`,
    `${c.dim('Git Commit     :')} ${summaryMeta.commitSha || 'n/a'}${summaryMeta.commitMessage ? ` — ${summaryMeta.commitMessage}` : ''}`,
    `${c.dim('Supabase       :')} ${summaryMeta.supabaseFunctionsSummary}${summaryMeta.sqlAppliedCount > 0 ? ` (+${summaryMeta.sqlAppliedCount} SQL)` : ''}`,
  ];
  if (summaryMeta.cloudflareVersionId) {
    footerLines.push(`${c.dim('Cloudflare Ver :')} ${summaryMeta.cloudflareVersionId}`);
  }
  if (summaryMeta.wrongCloudflareAccount) {
    footerLines.push(`${c.yellow('Wrangler nhầm  :')} ${c.red(summaryMeta.deployedCloudflareUrl)}`);
  }
  if (options.viaGithub) {
    footerLines.push(`${c.dim('GitHub Actions :')} ${c.cyan('Tự build & deploy Cloudflare khi push main')}`);
  }
  footerLines.push(`${c.dim('Link Live      :')} ${c.brightGreen(summaryMeta.cloudflareUrl)}`);

  console.log('');
  console.log(
    renderBox(
      [headerText, '---', ...stages.map((st) => formatStageRow(st, c)), '---', ...footerLines],
      { width: 74, borderColor: options.dryRun ? c.magenta : c.green },
    ),
  );
  console.log('');

  await maybePause(options);
  return 0;
}

function formatStageRow(stage, c) {
  const icon =
    stage.status === 'ok'
      ? c.green('✓')
      : stage.status === 'warn'
        ? c.yellow('!')
        : stage.status === 'fail'
          ? c.red('✗')
          : stage.status === 'skip'
            ? c.dim('–')
            : c.dim('·');

  const labelCol = padRightVisible(stage.label, 22);
  const detailCol = padRightVisible(`${icon} ${stage.detail}`, 37);
  const timeCol = padLeftVisible(c.dim(formatDuration(stage.durationMs)), 9);
  return `${labelCol} ${detailCol} ${timeCol}`;
}

/* ---------- Direct Execution Guard ---------- */

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    const entry = fs.realpathSync(path.resolve(process.argv[1]));
    const self = fs.realpathSync(__filename);
    return process.platform === 'win32'
      ? entry.toLowerCase() === self.toLowerCase()
      : entry === self;
  } catch {
    const entry = path.resolve(process.argv[1]);
    return process.platform === 'win32'
      ? entry.toLowerCase() === __filename.toLowerCase()
      : entry === __filename;
  }
}

if (isMainModule()) {
  runShip(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(`Lỗi không mong đợi trong ship.mjs: ${err instanceof Error ? err.stack || err.message : String(err)}`);
      process.exitCode = 1;
    });
}
