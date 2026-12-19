/**
 * Phase B8 — Complete End-to-End Integration & Cross-Role Security Verification Suite
 *
 * Executes full Admin -> Instructor -> Student + Cross-Role Security workflows against
 * `exitexam_migration_test` (never touches `exitexam_prep`):
 *  - Admin workflow: login, dept, course, staff provisioning, instructor assignment,
 *    exam authoring, question authoring, publication validation, publish, dashboard & audit logs
 *  - Instructor workflow: login, scoped dept/exam views, authorized exam authoring/editing,
 *    unauthorized dept isolation, admin-action rejection, immediate suspension revocation
 *  - Student workflow: signup, department declaration, published exam discovery, instructions,
 *    attempt start, student-safe questions, answer upsert & refresh recovery, manual submit,
 *    authoritative scoring, history, and cross-student result blocking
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

const PORT = 3102;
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

const tmpBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exitexam-b8-e2e-'));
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
        path.join(repoRoot, 'src/actions/users.ts'),
        path.join(repoRoot, 'src/actions/departments.ts'),
        path.join(repoRoot, 'src/actions/courses.ts'),
        path.join(repoRoot, 'src/actions/instructors.ts'),
        path.join(repoRoot, 'src/actions/exams.ts'),
        path.join(repoRoot, 'src/actions/questions.ts'),
        path.join(repoRoot, 'src/actions/attempts.ts'),
        path.join(repoRoot, 'src/actions/auth.ts'),
        path.join(repoRoot, 'src/lib/db/student-exams.ts'),
        path.join(repoRoot, 'src/lib/db/exams.ts'),
        path.join(repoRoot, 'src/lib/db/mappers.ts'),
        path.join(repoRoot, 'src/lib/db/errors.ts'),
      ],
    },
    null,
    2
  )
);

console.log('[phase8-e2e] Compiling application TypeScript modules...');
const compileRes = spawnSync(
  process.execPath,
  ['./node_modules/typescript/bin/tsc', '-p', tmpTsConfigPath],
  { encoding: 'utf8', windowsHide: true }
);
if (compileRes.status !== 0) {
  console.error('❌ TypeScript compilation failed:', compileRes.stdout, compileRes.stderr);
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
      return origResolveFilename.call(this, request, parent, isMain, {
        ...options,
        paths: [path.join(repoRoot, 'node_modules'), ...(options?.paths || [])],
      });
    }
    throw err;
  }
};

Module._load = function (request, parent, isMain) {
  if (request === 'next/headers') return { headers: mockHeaders };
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

const userActions = require(path.join(tmpBuildDir, 'actions/users.js'));
const deptActions = require(path.join(tmpBuildDir, 'actions/departments.js'));
const courseActions = require(path.join(tmpBuildDir, 'actions/courses.js'));
const instActions = require(path.join(tmpBuildDir, 'actions/instructors.js'));
const examActions = require(path.join(tmpBuildDir, 'actions/exams.js'));
const questionActions = require(path.join(tmpBuildDir, 'actions/questions.js'));
const attemptActions = require(path.join(tmpBuildDir, 'actions/attempts.js'));
const authActions = require(path.join(tmpBuildDir, 'actions/auth.js'));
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

try {
  console.log('[phase8-e2e] Starting Next.js server & connecting to test DB...');
  const ready = await waitForServer(30000);
  assert(ready, 'Production Next.js server started on port 3102');
  if (!ready) {
    console.error(serverLogs);
    throw new Error('Server failed to start');
  }

  conn = await createConnection({ uri: testDbUrl, connectTimeout: 30000, timezone: 'Z' });
  await conn.query("SET time_zone = '+00:00'");

  const signUpAndPromote = async (name, email, password, role = 'student') => {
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

  // Seed Root Admin + Secondary Unassigned Dept for isolation checks
  const rootAdmin = await signUpAndPromote(
    `B8 Root Admin ${runTag}`,
    `b8-admin-${runTag}@example.com`,
    'RootAdminPass123!',
    'admin'
  );

  // ── STAGE 1: ADMIN WORKFLOW ─────────────────────────────────────────────────
  console.log('[phase8-e2e] Running Admin workflow...');
  const adminSignInRes = await fetch(`${BASE_URL}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
    body: JSON.stringify({ email: rootAdmin.email, password: rootAdmin.password }),
  });
  const adminCookie = extractSessionCookie(adminSignInRes);
  assert(
    adminSignInRes.status === 200 && Boolean(adminCookie),
    'Admin authenticated via Better Auth'
  );

  currentRequestCookie = adminCookie;
  const deptCode = `B8D${runTag.slice(0, 4).toUpperCase()}`;
  const otherDeptCode = `B8O${runTag.slice(0, 4).toUpperCase()}`;

  const d1 = new FormData();
  d1.set('name', `B8 Software Engineering ${runTag}`);
  d1.set('code', deptCode);
  const d1Res = await deptActions.createDepartment(null, d1);

  const d2 = new FormData();
  d2.set('name', `B8 Civil Engineering ${runTag}`);
  d2.set('code', otherDeptCode);
  const d2Res = await deptActions.createDepartment(null, d2);

  const [[deptMain]] = await conn.query('SELECT id FROM `departments` WHERE code = ?', [deptCode]);
  const [[deptOther]] = await conn.query('SELECT id FROM `departments` WHERE code = ?', [otherDeptCode]);
  createdDeptIds.push(deptMain.id, deptOther.id);

  const c1 = new FormData();
  c1.set('code', 'SE410');
  c1.set('title', `Software Architecture ${runTag}`);
  c1.set('departmentId', deptMain.id);
  const c1Res = await courseActions.createCourse(null, c1);
  const [[courseMain]] = await conn.query(
    'SELECT id FROM `courses` WHERE department_id = ? AND code = ?',
    [deptMain.id, 'SE410']
  );
  createdCourseIds.push(courseMain.id);

  // Admin provisions Instructor account via createStaffAccount
  const instEmail = `b8-inst-${runTag}@example.com`;
  const instPass = 'B8InstPass123!';
  const staffFd = new FormData();
  staffFd.set('fullName', `Prof. B8 Instructor ${runTag}`);
  staffFd.set('email', instEmail);
  staffFd.set('password', instPass);
  staffFd.set('role', 'instructor');
  staffFd.set('departmentId', deptMain.id);
  const staffRes = await userActions.createStaffAccount(null, staffFd);
  const [[instUser]] = await conn.query('SELECT id FROM `user` WHERE email = ?', [instEmail]);
  if (instUser?.id) createdUserIds.push(instUser.id);

  // Explicitly test assignment removal + re-assignment workflow too
  const assignOtherTmp = await instActions.assignInstructorToDepartment(instUser.id, deptOther.id);
  const removeOtherTmp = await instActions.removeInstructorFromDepartment(instUser.id, deptOther.id);

  // Admin creates, populates, validates, and publishes Course Exam
  const examFd = new FormData();
  examFd.set('title', `B8 Architecture Exam ${runTag}`);
  examFd.set('description', 'Integrated architecture assessment');
  examFd.set('departmentId', deptMain.id);
  examFd.set('examType', 'course_exam');
  examFd.set('courseId', courseMain.id);
  examFd.set('examYear', '2026');
  examFd.set('durationMinutes', '60');
  examFd.set('maxAttempts', '2');
  examFd.set('passingScore', '60');
  const adminExamRes = await examActions.createExam(null, examFd);
  createdExamIds.push(adminExamRes.examId);

  const q1 = await questionActions.createQuestion(adminExamRes.examId, {
    questionText: `Which pattern separates reads from writes? (${runTag})`,
    points: 4,
    explanation: `HIDDEN_B8_EXPLANATION_${runTag}`,
    options: [
      { optionKey: 'A', optionText: 'Singleton', isCorrect: false },
      { optionKey: 'B', optionText: 'CQRS', isCorrect: true },
      { optionKey: 'C', optionText: 'Flyweight', isCorrect: false },
      { optionKey: 'D', optionText: 'Memento', isCorrect: false },
    ],
  });
  const q2 = await questionActions.createQuestion(adminExamRes.examId, {
    questionText: `Which protocol ensures ACID durability via WAL? (${runTag})`,
    points: 6,
    explanation: `HIDDEN_B8_EXPLANATION_${runTag}`,
    options: [
      { optionKey: 'A', optionText: 'Write-Ahead Logging', isCorrect: true },
      { optionKey: 'B', optionText: 'ARP', isCorrect: false },
      { optionKey: 'C', optionText: 'DNS', isCorrect: false },
      { optionKey: 'D', optionText: 'SMTP', isCorrect: false },
    ],
  });

  const valRes = await examActions.validateExamForPublication(adminExamRes.examId);
  const pubRes = await examActions.publishExam(adminExamRes.examId);

  // Create an exam in unassigned deptOther to test Instructor isolation
  const otherExamFd = new FormData();
  otherExamFd.set('title', `B8 Restricted Civil Exam ${runTag}`);
  otherExamFd.set('departmentId', deptOther.id);
  otherExamFd.set('examType', 'exit_exam');
  otherExamFd.set('examYear', '2026');
  otherExamFd.set('durationMinutes', '45');
  const otherExamRes = await examActions.createExam(null, otherExamFd);
  createdExamIds.push(otherExamRes.examId);

  const [adminDashRes, adminActRes] = await Promise.all([
    fetch(`${BASE_URL}/admin`, { headers: { Cookie: adminCookie }, redirect: 'manual' }),
    fetch(`${BASE_URL}/admin/activity`, { headers: { Cookie: adminCookie }, redirect: 'manual' }),
  ]);
  const [adminDashHtml, adminActHtml] = await Promise.all([
    adminDashRes.text(),
    adminActRes.text(),
  ]);

  assert(
    d1Res.success &&
      d2Res.success &&
      c1Res.success &&
      staffRes.success &&
      assignOtherTmp.success &&
      removeOtherTmp.success &&
      adminExamRes.success &&
      q1.success &&
      q2.success &&
      valRes.isValid &&
      valRes.questionCount === 2 &&
      valRes.totalPoints === 10 &&
      pubRes.success &&
      adminDashRes.status === 200 &&
      adminActRes.status === 200 &&
      adminActHtml.includes(`B8 Architecture Exam ${runTag}`) &&
      !adminActHtml.includes(instPass),
    'Admin completed full setup workflow and dashboard/activity reflected live MySQL records without secret leakage'
  );

  // ── STAGE 2: INSTRUCTOR WORKFLOW ────────────────────────────────────────────
  console.log('[phase8-e2e] Running Instructor workflow...');
  const instLoginRes = await fetch(`${BASE_URL}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
    body: JSON.stringify({ email: instEmail, password: instPass }),
  });
  const instCookie = extractSessionCookie(instLoginRes);
  assert(
    instLoginRes.status === 200 && Boolean(instCookie),
    'Admin-created Instructor logged in via Better Auth'
  );

  const [instDashPage, instDeptsPage, instExamsPage, instForbiddenExamPage] = await Promise.all([
    fetch(`${BASE_URL}/instructor`, { headers: { Cookie: instCookie }, redirect: 'manual' }),
    fetch(`${BASE_URL}/instructor/departments`, {
      headers: { Cookie: instCookie },
      redirect: 'manual',
    }),
    fetch(`${BASE_URL}/instructor/exams`, { headers: { Cookie: instCookie }, redirect: 'manual' }),
    fetch(`${BASE_URL}/instructor/exams/${otherExamRes.examId}`, {
      headers: { Cookie: instCookie },
      redirect: 'manual',
    }),
  ]);
  const [instDeptsHtml, instExamsHtml, instForbiddenHtml] = await Promise.all([
    instDeptsPage.text(),
    instExamsPage.text(),
    instForbiddenExamPage.text(),
  ]);

  currentRequestCookie = instCookie;
  const instDraftFd = new FormData();
  instDraftFd.set('title', `B8 Instructor Draft ${runTag}`);
  instDraftFd.set('departmentId', deptMain.id);
  instDraftFd.set('examType', 'exit_exam');
  instDraftFd.set('examYear', '2026');
  instDraftFd.set('durationMinutes', '50');
  const instDraftRes = await examActions.createExam(null, instDraftFd);
  if (instDraftRes.examId) createdExamIds.push(instDraftRes.examId);

  const instUnauthDept = await examActions.getExamById(otherExamRes.examId);
  const instBlockedAdminAction = await deptActions.createDepartment(null, d1);
  const instBlockedAdminRoute = await fetch(`${BASE_URL}/admin/users`, {
    headers: { Cookie: instCookie },
    redirect: 'manual',
  });

  assert(
    instDashPage.status === 200 &&
      instDeptsHtml.includes(deptCode) &&
      !instDeptsHtml.includes(otherDeptCode) &&
      instExamsHtml.includes(`B8 Architecture Exam ${runTag}`) &&
      !instExamsHtml.includes(`B8 Restricted Civil Exam ${runTag}`) &&
      instForbiddenHtml.includes('Department Access Forbidden') &&
      instDraftRes.success === true &&
      Boolean(instUnauthDept.error && /unauthorized/i.test(instUnauthDept.error)) &&
      Boolean(instBlockedAdminAction.error && /forbidden/i.test(instBlockedAdminAction.error)) &&
      instBlockedAdminRoute.status >= 300 &&
      (instBlockedAdminRoute.headers.get('location') || '').includes('/instructor'),
    'Instructor sees scoped dept/exams, authors draft in assigned dept, and is blocked from unassigned dept & admin ops'
  );

  // ── STAGE 3: STUDENT WORKFLOW ───────────────────────────────────────────────
  console.log('[phase8-e2e] Running Student workflow...');
  const student1 = await signUpAndPromote(
    `B8 Student One ${runTag}`,
    `b8-stu1-${runTag}@example.com`,
    'StuPass123!',
    'student'
  );
  const student2 = await signUpAndPromote(
    `B8 Student Two ${runTag}`,
    `b8-stu2-${runTag}@example.com`,
    'StuPass123!',
    'student'
  );

  currentRequestCookie = student1.cookie;
  await authActions.updateStudentDepartment(deptMain.id);
  currentRequestCookie = student2.cookie;
  await authActions.updateStudentDepartment(deptMain.id);

  // Student 1 discovery & instructions
  currentRequestCookie = student1.cookie;
  const available = await attemptActions.listMyAvailableExams();
  const [stuExamsPage, stuInstrPage] = await Promise.all([
    fetch(`${BASE_URL}/student/exams`, { headers: { Cookie: student1.cookie }, redirect: 'manual' }),
    fetch(`${BASE_URL}/student/exams/${adminExamRes.examId}`, {
      headers: { Cookie: student1.cookie },
      redirect: 'manual',
    }),
  ]);
  const [stuExamsHtml, stuInstrHtml] = await Promise.all([
    stuExamsPage.text(),
    stuInstrPage.text(),
  ]);

  assert(
    available.exams.some((e) => e.id === adminExamRes.examId) &&
      !available.exams.some((e) => e.id === instDraftRes.examId) &&
      stuExamsPage.status === 200 &&
      stuExamsHtml.includes(`B8 Architecture Exam ${runTag}`) &&
      stuInstrPage.status === 200 &&
      stuInstrHtml.includes('Start Examination'),
    'Eligible Student discovers published course exam, reads instructions, and does not see unpublished draft'
  );

  // Start attempt, fetch safe questions, save & update answers, simulate refresh, submit
  const startRes = await attemptActions.startExamAttempt(adminExamRes.examId);
  const attemptId = startRes.attemptId;
  const sessBeforeSave = await attemptActions.getActiveAttemptSession(attemptId);

  const q1Safe = sessBeforeSave.questions.find((q) => q.id === q1.questionId);
  const q2Safe = sessBeforeSave.questions.find((q) => q.id === q2.questionId);
  const q1OptA = q1Safe.options.find((o) => o.option_key === 'A').id;
  const q1OptB = q1Safe.options.find((o) => o.option_key === 'B').id; // CQRS = correct (+4)
  const q2OptA = q2Safe.options.find((o) => o.option_key === 'A').id; // WAL = correct (+6)

  await attemptActions.saveStudentAnswer(attemptId, q1Safe.id, q1OptA);
  await attemptActions.saveStudentAnswer(attemptId, q1Safe.id, q1OptB); // change to B
  await attemptActions.saveStudentAnswer(attemptId, q2Safe.id, q2OptA);

  // Simulated page refresh: server session + HTTP take route
  const sessAfterRefresh = await attemptActions.getActiveAttemptSession(attemptId);
  const takePageRes = await fetch(`${BASE_URL}/student/exams/${adminExamRes.examId}/take`, {
    headers: { Cookie: student1.cookie },
    redirect: 'manual',
  });
  const takePageHtml = await takePageRes.text();

  const submitRes = await attemptActions.submitExamAttempt(attemptId);
  const historyRes = await attemptActions.listMyAttemptHistory();
  const [resultsListRes, resultDetailRes] = await Promise.all([
    fetch(`${BASE_URL}/student/results`, { headers: { Cookie: student1.cookie }, redirect: 'manual' }),
    fetch(`${BASE_URL}/student/results/${attemptId}`, {
      headers: { Cookie: student1.cookie },
      redirect: 'manual',
    }),
  ]);
  const [resultsListHtml, resultDetailHtml] = await Promise.all([
    resultsListRes.text(),
    resultDetailRes.text(),
  ]);

  assert(
    startRes.success === true &&
      sessBeforeSave.questions.length === 2 &&
      !takePageHtml.includes(`HIDDEN_B8_EXPLANATION_${runTag}`) &&
      sessAfterRefresh.savedAnswers?.[q1Safe.id] === q1OptB &&
      sessAfterRefresh.savedAnswers?.[q2Safe.id] === q2OptA &&
      submitRes.success === true &&
      submitRes.attempt?.earned_marks === 10 &&
      submitRes.attempt?.max_marks === 10 &&
      submitRes.attempt?.percentage === 100 &&
      submitRes.attempt?.passed === true &&
      historyRes.attempts.some((a) => a.id === attemptId) &&
      resultsListHtml.includes('100.00%') &&
      resultDetailHtml.includes('PASSED'),
    'Student completes timed attempt, updates answers across refresh, submits for 100% pass, and views history/result'
  );

  // ── STAGE 4: CROSS-ROLE & SESSION REVOCATION SECURITY ───────────────────────
  console.log('[phase8-e2e] Testing cross-role security & immediate session revocation...');
  // Student 2 blocked from Student 1 result & Student 1 blocked from instructor/admin actions
  currentRequestCookie = student2.cookie;
  const s2CrossAction = await attemptActions.getMyAttemptResult(attemptId);
  const s2CrossHttp = await fetch(`${BASE_URL}/student/results/${attemptId}`, {
    headers: { Cookie: student2.cookie },
    redirect: 'manual',
  });
  const s2CrossHtml = await s2CrossHttp.text();

  currentRequestCookie = student1.cookie;
  const s1BlockedExamCreate = await examActions.createExam(null, examFd);
  const s1BlockedDeptCreate = await deptActions.createDepartment(null, d1);

  // Admin suspends Instructor -> active session cookie must stop working immediately!
  currentRequestCookie = adminCookie;
  await userActions.updateUserStatus(instUser.id, 'suspended');
  const suspendedInstRoute = await fetch(`${BASE_URL}/instructor`, {
    headers: { Cookie: instCookie },
    redirect: 'manual',
  });
  currentRequestCookie = instCookie;
  const suspendedInstAction = await examActions.listExams();

  assert(
    s2CrossAction.attempt === null &&
      s2CrossHtml.includes('Result Unavailable') &&
      Boolean(s1BlockedExamCreate.error && /forbidden/i.test(s1BlockedExamCreate.error)) &&
      Boolean(s1BlockedDeptCreate.error && /forbidden/i.test(s1BlockedDeptCreate.error)) &&
      suspendedInstRoute.status >= 300 &&
      (suspendedInstRoute.headers.get('location') || '').includes('/login') &&
      Boolean(suspendedInstAction.error && /unauthorized|forbidden/i.test(suspendedInstAction.error)),
    'Cross-student isolation, student RBAC rejections, and immediate session revocation on suspension succeed'
  );
} catch (err) {
  console.error('❌ E2E Runner Error:', err instanceof Error ? err.stack || err.message : err);
  failed++;
} finally {
  if (conn) {
    for (const examId of createdExamIds) {
      await conn.query('DELETE FROM `exam_attempts` WHERE exam_id = ?', [examId]).catch(() => {});
      await conn.query('DELETE FROM `admin_activity_logs` WHERE entity_id = ?', [examId]).catch(() => {});
      await conn.query('DELETE FROM `exams` WHERE id = ?', [examId]).catch(() => {});
    }
    for (const courseId of createdCourseIds) {
      await conn.query('DELETE FROM `admin_activity_logs` WHERE entity_id = ?', [courseId]).catch(() => {});
      await conn.query('DELETE FROM `courses` WHERE id = ?', [courseId]).catch(() => {});
    }
    for (const uid of createdUserIds) {
      await conn.query('DELETE FROM `admin_activity_logs` WHERE admin_id = ? OR entity_id = ?', [uid, uid]).catch(() => {});
      await conn.query('DELETE FROM `user` WHERE id = ?', [uid]).catch(() => {});
    }
    for (const did of createdDeptIds) {
      await conn.query('DELETE FROM `admin_activity_logs` WHERE entity_id = ?', [did]).catch(() => {});
      await conn.query('DELETE FROM `departments` WHERE id = ?', [did]).catch(() => {});
    }
    const [[{ userCnt }]] = await conn.query('SELECT COUNT(*) AS userCnt FROM `user`');
    const [[{ deptCnt }]] = await conn.query('SELECT COUNT(*) AS deptCnt FROM `departments`');
    const [[{ examCnt }]] = await conn.query('SELECT COUNT(*) AS examCnt FROM `exams`');
    const [[{ attCnt }]] = await conn.query('SELECT COUNT(*) AS attCnt FROM `exam_attempts`');
    const [[{ ansCnt }]] = await conn.query('SELECT COUNT(*) AS ansCnt FROM `student_answers`');
    console.log(
      `\nCleanup in ${TARGET_DB} — remaining rows: user=${userCnt}, departments=${deptCnt}, exams=${examCnt}, exam_attempts=${attCnt}, student_answers=${ansCnt}`
    );
    await conn.end();
  }
  await mysqlPool.end().catch(() => {});
  serverProc.kill('SIGTERM');
  fs.rmSync(tmpBuildDir, { recursive: true, force: true });
}

console.log('\n════════════════════════════════════════════════════════════════');
console.log('  Phase B8 Complete Platform Integration Verification Results');
console.log('════════════════════════════════════════════════════════════════');
results.forEach((r) => console.log(r));
console.log(`\n  Total: ${passed + failed}  |  PASSED: ${passed}  |  FAILED: ${failed}`);
console.log('════════════════════════════════════════════════════════════════\n');

process.exit(failed > 0 ? 1 : 0);
