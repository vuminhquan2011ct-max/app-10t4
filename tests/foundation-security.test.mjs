/**
 * Foundational Security Regression Suite for Class 10T4.
 *
 * Covers the 5 core attack scenarios audited on the foundation layer:
 *   1. Spam trap (`security-trap` rate limit, already-banned short-circuit, no spoofed anon device bans)
 *   2. Duplicate `drive_file_id` IDOR takeover (`resolveDriveDeleteOwnership`, SQL UNIQUE index & owner trigger)
 *   3. String-typed `points` bypass (`"points": "99999"` & approved-entry tamper protection in SQL trigger)
 *   4. Spoofed Realtime Broadcast (`class10t4-admin-v1` teacher-only topic, client drop guard & 10s throttle)
 *   5. Closed self-registration (`profiles.status` default `'pending'`, `auth-gateway` & `drive-proxy` gates)
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const ts = require('typescript');

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function loadTsModule(relPath, mocks = {}) {
  const fullPath = path.join(ROOT, relPath);
  const source = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    fileName: fullPath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });

  const mod = { exports: {} };
  const localRequire = (specifier) => {
    if (Object.prototype.hasOwnProperty.call(mocks, specifier)) {
      return mocks[specifier];
    }
    if (specifier.startsWith('.')) {
      const base = path.resolve(path.dirname(fullPath), specifier);
      const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}.js`];
      for (const cand of candidates) {
        if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
          return loadTsModule(path.relative(ROOT, cand), mocks);
        }
      }
    }
    return require(specifier);
  };

  const wrapped = `(function (exports, require, module, __filename, __dirname) {\n${transpiled.outputText}\n})`;
  const fn = vm.runInThisContext(wrapped, { filename: fullPath });
  fn(mod.exports, localRequire, mod, fullPath, path.dirname(fullPath));
  return mod.exports;
}

const securityDefense = loadTsModule('supabase/functions/_shared/security-defense.ts');

const realtimeBus = loadTsModule('src/lib/realtime-bus.ts', {
  'react-native': { AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }, Platform: { OS: 'node' } },
  '@/lib/supabase': {
    computeJitteredBackoffMs: () => 2000,
    isSupabaseConfigured: false,
    supabase: { channel: () => ({}), removeChannel: async () => {}, realtime: {} },
    supabaseCircuitBreaker: { getSnapshot: () => ({ remainingMs: 0 }) },
  },
});

const FOUNDATION_SQL = readRepoFile('supabase/migrations/20261208_foundation_security_hardening.sql');
const SCHEMA_SQL = readRepoFile('supabase/schema.sql');
const SECURITY_TRAP_SRC = readRepoFile('supabase/functions/security-trap/index.ts');
const DRIVE_PROXY_SRC = readRepoFile('supabase/functions/drive-proxy/index.ts');
const AUTH_GATEWAY_SRC = readRepoFile('supabase/functions/auth-gateway/index.ts');
const PRO_VAULT_SRC = readRepoFile('supabase/functions/pro-vault-verify/index.ts');
const LOCKDOWN_OVERLAY_SRC = readRepoFile('src/components/security-lockdown-overlay.tsx');
const AUTH_GATE_SRC = readRepoFile('src/components/auth-gate.tsx');
const AUTH_STORE_SRC = readRepoFile('src/store/auth-store.tsx');
const STUDENT_ACCOUNTS_SRC = readRepoFile('src/lib/student-accounts.ts');
const TEACHER_ACCOUNTS_SRC = readRepoFile('src/lib/teacher-accounts.ts');
const DRIVE_GALLERY_SRC = readRepoFile('src/lib/drive-gallery.ts');

/* ---------- 1. Spam Trap & Anonymous Header Spoofing Defense ---------- */

describe('1. Spam trap defense (security-trap & security-defense)', () => {
  it('caps unauthenticated trap IP bans as temporary even across 10 consecutive strikes', async () => {
    const uniqueIpKey = `ip:spam-trap-test-${Date.now()}`;
    const cooldownMs = 15 * 60 * 1000;

    for (let strike = 1; strike <= 10; strike += 1) {
      const res = await securityDefense.banEntity(null, {
        banKey: uniqueIpKey,
        banType: 'ip',
        reason: 'anon_trap_spam_test',
        durationMs: cooldownMs,
        capTemporary: true,
      });
      assert.equal(res.permanent, false, `Strike ${strike} must NEVER permanently ban shared IP`);
      assert.ok(
        typeof res.bannedUntilMs === 'number' && res.bannedUntilMs <= Date.now() + cooldownMs + 2000,
        `Strike ${strike} duration must stay capped at 15 min`,
      );
    }
  });

  it('enforces per-IP trap rate limiting (8 req / 60s) and blocks the 9th spam request', async () => {
    const rateKey = `rl:trap:spam-unit-${Date.now()}`;
    for (let i = 1; i <= 8; i += 1) {
      const r = await securityDefense.checkRateLimit(null, rateKey, 8, 60_000);
      assert.equal(r.allowed, true, `Request ${i} should be within trap rate limit`);
    }
    const blocked = await securityDefense.checkRateLimit(null, rateKey, 8, 60_000);
    assert.equal(blocked.allowed, false, '9th trap spam request must be rate-limited (429)');
    assert.ok(blocked.retryAfterSec >= 1);
  });

  it('protects security-trap against DB flooding, anonymous device poisoning, and spoofed headers', () => {
    assert.match(SECURITY_TRAP_SRC, /rl:trap:\$\{identity\.ipHash\}/);
    assert.match(SECURITY_TRAP_SRC, /existingIpBan\s*=\s*await\s+checkActiveBan\(privateClient,\s*\[identity\.ipBanKey\]\)/);
    assert.match(SECURITY_TRAP_SRC, /if\s*\(callerUserId\)\s*\{[\s\S]*?upsertSecurityDevice/);
    assert.match(SECURITY_TRAP_SRC, /if\s*\(!callerUserId\)\s*\{[\s\S]*?banEntity\(privateClient,[\s\S]*?banType:\s*'ip'[\s\S]*?capTemporary:\s*true/);
    assert.match(SECURITY_TRAP_SRC, /spoofSafeIpOnly:\s*true/);
  });
});

/* ---------- 2. Duplicate drive_file_id IDOR Takeover Defense ---------- */

describe('2. Duplicate drive_file_id IDOR defense (drive-proxy & SQL)', () => {
  it('blocks an attacker who inserts a forged duplicate class_photos row for another member file', () => {
    // Case A: Server-trusted private.drive_file_owners says Student A owns the file,
    // even if Student B forged a duplicate row in class_photos.
    const withRegistry = securityDefense.resolveDriveDeleteOwnership({
      callerUserId: 'student-attacker-B',
      isTeacher: false,
      isOfficerOrEditor: false,
      ownerRowUid: 'student-victim-A',
      matchedRowUids: ['student-victim-A', 'student-attacker-B'],
    });
    assert.equal(withRegistry.allowedDelete, false);
    assert.equal(withRegistry.isOwner, false);
    assert.equal(withRegistry.hasKnownOtherOwner, true);

    // Case B: Even without private.drive_file_owners, mixed owners in matchedRows MUST deny delete.
    const withoutRegistry = securityDefense.resolveDriveDeleteOwnership({
      callerUserId: 'student-attacker-B',
      isTeacher: false,
      isOfficerOrEditor: false,
      ownerRowUid: null,
      matchedRowUids: ['student-victim-A', 'student-attacker-B'],
    });
    assert.equal(withoutRegistry.allowedDelete, false);
    assert.equal(withoutRegistry.isOwner, false);
    assert.equal(withoutRegistry.hasKnownOtherOwner, true);
  });

  it('still allows sole owner, GVCN teacher, and Ban can su officers cleanly', () => {
    const soleOwner = securityDefense.resolveDriveDeleteOwnership({
      callerUserId: 'student-A',
      isTeacher: false,
      isOfficerOrEditor: false,
      ownerRowUid: 'student-A',
      matchedRowUids: ['student-A'],
    });
    assert.equal(soleOwner.allowedDelete, true);
    assert.equal(soleOwner.isOwner, true);

    const teacher = securityDefense.resolveDriveDeleteOwnership({
      callerUserId: 'gvcn-1',
      isTeacher: true,
      isOfficerOrEditor: true,
      ownerRowUid: 'student-A',
      matchedRowUids: ['student-A'],
    });
    assert.equal(teacher.allowedDelete, true);

    const legacyForStudent = securityDefense.resolveDriveDeleteOwnership({
      callerUserId: 'student-B',
      isTeacher: false,
      isOfficerOrEditor: false,
      ownerRowUid: null,
      matchedRowUids: [null],
    });
    assert.equal(legacyForStudent.allowedDelete, false);
    assert.equal(legacyForStudent.hasKnownOtherOwner, false);
    assert.equal(legacyForStudent.hasAnyRecord, true);
  });

  it('enforces UNIQUE drive_file_id index, BEFORE INSERT owner trigger, and drive-proxy wiring', () => {
    assert.match(FOUNDATION_SQL, /create unique index if not exists class_photos_drive_file_id_uniq/i);
    assert.match(FOUNDATION_SQL, /create trigger trg_guard_class_photos_owner\s+before insert on public\.class_photos/i);
    assert.match(FOUNDATION_SQL, /from private\.drive_file_owners o[\s\S]*existing_owner <> auth\.uid\(\)/i);
    assert.match(DRIVE_PROXY_SRC, /resolveDriveDeleteOwnership\(/);
  });
});

/* ---------- 3. String-Typed Points Bypass & Write Lock Defense ---------- */

describe('3. String-typed points bypass & class_state write guard', () => {
  /** Mirrors the exact DELTA-ONLY SQL predicate in `guard_class_state_mutation()`. */
  function sqlDeltaEntriesAccepts(oldEntries, newEntries) {
    const oldSet = new Set(oldEntries.map((e) => JSON.stringify(e)));
    for (const entry of newEntries) {
      if (oldSet.has(JSON.stringify(entry))) continue; // Untouched historical entry (e.g. GVCN > 50 pts)
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
      if (!Object.prototype.hasOwnProperty.call(entry, 'points')) return false;
      if (typeof entry.points !== 'number' || !Number.isFinite(entry.points)) return false;
      if (Math.abs(entry.points) > 20) return false;
    }
    return true;
  }

  it('rejects string-typed points ("99999", "10"), null, boolean, objects, and |points| > 20 while preserving untouched legacy GVCN entries (>50 pts)', () => {
    const legacyEntries = [
      { id: 'gvcn-legacy-1', points: 100, status: 'approved', studentId: 's1' },
      { id: 'gvcn-legacy-str', points: '50', status: 'approved', studentId: 's2' },
    ];

    const attacks = [
      { id: 'e1', points: '99999', status: 'pending' },
      { id: 'e2', points: '10', status: 'pending' },
      { id: 'e3', points: '-100', status: 'pending' },
      { id: 'e4', points: null, status: 'pending' },
      { id: 'e5', points: true, status: 'pending' },
      { id: 'e6', points: { value: 5 }, status: 'pending' },
      { id: 'e7', points: 21, status: 'pending' },
      { id: 'e8', points: -20.5, status: 'pending' },
      { id: 'e9', status: 'pending' },
    ];
    for (const payload of attacks) {
      assert.equal(
        sqlDeltaEntriesAccepts(legacyEntries, [...legacyEntries, payload]),
        false,
        `Attack payload ${JSON.stringify(payload)} must be rejected`,
      );
    }

    // Valid new student/officer entry syncs cleanly EVEN WHEN legacy GVCN entries (>50 or legacy string) exist!
    assert.equal(
      sqlDeltaEntriesAccepts(legacyEntries, [...legacyEntries, { id: 'ok1', points: 2, status: 'pending' }]),
      true,
    );
    assert.equal(
      sqlDeltaEntriesAccepts(legacyEntries, [...legacyEntries, { id: 'ok2', points: -5, status: 'pending' }]),
      true,
    );
    assert.equal(
      sqlDeltaEntriesAccepts(legacyEntries, [...legacyEntries, { id: 'ok3', points: 20, status: 'pending' }]),
      true,
    );
  });

  it('enforces delta-only numeric points (<=20), approved-entry lock for ALL non-teachers, and student attendance/kudos/polls/self-only guards', () => {
    assert.match(FOUNDATION_SQL, /where oe = ne[\s\S]*not \(ne \? 'points'\)[\s\S]*jsonb_typeof\(ne -> 'points'\) <> 'number'/i);
    assert.match(FOUNDATION_SQL, /abs\(\(ne ->> 'points'\)::numeric\) > 20/i);
    assert.match(FOUNDATION_SQL, /jsonb_typeof\(old\.data -> 'entries'\) = 'array'\s+and jsonb_typeof\(new\.data -> 'entries'\) <> 'array'/i);
    assert.match(FOUNDATION_SQL, /Chỉ Giáo viên chủ nhiệm mới được chỉnh sửa hoặc xoá mục điểm đã duyệt/i);
    assert.match(FOUNDATION_SQL, /Học sinh chỉ được gửi mục điểm chờ duyệt \(pending\) cho chính mình/i);
    assert.match(FOUNDATION_SQL, /or my_sid is null\s+or coalesce\(ne ->> 'studentId', ''\) <> my_sid/i);
    assert.match(FOUNDATION_SQL, /Chỉ GVCN hoặc Ban cán sự mới được cập nhật điểm danh/i);
    assert.match(FOUNDATION_SQL, /Không được phép chỉnh sửa nội dung lời khen \(Kudos\) đã gửi/i);
    assert.match(FOUNDATION_SQL, /Học sinh chỉ được bình chọn, không được tạo, sửa hoặc xoá cuộc bình chọn/i);
  });
});

/* ---------- 4. Spoofed Realtime Broadcast Defense ---------- */

describe('4. Spoofed Realtime Broadcast defense (realtime-bus, overlay & SQL RLS)', () => {
  it('drops spoofed security-lockdown and accounts-reset broadcasts on the general member channel', () => {
    assert.equal(
      realtimeBus.isAllowedIncomingLiveEvent('class10t4-live-v1', 'security-lockdown'),
      false,
      'Spoofed security-lockdown on member channel MUST be dropped',
    );
    assert.equal(
      realtimeBus.isAllowedIncomingLiveEvent('class10t4-live-v1', 'accounts-reset'),
      false,
      'Spoofed accounts-reset on member channel MUST be dropped',
    );
    assert.equal(
      realtimeBus.isAllowedIncomingLiveEvent('class10t4-live-v1', 'state-updated'),
      true,
    );
    assert.equal(
      realtimeBus.isAllowedIncomingLiveEvent('class10t4-live-v1', 'photo-added'),
      true,
    );
  });

  it('routes & accepts privileged broadcasts strictly on the GVCN-only admin topic', () => {
    assert.equal(realtimeBus.getRealtimeTopicForEvent('security-lockdown'), 'class10t4-admin-v1');
    assert.equal(realtimeBus.getRealtimeTopicForEvent('accounts-reset'), 'class10t4-admin-v1');
    assert.equal(realtimeBus.getRealtimeTopicForEvent('state-updated'), 'class10t4-live-v1');

    assert.equal(
      realtimeBus.isAllowedIncomingLiveEvent('class10t4-admin-v1', 'security-lockdown'),
      true,
    );
    assert.equal(
      realtimeBus.isAllowedIncomingLiveEvent('class10t4-admin-v1', 'accounts-reset'),
      true,
    );
    assert.equal(
      realtimeBus.isAllowedIncomingLiveEvent('class10t4-admin-v1', 'state-updated'),
      false,
    );
    assert.equal(
      realtimeBus.isAllowedIncomingLiveEvent('unknown-topic', 'security-lockdown'),
      false,
    );
  });

  it('locks realtime.messages INSERT on class10t4-admin-v1 to app_is_teacher() and throttles client overlay', () => {
    assert.match(
      FOUNDATION_SQL,
      /create policy "class10t4_admin_broadcast_insert"[\s\S]*realtime\.topic\(\) = 'class10t4-admin-v1'[\s\S]*public\.app_is_teacher\(\)/i,
    );
    assert.match(
      FOUNDATION_SQL,
      /create policy "class10t4_admin_broadcast_select"[\s\S]*realtime\.topic\(\) = 'class10t4-admin-v1'[\s\S]*public\.app_is_member\(\)/i,
    );
    assert.match(LOCKDOWN_OVERLAY_SRC, /BROADCAST_RECHECK_COOLDOWN_MS\s*=\s*10_000/);
    assert.match(LOCKDOWN_OVERLAY_SRC, /lastBroadcastCheckRef\.current\s*<\s*BROADCAST_RECHECK_COOLDOWN_MS/);
  });
});

/* ---------- 5. Closed Self-Registration Gate ---------- */

describe('5. Closed open self-registration (profiles default pending + Edge gates)', () => {
  it('defaults new profiles to pending and blocks pending accounts in auth-gateway & drive-proxy', () => {
    assert.match(FOUNDATION_SQL, /alter table public\.profiles\s+alter column status set default 'pending'/i);
    assert.match(FOUNDATION_SQL, /else 'pending'/i);
    assert.match(AUTH_GATEWAY_SRC, /ALLOW_OPEN_STUDENT_REGISTRATION/);
    assert.match(AUTH_GATEWAY_SRC, /pendingApproval:\s*true/);
    assert.match(AUTH_GATEWAY_SRC, /error:\s*'account_pending'/);
    assert.match(AUTH_GATEWAY_SRC, /throw new Error\('ACCOUNT_PENDING'\)/);
    assert.match(DRIVE_PROXY_SRC, /callerProfile\?\.status !== 'approved'/);
    assert.match(DRIVE_PROXY_SRC, /error:\s*'account_pending'/);
  });
});

/* ---------- 6. Critical: Legacy Self-Approval Removal & Clean schema.sql ---------- */

describe('6. Critical: removes schema.sql self-approval backdoors & anon class_photos policies', () => {
  it('drops app_ensure_profile, app_handle_new_user, and app_on_auth_user_created in migration', () => {
    assert.match(FOUNDATION_SQL, /drop trigger if exists app_on_auth_user_created on auth\.users/i);
    assert.match(FOUNDATION_SQL, /drop function if exists public\.app_handle_new_user\(\)/i);
    assert.match(FOUNDATION_SQL, /drop function if exists public\.app_ensure_profile\(\)/i);
  });

  it('keeps supabase/schema.sql free of self-approval RPC/triggers and anon class_photos policies (and actively drops legacy ones)', () => {
    assert.equal(/create\s+(or\s+replace\s+)?function\s+public\.app_ensure_profile/i.test(SCHEMA_SQL), false, 'schema.sql must NOT define app_ensure_profile()');
    assert.equal(/create\s+trigger\s+app_on_auth_user_created/i.test(SCHEMA_SQL), false, 'schema.sql must NOT create legacy auto-approve trigger');
    assert.equal(/create\s+(or\s+replace\s+)?function\s+public\.app_handle_new_user/i.test(SCHEMA_SQL), false, 'schema.sql must NOT define app_handle_new_user()');
    assert.equal(/set status\s*=\s*'approved'\s+where\s+status\s*=\s*'pending'/i.test(SCHEMA_SQL), false, 'schema.sql must NOT bulk-approve pending users');
    assert.equal(/create\s+policy\s+"class_photos public (read|insert|delete)"/i.test(SCHEMA_SQL), false, 'schema.sql must NOT create anon class_photos policies');
    assert.equal(/grant\s+[^;]*on\s+public\.class_photos\s+to\s+anon/i.test(SCHEMA_SQL), false, 'schema.sql must NOT grant class_photos to anon');
    assert.match(SCHEMA_SQL, /drop function if exists public\.app_ensure_profile\(\)/i);
    assert.match(SCHEMA_SQL, /drop trigger if exists app_on_auth_user_created on auth\.users/i);
    assert.match(SCHEMA_SQL, /drop policy if exists "class_photos public read" on public\.class_photos/i);
    assert.match(SCHEMA_SQL, /status text not null default 'pending'/i);
  });
});

/* ---------- 7. High: Anti-Ban-Abuse Across All Edge Functions ---------- */

describe('7. High: spoof-safe quarantine across auth-gateway, security-trap, drive-proxy, pro-vault-verify', () => {
  function createMockSecurityDb() {
    const bans = new Map();
    const devices = new Map();
    const logs = [];
    const profileUpdates = [];
    const signOuts = [];

    const privateClient = {
      from(table) {
        if (table === 'security_bans') {
          return {
            select() {
              return {
                eq(_col, key) {
                  return {
                    maybeSingle: async () => ({ data: bans.get(key) ?? null, error: null }),
                  };
                },
                in(_col, keys) {
                  const rows = keys.map((k) => bans.get(k)).filter(Boolean);
                  return Promise.resolve({ data: rows, error: null });
                },
              };
            },
            upsert: async (row) => {
              bans.set(row.ban_key, row);
              return { error: null };
            },
          };
        }
        if (table === 'security_devices') {
          return {
            select() {
              return {
                eq(_col, key) {
                  return {
                    maybeSingle: async () => ({ data: devices.get(key) ?? null, error: null }),
                  };
                },
              };
            },
            upsert: async (row) => {
              devices.set(row.device_hash, row);
              return { error: null };
            },
          };
        }
        if (table === 'security_audit_logs') {
          return {
            insert: async (row) => {
              logs.push(row);
              return { error: null };
            },
          };
        }
        return {
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
          upsert: async () => ({ error: null }),
          insert: async () => ({ error: null }),
        };
      },
    };

    const adminClient = {
      from(table) {
        return {
          update(patch) {
            return {
              eq: async (col, val) => {
                if (table === 'profiles') profileUpdates.push({ col, val, patch });
                return { error: null };
              },
            };
          },
        };
      },
      auth: {
        admin: {
          updateUserById: async () => ({ error: null }),
          signOut: async (jwt, scope) => {
            signOuts.push({ jwt, scope });
            return { error: null };
          },
        },
      },
    };

    return { bans, devices, logs, profileUpdates, signOuts, privateClient, adminClient };
  }

  it('prevents anonymous and burner-account attackers from permanently banning school IP or forged iPhone fingerprints', async () => {
    const db = createMockSecurityDb();
    const sharedSchoolIp = `10.10.10.${Math.floor(Math.random() * 200) + 10}`;
    const forgedReq = new Request('https://fn.local/auth-gateway', {
      method: 'POST',
      headers: {
        'CF-Connecting-IP': sharedSchoolIp,
        'X-10T4-Device-Id': 'victim-iphone-device-id-123456',
        'X-10T4-Device-Fp': 'iphone-safari-asia-saigon-common-fp',
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1',
      },
    });
    const identity = await securityDefense.extractClientIdentity(forgedReq);

    // 6 consecutive anonymous auth-gateway strikes on shared school Wi-Fi
    for (let i = 1; i <= 6; i += 1) {
      const q = await securityDefense.quarantineAttacker(db.adminClient, db.privateClient, {
        identity,
        endpoint: 'auth-gateway',
        eventType: 'login_ip_autobanned',
        reason: `login_bruteforce strike ${i}`,
        durationMs: 30 * 60 * 1000,
        skipHeaderDeviceFpBan: true,
        ipCapTemporary: true,
      });
      assert.equal(q.permanent, false, `Strike ${i} must NEVER permanently ban shared school IP`);
    }

    assert.equal(db.bans.has(identity.deviceBanKey), false, 'Forged device header must NEVER be banned');
    assert.equal(db.bans.has(identity.fpBanKey), false, 'Forged iPhone Safari fp header must NEVER be banned');
    assert.equal(db.devices.size, 0, 'Untrusted anonymous headers must NEVER pollute security_devices');
    assert.equal(db.bans.get(identity.ipBanKey)?.permanent, false, 'Shared IP ban must remain temporary');

    // Authenticated burner account triggers security-trap -> burner account IS blocked/revoked,
    // while shared IP remains temporary and forged headers are NOT banned!
    const burnerRes = await securityDefense.quarantineAttacker(db.adminClient, db.privateClient, {
      identity,
      userId: 'burner-account-uid',
      userJwt: 'burner-jwt-token',
      endpoint: 'security-trap',
      eventType: 'trap_storage_tamper',
      reason: 'burner tamper test',
      durationMs: 7 * 24 * 60 * 60 * 1000,
      ipDurationMs: 15 * 60 * 1000,
      skipHeaderDeviceFpBan: true,
      ipCapTemporary: true,
    });
    assert.equal(db.bans.has('user:burner-account-uid'), true, 'Malicious authenticated account must be banned');
    assert.equal(db.profileUpdates[0]?.val, 'burner-account-uid');
    assert.equal(db.profileUpdates[0]?.patch.status, 'blocked');
    assert.equal(db.signOuts[0]?.scope, 'global');
    assert.equal(db.bans.has(identity.deviceBanKey), false, 'Burner account must NOT ban forged device header');
    assert.equal(db.bans.has(identity.fpBanKey), false, 'Burner account must NOT ban forged fp header');
    assert.equal(db.bans.get(identity.ipBanKey)?.permanent, false, 'Burner account must NOT permanently ban shared school IP');
    assert.ok(burnerRes.strikeCount >= 1);
  });

  it('wires skipHeaderDeviceFpBan and ipCapTemporary on every quarantine/block call in all 4 Edge Functions', () => {
    const checkAllCalls = (src, label) => {
      const regex = /\b(quarantineAttacker|blockAndRevokeUser)\s*\([\s\S]*?\}\);/g;
      const matches = src.match(regex) ?? [];
      assert.ok(matches.length >= 1, `${label} should contain quarantine/block calls`);
      for (const call of matches) {
        assert.match(call, /skipHeaderDeviceFpBan:\s*true/, `${label} call missing skipHeaderDeviceFpBan: true`);
        assert.match(call, /ipCapTemporary:\s*true/, `${label} call missing ipCapTemporary: true`);
      }
    };

    checkAllCalls(AUTH_GATEWAY_SRC, 'auth-gateway');
    checkAllCalls(SECURITY_TRAP_SRC, 'security-trap');
    checkAllCalls(DRIVE_PROXY_SRC, 'drive-proxy');
    checkAllCalls(PRO_VAULT_SRC, 'pro-vault-verify');
  });
});

/* ---------- 8. High/Medium: Photo RBAC, GVCN Hardening, Recovery & Password Policy ---------- */

describe('8. Photo RBAC alignment, GVCN ban/MFA guard, recovery snapshots & 8-char password policy', () => {
  it('restricts photo delete to teacher, explicit editor, or uploader across SQL, drive-proxy, and client UI', () => {
    assert.match(
      FOUNDATION_SQL,
      /create policy "class_photos owner or teacher delete"[\s\S]*public\.app_is_teacher\(\)[\s\S]*public\.app_can_edit\(\)[\s\S]*uploader_uid = auth\.uid\(\)/i,
    );
    assert.equal(/isCallerTimetableManager/.test(DRIVE_PROXY_SRC), false, 'drive-proxy must not grant delete to every officer');
    assert.match(DRIVE_PROXY_SRC, /isExplicitEditor\s*=\s*callerProfile\?\.role === 'editor' && callerProfile\?\.status === 'approved'/);
    assert.match(DRIVE_GALLERY_SRC, /canModeratePhotos\s*=\s*Boolean\(actor\.isTeacher \|\| actor\.memberRole === 'editor'\)/);
  });

  it('audits timetable photo replacements and provides class_state snapshots + GVCN restore + log pruning', () => {
    assert.match(DRIVE_PROXY_SRC, /eventType:\s*'timetable_photo_replaced'/);
    assert.match(DRIVE_PROXY_SRC, /replacedSnapshots:\s*cleaned\.replacedSnapshots/);
    assert.match(FOUNDATION_SQL, /create table if not exists private\.class_state_history/i);
    assert.match(FOUNDATION_SQL, /create trigger trg_snapshot_class_state_history/i);
    assert.match(FOUNDATION_SQL, /create or replace function public\.app_class_state_history/i);
    assert.match(FOUNDATION_SQL, /create or replace function public\.app_restore_class_state/i);
    assert.match(FOUNDATION_SQL, /create or replace function private\.prune_old_security_records/i);
  });

  it('checks active user bans and optional MFA (aal2) on GVCN teacher accounts in SQL and Edge Functions', () => {
    assert.match(FOUNDATION_SQL, /create or replace function public\.app_is_teacher\(\)[\s\S]*private\.security_bans[\s\S]*'user:' \|\| uid::text/i);
    assert.match(FOUNDATION_SQL, /require_teacher_mfa[\s\S]*auth\.jwt\(\) ->> 'aal', 'aal1'\) <> 'aal2'/i);
    assert.match(DRIVE_PROXY_SRC, /explicitUserBan\s*=\s*await\s+checkActiveBan\(privateClient,\s*\[userBanKey\]\)|checkActiveBan\(privateClient,\s*\[userBanKey\]\)/);
    assert.match(SECURITY_TRAP_SRC, /teacherUserBan\s*=\s*await\s+checkActiveBan\(privateClient,\s*\[`user:\$\{callerUserId\}`\]\)/);
    assert.match(PRO_VAULT_SRC, /explicitUserBan\s*=\s*await\s+checkActiveBan\(privateClient,\s*\[`user:\$\{callerUserId\}`\]\)/);
  });

  it('enforces minimum 8-character password length consistently across client and Edge auth-gateway', () => {
    assert.match(AUTH_GATEWAY_SRC, /MIN_REGISTER_PASSWORD_LENGTH\s*=\s*8/);
    assert.match(AUTH_GATE_SRC, /MIN_AUTH_PASSWORD_LENGTH\s*=\s*8/);
    assert.match(AUTH_STORE_SRC, /MIN_EMAIL_PASSWORD_LENGTH\s*=\s*8/);
    assert.match(STUDENT_ACCOUNTS_SRC, /MIN_STUDENT_PASSWORD_LENGTH\s*=\s*8/);
    assert.match(TEACHER_ACCOUNTS_SRC, /MIN_TEACHER_PASSWORD_LENGTH\s*=\s*8/);
  });
});
