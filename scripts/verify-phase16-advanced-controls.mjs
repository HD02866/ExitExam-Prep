/**
 * Phase 16 — Advanced Examination Controls, Terminated Recovery & Internal Communication
 *
 * Strictly executes against isolated DB `exitexam_migration_test` (never touches `exitexam_prep`).
 * Preserves existing fixtures/accounts and cleans up ONLY synthetic Phase 16 test records.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { createConnection } from 'mysql2/promise';
import { config } from 'dotenv';
import { seedTestUser } from './_test-seed.mjs';

config({ path: '.env.local' });

const PORT = 3110;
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
    if (firstPart.startsWith('exitexam.session_token=')) return firstPart;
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

const tmpBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exitexam-p16-'));
const repoRoot = process.cwd();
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
        path.join(repoRoot, 'src/actions/departments.ts'),
        path.join(repoRoot, 'src/actions/courses.ts'),
        path.join(repoRoot, 'src/actions/instructors.ts'),
        path.join(repoRoot, 'src/actions/exams.ts'),
        path.join(repoRoot, 'src/actions/questions.ts'),
        path.join(repoRoot, 'src/actions/attempts.ts'),
        path.join(repoRoot, 'src/actions/integrity.ts'),
        path.join(repoRoot, 'src/actions/messages.ts'),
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
    if (
      err?.code === 'MODULE_NOT_FOUND' &&
      !request.startsWith('.') &&
      !path.isAbsolute(request)
    ) {
      return origResolveFilename.call(this, request, parent, isMain, {
        ...options,
        paths: [path.join(repoRoot, 'node_modules'), ...(options?.paths || [])],
      });
    }
    throw err;
  }
};

Module._load = function (request, parent, isMain) {
  if (request === 'next/headers') {
    return {
      headers: () => {
        const h = new Headers();
        if (currentRequestCookie) h.set('cookie', currentRequestCookie);
        return h;
      },
      cookies: () => ({
        get: (name) => {
          const m = currentRequestCookie.match(new RegExp(`${name}=([^;]+)`));
          return m ? { name, value: m[1] } : undefined;
        },
        set: () => {},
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
const deptActions = require(path.join(tmpBuildDir, 'actions/departments'));
const instActions = require(path.join(tmpBuildDir, 'actions/instructors'));
const examActions = require(path.join(tmpBuildDir, 'actions/exams'));
const questionActions = require(path.join(tmpBuildDir, 'actions/questions'));
const attemptActions = require(path.join(tmpBuildDir, 'actions/attempts'));
const integrityActions = require(path.join(tmpBuildDir, 'actions/integrity'));
const msgActions = require(path.join(tmpBuildDir, 'actions/messages'));
const integrityReviewLib = require(path.join(tmpBuildDir, 'lib/db/exam-integrity-review'));

const runTag = randomUUID().slice(0, 8);
const createdUserIds = [];
const createdDeptIds = [];
const createdExamIds = [];
const createdConvIds = [];
let serverProc = null;
let conn = null;

console.log('\n=== Phase 16 Verification: Exam Controls, Retakes, Policies & Messaging ===\n');

try {
  conn = await createConnection({ uri: testDbUrl, connectTimeout: 30000, timezone: 'Z' });
  const [[dbRow]] = await conn.query('SELECT DATABASE() AS db');
  assert(
    dbRow.db === TARGET_DB,
    `Isolated test database verified (${TARGET_DB})`
  );

  serverProc = spawn(
    process.execPath,
    ['./node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(PORT)],
    {
      env: {
        ...process.env,
        MYSQL_DATABASE_URL: testDbUrl,
        BETTER_AUTH_URL: BASE_URL,
        NEXT_PUBLIC_APP_URL: BASE_URL,
        BETTER_AUTH_TRUSTED_ORIGINS: BASE_URL,
        PORT: String(PORT),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }
  );

  const ready = await waitForServer();
  assert(ready, `Next.js production server started cleanly on ${BASE_URL}`);
  if (!ready) throw new Error('Production server failed to become ready');

  // Snapshot all pre-existing profiles before seeding synthetic Phase 16 accounts
  const [preExistingProfiles] = await conn.query(
    'SELECT id, email, role, account_status FROM `profiles` ORDER BY id ASC'
  );
  const preExistingSnapshot = JSON.stringify(preExistingProfiles);

  const pw = 'Phase16Pass!2026';
  const admin = await seedTestUser({
    conn,
    baseUrl: BASE_URL,
    name: `P16 Admin ${runTag}`,
    email: `p16-admin-${runTag}@example.com`,
    password: pw,
    role: 'admin',
    extractSessionCookie,
  });
  createdUserIds.push(admin.id);

  // Admin creates CS and EE departments
  currentRequestCookie = admin.cookie;
  const csFd = new FormData();
  csFd.set('name', `P16 Computer Science ${runTag}`);
  csFd.set('code', `P16CS${runTag.slice(0, 4).toUpperCase()}`);
  await deptActions.createDepartment(null, csFd);
  const [[csDept]] = await conn.query('SELECT id, code FROM `departments` WHERE code = ?', [
    `P16CS${runTag.slice(0, 4).toUpperCase()}`,
  ]);
  createdDeptIds.push(csDept.id);

  const eeFd = new FormData();
  eeFd.set('name', `P16 Electrical Eng ${runTag}`);
  eeFd.set('code', `P16EE${runTag.slice(0, 4).toUpperCase()}`);
  await deptActions.createDepartment(null, eeFd);
  const [[eeDept]] = await conn.query('SELECT id, code FROM `departments` WHERE code = ?', [
    `P16EE${runTag.slice(0, 4).toUpperCase()}`,
  ]);
  createdDeptIds.push(eeDept.id);

  const [instA, instB, stuA, stuB] = await Promise.all([
    seedTestUser({
      conn,
      baseUrl: BASE_URL,
      name: `P16 CS Instructor ${runTag}`,
      email: `p16-inst-a-${runTag}@example.com`,
      password: pw,
      role: 'instructor',
      extractSessionCookie,
    }),
    seedTestUser({
      conn,
      baseUrl: BASE_URL,
      name: `P16 EE Instructor ${runTag}`,
      email: `p16-inst-b-${runTag}@example.com`,
      password: pw,
      role: 'instructor',
      extractSessionCookie,
    }),
    seedTestUser({
      conn,
      baseUrl: BASE_URL,
      name: `P16 Student One ${runTag}`,
      email: `p16-stu-a-${runTag}@example.com`,
      password: pw,
      role: 'student',
      departmentId: csDept.id,
      extractSessionCookie,
    }),
    seedTestUser({
      conn,
      baseUrl: BASE_URL,
      name: `P16 Student Two ${runTag}`,
      email: `p16-stu-b-${runTag}@example.com`,
      password: pw,
      role: 'student',
      departmentId: csDept.id,
      extractSessionCookie,
    }),
  ]);
  createdUserIds.push(instA.id, instB.id, stuA.id, stuB.id);

  currentRequestCookie = admin.cookie;
  await instActions.assignInstructorToDepartment(instA.id, csDept.id);
  await instActions.assignInstructorToDepartment(instB.id, eeDept.id);

  // Helper to create & publish exam cleanly
  async function createPublishedExam({
    title,
    deptId = csDept.id,
    maxAttempts = 1,
    allowUnlimited = false,
  }) {
    const fd = new FormData();
    fd.set('title', title);
    fd.set('description', `Phase 16 test exam (${runTag})`);
    fd.set('departmentId', deptId);
    fd.set('examType', 'exit_exam');
    fd.set('examYear', '2026');
    fd.set('durationMinutes', '45');
    fd.set('maxAttempts', String(maxAttempts));
    fd.set('allowUnlimitedAttempts', allowUnlimited ? 'true' : 'false');
    fd.set('passingScore', '50');
    const created = await examActions.createExam(null, fd);
    if (!created.success || !created.examId) {
      throw new Error(`Exam creation failed: ${created.error}`);
    }
    createdExamIds.push(created.examId);

    const q1 = await questionActions.createQuestion(created.examId, {
      questionText: `P16 Q1 ${title}?`,
      points: 5,
      explanation: `SecretExplanation-${runTag}-Q1`,
      options: ['A', 'B', 'C', 'D'].map((k) => ({
        optionKey: k,
        optionText: `Choice ${k}`,
        isCorrect: k === 'B',
      })),
    });
    const q2 = await questionActions.createQuestion(created.examId, {
      questionText: `P16 Q2 ${title}?`,
      points: 5,
      explanation: `SecretExplanation-${runTag}-Q2`,
      options: ['A', 'B', 'C', 'D'].map((k) => ({
        optionKey: k,
        optionText: `Option ${k}`,
        isCorrect: k === 'C',
      })),
    });
    await examActions.publishExam(created.examId);
    return { examId: created.examId, q1Id: q1.questionId, q2Id: q2.questionId };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 1. FEATURE 1: CLEAN, FOCUSED & SECURE STUDENT EXAM ROOM
  // ═══════════════════════════════════════════════════════════════════════════
  currentRequestCookie = instA.cookie;
  const oneTimeExam = await createPublishedExam({
    title: `P16 One-Time Exam ${runTag}`,
    maxAttempts: 1,
    allowUnlimited: false,
  });

  currentRequestCookie = stuA.cookie;
  const s1Start = await attemptActions.startExamAttempt(oneTimeExam.examId);
  assert(s1Start.success && Boolean(s1Start.attemptId), '1.1 Student starts One-Time exam attempt');

  const takeRes = await fetch(`${BASE_URL}/student/exams/${oneTimeExam.examId}/take`, {
    headers: { Cookie: stuA.cookie },
  });
  const takeHtml = (await takeRes.text()).replace(/<!--\s*-->/g, '');

  assert(
    takeRes.status === 200 &&
      takeHtml.includes(`P16 One-Time Exam ${runTag}`) &&
      takeHtml.includes('Submit Examination') &&
      takeHtml.includes('Question Navigator') &&
      takeHtml.includes('Flag for Review') &&
      takeHtml.includes('Progress: 0/2 answered (0%)') &&
      !takeHtml.includes('Primary portal navigation') &&
      !takeHtml.includes('User Accounts') &&
      !takeHtml.includes('Monitored (0/3)') &&
      !takeHtml.includes('Termination Threshold') &&
      !takeHtml.includes(`SecretExplanation-${runTag}`) &&
      !takeHtml.includes(s1Start.attemptId) &&
      !takeHtml.includes(stuA.id) &&
      !takeHtml.includes(instA.id) &&
      !takeHtml.includes(oneTimeExam.q1Id) &&
      !takeHtml.includes(oneTimeExam.q2Id),
    '1.2 Focused Exam Room omits dashboard chrome, UUIDs, thresholds, and grading secrets'
  );

  // Save & flag using safe position-based exam room actions (no UUIDs needed from client)
  const saveOk = await attemptActions.saveActiveExamAnswer(oneTimeExam.examId, 1, 'B');
  const flagOk = await attemptActions.toggleActiveExamFlag(oneTimeExam.examId, 2, true);
  const safeSess = await attemptActions.getSafeExamRoomSession(oneTimeExam.examId);
  assert(
    saveOk.success === true &&
      flagOk.success === true &&
      safeSess.success === true &&
      safeSess.session?.initialAnswers?.[1] === 'B' &&
      safeSess.session?.initialFlaggedOrders?.includes(2),
    '1.3 Zero-UUID exam-room actions persist answers, flags, and restore safely on reload'
  );

  // Trigger 3 violations on Attempt #1 -> Terminated
  await attemptActions.recordActiveExamViolation(
    oneTimeExam.examId,
    'fullscreen_exit',
    `p16v1_${runTag}`,
    'FS exit 1'
  );
  await attemptActions.recordActiveExamViolation(
    oneTimeExam.examId,
    'tab_hidden',
    `p16v2_${runTag}`,
    'Tab switch 2'
  );
  const strike3 = await attemptActions.recordActiveExamViolation(
    oneTimeExam.examId,
    'window_blur',
    `p16v3_${runTag}`,
    'Blur 3'
  );
  const lateSave = await attemptActions.saveActiveExamAnswer(oneTimeExam.examId, 2, 'C');
  const blockedRetry1 = await attemptActions.startExamAttempt(oneTimeExam.examId);

  assert(
    strike3.terminated === true &&
      Boolean(lateSave.error && lateSave.terminated) &&
      !blockedRetry1.success &&
      blockedRetry1.error?.includes('Maximum attempts reached'),
    '1.4 Three-strike termination still terminates attempt, blocks edits, and exhausts One-Time policy'
  );

  // ═══════════════════════════════════════════════════════════════════════════
  // 2. FEATURE 2: TERMINATED-ATTEMPT RECOVERY & REVOCATION
  // ═══════════════════════════════════════════════════════════════════════════
  currentRequestCookie = instB.cookie;
  const unauthGrant = await integrityActions.authorizeAdditionalExamAttempt({
    examId: oneTimeExam.examId,
    studentId: stuA.id,
    sourceAttemptId: s1Start.attemptId,
    reason: 'Cross-department attempt',
    additionalAttempts: 1,
  });
  currentRequestCookie = stuA.cookie;
  const selfGrant = await integrityActions.authorizeAdditionalExamAttempt({
    examId: oneTimeExam.examId,
    studentId: stuA.id,
    sourceAttemptId: s1Start.attemptId,
    reason: 'Student self attempt',
    additionalAttempts: 1,
  });
  assert(
    !unauthGrant.success && !selfGrant.success,
    '2.1 Unassigned instructor and student rejected from retake authorization'
  );

  // Admin grants +1 unused retake & revokes unused
  currentRequestCookie = admin.cookie;
  const adminTempGrant = await integrityActions.authorizeAdditionalExamAttempt({
    examId: oneTimeExam.examId,
    studentId: stuA.id,
    sourceAttemptId: s1Start.attemptId,
    reason: 'Temporary appeal under review',
    additionalAttempts: 1,
  });

  currentRequestCookie = instB.cookie;
  const instRevokeAttempt = await integrityActions.revokeRetakeAuthorization({
    authorizationId: adminTempGrant.authorizationId,
    reason: 'Instructor cannot revoke',
  });

  currentRequestCookie = admin.cookie;
  const revokeUnused = await integrityActions.revokeRetakeAuthorization({
    authorizationId: adminTempGrant.authorizationId,
    reason: 'Revoked before consumption after supervisor check',
  });
  const doubleRevoke = await integrityActions.revokeRetakeAuthorization({
    authorizationId: adminTempGrant.authorizationId,
    reason: 'Second revocation attempt',
  });

  currentRequestCookie = stuA.cookie;
  const afterRevokeStart = await attemptActions.startExamAttempt(oneTimeExam.examId);
  assert(
    adminTempGrant.success &&
      !instRevokeAttempt.success &&
      revokeUnused.success &&
      revokeUnused.newEffectiveMaxAttempts === 1 &&
      !doubleRevoke.success &&
      !afterRevokeStart.success,
    '2.2 Admin revokes unused retake authorization with audit trail; revoked slot cannot be used or re-revoked'
  );

  // Dept A instructor grants +1 retake referencing terminated Attempt #1
  currentRequestCookie = instA.cookie;
  const instGrant = await integrityActions.authorizeAdditionalExamAttempt({
    examId: oneTimeExam.examId,
    studentId: stuA.id,
    sourceAttemptId: s1Start.attemptId,
    reason: 'Verified power/display disruption during exam',
    additionalAttempts: 1,
  });

  currentRequestCookie = stuA.cookie;
  const s2Start = await attemptActions.startExamAttempt(oneTimeExam.examId);
  await attemptActions.saveActiveExamAnswer(oneTimeExam.examId, 1, 'B');
  await attemptActions.saveActiveExamAnswer(oneTimeExam.examId, 2, 'C');
  const s2Submit = await attemptActions.submitActiveExam(oneTimeExam.examId);

  // Admin tries to revoke consumed authorization -> must be rejected!
  currentRequestCookie = admin.cookie;
  const revokeUsed = await integrityActions.revokeRetakeAuthorization({
    authorizationId: instGrant.authorizationId,
    reason: 'Attempt to revoke already-used retake',
  });

  const [[origAttRow]] = await conn.query(
    'SELECT status, violation_count, termination_reason FROM `exam_attempts` WHERE id = ?',
    [s1Start.attemptId]
  );
  const [[authHistRow]] = await conn.query(
    'SELECT source_attempt_id, authorized_by_role, reason FROM `exam_retake_authorizations` WHERE id = ?',
    [instGrant.authorizationId]
  );
  const [[revokeHistRow]] = await conn.query(
    'SELECT revoked_by_name, revocation_reason FROM `exam_retake_authorizations` WHERE id = ?',
    [adminTempGrant.authorizationId]
  );

  assert(
    instGrant.success &&
      s2Start.success &&
      s2Start.attemptId !== s1Start.attemptId &&
      s2Submit.success &&
      !revokeUsed.success &&
      origAttRow.status === 'terminated' &&
      Number(origAttRow.violation_count) === 3 &&
      authHistRow.source_attempt_id === s1Start.attemptId &&
      authHistRow.authorized_by_role === 'instructor' &&
      Boolean(revokeHistRow?.revoked_by_name),
    '2.3 Authorized retake generates new Attempt #2 while keeping Attempt #1 terminated and blocking revocation of consumed grants'
  );

  // ═══════════════════════════════════════════════════════════════════════════
  // 3. FEATURE 3: FLEXIBLE ATTEMPT POLICIES (LIMITED CUSTOM & UNLIMITED)
  // ═══════════════════════════════════════════════════════════════════════════
  currentRequestCookie = admin.cookie;
  const limited3Exam = await createPublishedExam({
    title: `P16 Limited-3 Exam ${runTag}`,
    maxAttempts: 3,
    allowUnlimited: false,
  });
  const unlimitedExam = await createPublishedExam({
    title: `P16 Unlimited Exam ${runTag}`,
    maxAttempts: 1,
    allowUnlimited: true,
  });

  // Student tries modifying exam policy directly -> rejected
  currentRequestCookie = stuA.cookie;
  const stuMutateFd = new FormData();
  stuMutateFd.set('title', 'Tampered');
  stuMutateFd.set('allowUnlimitedAttempts', 'true');
  const stuMutateRes = await examActions.updateExam(limited3Exam.examId, null, stuMutateFd);
  assert(!stuMutateRes.success, '3.1 Student cannot mutate examination attempt policy');

  // Limited-3: 3 sequential attempts allowed, 4th rejected
  const lim1 = await attemptActions.startExamAttempt(limited3Exam.examId);
  await attemptActions.submitExamAttempt(lim1.attemptId);
  const lim2 = await attemptActions.startExamAttempt(limited3Exam.examId);
  await attemptActions.submitExamAttempt(lim2.attemptId);
  const lim3 = await attemptActions.startExamAttempt(limited3Exam.examId);
  await attemptActions.submitExamAttempt(lim3.attemptId);
  const lim4 = await attemptActions.startExamAttempt(limited3Exam.examId);
  assert(
    lim1.success && lim2.success && lim3.success && !lim4.success,
    '3.2 Custom Limited (3 attempts) policy permits 3 attempts and blocks 4th'
  );

  // Unlimited policy: concurrent active attempts rejected, sequential retakes & post-termination retakes permitted
  const [uRaceA, uRaceB] = await Promise.all([
    attemptActions.startExamAttempt(unlimitedExam.examId),
    attemptActions.startExamAttempt(unlimitedExam.examId),
  ]);
  assert(
    uRaceA.success && uRaceB.success && uRaceA.attemptId === uRaceB.attemptId,
    '3.3 Unlimited policy serializes concurrent starts to a single active attempt'
  );

  await attemptActions.submitExamAttempt(uRaceA.attemptId);
  const u2 = await attemptActions.startExamAttempt(unlimitedExam.examId);
  // Terminate Attempt #2 on Unlimited exam -> MUST block Attempt #3 until staff authorizes
  await attemptActions.recordExamViolation(u2.attemptId, 'fullscreen_exit', `u2v1_${runTag}`);
  await attemptActions.recordExamViolation(u2.attemptId, 'tab_hidden', `u2v2_${runTag}`);
  await attemptActions.recordExamViolation(u2.attemptId, 'window_blur', `u2v3_${runTag}`);
  const u3Blocked = await attemptActions.startExamAttempt(unlimitedExam.examId);
  currentRequestCookie = admin.cookie;
  const u3Grant = await integrityActions.authorizeAdditionalExamAttempt({
    examId: unlimitedExam.examId,
    studentId: stuA.id,
    sourceAttemptId: u2.attemptId,
    reason: 'Phase 16 verification: authorized post-termination retake on unlimited exam',
    additionalAttempts: 1,
  });
  currentRequestCookie = stuA.cookie;
  const u3 = await attemptActions.startExamAttempt(unlimitedExam.examId);
  await attemptActions.saveActiveExamAnswer(unlimitedExam.examId, 1, 'B');
  await attemptActions.saveActiveExamAnswer(unlimitedExam.examId, 2, 'C');
  await attemptActions.submitActiveExam(unlimitedExam.examId);

  const hist = await attemptActions.listMyAttemptHistory();
  const unlimAttempts = hist.attempts.filter((a) => a.exam_id === unlimitedExam.examId);
  const availList = await attemptActions.listMyAvailableExams();
  const unlimAvail = availList.exams.find((e) => e.id === unlimitedExam.examId);

  assert(
    u2.success &&
      !u3Blocked.success &&
      u3Grant.success === true &&
      u3.success &&
      u3.attemptId !== u2.attemptId &&
      unlimAttempts.length === 3 &&
      unlimAttempts[0].attempt_number === 3 &&
      unlimAttempts[0].percentage === 100 &&
      unlimAttempts[1].status === 'terminated' &&
      unlimAvail?.allow_unlimited_attempts === true &&
      unlimAvail?.can_start === true,
    '3.4 Unlimited policy enforces termination hold until staff authorizes retake, preserves all results, and surfaces latest result #3 first'
  );

  // ═══════════════════════════════════════════════════════════════════════════
  // 4. FEATURE 4: INTERNAL STUDENT, INSTRUCTOR & ADMIN COMMUNICATION
  // ═══════════════════════════════════════════════════════════════════════════
  // Unauthenticated rejection
  currentRequestCookie = '';
  const unauthMsgHttp = await fetch(`${BASE_URL}/student/messages`, { redirect: 'manual' });
  const unauthMsgAct = await msgActions.getMessagingWorkspaceAction();
  assert(
    unauthMsgHttp.status === 307 && !unauthMsgAct.data,
    '4.1 Unauthenticated requests rejected on /student/messages and Server Actions'
  );

  // Student A messages Dept A Instructor about published CS exam
  currentRequestCookie = stuA.cookie;
  const xssPayload = 'Question on Q1 <script>alert("xss")</script> & edge case';
  const cInst = await msgActions.createConversationAction({
    subject: `Exam Question ${runTag}`,
    category: 'examination',
    recipientType: 'instructor',
    examId: oneTimeExam.examId,
    assignedInstructorId: instA.id,
    message: xssPayload,
  });
  createdConvIds.push(cInst.conversationId);

  // Student A cannot message Dept B instructor (cross-department restriction)
  const badInstTarget = await msgActions.createConversationAction({
    subject: `Cross-dept attempt ${runTag}`,
    category: 'examination',
    recipientType: 'instructor',
    assignedInstructorId: instB.id,
    message: 'Should be rejected',
  });
  assert(
    cInst.success && Boolean(cInst.conversationId) && !badInstTarget.success,
    '4.2 Student messages assigned dept instructor cleanly and is blocked from cross-dept instructor'
  );

  // Student B & Dept B Instructor cannot access Student A's conversation
  currentRequestCookie = stuB.cookie;
  const stuBCrossRead = await msgActions.getConversationDetailAction(cInst.conversationId);
  currentRequestCookie = instB.cookie;
  const instBCrossRead = await msgActions.getConversationDetailAction(cInst.conversationId);
  const instBCrossReply = await msgActions.replyToConversationAction({
    conversationId: cInst.conversationId,
    message: 'Unauthorized cross-dept reply',
  });
  assert(
    !stuBCrossRead.data && !instBCrossRead.data && !instBCrossReply.success,
    '4.3 Conversation ownership & cross-department privacy enforced on read and reply'
  );

  // Admin cannot browse unrelated private Student->Instructor examination conversation unless support-routed
  currentRequestCookie = admin.cookie;
  const adminUnrelatedRead = await msgActions.getConversationDetailAction(cInst.conversationId);
  assert(
    !adminUnrelatedRead.data,
    '4.4 Admin does not have unrestricted access to unrelated private student-instructor conversations'
  );

  // Dept A Instructor sees unread count >= 1, opens (marks read), and replies
  currentRequestCookie = instA.cookie;
  const instWsBefore = await msgActions.getMessagingWorkspaceAction();
  const cInstRowBefore = instWsBefore.data?.conversations.find(
    (c) => c.id === cInst.conversationId
  );
  const instRead = await msgActions.getConversationDetailAction(cInst.conversationId);
  const instWsAfterRead = await msgActions.getMessagingWorkspaceAction();
  const cInstRowAfterRead = instWsAfterRead.data?.conversations.find(
    (c) => c.id === cInst.conversationId
  );
  const instReply = await msgActions.replyToConversationAction({
    conversationId: cInst.conversationId,
    message: 'Hello Student A, check option B normalization details.',
  });

  assert(
    cInstRowBefore?.isUnread === true &&
      instRead.data?.messages.length === 1 &&
      cInstRowAfterRead?.isUnread === false &&
      instReply.success === true,
    '4.5 Assigned instructor sees unread indicator, reading clears unread state, and reply succeeds'
  );

  // Student A sees unread + staff reply badge; HTTP /student/messages escapes HTML/script cleanly and hides user UUIDs
  currentRequestCookie = stuA.cookie;
  const stuWsReply = await msgActions.getMessagingWorkspaceAction();
  const cStuRow = stuWsReply.data?.conversations.find((c) => c.id === cInst.conversationId);
  const msgPageHtml = await fetch(`${BASE_URL}/student/messages`, {
    headers: { Cookie: stuA.cookie },
  }).then((r) => r.text());

  assert(
    cStuRow?.isUnread === true &&
      cStuRow?.hasStaffReply === true &&
      !msgPageHtml.includes('<script>alert("xss")</script>') &&
      !msgPageHtml.includes(stuA.id) &&
      !msgPageHtml.includes(instA.id),
    '4.6 Student sees unread staff reply, renders user text without script execution, and hides internal user IDs'
  );

  // Closed conversation blocks replies until reopened (and audits close/reopen)
  currentRequestCookie = instA.cookie;
  const closeRes = await msgActions.setConversationStatusAction({
    conversationId: cInst.conversationId,
    status: 'closed',
  });
  currentRequestCookie = stuA.cookie;
  const replyClosed = await msgActions.replyToConversationAction({
    conversationId: cInst.conversationId,
    message: 'Late reply on closed thread',
  });
  currentRequestCookie = instA.cookie;
  const reopenRes = await msgActions.setConversationStatusAction({
    conversationId: cInst.conversationId,
    status: 'open',
  });
  currentRequestCookie = stuA.cookie;
  const replyReopened = await msgActions.replyToConversationAction({
    conversationId: cInst.conversationId,
    message: 'Thanks for reopening!',
  });

  assert(
    closeRes.success &&
      !replyClosed.success &&
      reopenRes.success &&
      replyReopened.success,
    '4.7 Closing conversation blocks replies cleanly until reopened'
  );

  // Student & Instructor contact Admin; Admin assigns staff, replies, closes, and sees audit logs
  const cAdminStu = await msgActions.createConversationAction({
    subject: `Support Ticket ${runTag}`,
    category: 'technical_support',
    recipientType: 'admin',
    message: 'Need help verifying my cohort year display.',
  });
  createdConvIds.push(cAdminStu.conversationId);

  currentRequestCookie = instA.cookie;
  const cAdminInst = await msgActions.createConversationAction({
    subject: `Faculty Request ${runTag}`,
    category: 'account',
    recipientType: 'admin',
    examId: oneTimeExam.examId,
    message: 'Please review published exam syllabus notes.',
  });
  createdConvIds.push(cAdminInst.conversationId);

  currentRequestCookie = admin.cookie;
  const adminWs = await msgActions.getMessagingWorkspaceAction();
  const assignRes = await msgActions.assignConversationStaffAction({
    conversationId: cAdminStu.conversationId,
    assigneeRole: 'admin',
    assigneeId: admin.id,
  });
  const adminReplyRes = await msgActions.replyToConversationAction({
    conversationId: cAdminStu.conversationId,
    message: 'Resolved by administration.',
  });
  const adminCloseRes = await msgActions.setConversationStatusAction({
    conversationId: cAdminStu.conversationId,
    status: 'closed',
  });
  const adminWsAfter = await msgActions.getMessagingWorkspaceAction();

  assert(
    cAdminStu.success &&
      cAdminInst.success &&
      adminWs.data?.conversations.some((c) => c.id === cAdminStu.conversationId) &&
      adminWs.data?.conversations.some((c) => c.id === cAdminInst.conversationId) &&
      assignRes.success &&
      adminReplyRes.success &&
      adminCloseRes.success &&
      (adminWsAfter.data?.auditLogs.length ?? 0) >= 3,
    '4.8 Admin receives student/instructor support tickets, assigns staff, replies, closes, and records audit history'
  );

  // Length & Rate limiting checks (use Student B so Student A's normal messages didn't fill window)
  currentRequestCookie = stuB.cookie;
  const tooLong = await msgActions.createConversationAction({
    subject: `Length Test ${runTag}`,
    recipientType: 'admin',
    message: 'x'.repeat(2005),
  });
  const burstConv = await msgActions.createConversationAction({
    subject: `Rate Limit Burst ${runTag}`,
    recipientType: 'admin',
    message: 'Initial burst message #1',
  });
  createdConvIds.push(burstConv.conversationId);

  let rateLimited = false;
  for (let i = 2; i <= 12; i++) {
    const r = await msgActions.replyToConversationAction({
      conversationId: burstConv.conversationId,
      message: `Burst message #${i}`,
    });
    if (!r.success && /rate limit/i.test(r.error || '')) {
      rateLimited = true;
      break;
    }
  }
  assert(
    !tooLong.success && rateLimited,
    '4.9 Message length bounds (>2000 chars) and per-user rate limits (10/min) enforced'
  );

  // Preserve all pre-existing accounts (including physical-test fixtures if present) untouched
  const [postExistingProfiles] =
    preExistingProfiles.length > 0
      ? await conn.query(
          `SELECT id, email, role, account_status FROM \`profiles\` WHERE id IN (${preExistingProfiles
            .map(() => '?')
            .join(',')}) ORDER BY id ASC`,
          preExistingProfiles.map((p) => p.id)
        )
      : [[]];
  assert(
    JSON.stringify(postExistingProfiles) === preExistingSnapshot,
    `Safety: All ${preExistingProfiles.length} pre-existing account(s) preserved untouched`
  );
} catch (err) {
  console.error('❌ Verification error:', err instanceof Error ? err.stack || err.message : err);
  failed++;
} finally {
  if (conn) {
    const trackedEntityIds = new Set([...createdConvIds, ...createdExamIds, ...createdUserIds, ...createdDeptIds]);
    for (const examId of createdExamIds) {
      const [attRows] = await conn.query('SELECT id FROM `exam_attempts` WHERE exam_id = ?', [examId]).catch(() => [[]]);
      for (const r of attRows) trackedEntityIds.add(r.id);
      const [retRows] = await conn.query('SELECT id FROM `exam_retake_authorizations` WHERE exam_id = ?', [examId]).catch(() => [[]]);
      for (const r of retRows) trackedEntityIds.add(r.id);
    }
    for (const uid of createdUserIds) {
      const [attRows] = await conn.query('SELECT id FROM `exam_attempts` WHERE student_id = ?', [uid]).catch(() => [[]]);
      for (const r of attRows) trackedEntityIds.add(r.id);
    }
    const trackedAuditIds = new Set();
    for (const eid of trackedEntityIds) {
      const [logs] = await conn.query('SELECT id FROM `admin_activity_logs` WHERE entity_id = ?', [eid]).catch(() => [[]]);
      for (const l of logs) trackedAuditIds.add(l.id);
    }
    for (const uid of createdUserIds) {
      const [logs] = await conn.query('SELECT id FROM `admin_activity_logs` WHERE admin_id = ?', [uid]).catch(() => [[]]);
      for (const l of logs) trackedAuditIds.add(l.id);
    }
    for (const logId of trackedAuditIds) {
      await conn.query('DELETE FROM `admin_activity_logs` WHERE id = ?', [logId]).catch(() => {});
    }
    for (const cid of createdConvIds) {
      if (!cid) continue;
      await conn.query('DELETE FROM `conversations` WHERE id = ?', [cid]).catch(() => {});
    }
    for (const examId of createdExamIds) {
      await conn.query('DELETE FROM `exam_retake_authorizations` WHERE exam_id = ?', [examId]).catch(() => {});
      await conn.query('DELETE FROM `exam_attempts` WHERE exam_id = ?', [examId]).catch(() => {});
      await conn.query('DELETE FROM `exams` WHERE id = ?', [examId]).catch(() => {});
    }
    for (const uid of createdUserIds) {
      await conn.query('DELETE FROM `user` WHERE id = ?', [uid]).catch(() => {});
    }
    for (const did of createdDeptIds) {
      await conn.query('DELETE FROM `departments` WHERE id = ?', [did]).catch(() => {});
    }
    console.log(`Cleanup [${runTag}] in ${TARGET_DB} — auditLogsRemoved=${trackedAuditIds.size}`);
    await conn.end();
  }
  await mysqlPool.end().catch(() => {});
  if (serverProc) {
    serverProc.kill('SIGTERM');
  }
  fs.rmSync(tmpBuildDir, { recursive: true, force: true });
}

console.log('\n════════════════════════════════════════════════════════════════');
console.log('  Phase 16 Verification Results');
console.log('════════════════════════════════════════════════════════════════');
results.forEach((r) => console.log(r));
console.log(`\nSummary: ${passed} passed, ${failed} failed (total ${passed + failed})`);
console.log('════════════════════════════════════════════════════════════════\n');

process.exit(failed > 0 ? 1 : 0);
