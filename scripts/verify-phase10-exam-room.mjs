/**
 * Phase 1 (B10 / Exam Room) — National-Standard Examination Room, Flagging & Integrity Verification
 *
 * Targets `exitexam_migration_test` ONLY (never `exitexam_prep`) and cleans up ONLY
 * records created by this test run (preserving any unrelated test fixtures).
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { spawn, spawnSync } from 'child_process';
import { randomUUID } from 'crypto';
import { createConnection } from 'mysql2/promise';
import { config } from 'dotenv';
import { seedTestUser } from './_test-seed.mjs';

config({ path: '.env.local' });

const PORT = 3105;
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

async function waitForServer(timeoutMs = 30000) {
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

const tmpBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exitexam-p10-'));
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
        path.join(repoRoot, 'src/lib/db/student-exams.ts'),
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
let currentRequestCookie = '';
const origResolveFilename = Module._resolveFilename;
const origLoad = Module._load;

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
    };
  }
  if (request === 'next/cache') return { revalidatePath: () => {} };
  if (request === 'next/navigation') {
    return { redirect: (url) => { throw new Error(`NEXT_REDIRECT:${url}`); } };
  }
  return origLoad.call(this, request, parent, isMain);
};

const authActions = require(path.join(tmpBuildDir, 'actions/auth.js'));
const deptActions = require(path.join(tmpBuildDir, 'actions/departments.js'));
const examActions = require(path.join(tmpBuildDir, 'actions/exams.js'));
const questionActions = require(path.join(tmpBuildDir, 'actions/questions.js'));
const attemptActions = require(path.join(tmpBuildDir, 'actions/attempts.js'));
const studentExamLib = require(path.join(tmpBuildDir, 'lib/db/student-exams.js'));
const integrityLib = require(path.join(tmpBuildDir, 'lib/exam-integrity.js'));
const { mysqlPool } = require(path.join(tmpBuildDir, 'db/mysql.js'));

const serverProc = spawn(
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

const createdUserIds = [];
const createdDeptIds = [];
const createdExamIds = [];
const runTag = randomUUID().slice(0, 8);
let conn;

try {
  // 1. Policy unit tests (never single-event auto-submit)
  const clampedPolicy = integrityLib.getIntegrityPolicy({
    warnThreshold: 1,
    reviewThreshold: 2,
    autoSubmitThreshold: 1,
  });
  assert(
    clampedPolicy.autoSubmitThreshold >= 3 &&
      integrityLib.evaluateIntegrityState(0, clampedPolicy).integrityStatus === 'clean' &&
      integrityLib.evaluateIntegrityState(1, clampedPolicy).integrityStatus === 'warned' &&
      integrityLib.evaluateIntegrityState(1, clampedPolicy).shouldTerminate === false &&
      integrityLib.evaluateIntegrityState(2, clampedPolicy).integrityStatus === 'flagged_review' &&
      integrityLib.evaluateIntegrityState(3, clampedPolicy).integrityStatus === 'terminated' &&
      integrityLib.evaluateIntegrityState(3, clampedPolicy).shouldTerminate === true,
    'Integrity policy engine clamps autoSubmitThreshold >= 3 and evaluates three-strike statuses cleanly'
  );

  const ready = await waitForServer(30000);
  assert(ready, `Next.js server started cleanly on port ${PORT}`);
  if (!ready) throw new Error('Server failed to start');

  conn = await createConnection({ uri: testDbUrl, connectTimeout: 30000, timezone: 'Z' });

  const seedUser = async (name, email, password, role = 'student') => {
    const seeded = await seedTestUser({
      conn,
      baseUrl: BASE_URL,
      name,
      email,
      password,
      role,
      extractSessionCookie,
    });
    createdUserIds.push(seeded.id);
    return seeded;
  };

  const admin = await seedUser(`P10 Admin ${runTag}`, `p10-admin-${runTag}@example.com`, 'AdminPass123!', 'admin');
  const instAssigned = await seedUser(`P10 Inst Assigned ${runTag}`, `p10-inst-a-${runTag}@example.com`, 'InstPass123!', 'instructor');
  const instUnassigned = await seedUser(`P10 Inst Other ${runTag}`, `p10-inst-b-${runTag}@example.com`, 'InstPass123!', 'instructor');
  const studentA = await seedUser(`P10 Student A ${runTag}`, `p10-stua-${runTag}@example.com`, 'StudentPass123!', 'student');
  const studentB = await seedUser(`P10 Student B ${runTag}`, `p10-stub-${runTag}@example.com`, 'StudentPass123!', 'student');

  currentRequestCookie = admin.cookie;
  const deptFd = new FormData();
  deptFd.set('name', `P10 Dept ${runTag}`);
  deptFd.set('code', `P10${runTag.slice(0, 4).toUpperCase()}`);
  await deptActions.createDepartment(null, deptFd);
  const [[dept]] = await conn.query('SELECT id FROM `departments` WHERE code = ?', [
    `P10${runTag.slice(0, 4).toUpperCase()}`,
  ]);
  createdDeptIds.push(dept.id);

  await conn.query(
    'INSERT INTO `instructor_departments` (id, instructor_id, department_id) VALUES (?, ?, ?)',
    [randomUUID(), instAssigned.id, dept.id]
  );

  for (const stu of [studentA, studentB]) {
    currentRequestCookie = stu.cookie;
    await authActions.updateStudentDepartment(dept.id);
  }

  // Create main exam + secondary exam (for cross-exam question check)
  currentRequestCookie = admin.cookie;
  const mkExamFd = (title) => {
    const fd = new FormData();
    fd.set('title', title);
    fd.set('departmentId', dept.id);
    fd.set('examType', 'exit_exam');
    fd.set('examYear', '2026');
    fd.set('durationMinutes', '25');
    fd.set('maxAttempts', '2');
    fd.set('passingScore', '50');
    return fd;
  };

  const ex1 = await examActions.createExam(null, mkExamFd(`P10 Exam ${runTag}`));
  const ex2 = await examActions.createExam(null, mkExamFd(`P10 Other Exam ${runTag}`));
  createdExamIds.push(ex1.examId, ex2.examId);

  const q1 = await questionActions.createQuestion(ex1.examId, {
    questionText: `P10 Q1 (${runTag})`,
    points: 5,
    explanation: `HIDDEN_P10_EXP_${runTag}`,
    options: ['A', 'B', 'C', 'D'].map((k) => ({ optionKey: k, optionText: `Opt ${k}`, isCorrect: k === 'B' })),
  });
  const q2 = await questionActions.createQuestion(ex1.examId, {
    questionText: `P10 Q2 (${runTag})`,
    points: 5,
    explanation: `HIDDEN_P10_EXP_${runTag}`,
    options: ['A', 'B', 'C', 'D'].map((k) => ({ optionKey: k, optionText: `Opt ${k}`, isCorrect: k === 'C' })),
  });
  const otherQ = await questionActions.createQuestion(ex2.examId, {
    questionText: `P10 Other Q (${runTag})`,
    points: 2,
    options: ['A', 'B', 'C', 'D'].map((k) => ({ optionKey: k, optionText: `Opt ${k}`, isCorrect: k === 'A' })),
  });
  await examActions.publishExam(ex1.examId);
  await examActions.publishExam(ex2.examId);

  // Student A starts attempt and tests flagging separately from answers
  currentRequestCookie = studentA.cookie;
  const startA = await attemptActions.startExamAttempt(ex1.examId);
  const attAId = startA.attemptId;

  // Flag UNANSWERED Q1 -> must NOT insert into student_answers!
  const flagQ1 = await attemptActions.toggleQuestionFlag(attAId, q1.questionId, true);
  const [[ansAfterFlag]] = await conn.query(
    'SELECT COUNT(*) AS cnt FROM `student_answers` WHERE attempt_id = ?',
    [attAId]
  );

  // Answer Q2 and flag Q2, then unflag Q1
  const [[q2OptC]] = await conn.query(
    'SELECT id FROM `question_options` WHERE question_id = ? AND option_key = "C"',
    [q2.questionId]
  );
  await attemptActions.saveStudentAnswer(attAId, q2.questionId, q2OptC.id);
  await attemptActions.toggleQuestionFlag(attAId, q2.questionId, true);
  const unflagQ1 = await attemptActions.toggleQuestionFlag(attAId, q1.questionId, false);
  const crossExamFlag = await attemptActions.toggleQuestionFlag(attAId, otherQ.questionId, true);

  // Simulated refresh -> verify flaggedQuestionIds and savedAnswers persist independently
  const sessRefresh = await attemptActions.getActiveAttemptSession(attAId);

  assert(
    flagQ1.success === true &&
      Number(ansAfterFlag.cnt) === 0 &&
      unflagQ1.success === true &&
      Boolean(crossExamFlag.error && /does not belong/i.test(crossExamFlag.error)) &&
      sessRefresh.flaggedQuestionIds?.length === 1 &&
      sessRefresh.flaggedQuestionIds[0] === q2.questionId &&
      Object.keys(sessRefresh.savedAnswers || {}).length === 1 &&
      sessRefresh.savedAnswers?.[q2.questionId] === q2OptC.id,
    'Question flagging persists across refresh separately from student_answers and blocks cross-exam questions'
  );

  // Cross-student isolation for flag & violation calls
  currentRequestCookie = studentB.cookie;
  const crossFlag = await attemptActions.toggleQuestionFlag(attAId, q1.questionId, true);
  const crossViol = await attemptActions.recordExamViolation(
    attAId,
    'tab_hidden',
    `cross_${runTag}_1`,
    'Tamper test'
  );
  assert(
    Boolean(crossFlag.error && /unauthorized/i.test(crossFlag.error)) &&
      Boolean(crossViol.error && /unauthorized/i.test(crossViol.error)),
    'Student B is blocked from modifying Student A flags or recording violation events'
  );

  // Student A records integrity violations + duplicate clientEventId prevention
  currentRequestCookie = studentA.cookie;
  const badType = await attemptActions.recordExamViolation(attAId, 'bad_type', `bad_${runTag}_1`);
  const badCid = await attemptActions.recordExamViolation(attAId, 'tab_hidden', 'x');

  const v1 = await attemptActions.recordExamViolation(
    attAId,
    'fullscreen_exit',
    `evt_${runTag}_1`,
    'Exited fullscreen'
  );
  const v1Dup = await attemptActions.recordExamViolation(
    attAId,
    'fullscreen_exit',
    `evt_${runTag}_1`,
    'Duplicate retry'
  );
  const v2 = await attemptActions.recordExamViolation(
    attAId,
    'tab_hidden',
    `evt_${runTag}_2`,
    'Tab hidden'
  );

  const sessAfterViol = await attemptActions.getActiveAttemptSession(attAId);

  assert(
    Boolean(badType.error) &&
      Boolean(badCid.error) &&
      v1.success === true &&
      v1.violationCount === 1 &&
      v1.integrityStatus === 'warned' &&
      v1.terminated === false &&
      v1Dup.success === true &&
      v1Dup.deduplicated === true &&
      v1Dup.violationCount === 1 &&
      v2.violationCount === 2 &&
      v2.integrityStatus === 'flagged_review' &&
      v2.terminated === false &&
      sessAfterViol.attempt?.violation_count === 2 &&
      sessAfterViol.attempt?.integrity_status === 'flagged_review',
    'Violation recording deduplicates retries, enforces allowlists, issues warning 1 and final warning 2 before strike 3'
  );

  // HTTP Exam Room check: distraction-free (no Sidebar), Day/Night + Flag UI present, zero answer keys leaked
  const takeRes = await fetch(`${BASE_URL}/student/exams/${ex1.examId}/take`, {
    headers: { Cookie: studentA.cookie },
    redirect: 'manual',
  });
  const takeHtml = await takeRes.text();
  assert(
    takeRes.status === 200 &&
      takeHtml.includes('Exam Prep') &&
      takeHtml.includes('oda-bultum-university-logo.png') &&
      takeHtml.includes('Question Navigator') &&
      takeHtml.includes('Flagged for Review') &&
      !takeHtml.includes('My Dashboard') &&
      !takeHtml.includes(`HIDDEN_P10_EXP_${runTag}`),
    'Exam Room HTTP renders distraction-free full-screen UI with flag/theme controls and zero answer-key leakage'
  );

  // Submit Student A attempt -> verify flags/violations blocked post-submit & score intact
  const subA = await attemptActions.submitExamAttempt(attAId);
  const postSubmitFlag = await attemptActions.toggleQuestionFlag(attAId, q1.questionId, true);
  assert(
    subA.success === true &&
      subA.attempt?.percentage === 50 &&
      subA.attempt?.passed === true &&
      subA.attempt?.integrity_status === 'flagged_review' &&
      Boolean(postSubmitFlag.error),
    'Submission preserves flagged_review audit state, calculates 50% pass, and blocks post-submit flag edits'
  );

  // Student B tests configurable auto-submit policy threshold (= 3)
  currentRequestCookie = studentB.cookie;
  const startB = await attemptActions.startExamAttempt(ex1.examId);
  const attBId = startB.attemptId;
  const [[q1OptB]] = await conn.query(
    'SELECT id FROM `question_options` WHERE question_id = ? AND option_key = "B"',
    [q1.questionId]
  );
  await attemptActions.saveStudentAnswer(attBId, q1.questionId, q1OptB.id);

  const policy = { warnThreshold: 1, reviewThreshold: 2, autoSubmitThreshold: 3 };
  const b1 = await studentExamLib.recordViolationForAttempt(attBId, studentB.id, {
    eventType: 'fullscreen_exit',
    clientEventId: `b_${runTag}_1`,
    policyOverride: policy,
  });
  const b2 = await studentExamLib.recordViolationForAttempt(attBId, studentB.id, {
    eventType: 'tab_hidden',
    clientEventId: `b_${runTag}_2`,
    policyOverride: policy,
  });
  const b3 = await studentExamLib.recordViolationForAttempt(attBId, studentB.id, {
    eventType: 'navigation_attempt',
    clientEventId: `b_${runTag}_3`,
    policyOverride: policy,
  });

  const [[attBRow]] = await conn.query(
    'SELECT status, integrity_status, termination_reason, passed FROM `exam_attempts` WHERE id = ?',
    [attBId]
  );
  const resBHtml = await (
    await fetch(`${BASE_URL}/student/results/${attBId}`, {
      headers: { Cookie: studentB.cookie },
      redirect: 'manual',
    })
  ).text();

  assert(
    b1.terminated === false &&
      b1.integrityStatus === 'warned' &&
      b2.terminated === false &&
      b2.integrityStatus === 'flagged_review' &&
      b3.terminated === true &&
      b3.finalizedAttemptId === attBId &&
      attBRow.status === 'terminated' &&
      attBRow.integrity_status === 'terminated' &&
      Boolean(attBRow.termination_reason) &&
      Boolean(attBRow.passed) === false &&
      resBHtml.includes('Terminated (Integrity Violation)'),
    'Three-strike integrity policy immediately terminates attempt on 3rd strike and shows termination summary'
  );

  // Expiration guard: start retake for Student A, backdate deadline, ensure flag + violation auto-finalize as expired
  currentRequestCookie = studentA.cookie;
  const startA2 = await attemptActions.startExamAttempt(ex1.examId);
  await conn.query(
    'UPDATE `exam_attempts` SET started_at = UTC_TIMESTAMP() - INTERVAL 40 MINUTE, deadline_at = UTC_TIMESTAMP() - INTERVAL 1 MINUTE WHERE id = ?',
    [startA2.attemptId]
  );
  const expiredFlag = await attemptActions.toggleQuestionFlag(startA2.attemptId, q1.questionId, true);
  const [[attA2Row]] = await conn.query('SELECT status FROM `exam_attempts` WHERE id = ?', [
    startA2.attemptId,
  ]);
  assert(
    expiredFlag.expired === true && attA2Row.status === 'expired',
    'Expired attempts reject flag mutations and finalize cleanly as expired'
  );

  // Admin & Instructor Integrity Review authorization, department isolation, and HTTP rendering
  currentRequestCookie = admin.cookie;
  const adminReview = await examActions.listExamIntegrityReviews(ex1.examId);
  currentRequestCookie = instAssigned.cookie;
  const instAssignedReview = await examActions.listExamIntegrityReviews(ex1.examId);
  currentRequestCookie = instUnassigned.cookie;
  const instUnassignedReview = await examActions.listExamIntegrityReviews(ex1.examId);
  currentRequestCookie = studentA.cookie;
  const studentReview = await examActions.listExamIntegrityReviews(ex1.examId);

  const [adminDetailRes, instAssignedDetailRes, instUnassignedDetailRes] = await Promise.all([
    fetch(`${BASE_URL}/admin/exams/${ex1.examId}`, { headers: { Cookie: admin.cookie }, redirect: 'manual' }),
    fetch(`${BASE_URL}/instructor/exams/${ex1.examId}`, { headers: { Cookie: instAssigned.cookie }, redirect: 'manual' }),
    fetch(`${BASE_URL}/instructor/exams/${ex1.examId}`, { headers: { Cookie: instUnassigned.cookie }, redirect: 'manual' }),
  ]);
  const [adminDetailHtml, instAssignedHtml, instUnassignedHtml] = await Promise.all([
    adminDetailRes.text(),
    instAssignedDetailRes.text(),
    instUnassignedDetailRes.text(),
  ]);

  const attAReview = adminReview.review?.attempts.find((a) => a.attemptId === attAId);
  assert(
    adminReview.review?.attempts.length === 3 &&
      attAReview?.violationCount === 2 &&
      attAReview?.integrityStatus === 'flagged_review' &&
      attAReview?.events.length === 2 &&
      instAssignedReview.review?.attempts.length === 3 &&
      Boolean(instUnassignedReview.error && /unauthorized/i.test(instUnassignedReview.error)) &&
      Boolean(studentReview.error && /forbidden/i.test(studentReview.error)) &&
      adminDetailRes.status === 200 &&
      adminDetailHtml.includes('Attempt Integrity, Violation Events &amp; Retake Authorizations') &&
      adminDetailHtml.includes(`P10 Student A ${runTag}`) &&
      !adminDetailHtml.includes(studentA.email) &&
      instAssignedDetailRes.status === 200 &&
      instAssignedHtml.includes('Attempt Integrity, Violation Events &amp; Retake Authorizations') &&
      instUnassignedHtml.includes('Department Access Forbidden'),
    'Admin and assigned Instructor review violation logs cleanly while unassigned Instructor and Student are blocked without leaking extra PII'
  );
} catch (err) {
  console.error('❌ Verification error:', err instanceof Error ? err.stack || err.message : err);
  failed++;
} finally {
  if (conn) {
    const trackedEntityIds = new Set([...createdExamIds, ...createdUserIds, ...createdDeptIds]);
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
    const [[{ p10Left }]] = await conn.query('SELECT COUNT(*) AS p10Left FROM `user` WHERE email LIKE ?', [
      `p10-%-${runTag}@example.com`,
    ]);
    console.log(`\nCleanup [${runTag}] in ${TARGET_DB} — auditLogsRemoved=${trackedAuditIds.size}, synthetic p10 users remaining: ${p10Left}`);
    await conn.end();
  }
  await mysqlPool.end().catch(() => {});
  serverProc.kill('SIGTERM');
  fs.rmSync(tmpBuildDir, { recursive: true, force: true });
}

console.log('\n════════════════════════════════════════════════════════════════');
console.log('  Phase 1 (B10) Examination Room & Integrity Verification Results');
console.log('════════════════════════════════════════════════════════════════');
results.forEach((r) => console.log(r));
console.log(`\n  Total: ${passed + failed}  |  PASSED: ${passed}  |  FAILED: ${failed}`);
console.log('════════════════════════════════════════════════════════════════\n');

process.exit(failed > 0 ? 1 : 0);
