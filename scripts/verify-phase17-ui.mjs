/**
 * Phase 17 — Premium Academic Branding (Blue-White-Slate) & Complete UI Redesign Verification
 *
 * Strictly executes against `exitexam_migration_test` (never touches `exitexam_prep`).
 * Preserves existing fixtures/accounts and cleans up ONLY synthetic Phase 17 test rows.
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

const PORT = 3112;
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
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

const tmpBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exitexam-p17-'));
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
        path.join(repoRoot, 'src/actions/departments.ts'),
        path.join(repoRoot, 'src/actions/courses.ts'),
        path.join(repoRoot, 'src/actions/instructors.ts'),
        path.join(repoRoot, 'src/actions/exams.ts'),
        path.join(repoRoot, 'src/actions/questions.ts'),
        path.join(repoRoot, 'src/actions/attempts.ts'),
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
const deptActions = require(path.join(tmpBuildDir, 'actions/departments'));
const courseActions = require(path.join(tmpBuildDir, 'actions/courses'));
const instActions = require(path.join(tmpBuildDir, 'actions/instructors'));
const examActions = require(path.join(tmpBuildDir, 'actions/exams'));
const questionActions = require(path.join(tmpBuildDir, 'actions/questions'));
const attemptActions = require(path.join(tmpBuildDir, 'actions/attempts'));

let serverProc = null;
let serverOutput = '';
let conn = null;
const createdUserIds = [];
const createdDeptIds = [];
const createdExamIds = [];

try {
  // 1. Design tokens & Tailwind Blue-White-Slate configuration
  const globalsCss = fs.readFileSync(path.join(repoRoot, 'src/app/globals.css'), 'utf8');
  const tailwindCfg = fs.readFileSync(path.join(repoRoot, 'tailwind.config.ts'), 'utf8');
  assert(
    globalsCss.includes('--academic-primary: #1d4ed8') &&
      globalsCss.includes('--academic-navy: #142b4d') &&
      globalsCss.includes('.portal-dark') &&
      globalsCss.includes('prefers-reduced-motion: reduce') &&
      tailwindCfg.includes('#1d4ed8') &&
      tailwindCfg.includes('#142b4d'),
    '1. Centralized Blue-White-Slate design tokens, Night theme, and reduced-motion rules exist'
  );

  // 2. Original Blue-White SVG BrandMark & standardized core components
  const brandMarkSrc = fs.readFileSync(path.join(repoRoot, 'src/components/ui/BrandMark.tsx'), 'utf8');
  const buttonSrc = fs.readFileSync(path.join(repoRoot, 'src/components/ui/Button.tsx'), 'utf8');
  const sidebarSrc = fs.readFileSync(path.join(repoRoot, 'src/components/layout/Sidebar.tsx'), 'utf8');
  const loginSrc = fs.readFileSync(path.join(repoRoot, 'src/app/(auth)/login/LoginForm.tsx'), 'utf8');
  assert(
    brandMarkSrc.includes('oda-bultum-university-logo.png') &&
      brandMarkSrc.includes('Exam Prep') &&
      brandMarkSrc.includes('#142B4D') &&
      !brandMarkSrc.includes('GraduationCap') &&
      buttonSrc.includes('#1D4ED8') &&
      !buttonSrc.includes('emerald-') &&
      sidebarSrc.includes('text-[#1D4ED8]') &&
      !sidebarSrc.includes('emerald-') &&
      loginSrc.includes('text-[#1D4ED8]') &&
      !loginSrc.includes('emerald-'),
    '2. BrandMark uses official Oda Bultum University logo and primary UI controls replace legacy emerald with academic blue'
  );

  // 3. Isolated database check
  conn = await createConnection(process.env.MYSQL_DATABASE_URL);
  const [[activeDbRow]] = await conn.query('SELECT DATABASE() AS db');
  assert(activeDbRow?.db === TARGET_DB, `3. Isolated database active (${activeDbRow?.db})`);

  // 4. Production server launch against exitexam_migration_test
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
  serverProc.stdout.on('data', (chunk) => {
    serverOutput = (serverOutput + chunk.toString()).slice(-20000);
  });
  serverProc.stderr.on('data', (chunk) => {
    serverOutput = (serverOutput + chunk.toString()).slice(-20000);
  });

  const ready = await waitForServer();
  assert(ready, `4. Production server started cleanly on ${BASE_URL}`);

  // 5. Public & Auth SSR rendering with SVG BrandMark and no emerald branding regressions
  const [homeRes, loginRes, regRes, resetRes] = await Promise.all([
    fetch(`${BASE_URL}/`),
    fetch(`${BASE_URL}/login`),
    fetch(`${BASE_URL}/register`),
    fetch(`${BASE_URL}/reset-password`),
  ]);
  const [homeHtml, loginHtml, regHtml, resetHtml] = await Promise.all([
    homeRes.text(),
    loginRes.text(),
    regRes.text(),
    resetRes.text(),
  ]);
  assert(
    homeRes.status === 200 &&
      loginRes.status === 200 &&
      regRes.status === 200 &&
      resetRes.status === 200 &&
      homeHtml.includes('Exam Prep') &&
      homeHtml.includes('oda-bultum-university-logo.png') &&
      loginHtml.includes('Sign in to your account') &&
      regHtml.includes('1. Account Details') &&
      regHtml.includes('2. Recovery Code') &&
      resetHtml.includes('Recover Account with Recovery Code'),
    '5. Public landing and authentication routes render HTTP 200 with official logo BrandMark and recovery-code UX'
  );

  // 6. Seed ephemeral Admin, Instructor, Student
  const tag = Date.now();
  const pw = `P17Test!${tag}`;
  const admin = await seedTestUser({
    conn,
    baseUrl: BASE_URL,
    name: `P17 Admin ${tag}`,
    email: `p17-admin-${tag}@test.local`,
    password: pw,
    role: 'admin',
    extractSessionCookie,
    onCreated: (id) => createdUserIds.push(id),
  });
  const inst = await seedTestUser({
    conn,
    baseUrl: BASE_URL,
    name: `P17 Inst ${tag}`,
    email: `p17-inst-${tag}@test.local`,
    password: pw,
    role: 'instructor',
    extractSessionCookie,
    onCreated: (id) => createdUserIds.push(id),
  });

  currentRequestCookie = admin.cookie;
  const deptCode = `P17D${String(tag).slice(-4)}`;
  const deptFd = new FormData();
  deptFd.set('name', `P17 Dept ${tag}`);
  deptFd.set('code', deptCode);
  await deptActions.createDepartment(null, deptFd);
  const [[deptRow]] = await conn.query('SELECT id FROM departments WHERE code = ? LIMIT 1', [deptCode]);
  createdDeptIds.push(deptRow.id);

  const courseFd = new FormData();
  courseFd.set('code', `P17C${String(tag).slice(-3)}`);
  courseFd.set('title', `P17 Distributed Systems ${tag}`);
  courseFd.set('departmentId', deptRow.id);
  await courseActions.createCourse(null, courseFd);
  await instActions.assignInstructorToDepartment(inst.id, deptRow.id);

  const examFd = new FormData();
  examFd.set('title', `P17 Academic Exam ${tag}`);
  examFd.set('departmentId', deptRow.id);
  examFd.set('examType', 'exit_exam');
  examFd.set('examYear', '2026');
  examFd.set('durationMinutes', '20');
  examFd.set('passingScore', '50');
  examFd.set('maxAttempts', '2');
  await examActions.createExam(null, examFd);
  const [[examRow]] = await conn.query('SELECT id FROM exams WHERE title = ? LIMIT 1', [
    `P17 Academic Exam ${tag}`,
  ]);
  createdExamIds.push(examRow.id);

  await questionActions.createQuestion(examRow.id, {
    questionText: `P17 Consensus Question ${tag}?`,
    points: 1,
    explanation: `P17SecretExplanation-${tag}`,
    options: [
      { optionKey: 'A', optionText: 'Paxos', isCorrect: true },
      { optionKey: 'B', optionText: 'Option B', isCorrect: false },
      { optionKey: 'C', optionText: 'Option C', isCorrect: false },
      { optionKey: 'D', optionText: 'Option D', isCorrect: false },
    ],
  });
  await examActions.publishExam(examRow.id);

  const student = await seedTestUser({
    conn,
    baseUrl: BASE_URL,
    name: `P17 Student ${tag}`,
    email: `p17-stu-${tag}@test.local`,
    password: pw,
    role: 'student',
    departmentId: deptRow.id,
    extractSessionCookie,
    onCreated: (id) => createdUserIds.push(id),
  });

  // 7. Authenticated portal SSR smoke checks across Admin, Instructor, and Student pages
  const portalUrls = [
    ['/admin', admin.cookie],
    ['/admin/users', admin.cookie],
    ['/admin/departments', admin.cookie],
    ['/admin/courses', admin.cookie],
    ['/admin/instructors', admin.cookie],
    ['/admin/exams', admin.cookie],
    ['/admin/integrity', admin.cookie],
    ['/admin/messages', admin.cookie],
    ['/admin/activity', admin.cookie],
    ['/admin/profile', admin.cookie],
    ['/instructor', inst.cookie],
    ['/instructor/exams', inst.cookie],
    ['/instructor/departments', inst.cookie],
    ['/instructor/integrity', inst.cookie],
    ['/instructor/messages', inst.cookie],
    ['/instructor/profile', inst.cookie],
    ['/student', student.cookie],
    ['/student/exams', student.cookie],
    [`/student/exams/${examRow.id}`, student.cookie],
    ['/student/departments', student.cookie],
    ['/student/results', student.cookie],
    ['/student/messages', student.cookie],
    ['/student/profile', student.cookie],
  ];

  const portalResponses = await Promise.all(
    portalUrls.map(([url, cookie]) =>
      fetch(`${BASE_URL}${url}`, { headers: { Cookie: cookie }, redirect: 'manual' }).then(
        async (res) => ({ url, status: res.status, html: await res.text() })
      )
    )
  );
  const allPortalsOk = portalResponses.every(
    (r) => r.status === 200 && r.html.includes('Exam Prep') && !r.html.includes('Application error')
  );
  assert(
    allPortalsOk,
    '7. All 23 Admin, Instructor, and Student portal routes render HTTP 200 with Exam Prep branding',
    portalResponses.filter((r) => r.status !== 200).map((r) => `${r.url}:${r.status}`).join(', ')
  );

  // 8. Distraction-free Exam Room & Result report checks
  currentRequestCookie = student.cookie;
  const startRes = await attemptActions.startExamAttempt(examRow.id);
  const takeRes = await fetch(`${BASE_URL}/student/exams/${examRow.id}/take`, {
    headers: { Cookie: student.cookie },
    redirect: 'manual',
  });
  const takeHtml = (await takeRes.text()).replace(/<!--\s*-->/g, '');
  const submitRes = await attemptActions.submitExamAttempt(startRes.attemptId);
  const resultRes = await fetch(`${BASE_URL}/student/results/${startRes.attemptId}`, {
    headers: { Cookie: student.cookie },
    redirect: 'manual',
  });
  const resultHtml = await resultRes.text();

  assert(
    takeRes.status === 200 &&
      Boolean(startRes.attemptId) &&
      takeHtml.includes(`P17 Consensus Question ${tag}?`) &&
      !takeHtml.includes('Monitored (0/3)') &&
      !takeHtml.includes('Termination Threshold') &&
      !takeHtml.includes(`P17SecretExplanation-${tag}`) &&
      submitRes.success === true &&
      resultRes.status === 200 &&
      resultHtml.includes('Attempt Summary'),
    '8. Exam Room preserves clean distraction-free controls, answer-key protection, and result summary'
  );

  // 9. RBAC protection preserved after UI redesign
  const [unauthAdmin, studentAdmin, studentInst] = await Promise.all([
    fetch(`${BASE_URL}/admin`, { redirect: 'manual' }),
    fetch(`${BASE_URL}/admin`, { headers: { Cookie: student.cookie }, redirect: 'manual' }),
    fetch(`${BASE_URL}/instructor`, { headers: { Cookie: student.cookie }, redirect: 'manual' }),
  ]);
  assert(
    [302, 303, 307, 308].includes(unauthAdmin.status) &&
      [302, 303, 307, 308].includes(studentAdmin.status) &&
      [302, 303, 307, 308].includes(studentInst.status),
    '9. RBAC route guards continue redirecting unauthenticated and unauthorized cross-role access'
  );
} finally {
  if (conn) {
    try {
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
  if (serverOutput.trim()) {
    console.error('\n========== TEMPORARY TEST SERVER LOG (LAST 20 KB) ==========');
    console.error(serverOutput);
  }
  if (serverProc && !serverProc.killed) serverProc.kill();
  fs.rmSync(tmpBuildDir, { recursive: true, force: true });
}

console.log('\n=== Phase 17 Premium Academic UI Verification ===');
results.forEach((line) => console.log(line));
console.log(`\nSummary: ${passed} passed, ${failed} failed (total ${passed + failed})`);
process.exit(failed > 0 ? 1 : 0);
