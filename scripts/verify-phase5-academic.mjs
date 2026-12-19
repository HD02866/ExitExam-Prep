/**
 * Phase B5.6 — Integrated Academic Management, Dashboards & Authorization Verification Suite
 *
 * Tests strictly against `exitexam_migration_test` (never touches `exitexam_prep`):
 *  - B5.3 Department & Course Management (CRUD, case-insensitive duplicates, cross-dept codes,
 *    active/inactive toggling, dependency-protected deletion for courses/instructors/students/exams)
 *  - B5.4 Instructor Assignments & Isolation (assign/remove, duplicate/student/inactive rejection,
 *    instructor dashboard & course visibility scoping, URL parameter spoofing protection)
 *  - B5.5 Dashboards, Activity Logs & Public Homepage (real MySQL metrics, 100-row activity cap,
 *    sensitive-data redaction, student active-only scoping & profile isolation, public homepage
 *    active-department visibility without user leakage)
 *  - Authorization & RBAC across Server Actions and HTTP routes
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

const PORT = 3099;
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

// Compile B5 TypeScript modules to temp CJS
const tmpBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exitexam-b5-acad-'));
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
        path.join(repoRoot, 'src/actions/departments.ts'),
        path.join(repoRoot, 'src/actions/courses.ts'),
        path.join(repoRoot, 'src/actions/instructors.ts'),
        path.join(repoRoot, 'src/actions/auth.ts'),
        path.join(repoRoot, 'src/actions/users.ts'),
        path.join(repoRoot, 'src/lib/activity-logger.ts'),
        path.join(repoRoot, 'src/lib/db/mappers.ts'),
        path.join(repoRoot, 'src/lib/db/errors.ts'),
      ],
    },
    null,
    2
  )
);

console.log('[phase5-academic] Compiling TypeScript modules to temp directory...');
const compileRes = spawnSync(
  process.execPath,
  ['./node_modules/typescript/bin/tsc', '-p', tmpTsConfigPath],
  { encoding: 'utf8', windowsHide: true }
);
console.log(`[phase5-academic] TypeScript compile finished (status=${compileRes.status})`);

if (compileRes.status !== 0) {
  console.error('❌ Failed to compile B5 academic modules for test harness:');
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

console.log('[phase5-academic] Loading compiled modules & starting Next.js server...');
const deptActions = require(path.join(tmpBuildDir, 'actions/departments.js'));
const courseActions = require(path.join(tmpBuildDir, 'actions/courses.js'));
const instActions = require(path.join(tmpBuildDir, 'actions/instructors.js'));
const authActions = require(path.join(tmpBuildDir, 'actions/auth.js'));
const { logAdminActivity } = require(path.join(tmpBuildDir, 'lib/activity-logger.js'));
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
const createdLogIds = [];
const runTag = randomUUID().slice(0, 8);
let conn;

try {
  console.log('[phase5-academic] Waiting for Next.js production server...');
  const ready = await waitForServer(30000);
  console.log(`[phase5-academic] Server ready=${ready}`);
  assert(ready, 'Next.js production server started on port 3099');
  if (!ready) {
    console.error('Server logs:\n', serverLogs);
    throw new Error('Next.js server failed to start');
  }

  conn = await createConnection({ uri: testDbUrl, connectTimeout: 30000 });
  const [[baselineCounts]] = await conn.query(
    "SELECT (SELECT COUNT(*) FROM `profiles` WHERE role = 'student') AS students, (SELECT COUNT(*) FROM `profiles` WHERE role = 'instructor') AS instructors, (SELECT COUNT(*) FROM `departments` WHERE is_active = 1) AS activeDepts"
  );

  const signUpUser = async (name, email, password, role = 'student', status = 'active') => {
    const seeded = await seedTestUser({
      conn,
      baseUrl: BASE_URL,
      name,
      email,
      password,
      role,
      status,
      extractSessionCookie,
    });
    createdUserIds.push(seeded.id);
    return seeded;
  };

  const admin = await signUpUser(
    `Acad Admin ${runTag}`,
    `b5a-admin-${runTag}@example.com`,
    'AdminPass123!',
    'admin'
  );
  const instA = await signUpUser(
    `Acad Instructor A ${runTag}`,
    `b5a-inst-a-${runTag}@example.com`,
    'InstPass123!',
    'instructor'
  );
  const instB = await signUpUser(
    `Acad Instructor B ${runTag}`,
    `b5a-inst-b-${runTag}@example.com`,
    'InstPass123!',
    'instructor'
  );
  const instInactive = await signUpUser(
    `Acad Instructor Inactive ${runTag}`,
    `b5a-inst-inact-${runTag}@example.com`,
    'InstPass123!',
    'instructor',
    'inactive'
  );
  const studentA = await signUpUser(
    `Acad Student A ${runTag}`,
    `b5a-student-a-${runTag}@example.com`,
    'StudentPass123!',
    'student'
  );
  const studentB = await signUpUser(
    `Secret Student B ${runTag}`,
    `b5a-student-b-${runTag}@example.com`,
    'StudentPass123!',
    'student'
  );

  // ── 1. Unauthenticated HTTP Dashboard Guards ────────────────────────────────
  console.log('[phase5-academic] Testing unauthenticated & RBAC HTTP guards...');
  const protectedRoutes = [
    '/admin',
    '/admin/departments',
    '/admin/courses',
    '/admin/instructors',
    '/admin/activity',
    '/instructor',
    '/instructor/departments',
    '/student',
    '/student/departments',
    '/student/profile',
  ];
  const unauthRedirectsOk = await Promise.all(
    protectedRoutes.map(async (route) => {
      const r = await fetch(`${BASE_URL}${route}`, { redirect: 'manual' });
      const loc = r.headers.get('location') || '';
      return r.status >= 300 && loc.includes('/login');
    })
  );
  assert(
    unauthRedirectsOk.every(Boolean),
    'Unauthenticated requests to all protected admin/instructor/student dashboards redirect to /login'
  );

  // ── 2. Authorization: Non-admin mutation rejection ──────────────────────────
  for (const caller of [
    { label: 'student', cookie: studentA.cookie },
    { label: 'instructor', cookie: instA.cookie },
  ]) {
    currentRequestCookie = caller.cookie;
    const fd = new FormData();
    fd.set('name', 'Unauthorized Dept');
    fd.set('code', 'UNAUTH');
    const dRes = await deptActions.createDepartment(null, fd);
    const cFd = new FormData();
    cFd.set('code', 'U101');
    cFd.set('title', 'Unauth Course');
    cFd.set('departmentId', randomUUID());
    const cRes = await courseActions.createCourse(null, cFd);
    const iRes = await instActions.assignInstructorToDepartment(instA.id, randomUUID());
    assert(
      Boolean(dRes.error?.includes('Forbidden')) &&
        Boolean(cRes.error?.includes('Forbidden')) &&
        Boolean(iRes.error?.includes('Forbidden')),
      `${caller.label} caller rejected (Forbidden) from department, course, and instructor admin mutations`
    );
  }

  // ── 3. B5.3 Department CRUD, Case-Insensitive Duplicates & Status ───────────
  console.log('[phase5-academic] Testing B5.3 department and course CRUD...');
  currentRequestCookie = admin.cookie;

  const csCode = `B5CS${runTag.slice(0, 4).toUpperCase()}`;
  const eeCode = `B5EE${runTag.slice(0, 4).toUpperCase()}`;
  const inactCode = `B5IN${runTag.slice(0, 4).toUpperCase()}`;

  const createCsFd = new FormData();
  createCsFd.set('name', `Computer Science ${runTag}`);
  createCsFd.set('code', csCode.toLowerCase()); // lowercased input should normalize to uppercase
  createCsFd.set('description', 'Algorithms and systems');
  const createCsRes = await deptActions.createDepartment(null, createCsFd);

  const createEeFd = new FormData();
  createEeFd.set('name', `Electrical Engineering ${runTag}`);
  createEeFd.set('code', eeCode);
  createEeFd.set('description', 'Circuits and power systems');
  const createEeRes = await deptActions.createDepartment(null, createEeFd);

  const createInactFd = new FormData();
  createInactFd.set('name', `Hidden Archived Faculty ${runTag}`);
  createInactFd.set('code', inactCode);
  const createInactRes = await deptActions.createDepartment(null, createInactFd);

  const [[csDept]] = await conn.query('SELECT * FROM `departments` WHERE code = ?', [csCode]);
  const [[eeDept]] = await conn.query('SELECT * FROM `departments` WHERE code = ?', [eeCode]);
  const [[inactDept]] = await conn.query('SELECT * FROM `departments` WHERE code = ?', [inactCode]);
  if (csDept?.id) createdDeptIds.push(csDept.id);
  if (eeDept?.id) createdDeptIds.push(eeDept.id);
  if (inactDept?.id) createdDeptIds.push(inactDept.id);

  assert(
    createCsRes.success === true &&
      createEeRes.success === true &&
      createInactRes.success === true &&
      csDept?.code === csCode &&
      Boolean(csDept?.is_active),
    'createDepartment creates departments, uppercases codes, and sets active status'
  );

  // Deactivate hidden dept
  const toggleInactRes = await deptActions.toggleDepartmentStatus(inactDept.id, true);
  const [[inactDeptAfterToggle]] = await conn.query('SELECT is_active FROM `departments` WHERE id = ?', [
    inactDept.id,
  ]);
  assert(
    toggleInactRes.success === true && inactDeptAfterToggle.is_active === 0,
    'toggleDepartmentStatus toggles department is_active in MySQL'
  );

  // Duplicate code & duplicate name (case-insensitive)
  const dupCodeFd = new FormData();
  dupCodeFd.set('name', `Fresh Unique Name ${runTag}`);
  dupCodeFd.set('code', csCode.toLowerCase());
  const dupCodeRes = await deptActions.createDepartment(null, dupCodeFd);

  const dupNameFd = new FormData();
  dupNameFd.set('name', `computer science ${runTag}`.toUpperCase());
  dupNameFd.set('code', `NEW${runTag.slice(0, 4).toUpperCase()}`);
  const dupNameRes = await deptActions.createDepartment(null, dupNameFd);

  assert(
    Boolean(dupCodeRes.error && /already exists/i.test(dupCodeRes.error)) &&
      Boolean(dupNameRes.error && /already exists/i.test(dupNameRes.error)),
    'createDepartment rejects case-insensitive duplicate code and duplicate name'
  );

  // Update department + collision rejection
  const updCsFd = new FormData();
  updCsFd.set('name', `Computer Science Updated ${runTag}`);
  updCsFd.set('code', csCode);
  updCsFd.set('description', 'Updated CS description');
  updCsFd.set('isActive', 'true');
  const updCsRes = await deptActions.updateDepartment(csDept.id, null, updCsFd);

  const updCollideFd = new FormData();
  updCollideFd.set('name', `Computer Science Updated ${runTag}`);
  updCollideFd.set('code', eeCode);
  updCollideFd.set('isActive', 'true');
  const updCollideRes = await deptActions.updateDepartment(csDept.id, null, updCollideFd);

  const [[csDeptAfterUpd]] = await conn.query('SELECT name, description FROM `departments` WHERE id = ?', [
    csDept.id,
  ]);
  assert(
    updCsRes.success === true &&
      csDeptAfterUpd.name === `Computer Science Updated ${runTag}` &&
      Boolean(updCollideRes.error && /already in use/i.test(updCollideRes.error)),
    'updateDepartment persists updates and rejects colliding code on another department'
  );

  // ── 4. B5.3 Course CRUD, Per-Dept Uniqueness & Status ───────────────────────
  const sharedCode = 'CORE101';
  const eeOnlyCode = 'EE202';
  const inactiveCsCode = 'CS999';

  const makeCourseFd = (code, title, departmentId, isActive = 'true') => {
    const fd = new FormData();
    fd.set('code', code);
    fd.set('title', title);
    fd.set('description', `Syllabus for ${title}`);
    fd.set('departmentId', departmentId);
    fd.set('isActive', isActive);
    return fd;
  };

  const badDeptCourseRes = await courseActions.createCourse(
    null,
    makeCourseFd('BAD101', 'Nonexistent Dept Course', '00000000-0000-0000-0000-000000000000')
  );
  assert(
    Boolean(badDeptCourseRes.error && /does not exist/i.test(badDeptCourseRes.error)),
    'createCourse rejects nonexistent department'
  );

  const csCourseRes = await courseActions.createCourse(
    null,
    makeCourseFd(sharedCode.toLowerCase(), `CS Data Structures ${runTag}`, csDept.id)
  );
  const dupSameDeptRes = await courseActions.createCourse(
    null,
    makeCourseFd(sharedCode, `Duplicate Same Dept ${runTag}`, csDept.id)
  );
  // Same course code in DIFFERENT department (EE) must succeed!
  const eeSharedCourseRes = await courseActions.createCourse(
    null,
    makeCourseFd(sharedCode, `EE Circuits Core ${runTag}`, eeDept.id)
  );
  const eeOnlyCourseRes = await courseActions.createCourse(
    null,
    makeCourseFd(eeOnlyCode, `EE Electromagnetics ${runTag}`, eeDept.id)
  );
  const csInactiveCourseRes = await courseActions.createCourse(
    null,
    makeCourseFd(inactiveCsCode, `Legacy CS Course ${runTag}`, csDept.id)
  );

  const [courseRows] = await conn.query(
    'SELECT id, code, title, department_id FROM `courses` WHERE department_id IN (?, ?)',
    [csDept.id, eeDept.id]
  );
  courseRows.forEach((c) => createdCourseIds.push(c.id));

  const csCoreCourse = courseRows.find(
    (c) => c.department_id === csDept.id && c.code === sharedCode
  );
  const eeCoreCourse = courseRows.find(
    (c) => c.department_id === eeDept.id && c.code === sharedCode
  );
  const csLegacyCourse = courseRows.find(
    (c) => c.department_id === csDept.id && c.code === inactiveCsCode
  );

  assert(
    csCourseRes.success === true &&
      Boolean(dupSameDeptRes.error && /already exists/i.test(dupSameDeptRes.error)) &&
      eeSharedCourseRes.success === true &&
      eeOnlyCourseRes.success === true &&
      csInactiveCourseRes.success === true &&
      Boolean(csCoreCourse?.id) &&
      Boolean(eeCoreCourse?.id),
    'createCourse enforces per-department code uniqueness while allowing identical codes in different departments'
  );

  // Toggle csLegacyCourse inactive + update csCoreCourse
  const toggleCourseRes = await courseActions.toggleCourseStatus(csLegacyCourse.id, true);
  const updCourseRes = await courseActions.updateCourse(
    csCoreCourse.id,
    null,
    makeCourseFd(sharedCode, `CS Algorithms Updated ${runTag}`, csDept.id, 'true')
  );
  const [[csCoreUpdated]] = await conn.query('SELECT title FROM `courses` WHERE id = ?', [
    csCoreCourse.id,
  ]);
  assert(
    toggleCourseRes.success === true &&
      updCourseRes.success === true &&
      csCoreUpdated.title === `CS Algorithms Updated ${runTag}`,
    'updateCourse and toggleCourseStatus persist modifications cleanly'
  );

  // ── 5. B5.4 Instructor Assignment Validation & Isolation ────────────────────
  console.log('[phase5-academic] Testing B5.4 instructor assignments and isolation...');
  const studentAssignRes = await instActions.assignInstructorToDepartment(studentA.id, csDept.id);
  const inactiveAssignRes = await instActions.assignInstructorToDepartment(
    instInactive.id,
    csDept.id
  );
  assert(
    Boolean(studentAssignRes.error && /not an authorized faculty/i.test(studentAssignRes.error)) &&
      Boolean(inactiveAssignRes.error && /inactive/i.test(inactiveAssignRes.error)),
    'assignInstructorToDepartment rejects students and inactive/suspended accounts'
  );

  const assignInstARes = await instActions.assignInstructorToDepartment(instA.id, csDept.id);
  const dupAssignRes = await instActions.assignInstructorToDepartment(instA.id, csDept.id);
  const assignInstBRes = await instActions.assignInstructorToDepartment(instB.id, eeDept.id);
  assert(
    assignInstARes.success === true &&
      Boolean(dupAssignRes.error && /already assigned/i.test(dupAssignRes.error)) &&
      assignInstBRes.success === true,
    'assignInstructorToDepartment assigns faculty and rejects duplicate pairings'
  );

  // Verify /admin/instructors renders assignments
  const adminInstPageRes = await fetch(`${BASE_URL}/admin/instructors`, {
    headers: { Cookie: admin.cookie },
    redirect: 'manual',
  });
  const adminInstHtml = await adminInstPageRes.text();
  assert(
    adminInstPageRes.status === 200 &&
      adminInstHtml.includes(instA.email) &&
      adminInstHtml.includes(csCode),
    'GET /admin/instructors displays MySQL instructor assignments'
  );

  // Instructor A visibility & spoofing protection (with URL query manipulation)
  const [instDashRes, instDeptsRes] = await Promise.all([
    fetch(`${BASE_URL}/instructor?instructorId=${instB.id}&departmentId=${eeDept.id}`, {
      headers: { Cookie: instA.cookie },
      redirect: 'manual',
    }),
    fetch(`${BASE_URL}/instructor/departments?instructorId=${instB.id}&departmentId=${eeDept.id}`, {
      headers: { Cookie: instA.cookie },
      redirect: 'manual',
    }),
  ]);
  const instDashHtml = await instDashRes.text();
  const instDeptsHtml = await instDeptsRes.text();

  assert(
    instDashRes.status === 200 &&
      instDashHtml.includes(csCode) &&
      !instDashHtml.includes(eeCode) &&
      instDeptsRes.status === 200 &&
      instDeptsHtml.includes(`CS Algorithms Updated ${runTag}`) &&
      !instDeptsHtml.includes(`EE Electromagnetics ${runTag}`) &&
      !instDeptsHtml.includes(eeCode),
    'Instructor dashboard & departments strictly isolate assigned departments/courses even with spoofed URL params'
  );

  // ── 6. B5.5 Student Isolation, Active Filtering, Profile Update & Public Home
  console.log('[phase5-academic] Testing B5.5 dashboards, student scoping, and public homepage...');
  currentRequestCookie = studentB.cookie;
  const setStudentBDeptRes = await authActions.updateStudentDepartment(eeDept.id);
  currentRequestCookie = studentA.cookie;
  const setStudentADeptRes = await authActions.updateStudentDepartment(csDept.id);
  assert(
    setStudentBDeptRes.success === true && setStudentADeptRes.success === true,
    'updateStudentDepartment assigns active departments cleanly'
  );

  const [studentDashRes, studentDeptsRes, studentProfileRes] = await Promise.all([
    fetch(`${BASE_URL}/student?studentId=${studentB.id}&departmentId=${eeDept.id}`, {
      headers: { Cookie: studentA.cookie },
      redirect: 'manual',
    }),
    fetch(`${BASE_URL}/student/departments`, {
      headers: { Cookie: studentA.cookie },
      redirect: 'manual',
    }),
    fetch(`${BASE_URL}/student/profile`, {
      headers: { Cookie: studentA.cookie },
      redirect: 'manual',
    }),
  ]);
  const studentDashHtml = await studentDashRes.text();
  const studentDeptsHtml = await studentDeptsRes.text();
  const studentProfileHtml = await studentProfileRes.text();

  assert(
    studentDashRes.status === 200 &&
      studentDashHtml.includes(`CS Algorithms Updated ${runTag}`) &&
      !studentDashHtml.includes(`Legacy CS Course ${runTag}`) &&
      !studentDashHtml.includes(`EE Electromagnetics ${runTag}`) &&
      !studentDashHtml.includes(studentB.email) &&
      !studentDashHtml.includes(studentB.name),
    'Student dashboard shows only own active department courses and never leaks other students or inactive courses'
  );

  assert(
    studentDeptsRes.status === 200 &&
      studentDeptsHtml.includes(csCode) &&
      studentDeptsHtml.includes(eeCode) &&
      !studentDeptsHtml.includes(inactCode) &&
      !studentDeptsHtml.includes(`Legacy CS Course ${runTag}`),
    'GET /student/departments shows only active departments and active courses'
  );

  // Test student profile update
  const updProfFd = new FormData();
  updProfFd.set('fullName', `Acad Student A Renamed ${runTag}`);
  updProfFd.set('departmentId', csDept.id);
  const updProfRes = await authActions.updateOwnProfile(null, updProfFd);
  const [[studentProfileAfter]] = await conn.query('SELECT full_name FROM `profiles` WHERE id = ?', [
    studentA.id,
  ]);
  assert(
    studentProfileRes.status === 200 &&
      studentProfileHtml.includes(csCode) &&
      updProfRes.success === true &&
      studentProfileAfter.full_name === `Acad Student A Renamed ${runTag}`,
    'GET /student/profile and updateOwnProfile work cleanly against MySQL'
  );

  // Public homepage checks (unauthenticated): active depts only, zero PII
  const homeRes = await fetch(`${BASE_URL}/`, { redirect: 'manual' });
  const homeHtml = await homeRes.text();
  assert(
    homeRes.status === 200 &&
      homeHtml.includes(csCode) &&
      homeHtml.includes(eeCode) &&
      !homeHtml.includes(inactCode) &&
      !homeHtml.includes(admin.email) &&
      !homeHtml.includes(studentA.email) &&
      !homeHtml.includes(studentB.name),
    'Public homepage shows active departments only and exposes zero user/profile PII'
  );

  // ── 7. B5.5 Admin Dashboard Metrics, Activity Redaction & 100-Log Limit ─────
  // Verify live admin dashboard metrics & sub-pages
  const [adminDashRes, adminDeptsPageRes, adminCoursesPageRes] = await Promise.all([
    fetch(`${BASE_URL}/admin`, { headers: { Cookie: admin.cookie }, redirect: 'manual' }),
    fetch(`${BASE_URL}/admin/departments`, {
      headers: { Cookie: admin.cookie },
      redirect: 'manual',
    }),
    fetch(`${BASE_URL}/admin/courses`, { headers: { Cookie: admin.cookie }, redirect: 'manual' }),
  ]);
  const adminDashHtml = await adminDashRes.text();
  const adminDeptsHtml = await adminDeptsPageRes.text();
  const adminCoursesHtml = await adminCoursesPageRes.text();

  const expectedStudents = Number(baselineCounts.students) + 2;
  const expectedInstructors = Number(baselineCounts.instructors) + 3;
  const expectedActiveDepts = Number(baselineCounts.activeDepts) + 2;

  assert(
    adminDashRes.status === 200 &&
      adminDashHtml.includes('Total Users') &&
      adminDashHtml.includes(`${expectedStudents} students, ${expectedInstructors} instructors`) &&
      adminDashHtml.includes(`${expectedActiveDepts} active departments`) &&
      adminDashHtml.includes(`Acad Instructor B ${runTag}`) &&
      adminDeptsPageRes.status === 200 &&
      adminDeptsHtml.includes(`Computer Science Updated ${runTag}`) &&
      adminDeptsHtml.includes(csCode) &&
      adminCoursesPageRes.status === 200 &&
      adminCoursesHtml.includes(eeOnlyCode),
    'Admin dashboard, /admin/departments, and /admin/courses render live MySQL metrics and records'
  );

  // Log a synthetic activity with sensitive keys to verify redaction + 100-row retrieval cap
  const leakedSecret = `SuperSecret-${runTag}`;
  await logAdminActivity({
    adminId: admin.id,
    adminEmail: admin.email,
    adminName: admin.name,
    actionType: 'user_update',
    entityType: 'user',
    entityId: admin.id,
    details: {
      note: `NewestAudit-${runTag}`,
      password: leakedSecret,
      apiKey: leakedSecret,
      nested: { secret: leakedSecret },
    },
  });

  // Insert 102 older synthetic audit logs so total exceeds 100 and verify limit(100)
  const oldestMarker = `OldestOverflowLog-${runTag}`;
  for (let i = 0; i < 102; i++) {
    const logId = randomUUID();
    createdLogIds.push(logId);
    const oldTs = new Date(Date.now() - (200 + i) * 60_000);
    await conn.query(
      `INSERT INTO \`admin_activity_logs\` (id, admin_id, admin_email, admin_name, action_type, entity_type, entity_id, details, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        logId,
        admin.id,
        admin.email,
        admin.name,
        'department_update',
        'department',
        csDept.id,
        JSON.stringify({ note: i === 101 ? oldestMarker : `FillerLog-${i}-${runTag}` }),
        oldTs,
      ]
    );
  }

  const activityRes = await fetch(`${BASE_URL}/admin/activity`, {
    headers: { Cookie: admin.cookie },
    redirect: 'manual',
  });
  const activityHtml = await activityRes.text();
  assert(
    activityRes.status === 200 &&
      activityHtml.includes(`NewestAudit-${runTag}`) &&
      !activityHtml.includes(leakedSecret) &&
      !activityHtml.includes(oldestMarker),
    'GET /admin/activity redacts sensitive fields and enforces latest-100 retrieval window'
  );

  // ── 8. Role Boundary HTTP Tests ─────────────────────────────────────────────
  const [stuOnAdmin, stuOnInst, instOnAdmin, instOnStu] = await Promise.all([
    fetch(`${BASE_URL}/admin`, { headers: { Cookie: studentA.cookie }, redirect: 'manual' }),
    fetch(`${BASE_URL}/instructor`, { headers: { Cookie: studentA.cookie }, redirect: 'manual' }),
    fetch(`${BASE_URL}/admin/instructors`, {
      headers: { Cookie: instA.cookie },
      redirect: 'manual',
    }),
    fetch(`${BASE_URL}/student`, { headers: { Cookie: instA.cookie }, redirect: 'manual' }),
  ]);
  assert(
    stuOnAdmin.status >= 300 &&
      (stuOnAdmin.headers.get('location') || '').includes('/student') &&
      stuOnInst.status >= 300 &&
      (stuOnInst.headers.get('location') || '').includes('/student') &&
      instOnAdmin.status >= 300 &&
      (instOnAdmin.headers.get('location') || '').includes('/instructor') &&
      instOnStu.status >= 300 &&
      (instOnStu.headers.get('location') || '').includes('/instructor'),
    'HTTP role guards enforce strict student and instructor route boundaries'
  );

  // ── 9. B5.3 Dependency-Protected Deletion (Courses, Instructors, Students, Exams)
  console.log('[phase5-academic] Testing dependency-protected deletion guards...');
  currentRequestCookie = admin.cookie;

  // Empty test dept for isolating each guard individually
  const guardDeptFd = new FormData();
  guardDeptFd.set('name', `Guard Dept ${runTag}`);
  guardDeptFd.set('code', `GD${runTag.slice(0, 4).toUpperCase()}`);
  await deptActions.createDepartment(null, guardDeptFd);
  const [[guardDept]] = await conn.query('SELECT id FROM `departments` WHERE code = ?', [
    `GD${runTag.slice(0, 4).toUpperCase()}`,
  ]);
  if (guardDept?.id) createdDeptIds.push(guardDept.id);

  // Guard A: Department with an exam cannot be deleted (and course with exam cannot be deleted)
  const blockExamId = randomUUID();
  createdExamIds.push(blockExamId);
  await conn.query(
    `INSERT INTO \`exams\` (id, title, department_id, exam_type, course_id, exam_year, duration_minutes, created_by)
     VALUES (?,?,?,?,?,?,?,?)`,
    [
      blockExamId,
      `Blocking Exam ${runTag}`,
      csDept.id,
      'course_exam',
      csCoreCourse.id,
      2025,
      60,
      admin.id,
    ]
  );

  const delCourseBlocked = await courseActions.deleteCourse(csCoreCourse.id);
  assert(
    Boolean(delCourseBlocked.error && /examination\(s\)/i.test(delCourseBlocked.error)),
    'deleteCourse rejects deletion when referenced by an examination'
  );

  // Remove exam, now deleteCourse should succeed
  await conn.query('DELETE FROM `exams` WHERE id = ?', [blockExamId]);
  const delCourseOk = await courseActions.deleteCourse(csCoreCourse.id);
  const [[courseAfterDel]] = await conn.query('SELECT id FROM `courses` WHERE id = ?', [
    csCoreCourse.id,
  ]);
  assert(
    delCourseOk.success === true && !courseAfterDel,
    'deleteCourse succeeds once referencing examinations are removed'
  );

  // Department guards: (1) courses, (2) instructor assignments, (3) student profile, (4) exam
  // Guard 1: csDept still has csLegacyCourse
  const delDeptBlockedByCourse = await deptActions.deleteDepartment(csDept.id);
  // Remove csLegacyCourse -> Guard 2: instA assignment
  await courseActions.deleteCourse(csLegacyCourse.id);
  const delDeptBlockedByInst = await deptActions.deleteDepartment(csDept.id);
  // Remove instA assignment -> Guard 3: studentA profile
  const removeInstARes = await instActions.removeInstructorFromDepartment(instA.id, csDept.id);
  const delDeptBlockedByStudent = await deptActions.deleteDepartment(csDept.id);
  // Reassign studentA to eeDept -> Guard 4: exam on guardDept
  const examOnGuardDeptId = randomUUID();
  createdExamIds.push(examOnGuardDeptId);
  await conn.query(
    `INSERT INTO \`exams\` (id, title, department_id, exam_type, course_id, exam_year, duration_minutes, created_by)
     VALUES (?,?,?,?,?,?,?,?)`,
    [
      examOnGuardDeptId,
      `Dept Guard Exam ${runTag}`,
      guardDept.id,
      'exit_exam',
      null,
      2025,
      60,
      admin.id,
    ]
  );
  const delDeptBlockedByExam = await deptActions.deleteDepartment(guardDept.id);
  await conn.query('DELETE FROM `exams` WHERE id = ?', [examOnGuardDeptId]);
  const delGuardDeptOk = await deptActions.deleteDepartment(guardDept.id);

  assert(
    Boolean(delDeptBlockedByCourse.error && /course\(s\)/i.test(delDeptBlockedByCourse.error)) &&
      Boolean(delDeptBlockedByInst.error && /instructor\(s\)/i.test(delDeptBlockedByInst.error)) &&
      removeInstARes.success === true &&
      Boolean(delDeptBlockedByStudent.error && /student\(s\)/i.test(delDeptBlockedByStudent.error)) &&
      Boolean(delDeptBlockedByExam.error && /examination\(s\)/i.test(delDeptBlockedByExam.error)) &&
      delGuardDeptOk.success === true,
    'deleteDepartment blocks deletion when referenced by courses, instructors, students, or exams, and succeeds when unreferenced'
  );
} catch (err) {
  console.error('❌ Test runner error:', err instanceof Error ? err.stack || err.message : err);
  failed++;
} finally {
  if (conn) {
    for (const examId of createdExamIds) {
      await conn.query('DELETE FROM `exams` WHERE id = ?', [examId]).catch(() => {});
    }
    for (const logId of createdLogIds) {
      await conn.query('DELETE FROM `admin_activity_logs` WHERE id = ?', [logId]).catch(() => {});
    }
    for (const cid of createdCourseIds) {
      await conn.query('DELETE FROM `courses` WHERE id = ?', [cid]).catch(() => {});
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
    const [[{ instCnt }]] = await conn.query(
      'SELECT COUNT(*) AS instCnt FROM `instructor_departments`'
    );
    const [[{ logCnt }]] = await conn.query('SELECT COUNT(*) AS logCnt FROM `admin_activity_logs`');
    console.log(
      `\nCleanup in ${TARGET_DB} — remaining rows: user=${userCnt}, departments=${deptCnt}, courses=${courseCnt}, instructor_departments=${instCnt}, admin_activity_logs=${logCnt}`
    );
    await conn.end();
  }
  await mysqlPool.end().catch(() => {});
  serverProc.kill('SIGTERM');
  fs.rmSync(tmpBuildDir, { recursive: true, force: true });
}

console.log('\n════════════════════════════════════════════════════════════════');
console.log('  Phase B5.6 Integrated Academic & Dashboard Verification Results');
console.log('════════════════════════════════════════════════════════════════');
results.forEach((r) => console.log(r));
console.log(`\n  Total: ${passed + failed}  |  PASSED: ${passed}  |  FAILED: ${failed}`);
console.log('════════════════════════════════════════════════════════════════\n');

process.exit(failed > 0 ? 1 : 0);
