/**
 * Phase 14 — Institutional UI, Day/Night Theme, Responsive & Accessibility Verification
 *
 * Strictly executes against `exitexam_migration_test` (never touches `exitexam_prep`).
 * Preserves existing fixtures/accounts and cleans up ONLY synthetic Phase 14 test rows.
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

const tmpBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exitexam-p14-'));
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
let conn = null;
const createdUserIds = [];
const createdDeptIds = [];
const createdExamIds = [];

try {
  // 1. CSS & shared design-system checks
  const globalsCss = fs.readFileSync(path.join(repoRoot, 'src/app/globals.css'), 'utf8');
  const brandMarkSrc = fs.readFileSync(path.join(repoRoot, 'src/components/ui/BrandMark.tsx'), 'utf8');
  assert(
    globalsCss.includes('.portal-dark') &&
      globalsCss.includes('.hero-surface') &&
      globalsCss.includes('.shadow-xs') &&
      globalsCss.includes('focus-visible') &&
      brandMarkSrc.includes('Exam Prep') &&
      brandMarkSrc.includes('oda-bultum-university-logo.png'),
    '1. Shared design system defines BrandMark, official logo, elevation utilities, focus-visible rings, and Night theme tokens'
  );

  conn = await createConnection(process.env.MYSQL_DATABASE_URL);
  const [[activeDbRow]] = await conn.query('SELECT DATABASE() AS db');
  assert(activeDbRow?.db === TARGET_DB, `2. Isolated DB active (${activeDbRow?.db})`);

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
  assert(ready, `3. Next.js production server started cleanly on ${BASE_URL}`);

  // 4. Public homepage & auth routes branding + Day/Night toggle + zero PII
  const [homeHtml, loginHtml, registerHtml, resetHtml] = await Promise.all([
    fetch(`${BASE_URL}/`).then((r) => r.text()),
    fetch(`${BASE_URL}/login`).then((r) => r.text()),
    fetch(`${BASE_URL}/register`).then((r) => r.text()),
    fetch(`${BASE_URL}/reset-password`).then((r) => r.text()),
  ]);
  assert(
    homeHtml.includes('Exam Prep') &&
      homeHtml.includes('oda-bultum-university-logo.png') &&
      homeHtml.includes('Switch to Dark Night Theme') &&
      loginHtml.includes('Switch to Dark Night Theme') &&
      registerHtml.includes('1. Account Details') &&
      registerHtml.includes('2. Recovery Code') &&
      !registerHtml.includes('Email Delivery Not Configured') &&
      resetHtml.includes('Recover Account with Recovery Code'),
    '4. Public and auth pages share Exam Prep branding, Day/Night toggle, and registration step indicator'
  );

  // Seed isolated Admin, Instructor, Student
  const tag = Date.now();
  const pw = `P14Test!${tag}`;
  const admin = await seedTestUser({
    conn,
    baseUrl: BASE_URL,
    name: `P14 Admin ${tag}`,
    email: `p14-admin-${tag}@test.local`,
    password: pw,
    role: 'admin',
    extractSessionCookie,
  });
  const inst = await seedTestUser({
    conn,
    baseUrl: BASE_URL,
    name: `P14 Inst ${tag}`,
    email: `p14-inst-${tag}@test.local`,
    password: pw,
    role: 'instructor',
    extractSessionCookie,
  });
  createdUserIds.push(admin.id, inst.id);

  currentRequestCookie = admin.cookie;
  const deptCode = `P14D${String(tag).slice(-4)}`;
  const deptFd = new FormData();
  deptFd.set('name', `P14 Dept ${tag}`);
  deptFd.set('code', deptCode);
  await deptActions.createDepartment(null, deptFd);
  const [[deptRow]] = await conn.query('SELECT id FROM departments WHERE code = ? LIMIT 1', [deptCode]);
  createdDeptIds.push(deptRow.id);

  const courseFd = new FormData();
  courseFd.set('code', `P14C${String(tag).slice(-3)}`);
  courseFd.set('title', `P14 Algorithms ${tag}`);
  courseFd.set('departmentId', deptRow.id);
  await courseActions.createCourse(null, courseFd);
  await instActions.assignInstructorToDepartment(inst.id, deptRow.id);

  const examFd = new FormData();
  examFd.set('title', `P14 Standardized Exam ${tag}`);
  examFd.set('departmentId', deptRow.id);
  examFd.set('examType', 'exit_exam');
  examFd.set('examYear', '2026');
  examFd.set('durationMinutes', '25');
  examFd.set('passingScore', '50');
  examFd.set('maxAttempts', '2');
  await examActions.createExam(null, examFd);
  const [[examRow]] = await conn.query('SELECT id FROM exams WHERE title = ? LIMIT 1', [
    `P14 Standardized Exam ${tag}`,
  ]);
  createdExamIds.push(examRow.id);

  const secretOptionText = `SecretOptionMarker-${tag}`;
  await questionActions.createQuestion(examRow.id, {
    questionText: `P14 Question Prompt ${tag}?`,
    points: 1,
    explanation: `SecretExplanation-${tag}`,
    options: [
      { optionKey: 'A', optionText: secretOptionText, isCorrect: true },
      { optionKey: 'B', optionText: 'Option Beta', isCorrect: false },
      { optionKey: 'C', optionText: 'Option Gamma', isCorrect: false },
      { optionKey: 'D', optionText: 'Option Delta', isCorrect: false },
    ],
  });
  await examActions.publishExam(examRow.id);

  const student = await seedTestUser({
    conn,
    baseUrl: BASE_URL,
    name: `P14 Student ${tag}`,
    email: `p14-stu-${tag}@test.local`,
    password: pw,
    role: 'student',
    departmentId: deptRow.id,
    extractSessionCookie,
  });
  createdUserIds.push(student.id);

  // 5. Role dashboards
  const [adminHtml, instHtml, stuHtml] = await Promise.all([
    fetch(`${BASE_URL}/admin`, { headers: { Cookie: admin.cookie } }).then((r) => r.text()),
    fetch(`${BASE_URL}/instructor`, { headers: { Cookie: inst.cookie } }).then((r) => r.text()),
    fetch(`${BASE_URL}/student`, { headers: { Cookie: student.cookie } }).then((r) => r.text()),
  ]);
  assert(
    adminHtml.includes('Examinations &amp; Question Banks') &&
      adminHtml.includes('Integrity Review &amp; Retakes') &&
      adminHtml.includes('My Admin Profile &amp; Security') &&
      instHtml.includes('Department Exams') &&
      instHtml.includes('Student Attempts') &&
      instHtml.includes('Faculty Profile') &&
      stuHtml.includes('Published Exams') &&
      stuHtml.includes('Attempts Logged') &&
      stuHtml.includes('Best Score'),
    '5. Admin, Instructor, and Student dashboards render upgraded metrics, navigation, and portal links'
  );

  // 6. Student examination discovery, instructions, exam room, and results
  const [examsListHtml, instructionsHtml] = await Promise.all([
    fetch(`${BASE_URL}/student/exams`, { headers: { Cookie: student.cookie } }).then((r) => r.text()),
    fetch(`${BASE_URL}/student/exams/${examRow.id}`, { headers: { Cookie: student.cookie } }).then((r) =>
      r.text()
    ),
  ]);
  currentRequestCookie = student.cookie;
  const startRes = await attemptActions.startExamAttempt(examRow.id);
  const takeHtml = await fetch(`${BASE_URL}/student/exams/${examRow.id}/take`, {
    headers: { Cookie: student.cookie },
  }).then((r) => r.text());
  const takeNormHtml = takeHtml.replace(/<!--\s*-->/g, '');

  assert(
    examsListHtml.includes(`P14 Standardized Exam ${tag}`) &&
      instructionsHtml.includes(`P14 Standardized Exam ${tag}`) &&
      Boolean(startRes.attemptId) &&
      takeNormHtml.includes(`P14 Question Prompt ${tag}?`) &&
      takeNormHtml.includes('Progress: 0/1 answered (0%)') &&
      takeNormHtml.includes('Quick Jump (1 Questions)') &&
      takeNormHtml.includes('Flag for Review') &&
      takeNormHtml.includes('Switch to Dark Night Theme') &&
      !takeNormHtml.includes(`SecretExplanation-${tag}`),
    '6. Exam discovery, instructions, and Exam Room render progress strip, mobile quick-jump, and protect grading explanations'
  );

  // Submit & check results page
  const submitRes = await attemptActions.submitExamAttempt(startRes.attemptId);
  const resultHtml = await fetch(`${BASE_URL}/student/results/${startRes.attemptId}`, {
    headers: { Cookie: student.cookie },
  }).then((r) => r.text());
  assert(
    submitRes.success === true &&
      resultHtml.includes(`P14 Standardized Exam ${tag}`) &&
      resultHtml.includes('Attempt Summary'),
    '7. Attempt submission and styled result report render accurately after UI upgrades'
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
  if (serverProc && !serverProc.killed) serverProc.kill();
  fs.rmSync(tmpBuildDir, { recursive: true, force: true });
}

console.log('\n=== Phase 14 Institutional UI & Theme Verification ===');
results.forEach((line) => console.log(line));
console.log(`\nSummary: ${passed} passed, ${failed} failed (total ${passed + failed})`);
process.exit(failed > 0 ? 1 : 0);
