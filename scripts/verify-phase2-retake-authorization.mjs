/**
 * Phase 2 — Termination Enforcement & Staff-Controlled Retake Authorization
 *
 * Strictly executes against isolated test DB `exitexam_migration_test` (never writes to `exitexam_prep`).
 * Hard-guards `SELECT DATABASE() === 'exitexam_migration_test'` before any mutation.
 * Cleans up ONLY synthetic Phase 2 rows created during this run.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createConnection } from 'mysql2/promise';
import { config } from 'dotenv';
import { seedTestUser } from './_test-seed.mjs';

config({ path: '.env.local' });

const PORT = 3109;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const TARGET_DB = 'exitexam_migration_test';

const rawUrl = process.env.MYSQL_DATABASE_URL;
if (!rawUrl) {
  console.error('❌ MYSQL_DATABASE_URL is not set');
  process.exit(1);
}
const dbUrlObj = new URL(rawUrl);
dbUrlObj.pathname = `/${TARGET_DB}`;
process.env.MYSQL_DATABASE_URL = dbUrlObj.toString();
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
    await new Promise((r) => setTimeout(r, 350));
  }
  return false;
}

const tmpBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exitexam-p2-'));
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
        path.join(repoRoot, 'src/actions/exams.ts'),
        path.join(repoRoot, 'src/actions/questions.ts'),
        path.join(repoRoot, 'src/actions/attempts.ts'),
        path.join(repoRoot, 'src/actions/integrity.ts'),
        path.join(repoRoot, 'src/lib/db/student-exams.ts'),
        path.join(repoRoot, 'src/lib/db/exam-integrity-review.ts'),
        path.join(repoRoot, 'src/lib/exam-integrity.ts'),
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
const origResolveFilename = Module._resolveFilename;
const origLoad = Module._load;
let currentRequestCookie = '';

Module._resolveFilename = function (request, parent, isMain, options) {
  if (request.startsWith('@/')) {
    return origResolveFilename.call(this, path.join(tmpBuildDir, request.slice(2)), parent, isMain, options);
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
  if (request === 'next/cache') return { revalidatePath: () => {} };
  if (request === 'next/navigation') {
    return {
      redirect: (url) => {
        throw new Error(`NEXT_REDIRECT:${url}`);
      },
    };
  }
  return origLoad.call(this, request, parent, isMain);
};

const deptActions = require(path.join(tmpBuildDir, 'actions/departments.js'));
const examActions = require(path.join(tmpBuildDir, 'actions/exams.js'));
const questionActions = require(path.join(tmpBuildDir, 'actions/questions.js'));
const attemptActions = require(path.join(tmpBuildDir, 'actions/attempts.js'));
const integrityActions = require(path.join(tmpBuildDir, 'actions/integrity.js'));
const studentExamLib = require(path.join(tmpBuildDir, 'lib/db/student-exams.js'));
const integrityReviewLib = require(path.join(tmpBuildDir, 'lib/db/exam-integrity-review.js'));
const { mysqlPool } = require(path.join(tmpBuildDir, 'db/mysql.js'));

const runTag = randomUUID().slice(0, 8);
const createdUserIds = [];
const createdDeptIds = [];
const createdExamIds = [];
let conn;
let serverProc;

async function strikeOut(attemptId, prefix) {
  await attemptActions.recordExamViolation(attemptId, 'fullscreen_exit', `${prefix}_1`, 'Strike 1');
  await attemptActions.recordExamViolation(attemptId, 'tab_hidden', `${prefix}_2`, 'Strike 2');
  return await attemptActions.recordExamViolation(attemptId, 'window_blur', `${prefix}_3`, 'Strike 3');
}

async function createPublishedExam(title, departmentId, { allowUnlimited, maxAttempts }) {
  const fd = new FormData();
  fd.set('title', title);
  fd.set('departmentId', departmentId);
  fd.set('examType', 'exit_exam');
  fd.set('examYear', '2026');
  fd.set('durationMinutes', '20');
  fd.set('maxAttempts', String(maxAttempts));
  if (allowUnlimited) fd.set('allowUnlimitedAttempts', 'true');
  fd.set('passingScore', '50');
  const cr = await examActions.createExam(null, fd);
  if (!cr.success || !cr.examId) throw new Error(`Create exam failed: ${cr.error}`);
  createdExamIds.push(cr.examId);

  const qr = await questionActions.createQuestion(cr.examId, {
    questionText: `${title} Q1: What is 2+2?`,
    points: 1,
    options: [
      { optionKey: 'A', optionText: '4', isCorrect: true },
      { optionKey: 'B', optionText: '5', isCorrect: false },
      { optionKey: 'C', optionText: '6', isCorrect: false },
      { optionKey: 'D', optionText: '7', isCorrect: false },
    ],
  });
  if (!qr.success) throw new Error(`Create question failed: ${qr.error}`);

  const pr = await examActions.publishExam(cr.examId);
  if (!pr.success) throw new Error(`Publish exam failed: ${pr.error}`);
  return cr.examId;
}

async function getProdSnapshot() {
  const prodUrl = new URL(rawUrl);
  prodUrl.pathname = '/exitexam_prep';
  const pc = await createConnection({ uri: prodUrl.toString() });
  try {
    const [[counts]] = await pc.query(`
      SELECT
        (SELECT COUNT(*) FROM exam_attempts WHERE status = 'terminated') AS terminated_attempts,
        (SELECT COUNT(*) FROM exam_attempts) AS total_attempts,
        (SELECT COUNT(*) FROM exam_retake_authorizations) AS retake_grants
    `);
    return counts;
  } finally {
    await pc.end();
  }
}

async function run() {
  const prodBefore = await getProdSnapshot();

  conn = await createConnection({ uri: process.env.MYSQL_DATABASE_URL });
  const [[dbRow]] = await conn.query('SELECT DATABASE() AS db');
  if (dbRow.db !== TARGET_DB) {
    throw new Error(`ABORT: Refusing to run against ${dbRow.db}, expected ${TARGET_DB}`);
  }
  console.log(`🔒 Locked to isolated test database: ${dbRow.db}`);

  serverProc = spawn(
    process.execPath,
    ['./node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(PORT)],
    {
      env: { ...process.env, NODE_ENV: 'production' },
      stdio: 'pipe',
    }
  );
  const up = await waitForServer();
  if (!up) throw new Error('Test Next.js server failed to start on port ' + PORT);

  // Seed users
  const pw = 'Phase2Test!2026';
  const seedOpts = (email, name, role) => ({
    conn,
    baseUrl: BASE_URL,
    name,
    email,
    password: pw,
    role,
    extractSessionCookie,
    onCreated: (id) => createdUserIds.push(id),
  });
  const admin = await seedTestUser(seedOpts(`p2-admin-${runTag}@example.com`, 'P2 Admin', 'admin'));
  const instA = await seedTestUser(seedOpts(`p2-insta-${runTag}@example.com`, 'P2 Instructor A', 'instructor'));
  const instB = await seedTestUser(seedOpts(`p2-instb-${runTag}@example.com`, 'P2 Instructor B', 'instructor'));
  const stu1 = await seedTestUser(seedOpts(`p2-stu1-${runTag}@example.com`, 'P2 Student One', 'student'));
  const stu2 = await seedTestUser(seedOpts(`p2-stu2-${runTag}@example.com`, 'P2 Student Two', 'student'));

  const adminCookie = admin.cookie;
  const instACookie = instA.cookie;
  const instBCookie = instB.cookie;
  const stu1Cookie = stu1.cookie;
  const stu2Cookie = stu2.cookie;

  // Create departments & assign roles
  currentRequestCookie = adminCookie;
  const makeDept = async (code, name) => {
    const fd = new FormData();
    fd.set('name', name);
    fd.set('code', code);
    const r = await deptActions.createDepartment(null, fd);
    if (!r.success) throw new Error(`Create dept failed: ${r.error}`);
    const [[row]] = await conn.query('SELECT id FROM departments WHERE code = ? LIMIT 1', [code.toUpperCase()]);
    if (!row?.id) throw new Error(`Created dept not found for code ${code}`);
    createdDeptIds.push(row.id);
    return row.id;
  };
  const deptAId = await makeDept(`P2A${runTag.slice(0, 4)}`, `P2 Dept A ${runTag}`);
  const deptBId = await makeDept(`P2B${runTag.slice(0, 4)}`, `P2 Dept B ${runTag}`);

  await conn.query('UPDATE profiles SET department_id = ? WHERE id IN (?, ?)', [deptAId, stu1.id, stu2.id]);
  await conn.query(
    'INSERT INTO instructor_departments (id, instructor_id, department_id) VALUES (?, ?, ?), (?, ?, ?)',
    [randomUUID(), instA.id, deptAId, randomUUID(), instB.id, deptBId]
  );

  // Exams:
  // - unlimitedExam1: allow_unlimited_attempts = 1, max_attempts = 1
  // - unlimitedExam2: allow_unlimited_attempts = 1, max_attempts = 1 (for cross-exam grant isolation)
  // - limitedExam: allow_unlimited_attempts = 0, max_attempts = 1
  const unlimitedExam1 = await createPublishedExam(`P2 Unlimited 1 ${runTag}`, deptAId, {
    allowUnlimited: true,
    maxAttempts: 1,
  });
  const unlimitedExam2 = await createPublishedExam(`P2 Unlimited 2 ${runTag}`, deptAId, {
    allowUnlimited: true,
    maxAttempts: 1,
  });
  const limitedExam = await createPublishedExam(`P2 Limited ${runTag}`, deptAId, {
    allowUnlimited: false,
    maxAttempts: 1,
  });

  const stu1Profile = { id: stu1.id, role: 'student', department_id: deptAId, account_status: 'active', full_name: stu1.name, email: stu1.email };

  // ── 1 & 20: Non-terminated student on unlimited exam can submit & retake freely ──
  currentRequestCookie = stu1Cookie;
  const u1 = await attemptActions.startExamAttempt(unlimitedExam1);
  assert(u1.success && u1.attemptId && !u1.resumed, '1. Non-terminated student starts Attempt #1 on unlimited exam');
  await attemptActions.submitExamAttempt(u1.attemptId);

  const u2 = await attemptActions.startExamAttempt(unlimitedExam1);
  assert(u2.success && u2.attemptId && u2.attemptId !== u1.attemptId, '1b. Non-terminated student starts Attempt #2 freely on unlimited exam');

  // Staff cannot pre-authorize on unlimited exam when latest attempt is NOT terminated
  currentRequestCookie = adminCookie;
  const preAuthUnlim = await integrityActions.authorizeAdditionalExamAttempt({
    examId: unlimitedExam1,
    studentId: stu1.id,
    reason: 'Attempt grant while student has active attempt',
    additionalAttempts: 1,
  });
  assert(!preAuthUnlim.success, 'Staff blocked from granting retake while attempt is active');

  // ── 3, 5, 6: Terminate Attempt #2 on unlimited exam -> MUST block start without grant ──
  currentRequestCookie = stu1Cookie;
  const uTerm = await strikeOut(u2.attemptId, `p2u_${runTag}`);
  assert(uTerm.terminated === true, 'Attempt #2 terminated on strike 3 (unlimited exam)');

  const uBlocked = await attemptActions.startExamAttempt(unlimitedExam1);
  assert(
    !uBlocked.success && /terminated|explicitly authorize a retake/i.test(uBlocked.error || ''),
    '3 & 5. Terminated student on unlimited exam is blocked by direct Server Action startExamAttempt'
  );

  const availHeld = await studentExamLib.fetchAvailableExamsForStudent(stu1Profile);
  const availUnlim1 = availHeld.exams.find((e) => e.id === unlimitedExam1);
  const resumeTerm = await attemptActions.getActiveAttemptSession(u2.attemptId);
  assert(
    availUnlim1 &&
      availUnlim1.can_start === false &&
      availUnlim1.termination_hold_active === true &&
      availUnlim1.availability_status === 'awaiting_retake_authorization' &&
      resumeTerm.terminated === true,
    '6. DB helper & session resume reflect termination hold accurately on unlimited exam'
  );

  // SSR HTML verification on /student/exams and /student/exams/[id]
  const stuListHtml = await (
    await fetch(`${BASE_URL}/student/exams`, { headers: { Cookie: stu1Cookie }, redirect: 'manual' })
  ).text();
  const stuDetailHtml = await (
    await fetch(`${BASE_URL}/student/exams/${unlimitedExam1}`, { headers: { Cookie: stu1Cookie }, redirect: 'manual' })
  ).text();
  assert(
    stuListHtml.includes('Retake Authorization Required') &&
      stuDetailHtml.includes('Retake Authorization Required') &&
      !stuDetailHtml.includes('Retake Examination'),
    '6b. Student exam list & instructions pages display Retake Authorization Required and hide Retake button'
  );

  // Simultaneous start attempts while held must ALL be rejected with 0 new rows
  const [simBlockA, simBlockB] = await Promise.all([
    attemptActions.startExamAttempt(unlimitedExam1),
    attemptActions.startExamAttempt(unlimitedExam1),
  ]);
  const [[cntHeld]] = await conn.query(
    'SELECT COUNT(*) AS cnt FROM exam_attempts WHERE exam_id = ? AND student_id = ?',
    [unlimitedExam1, stu1.id]
  );
  assert(
    !simBlockA.success && !simBlockB.success && Number(cntHeld.cnt) === 2,
    '19a. Simultaneous start requests during termination hold create zero new attempts'
  );

  // ── 2 & 4: Limited exam normal limit + termination hold ──
  const l1 = await attemptActions.startExamAttempt(limitedExam);
  assert(l1.success && l1.attemptId, '2. Non-terminated student starts Attempt #1 on limited exam');
  await strikeOut(l1.attemptId, `p2l_${runTag}`);
  const lBlocked = await attemptActions.startExamAttempt(limitedExam);
  assert(
    !lBlocked.success && /Maximum attempts reached \(1\)/i.test(lBlocked.error || '') && /terminated/i.test(lBlocked.error || ''),
    '4. Terminated student on limited exam is blocked with clear limit + termination message'
  );

  // ── 11 & 12: Unauthorized / Student cannot create or revoke grants ──
  currentRequestCookie = '';
  const unauthGrant = await integrityActions.authorizeAdditionalExamAttempt({
    examId: unlimitedExam1,
    studentId: stu1.id,
    reason: 'Unauthenticated attacker grant attempt',
    additionalAttempts: 1,
  });
  assert(!unauthGrant.success, '12. Unauthenticated caller cannot create retake grant');

  currentRequestCookie = stu1Cookie;
  const selfGrant = await integrityActions.authorizeAdditionalExamAttempt({
    examId: unlimitedExam1,
    studentId: stu1.id,
    reason: 'Student self-approval attempt',
    additionalAttempts: 1,
  });
  assert(!selfGrant.success, '11. Student cannot authorize their own retake');

  // ── 10: Cross-department Instructor denied ──
  currentRequestCookie = instBCookie;
  const crossDeptGrant = await integrityActions.authorizeAdditionalExamAttempt({
    examId: unlimitedExam1,
    studentId: stu1.id,
    reason: 'Cross-department instructor unauthorized approval',
    additionalAttempts: 1,
  });
  assert(
    !crossDeptGrant.success && /Unauthorized/i.test(crossDeptGrant.error || ''),
    '10. Cross-department Instructor cannot authorize retake outside assigned scope'
  );

  // ── 8: Invalid student / exam / stale sourceAttemptId rejected ──
  currentRequestCookie = adminCookie;
  const badExamGrant = await integrityActions.authorizeAdditionalExamAttempt({
    examId: '00000000-0000-0000-0000-000000000000',
    studentId: stu1.id,
    reason: 'Invalid exam target test',
    additionalAttempts: 1,
  });
  const badRoleGrant = await integrityActions.authorizeAdditionalExamAttempt({
    examId: unlimitedExam1,
    studentId: instA.id,
    reason: 'Non-student target test',
    additionalAttempts: 1,
  });
  const staleSourceGrant = await integrityActions.authorizeAdditionalExamAttempt({
    examId: unlimitedExam1,
    studentId: stu1.id,
    sourceAttemptId: u1.attemptId,
    reason: 'Stale non-terminated sourceAttemptId test',
    additionalAttempts: 1,
  });
  assert(
    !badExamGrant.success && !badRoleGrant.success && !staleSourceGrant.success,
    '8. Admin blocked from invalid exam, non-student target, or stale sourceAttemptId'
  );

  // Verify Integrity Review enables Authorize Retake on latest terminated unlimited attempt
  const preRev = await integrityReviewLib.fetchExamIntegrityReview(unlimitedExam1, admin.id, 'admin');
  const revRowU2 = preRev.data?.attempts.find((a) => a.attemptId === u2.attemptId);
  const revRowU1 = preRev.data?.attempts.find((a) => a.attemptId === u1.attemptId);
  assert(
    Boolean(
      revRowU2 &&
        revRowU2.studentStats.terminationHoldActive === true &&
        revRowU2.studentStats.canAuthorizeRetake === true &&
        revRowU1 &&
        revRowU1.studentStats.canAuthorizeRetake === false
    ),
    '20a. Integrity review enables authorization ONLY on latest terminated unlimited attempt row'
  );

  // ── 7 & 13: Concurrent double-authorization yields exactly 1 active grant (strictly 1 slot on unlimited) ──
  const [authA, authB] = await Promise.all([
    integrityActions.authorizeAdditionalExamAttempt({
      examId: unlimitedExam1,
      studentId: stu1.id,
      sourceAttemptId: u2.attemptId,
      reason: 'Approved post-termination retake after proctor review',
      additionalAttempts: 5, // must be clamped to 1 on unlimited termination hold
    }),
    integrityActions.authorizeAdditionalExamAttempt({
      examId: unlimitedExam1,
      studentId: stu1.id,
      sourceAttemptId: u2.attemptId,
      reason: 'Duplicate concurrent authorization attempt',
      additionalAttempts: 1,
    }),
  ]);
  const successes = [authA, authB].filter((r) => r.success);
  const failures = [authA, authB].filter((r) => !r.success);
  assert(
    successes.length === 1 &&
      failures.length === 1 &&
      successes[0].additionalAttempts === 1,
    '7 & 13. Concurrent double-grant serialized to strictly 1 grant of +1 slot on unlimited exam'
  );
  const grantedAuthId = successes[0].authorizationId;

  // Duplicate sequential authorization also blocked
  const dupGrant = await integrityActions.authorizeAdditionalExamAttempt({
    examId: unlimitedExam1,
    studentId: stu1.id,
    sourceAttemptId: u2.attemptId,
    reason: 'Second sequential grant attempt while unused grant exists',
    additionalAttempts: 1,
  });
  assert(!dupGrant.success, '13b. Sequential duplicate grant blocked while unconsumed grant is active');

  // ── 17 & 18: Cross-exam & cross-student grant isolation ──
  currentRequestCookie = stu1Cookie;
  const u2Other = await attemptActions.startExamAttempt(unlimitedExam2);
  await strikeOut(u2Other.attemptId, `p2x_${runTag}`);
  const crossExamBlocked = await attemptActions.startExamAttempt(unlimitedExam2);
  assert(
    !crossExamBlocked.success,
    '17. Retake grant for unlimitedExam1 does NOT authorize terminated unlimitedExam2'
  );

  currentRequestCookie = stu2Cookie;
  const stu2Start = await attemptActions.startExamAttempt(unlimitedExam1);
  await strikeOut(stu2Start.attemptId, `p2s2_${runTag}`);
  const crossStudentBlocked = await attemptActions.startExamAttempt(unlimitedExam1);
  assert(
    !crossStudentBlocked.success,
    '18. Retake grant for stu1 does NOT authorize terminated stu2 on the same exam'
  );

  // ── 9: Assigned Instructor authorizes stu1 on limitedExam (must clamp to 1 even if 5 passed) ──
  currentRequestCookie = instACookie;
  const instGrant = await integrityActions.authorizeAdditionalExamAttempt({
    examId: limitedExam,
    studentId: stu1.id,
    sourceAttemptId: l1.attemptId,
    reason: 'Assigned Dept A instructor approved retake for limited exam',
    additionalAttempts: 5,
  });
  assert(
    instGrant.success === true &&
      instGrant.additionalAttempts === 1 &&
      instGrant.newEffectiveMaxAttempts === 2,
    '9. Assigned Instructor can authorize retake within assigned department (clamped to strictly +1 slot on termination hold)'
  );

  // Student cannot revoke grant
  currentRequestCookie = stu1Cookie;
  const stuRevoke = await integrityActions.revokeRetakeAuthorization({
    authorizationId: grantedAuthId,
    reason: 'Student revoke attempt',
  });
  assert(!stuRevoke.success, '11b. Student cannot revoke retake authorization');

  // ── 15 & 19b: Authorized student starts retake concurrently -> exactly 1 new Attempt #3 ──
  const availAfterGrant = await studentExamLib.fetchAvailableExamsForStudent(stu1Profile);
  const availUnlimAfter = availAfterGrant.exams.find((e) => e.id === unlimitedExam1);
  assert(
    availUnlimAfter &&
      availUnlimAfter.can_start === true &&
      availUnlimAfter.termination_hold_active === false &&
      availUnlimAfter.termination_retake_authorized === true,
    '15a. Student availability switches to Retake Authorized after staff grant'
  );

  const [goA, goB] = await Promise.all([
    attemptActions.startExamAttempt(unlimitedExam1),
    attemptActions.startExamAttempt(unlimitedExam1),
  ]);
  const [[cntAfterGo]] = await conn.query(
    'SELECT COUNT(*) AS cnt FROM exam_attempts WHERE exam_id = ? AND student_id = ?',
    [unlimitedExam1, stu1.id]
  );
  const u3Id = goA.attemptId || goB.attemptId;
  assert(
    goA.success && goB.success && goA.attemptId === goB.attemptId && u3Id !== u2.attemptId && Number(cntAfterGo.cnt) === 3,
    '15b & 19b. Authorized simultaneous start requests yield exactly 1 new Attempt #3'
  );

  // ── 14 & 16: Terminate Attempt #3 -> grant is consumed, cannot reuse, cannot revoke consumed grant ──
  await strikeOut(u3Id, `p2u3_${runTag}`);
  const reuseBlocked = await attemptActions.startExamAttempt(unlimitedExam1);
  assert(
    !reuseBlocked.success,
    '16a. Consumed grant cannot be reused after a subsequent termination (Attempt #3)'
  );

  currentRequestCookie = adminCookie;
  const revokeConsumed = await integrityActions.revokeRetakeAuthorization({
    authorizationId: grantedAuthId,
    reason: 'Attempt to revoke already-consumed unlimited grant',
  });
  assert(
    !revokeConsumed.success,
    '16b. Admin blocked from revoking an already-consumed unlimited-exam termination grant'
  );

  const postRev = await integrityReviewLib.fetchExamIntegrityReview(unlimitedExam1, admin.id, 'admin');
  const consumedItem = postRev.data?.retakeAuthorizations.find((r) => r.id === grantedAuthId);
  const [[termRow]] = await conn.query(
    'SELECT status, violation_count, termination_reason FROM exam_attempts WHERE id = ?',
    [u2.attemptId]
  );
  const [[eventCntRow]] = await conn.query(
    'SELECT COUNT(*) AS cnt FROM exam_violation_events WHERE attempt_id = ?',
    [u2.attemptId]
  );
  const [[auditRow]] = await conn.query(
    "SELECT action_type, details FROM admin_activity_logs WHERE action_type = 'exam_retake_authorize' AND entity_id = ? ORDER BY created_at DESC LIMIT 1",
    [unlimitedExam1]
  );
  assert(
    Boolean(
      consumedItem &&
        consumedItem.isConsumed === true &&
        consumedItem.canRevoke === false &&
        termRow.status === 'terminated' &&
        Number(termRow.violation_count) === 3 &&
        Number(eventCntRow.cnt) === 3 &&
        auditRow &&
        JSON.stringify(auditRow.details).includes('wasTerminationHold')
    ),
    '14. Termination status, violation events, audit log preserved; consumed grant marked Consumed & non-revocable'
  );

  // Revoke unused grant on limitedExam -> re-blocks student
  const revokeUnused = await integrityActions.revokeRetakeAuthorization({
    authorizationId: instGrant.authorizationId,
    reason: 'Revoking unused grant to verify re-block behavior',
  });
  currentRequestCookie = stu1Cookie;
  const blockedAfterRevoke = await attemptActions.startExamAttempt(limitedExam);
  assert(
    revokeUnused.success === true && !blockedAfterRevoke.success,
    '16c. Revoking an unused retake authorization immediately re-blocks the terminated student'
  );

  // Verify prod DB was completely untouched
  const prodAfter = await getProdSnapshot();
  assert(
    Number(prodBefore.terminated_attempts) === Number(prodAfter.terminated_attempts) &&
      Number(prodBefore.total_attempts) === Number(prodAfter.total_attempts) &&
      Number(prodBefore.retake_grants) === Number(prodAfter.retake_grants),
    'Production database exitexam_prep completely untouched (read-only snapshot identical)'
  );
}

try {
  await run();
} catch (err) {
  failed++;
  results.push(`  ❌ FATAL: ${err instanceof Error ? err.stack || err.message : String(err)}`);
} finally {
  if (serverProc && !serverProc.killed) {
    serverProc.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 800));
  }
  if (conn) {
    try {
      if (createdExamIds.length > 0) {
        const ph = createdExamIds.map(() => '?').join(',');
        await conn.query(`DELETE FROM admin_activity_logs WHERE entity_id IN (${ph})`, createdExamIds);
        await conn.query(`DELETE FROM exam_retake_authorizations WHERE exam_id IN (${ph})`, createdExamIds);
        await conn.query(`DELETE FROM exam_violation_events WHERE attempt_id IN (SELECT id FROM exam_attempts WHERE exam_id IN (${ph}))`, createdExamIds);
        await conn.query(`DELETE FROM student_answers WHERE attempt_id IN (SELECT id FROM exam_attempts WHERE exam_id IN (${ph}))`, createdExamIds);
        await conn.query(`DELETE FROM student_question_flags WHERE attempt_id IN (SELECT id FROM exam_attempts WHERE exam_id IN (${ph}))`, createdExamIds);
        await conn.query(`DELETE FROM exam_attempts WHERE exam_id IN (${ph})`, createdExamIds);
        await conn.query(`DELETE FROM question_options WHERE question_id IN (SELECT id FROM questions WHERE exam_id IN (${ph}))`, createdExamIds);
        await conn.query(`DELETE FROM questions WHERE exam_id IN (${ph})`, createdExamIds);
        await conn.query(`DELETE FROM exams WHERE id IN (${ph})`, createdExamIds);
      }
      if (createdUserIds.length > 0) {
        const ph = createdUserIds.map(() => '?').join(',');
        await conn.query(`DELETE FROM instructor_departments WHERE instructor_id IN (${ph})`, createdUserIds);
        await conn.query(`DELETE FROM session WHERE user_id IN (${ph})`, createdUserIds);
        await conn.query(`DELETE FROM account WHERE user_id IN (${ph})`, createdUserIds);
        await conn.query(`DELETE FROM profiles WHERE id IN (${ph})`, createdUserIds);
        await conn.query(`DELETE FROM user WHERE id IN (${ph})`, createdUserIds);
      }
      if (createdDeptIds.length > 0) {
        const ph = createdDeptIds.map(() => '?').join(',');
        await conn.query(`DELETE FROM admin_activity_logs WHERE entity_id IN (${ph})`, createdDeptIds);
        await conn.query(`DELETE FROM departments WHERE id IN (${ph})`, createdDeptIds);
      }
    } catch (cleanErr) {
      console.error('⚠️ Cleanup error:', cleanErr.message);
    }
    await conn.end();
  }
  try {
    await mysqlPool.end();
  } catch {
    // ignore
  }
  fs.rmSync(tmpBuildDir, { recursive: true, force: true });
}

console.log('\n=== Phase 2 Retake Authorization & Termination Enforcement ===');
for (const line of results) console.log(line);
console.log(`\nSummary: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
