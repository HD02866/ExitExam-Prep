/**
 * Phase B7 — Student Examination, Attempts, Timer, Submission, Scoring & Results Verification Suite
 *
 * Tests strictly against `exitexam_migration_test` (never touches `exitexam_prep`):
 *  - Eligibility & discovery (published/dept scoping, unpublished/archived/other-dept blocked, non-student blocked)
 *  - Transactional attempt creation, duplicate active prevention, resumption, max_attempts enforcement
 *  - Server-controlled timer (remainingMs calculation, refresh preservation, deadline enforcement, expired auto-finalization)
 *  - Answer persistence & upsert, invalid option / cross-exam question rejection, post-submission lock
 *  - Strict answer-key security (zero `is_correct`/`explanation` leakage in student DTO or HTML)
 *  - Authoritative decimal-safe scoring, passing threshold, idempotent submission, manual-key safeguard
 *  - Attempt history & results authorization (cross-student isolation via action and HTTP route)
 *  - Concurrency (`Promise.all` start race), DB constraints (`uq_attempt_one_active`, `uq_answer_attempt_question`, `ON DELETE RESTRICT`), and tx rollback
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

const PORT = 3101;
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
    if (firstPart.startsWith('exitexam.session_token=')) {
      return firstPart;
    }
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
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

function containsSensitiveAnswerKeys(value) {
  const str = JSON.stringify(value);
  return /"is_correct"|"isCorrect"|"correct_question_id"|"correctQuestionId"|"explanation"/.test(str);
}

// Compile B7 & related TypeScript modules to temp CJS
const tmpBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exitexam-b7-'));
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
        paths: {
          '@/*': ['src/*'],
        },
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
        path.join(repoRoot, 'src/actions/attempts.ts'),
        path.join(repoRoot, 'src/actions/auth.ts'),
        path.join(repoRoot, 'src/actions/departments.ts'),
        path.join(repoRoot, 'src/actions/courses.ts'),
        path.join(repoRoot, 'src/actions/exams.ts'),
        path.join(repoRoot, 'src/actions/questions.ts'),
        path.join(repoRoot, 'src/lib/db/student-exams.ts'),
        path.join(repoRoot, 'src/lib/db/mappers.ts'),
        path.join(repoRoot, 'src/lib/db/errors.ts'),
      ],
    },
    null,
    2
  )
);

console.log('[phase7-verify] Compiling B7 TypeScript modules...');
const compileRes = spawnSync(
  process.execPath,
  ['./node_modules/typescript/bin/tsc', '-p', tmpTsConfigPath],
  { encoding: 'utf8', windowsHide: true }
);
console.log(`[phase7-verify] TypeScript compile finished (status=${compileRes.status})`);

if (compileRes.status !== 0) {
  console.error('❌ Failed to compile B7 modules for test harness:');
  console.error(compileRes.stdout, compileRes.stderr);
  fs.rmSync(tmpBuildDir, { recursive: true, force: true });
  process.exit(1);
}

const require = createRequire(import.meta.url);
const Module = require('module');

let currentRequestCookie = '';
const mockHeaders = () => {
  const h = new Headers();
  if (currentRequestCookie) {
    h.set('cookie', currentRequestCookie);
  }
  return h;
};

const origResolveFilename = Module._resolveFilename;
const origLoad = Module._load;

Module._resolveFilename = function (request, parent, isMain, options) {
  if (request.startsWith('@/')) {
    const mapped = path.join(tmpBuildDir, request.slice(2));
    return origResolveFilename.call(this, mapped, parent, isMain, options);
  }
  try {
    return origResolveFilename.call(this, request, parent, isMain, options);
  } catch (err) {
    if (
      err &&
      err.code === 'MODULE_NOT_FOUND' &&
      !request.startsWith('.') &&
      !path.isAbsolute(request)
    ) {
      const nextOpts = {
        ...options,
        paths: [path.join(repoRoot, 'node_modules'), ...(options?.paths || [])],
      };
      return origResolveFilename.call(this, request, parent, isMain, nextOpts);
    }
    throw err;
  }
};

Module._load = function (request, parent, isMain) {
  if (request === 'next/headers') {
    return { headers: mockHeaders };
  }
  if (request === 'next/cache') {
    return { revalidatePath: () => {} };
  }
  if (request === 'next/navigation') {
    return {
      redirect: (url) => {
        throw new Error(`NEXT_REDIRECT:${url}`);
      },
    };
  }
  return origLoad.call(this, request, parent, isMain);
};

console.log('[phase7-verify] Loading compiled modules & starting Next.js server...');
const attemptActions = require(path.join(tmpBuildDir, 'actions/attempts.js'));
const authActions = require(path.join(tmpBuildDir, 'actions/auth.js'));
const deptActions = require(path.join(tmpBuildDir, 'actions/departments.js'));
const courseActions = require(path.join(tmpBuildDir, 'actions/courses.js'));
const examActions = require(path.join(tmpBuildDir, 'actions/exams.js'));
const questionActions = require(path.join(tmpBuildDir, 'actions/questions.js'));
const dbErrors = require(path.join(tmpBuildDir, 'lib/db/errors.js'));
const { mysqlDb, mysqlPool } = require(path.join(tmpBuildDir, 'db/mysql.js'));
const { examAttempts, studentAnswers } = require(path.join(tmpBuildDir, 'db/schema/mysql/attempts.js'));

const serverProc = spawn(
  process.execPath,
  ['./node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(PORT)],
  {
    env: {
      ...process.env,
      MYSQL_DATABASE_URL: testDbUrl,
      BETTER_AUTH_URL: BASE_URL,
      NEXT_PUBLIC_APP_URL: BASE_URL,
      PORT: String(PORT),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  }
);

let serverLogs = '';
serverProc.stdout.on('data', (d) => (serverLogs += d.toString()));
serverProc.stderr.on('data', (d) => (serverLogs += d.toString()));

const createdUserIds = [];
const createdDeptIds = [];
const createdCourseIds = [];
const createdExamIds = [];
const runTag = randomUUID().slice(0, 8);
const secretExplanationMarker = `SECRET_INSTRUCTOR_RATIONALE_${runTag}`;
let conn;

function makeOptions(correctKey = 'B') {
  return ['A', 'B', 'C', 'D'].map((k) => ({
    optionKey: k,
    optionText: `Choice ${k} (${runTag})`,
    isCorrect: k === correctKey,
  }));
}

try {
  console.log('[phase7-verify] Waiting for Next.js production server...');
  const ready = await waitForServer(30000);
  assert(ready, 'Next.js production server started on port 3101');
  if (!ready) {
    console.error('Server logs:\n', serverLogs);
    throw new Error('Next.js server failed to start');
  }

  conn = await createConnection({
    uri: testDbUrl,
    connectTimeout: 30000,
    timezone: 'Z',
  });
  await conn.query("SET time_zone = '+00:00'");

  const signUpUser = async (name, email, password, role = 'student') => {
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

  const admin = await signUpUser(
    `B7 Admin ${runTag}`,
    `b7-admin-${runTag}@example.com`,
    'AdminPass123!',
    'admin'
  );
  const instructor = await signUpUser(
    `B7 Instructor ${runTag}`,
    `b7-inst-${runTag}@example.com`,
    'InstPass123!',
    'instructor'
  );
  const studentCS = await signUpUser(
    `B7 Student CS1 ${runTag}`,
    `b7-stu1-${runTag}@example.com`,
    'StudentPass123!',
    'student'
  );
  const studentCS2 = await signUpUser(
    `B7 Student CS2 ${runTag}`,
    `b7-stu2-${runTag}@example.com`,
    'StudentPass123!',
    'student'
  );
  const studentNoDept = await signUpUser(
    `B7 Student NoDept ${runTag}`,
    `b7-stunodept-${runTag}@example.com`,
    'StudentPass123!',
    'student'
  );

  // Seed CS and EE departments & courses
  currentRequestCookie = admin.cookie;
  const csCode = `B7CS${runTag.slice(0, 4).toUpperCase()}`;
  const eeCode = `B7EE${runTag.slice(0, 4).toUpperCase()}`;

  const csDeptFd = new FormData();
  csDeptFd.set('name', `B7 Computer Science ${runTag}`);
  csDeptFd.set('code', csCode);
  await deptActions.createDepartment(null, csDeptFd);

  const eeDeptFd = new FormData();
  eeDeptFd.set('name', `B7 Electrical Engineering ${runTag}`);
  eeDeptFd.set('code', eeCode);
  await deptActions.createDepartment(null, eeDeptFd);

  const [[csDept]] = await conn.query('SELECT id FROM `departments` WHERE code = ?', [csCode]);
  const [[eeDept]] = await conn.query('SELECT id FROM `departments` WHERE code = ?', [eeCode]);
  createdDeptIds.push(csDept.id, eeDept.id);

  const csCourseFd = new FormData();
  csCourseFd.set('code', 'CS401');
  csCourseFd.set('title', `Distributed Systems ${runTag}`);
  csCourseFd.set('departmentId', csDept.id);
  await courseActions.createCourse(null, csCourseFd);
  const [[csCourse]] = await conn.query(
    'SELECT id FROM `courses` WHERE department_id = ? AND code = ?',
    [csDept.id, 'CS401']
  );
  createdCourseIds.push(csCourse.id);

  // Enroll studentCS and studentCS2 in CS department
  currentRequestCookie = studentCS.cookie;
  await authActions.updateStudentDepartment(csDept.id);
  currentRequestCookie = studentCS2.cookie;
  await authActions.updateStudentDepartment(csDept.id);

  // Create published CS Course Exam (maxAttempts = 2, passingScore = 70, 3 questions totaling 5.00 marks)
  currentRequestCookie = admin.cookie;
  const createPublishedCs = async (title, maxAttempts = 2, passingScore = 70, durationMinutes = 45) => {
    const fd = new FormData();
    fd.set('title', title);
    fd.set('description', `Exam instructions for ${title}`);
    fd.set('departmentId', csDept.id);
    fd.set('examType', 'course_exam');
    fd.set('courseId', csCourse.id);
    fd.set('examYear', '2026');
    fd.set('durationMinutes', String(durationMinutes));
    fd.set('maxAttempts', String(maxAttempts));
    fd.set('passingScore', String(passingScore));
    const res = await examActions.createExam(null, fd);
    createdExamIds.push(res.examId);
    return res.examId;
  };

  const csExamId = await createPublishedCs(`CS Distributed Exam ${runTag}`, 2, 70, 45);
  const q1Create = await questionActions.createQuestion(csExamId, {
    questionText: `Q1 Distributed Consensus (${runTag})`,
    points: 2.5,
    explanation: secretExplanationMarker,
    options: makeOptions('B'),
  });
  const q2Create = await questionActions.createQuestion(csExamId, {
    questionText: `Q2 Lamport Clocks (${runTag})`,
    points: 1.5,
    explanation: secretExplanationMarker,
    options: makeOptions('D'),
  });
  const q3Create = await questionActions.createQuestion(csExamId, {
    questionText: `Q3 Replication (${runTag})`,
    points: 1.0,
    explanation: secretExplanationMarker,
    options: makeOptions('A'),
  });
  await examActions.publishExam(csExamId);

  // Single-attempt CS Exit Exam for max_attempts=1 + expiry tests
  const singleExamFd = new FormData();
  singleExamFd.set('title', `CS Exit Single Attempt ${runTag}`);
  singleExamFd.set('departmentId', csDept.id);
  singleExamFd.set('examType', 'exit_exam');
  singleExamFd.set('examYear', '2026');
  singleExamFd.set('durationMinutes', '30');
  singleExamFd.set('maxAttempts', '1');
  singleExamFd.set('passingScore', '50');
  const singleExamRes = await examActions.createExam(null, singleExamFd);
  const singleExamId = singleExamRes.examId;
  createdExamIds.push(singleExamId);
  const sq1 = await questionActions.createQuestion(singleExamId, {
    questionText: `Single Exam Q1 (${runTag})`,
    points: 2.0,
    options: makeOptions('C'),
  });
  await questionActions.createQuestion(singleExamId, {
    questionText: `Single Exam Q2 (${runTag})`,
    points: 2.0,
    options: makeOptions('A'),
  });
  await examActions.publishExam(singleExamId);

  // Draft CS exam & Archived CS exam & Published EE exam
  const draftCsId = await createPublishedCs(`Draft CS Exam ${runTag}`, 1, 50, 30);
  await questionActions.createQuestion(draftCsId, {
    questionText: 'Draft Question',
    points: 1,
    options: makeOptions('A'),
  });

  const archivedCsId = await createPublishedCs(`Archived CS Exam ${runTag}`, 1, 50, 30);
  await questionActions.createQuestion(archivedCsId, {
    questionText: 'Archived Question',
    points: 1,
    options: makeOptions('A'),
  });
  await examActions.publishExam(archivedCsId);
  await examActions.archiveExam(archivedCsId);

  const eeFd = new FormData();
  eeFd.set('title', `Published EE Exit Exam ${runTag}`);
  eeFd.set('departmentId', eeDept.id);
  eeFd.set('examType', 'exit_exam');
  eeFd.set('examYear', '2026');
  eeFd.set('durationMinutes', '60');
  eeFd.set('maxAttempts', '1');
  eeFd.set('passingScore', '50');
  const eeExamRes = await examActions.createExam(null, eeFd);
  const eeExamId = eeExamRes.examId;
  createdExamIds.push(eeExamId);
  const eeQ = await questionActions.createQuestion(eeExamId, {
    questionText: `EE Question (${runTag})`,
    points: 1,
    options: makeOptions('A'),
  });
  await examActions.publishExam(eeExamId);

  const [q1Options] = await conn.query(
    'SELECT id, option_key FROM `question_options` WHERE question_id = ? ORDER BY option_key',
    [q1Create.questionId]
  );
  const [q2Options] = await conn.query(
    'SELECT id, option_key FROM `question_options` WHERE question_id = ? ORDER BY option_key',
    [q2Create.questionId]
  );
  const [eeQOptions] = await conn.query(
    'SELECT id, option_key FROM `question_options` WHERE question_id = ? ORDER BY option_key',
    [eeQ.questionId]
  );
  const [sq1Options] = await conn.query(
    'SELECT id, option_key FROM `question_options` WHERE question_id = ? ORDER BY option_key',
    [sq1.questionId]
  );

  // ── A. Eligibility & Discovery ──────────────────────────────────────────────
  console.log('[phase7-verify] Testing A. Eligibility, discovery, and role guards...');
  const [unauthExams, unauthResults] = await Promise.all([
    fetch(`${BASE_URL}/student/exams`, { redirect: 'manual' }),
    fetch(`${BASE_URL}/student/results`, { redirect: 'manual' }),
  ]);
  assert(
    unauthExams.status >= 300 &&
      (unauthExams.headers.get('location') || '').includes('/login') &&
      unauthResults.status >= 300 &&
      (unauthResults.headers.get('location') || '').includes('/login'),
    'Unauthenticated requests to /student/exams and /student/results redirect to /login'
  );

  for (const nonStudent of [
    { label: 'admin', cookie: admin.cookie },
    { label: 'instructor', cookie: instructor.cookie },
  ]) {
    currentRequestCookie = nonStudent.cookie;
    const nsStart = await attemptActions.startExamAttempt(csExamId);
    const nsList = await attemptActions.listMyAvailableExams();
    const nsSub = await attemptActions.submitExamAttempt(randomUUID());
    assert(
      Boolean(nsStart.error && /forbidden/i.test(nsStart.error)) &&
        Boolean(nsList.error && /forbidden/i.test(nsList.error)) &&
        Boolean(nsSub.error && /forbidden/i.test(nsSub.error)),
      `${nonStudent.label} role rejected (Forbidden) from student-only exam attempt operations`
    );
  }

  currentRequestCookie = studentNoDept.cookie;
  const noDeptStart = await attemptActions.startExamAttempt(csExamId);
  assert(
    Boolean(noDeptStart.error && /department/i.test(noDeptStart.error)),
    'Student without declared department cannot start examination'
  );

  currentRequestCookie = studentCS.cookie;
  const listed = await attemptActions.listMyAvailableExams();
  const [unpubStart, archStart, otherDeptStart] = await Promise.all([
    attemptActions.startExamAttempt(draftCsId),
    attemptActions.startExamAttempt(archivedCsId),
    attemptActions.startExamAttempt(eeExamId),
  ]);
  assert(
    listed.exams.some((e) => e.id === csExamId) &&
      listed.exams.some((e) => e.id === singleExamId) &&
      !listed.exams.some((e) => e.id === draftCsId) &&
      !listed.exams.some((e) => e.id === archivedCsId) &&
      !listed.exams.some((e) => e.id === eeExamId) &&
      Boolean(unpubStart.error) &&
      Boolean(archStart.error) &&
      Boolean(otherDeptStart.error && /different academic department/i.test(otherDeptStart.error)),
    'Student discovery lists only eligible published dept exams and blocks draft/archived/other-dept starts'
  );

  // ── B & C & E. Attempt Lifecycle, Concurrency, Server Timer & Answer-Key Security
  console.log('[phase7-verify] Testing B/C/E. Attempt lifecycle, concurrency, timer & answer-key security...');
  currentRequestCookie = studentCS.cookie;
  const [race1, race2] = await Promise.all([
    attemptActions.startExamAttempt(csExamId),
    attemptActions.startExamAttempt(csExamId),
  ]);
  const attempt1Id = race1.attemptId || race2.attemptId;
  const [[{ activeCountAfterRace }]] = await conn.query(
    'SELECT COUNT(*) AS activeCountAfterRace FROM `exam_attempts` WHERE student_id = ? AND exam_id = ? AND status = "in_progress"',
    [studentCS.id, csExamId]
  );
  assert(
    Boolean(attempt1Id) &&
      race1.attemptId === race2.attemptId &&
      Number(activeCountAfterRace) === 1,
    'Concurrent startExamAttempt calls converge atomically to a single in_progress attempt',
    `race1=${JSON.stringify(race1)} race2=${JSON.stringify(race2)} activeCount=${activeCountAfterRace}`
  );

  const [[attempt1Db]] = await conn.query('SELECT * FROM `exam_attempts` WHERE id = ?', [
    attempt1Id,
  ]);
  const durationDiffMs =
    new Date(attempt1Db.deadline_at).getTime() - new Date(attempt1Db.started_at).getTime();
  assert(
    attempt1Db.status === 'in_progress' &&
      attempt1Db.attempt_number === 1 &&
      durationDiffMs === 45 * 60_000,
    'Server persists exact deadline = started_at + duration_minutes in UTC'
  );

  // Simulate page refresh / session recovery + answer-key leakage inspection
  const session1 = await attemptActions.getActiveAttemptSession(attempt1Id);
  const session2 = await attemptActions.getActiveAttemptSession(attempt1Id);
  const sessionHasLeakedKey =
    containsSensitiveAnswerKeys(session1.questions) ||
    containsSensitiveAnswerKeys(session1.exam);
  assert(
    session1.success === true &&
      session1.questions?.length === 3 &&
      session1.remainingMs > 0 &&
      session1.remainingMs <= 45 * 60_000 &&
      session1.attempt?.deadline_at === session2.attempt?.deadline_at &&
      !sessionHasLeakedKey,
    'Session recovery preserves original server deadline and strictly omits answer keys and explanations'
  );

  // Cross-student isolation checks
  currentRequestCookie = studentCS2.cookie;
  const crossSess = await attemptActions.getActiveAttemptSession(attempt1Id);
  const crossSave = await attemptActions.saveStudentAnswer(
    attempt1Id,
    q1Create.questionId,
    q1Options.find((o) => o.option_key === 'B').id
  );
  const crossSub = await attemptActions.submitExamAttempt(attempt1Id);
  const crossRes = await attemptActions.getMyAttemptResult(attempt1Id);
  assert(
    Boolean(crossSess.error && /unauthorized/i.test(crossSess.error)) &&
      Boolean(crossSave.error && /unauthorized/i.test(crossSave.error)) &&
      Boolean(crossSub.error && /unauthorized/i.test(crossSub.error)) &&
      crossRes.attempt === null &&
      Boolean(crossRes.error && /unauthorized/i.test(crossRes.error)),
    'Student B cannot read, answer, submit, or view results of Student A attempt'
  );

  // ── D. Answer Persistence, Upsert & Validation ──────────────────────────────
  console.log('[phase7-verify] Testing D. Answer saving, upsert, and validation...');
  currentRequestCookie = studentCS.cookie;
  const optA_Q1 = q1Options.find((o) => o.option_key === 'A').id;
  const optB_Q1 = q1Options.find((o) => o.option_key === 'B').id; // correct
  const optA_Q2 = q2Options.find((o) => o.option_key === 'A').id; // wrong (correct is D)
  const optD_Q2 = q2Options.find((o) => o.option_key === 'D').id; // correct

  const save1 = await attemptActions.saveStudentAnswer(attempt1Id, q1Create.questionId, optA_Q1);
  const save2 = await attemptActions.saveStudentAnswer(attempt1Id, q1Create.questionId, optB_Q1); // upsert -> B
  const saveWrongQ2 = await attemptActions.saveStudentAnswer(
    attempt1Id,
    q2Create.questionId,
    optA_Q2
  );
  // Reject invalid cross-question option and cross-exam question
  const badOptionMismatch = await attemptActions.saveStudentAnswer(
    attempt1Id,
    q1Create.questionId,
    optA_Q2
  );
  const badCrossExamQ = await attemptActions.saveStudentAnswer(
    attempt1Id,
    eeQ.questionId,
    eeQOptions[0].id
  );
  const [[{ q1AnswerRows }]] = await conn.query(
    'SELECT COUNT(*) AS q1AnswerRows FROM `student_answers` WHERE attempt_id = ? AND question_id = ?',
    [attempt1Id, q1Create.questionId]
  );
  const recoveredSess = await attemptActions.getActiveAttemptSession(attempt1Id);

  assert(
    save1.success === true &&
      save2.success === true &&
      saveWrongQ2.success === true &&
      Number(q1AnswerRows) === 1 &&
      recoveredSess.savedAnswers?.[q1Create.questionId] === optB_Q1 &&
      recoveredSess.savedAnswers?.[q2Create.questionId] === optA_Q2 &&
      Boolean(badOptionMismatch.error) &&
      Boolean(badCrossExamQ.error),
    'saveStudentAnswer upserts atomically, recovers on refresh, and rejects mismatched option/cross-exam questions'
  );

  // HTTP active take runner SSR check (ensure saved answer recovered and zero explanation leaked)
  const takePageRes = await fetch(`${BASE_URL}/student/exams/${csExamId}/take`, {
    headers: { Cookie: studentCS.cookie },
    redirect: 'manual',
  });
  const takePageHtml = await takePageRes.text();
  const eeInstrRes = await fetch(`${BASE_URL}/student/exams/${eeExamId}`, {
    headers: { Cookie: studentCS.cookie },
    redirect: 'manual',
  });
  const eeInstrHtml = await eeInstrRes.text();
  assert(
    takePageRes.status === 200 &&
      takePageHtml.includes(`Q1 Distributed Consensus (${runTag})`) &&
      !takePageHtml.includes(secretExplanationMarker) &&
      !takePageHtml.includes('"is_correct"') &&
      eeInstrRes.status === 200 &&
      eeInstrHtml.includes('Examination Unavailable'),
    'HTTP /student/exams/[id]/take renders safe questions without answer keys; cross-dept exam URL blocked'
  );

  // ── F. Manual Submission, Scoring, Idempotency & Retake Attempt #2 ──────────
  console.log('[phase7-verify] Testing F. Authoritative scoring, idempotency, and expiration...');
  // Q1=2.5 (correct), Q2=1.5 (wrong), Q3=1.0 (unanswered) -> earned 2.50 / 5.00 = 50.00% (< 70% => FAIL)
  const sub1 = await attemptActions.submitExamAttempt(attempt1Id);
  const sub1Repeat = await attemptActions.submitExamAttempt(attempt1Id);
  const saveAfterSubmit = await attemptActions.saveStudentAnswer(
    attempt1Id,
    q1Create.questionId,
    optA_Q1
  );
  const reopenAfterSubmit = await attemptActions.getActiveAttemptSession(attempt1Id);

  assert(
    sub1.success === true &&
      sub1.attempt?.status === 'submitted' &&
      sub1.attempt?.earned_marks === 2.5 &&
      sub1.attempt?.max_marks === 5 &&
      sub1.attempt?.percentage === 50 &&
      sub1.attempt?.passed === false &&
      sub1Repeat.success === true &&
      sub1Repeat.alreadyFinalized === true &&
      sub1Repeat.attempt?.earned_marks === 2.5 &&
      Boolean(saveAfterSubmit.error) &&
      reopenAfterSubmit.finalizedAttemptId === attempt1Id,
    'submitExamAttempt scores decimal marks accurately, is idempotent, and prevents post-submit edits or reopening'
  );

  // Start Attempt #2 (maxAttempts = 2) -> score 4.00 / 5.00 = 80.00% (>= 70% => PASS)
  const startAtt2 = await attemptActions.startExamAttempt(csExamId);
  const attempt2Id = startAtt2.attemptId;
  await attemptActions.saveStudentAnswer(attempt2Id, q1Create.questionId, optB_Q1); // +2.5
  await attemptActions.saveStudentAnswer(attempt2Id, q2Create.questionId, optD_Q2); // +1.5
  const sub2 = await attemptActions.submitExamAttempt(attempt2Id);
  // Attempt #3 must be rejected because max_attempts = 2
  const startAtt3Blocked = await attemptActions.startExamAttempt(csExamId);
  assert(
    startAtt2.success === true &&
      attempt2Id !== attempt1Id &&
      sub2.attempt?.earned_marks === 4 &&
      sub2.attempt?.max_marks === 5 &&
      sub2.attempt?.percentage === 80 &&
      sub2.attempt?.passed === true &&
      Boolean(startAtt3Blocked.error && /maximum attempts/i.test(startAtt3Blocked.error)),
    'Retake scoring passes at >= passing_score and max_attempts limit blocks extra attempts'
  );

  // Timer expiration enforcement on Single-Attempt Exam (deterministic DB deadline fixture)
  const expStart = await attemptActions.startExamAttempt(singleExamId);
  const expAttId = expStart.attemptId;
  await attemptActions.saveStudentAnswer(
    expAttId,
    sq1.questionId,
    sq1Options.find((o) => o.option_key === 'C').id // +2.0 / 4.0 = 50% >= 50% => PASS
  );
  // Set deadline 15s in the past in MySQL directly (started_at also shifted back cleanly to satisfy check_attempt_deadline)
  await conn.query(
    'UPDATE `exam_attempts` SET started_at = DATE_SUB(NOW(), INTERVAL 35 MINUTE), deadline_at = DATE_SUB(NOW(), INTERVAL 15 SECOND) WHERE id = ?',
    [expAttId]
  );

  // Attempt to save answer after deadline -> must be rejected and auto-finalize attempt as 'expired'
  const lateSaveRes = await attemptActions.saveStudentAnswer(
    expAttId,
    sq1.questionId,
    sq1Options.find((o) => o.option_key === 'A').id
  );
  const [[expAttAfterLateSave]] = await conn.query('SELECT * FROM `exam_attempts` WHERE id = ?', [
    expAttId,
  ]);
  // Manual submission after deadline cannot flip status back to 'submitted'
  const lateSubmitRes = await attemptActions.submitExamAttempt(expAttId);

  assert(
    lateSaveRes.expired === true &&
      Boolean(lateSaveRes.error) &&
      expAttAfterLateSave.status === 'expired' &&
      Number(expAttAfterLateSave.earned_marks) === 2 &&
      Number(expAttAfterLateSave.percentage) === 50 &&
      Boolean(expAttAfterLateSave.passed) === true &&
      lateSubmitRes.alreadyFinalized === true &&
      lateSubmitRes.attempt?.status === 'expired',
    'Expired deadline rejects late answer saves, auto-finalizes as expired with valid pre-deadline score, and blocks bypass via manual submit',
    `lateSaveRes=${JSON.stringify(lateSaveRes)} expAtt=${JSON.stringify(expAttAfterLateSave)} lateSubmit=${JSON.stringify(lateSubmitRes)}`
  );

  // Direct manual submit after deadline (without prior lateSave) also transitions to 'expired' not 'submitted'
  const exp2Start = await (async () => {
    currentRequestCookie = studentCS2.cookie;
    return await attemptActions.startExamAttempt(singleExamId);
  })();
  await conn.query(
    'UPDATE `exam_attempts` SET started_at = DATE_SUB(NOW(), INTERVAL 35 MINUTE), deadline_at = DATE_SUB(NOW(), INTERVAL 10 SECOND) WHERE id = ?',
    [exp2Start.attemptId]
  );
  const manualAfterDeadline = await attemptActions.submitExamAttempt(exp2Start.attemptId);
  assert(
    manualAfterDeadline.success === true &&
      manualAfterDeadline.attempt?.status === 'expired' &&
      manualAfterDeadline.attempt?.earned_marks === 0,
    'submitExamAttempt after official deadline finalizes attempt as expired (cannot bypass expiration)',
    `manualAfterDeadline=${JSON.stringify(manualAfterDeadline)}`
  );

  // Unsupported / missing answer key safeguard (question with 0 correct options -> refuses false finalization)
  currentRequestCookie = studentCS2.cookie;
  const brokenKeyStart = await attemptActions.startExamAttempt(csExamId);
  await conn.query(
    'UPDATE `question_options` SET is_correct = 0 WHERE question_id = ?',
    [q3Create.questionId]
  );
  const brokenKeySubmit = await attemptActions.submitExamAttempt(brokenKeyStart.attemptId);
  // Restore valid key before continuing
  await conn.query(
    'UPDATE `question_options` SET is_correct = 1 WHERE question_id = ? AND option_key = "A"',
    [q3Create.questionId]
  );
  const [[brokenStillOpen]] = await conn.query('SELECT status FROM `exam_attempts` WHERE id = ?', [
    brokenKeyStart.attemptId,
  ]);
  assert(
    Boolean(brokenKeySubmit.error && /manual grading/i.test(brokenKeySubmit.error)) &&
      brokenStillOpen.status === 'in_progress',
    'Scoring engine refuses false finalization when a question lacks a unique automatic answer key'
  );

  // Finalize brokenKeyStart cleanly now that answer key is restored
  await attemptActions.submitExamAttempt(brokenKeyStart.attemptId);

  // HTTP Student Results & Cross-Student Result Blocking
  currentRequestCookie = studentCS.cookie;
  const [histRes, ownResultRes, otherResultAttemptRes] = await Promise.all([
    fetch(`${BASE_URL}/student/results`, { headers: { Cookie: studentCS.cookie }, redirect: 'manual' }),
    fetch(`${BASE_URL}/student/results/${attempt2Id}`, {
      headers: { Cookie: studentCS.cookie },
      redirect: 'manual',
    }),
    fetch(`${BASE_URL}/student/results/${attempt2Id}`, {
      headers: { Cookie: studentCS2.cookie },
      redirect: 'manual',
    }),
  ]);
  const [histHtml, ownResHtml, otherResHtml] = await Promise.all([
    histRes.text(),
    ownResultRes.text(),
    otherResultAttemptRes.text(),
  ]);
  assert(
    histRes.status === 200 &&
      histHtml.includes(`CS Distributed Exam ${runTag}`) &&
      ownResultRes.status === 200 &&
      ownResHtml.includes('80.00%') &&
      !ownResHtml.includes(secretExplanationMarker) &&
      otherResultAttemptRes.status === 200 &&
      otherResHtml.includes('Result Unavailable'),
    'HTTP /student/results and /student/results/[attemptId] render own scores safely and block cross-student URL access'
  );

  // ── G. Data Integrity, Unique Constraints, Exam Delete Block & Rollback ─────
  console.log('[phase7-verify] Testing G. DB constraints, exam delete guard, and transaction rollback...');
  let dupAnswerCaught = false;
  try {
    await mysqlDb.insert(studentAnswers).values({
      id: randomUUID(),
      attemptId: attempt2Id,
      questionId: q1Create.questionId,
      selectedOptionId: optB_Q1,
      selectedOptionKey: 'B',
    });
  } catch (err) {
    dupAnswerCaught = dbErrors.isDuplicateKeyError(err);
  }

  let checkPercentCaught = false;
  try {
    await conn.query(
      'UPDATE `exam_attempts` SET percentage = 120.00 WHERE id = ?',
      [attempt2Id]
    );
  } catch (err) {
    checkPercentCaught = dbErrors.isCheckConstraintViolationError(err);
  }

  // Attempting to delete an exam that has student attempts must be blocked by FK ON DELETE RESTRICT
  currentRequestCookie = admin.cookie;
  const delExamBlockedRes = await examActions.deleteExam(csExamId);

  // Transaction rollback test for student answer + attempt update failure
  let txRolledBack = false;
  const rbAttemptId = randomUUID();
  try {
    await mysqlDb.transaction(async (tx) => {
      const now = new Date();
      await tx.insert(examAttempts).values({
        id: rbAttemptId,
        examId: csExamId,
        studentId: studentNoDept.id,
        attemptNumber: 1,
        status: 'in_progress',
        startedAt: now,
        deadlineAt: new Date(now.getTime() + 60_000),
      });
      // Force invalid FK for student_answers.question_id -> must roll back examAttempts insert too
      await tx.insert(studentAnswers).values({
        id: randomUUID(),
        attemptId: rbAttemptId,
        questionId: '00000000-0000-0000-0000-000000000000',
        selectedOptionId: optB_Q1,
        selectedOptionKey: 'B',
      });
    });
  } catch (err) {
    txRolledBack = dbErrors.isForeignKeyMissingParentError(err);
  }
  const [[{ rbAttLeft }]] = await conn.query(
    'SELECT COUNT(*) AS rbAttLeft FROM `exam_attempts` WHERE id = ?',
    [rbAttemptId]
  );

  assert(
    dupAnswerCaught &&
      checkPercentCaught &&
      Boolean(delExamBlockedRes.error && /dependent records|cannot delete/i.test(delExamBlockedRes.error)) &&
      txRolledBack &&
      Number(rbAttLeft) === 0,
    'MySQL constraints enforce unique answers, percentage bounds, ON DELETE RESTRICT on exams, and transaction rollback'
  );
} catch (err) {
  console.error('❌ Test runner error:', err instanceof Error ? err.stack || err.message : err);
  failed++;
} finally {
  if (conn) {
    for (const examId of createdExamIds) {
      await conn.query('DELETE FROM `exam_attempts` WHERE exam_id = ?', [examId]).catch(() => {});
      await conn
        .query('DELETE FROM `admin_activity_logs` WHERE entity_id = ?', [examId])
        .catch(() => {});
      await conn.query('DELETE FROM `exams` WHERE id = ?', [examId]).catch(() => {});
    }
    for (const courseId of createdCourseIds) {
      await conn
        .query('DELETE FROM `admin_activity_logs` WHERE entity_id = ?', [courseId])
        .catch(() => {});
      await conn.query('DELETE FROM `courses` WHERE id = ?', [courseId]).catch(() => {});
    }
    for (const uid of createdUserIds) {
      await conn
        .query('DELETE FROM `admin_activity_logs` WHERE admin_id = ? OR entity_id = ?', [uid, uid])
        .catch(() => {});
      await conn.query('DELETE FROM `user` WHERE id = ?', [uid]).catch(() => {});
    }
    for (const did of createdDeptIds) {
      await conn
        .query('DELETE FROM `admin_activity_logs` WHERE entity_id = ?', [did])
        .catch(() => {});
      await conn.query('DELETE FROM `departments` WHERE id = ?', [did]).catch(() => {});
    }
    const [[{ userCnt }]] = await conn.query('SELECT COUNT(*) AS userCnt FROM `user`');
    const [[{ deptCnt }]] = await conn.query('SELECT COUNT(*) AS deptCnt FROM `departments`');
    const [[{ examCnt }]] = await conn.query('SELECT COUNT(*) AS examCnt FROM `exams`');
    const [[{ attCnt }]] = await conn.query('SELECT COUNT(*) AS attCnt FROM `exam_attempts`');
    const [[{ ansCnt }]] = await conn.query('SELECT COUNT(*) AS ansCnt FROM `student_answers`');
    const [[{ logCnt }]] = await conn.query('SELECT COUNT(*) AS logCnt FROM `admin_activity_logs`');
    console.log(
      `\nCleanup in ${TARGET_DB} — remaining rows: user=${userCnt}, departments=${deptCnt}, exams=${examCnt}, exam_attempts=${attCnt}, student_answers=${ansCnt}, admin_activity_logs=${logCnt}`
    );
    await conn.end();
  }
  await mysqlPool.end().catch(() => {});
  serverProc.kill('SIGTERM');
  fs.rmSync(tmpBuildDir, { recursive: true, force: true });
}

console.log('\n════════════════════════════════════════════════════════════════');
console.log('  Phase B7 Student Examination, Timer, Scoring & Results Verification');
console.log('════════════════════════════════════════════════════════════════');
results.forEach((r) => console.log(r));
console.log(`\n  Total: ${passed + failed}  |  PASSED: ${passed}  |  FAILED: ${failed}`);
console.log('════════════════════════════════════════════════════════════════\n');

process.exit(failed > 0 ? 1 : 0);
