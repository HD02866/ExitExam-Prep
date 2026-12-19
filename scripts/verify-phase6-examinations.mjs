/**
 * Phase B6 — Exam and Question Management MySQL + Drizzle Verification Suite
 *
 * Executes real operations against `exitexam_migration_test` (never touches `exitexam_prep`):
 *  - Exam CRUD, validation, lifecycle (draft -> published -> draft -> archived -> delete)
 *  - Department & course relationship validation + course/department deletion restrictions
 *  - Question & 4-option CRUD, ordering, total_questions synchronization, transaction rollback
 *  - Strict Admin vs Instructor (assigned vs unassigned dept) vs Student authorization
 *  - HTTP SSR route verification against `next start` for /admin/exams/** and /instructor/exams/**
 *  - Isolated cleanup of records created by this run only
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

const PORT = 3100;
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

// Compile B6 TypeScript modules to temp CJS
const tmpBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exitexam-b6-'));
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
        path.join(repoRoot, 'src/actions/exams.ts'),
        path.join(repoRoot, 'src/actions/questions.ts'),
        path.join(repoRoot, 'src/actions/departments.ts'),
        path.join(repoRoot, 'src/actions/courses.ts'),
        path.join(repoRoot, 'src/actions/instructors.ts'),
        path.join(repoRoot, 'src/lib/db/exams.ts'),
        path.join(repoRoot, 'src/lib/db/mappers.ts'),
        path.join(repoRoot, 'src/lib/db/errors.ts'),
      ],
    },
    null,
    2
  )
);

console.log('[phase6-verify] Compiling B6 TypeScript modules...');
const compileRes = spawnSync(
  process.execPath,
  ['./node_modules/typescript/bin/tsc', '-p', tmpTsConfigPath],
  { encoding: 'utf8', windowsHide: true }
);
console.log(`[phase6-verify] TypeScript compile finished (status=${compileRes.status})`);

if (compileRes.status !== 0) {
  console.error('❌ Failed to compile B6 modules for test harness:');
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

console.log('[phase6-verify] Loading compiled modules & starting Next.js server...');
const examActions = require(path.join(tmpBuildDir, 'actions/exams.js'));
const questionActions = require(path.join(tmpBuildDir, 'actions/questions.js'));
const courseActions = require(path.join(tmpBuildDir, 'actions/courses.js'));
const deptActions = require(path.join(tmpBuildDir, 'actions/departments.js'));
const instActions = require(path.join(tmpBuildDir, 'actions/instructors.js'));
const dbErrors = require(path.join(tmpBuildDir, 'lib/db/errors.js'));
const { mysqlDb, mysqlPool } = require(path.join(tmpBuildDir, 'db/mysql.js'));
const { questions, questionOptions } = require(path.join(tmpBuildDir, 'db/schema/mysql/exams.js'));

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
let conn;

function makeOptions(correctKey = 'B') {
  return ['A', 'B', 'C', 'D'].map((k) => ({
    optionKey: k,
    optionText: `Option ${k} answer text (${runTag})`,
    isCorrect: k === correctKey,
  }));
}

function makeExamFormData({
  title,
  description = 'Exam description',
  departmentId,
  examType = 'exit_exam',
  courseId = '',
  examYear = 2026,
  durationMinutes = 90,
  maxAttempts = 1,
  passingScore = 55,
}) {
  const fd = new FormData();
  fd.set('title', title);
  fd.set('description', description);
  if (departmentId) fd.set('departmentId', departmentId);
  fd.set('examType', examType);
  if (courseId) fd.set('courseId', courseId);
  fd.set('examYear', String(examYear));
  fd.set('durationMinutes', String(durationMinutes));
  fd.set('maxAttempts', String(maxAttempts));
  fd.set('passingScore', String(passingScore));
  return fd;
}

try {
  console.log('[phase6-verify] Waiting for Next.js production server...');
  const ready = await waitForServer(30000);
  assert(ready, 'Next.js production server started on port 3100');
  if (!ready) {
    console.error('Server logs:\n', serverLogs);
    throw new Error('Next.js server failed to start');
  }

  conn = await createConnection({ uri: testDbUrl, connectTimeout: 30000 });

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
    `B6 Admin ${runTag}`,
    `b6-admin-${runTag}@example.com`,
    'AdminPass123!',
    'admin'
  );
  const instA = await signUpUser(
    `B6 Instructor A ${runTag}`,
    `b6-inst-a-${runTag}@example.com`,
    'InstPass123!',
    'instructor'
  );
  const student = await signUpUser(
    `B6 Student ${runTag}`,
    `b6-student-${runTag}@example.com`,
    'StudentPass123!',
    'student'
  );

  // Seed departments & courses cleanly using migrated B5 actions
  currentRequestCookie = admin.cookie;
  const csCode = `B6CS${runTag.slice(0, 4).toUpperCase()}`;
  const eeCode = `B6EE${runTag.slice(0, 4).toUpperCase()}`;
  const inactDeptCode = `B6IN${runTag.slice(0, 4).toUpperCase()}`;

  const d1 = new FormData();
  d1.set('name', `B6 Computer Science ${runTag}`);
  d1.set('code', csCode);
  await deptActions.createDepartment(null, d1);

  const d2 = new FormData();
  d2.set('name', `B6 Electrical Engineering ${runTag}`);
  d2.set('code', eeCode);
  await deptActions.createDepartment(null, d2);

  const d3 = new FormData();
  d3.set('name', `B6 Inactive Dept ${runTag}`);
  d3.set('code', inactDeptCode);
  await deptActions.createDepartment(null, d3);

  const [[csDept]] = await conn.query('SELECT id FROM `departments` WHERE code = ?', [csCode]);
  const [[eeDept]] = await conn.query('SELECT id FROM `departments` WHERE code = ?', [eeCode]);
  const [[inactDept]] = await conn.query('SELECT id FROM `departments` WHERE code = ?', [
    inactDeptCode,
  ]);
  createdDeptIds.push(csDept.id, eeDept.id, inactDept.id);
  await deptActions.toggleDepartmentStatus(inactDept.id, true);

  const makeCourse = async (code, title, deptId, active = true) => {
    const fd = new FormData();
    fd.set('code', code);
    fd.set('title', title);
    fd.set('departmentId', deptId);
    await courseActions.createCourse(null, fd);
    const [[row]] = await conn.query(
      'SELECT id FROM `courses` WHERE department_id = ? AND code = ?',
      [deptId, code]
    );
    createdCourseIds.push(row.id);
    if (!active) {
      await courseActions.toggleCourseStatus(row.id, true);
    }
    return row.id;
  };

  const csCourseId = await makeCourse('CS301', `Operating Systems ${runTag}`, csDept.id, true);
  const csInactiveCourseId = await makeCourse('CS901', `Archived Course ${runTag}`, csDept.id, false);
  const eeCourseId = await makeCourse('EE301', `Signal Processing ${runTag}`, eeDept.id, true);

  // Assign instA exclusively to CS department
  await instActions.assignInstructorToDepartment(instA.id, csDept.id);

  // ── 1. HTTP Unauthenticated & Role Boundary Checks ──────────────────────────
  console.log('[phase6-verify] Testing route guards and student rejections...');
  const unauthRoutes = [
    '/admin/exams',
    '/admin/exams/new',
    '/instructor/exams',
    '/instructor/exams/new',
  ];
  const unauthOk = await Promise.all(
    unauthRoutes.map(async (r) => {
      const res = await fetch(`${BASE_URL}${r}`, { redirect: 'manual' });
      return res.status >= 300 && (res.headers.get('location') || '').includes('/login');
    })
  );
  assert(unauthOk.every(Boolean), 'Unauthenticated requests to B6 exam routes redirect to /login');

  const [stuAdminExams, stuInstExams] = await Promise.all([
    fetch(`${BASE_URL}/admin/exams`, { headers: { Cookie: student.cookie }, redirect: 'manual' }),
    fetch(`${BASE_URL}/instructor/exams`, { headers: { Cookie: student.cookie }, redirect: 'manual' }),
  ]);
  assert(
    stuAdminExams.status >= 300 &&
      (stuAdminExams.headers.get('location') || '').includes('/student') &&
      stuInstExams.status >= 300 &&
      (stuInstExams.headers.get('location') || '').includes('/student'),
    'Student blocked from /admin/exams and /instructor/exams via HTTP'
  );

  currentRequestCookie = student.cookie;
  const stuCreateExam = await examActions.createExam(
    null,
    makeExamFormData({ title: 'Student Hack Exam', departmentId: csDept.id })
  );
  const stuListExams = await examActions.listExams();
  const stuCreateQ = await questionActions.createQuestion(randomUUID(), {
    questionText: 'Blocked',
    points: 1,
    options: makeOptions(),
  });
  assert(
    Boolean(stuCreateExam.error && /forbidden/i.test(stuCreateExam.error)) &&
      Boolean(stuListExams.error && /forbidden/i.test(stuListExams.error)) &&
      Boolean(stuCreateQ.error && /forbidden/i.test(stuCreateQ.error)),
    'Student caller rejected (Forbidden) on exam and question management Server Actions'
  );

  // ── 2. Exam Creation, Validation & Cross-Dept Guards ────────────────────────
  console.log('[phase6-verify] Testing exam creation, validation, and dept/course integrity...');
  currentRequestCookie = admin.cookie;

  // Invalid exam creations
  const [
    badTitleRes,
    missingDeptRes,
    inactDeptRes,
    missingCourseRes,
    mismatchCourseRes,
    inactCourseRes,
    badYearRes,
    badDurRes,
    badPassRes,
  ] = await Promise.all([
    examActions.createExam(null, makeExamFormData({ title: 'AB', departmentId: csDept.id })),
    examActions.createExam(null, makeExamFormData({ title: 'No Dept', departmentId: '' })),
    examActions.createExam(null, makeExamFormData({ title: 'Inact Dept', departmentId: inactDept.id })),
    examActions.createExam(
      null,
      makeExamFormData({ title: 'No Course', departmentId: csDept.id, examType: 'course_exam' })
    ),
    examActions.createExam(
      null,
      makeExamFormData({
        title: 'Wrong Dept Course',
        departmentId: csDept.id,
        examType: 'course_exam',
        courseId: eeCourseId,
      })
    ),
    examActions.createExam(
      null,
      makeExamFormData({
        title: 'Inactive Course Exam',
        departmentId: csDept.id,
        examType: 'course_exam',
        courseId: csInactiveCourseId,
      })
    ),
    examActions.createExam(
      null,
      makeExamFormData({ title: 'Bad Year', departmentId: csDept.id, examYear: 1995 })
    ),
    examActions.createExam(
      null,
      makeExamFormData({ title: 'Bad Duration', departmentId: csDept.id, durationMinutes: 0 })
    ),
    examActions.createExam(
      null,
      makeExamFormData({ title: 'Bad Score', departmentId: csDept.id, passingScore: 105 })
    ),
  ]);

  assert(
    Boolean(badTitleRes.error) &&
      Boolean(missingDeptRes.error) &&
      Boolean(inactDeptRes.error && /inactive/i.test(inactDeptRes.error)) &&
      Boolean(missingCourseRes.error && /require/i.test(missingCourseRes.error)) &&
      Boolean(mismatchCourseRes.error && /belong/i.test(mismatchCourseRes.error)) &&
      Boolean(inactCourseRes.error && /inactive/i.test(inactCourseRes.error)) &&
      Boolean(badYearRes.error) &&
      Boolean(badDurRes.error) &&
      Boolean(badPassRes.error),
    'createExam enforces title, active dept, course-dept match, active course, year, duration, and passing score bounds'
  );

  // Admin creates EE exit exam
  const eeExamRes = await examActions.createExam(
    null,
    makeExamFormData({
      title: `EE Exit Exam ${runTag}`,
      departmentId: eeDept.id,
      examType: 'exit_exam',
      durationMinutes: 120,
      passingScore: 60,
    })
  );
  if (eeExamRes.examId) createdExamIds.push(eeExamRes.examId);
  const [[eeExamDb]] = await conn.query('SELECT * FROM `exams` WHERE id = ?', [eeExamRes.examId]);
  assert(
    eeExamRes.success === true &&
      eeExamDb?.status === 'draft' &&
      Number(eeExamDb?.passing_score) === 60 &&
      Number(eeExamDb?.total_questions) === 0,
    'Admin creates EE exit exam cleanly in draft status in MySQL'
  );

  // Authorized Instructor creates CS course exam; fails on unassigned EE dept
  currentRequestCookie = instA.cookie;
  const instUnauthCreate = await examActions.createExam(
    null,
    makeExamFormData({ title: `Unauthorized EE Exam ${runTag}`, departmentId: eeDept.id })
  );
  const csExamRes = await examActions.createExam(
    null,
    makeExamFormData({
      title: `CS OS Course Exam ${runTag}`,
      departmentId: csDept.id,
      examType: 'course_exam',
      courseId: csCourseId,
      examYear: 2026,
      durationMinutes: 90,
      maxAttempts: 2,
      passingScore: 55.5,
    })
  );
  if (csExamRes.examId) createdExamIds.push(csExamRes.examId);
  assert(
    Boolean(instUnauthCreate.error && /unauthorized/i.test(instUnauthCreate.error)) &&
      csExamRes.success === true &&
      Boolean(csExamRes.examId),
    'Instructor can create exam in assigned CS department and is blocked from unassigned EE department'
  );

  // Retrieval & listing filters
  currentRequestCookie = admin.cookie;
  const adminAllExams = await examActions.listExams();
  const adminFiltered = await examActions.listExams({
    departmentId: csDept.id,
    examType: 'course_exam',
    status: 'draft',
    search: runTag,
  });
  currentRequestCookie = instA.cookie;
  const instListAll = await examActions.listExams();
  const instListSpoofEe = await examActions.listExams({ departmentId: eeDept.id });
  const instGetCs = await examActions.getExamById(csExamRes.examId);
  const instGetEe = await examActions.getExamById(eeExamRes.examId);

  assert(
    adminAllExams.exams.some((e) => e.id === eeExamRes.examId) &&
      adminAllExams.exams.some((e) => e.id === csExamRes.examId) &&
      adminFiltered.exams.length === 1 &&
      adminFiltered.exams[0].id === csExamRes.examId &&
      instListAll.exams.every((e) => e.department_id === csDept.id) &&
      !instListAll.exams.some((e) => e.id === eeExamRes.examId) &&
      instListSpoofEe.exams.length === 0 &&
      instGetCs.exam?.id === csExamRes.examId &&
      instGetCs.exam?.passing_score === 55.5 &&
      instGetEe.exam === null &&
      Boolean(instGetEe.error && /unauthorized/i.test(instGetEe.error)),
    'listExams and getExamById enforce filtering and strict instructor department isolation'
  );

  // Update exam + cross-dept reassignment block
  const instBadMoveRes = await examActions.updateExam(
    csExamRes.examId,
    null,
    makeExamFormData({ title: `CS OS Updated ${runTag}`, departmentId: eeDept.id })
  );
  const instUpdateOk = await examActions.updateExam(
    csExamRes.examId,
    null,
    makeExamFormData({
      title: `CS OS Updated ${runTag}`,
      departmentId: csDept.id,
      examType: 'course_exam',
      courseId: csCourseId,
      durationMinutes: 75,
      maxAttempts: 3,
      passingScore: 65,
    })
  );
  const csAfterUpd = await examActions.getExamById(csExamRes.examId);
  assert(
    Boolean(instBadMoveRes.error && /unauthorized/i.test(instBadMoveRes.error)) &&
      instUpdateOk.success === true &&
      csAfterUpd.exam?.title === `CS OS Updated ${runTag}` &&
      csAfterUpd.exam?.duration_minutes === 75 &&
      csAfterUpd.exam?.passing_score === 65,
    'updateExam persists metadata changes and blocks cross-department reassignment by instructor'
  );

  // ── 3. Question & Option Operations, Validation & Transaction Rollback ──────
  console.log('[phase6-verify] Testing question CRUD, validation, ordering, and rollback...');
  currentRequestCookie = instA.cookie;

  // Cross-department question create blocked
  const qCrossDeptBlocked = await questionActions.createQuestion(eeExamRes.examId, {
    questionText: 'Unauthorized question',
    points: 2,
    options: makeOptions('A'),
  });
  assert(
    Boolean(qCrossDeptBlocked.error && /unauthorized/i.test(qCrossDeptBlocked.error)),
    'Instructor blocked from adding questions to unassigned department exam'
  );

  // Validation checks
  const qBlankText = await questionActions.createQuestion(csExamRes.examId, {
    questionText: '   ',
    points: 2,
    options: makeOptions('A'),
  });
  const qZeroPts = await questionActions.createQuestion(csExamRes.examId, {
    questionText: 'Valid text',
    points: 0,
    options: makeOptions('A'),
  });
  const qThreeOpts = await questionActions.createQuestion(csExamRes.examId, {
    questionText: 'Valid text',
    points: 1,
    options: makeOptions('A').slice(0, 3),
  });
  const qNoCorrect = await questionActions.createQuestion(csExamRes.examId, {
    questionText: 'Valid text',
    points: 1,
    options: ['A', 'B', 'C', 'D'].map((k) => ({
      optionKey: k,
      optionText: `Opt ${k}`,
      isCorrect: false,
    })),
  });
  const qMultiCorrect = await questionActions.createQuestion(csExamRes.examId, {
    questionText: 'Valid text',
    points: 1,
    options: ['A', 'B', 'C', 'D'].map((k) => ({
      optionKey: k,
      optionText: `Opt ${k}`,
      isCorrect: k === 'A' || k === 'B',
    })),
  });
  const qBlankOptText = await questionActions.createQuestion(csExamRes.examId, {
    questionText: 'Valid text',
    points: 1,
    options: ['A', 'B', 'C', 'D'].map((k) => ({
      optionKey: k,
      optionText: k === 'C' ? '  ' : `Opt ${k}`,
      isCorrect: k === 'A',
    })),
  });

  assert(
    Boolean(qBlankText.error) &&
      Boolean(qZeroPts.error) &&
      Boolean(qThreeOpts.error) &&
      Boolean(qNoCorrect.error) &&
      Boolean(qMultiCorrect.error) &&
      Boolean(qBlankOptText.error),
    'createQuestion rejects blank text, <=0 points, wrong option count, blank options, 0 correct, and >1 correct answers'
  );

  // Create Q1 and Q2 validly
  const q1Res = await questionActions.createQuestion(csExamRes.examId, {
    questionText: `What is virtual memory? (${runTag})`,
    points: 2.5,
    explanation: 'Allows execution of processes larger than physical RAM.',
    options: makeOptions('B'),
  });
  const q2Res = await questionActions.createQuestion(csExamRes.examId, {
    questionText: `What is a mutex? (${runTag})`,
    points: 1.5,
    explanation: 'Mutual exclusion lock.',
    options: makeOptions('D'),
  });

  const qListRes = await questionActions.getQuestionsByExam(csExamRes.examId);
  const [[examAfterQs]] = await conn.query('SELECT total_questions FROM `exams` WHERE id = ?', [
    csExamRes.examId,
  ]);
  assert(
    q1Res.success === true &&
      q2Res.success === true &&
      qListRes.questions.length === 2 &&
      qListRes.questions[0].question_order === 1 &&
      qListRes.questions[1].question_order === 2 &&
      qListRes.questions[0].points === 2.5 &&
      qListRes.questions[0].options.map((o) => o.option_key).join(',') === 'A,B,C,D' &&
      Number(examAfterQs.total_questions) === 2,
    'createQuestion persists questions + 4 ordered options and syncs exams.total_questions'
  );

  // Update Q1 & verify no orphaned options
  const updQ1Res = await questionActions.updateQuestion(q1Res.questionId, {
    questionText: `What is demand paging? (${runTag})`,
    points: 3,
    explanation: 'Pages loaded on fault.',
    options: makeOptions('C'),
  });
  const qListAfterUpd = await questionActions.getQuestionsByExam(csExamRes.examId);
  const [[{ optCntQ1 }]] = await conn.query(
    'SELECT COUNT(*) AS optCntQ1 FROM `question_options` WHERE question_id = ?',
    [q1Res.questionId]
  );
  const q1CorrectOpt = qListAfterUpd.questions[0].options.find((o) => o.is_correct);
  assert(
    updQ1Res.success === true &&
      qListAfterUpd.questions[0].question_text === `What is demand paging? (${runTag})` &&
      qListAfterUpd.questions[0].points === 3 &&
      Number(optCntQ1) === 4 &&
      q1CorrectOpt?.option_key === 'C',
    'updateQuestion atomically updates question + options with no orphaned options'
  );

  // Reorder Q2 before Q1 + block foreign question ID
  const badReorderRes = await questionActions.reorderQuestions(csExamRes.examId, [
    q2Res.questionId,
    randomUUID(),
  ]);
  const reorderOkRes = await questionActions.reorderQuestions(csExamRes.examId, [
    q2Res.questionId,
    q1Res.questionId,
  ]);
  const qListAfterReorder = await questionActions.getQuestionsByExam(csExamRes.examId);
  assert(
    Boolean(badReorderRes.error) &&
      reorderOkRes.success === true &&
      qListAfterReorder.questions[0].id === q2Res.questionId &&
      qListAfterReorder.questions[0].question_order === 1 &&
      qListAfterReorder.questions[1].id === q1Res.questionId &&
      qListAfterReorder.questions[1].question_order === 2,
    'reorderQuestions updates question_order cleanly and blocks foreign question IDs'
  );

  // Transaction rollback test: force MySQL uq_question_one_correct failure inside transaction
  const rbQuestionId = randomUUID();
  let txRolledBack = false;
  try {
    await mysqlDb.transaction(async (tx) => {
      await tx.insert(questions).values({
        id: rbQuestionId,
        examId: csExamRes.examId,
        questionText: 'Should rollback completely',
        questionOrder: 99,
        points: '1.00',
      });
      await tx.insert(questionOptions).values([
        {
          id: randomUUID(),
          questionId: rbQuestionId,
          optionKey: 'A',
          optionText: 'Opt A',
          isCorrect: true,
        },
        {
          id: randomUUID(),
          questionId: rbQuestionId,
          optionKey: 'B',
          optionText: 'Opt B (violates uq_question_one_correct)',
          isCorrect: true,
        },
      ]);
    });
  } catch (err) {
    txRolledBack = dbErrors.isDuplicateKeyError(err);
  }
  const [[{ rbQCnt }]] = await conn.query('SELECT COUNT(*) AS rbQCnt FROM `questions` WHERE id = ?', [
    rbQuestionId,
  ]);
  const [[{ rbOptCnt }]] = await conn.query(
    'SELECT COUNT(*) AS rbOptCnt FROM `question_options` WHERE question_id = ?',
    [rbQuestionId]
  );
  assert(
    txRolledBack && Number(rbQCnt) === 0 && Number(rbOptCnt) === 0,
    'Failed question/option transaction rolls back completely leaving 0 orphaned rows'
  );

  // Delete Q2 and verify total_questions decrements (2 -> 1) and options cascade
  const delQ2Res = await questionActions.deleteQuestion(q2Res.questionId);
  const [[{ examTotalAfterDel }]] = await conn.query(
    'SELECT total_questions AS examTotalAfterDel FROM `exams` WHERE id = ?',
    [csExamRes.examId]
  );
  const [[{ q2OptsLeft }]] = await conn.query(
    'SELECT COUNT(*) AS q2OptsLeft FROM `question_options` WHERE question_id = ?',
    [q2Res.questionId]
  );
  assert(
    delQ2Res.success === true && Number(examTotalAfterDel) === 1 && Number(q2OptsLeft) === 0,
    'deleteQuestion deletes options via cascade and decrements exams.total_questions'
  );

  // ── 4. Publication Lifecycle & Validation ───────────────────────────────────
  console.log('[phase6-verify] Testing exam publication validation and lifecycle transitions...');
  // Empty EE exam (0 questions) must fail publication
  currentRequestCookie = admin.cookie;
  const emptyPublishRes = await examActions.publishExam(eeExamRes.examId);
  assert(
    Boolean(emptyPublishRes.error) &&
      Array.isArray(emptyPublishRes.validationErrors) &&
      emptyPublishRes.validationErrors.some((e) => /at least one question/i.test(e)),
    'publishExam rejects exam with 0 questions and returns validationErrors'
  );

  // InstA cross-dept publish/unpublish/archive blocked on eeExam
  currentRequestCookie = instA.cookie;
  const crossPublish = await examActions.publishExam(eeExamRes.examId);
  assert(
    Boolean(crossPublish.error && /unauthorized/i.test(crossPublish.error)),
    'Instructor blocked from publishing exam outside assigned departments'
  );

  // CS exam (1 valid question = 3 pts) publishes, unpublishes, republishes, archives
  const valOk = await examActions.validateExamForPublication(csExamRes.examId);
  const pubOk = await examActions.publishExam(csExamRes.examId);
  const [[csAfterPub]] = await conn.query('SELECT status FROM `exams` WHERE id = ?', [
    csExamRes.examId,
  ]);
  const unpubOk = await examActions.unpublishExam(csExamRes.examId);
  const [[csAfterUnpub]] = await conn.query('SELECT status FROM `exams` WHERE id = ?', [
    csExamRes.examId,
  ]);
  const archOk = await examActions.archiveExam(csExamRes.examId);
  const [[csAfterArch]] = await conn.query('SELECT status FROM `exams` WHERE id = ?', [
    csExamRes.examId,
  ]);
  assert(
    valOk.isValid === true &&
      valOk.questionCount === 1 &&
      valOk.totalPoints === 3 &&
      pubOk.success === true &&
      csAfterPub.status === 'published' &&
      unpubOk.success === true &&
      csAfterUnpub.status === 'draft' &&
      archOk.success === true &&
      csAfterArch.status === 'archived',
    'validateExamForPublication, publishExam, unpublishExam, and archiveExam enforce lifecycle transitions'
  );

  // ── 5. HTTP SSR Page Verification (Admin & Instructor Exam Pages) ───────────
  console.log('[phase6-verify] Testing Admin and Instructor HTTP exam pages...');
  const [
    adminExamsPage,
    adminNewExamPage,
    adminDetailPage,
    instExamsPage,
    instNewExamPage,
    instDetailAuthorized,
    instDetailForbidden,
  ] = await Promise.all([
    fetch(`${BASE_URL}/admin/exams`, { headers: { Cookie: admin.cookie }, redirect: 'manual' }),
    fetch(`${BASE_URL}/admin/exams/new`, { headers: { Cookie: admin.cookie }, redirect: 'manual' }),
    fetch(`${BASE_URL}/admin/exams/${csExamRes.examId}`, {
      headers: { Cookie: admin.cookie },
      redirect: 'manual',
    }),
    fetch(`${BASE_URL}/instructor/exams`, { headers: { Cookie: instA.cookie }, redirect: 'manual' }),
    fetch(`${BASE_URL}/instructor/exams/new`, {
      headers: { Cookie: instA.cookie },
      redirect: 'manual',
    }),
    fetch(`${BASE_URL}/instructor/exams/${csExamRes.examId}`, {
      headers: { Cookie: instA.cookie },
      redirect: 'manual',
    }),
    fetch(`${BASE_URL}/instructor/exams/${eeExamRes.examId}`, {
      headers: { Cookie: instA.cookie },
      redirect: 'manual',
    }),
  ]);

  const [
    adminExamsHtml,
    adminNewHtml,
    adminDetailHtml,
    instExamsHtml,
    instNewHtml,
    instDetailOkHtml,
    instDetailForbidHtml,
  ] = await Promise.all([
    adminExamsPage.text(),
    adminNewExamPage.text(),
    adminDetailPage.text(),
    instExamsPage.text(),
    instNewExamPage.text(),
    instDetailAuthorized.text(),
    instDetailForbidden.text(),
  ]);

  assert(
    adminExamsPage.status === 200 &&
      adminExamsHtml.includes(`CS OS Updated ${runTag}`) &&
      adminExamsHtml.includes(`EE Exit Exam ${runTag}`) &&
      adminNewExamPage.status === 200 &&
      adminNewHtml.includes(csCode) &&
      adminDetailPage.status === 200 &&
      adminDetailHtml.includes(`What is demand paging? (${runTag})`),
    'Admin exam pages (/admin/exams, /new, /[id]) render live MySQL exams and questions'
  );

  assert(
    instExamsPage.status === 200 &&
      instExamsHtml.includes(`CS OS Updated ${runTag}`) &&
      !instExamsHtml.includes(`EE Exit Exam ${runTag}`) &&
      instNewExamPage.status === 200 &&
      instNewHtml.includes(csCode) &&
      !instNewHtml.includes(eeCode) &&
      instDetailAuthorized.status === 200 &&
      instDetailOkHtml.includes(`What is demand paging? (${runTag})`) &&
      instDetailForbidden.status === 200 &&
      instDetailForbidHtml.includes('Department Access Forbidden'),
    'Instructor exam pages enforce department scoping and show Department Access Forbidden on cross-dept URL access'
  );

  // ── 6. Deletion Restrictions & Clean Exam Deletion ──────────────────────────
  console.log('[phase6-verify] Testing deletion protections and cascading cleanup...');
  currentRequestCookie = admin.cookie;
  const blockedCourseDel = await courseActions.deleteCourse(csCourseId);
  await courseActions.deleteCourse(eeCourseId);
  const blockedDeptDel = await deptActions.deleteDepartment(eeDept.id);
  assert(
    Boolean(blockedCourseDel.error && /examination\(s\)/i.test(blockedCourseDel.error)) &&
      Boolean(blockedDeptDel.error && /examination\(s\)/i.test(blockedDeptDel.error)),
    'deleteCourse and deleteDepartment block deletion while referenced by MySQL exams'
  );

  // Instructor blocked from deleting EE exam, permitted to delete CS exam
  currentRequestCookie = instA.cookie;
  const instDelEeBlocked = await examActions.deleteExam(eeExamRes.examId);
  const instDelCsOk = await examActions.deleteExam(csExamRes.examId);
  const [[{ csExamLeft }]] = await conn.query('SELECT COUNT(*) AS csExamLeft FROM `exams` WHERE id = ?', [
    csExamRes.examId,
  ]);
  const [[{ q1Left }]] = await conn.query('SELECT COUNT(*) AS q1Left FROM `questions` WHERE id = ?', [
    q1Res.questionId,
  ]);

  currentRequestCookie = admin.cookie;
  const adminDelEeOk = await examActions.deleteExam(eeExamRes.examId);
  const adminAuditCheck = await conn.query(
    'SELECT action_type FROM `admin_activity_logs` WHERE admin_id = ?',
    [admin.id]
  );
  const auditSet = new Set(adminAuditCheck[0].map((r) => r.action_type));

  assert(
    Boolean(instDelEeBlocked.error && /unauthorized/i.test(instDelEeBlocked.error)) &&
      instDelCsOk.success === true &&
      Number(csExamLeft) === 0 &&
      Number(q1Left) === 0 &&
      adminDelEeOk.success === true &&
      auditSet.has('exam_create') &&
      auditSet.has('exam_delete'),
    'deleteExam enforces department authorization, cascades questions/options, and logs admin activity'
  );
} catch (err) {
  console.error('❌ Test runner error:', err instanceof Error ? err.stack || err.message : err);
  failed++;
} finally {
  if (conn) {
    for (const examId of createdExamIds) {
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
    const [[{ courseCnt }]] = await conn.query('SELECT COUNT(*) AS courseCnt FROM `courses`');
    const [[{ examCnt }]] = await conn.query('SELECT COUNT(*) AS examCnt FROM `exams`');
    const [[{ qCnt }]] = await conn.query('SELECT COUNT(*) AS qCnt FROM `questions`');
    const [[{ optCnt }]] = await conn.query('SELECT COUNT(*) AS optCnt FROM `question_options`');
    const [[{ logCnt }]] = await conn.query('SELECT COUNT(*) AS logCnt FROM `admin_activity_logs`');
    console.log(
      `\nCleanup in ${TARGET_DB} — remaining rows: user=${userCnt}, departments=${deptCnt}, courses=${courseCnt}, exams=${examCnt}, questions=${qCnt}, question_options=${optCnt}, admin_activity_logs=${logCnt}`
    );
    await conn.end();
  }
  await mysqlPool.end().catch(() => {});
  serverProc.kill('SIGTERM');
  fs.rmSync(tmpBuildDir, { recursive: true, force: true });
}

console.log('\n════════════════════════════════════════════════════════════════');
console.log('  Phase B6 Examination & Question Management Verification Results');
console.log('════════════════════════════════════════════════════════════════');
results.forEach((r) => console.log(r));
console.log(`\n  Total: ${passed + failed}  |  PASSED: ${passed}  |  FAILED: ${failed}`);
console.log('════════════════════════════════════════════════════════════════\n');

process.exit(failed > 0 ? 1 : 0);
