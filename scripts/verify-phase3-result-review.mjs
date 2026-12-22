/**
 * Phase 3 — Configurable Exam Result Review Verification Suite
 *
 * Strictly executes against isolated test DB `exitexam_migration_test` (never touches `exitexam_prep`).
 * Hard-guards `SELECT DATABASE() === 'exitexam_migration_test'` before any mutation.
 * Creates isolated synthetic fixtures and cleans them up reliably.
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

const PORT = 3114;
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

function containsForbiddenKey(obj, forbiddenKeys) {
  if (!obj || typeof obj !== 'object') return null;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const found = containsForbiddenKey(item, forbiddenKeys);
      if (found) return found;
    }
    return null;
  }
  for (const [key, value] of Object.entries(obj)) {
    if (forbiddenKeys.includes(key)) return key;
    const found = containsForbiddenKey(value, forbiddenKeys);
    if (found) return found;
  }
  return null;
}

const tmpBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exitexam-p3-'));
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
        path.join(repoRoot, 'src/lib/result-review.ts'),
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
const { mysqlPool } = require(path.join(tmpBuildDir, 'db/mysql.js'));

const runTag = randomUUID().slice(0, 8);
const createdUserIds = [];
const createdDeptIds = [];
const createdExamIds = [];
let conn;
let serverProc;

async function getProdSafetySnapshot() {
  const prodUrl = new URL(rawUrl);
  prodUrl.pathname = '/exitexam_prep';
  const pc = await createConnection({ uri: prodUrl.toString() });
  try {
    const [examColumns] = await pc.query('SHOW COLUMNS FROM exams');
    const [[counts]] = await pc.query(`
      SELECT
        (SELECT COUNT(*) FROM exams) AS total_exams,
        (SELECT COUNT(*) FROM questions) AS total_questions,
        (SELECT COUNT(*) FROM question_options) AS total_options,
        (SELECT COUNT(*) FROM exam_attempts) AS total_attempts,
        (SELECT COUNT(*) FROM exam_attempts WHERE status = 'terminated') AS terminated_attempts,
        (SELECT COUNT(*) FROM exam_retake_authorizations) AS retake_grants,
        (SELECT COUNT(*) FROM admin_activity_logs) AS audit_logs
    `);
    return { examColumns, counts };
  } finally {
    await pc.end();
  }
}

async function run() {
  const prodBefore = await getProdSafetySnapshot();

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

  const pw = 'Phase3Test!2026';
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
  const admin = await seedTestUser(seedOpts(`p3-admin-${runTag}@example.com`, 'P3 Admin', 'admin'));
  const instA = await seedTestUser(seedOpts(`p3-insta-${runTag}@example.com`, 'P3 Instructor A', 'instructor'));
  const instB = await seedTestUser(seedOpts(`p3-instb-${runTag}@example.com`, 'P3 Instructor B', 'instructor'));
  const stu1 = await seedTestUser(seedOpts(`p3-stu1-${runTag}@example.com`, 'P3 Student One', 'student'));
  const stu2 = await seedTestUser(seedOpts(`p3-stu2-${runTag}@example.com`, 'P3 Student Two', 'student'));

  currentRequestCookie = admin.cookie;
  const makeDept = async (code, name) => {
    const fd = new FormData();
    fd.set('name', name);
    fd.set('code', code);
    const r = await deptActions.createDepartment(null, fd);
    if (!r.success) throw new Error(`Create dept failed: ${r.error}`);
    const [[row]] = await conn.query('SELECT id FROM departments WHERE code = ? LIMIT 1', [code.toUpperCase()]);
    createdDeptIds.push(row.id);
    return row.id;
  };
  const deptAId = await makeDept(`P3A${runTag.slice(0, 4)}`, `P3 Dept A ${runTag}`);
  const deptBId = await makeDept(`P3B${runTag.slice(0, 4)}`, `P3 Dept B ${runTag}`);

  await conn.query('UPDATE profiles SET department_id = ? WHERE id IN (?, ?)', [deptAId, stu1.id, stu2.id]);
  await conn.query(
    'INSERT INTO instructor_departments (id, instructor_id, department_id) VALUES (?, ?, ?), (?, ?, ?)',
    [randomUUID(), instA.id, deptAId, randomUUID(), instB.id, deptBId]
  );

  // Create exam with default review mode (omitted -> must be 'no_review')
  const q1Secret = `P3_Q1_SECRET_STEM_${runTag}`;
  const q2Secret = `P3_Q2_SECRET_STEM_${runTag}`;
  const q1Explanation = `P3_SECRET_EXPLANATION_ALPHA_${runTag}`;
  const q2Explanation = `P3_SECRET_EXPLANATION_BETA_${runTag}`;
  const q1CorrectOptText = `P3_Q1_CORRECT_VAL_${runTag}`;

  const examFd = new FormData();
  examFd.set('title', `P3 Review Test Exam ${runTag}`);
  examFd.set('departmentId', deptAId);
  examFd.set('examType', 'exit_exam');
  examFd.set('examYear', '2026');
  examFd.set('durationMinutes', '25');
  examFd.set('maxAttempts', '1');
  examFd.set('allowUnlimitedAttempts', 'true');
  examFd.set('passingScore', '50');
  const cr = await examActions.createExam(null, examFd);
  if (!cr.success || !cr.examId) throw new Error(`Create exam failed: ${cr.error}`);
  const examId = cr.examId;
  createdExamIds.push(examId);

  const q1Res = await questionActions.createQuestion(examId, {
    questionText: `${q1Secret}: Which structure is LIFO?`,
    points: 2,
    explanation: q1Explanation,
    options: [
      { optionKey: 'A', optionText: 'Queue', isCorrect: false },
      { optionKey: 'B', optionText: q1CorrectOptText, isCorrect: true },
      { optionKey: 'C', optionText: 'Heap', isCorrect: false },
      { optionKey: 'D', optionText: 'Graph', isCorrect: false },
    ],
  });
  const q2Res = await questionActions.createQuestion(examId, {
    questionText: `${q2Secret}: What is the time complexity of binary search?`,
    points: 3,
    explanation: q2Explanation,
    options: [
      { optionKey: 'A', optionText: 'O(n)', isCorrect: false },
      { optionKey: 'B', optionText: 'O(n^2)', isCorrect: false },
      { optionKey: 'C', optionText: 'O(log n)', isCorrect: true },
      { optionKey: 'D', optionText: 'O(1)', isCorrect: false },
    ],
  });
  if (!q1Res.success || !q2Res.success) throw new Error('Question creation failed');
  const pubRes = await examActions.publishExam(examId);
  if (!pubRes.success) throw new Error(`Publish exam failed: ${pubRes.error}`);

  // ── 1. Default behavior is no_review ──
  const [[defaultRow]] = await conn.query(
    'SELECT result_review_mode, updated_at FROM exams WHERE id = ?',
    [examId]
  );
  assert(
    defaultRow?.result_review_mode === 'no_review',
    '1. Default result_review_mode for newly created/existing exams is no_review'
  );

  // ── 11. Student takes & submits exam (Q1 wrong=A, Q2 right=C -> 3/5 = 60%) ──
  currentRequestCookie = stu1.cookie;
  const startRes = await attemptActions.startExamAttempt(examId);
  assert(startRes.success && startRes.attemptId, '11a. Student starts published exam normally');
  const attemptId = startRes.attemptId;

  // ── 10a. Mid-exam session never leaks answer key even if exam is temporarily Mode 3 ──
  currentRequestCookie = admin.cookie;
  const preMode3 = await examActions.updateExamResultReviewMode(examId, 'review_with_answers');
  assert(preMode3.success === true, 'Admin configures Mode 3 temporarily for mid-exam check');

  currentRequestCookie = stu1.cookie;
  const activeRoom = await attemptActions.getSafeExamRoomSession(examId);
  const activeRoomJson = JSON.stringify(activeRoom);
  const midExamReview = await attemptActions.getMyAttemptReview(attemptId);
  assert(
    activeRoom.success === true &&
      !activeRoomJson.includes(q1Explanation) &&
      !activeRoomJson.includes(q2Explanation) &&
      !containsForbiddenKey(activeRoom, ['is_correct', 'correct_option_id', 'correct_option_key', 'explanation']) &&
      !midExamReview.review &&
      Boolean(midExamReview.error),
    '10a. In-progress exam room & review action strictly deny answers/explanations even in Mode 3'
  );

  // Reset to no_review and submit
  await attemptActions.saveActiveExamAnswer(examId, 1, 'A'); // wrong
  await attemptActions.saveActiveExamAnswer(examId, 2, 'C'); // correct
  const submitRes = await attemptActions.submitActiveExam(examId);
  const gradedCheck = await attemptActions.getMyAttemptResult(attemptId);
  assert(
    submitRes.success === true &&
      gradedCheck.attempt?.percentage === 60 &&
      gradedCheck.attempt?.earned_marks === 3 &&
      gradedCheck.attempt?.max_marks === 5,
    '11b. Submission and grading remain intact (Q1 wrong + Q2 right = 3/5 = 60%)'
  );

  const [[attemptSnapshotBefore]] = await conn.query(
    'SELECT status, earned_marks, max_marks, percentage, passed FROM exam_attempts WHERE id = ?',
    [attemptId]
  );

  // ── 4, 5, 9: Authorization enforcement on direct Server Action calls ──
  currentRequestCookie = '';
  const unauthCfg = await examActions.updateExamResultReviewMode(examId, 'no_review');
  assert(!unauthCfg.success, '5a. Unauthenticated caller cannot modify review settings');

  currentRequestCookie = stu1.cookie;
  const stuCfg = await examActions.updateExamResultReviewMode(examId, 'review_with_answers');
  const stuUpdateFd = new FormData();
  stuUpdateFd.set('resultReviewMode', 'review_with_answers');
  const stuUpdateExam = await examActions.updateExam(examId, null, stuUpdateFd);
  const stuStaffGet = await examActions.getExamById(examId);
  assert(
    !stuCfg.success && !stuUpdateExam.success && !stuStaffGet.exam,
    '5b & 9a. Student blocked from updateExamResultReviewMode, updateExam, and staff getExamById'
  );

  currentRequestCookie = instB.cookie;
  const crossDeptCfg = await examActions.updateExamResultReviewMode(examId, 'no_review');
  const crossDeptUpdateFd = new FormData();
  crossDeptUpdateFd.set('title', 'Unauthorized Edit');
  crossDeptUpdateFd.set('resultReviewMode', 'review_with_answers');
  const crossDeptUpdateRes = await examActions.updateExam(examId, null, crossDeptUpdateFd);
  assert(
    !crossDeptCfg.success &&
      /Unauthorized/i.test(crossDeptCfg.error || '') &&
      !crossDeptUpdateRes.success &&
      /Unauthorized/i.test(crossDeptUpdateRes.error || ''),
    '4. Cross-department Instructor cannot modify review settings via updateExamResultReviewMode or updateExam'
  );

  currentRequestCookie = admin.cookie;
  const invalidModeRes = await examActions.updateExamResultReviewMode(examId, 'leak_everything');
  let dbRejectedInvalid = false;
  try {
    await conn.query('UPDATE exams SET result_review_mode = ? WHERE id = ?', ['leak_everything', examId]);
  } catch {
    dbRejectedInvalid = true;
  }
  assert(
    !invalidModeRes.success && dbRejectedInvalid,
    '9b. Server and MySQL ENUM/CHECK constraint strictly reject invalid review mode values'
  );

  // Verify updateExam omitting resultReviewMode preserves existing saved mode (no stale overwrite)
  const preserveFd = new FormData();
  preserveFd.set('title', `P3 Review Test Exam ${runTag} Renamed`);
  const preserveRes = await examActions.updateExam(examId, null, preserveFd);
  const [[afterPreserveRow]] = await conn.query(
    'SELECT result_review_mode FROM exams WHERE id = ?',
    [examId]
  );
  assert(
    preserveRes.success === true && afterPreserveRow?.result_review_mode === 'review_with_answers',
    '9d. updateExam omitting resultReviewMode preserves the authoritative saved review mode'
  );

  // ── 2a & 6: Admin sets Mode 1 (no_review) -> review denied, zero leaks in DTO & SSR ──
  const mode1Res = await examActions.updateExamResultReviewMode(examId, 'no_review');
  assert(mode1Res.success && mode1Res.resultReviewMode === 'no_review', '2a. Admin sets Mode 1 (no_review)');

  currentRequestCookie = stu1.cookie;
  const rev1 = await attemptActions.getMyAttemptReview(attemptId);
  const resPage1Html = await (
    await fetch(`${BASE_URL}/student/results/${attemptId}`, {
      headers: { Cookie: stu1.cookie },
      redirect: 'manual',
    })
  ).text();
  assert(
    rev1.review?.mode === 'no_review' &&
      rev1.review.allowed === false &&
      rev1.review.questions.length === 0 &&
      containsForbiddenKey(rev1, [
        'is_submitted_correct',
        'earned_points',
        'is_correct',
        'correct_option_id',
        'correct_option_key',
        'explanation',
        'submitted_option_id',
        'submitted_option_key',
      ]) === null &&
      !resPage1Html.includes(q1Secret) &&
      !resPage1Html.includes(q2Secret) &&
      !resPage1Html.includes(q1CorrectOptText) &&
      !resPage1Html.includes(q1Explanation) &&
      !resPage1Html.includes(q2Explanation),
    '6. Mode 1 (no_review) denies review DTO and leaks zero questions/answers/explanations in SSR HTML'
  );

  // Cross-student access denied
  currentRequestCookie = stu2.cookie;
  const otherStuRev = await attemptActions.getMyAttemptReview(attemptId);
  assert(!otherStuRev.review && /Unauthorized/i.test(otherStuRev.error || ''), '9c. Student 2 cannot review Student 1 attempt');

  // ── 3 & 7: Assigned Instructor sets Mode 2 (review_without_answers) ──
  currentRequestCookie = instA.cookie;
  const mode2Res = await examActions.updateExamResultReviewMode(examId, 'review_without_answers');
  assert(
    mode2Res.success && mode2Res.resultReviewMode === 'review_without_answers',
    '3. Assigned Instructor configures Mode 2 (review_without_answers) even after attempts exist'
  );

  currentRequestCookie = stu1.cookie;
  const rev2 = await attemptActions.getMyAttemptReview(attemptId);
  const rev2Json = JSON.stringify(rev2);
  const rev2ForbiddenKey = containsForbiddenKey(rev2, [
    'is_submitted_correct',
    'earned_points',
    'is_correct',
    'isCorrect',
    'correct_option_id',
    'correct_option_key',
    'correct_question_id',
    'explanation',
  ]);
  const rev2Q1 = rev2.review?.questions?.[0];
  const rev2Q2 = rev2.review?.questions?.[1];
  const resPage2Html = await (
    await fetch(`${BASE_URL}/student/results/${attemptId}`, {
      headers: { Cookie: stu1.cookie },
      redirect: 'manual',
    })
  ).text();
  const reviewSectionMatch2 = resPage2Html.match(
    /<section[^>]*aria-labelledby="question-review-heading"[\s\S]*?<\/section>/
  );
  const reviewSection2 = reviewSectionMatch2 ? reviewSectionMatch2[0] : '';
  assert(
    rev2.review?.mode === 'review_without_answers' &&
      rev2.review.allowed === true &&
      rev2.review.questions.length === 2 &&
      rev2Q1?.answered === true &&
      rev2Q1?.submitted_option_key === 'A' &&
      Boolean(rev2Q1?.submitted_option_id) &&
      !('is_submitted_correct' in rev2Q1) &&
      !('earned_points' in rev2Q1) &&
      rev2Q2?.answered === true &&
      rev2Q2?.submitted_option_key === 'C' &&
      Boolean(rev2Q2?.submitted_option_id) &&
      !('is_submitted_correct' in rev2Q2) &&
      !('earned_points' in rev2Q2) &&
      rev2ForbiddenKey === null &&
      !rev2Json.includes(q1Explanation) &&
      !rev2Json.includes(q2Explanation) &&
      Boolean(reviewSection2) &&
      reviewSection2.includes(q1Secret) &&
      reviewSection2.includes(q2Secret) &&
      reviewSection2.includes('Answered') &&
      reviewSection2.includes('Your Answer') &&
      reviewSection2.includes('2 pts') &&
      reviewSection2.includes('3 pts') &&
      !reviewSection2.includes('Incorrect') &&
      !reviewSection2.includes('>Correct<') &&
      !reviewSection2.includes('Correct Answer') &&
      !reviewSection2.includes('0 / 2') &&
      !reviewSection2.includes('3 / 3') &&
      !reviewSection2.includes('border-emerald-') &&
      !reviewSection2.includes('bg-emerald-') &&
      !reviewSection2.includes('border-rose-') &&
      !reviewSection2.includes('bg-rose-') &&
      !resPage2Html.includes(q1Explanation) &&
      !resPage2Html.includes(q2Explanation) &&
      !resPage2Html.includes('is_submitted_correct') &&
      !resPage2Html.includes('earned_points') &&
      !resPage2Html.includes('is_correct') &&
      !resPage2Html.includes('correct_option_key'),
    '7. Mode 2 returns questions & submitted answers without correctness, earned points, correct answers, or explanations in DTO or SSR HTML',
    `forbiddenKey=${rev2ForbiddenKey}`
  );

  // Unanswered blank submission in Mode 2 must also never reveal correctness, earned points, answer keys, or explanations
  currentRequestCookie = stu2.cookie;
  const blankStart = await attemptActions.startExamAttempt(examId);
  await attemptActions.submitActiveExam(examId);
  const blankRev2 = await attemptActions.getMyAttemptReview(blankStart.attemptId);
  const blankQ1 = blankRev2.review?.questions?.[0];
  const blankHtml2 = await (
    await fetch(`${BASE_URL}/student/results/${blankStart.attemptId}`, {
      headers: { Cookie: stu2.cookie },
      redirect: 'manual',
    })
  ).text();
  const blankReviewSection2 = (
    blankHtml2.match(/<section[^>]*aria-labelledby="question-review-heading"[\s\S]*?<\/section>/) || ['']
  )[0];
  assert(
    blankRev2.review?.mode === 'review_without_answers' &&
      blankQ1?.answered === false &&
      blankQ1?.submitted_option_id === null &&
      blankQ1?.submitted_option_key === null &&
      !('is_submitted_correct' in blankQ1) &&
      !('earned_points' in blankQ1) &&
      containsForbiddenKey(blankRev2, [
        'is_submitted_correct',
        'earned_points',
        'is_correct',
        'isCorrect',
        'correct_option_id',
        'correct_option_key',
        'correct_question_id',
        'explanation',
      ]) === null &&
      !JSON.stringify(blankRev2).includes(q1Explanation) &&
      blankReviewSection2.includes('Unanswered') &&
      !blankReviewSection2.includes('>Correct<') &&
      !blankReviewSection2.includes('Incorrect') &&
      !blankReviewSection2.includes('0 / 2') &&
      !blankReviewSection2.includes('border-emerald-') &&
      !blankReviewSection2.includes('border-rose-'),
    '7b. Mode 2 on unanswered submission reports Unanswered without correctness indicators, earned points, answer keys, or explanations'
  );

  // ── 2b & 8: Admin sets Mode 3 (review_with_answers) -> full review returned ──
  currentRequestCookie = admin.cookie;
  const mode3Res = await examActions.updateExamResultReviewMode(examId, 'review_with_answers');
  assert(mode3Res.success && mode3Res.resultReviewMode === 'review_with_answers', '2b. Admin sets Mode 3 (review_with_answers)');

  currentRequestCookie = stu1.cookie;
  const rev3 = await attemptActions.getMyAttemptReview(attemptId);
  const rev3Q1 = rev3.review?.questions?.[0];
  const rev3Q2 = rev3.review?.questions?.[1];
  const resPage3Html = await (
    await fetch(`${BASE_URL}/student/results/${attemptId}`, {
      headers: { Cookie: stu1.cookie },
      redirect: 'manual',
    })
  ).text();
  assert(
    rev3.review?.mode === 'review_with_answers' &&
      rev3.review.allowed === true &&
      rev3Q1?.is_submitted_correct === false &&
      rev3Q1?.earned_points === 0 &&
      rev3Q1?.correct_option_key === 'B' &&
      rev3Q1?.explanation === q1Explanation &&
      rev3Q1?.options?.some((o) => o.option_key === 'B' && o.is_correct === true) &&
      rev3Q2?.is_submitted_correct === true &&
      rev3Q2?.earned_points === 3 &&
      rev3Q2?.correct_option_key === 'C' &&
      rev3Q2?.explanation === q2Explanation &&
      resPage3Html.includes('Correct Answer') &&
      resPage3Html.includes('Incorrect') &&
      resPage3Html.includes('Correct') &&
      resPage3Html.includes('0 / 2 pts') &&
      resPage3Html.includes('3 / 3 pts') &&
      resPage3Html.includes(q1Explanation) &&
      resPage3Html.includes(q2Explanation),
    '8. Mode 3 returns permitted correctness, earned points, correct-answer keys, and explanations in DTO and SSR HTML'
  );

  // ── 10b. getMyAttemptResult never leaks review/answer fields even in Mode 3 ──
  const plainResult = await attemptActions.getMyAttemptResult(attemptId);
  assert(
    Boolean(plainResult.attempt) &&
      !containsForbiddenKey(plainResult, ['questions', 'options', 'is_correct', 'correct_option_key', 'explanation']),
    '10b. Standard result DTO (getMyAttemptResult) never embeds questions or answer keys'
  );

  // ── 10c. Terminated attempt denies review even in Mode 3 ──
  const tStart = await attemptActions.startExamAttempt(examId);
  await attemptActions.recordExamViolation(tStart.attemptId, 'fullscreen_exit', `p3t1_${runTag}`, 's1');
  await attemptActions.recordExamViolation(tStart.attemptId, 'tab_hidden', `p3t2_${runTag}`, 's2');
  await attemptActions.recordExamViolation(tStart.attemptId, 'window_blur', `p3t3_${runTag}`, 's3');
  const tReview = await attemptActions.getMyAttemptReview(tStart.attemptId);
  const tPageHtml = await (
    await fetch(`${BASE_URL}/student/results/${tStart.attemptId}`, {
      headers: { Cookie: stu1.cookie },
      redirect: 'manual',
    })
  ).text();
  assert(
    tReview.review?.mode === 'no_review' &&
      tReview.review.allowed === false &&
      tReview.review.questions.length === 0 &&
      !tPageHtml.includes(q1Explanation) &&
      !tPageHtml.includes(q1Secret),
    '10c. Terminated attempt blocks post-submission review even when Mode 3 is enabled'
  );

  // ── 12. Existing attempt record & scores preserved untouched ──
  const [[attemptSnapshotAfter]] = await conn.query(
    'SELECT status, earned_marks, max_marks, percentage, passed FROM exam_attempts WHERE id = ?',
    [attemptId]
  );
  const [[auditLogRow]] = await conn.query(
    "SELECT COUNT(*) AS cnt FROM admin_activity_logs WHERE action_type = 'exam_review_mode_update' AND entity_id = ?",
    [examId]
  );
  assert(
    JSON.stringify(attemptSnapshotBefore) === JSON.stringify(attemptSnapshotAfter) &&
      Number(auditLogRow.cnt) >= 4,
    '12. Review-mode changes preserve attempt scores/status and record audit logs for Admin and Instructor'
  );

  // ── 13. Concurrent stale configuration updates rejected cleanly ──
  currentRequestCookie = admin.cookie;
  const [[latestExamRow]] = await conn.query('SELECT updated_at FROM exams WHERE id = ?', [examId]);
  const sharedTimestamp = new Date(latestExamRow.updated_at).toISOString();
  const [raceA, raceB] = await Promise.all([
    examActions.updateExamResultReviewMode(examId, 'no_review', sharedTimestamp),
    examActions.updateExamResultReviewMode(examId, 'review_without_answers', sharedTimestamp),
  ]);
  const raceWins = [raceA, raceB].filter((r) => r.success);
  const raceConflicts = [raceA, raceB].filter((r) => !r.success && r.conflict === true);
  assert(
    raceWins.length === 1 && raceConflicts.length === 1,
    '13. Concurrent updates with stale expectedUpdatedAt serialize via FOR UPDATE (1 succeeds, 1 conflict rejected)'
  );

  // ── 14. Production safety snapshot unchanged ──
  const prodAfter = await getProdSafetySnapshot();
  assert(
    JSON.stringify(prodBefore.examColumns) === JSON.stringify(prodAfter.examColumns) &&
      JSON.stringify(prodBefore.counts) === JSON.stringify(prodAfter.counts),
    '14. Production safety snapshot unchanged: exams column metadata and seven row-count metrics across six monitored tables match before and after.'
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

console.log('\n=== Phase 3 Configurable Exam Result Review Verification ===');
for (const line of results) console.log(line);
console.log(`\nSummary: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
