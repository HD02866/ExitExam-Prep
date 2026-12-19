/**
 * Phase 13 — Profile & Role-Based Management Enhancements Verification
 *
 * Strictly targets isolated test DB `exitexam_migration_test` (never touches `exitexam_prep`).
 * Preserves existing fixtures/accounts and cleans up ONLY synthetic Phase 13 test rows.
 *
 * Covers:
 *  - Admin Profile (`/admin/profile`): RBAC guard, governance summary, updateOwnProfile (rejects
 *    invalid name, ignores department injection), proactive password change + other-session revocation.
 *  - Admin User Governance (`/admin/users`): provisioning with optional username, multi-dept instructor
 *    display, role-aware history retrieval (`getAdminStudentExamHistory`), zero credential/hash leakage.
 *  - Instructor Profile & Departments (`/instructor/profile`, `/instructor/departments`): RBAC isolation,
 *    assigned-department & course scoping, aggregate dept metrics without cross-dept leak or student PII,
 *    cannot self-assign department via `updateOwnProfile` or `updateStudentDepartment`.
 *  - Student Profile (`/student/profile`): department & courses overview, attempt history summary,
 *    recovery code status without hash leakage, proactive password change & session revocation,
 *    cross-student isolation, suspended account rejection.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { createConnection } from 'mysql2/promise';
import { config } from 'dotenv';
import { seedTestUser } from './_test-seed.mjs';

config({ path: '.env.local' });

const PORT = 3108;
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

const tmpBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exitexam-p13-'));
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
        path.join(repoRoot, 'src/actions/users.ts'),
        path.join(repoRoot, 'src/actions/departments.ts'),
        path.join(repoRoot, 'src/actions/courses.ts'),
        path.join(repoRoot, 'src/actions/instructors.ts'),
        path.join(repoRoot, 'src/actions/exams.ts'),
        path.join(repoRoot, 'src/actions/questions.ts'),
        path.join(repoRoot, 'src/actions/attempts.ts'),
        path.join(repoRoot, 'src/lib/db/student-exams.ts'),
        path.join(repoRoot, 'src/lib/auth-challenges.ts'),
        path.join(repoRoot, 'src/lib/activity-logger.ts'),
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
const authActions = require(path.join(tmpBuildDir, 'actions/auth'));
const userActions = require(path.join(tmpBuildDir, 'actions/users'));
const deptActions = require(path.join(tmpBuildDir, 'actions/departments'));
const courseActions = require(path.join(tmpBuildDir, 'actions/courses'));
const instActions = require(path.join(tmpBuildDir, 'actions/instructors'));
const examActions = require(path.join(tmpBuildDir, 'actions/exams'));
const questionActions = require(path.join(tmpBuildDir, 'actions/questions'));
const attemptActions = require(path.join(tmpBuildDir, 'actions/attempts'));
const activityLogger = require(path.join(tmpBuildDir, 'lib/activity-logger'));

async function signInEmail(email, password) {
  let res = await fetch(`${BASE_URL}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
    body: JSON.stringify({ email, password }),
  });
  if (res.status === 429) {
    await new Promise((r) => setTimeout(r, 10500));
    res = await fetch(`${BASE_URL}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
      body: JSON.stringify({ email, password }),
    });
  }
  return { status: res.status, cookie: extractSessionCookie(res), body: await res.json().catch(() => null) };
}

let serverProc = null;
let conn = null;
const createdUserIds = [];
const createdDeptIds = [];
const createdExamIds = [];
const createdEmails = [];

try {
  conn = await createConnection(process.env.MYSQL_DATABASE_URL);
  const [[activeDbRow]] = await conn.query('SELECT DATABASE() AS db');
  assert(activeDbRow?.db === TARGET_DB, `Isolated DB active (${activeDbRow?.db})`);

  const [[preFixtures]] = await conn.query(
    `SELECT COUNT(*) AS cnt FROM \`user\` WHERE email IN ('admin@test.local','instructor@test.local','student1@test.local','student2@test.local','suspended@test.local')`
  );

  serverProc = spawn(
    'node',
    ['./node_modules/next/dist/bin/next', 'start', '-p', String(PORT), '-H', '127.0.0.1'],
    {
      cwd: repoRoot,
      env: { ...process.env, NODE_ENV: 'production' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }
  );
  const ready = await waitForServer();
  assert(ready, `Next.js production server started on ${BASE_URL}`);

  const tag = Date.now();
  const pw = `P13Test!${tag}`;

  const adminEmail = `p13-admin-${tag}@test.local`;
  const instEmail = `p13-inst-${tag}@test.local`;
  const stuAEmail = `p13-stua-${tag}@test.local`;
  const stuBEmail = `p13-stub-${tag}@test.local`;
  const stuSuspEmail = `p13-susp-${tag}@test.local`;
  createdEmails.push(adminEmail, instEmail, stuAEmail, stuBEmail, stuSuspEmail);

  const adminUser = await seedTestUser({
    conn,
    baseUrl: BASE_URL,
    name: `P13 Admin ${tag}`,
    email: adminEmail,
    password: pw,
    role: 'admin',
    extractSessionCookie,
  });
  const instUser = await seedTestUser({
    conn,
    baseUrl: BASE_URL,
    name: `P13 Instructor ${tag}`,
    email: instEmail,
    password: pw,
    role: 'instructor',
    extractSessionCookie,
  });
  const stuBUser = await seedTestUser({
    conn,
    baseUrl: BASE_URL,
    name: `P13 Student B ${tag}`,
    email: stuBEmail,
    password: pw,
    role: 'student',
    extractSessionCookie,
  });
  const stuSuspUser = await seedTestUser({
    conn,
    baseUrl: BASE_URL,
    name: `P13 Suspended ${tag}`,
    email: stuSuspEmail,
    password: pw,
    role: 'student',
    status: 'suspended',
    extractSessionCookie,
  });
  createdUserIds.push(adminUser.id, instUser.id, stuBUser.id, stuSuspUser.id);

  const adminLoginA = { cookie: adminUser.cookie };
  const adminLoginB = await signInEmail(adminEmail, pw);
  const instLogin = { cookie: instUser.cookie };
  const stuBLogin = { cookie: stuBUser.cookie };
  const stuSuspLogin = await signInEmail(stuSuspEmail, pw);
  assert(
    Boolean(adminLoginA.cookie && adminLoginB.cookie && instLogin.cookie && stuBLogin.cookie) &&
      stuSuspLogin.status === 403 &&
      !stuSuspLogin.cookie,
    'Active Phase 13 test accounts signed in and suspended account sign-in was blocked (403)'
  );

  // Create Dept A (assigned to Instructor & Student A) and Dept B (unassigned to Instructor, assigned to Student B)
  currentRequestCookie = adminLoginA.cookie;
  const deptAFd = new FormData();
  deptAFd.set('name', `P13 Dept Alpha ${tag}`);
  deptAFd.set('code', `P13A${String(tag).slice(-4)}`);
  const deptARes = await deptActions.createDepartment(null, deptAFd);

  const deptBFd = new FormData();
  deptBFd.set('name', `P13 Dept Beta ${tag}`);
  deptBFd.set('code', `P13B${String(tag).slice(-4)}`);
  const deptBRes = await deptActions.createDepartment(null, deptBFd);
  assert(deptARes.success && deptBRes.success, 'Departments A and B created');

  const [deptRows] = await conn.query(
    `SELECT id, code FROM departments WHERE code IN (?, ?)`,
    [`P13A${String(tag).slice(-4)}`, `P13B${String(tag).slice(-4)}`]
  );
  const deptA = deptRows.find((d) => d.code.startsWith('P13A'));
  const deptB = deptRows.find((d) => d.code.startsWith('P13B'));
  createdDeptIds.push(deptA.id, deptB.id);

  const cAFd = new FormData();
  cAFd.set('code', `CA${String(tag).slice(-4)}`);
  cAFd.set('title', `P13 Alpha Course ${tag}`);
  cAFd.set('departmentId', deptA.id);
  const cARes = await courseActions.createCourse(null, cAFd);

  const cBFd = new FormData();
  cBFd.set('code', `CB${String(tag).slice(-4)}`);
  cBFd.set('title', `P13 Beta Course ${tag}`);
  cBFd.set('departmentId', deptB.id);
  const cBRes = await courseActions.createCourse(null, cBFd);
  assert(cARes.success && cBRes.success, 'Scoped courses created in Depts A and B');

  const assignRes = await instActions.assignInstructorToDepartment(instUser.id, deptA.id);
  assert(assignRes.success, 'Instructor assigned to Dept A only');

  // Create published exam in Dept A + student attempt so Student A has history on profile
  const examFd = new FormData();
  examFd.set('title', `P13 Exit Exam ${tag}`);
  examFd.set('departmentId', deptA.id);
  examFd.set('examType', 'exit_exam');
  examFd.set('examYear', '2026');
  examFd.set('durationMinutes', '20');
  examFd.set('passingScore', '50');
  examFd.set('maxAttempts', '2');
  const examRes = await examActions.createExam(null, examFd);
  const [[createdExamRow]] = await conn.query(
    `SELECT id FROM exams WHERE title = ? LIMIT 1`,
    [`P13 Exit Exam ${tag}`]
  );
  createdExamIds.push(createdExamRow.id);

  await questionActions.createQuestion(createdExamRow.id, {
    questionText: 'Which constraint enforces referential integrity?',
    points: 1,
    options: [
      { optionKey: 'A', optionText: 'Foreign Key', isCorrect: true },
      { optionKey: 'B', optionText: 'Comment', isCorrect: false },
      { optionKey: 'C', optionText: 'Whitespace', isCorrect: false },
      { optionKey: 'D', optionText: 'Alias', isCorrect: false },
    ],
  });
  const pubRes = await examActions.publishExam(createdExamRow.id);
  assert(Boolean(examRes.success && createdExamRow?.id && pubRes.success), 'Published exam created for profile history test');

  // 1. Admin Profile RBAC & Functionality
  const unauthAdminProf = await fetch(`${BASE_URL}/admin/profile`, { redirect: 'manual' });
  const stuAdminProf = await fetch(`${BASE_URL}/admin/profile`, {
    headers: { Cookie: stuBLogin.cookie },
    redirect: 'manual',
  });
  const instAdminProf = await fetch(`${BASE_URL}/admin/profile`, {
    headers: { Cookie: instLogin.cookie },
    redirect: 'manual',
  });
  const adminProfRes = await fetch(`${BASE_URL}/admin/profile`, {
    headers: { Cookie: adminLoginA.cookie },
    redirect: 'manual',
  });
  const adminProfHtml = await adminProfRes.text();
  assert(
    unauthAdminProf.status === 307 &&
      stuAdminProf.status === 307 &&
      instAdminProf.status === 307 &&
      adminProfRes.status === 200 &&
      adminProfHtml.includes('Administrator Profile') &&
      adminProfHtml.includes('Governance &amp; Security Summary') &&
      adminProfHtml.includes('Password &amp; Session Security') &&
      !adminProfHtml.includes(pw),
    '1. Admin Profile enforces strict RBAC and renders governance + security cards without secrets'
  );

  // Admin updates own profile & cannot inject departmentId
  currentRequestCookie = adminLoginA.cookie;
  const badNameFd = new FormData();
  badNameFd.set('fullName', 'A');
  const badNameRes = await authActions.updateOwnProfile(null, badNameFd);

  const adminUpdFd = new FormData();
  adminUpdFd.set('fullName', `P13 Admin Updated ${tag}`);
  adminUpdFd.set('username', `p13admin.${String(tag).slice(-5)}`);
  adminUpdFd.set('departmentId', deptA.id);
  const adminUpdRes = await authActions.updateOwnProfile(null, adminUpdFd);
  const [[adminDbAfter]] = await conn.query(
    `SELECT p.full_name, p.department_id, u.username FROM profiles p JOIN user u ON u.id = p.id WHERE p.id = ?`,
    [adminUser.id]
  );
  assert(
    Boolean(badNameRes.error) &&
      adminUpdRes.success === true &&
      adminDbAfter.full_name === `P13 Admin Updated ${tag}` &&
      adminDbAfter.username === `p13admin.${String(tag).slice(-5)}` &&
      adminDbAfter.department_id === null,
    '2. Admin updateOwnProfile validates name length, syncs username, and ignores injected departmentId'
  );

  // Admin proactive password change revokes other session B while keeping session A
  const badCurPwFd = new FormData();
  badCurPwFd.set('currentPassword', 'WrongPassword123');
  badCurPwFd.set('newPassword', `NewAdminPw!${tag}`);
  badCurPwFd.set('confirmPassword', `NewAdminPw!${tag}`);
  const badCurPwRes = await authActions.completeRequiredPasswordChange(null, badCurPwFd);

  const samePwFd = new FormData();
  samePwFd.set('currentPassword', pw);
  samePwFd.set('newPassword', pw);
  samePwFd.set('confirmPassword', pw);
  const samePwRes = await authActions.completeRequiredPasswordChange(null, samePwFd);

  const goodPwFd = new FormData();
  goodPwFd.set('currentPassword', pw);
  goodPwFd.set('newPassword', `NewAdminPw!${tag}`);
  goodPwFd.set('confirmPassword', `NewAdminPw!${tag}`);
  const goodPwRes = await authActions.completeRequiredPasswordChange(null, goodPwFd);
  const adminSessAAfter = await fetch(`${BASE_URL}/api/auth/get-session`, {
    headers: { Cookie: adminLoginA.cookie },
  }).then((r) => r.json());
  const adminSessBAfter = await fetch(`${BASE_URL}/api/auth/get-session`, {
    headers: { Cookie: adminLoginB.cookie },
  }).then((r) => r.json());
  const adminNewLogin = await signInEmail(adminEmail, `NewAdminPw!${tag}`);
  assert(
    Boolean(badCurPwRes.error) &&
      Boolean(samePwRes.error) &&
      goodPwRes.success === true &&
      adminSessAAfter?.user?.id === adminUser.id &&
      adminSessBAfter === null &&
      Boolean(adminNewLogin.cookie),
    '3. Admin proactive password change verifies current password, revokes other sessions, and preserves current session'
  );

  // 4. Admin Users Governance: createStaffAccount optional username, multi-dept display, role-aware History
  currentRequestCookie = adminNewLogin.cookie;
  const staffUname = `p13.staff.${String(tag).slice(-5)}`;
  const staffEmail = `p13-staff-${tag}@test.local`;
  createdEmails.push(staffEmail);
  const staffFd = new FormData();
  staffFd.set('fullName', `P13 Staff With Username ${tag}`);
  staffFd.set('email', staffEmail);
  staffFd.set('username', staffUname);
  staffFd.set('password', pw);
  staffFd.set('role', 'instructor');
  staffFd.set('departmentId', deptA.id);
  const staffRes = await userActions.createStaffAccount(null, staffFd);
  const [[createdStaffRow]] = await conn.query(
    `SELECT u.id, u.username, p.role FROM user u JOIN profiles p ON p.id = u.id WHERE u.email = ?`,
    [staffEmail]
  );
  if (createdStaffRow?.id) createdUserIds.push(createdStaffRow.id);

  // Role-aware history for Instructor & Admin + unauthorized block for student
  const instHistory = await userActions.getAdminStudentExamHistory(instUser.id);
  const adminHistory = await userActions.getAdminStudentExamHistory(adminUser.id);
  currentRequestCookie = stuBLogin.cookie;
  const unauthHistory = await userActions.getAdminStudentExamHistory(instUser.id);

  const usersHtml = await fetch(`${BASE_URL}/admin/users`, {
    headers: { Cookie: adminNewLogin.cookie },
  }).then((r) => r.text());

  assert(
    staffRes.success === true &&
      createdStaffRow?.username === staffUname &&
      instHistory.data?.assignedDepartments?.some((d) => d.id === deptA.id) &&
      typeof adminHistory.data?.authoredExamsCount === 'number' &&
      adminHistory.data?.recentAuditActions?.length > 0 &&
      Boolean(unauthHistory.error) &&
      usersHtml.includes(deptA.code) &&
      usersHtml.includes('All Verification'),
    '4. Admin Users supports optional username creation, multi-dept display, verification filter, and RBAC-guarded role-aware history'
  );

  // 5. Instructor Profile & Departments RBAC & Scoping
  const stuInstProf = await fetch(`${BASE_URL}/instructor/profile`, {
    headers: { Cookie: stuBLogin.cookie },
    redirect: 'manual',
  });
  const instProfHtml = await fetch(`${BASE_URL}/instructor/profile`, {
    headers: { Cookie: instLogin.cookie },
  }).then((r) => r.text());
  const instDeptsHtml = await fetch(`${BASE_URL}/instructor/departments`, {
    headers: { Cookie: instLogin.cookie },
  }).then((r) => r.text());

  assert(
    stuInstProf.status === 307 &&
      instProfHtml.includes('Faculty Profile') &&
      instProfHtml.includes('Assigned Departments &amp; Courses') &&
      instProfHtml.includes(deptA.code) &&
      instProfHtml.includes(`P13 Alpha Course ${tag}`) &&
      !instProfHtml.includes(deptB.code) &&
      !instProfHtml.includes(`P13 Beta Course ${tag}`) &&
      instDeptsHtml.includes(deptA.code) &&
      instDeptsHtml.includes('Active Students') &&
      !instDeptsHtml.includes(deptB.code) &&
      !instDeptsHtml.includes(stuBEmail),
    '5. Instructor profile & departments enforce RBAC and isolate strictly to assigned departments/courses without leaking Dept B or student PII'
  );

  // Instructor cannot self-assign department via updateOwnProfile or updateStudentDepartment
  currentRequestCookie = instLogin.cookie;
  const instUpdFd = new FormData();
  instUpdFd.set('fullName', `P13 Instructor Updated ${tag}`);
  instUpdFd.set('username', `p13.inst.${String(tag).slice(-5)}`);
  instUpdFd.set('departmentId', deptB.id);
  const instUpdRes = await authActions.updateOwnProfile(null, instUpdFd);
  const instDeptCall = await authActions.updateStudentDepartment(deptB.id);
  const [[instDbAfter]] = await conn.query(
    `SELECT p.full_name, p.department_id, u.username FROM profiles p JOIN user u ON u.id = p.id WHERE p.id = ?`,
    [instUser.id]
  );
  assert(
    instUpdRes.success === true &&
      instDbAfter.full_name === `P13 Instructor Updated ${tag}` &&
      instDbAfter.department_id === null &&
      Boolean(instDeptCall.error),
    '6. Instructor updateOwnProfile saves allowed fields while blocking self-department injection or updateStudentDepartment'
  );

  // 7. Student Profile: registration gives recovery code; student sees department, courses, attempt history, recovery status, password change; zero cross-student leak
  const regEmail = `p13-reg-${tag}@example.com`;
  const regPass = `RegPass!${tag}`;
  createdEmails.push(regEmail);
  const regFd = new FormData();
  regFd.set('fullName', `P13 Registered Student ${tag}`);
  regFd.set('email', regEmail);
  regFd.set('username', `p13reg.${String(tag).slice(-5)}`);
  regFd.set('password', regPass);
  regFd.set('departmentId', deptA.id);
  currentRequestCookie = '';
  const regRes = await authActions.registerStudent(null, regFd);
  const [[regUserRow]] = await conn.query(
    `SELECT u.id, rc.code_hash FROM user u JOIN recovery_codes rc ON rc.user_id = u.id WHERE u.email = ? LIMIT 1`,
    [regEmail]
  );
  if (regUserRow?.id) createdUserIds.push(regUserRow.id);

  const regLoginA = await signInEmail(regEmail, regPass);
  const regLoginB = await signInEmail(regEmail, regPass);
  currentRequestCookie = regLoginA.cookie;
  const startRes = await attemptActions.startExamAttempt(createdExamRow.id);
  const stuProfHtml = await fetch(`${BASE_URL}/student/profile`, {
    headers: { Cookie: regLoginA.cookie },
  }).then((r) => r.text());

  // Cross-student isolation check: Student B cannot see Registered Student's name, attempt, or email
  const stuBProfHtml = await fetch(`${BASE_URL}/student/profile?studentId=${regUserRow.id}`, {
    headers: { Cookie: stuBLogin.cookie },
  }).then((r) => r.text());

  // Student updates password proactively from profile -> invalidates session B, preserves session A
  const stuPwFd = new FormData();
  stuPwFd.set('currentPassword', regPass);
  stuPwFd.set('newPassword', `NewStuPw!${tag}`);
  stuPwFd.set('confirmPassword', `NewStuPw!${tag}`);
  const stuPwRes = await authActions.completeRequiredPasswordChange(null, stuPwFd);
  const stuSessBAfter = await fetch(`${BASE_URL}/api/auth/get-session`, {
    headers: { Cookie: regLoginB.cookie },
  }).then((r) => r.json());
  const stuNewLogin = await signInEmail(regEmail, `NewStuPw!${tag}`);

  assert(
    regRes.success === true &&
      Boolean(regRes.recoveryCode) &&
      Boolean(startRes.attemptId) &&
      stuProfHtml.includes('Academic Department &amp; Courses') &&
      stuProfHtml.includes(`P13 Alpha Course ${tag}`) &&
      stuProfHtml.includes('Examination &amp; Result History') &&
      stuProfHtml.includes(`P13 Exit Exam ${tag}`) &&
      stuProfHtml.includes('Personal Password Recovery Code') &&
      stuProfHtml.includes('Password &amp; Session Security') &&
      !stuProfHtml.includes(regUserRow.code_hash) &&
      !stuBProfHtml.includes(`P13 Registered Student ${tag}`) &&
      !stuBProfHtml.includes(regEmail) &&
      !stuBProfHtml.includes(`P13 Exit Exam ${tag}`) &&
      stuPwRes.success === true &&
      stuSessBAfter === null &&
      Boolean(stuNewLogin.cookie),
    '7. Student profile renders dept, courses, attempt history, recovery status (no hash), enforces cross-student isolation, and supports password change with session revocation'
  );

  // 8. Suspended account cannot keep active session or access profile / updateOwnProfile
  const preSuspendLogin = await signInEmail(stuBEmail, pw);
  currentRequestCookie = adminNewLogin.cookie;
  const suspendRes = await userActions.updateUserStatus(stuBUser.id, 'suspended');
  const suspProfRes = await fetch(`${BASE_URL}/student/profile`, {
    headers: { Cookie: preSuspendLogin.cookie },
    redirect: 'manual',
  });
  currentRequestCookie = preSuspendLogin.cookie;
  const suspUpdFd = new FormData();
  suspUpdFd.set('fullName', 'Should Be Blocked');
  const suspUpdRes = await authActions.updateOwnProfile(null, suspUpdFd);
  assert(
    suspendRes.success === true && suspProfRes.status === 307 && Boolean(suspUpdRes.error),
    '8. Suspending an active account immediately revokes sessions and blocks profile access & updateOwnProfile'
  );

  // 10. Deterministic same-second audit-log ordering & portal Day/Night theme toggle presence
  const burstIds = [];
  for (let i = 1; i <= 7; i++) {
    const bid = activityLogger.generateMonotonicAuditId();
    burstIds.push(bid);
    await conn.query(
      `INSERT INTO admin_activity_logs (id, admin_id, admin_email, admin_name, action_type, entity_type, entity_id, details, created_at)
       VALUES (?, ?, ?, ?, 'user_update', 'user', ?, ?, '2026-12-31 23:59:59')`,
      [
        bid,
        adminUser.id,
        adminEmail,
        `P13 Burst #${i} ${tag}`,
        adminUser.id,
        JSON.stringify({ targetUserEmail: `burst-${i}@test.local` }),
      ]
    );
  }
  const monotonicIds = burstIds.every((id, idx) => idx === 0 || burstIds[idx - 1] < id);
  const adminDashBurstHtml = await fetch(`${BASE_URL}/admin`, {
    headers: { Cookie: adminNewLogin.cookie },
  }).then((r) => r.text());
  assert(
    monotonicIds &&
      adminDashBurstHtml.includes(`P13 Burst #7 ${tag}`) &&
      adminDashBurstHtml.includes(`P13 Burst #3 ${tag}`) &&
      !adminDashBurstHtml.includes(`P13 Burst #1 ${tag}`) &&
      adminProfHtml.includes('Switch to Dark Night Theme') &&
      instProfHtml.includes('Switch to Dark Night Theme') &&
      stuProfHtml.includes('Switch to Dark Night Theme'),
    '10. Same-second admin_activity_logs tie resolves deterministically in insertion order and Day/Night toggle is present across all three portals'
  );

  const [[postFixtures]] = await conn.query(
    `SELECT COUNT(*) AS cnt FROM \`user\` WHERE email IN ('admin@test.local','instructor@test.local','student1@test.local','student2@test.local','suspended@test.local')`
  );
  assert(
    Number(preFixtures.cnt) === Number(postFixtures.cnt),
    '9. Existing physical-test fixtures preserved without modification'
  );
} finally {
  if (conn) {
    try {
      for (const email of createdEmails) {
        await conn.query('DELETE FROM `auth_challenges` WHERE identifier = ?', [email]);
      }
      for (const uid of createdUserIds) {
        await conn.query('DELETE FROM `admin_activity_logs` WHERE admin_id = ?', [uid]);
      }
      for (const eid of createdExamIds) {
        await conn.query('DELETE FROM `admin_activity_logs` WHERE entity_id = ?', [eid]);
        await conn.query('DELETE FROM `exam_retake_authorizations` WHERE exam_id = ?', [eid]);
        await conn.query('DELETE FROM `exam_attempts` WHERE exam_id = ?', [eid]);
        await conn.query('DELETE FROM `questions` WHERE exam_id = ?', [eid]);
        await conn.query('DELETE FROM `exams` WHERE id = ?', [eid]);
      }
      for (const uid of createdUserIds) {
        await conn.query('DELETE FROM `admin_activity_logs` WHERE entity_id = ?', [uid]);
        await conn.query('DELETE FROM `user` WHERE id = ?', [uid]);
      }
      for (const did of createdDeptIds) {
        await conn.query('DELETE FROM `admin_activity_logs` WHERE entity_id = ?', [did]);
        await conn.query('DELETE FROM `departments` WHERE id = ?', [did]);
      }
    } catch (cleanErr) {
      console.error('Cleanup warning:', cleanErr?.message || cleanErr);
    }
    await conn.end();
  }
  await mysqlPool.end().catch(() => {});
  if (serverProc && !serverProc.killed) serverProc.kill();
  fs.rmSync(tmpBuildDir, { recursive: true, force: true });
}

console.log('\n=== Phase 13 Profile & Role-Based Management Verification ===');
results.forEach((line) => console.log(line));
console.log(`\nSummary: ${passed} passed, ${failed} failed (total ${passed + failed})`);
process.exit(failed > 0 ? 1 : 0);
