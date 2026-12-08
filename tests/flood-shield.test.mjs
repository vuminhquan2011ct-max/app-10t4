/**
 * Flood Shield v4 regression suite — distributed fake-login flood defense.
 *
 * Scenario: an attacker drives millions of fake sign-ins from millions of IPs,
 * so per-IP limits never trigger. These tests prove that:
 *   1. Normal class traffic is untouched (`normal` posture, zero challenge).
 *   2. Global pressure escalates to a signed proof-of-work challenge.
 *   3. Client solver + server verifier interoperate end-to-end.
 *   4. Forged, downgraded, expired, replayed, or cross-IP tickets are rejected.
 *   5. Concurrency cap sheds load instead of starving the Edge isolate.
 *   6. `auth-gateway` runs the front door BEFORE any DB/PBKDF2 work.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(__filename), '..');
const require = createRequire(import.meta.url);
const ts = require('typescript');

function loadTsModule(relPath, mocks = {}) {
  const fullPath = path.join(ROOT, relPath);
  const transpiled = ts.transpileModule(fs.readFileSync(fullPath, 'utf8'), {
    fileName: fullPath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });
  const mod = { exports: {} };
  const localRequire = (specifier) => {
    if (Object.prototype.hasOwnProperty.call(mocks, specifier)) return mocks[specifier];
    if (specifier.startsWith('.')) {
      const base = path.resolve(path.dirname(fullPath), specifier);
      for (const cand of [base, `${base}.ts`, `${base}.tsx`]) {
        if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
          return loadTsModule(path.relative(ROOT, cand), mocks);
        }
      }
    }
    return require(specifier);
  };
  const wrapped = `(function (exports, require, module, __filename, __dirname) {\n${transpiled.outputText}\n})`;
  vm.runInThisContext(wrapped, { filename: fullPath })(
    mod.exports,
    localRequire,
    mod,
    fullPath,
    path.dirname(fullPath),
  );
  return mod.exports;
}

const admission = loadTsModule('supabase/functions/_shared/admission-control.ts');

const passwordCrypto = loadTsModule('src/lib/password-crypto.ts', {
  '@react-native-async-storage/async-storage': {
    default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
  },
  'expo-crypto': {
    getRandomBytes: (n) => globalThis.crypto.getRandomValues(new Uint8Array(n)),
    digestStringAsync: async () => '',
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  },
});
const pow = loadTsModule('src/lib/proof-of-work.ts', {
  '@/lib/password-crypto': passwordCrypto,
});

const IP_A = 'ip-hash-student-a';
const IP_B = 'ip-hash-bot-farm-b';

beforeEach(() => {
  admission.__resetAdmissionStateForTests();
});

describe('1. Graded admission posture (global flood detection)', () => {
  const policy = { budgetPerMinute: 600, maxInFlight: 24 };

  it('keeps normal class traffic at zero friction', () => {
    assert.equal(admission.resolveAdmissionMode({ globalHitsPerMinute: 0, policy }), 'normal');
    assert.equal(admission.resolveAdmissionMode({ globalHitsPerMinute: 599, policy }), 'normal');
    assert.equal(admission.difficultyForMode('normal'), 0);
  });

  it('escalates throttle -> challenge -> lockdown as a distributed flood grows', () => {
    assert.equal(admission.resolveAdmissionMode({ globalHitsPerMinute: 600, policy }), 'throttle');
    assert.equal(admission.resolveAdmissionMode({ globalHitsPerMinute: 1_200, policy }), 'challenge');
    assert.equal(admission.resolveAdmissionMode({ globalHitsPerMinute: 2_400, policy }), 'lockdown');
    assert.equal(
      admission.resolveAdmissionMode({ globalHitsPerMinute: 5_000_000, policy }),
      'lockdown',
    );
    assert.ok(admission.difficultyForMode('throttle') < admission.difficultyForMode('lockdown'));
  });

  it('jumps straight to lockdown when the isolate is CPU-saturated', () => {
    assert.equal(
      admission.resolveAdmissionMode({ globalHitsPerMinute: 1, policy, inFlight: 24 }),
      'lockdown',
    );
  });

  it('stops per-failure audit writes under sustained pressure', () => {
    assert.equal(admission.shouldRecordVerboseAudit('normal'), true);
    assert.equal(admission.shouldRecordVerboseAudit('throttle'), true);
    assert.equal(admission.shouldRecordVerboseAudit('challenge'), false);
    assert.equal(admission.shouldRecordVerboseAudit('lockdown'), false);
  });

  it('counts global hits per isolate with a sliding window that decays', () => {
    const t0 = 1_000_000;
    let last = 0;
    for (let i = 0; i < 700; i += 1) last = admission.recordAdmissionHit(t0 + i);
    assert.equal(last, 700);
    // 2+ minutes later the flood is forgotten.
    assert.equal(admission.recordAdmissionHit(t0 + 125_000), 1);
  });
});

describe('2. Proof-of-work: client solver <-> server verifier', () => {
  it('solves and verifies a signed challenge end-to-end (same code as production)', async () => {
    const work = await admission.issueWorkTicket({ difficulty: 10, binding: IP_A });
    assert.ok(work, 'ticket must be issued in Node test runner');

    const challenge = pow.parseWorkChallenge(work);
    assert.ok(challenge);
    const solution = await pow.solveWorkChallenge(challenge);
    assert.ok(solution !== null, 'client must solve difficulty 10 quickly');

    const verdict = await admission.verifyWorkSolution({ ticket: work.ticket, solution, binding: IP_A });
    assert.deepEqual(verdict, { ok: true, difficulty: 10 });
  });

  it('rejects bots that skip the work', async () => {
    const work = await admission.issueWorkTicket({ difficulty: 16, binding: IP_A });
    assert.equal(
      (await admission.verifyWorkSolution({ ticket: work.ticket, solution: undefined, binding: IP_A })).ok,
      false,
    );
    assert.equal(
      (await admission.verifyWorkSolution({ ticket: undefined, solution: '1', binding: IP_A })).ok,
      false,
    );
  });

  it('rejects forged tickets and difficulty downgrade attempts', async () => {
    const work = await admission.issueWorkTicket({ difficulty: 14, binding: IP_A });
    const parts = work.ticket.split('.');

    const downgraded = [parts[0], '1', ...parts.slice(2)].join('.');
    const sol = await pow.solveWorkChallenge({ ticket: downgraded, difficulty: 1 });
    const res = await admission.verifyWorkSolution({ ticket: downgraded, solution: sol, binding: IP_A });
    assert.equal(res.reason, 'invalid_ticket_signature');

    const fabricated = `v1.1.${Date.now() + 60_000}.${'a'.repeat(18)}.anon.${'b'.repeat(64)}`;
    const fabSol = await pow.solveWorkChallenge({ ticket: fabricated, difficulty: 1 });
    const fabRes = await admission.verifyWorkSolution({ ticket: fabricated, solution: fabSol, binding: IP_A });
    assert.equal(fabRes.reason, 'invalid_ticket_signature');
  });

  it('rejects a ticket solved on one IP and replayed from a bot-farm IP', async () => {
    const work = await admission.issueWorkTicket({ difficulty: 8, binding: IP_A });
    const solution = await pow.solveWorkChallenge(pow.parseWorkChallenge(work));
    const res = await admission.verifyWorkSolution({ ticket: work.ticket, solution, binding: IP_B });
    assert.equal(res.reason, 'ticket_binding_mismatch');
  });

  it('rejects expired tickets', async () => {
    const work = await admission.issueWorkTicket({ difficulty: 6, binding: IP_A, ttlMs: 5_000 });
    const solution = await pow.solveWorkChallenge(pow.parseWorkChallenge(work));
    const realNow = Date.now;
    try {
      Date.now = () => realNow() + 60_000;
      const res = await admission.verifyWorkSolution({ ticket: work.ticket, solution, binding: IP_A });
      assert.equal(res.reason, 'ticket_expired');
    } finally {
      Date.now = realNow;
    }
  });

  it('accepts each solved ticket exactly once (no replay bursts)', async () => {
    const work = await admission.issueWorkTicket({ difficulty: 6, binding: IP_A });
    assert.equal(admission.consumeWorkTicketOnce(work.ticket), true);
    assert.equal(admission.consumeWorkTicketOnce(work.ticket), false);
  });

  it('client refuses malformed or absurd challenges from a hostile server', () => {
    assert.equal(pow.parseWorkChallenge(null), null);
    assert.equal(pow.parseWorkChallenge({ ticket: 'x', difficulty: 99 }), null);
    assert.equal(pow.parseWorkChallenge({ ticket: '', difficulty: 8 }), null);
    assert.equal(pow.parseWorkChallenge({ ticket: 'x'.repeat(400), difficulty: 8 }), null);
  });

  it('client gives up within its time budget instead of heating the phone forever', async () => {
    const started = Date.now();
    const res = await pow.solveWorkChallenge({ ticket: 'impossible', difficulty: 24 }, { timeBudgetMs: 1_000 });
    assert.equal(res, null);
    assert.ok(Date.now() - started < 5_000);
  });
});


describe('3. Concurrency cap & cheap pre-filters', () => {
  it('sheds load once the isolate holds maxInFlight heavy operations', () => {
    const releases = [];
    for (let i = 0; i < 3; i += 1) {
      const r = admission.tryAcquireAdmissionSlot(3);
      assert.ok(r);
      releases.push(r);
    }
    assert.equal(admission.tryAcquireAdmissionSlot(3), null);
    assert.equal(admission.getInFlightHeavyOps(), 3);

    releases[0]();
    releases[0](); // double release must not corrupt the counter
    assert.equal(admission.getInFlightHeavyOps(), 2);
    assert.ok(admission.tryAcquireAdmissionSlot(3));
  });

  it('rejects junk identifiers without touching the database', () => {
    assert.equal(admission.isPlausibleLoginIdentifier('10T4-01'), true);
    assert.equal(admission.isPlausibleLoginIdentifier('hs.lop10@gmail.com'), true);
    assert.equal(admission.isPlausibleLoginIdentifier(''), false);
    assert.equal(admission.isPlausibleLoginIdentifier(12345), false);
    assert.equal(admission.isPlausibleLoginIdentifier('x'.repeat(300)), false);
    assert.equal(admission.isPlausibleLoginIdentifier('fake_user_<script>'), false);
    assert.equal(admission.isPlausibleLoginIdentifier('A'.repeat(30)), false);
  });
});

describe('4. auth-gateway wiring (front door runs before DB & PBKDF2)', () => {
  const SRC = fs.readFileSync(path.join(ROOT, 'supabase/functions/auth-gateway/index.ts'), 'utf8');
  const CLIENT_SRC = fs.readFileSync(path.join(ROOT, 'src/lib/server-security.ts'), 'utf8');

  it('runs admission & proof-of-work before any Supabase client is created', () => {
    const frontDoor = SRC.indexOf('Deno.serve(');
    const handler = SRC.indexOf('async function handleAuthGateway(');
    const firstDbClient = SRC.indexOf('createClient(supabaseUrl');
    assert.ok(frontDoor > 0 && handler > frontDoor && firstDbClient > handler);

    const front = SRC.slice(frontDoor, handler);
    assert.match(front, /recordAdmissionHit\(\)/);
    assert.match(front, /verifyWorkSolution\(/);
    assert.match(front, /consumeWorkTicketOnce\(/);
    assert.match(front, /error: 'work_required'/);
    assert.match(front, /tryAcquireAdmissionSlot\(/);
    assert.match(front, /finally \{\s*release\(\);/);
  });

  it('gates every tarpit and per-failure audit write behind `calm`', () => {
    const body = SRC.slice(SRC.indexOf('async function handleAuthGateway('));
    assert.equal(/\n\s+await applyTarpitDelay\(/.test(body), false);
    assert.match(
      body,
      /if \(calm\) await recordSecurityEvent\(privateClient, \{\s*severity: 'warn',\s*eventType: 'login_failed'/,
    );
  });

  it('client transparently solves 428 work_required and retries exactly once', () => {
    assert.match(CLIENT_SRC, /first\.status !== 428/);
    assert.match(CLIENT_SRC, /workTicket: challenge\.ticket, workSolution/);
    const calls = CLIENT_SRC.match(/invokeAuthGatewayWithWork</g) ?? [];
    assert.equal(calls.length, 4, 'definition + login + register + verify_teacher_invite');
  });
});

