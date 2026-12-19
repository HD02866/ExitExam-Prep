/**
 * Phase 18 — Direct Student Registration Verification Suite
 *
 * Strictly executes against `exitexam_migration_test` (never touches `exitexam_prep`).
 * Exercises:
 *  - Direct student registration without email OTP (emailVerified=false, active student, credential, hash-only recovery code)
 *  - Student-only role enforcement & input validation
 *  - Durable, independent recording of failed registration attempts
 *  - Concurrency-safe advisory-locked rate limiting (per-identifier, per-IP, and direct-burst)
 *  - Rate limiting enforced strictly BEFORE expensive password hashing (hashPassword call count = 0)
 *  - Real Better Auth session creation & Next.js cookie propagation verification (redirect /student vs /login fallback)
 *  - Preserved recovery-code reset, login, and unconditional Better Auth /api/auth/sign-up/email block
 *  - Live Next.js HTTP Server Action invocation verifying real Set-Cookie propagation and /student access
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { createConnection } from 'mysql2/promise';
import { config } from 'dotenv';

config({ path: '.env.local' });

const PORT = 3118;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const TARGET_DB = 'exitexam_migration_test';

const rawUrl = process.env.MYSQL_DATABASE_URL;
if (!rawUrl) {
  console.error('❌ MYSQL_DATABASE_URL is not set');
  process.exit(1);
}

const dbUrlObj = new URL(rawUrl);
dbUrlObj.pathname = `/${TARGET_DB}`;
const testDbUrl = dbUrlObj.toString();

process.env.MYSQL_DATABASE_URL = testDbUrl;
process.env.MYSQL_DATABASE = TARGET_DB;
process.env.BETTER_AUTH_URL = BASE_URL;
process.env.NEXT_PUBLIC_APP_URL = BASE_URL;
process.env.BETTER_AUTH_TRUSTED_ORIGINS = BASE_URL;

let passed = 0;
let failed = 0;
const results = [];

function assert(cond, label, detail = '') {
  if (cond) {
    passed++;
    results.push(`  ✅ PASS: ${label}`);
  } else {
    failed++;
    results.push(`  ❌ FAIL: ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

function extractSessionCookie(res) {
  const setCookies =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : [res.headers.get('set-cookie')].filter(Boolean);
  for (const raw of setCookies) {
    const firstPart = raw.split(';')[0];
    if (
      firstPart.startsWith('exitexam.session_token=') ||
      firstPart.startsWith('__Secure-exitexam.session_token=')
    ) {
      return firstPart;
    }
  }
  return null;
}

async function waitForServer(timeoutMs = 35000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE_URL}/api/auth/get-session`, { redirect: 'manual' });
      if (res.status === 200) return true;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

function findRegisterStudentActionId(repoRoot) {
  const manifestPath = path.join(repoRoot, '.next/server/server-reference-manifest.json');
  if (!fs.existsSync(manifestPath)) return null;
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const nodeEntries = manifest?.node || {};
  for (const [id, entry] of Object.entries(nodeEntries)) {
    const name = entry?.exportedName || entry?.exportName || '';
    const workers = Object.keys(entry?.workers || {});
    if (name === 'registerStudent' && workers.some((w) => w.includes('register'))) {
      return id;
    }
  }
  for (const [id, entry] of Object.entries(nodeEntries)) {
    if ((entry?.exportedName || entry?.exportName) === 'registerStudent') {
      return id;
    }
  }
  return null;
}

const repoRoot = process.cwd();
const tmpBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exitexam-p18-'));
const tmpTsConfigPath = path.join(tmpBuildDir, 'tsconfig.json');

fs.writeFileSync(
  tmpTsConfigPath,
  JSON.stringify(
    {
      compilerOptions: {
        outDir: tmpBuildDir,
        rootDir: path.join(repoRoot, 'src'),
        baseUrl: repoRoot,
        paths: { '@/*': ['src/*'] },
        module: 'commonjs',
        moduleResolution: 'node',
        target: 'es2022',
        esModuleInterop: true,
        skipLibCheck: true,
        strict: true,
        noEmit: false,
        incremental: false,
      },
      include: [
        path.join(repoRoot, 'src/actions/auth.ts'),
        path.join(repoRoot, 'src/lib/auth-challenges.ts'),
      ],
    },
    null,
    2
  )
);

const compileRes = spawnSync(
  process.execPath,
  ['./node_modules/typescript/bin/tsc', '-p', tmpTsConfigPath],
  { encoding: 'utf8', windowsHide: true }
);
if (compileRes.status !== 0) {
  console.error('❌ Compile failed:', compileRes.stdout, compileRes.stderr);
  fs.rmSync(tmpBuildDir, { recursive: true, force: true });
  process.exit(1);
}

const require = createRequire(import.meta.url);
const Module = require('module');

let currentRequestCookie = '';
let currentRequestHeaders = {};
let mockCookieStore = new Map();
let enableCookiePropagation = false;
let hashPasswordCalls = 0;

const origResolveFilename = Module._resolveFilename;
const origLoad = Module._load;

Module._resolveFilename = function (request, parent, isMain, options) {
  if (request.startsWith('@/')) {
    return origResolveFilename.call(
      this,
      path.join(tmpBuildDir, request.slice(2)),
      parent,
      isMain,
      options
    );
  }
  try {
    return origResolveFilename.call(this, request, parent, isMain, options);
  } catch (err) {
    if (err?.code === 'MODULE_NOT_FOUND' && !request.startsWith('.') && !path.isAbsolute(request)) {
      return origResolveFilename.call(this, request, parent, isMain, {
        ...options,
        paths: [path.join(repoRoot, 'node_modules'), ...(options?.paths || [])],
      });
    }
    throw err;
  }
};

Module._load = function (request, parent, isMain) {
  if (request === 'better-auth/crypto') {
    const actual = origLoad.call(this, request, parent, isMain);
    return {
      ...actual,
      hashPassword: async (...args) => {
        hashPasswordCalls++;
        return await actual.hashPassword(...args);
      },
    };
  }
  if (request === 'next/headers') {
    return {
      headers: async () => {
        const h = new Headers();
        if (currentRequestCookie) h.set('cookie', currentRequestCookie);
        for (const [k, v] of Object.entries(currentRequestHeaders)) {
          if (v !== undefined && v !== null) h.set(k, String(v));
        }
        return h;
      },
      cookies: async () => ({
        get: (name) => {
          if (enableCookiePropagation && mockCookieStore.has(name)) {
            return { name, value: mockCookieStore.get(name) };
          }
          const m = currentRequestCookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
          return m ? { name, value: m[1] } : undefined;
        },
        set: (name, value) => {
          if (enableCookiePropagation) {
            mockCookieStore.set(name, value);
          }
        },
      }),
    };
  }
  if (request === 'next/cache') return { revalidatePath: () => {}, revalidateTag: () => {} };
  if (request === 'next/navigation') {
    return {
      redirect: (url) => {
        const err = new Error(`NEXT_REDIRECT:${url}`);
        err.digest = `NEXT_REDIRECT;replace;${url};307`;
        throw err;
      },
      notFound: () => {
        throw new Error('NEXT_NOT_FOUND');
      },
    };
  }
  return origLoad.call(this, request, parent, isMain);
};

const { mysqlPool } = require(path.join(tmpBuildDir, 'db/mysql'));
const authActions = require(path.join(tmpBuildDir, 'actions/auth'));
const challengeLib = require(path.join(tmpBuildDir, 'lib/auth-challenges'));

let conn = null;
let serverProc = null;
let serverLogs = '';
const runTag = `${Date.now()}`;
const createdUserIds = [];
const createdChallengeIdentifiers = [];
const createdChallengeIps = [];
let createdDeptId = null;

try {
  conn = await createConnection({ uri: testDbUrl, connectTimeout: 30000 });
  const [[dbRow]] = await conn.query('SELECT DATABASE() AS db');
  assert(
    dbRow?.db === TARGET_DB,
    `0. Strictly bound to isolated test DB (${TARGET_DB})`,
    `got=${dbRow?.db}`
  );
  if (dbRow?.db !== TARGET_DB) {
    throw new Error(`Refusing to run outside ${TARGET_DB}`);
  }

  // Create synthetic active department for testing
  createdDeptId = randomUUID();
  const deptCode = `P18D${runTag.slice(-4)}`;
  await conn.query(
    'INSERT INTO `departments` (id, name, code, description, is_active) VALUES (?, ?, ?, ?, 1)',
    [createdDeptId, `Phase 18 Dept ${runTag}`, deptCode, 'Synthetic test dept']
  );

  // ── 1. Static safety & preservation checks ────────────────────────────────
  const registerFormSrc = fs.readFileSync(
    path.join(repoRoot, 'src/app/(auth)/register/RegisterForm.tsx'),
    'utf8'
  );
  const authLibSrc = fs.readFileSync(path.join(repoRoot, 'src/lib/auth.ts'), 'utf8');
  const authActionsSrc = fs.readFileSync(path.join(repoRoot, 'src/actions/auth.ts'), 'utf8');

  assert(
    !registerFormSrc.includes('requestRegistrationOtp') &&
      !registerFormSrc.includes('name="otp"') &&
      registerFormSrc.includes('Public registration is strictly for students') &&
      registerFormSrc.includes('acknowledgedSaved') &&
      registerFormSrc.includes('Copy Recovery Code') &&
      registerFormSrc.includes('Continue to Sign In'),
    '1.1 RegisterForm removes OTP flow, preserves student notice, recovery acknowledgement, and login fallback label'
  );

  assert(
    authLibSrc.includes('disableSignUp: true') &&
      authLibSrc.includes("context?.path?.startsWith('/sign-up')") &&
      authLibSrc.includes('nextCookies(),'),
    '1.2 Better Auth preserves disableSignUp, unconditional /sign-up block, and nextCookies plugin'
  );

  assert(
    authActionsSrc.indexOf('consumeDirectRegistrationRateLimit') <
      authActionsSrc.indexOf('const passwordHash = await hashPassword(password);') &&
      authActionsSrc.includes('export async function requestOwnEmailVerification') &&
      authActionsSrc.includes('export async function requestPasswordReset') &&
      authActionsSrc.includes('export async function resetPasswordWithToken') &&
      authActionsSrc.includes('export async function resetPasswordWithRecoveryCode') &&
      authActionsSrc.includes('export async function regenerateOwnRecoveryCode'),
    '1.3 registerStudent applies durable rate limit before hashPassword and preserves existing auth flows'
  );

  // ── 2. Role escalation & validation happen before hashing ─────────────────
  hashPasswordCalls = 0;
  const escEmail = `p18-esc-${runTag}@example.com`;
  const escFd = new FormData();
  escFd.set('fullName', 'Role Escalation');
  escFd.set('email', escEmail);
  escFd.set('password', 'StrongPass!123');
  escFd.set('role', 'admin');
  const escRes = await authActions.registerStudent(null, escFd);

  const instEscFd = new FormData();
  instEscFd.set('fullName', 'Instructor Escalation');
  instEscFd.set('email', `p18-instesc-${runTag}@example.com`);
  instEscFd.set('password', 'StrongPass!123');
  instEscFd.set('role', 'instructor');
  const instEscRes = await authActions.registerStudent(null, instEscFd);

  const badEmailFd = new FormData();
  badEmailFd.set('fullName', 'Bad Email');
  badEmailFd.set('email', 'not-an-email');
  badEmailFd.set('password', 'StrongPass!123');
  const badEmailRes = await authActions.registerStudent(null, badEmailFd);

  const shortPwFd = new FormData();
  shortPwFd.set('fullName', 'Short Password');
  shortPwFd.set('email', `p18-short-${runTag}@example.com`);
  shortPwFd.set('password', '123');
  const shortPwRes = await authActions.registerStudent(null, shortPwFd);

  assert(
    Boolean(escRes.error) &&
      Boolean(instEscRes.error) &&
      Boolean(badEmailRes.error) &&
      Boolean(shortPwRes.error) &&
      hashPasswordCalls === 0,
    '2.1 Role escalation and input validation fail cleanly without invoking hashPassword',
    `hashPasswordCalls=${hashPasswordCalls}`
  );

  // ── 3. Direct registration WITHOUT cookie propagation -> safe /login fallback ──
  enableCookiePropagation = false;
  mockCookieStore.clear();
  currentRequestCookie = '';
  const fallbackEmail = `p18.fallback.${runTag}@gmail.com`;
  const fallbackUser = `p18fb_${runTag.slice(-6)}`;
  const fallbackPass = `P18Pass!${runTag}`;
  createdChallengeIdentifiers.push(fallbackEmail);

  const fbFd = new FormData();
  fbFd.set('fullName', `Phase 18 Fallback ${runTag}`);
  fbFd.set('email', fallbackEmail);
  fbFd.set('username', fallbackUser);
  fbFd.set('password', fallbackPass);
  fbFd.set('departmentId', createdDeptId);

  const fbRes = await authActions.registerStudent(null, fbFd);
  const [[fbDbUser]] = await conn.query(
    'SELECT u.id, u.email_verified, u.username, p.role, p.account_status, p.department_id FROM `user` u JOIN `profiles` p ON p.id = u.id WHERE u.email = ?',
    [fallbackEmail]
  );
  if (fbDbUser?.id) createdUserIds.push(fbDbUser.id);
  const [[fbAcct]] = await conn.query(
    'SELECT provider_id, password FROM `account` WHERE user_id = ?',
    [fbDbUser?.id || '']
  );
  const [[fbRec]] = await conn.query(
    'SELECT id, code_hash FROM `recovery_codes` WHERE user_id = ?',
    [fbDbUser?.id || '']
  );

  assert(
    fbRes.success === true &&
      fbRes.sessionEstablished === false &&
      typeof fbRes.redirectTo === 'string' &&
      fbRes.redirectTo.startsWith('/login?') &&
      /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(fbRes.recoveryCode || '') &&
      fbDbUser?.role === 'student' &&
      fbDbUser?.account_status === 'active' &&
      fbDbUser?.department_id === createdDeptId &&
      Boolean(fbDbUser?.email_verified) === false &&
      fbAcct?.provider_id === 'credential' &&
      Boolean(fbAcct?.password) &&
      Boolean(fbRec?.code_hash) &&
      fbRec.code_hash !== fbRes.recoveryCode &&
      !fbRec.code_hash.includes((fbRes.recoveryCode || '').replace(/-/g, '')),
    '3.1 Unpropagated cookie preserves account/recovery code, sets emailVerified=false & hash-only storage, and falls back to /login',
    JSON.stringify({
      success: fbRes.success,
      sessionEstablished: fbRes.sessionEstablished,
      redirectTo: fbRes.redirectTo,
      emailVerified: fbDbUser?.email_verified,
      role: fbDbUser?.role,
    })
  );

  // ── 4. Wrong/stale cookie MUST NOT fool session verification -> /login fallback ──
  enableCookiePropagation = true;
  mockCookieStore.clear();
  mockCookieStore.set('exitexam.session_token', 'stale-wrong-token.fakesig');
  const staleEmail = `p18.stale.${runTag}@gmail.com`;
  const staleUser = `p18st_${runTag.slice(-6)}`;
  const stalePass = `P18Stale!${runTag}`;
  createdChallengeIdentifiers.push(staleEmail);

  const staleFd = new FormData();
  staleFd.set('fullName', `Phase 18 Stale Cookie ${runTag}`);
  staleFd.set('email', staleEmail);
  staleFd.set('username', staleUser);
  staleFd.set('password', stalePass);
  staleFd.set('departmentId', createdDeptId);

  const staleRes = await authActions.registerStudent(null, staleFd);
  const [[staleDbUser]] = await conn.query(
    'SELECT id, email_verified FROM `user` WHERE email = ?',
    [staleEmail]
  );
  if (staleDbUser?.id) createdUserIds.push(staleDbUser.id);
  const [[staleSessionRow]] = await conn.query(
    'SELECT id, token FROM `session` WHERE user_id = ? ORDER BY created_at DESC LIMIT 1',
    [staleDbUser?.id || '']
  );

  assert(
    staleRes.success === true &&
      staleRes.sessionEstablished === false &&
      typeof staleRes.redirectTo === 'string' &&
      staleRes.redirectTo.startsWith('/login?') &&
      Boolean(staleRes.recoveryCode) &&
      Boolean(staleSessionRow?.token),
    '4.1 Stale/mismatched cookie rejects /student redirect and falls back safely to /login while preserving account & recovery code',
    JSON.stringify({
      sessionEstablished: staleRes.sessionEstablished,
      redirectTo: staleRes.redirectTo,
      hasSessionRow: Boolean(staleSessionRow?.token),
    })
  );

  // ── 5. Durable failed-attempt recording & rate limit BEFORE hashPassword ──
  const rlEmail = `p18.rl.${runTag}@example.com`;
  createdChallengeIdentifiers.push(rlEmail);
  // First create an account so duplicate-email failures happen repeatedly
  const rlSeedFd = new FormData();
  rlSeedFd.set('fullName', 'RL Seed Student');
  rlSeedFd.set('email', rlEmail);
  rlSeedFd.set('username', `p18rl_${runTag.slice(-6)}`);
  rlSeedFd.set('password', `RlPass!${runTag}`);
  const rlSeedRes = await authActions.registerStudent(null, rlSeedFd);
  const [[rlSeedUser]] = await conn.query('SELECT id FROM `user` WHERE email = ?', [rlEmail]);
  if (rlSeedUser?.id) createdUserIds.push(rlSeedUser.id);

  // Now submit 9 duplicate-email attempts (total 10 allowed per identifier)
  let dupErrors = 0;
  for (let i = 0; i < 9; i++) {
    const dupFd = new FormData();
    dupFd.set('fullName', 'Dup Attempt');
    dupFd.set('email', rlEmail);
    dupFd.set('password', `RlPass!${runTag}`);
    const dupRes = await authActions.registerStudent(null, dupFd);
    if (dupRes.error && dupRes.error.includes('already exists')) dupErrors++;
  }

  const [[rlCountRow]] = await conn.query(
    'SELECT COUNT(*) AS cnt FROM `auth_challenges` WHERE purpose = "student_register" AND identifier = ?',
    [rlEmail]
  );

  // Attempt 11 MUST be blocked by rate limiter BEFORE hashPassword runs!
  hashPasswordCalls = 0;
  const blockedFd = new FormData();
  blockedFd.set('fullName', 'Blocked Attempt');
  blockedFd.set('email', rlEmail);
  blockedFd.set('password', `RlPass!${runTag}`);
  const blockedRes = await authActions.registerStudent(null, blockedFd);

  assert(
    rlSeedRes.success === true &&
      dupErrors === 9 &&
      Number(rlCountRow?.cnt) === 10 &&
      Boolean(blockedRes.error?.includes('Too many registration requests')) &&
      hashPasswordCalls === 0,
    '5.1 Failed duplicate-email attempts persist durably and rate limit blocks attempt 11 BEFORE hashPassword',
    JSON.stringify({
      dupErrors,
      recorded: Number(rlCountRow?.cnt),
      blockedError: blockedRes.error,
      hashPasswordCalls,
    })
  );

  // Also test duplicate-username and nonexistent-department attempts persist independently
  const failTrackEmail = `p18.failtrack.${runTag}@example.com`;
  createdChallengeIdentifiers.push(failTrackEmail);
  const dupUserFd = new FormData();
  dupUserFd.set('fullName', 'Dup User Attempt');
  dupUserFd.set('email', failTrackEmail);
  dupUserFd.set('username', `p18rl_${runTag.slice(-6)}`);
  dupUserFd.set('password', `RlPass!${runTag}`);
  const dupUserRes = await authActions.registerStudent(null, dupUserFd);

  const badDeptFd = new FormData();
  badDeptFd.set('fullName', 'Bad Dept Attempt');
  badDeptFd.set('email', failTrackEmail);
  badDeptFd.set('password', `RlPass!${runTag}`);
  badDeptFd.set('departmentId', randomUUID());
  const badDeptRes = await authActions.registerStudent(null, badDeptFd);

  const [[ftCountRow]] = await conn.query(
    'SELECT COUNT(*) AS cnt FROM `auth_challenges` WHERE purpose = "student_register" AND identifier = ?',
    [failTrackEmail]
  );

  assert(
    Boolean(dupUserRes.error?.includes('username is already taken')) &&
      Boolean(badDeptRes.error?.includes('department does not exist')) &&
      Number(ftCountRow?.cnt) === 2,
    '5.2 Duplicate-username and invalid-department failures record durable rate-limit rows independently',
    JSON.stringify({
      dupUserError: dupUserRes.error,
      badDeptError: badDeptRes.error,
      recorded: Number(ftCountRow?.cnt),
    })
  );

  // ── 6. Concurrency-safe rate limiting (per-identifier, per-IP, direct burst) ──
  const concId = `p18.conc.${runTag}@example.com`;
  createdChallengeIdentifiers.push(concId);
  const concIdResults = await Promise.all(
    Array.from({ length: 15 }, () =>
      challengeLib.consumeDirectRegistrationRateLimit({
        identifier: concId,
        ipAddress: `198.51.100.${Number(runTag.slice(-2)) % 200 || 10}`,
        maxPerIdentifier: 10,
        maxPerIp: 50,
      })
    )
  );
  createdChallengeIps.push(`198.51.100.${Number(runTag.slice(-2)) % 200 || 10}`);
  const concIdAllowed = concIdResults.filter((r) => r.allowed).length;
  const [[concIdCount]] = await conn.query(
    'SELECT COUNT(*) AS cnt FROM `auth_challenges` WHERE purpose = "student_register" AND identifier = ?',
    [concId]
  );

  const concIp = `203.0.113.${Number(runTag.slice(-2)) % 200 || 20}`;
  createdChallengeIps.push(concIp);
  const concIpEmails = Array.from({ length: 10 }, (_, i) => `p18.cip.${i}.${runTag}@example.com`);
  createdChallengeIdentifiers.push(...concIpEmails);
  const concIpResults = await Promise.all(
    concIpEmails.map((em) =>
      challengeLib.consumeDirectRegistrationRateLimit({
        identifier: em,
        ipAddress: concIp,
        maxPerIdentifier: 10,
        maxPerIp: 4,
      })
    )
  );
  const concIpAllowed = concIpResults.filter((r) => r.allowed).length;
  const [[concIpCount]] = await conn.query(
    'SELECT COUNT(*) AS cnt FROM `auth_challenges` WHERE purpose = "student_register" AND requested_ip = ?',
    [concIp]
  );

  const [[existingNullIpRow]] = await conn.query(
    'SELECT COUNT(*) AS cnt FROM `auth_challenges` WHERE purpose = "student_register" AND requested_ip IS NULL'
  );
  const burstLimit = Number(existingNullIpRow?.cnt ?? 0) + 3;
  const concBurstEmails = Array.from({ length: 8 }, (_, i) => `p18.cb.${i}.${runTag}@example.com`);
  createdChallengeIdentifiers.push(...concBurstEmails);
  const concBurstResults = await Promise.all(
    concBurstEmails.map((em) =>
      challengeLib.consumeDirectRegistrationRateLimit({
        identifier: em,
        ipAddress: null,
        maxPerIdentifier: 10,
        maxPerIp: 30,
        maxDirectBurst: burstLimit,
      })
    )
  );
  const concBurstAllowed = concBurstResults.filter((r) => r.allowed).length;

  assert(
    concIdAllowed === 10 &&
      Number(concIdCount?.cnt) === 10 &&
      concIpAllowed === 4 &&
      Number(concIpCount?.cnt) === 4 &&
      concBurstAllowed === 3,
    '6.1 Advisory-locked rate limiter strictly enforces concurrent per-identifier (10/15), per-IP (4/10), and direct-burst (3/8) caps',
    JSON.stringify({
      concIdAllowed,
      concIdDb: Number(concIdCount?.cnt),
      concIpAllowed,
      concIpDb: Number(concIpCount?.cnt),
      concBurstAllowed,
    })
  );

  // ── 7. Preserved recovery-code reset flow (single-use + session revocation) ──
  const newFallbackPass = `P18Reset!${runTag}`;
  createdChallengeIdentifiers.push(fallbackEmail);
  const resetFd = new FormData();
  resetFd.set('identifier', fallbackEmail);
  resetFd.set('recoveryCode', fbRes.recoveryCode);
  resetFd.set('password', newFallbackPass);
  resetFd.set('confirmPassword', newFallbackPass);
  const resetRes = await authActions.resetPasswordWithRecoveryCode(null, resetFd);

  const replayFd = new FormData();
  replayFd.set('identifier', fallbackEmail);
  replayFd.set('recoveryCode', fbRes.recoveryCode);
  replayFd.set('password', `Replay!${runTag}`);
  replayFd.set('confirmPassword', `Replay!${runTag}`);
  const replayRes = await authActions.resetPasswordWithRecoveryCode(null, replayFd);

  assert(
    resetRes.success === true && Boolean(replayRes.error),
    '7.1 Issued recovery code resets password once and rejects replay',
    JSON.stringify({ resetSuccess: resetRes.success, replayError: replayRes.error })
  );

  // ── 8. Live Next.js HTTP verification (direct signup block, login, REAL Server Action) ──
  serverProc = spawn(
    process.execPath,
    ['./node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(PORT)],
    {
      env: {
        ...process.env,
        MYSQL_DATABASE_URL: testDbUrl,
        MYSQL_DATABASE: TARGET_DB,
        BETTER_AUTH_URL: BASE_URL,
        NEXT_PUBLIC_APP_URL: BASE_URL,
        BETTER_AUTH_TRUSTED_ORIGINS: BASE_URL,
        PORT: String(PORT),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }
  );
  serverProc.stdout.on('data', (d) => {
    serverLogs = (serverLogs + d.toString()).slice(-15000);
  });
  serverProc.stderr.on('data', (d) => {
    serverLogs = (serverLogs + d.toString()).slice(-15000);
  });

  const ready = await waitForServer();
  assert(ready, `8.1 Temporary Next.js production server started on ${BASE_URL}`);
  if (!ready) {
    throw new Error('Temporary Next.js server failed to start');
  }

  const regPageRes = await fetch(`${BASE_URL}/register`);
  const regPageHtml = await regPageRes.text();
  assert(
    regPageRes.status === 200 &&
      regPageHtml.includes('Student Registration') &&
      !regPageHtml.includes('Send Verification Code') &&
      !regPageHtml.includes('name="otp"'),
    '8.2 GET /register renders direct registration UI without email OTP controls'
  );

  const directSignUpRes = await fetch(`${BASE_URL}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
    body: JSON.stringify({
      name: 'Direct Bypass Attempt',
      email: `p18-direct-${runTag}@gmail.com`,
      password: fallbackPass,
      role: 'admin',
    }),
  });
  const [[directBypassRow]] = await conn.query('SELECT id FROM `user` WHERE email = ?', [
    `p18-direct-${runTag}@gmail.com`,
  ]);
  assert(
    (directSignUpRes.status === 400 || directSignUpRes.status === 403) && !directBypassRow,
    '8.3 Direct Better Auth POST /api/auth/sign-up/email remains unconditionally blocked',
    `status=${directSignUpRes.status}`
  );

  // Sign in via real Better Auth using password updated via recovery code
  const signInRes = await fetch(`${BASE_URL}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
    body: JSON.stringify({ email: fallbackEmail, password: newFallbackPass }),
  });
  const signInCookie = extractSessionCookie(signInRes);
  const sessJson = await fetch(`${BASE_URL}/api/auth/get-session`, {
    headers: signInCookie ? { Cookie: signInCookie } : {},
  }).then((r) => r.json());
  const studentPortalRes = await fetch(`${BASE_URL}/student`, {
    headers: signInCookie ? { Cookie: signInCookie } : {},
    redirect: 'manual',
  });
  const unauthPortalRes = await fetch(`${BASE_URL}/student`, { redirect: 'manual' });

  assert(
    signInRes.status === 200 &&
      Boolean(signInCookie) &&
      sessJson?.user?.email === fallbackEmail &&
      studentPortalRes.status === 200 &&
      unauthPortalRes.status >= 300 &&
      (unauthPortalRes.headers.get('location') || '').includes('/login'),
    '8.4 Post-recovery Better Auth login sets cookie and grants /student access while unauth redirects',
    JSON.stringify({
      signInStatus: signInRes.status,
      hasCookie: Boolean(signInCookie),
      portalStatus: studentPortalRes.status,
      unauthStatus: unauthPortalRes.status,
    })
  );

  // Real HTTP Next.js Server Action invocation against /register
  const actionId = findRegisterStudentActionId(repoRoot);
  if (actionId) {
    const httpEmail = `p18.http.${runTag}@gmail.com`;
    const httpUser = `p18ht_${runTag.slice(-6)}`;
    const httpPass = `P18Http!${runTag}`;
    createdChallengeIdentifiers.push(httpEmail);

    const exactForm = new FormData();
    exactForm.append('_1_fullName', `Phase 18 HTTP Action ${runTag}`);
    exactForm.append('_1_email', httpEmail);
    exactForm.append('_1_username', httpUser);
    exactForm.append('_1_password', httpPass);
    exactForm.append('_1_departmentId', createdDeptId);
    exactForm.append('0', JSON.stringify([null, '$K1']));

    const actionRes = await fetch(`${BASE_URL}/register`, {
      method: 'POST',
      headers: {
        'Next-Action': actionId,
        Origin: BASE_URL,
        Accept: 'text/x-component',
      },
      body: exactForm,
    });
    const actionBody = await actionRes.text();
    const actionCookie = extractSessionCookie(actionRes);

    const [[httpUserRow]] = await conn.query(
      'SELECT u.id, u.email_verified, p.role, p.account_status FROM `user` u JOIN `profiles` p ON p.id = u.id WHERE u.email = ?',
      [httpEmail]
    );
    if (httpUserRow?.id) createdUserIds.push(httpUserRow.id);

    const actionSessJson = actionCookie
      ? await fetch(`${BASE_URL}/api/auth/get-session`, {
          headers: { Cookie: actionCookie },
        }).then((r) => r.json())
      : null;
    const actionPortalRes = actionCookie
      ? await fetch(`${BASE_URL}/student`, {
          headers: { Cookie: actionCookie },
          redirect: 'manual',
        })
      : { status: 0 };

    assert(
      actionRes.status === 200 &&
        actionBody.includes('"sessionEstablished":true') &&
        actionBody.includes('"redirectTo":"/student"') &&
        Boolean(actionCookie) &&
        Boolean(httpUserRow?.id) &&
        Boolean(httpUserRow?.email_verified) === false &&
        httpUserRow?.role === 'student' &&
        httpUserRow?.account_status === 'active' &&
        actionSessJson?.user?.email === httpEmail &&
        actionPortalRes.status === 200,
      '8.5 Live Next.js Server Action propagates real Set-Cookie, establishes verified session, and allows GET /student (200)',
      JSON.stringify({
        actionStatus: actionRes.status,
        hasCookie: Boolean(actionCookie),
        sessionEmail: actionSessJson?.user?.email,
        portalStatus: actionPortalRes.status,
        hasRedirect: actionBody.includes('"redirectTo":"/student"'),
        hasEstablished: actionBody.includes('"sessionEstablished":true'),
      })
    );
  } else {
    assert(false, '8.5 Located compiled registerStudent Server Action ID in manifest');
  }
} finally {
  if (serverProc && !serverProc.killed) {
    serverProc.kill();
  }
  if (conn) {
    try {
      for (const uid of createdUserIds) {
        await conn.query('DELETE FROM `user` WHERE id = ?', [uid]);
      }
      if (createdDeptId) {
        await conn.query('DELETE FROM `departments` WHERE id = ?', [createdDeptId]);
      }
      if (createdChallengeIdentifiers.length > 0) {
        await conn.query('DELETE FROM `auth_challenges` WHERE identifier IN (?)', [
          createdChallengeIdentifiers,
        ]);
      }
      if (createdChallengeIps.length > 0) {
        await conn.query('DELETE FROM `auth_challenges` WHERE requested_ip IN (?)', [
          createdChallengeIps,
        ]);
      }
      const [[leftUsers]] = await conn.query(
        'SELECT COUNT(*) AS cnt FROM `user` WHERE email LIKE ?',
        [`%${runTag}%`]
      );
      const [[leftChallenges]] = await conn.query(
        'SELECT COUNT(*) AS cnt FROM `auth_challenges` WHERE identifier LIKE ?',
        [`%${runTag}%`]
      );
      assert(
        Number(leftUsers?.cnt) === 0 && Number(leftChallenges?.cnt) === 0,
        '9. Cleanup removed all synthetic Phase 18 test users and challenge rows',
        `leftUsers=${leftUsers?.cnt}, leftChallenges=${leftChallenges?.cnt}`
      );
    } catch (cleanErr) {
      console.error('Cleanup warning:', cleanErr);
      failed++;
    }
    await conn.end();
  }
  await mysqlPool.end().catch(() => {});
  fs.rmSync(tmpBuildDir, { recursive: true, force: true });
}

console.log('\n========== PHASE 18 DIRECT REGISTRATION VERIFICATION ==========');
for (const line of results) console.log(line);
console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
if (failed > 0 && serverLogs.trim()) {
  console.error('Temporary server logs (tail):\n', serverLogs.slice(-4000));
}
process.exit(failed > 0 ? 1 : 0);
