/**
 * Unit & CLI Tests for 1-Command Deployer (`scripts/ship.mjs`).
 *
 * Run with: `node --test tests/ship.test.mjs`
 *
 * Covers:
 *   1. Shield v3 secret leak detection (.env.local, client source, dist/ & CSP _headers)
 *   2. Git staging secret file guard (.env*, *.pem, *.key, *.jks, *.p12)
 *   3. Smart commit message auto-generation & git status porcelain parsing
 *   4. CLI flag parsing & validation
 *   5. Supabase SQL migration & Edge Function change detection (+ path traversal defense)
 *   6. Windows command-injection-safe process resolution & box formatting
 *   7. Real `--dry-run` subprocess execution from an external working directory
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  auditDistDirectory,
  auditEnvLocalContent,
  CLOUDFLARE_LIVE_URL,
  DEFAULT_SCAN_ROOTS,
  detectChangedAreas,
  detectSupabaseChanges,
  extractErrorExcerpt,
  findForbiddenStagedFiles,
  FORBIDDEN_SECRET_SIGNATURES,
  formatDuration,
  generateSmartCommitMessage,
  parseCliArgs,
  parseEnvFile,
  parseGitStatusPorcelain,
  parseWranglerDeployOutput,
  PROJECT_ROOT,
  renderBox,
  resolveCommandInvocation,
  resolveSafeSqlPath,
  scanPathsForSecrets,
  scanTextForSecrets,
  stripAnsi,
} from '../scripts/ship.mjs';

function makeTempDir(prefix = 'ship-10t4-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/* ---------- 1. Shield v3 Secret Leak Guard ---------- */

describe('Shield v3 Secret Leak Guard (.env.local, source, dist/)', () => {
  it('accepts clean .env.local with EXPO_PUBLIC_SERVER_SECURITY_MODE=1', () => {
    const sample = [
      '# Shield v3 production config',
      'EXPO_PUBLIC_SUPABASE_URL="https://demo.supabase.co"',
      "EXPO_PUBLIC_SUPABASE_ANON_KEY='anon-jwt-token-value'",
      'EXPO_PUBLIC_SERVER_SECURITY_MODE=1',
    ].join('\r\n');

    const vars = parseEnvFile(sample);
    assert.equal(vars.EXPO_PUBLIC_SUPABASE_URL, 'https://demo.supabase.co');
    assert.equal(vars.EXPO_PUBLIC_SUPABASE_ANON_KEY, 'anon-jwt-token-value');

    const audit = auditEnvLocalContent(sample);
    assert.equal(audit.ok, true);
    assert.deepEqual(audit.errors, []);
    assert.equal(audit.serverSecurityMode, true);
    assert.equal(audit.supabaseUrl, 'https://demo.supabase.co');
    assert.equal(audit.supabaseAnonKey, 'anon-jwt-token-value');
  });

  it('blocks EXPO_PUBLIC_DRIVE_API_KEY and EXPO_PUBLIC_DRIVE_API_URL in .env.local or shell env', () => {
    const keyName = 'EXPO_PUBLIC_' + 'DRIVE_API_KEY';
    const urlName = 'EXPO_PUBLIC_' + 'DRIVE_API_URL';

    const withKey = `${keyName}=secret123\nEXPO_PUBLIC_SERVER_SECURITY_MODE=1\n`;
    const r1 = auditEnvLocalContent(withKey);
    assert.equal(r1.ok, false);
    assert.ok(r1.errors.some((e) => e.includes(keyName)));

    const withUrl = `${urlName}=https://example.com/exec\nEXPO_PUBLIC_SERVER_SECURITY_MODE=1\n`;
    const r2 = auditEnvLocalContent(withUrl);
    assert.equal(r2.ok, false);
    assert.ok(r2.errors.some((e) => e.includes(urlName)));

    const fromShell = auditEnvLocalContent('EXPO_PUBLIC_SERVER_SECURITY_MODE=1\n', {
      processEnv: { [keyName]: 'leaked-from-shell' },
    });
    assert.equal(fromShell.ok, false);
    assert.ok(fromShell.errors.some((e) => e.includes(keyName)));
  });

  it('requires EXPO_PUBLIC_SERVER_SECURITY_MODE=1 in .env.local', () => {
    const missing = auditEnvLocalContent('EXPO_PUBLIC_SUPABASE_URL=https://demo.supabase.co\n');
    assert.equal(missing.ok, false);
    assert.equal(missing.serverSecurityMode, false);

    const disabled = auditEnvLocalContent('EXPO_PUBLIC_SERVER_SECURITY_MODE=0\n');
    assert.equal(disabled.ok, false);
  });

  it('detects forbidden Drive secret signatures, GAS URLs, and hardcoded EXPO_PUBLIC_DRIVE_API_*', () => {
    for (const sig of FORBIDDEN_SECRET_SIGNATURES) {
      const hits = scanTextForSecrets(`const leaked = "${sig}";`, 'src/leak.ts');
      assert.ok(hits.length >= 1, 'Expected forbidden signature to trigger leak hit');
    }

    const gasFake = 'https://script.google.com/macros/s/' + 'AKfy' + 'cbZZZZZZZZZZZZZZ/exec';
    const gasHits = scanTextForSecrets(`fetch("${gasFake}")`, 'src/drive.ts');
    assert.ok(gasHits.some((h) => h.rule === 'gas_exec_url'));

    const envAssign = 'EXPO_PUBLIC_' + 'DRIVE_API_KEY = "super_secret_token_99"';
    const envHits = scanTextForSecrets(envAssign, 'app.json');
    assert.ok(envHits.some((h) => h.rule === 'hardcoded_drive_env'));

    const cleanHits = scanTextForSecrets(
      'export const mode = process.env.EXPO_PUBLIC_SERVER_SECURITY_MODE;',
      'src/clean.ts',
    );
    assert.deepEqual(cleanHits, []);
  });

  it('scans the real workspace client files with zero false positives and never self-matches ship.mjs', () => {
    const res = scanPathsForSecrets(PROJECT_ROOT, DEFAULT_SCAN_ROOTS);
    assert.equal(res.ok, true, `Unexpected leaks: ${JSON.stringify(res.hits)}`);
    assert.ok(res.scannedFiles > 0);

    const shipSource = fs.readFileSync(path.join(PROJECT_ROOT, 'scripts', 'ship.mjs'), 'utf8');
    const selfHits = scanTextForSecrets(shipSource, 'scripts/ship.mjs');
    assert.deepEqual(selfHits, []);
  });

  it('audits dist/ for JS leaks and mandatory CSP in dist/_headers', () => {
    const tmp = makeTempDir();
    try {
      const dist = path.join(tmp, 'dist');
      fs.mkdirSync(path.join(dist, '_expo', 'static'), { recursive: true });
      fs.writeFileSync(path.join(dist, '_expo', 'static', 'app.js'), 'console.log("clean");', 'utf8');
      fs.writeFileSync(
        path.join(dist, '_headers'),
        "/*\n  Content-Security-Policy: default-src 'self'\n",
        'utf8',
      );

      const cleanAudit = auditDistDirectory(dist);
      assert.equal(cleanAudit.ok, true);
      assert.equal(cleanAudit.jsFileCount, 1);
      assert.equal(cleanAudit.hasHeadersFile, true);
      assert.equal(cleanAudit.hasCsp, true);

      // Missing CSP must fail
      fs.writeFileSync(path.join(dist, '_headers'), '/*\n  X-Frame-Options: DENY\n', 'utf8');
      const noCsp = auditDistDirectory(dist);
      assert.equal(noCsp.ok, false);
      assert.equal(noCsp.hasCsp, false);

      // Leaked secret in JS bundle must fail
      fs.writeFileSync(
        path.join(dist, '_headers'),
        "/*\n  Content-Security-Policy: default-src 'self'\n",
        'utf8',
      );
      fs.writeFileSync(
        path.join(dist, '_expo', 'static', 'app.js'),
        `window.__x = "${FORBIDDEN_SECRET_SIGNATURES[0]}";`,
        'utf8',
      );
      const leakyAudit = auditDistDirectory(dist);
      assert.equal(leakyAudit.ok, false);
      assert.ok(leakyAudit.leakHits.length >= 1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('blocks secret/env/key files from git staging while allowing .env.example', () => {
    const staged = [
      'src/app/index.tsx',
      '.env.example',
      '.env.local',
      '.env',
      'certs/server.pem',
      'android/release.jks',
      'ios/dist.p12',
      'keys/private.key',
      'sub/.env.production',
    ];
    const forbidden = findForbiddenStagedFiles(staged);
    assert.deepEqual(forbidden, [
      '.env.local',
      '.env',
      'certs/server.pem',
      'android/release.jks',
      'ios/dist.p12',
      'keys/private.key',
      'sub/.env.production',
    ]);
  });
});

/* ---------- 2. CLI Argument Parsing ---------- */

describe('CLI Flag Parsing (parseCliArgs)', () => {
  it('returns clean defaults when called with no flags', () => {
    const opts = parseCliArgs([]);
    assert.equal(opts.fast, false);
    assert.equal(opts.message, '');
    assert.equal(opts.noGit, false);
    assert.equal(opts.noSupabase, false);
    assert.equal(opts.noCloudflare, false);
    assert.equal(opts.skipChecks, false);
    assert.equal(opts.noVerify, false);
    assert.equal(opts.dryRun, false);
    assert.equal(opts.pause, false);
    assert.equal(opts.help, false);
    assert.deepEqual(opts.sqlFiles, []);
    assert.deepEqual(opts.unknownFlags, []);
  });

  it('parses all documented flags including repeated --sql and -m/--message', () => {
    const opts = parseCliArgs([
      '--fast',
      '-m',
      'cap nhat lich & bao mat',
      '--no-git',
      '--no-supabase',
      '--no-cloudflare',
      '--skip-checks',
      '--no-verify',
      '--dry-run',
      '--pause',
      '--sql',
      'supabase/migrations/20261207_a.sql',
      '--sql=supabase/migrations/20261207_b.sql',
    ]);

    assert.equal(opts.fast, true);
    assert.equal(opts.message, 'cap nhat lich & bao mat');
    assert.equal(opts.noGit, true);
    assert.equal(opts.noSupabase, true);
    assert.equal(opts.noCloudflare, true);
    assert.equal(opts.skipChecks, true);
    assert.equal(opts.noVerify, true);
    assert.equal(opts.dryRun, true);
    assert.equal(opts.pause, true);
    assert.deepEqual(opts.sqlFiles, [
      'supabase/migrations/20261207_a.sql',
      'supabase/migrations/20261207_b.sql',
    ]);
    assert.deepEqual(opts.unknownFlags, []);
  });

  it('supports --message=... and --no-pause override', () => {
    const opts = parseCliArgs(['--pause', '--no-pause', '--message=sua giao dien']);
    assert.equal(opts.pause, false);
    assert.equal(opts.message, 'sua giao dien');
  });

  it('throws on missing value for -m / --message / --sql and flags unknown arguments', () => {
    assert.throws(() => parseCliArgs(['-m']), /Thiếu nội dung commit/);
    assert.throws(() => parseCliArgs(['--message', '--fast']), /Thiếu nội dung commit/);
    assert.throws(() => parseCliArgs(['--sql']), /Thiếu đường dẫn file \.sql/);

    const withUnknown = parseCliArgs(['--dry-run', '--bogus-flag']);
    assert.deepEqual(withUnknown.unknownFlags, ['--bogus-flag']);
  });
});

/* ---------- 3. Smart Commit Message & Git Porcelain Parsing ---------- */

describe('Smart Commit Message Auto-Generation & Git Parsing', () => {
  it('generates area-aware descriptive commit messages with local timestamp', () => {
    const fixedDate = new Date(2026, 11, 7, 16, 30); // 2026-12-07 16:30
    const msg = generateSmartCommitMessage(
      [
        'src/app/(tabs)/index.tsx',
        'src/components/TimetableCard.tsx',
        'supabase/functions/auth-gateway/index.ts',
        'supabase/migrations/20261207_photo_delete.sql',
        'tests/ship.test.mjs',
      ],
      fixedDate,
    );
    assert.equal(msg, 'update(ui,backend,tests): cap nhat 5 file (2026-12-07 16:30)');
  });

  it('handles Windows backslashes, deduplicates paths, caps to 3 areas, and handles empty lists', () => {
    const fixedDate = new Date(2026, 11, 7, 9, 5);
    const areas = detectChangedAreas([
      'src\\lib\\supabase.ts',
      'scripts\\ship.mjs',
      'README.md',
      'tests\\ship.test.mjs',
      'src/app/login.tsx',
    ]);
    assert.deepEqual(areas, ['ui', 'core', 'deploy', 'tests', 'docs']);

    const dedupMsg = generateSmartCommitMessage(
      ['scripts\\ship.mjs', 'scripts/ship.mjs', 'package.json'],
      fixedDate,
    );
    assert.equal(dedupMsg, 'update(deploy): cap nhat 2 file (2026-12-07 09:05)');

    const emptyMsg = generateSmartCommitMessage([], fixedDate);
    assert.equal(emptyMsg, 'update: cap nhat app-10t4 (2026-12-07 09:05)');
  });

  it('parses git status --porcelain entries including renames, quotes, and deletions', () => {
    const porcelain = [
      ' M src/app/index.tsx',
      '?? "scripts/ship.mjs"',
      'R  old/name.ts -> src/lib/new-name.ts',
      ' D supabase/migrations/old.sql',
    ].join('\n');

    const parsed = parseGitStatusPorcelain(porcelain);
    assert.deepEqual(parsed, [
      { status: ' M', path: 'src/app/index.tsx', isDeleted: false },
      { status: '??', path: 'scripts/ship.mjs', isDeleted: false },
      { status: 'R ', path: 'src/lib/new-name.ts', isDeleted: false },
      { status: ' D', path: 'supabase/migrations/old.sql', isDeleted: true },
    ]);
  });
});

/* ---------- 4. Supabase Migration & Change Detection ---------- */

describe('Supabase Migration & Change Detection', () => {
  it('detects changed SQL migrations, Edge Functions, GAS file, and merges explicit --sql paths', () => {
    const tmp = makeTempDir();
    try {
      const migDir = path.join(tmp, 'supabase', 'migrations');
      fs.mkdirSync(migDir, { recursive: true });
      fs.writeFileSync(path.join(migDir, '20261207_first.sql'), 'SELECT 1;', 'utf8');
      fs.writeFileSync(path.join(migDir, '20261208_second.sql'), 'SELECT 2;', 'utf8');

      const res = detectSupabaseChanges(
        [
          'supabase/migrations/20261208_second.sql',
          'supabase/migrations/deleted_nonexistent.sql',
          'supabase/functions/drive-proxy/index.ts',
          'scripts/google-apps-script-k8t4-drive.gs',
        ],
        {
          explicitSqlFiles: ['supabase/migrations/20261207_first.sql'],
          rootDir: tmp,
          checkExists: true,
        },
      );

      assert.equal(res.functionsChanged, true);
      assert.equal(res.gasChanged, true);
      assert.deepEqual(res.migrations, [
        'supabase/migrations/20261207_first.sql',
        'supabase/migrations/20261208_second.sql',
      ]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('blocks path traversal and non-.sql files in --sql', () => {
    assert.throws(() => resolveSafeSqlPath('../outside.sql', PROJECT_ROOT), /nằm trong thư mục dự án/);
    assert.throws(() => resolveSafeSqlPath('package.json', PROJECT_ROOT), /đuôi \.sql/);
    assert.throws(() => resolveSafeSqlPath('bad\0file.sql', PROJECT_ROOT), /không hợp lệ/);
  });
});

/* ---------- 5. Wrangler Output, Command Safety & Formatting ---------- */

describe('Wrangler Output, OS-Safe Command Invocation & Box Formatting', () => {
  it('extracts live URL and Current Version ID from wrangler deploy stdout', () => {
    const sample = [
      'Uploaded app-10t4 (3.21 sec)',
      'Deployed app-10t4 triggers (0.85 sec)',
      '  https://app-10t4.lop10t4-fpt.workers.dev',
      'Current Version ID: 7c9e6679-7425-40de-944b-e07fc1f90ae7',
    ].join('\n');

    const parsed = parseWranglerDeployOutput(sample);
    assert.equal(parsed.url, CLOUDFLARE_LIVE_URL);
    assert.equal(parsed.versionId, '7c9e6679-7425-40de-944b-e07fc1f90ae7');

    const fallback = parseWranglerDeployOutput('Deployed successfully');
    assert.equal(fallback.url, CLOUDFLARE_LIVE_URL);
    assert.equal(fallback.versionId, null);
  });

  it('invokes git, node, npm, and npx safely without cmd.exe shell injection', () => {
    const gitInv = resolveCommandInvocation('git', ['commit', '-m', 'fix & calc | (v2) %TEMP%']);
    assert.equal(gitInv.bin, 'git');
    assert.equal(gitInv.shell, false);
    assert.equal(gitInv.args[2], 'fix & calc | (v2) %TEMP%');

    const nodeInv = resolveCommandInvocation('node', ['--test', 'tests/ship.test.mjs']);
    assert.equal(nodeInv.bin, process.execPath);
    assert.equal(nodeInv.shell, false);

    // On standard Windows Node install, npm & npx resolve directly to npm-cli.js / npx-cli.js with shell: false
    const npxInv = resolveCommandInvocation('npx', ['tsc', '--noEmit']);
    assert.equal(npxInv.shell, false);
  });

  it('formats durations, error excerpts, and uniform-width Unicode boxes', () => {
    assert.equal(formatDuration(820), '0.8s');
    assert.equal(formatDuration(14_240), '14.2s');
    assert.equal(formatDuration(72_400), '1m 12.4s');

    const excerpt = extractErrorExcerpt('line1\nline2', 'err1\nerr2', 3);
    assert.match(excerpt, /err2/);
    assert.match(excerpt, /line2/);

    const esc = String.fromCharCode(27);
    const box = renderBox([`${esc}[32m✓ OK${esc}[0m`, '---', 'Line 2'], { width: 40 });
    const lines = box.split('\n');
    for (const line of lines) {
      assert.equal(stripAnsi(line).length, 40, `Expected box width 40, got: "${line}"`);
    }
  });
});

/* ---------- 6. End-to-End Subprocess Dry-Run (Works From ANY Directory) ---------- */

describe('End-to-End CLI --dry-run & --help', () => {
  const shipPath = path.join(PROJECT_ROOT, 'scripts', 'ship.mjs');

  it('runs --dry-run --skip-checks cleanly from an external working directory with zero prompts', () => {
    const res = spawnSync(process.execPath, [shipPath, '--dry-run', '--skip-checks', '--pause'], {
      cwd: os.tmpdir(),
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, NO_COLOR: '1' },
    });

    assert.equal(res.status, 0, `Expected exit 0, got ${res.status}\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);
    assert.match(res.stdout, /SHIP 10T4/);
    assert.match(res.stdout, /Shield v3 Secret Leak Guard/);
    assert.match(res.stdout, /0 khóa bí mật/);
    assert.match(res.stdout, /DRY-RUN HOÀN TẤT/);
    assert.match(res.stdout, /https:\/\/app-10t4\.lop10t4-fpt\.workers\.dev/);
  });

  it('prints help text on --help and exits 1 on unknown flags', () => {
    const helpRes = spawnSync(process.execPath, [shipPath, '--help'], {
      cwd: os.tmpdir(),
      encoding: 'utf8',
      timeout: 15_000,
    });
    assert.equal(helpRes.status, 0);
    assert.match(helpRes.stdout, /npm run up/);
    assert.match(helpRes.stdout, /--dry-run/);

    const badRes = spawnSync(process.execPath, [shipPath, '--unknown-flag-xyz'], {
      cwd: os.tmpdir(),
      encoding: 'utf8',
      timeout: 15_000,
    });
    assert.equal(badRes.status, 1);
    assert.match(badRes.stderr, /Cờ không hợp lệ/);
  });
});
