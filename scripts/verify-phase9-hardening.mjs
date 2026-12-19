/**
 * Phase B9.2 — Targeted Exam/Question Attempt-Guard & LAN Origin Verification Suite
 *
 * Verifies against `exitexam_migration_test` only (never `exitexam_prep`):
 *  1. Zero-attempt exams permit createQuestion, reorderQuestions, and updateExam (timing/scoring).
 *  2. Once an attempt exists:
 *     - createQuestion is blocked.
 *     - reorderQuestions is blocked.
 *     - updateQuestion and deleteQuestion are blocked.
 *     - updateExam changing durationMinutes, maxAttempts, or passingScore is blocked.
 *     - updateExam preserving timing/scoring/structural fields (e.g. description edit) still works.
 *  3. Existing attempt submission & scoring continue to work cleanly.
 *  4. Better Auth trusts configured LAN origins (BETTER_AUTH_TRUSTED_ORIGINS) over HTTP without __Secure- prefix.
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

const PORT = 3104;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const LAN_TEST_ORIGIN = `http://10.140.8.22:${PORT}`;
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
process.env.BETTER_AUTH_TRUSTED_ORIGINS = `${BASE_URL},${LAN_TEST_ORIGIN}`;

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

const tmpBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exitexam-b9-hardening-'));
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
      BETTER_AUTH_TRUSTED_ORIGINS: `${BASE_URL},${LAN_TEST_ORIGIN}`,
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
  const ready = await waitForServer(30000);
  assert(ready, `Next.js production server started cleanly on port ${PORT}`);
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

  const admin = await seedUser(`B9 Admin ${runTag}`, `b9-admin-${runTag}@example.com`, 'AdminPass123!', 'admin');
  const student = await seedUser(`B9 Student ${runTag}`, `b9-stu-${runTag}@example.com`, 'StudentPass123!', 'student');

  // Verify Better Auth LAN origin trust vs untrusted origin rejection
  const lanLoginRes = await fetch(`${BASE_URL}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: LAN_TEST_ORIGIN },
    body: JSON.stringify({ email: student.email, password: student.password }),
  });
  const lanCookie = extractSessionCookie(lanLoginRes);
  assert(
    lanLoginRes.status === 200 && Boolean(lanCookie),
    'Better Auth accepts sign-in from configured HTTP LAN origin with non-__Secure- cookie'
  );

  const badOriginRes = await fetch(`${BASE_URL}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'http://evil-origin.example.com' },
    body: JSON.stringify({ email: student.email, password: student.password }),
  });
  assert(
    badOriginRes.status === 403,
    'Better Auth rejects sign-in from untrusted external Origin (403)'
  );

  // Admin seeds department + draft exam (0 attempts)
  currentRequestCookie = admin.cookie;
  const deptFd = new FormData();
  deptFd.set('name', `B9 Hardening Dept ${runTag}`);
  deptFd.set('code', `B9H${runTag.slice(0, 4).toUpperCase()}`);
  await deptActions.createDepartment(null, deptFd);
  const [[dept]] = await conn.query('SELECT id FROM `departments` WHERE code = ?', [
    `B9H${runTag.slice(0, 4).toUpperCase()}`,
  ]);
  createdDeptIds.push(dept.id);

  currentRequestCookie = student.cookie;
  await authActions.updateStudentDepartment(dept.id);

  currentRequestCookie = admin.cookie;
  const createExamFd = new FormData();
  createExamFd.set('title', `B9 Hardening Exam ${runTag}`);
  createExamFd.set('description', 'Initial description');
  createExamFd.set('departmentId', dept.id);
  createExamFd.set('examType', 'exit_exam');
  createExamFd.set('examYear', '2026');
  createExamFd.set('durationMinutes', '45');
  createExamFd.set('maxAttempts', '1');
  createExamFd.set('passingScore', '50');
  const examRes = await examActions.createExam(null, createExamFd);
  createdExamIds.push(examRes.examId);

  const q1 = await questionActions.createQuestion(examRes.examId, {
    questionText: `Question 1 (${runTag})`,
    points: 5,
    options: ['A', 'B', 'C', 'D'].map((k) => ({ optionKey: k, optionText: `Opt ${k}`, isCorrect: k === 'B' })),
  });
  const q2 = await questionActions.createQuestion(examRes.examId, {
    questionText: `Question 2 (${runTag})`,
    points: 5,
    options: ['A', 'B', 'C', 'D'].map((k) => ({ optionKey: k, optionText: `Opt ${k}`, isCorrect: k === 'C' })),
  });
  const preAttemptReorder = await questionActions.reorderQuestions(examRes.examId, [q2.questionId, q1.questionId]);

  const preAttemptUpdateFd = new FormData();
  preAttemptUpdateFd.set('title', `B9 Hardening Exam ${runTag}`);
  preAttemptUpdateFd.set('description', 'Updated pre-attempt settings');
  preAttemptUpdateFd.set('departmentId', dept.id);
  preAttemptUpdateFd.set('examType', 'exit_exam');
  preAttemptUpdateFd.set('examYear', '2026');
  preAttemptUpdateFd.set('durationMinutes', '60');
  preAttemptUpdateFd.set('maxAttempts', '2');
  preAttemptUpdateFd.set('passingScore', '60');
  const preAttemptUpdate = await examActions.updateExam(examRes.examId, null, preAttemptUpdateFd);
  const pubRes = await examActions.publishExam(examRes.examId);

  assert(
    q1.success && q2.success && preAttemptReorder.success && preAttemptUpdate.success && pubRes.success,
    'Zero-attempt exam supports createQuestion, reorderQuestions, updateExam (duration/attempts/passingScore), and publishExam'
  );

  // Student starts an attempt
  currentRequestCookie = student.cookie;
  const startRes = await attemptActions.startExamAttempt(examRes.examId);
  assert(startRes.success && Boolean(startRes.attemptId), 'Student started timed exam attempt cleanly');

  // Admin attempts mutations while attempt exists -> all restricted mutations must fail!
  currentRequestCookie = admin.cookie;
  const postCreateQ = await questionActions.createQuestion(examRes.examId, {
    questionText: `Forbidden Late Question (${runTag})`,
    points: 5,
    options: ['A', 'B', 'C', 'D'].map((k) => ({ optionKey: k, optionText: `Late ${k}`, isCorrect: k === 'A' })),
  });
  const postReorderQ = await questionActions.reorderQuestions(examRes.examId, [q1.questionId, q2.questionId]);
  const postUpdateQ = await questionActions.updateQuestion(q1.questionId, {
    questionText: `Edited Q1 (${runTag})`,
    points: 5,
    options: ['A', 'B', 'C', 'D'].map((k) => ({ optionKey: k, optionText: `Opt ${k}`, isCorrect: k === 'B' })),
  });
  const postDeleteQ = await questionActions.deleteQuestion(q1.questionId);

  assert(
    Boolean(postCreateQ.error && /already has student attempts/i.test(postCreateQ.error)) &&
      Boolean(postReorderQ.error && /already has student attempts/i.test(postReorderQ.error)) &&
      Boolean(postUpdateQ.error && /already has student attempts/i.test(postUpdateQ.error)) &&
      Boolean(postDeleteQ.error && /already has student attempts/i.test(postDeleteQ.error)),
    'createQuestion, reorderQuestions, updateQuestion, and deleteQuestion are blocked once student attempts exist'
  );

  const mkAttemptUpdateFd = (overrides = {}) => {
    const fd = new FormData();
    fd.set('title', overrides.title ?? `B9 Hardening Exam ${runTag}`);
    fd.set('description', overrides.description ?? 'Updated pre-attempt settings');
    fd.set('departmentId', overrides.departmentId ?? dept.id);
    fd.set('examType', overrides.examType ?? 'exit_exam');
    fd.set('examYear', '2026');
    fd.set('durationMinutes', String(overrides.durationMinutes ?? 60));
    fd.set('maxAttempts', String(overrides.maxAttempts ?? 2));
    fd.set('passingScore', String(overrides.passingScore ?? 60));
    return fd;
  };

  const chgDuration = await examActions.updateExam(examRes.examId, null, mkAttemptUpdateFd({ durationMinutes: 90 }));
  const chgMaxAttempts = await examActions.updateExam(examRes.examId, null, mkAttemptUpdateFd({ maxAttempts: 5 }));
  const chgPassingScore = await examActions.updateExam(examRes.examId, null, mkAttemptUpdateFd({ passingScore: 30 }));
  const benignEdit = await examActions.updateExam(
    examRes.examId,
    null,
    mkAttemptUpdateFd({ description: 'Clarified exam instructions without altering grading' })
  );

  assert(
    Boolean(chgDuration.error && /already has student attempts/i.test(chgDuration.error)) &&
      Boolean(chgMaxAttempts.error && /already has student attempts/i.test(chgMaxAttempts.error)) &&
      Boolean(chgPassingScore.error && /already has student attempts/i.test(chgPassingScore.error)) &&
      benignEdit.success === true,
    'updateExam blocks durationMinutes, maxAttempts, and passingScore changes after attempts exist while permitting harmless description edits'
  );

  // Student finishes attempt cleanly
  currentRequestCookie = student.cookie;
  const [[q1OptB]] = await conn.query(
    'SELECT id FROM `question_options` WHERE question_id = ? AND option_key = "B"',
    [q1.questionId]
  );
  const [[q2OptC]] = await conn.query(
    'SELECT id FROM `question_options` WHERE question_id = ? AND option_key = "C"',
    [q2.questionId]
  );
  await attemptActions.saveStudentAnswer(startRes.attemptId, q1.questionId, q1OptB.id);
  await attemptActions.saveStudentAnswer(startRes.attemptId, q2.questionId, q2OptC.id);
  const subRes = await attemptActions.submitExamAttempt(startRes.attemptId);

  assert(
    subRes.success === true && subRes.attempt?.percentage === 100 && subRes.attempt?.passed === true,
    'Active attempt completes and scores accurately after guard checks'
  );
} catch (err) {
  console.error('❌ Verification error:', err instanceof Error ? err.stack || err.message : err);
  failed++;
} finally {
  if (conn) {
    for (const examId of createdExamIds) {
      await conn.query('DELETE FROM `exam_attempts` WHERE exam_id = ?', [examId]).catch(() => {});
      await conn.query('DELETE FROM `admin_activity_logs` WHERE entity_id = ?', [examId]).catch(() => {});
      await conn.query('DELETE FROM `exams` WHERE id = ?', [examId]).catch(() => {});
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
    const [[{ examCnt }]] = await conn.query('SELECT COUNT(*) AS examCnt FROM `exams`');
    const [[{ attCnt }]] = await conn.query('SELECT COUNT(*) AS attCnt FROM `exam_attempts`');
    console.log(`\nCleanup in ${TARGET_DB} — remaining rows: user=${userCnt}, exams=${examCnt}, exam_attempts=${attCnt}`);
    await conn.end();
  }
  await mysqlPool.end().catch(() => {});
  serverProc.kill('SIGTERM');
  fs.rmSync(tmpBuildDir, { recursive: true, force: true });
}

console.log('\n════════════════════════════════════════════════════════════════');
console.log('  Phase B9.2 Hardening & LAN Origin Verification Results');
console.log('════════════════════════════════════════════════════════════════');
results.forEach((r) => console.log(r));
console.log(`\n  Total: ${passed + failed}  |  PASSED: ${passed}  |  FAILED: ${failed}`);
console.log('════════════════════════════════════════════════════════════════\n');

process.exit(failed > 0 ? 1 : 0);
