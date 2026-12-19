/**
 * Phase B8 — Lightweight Concurrent Load & Latency Benchmark
 *
 * Benchmarks realistic classroom concurrency (25 simultaneous authenticated students)
 * against `next start` + MySQL 8.4 (`exitexam_migration_test` only; never `exitexam_prep`):
 *  - Concurrent HTTP GET /student/exams (25 parallel)
 *  - Concurrent startExamAttempt (25 distinct students in parallel)
 *  - Concurrent saveStudentAnswer (5 waves x 25 simultaneous = 125 writes)
 *  - Concurrent submitExamAttempt (25 parallel) + HTTP GET /student/results/[attemptId] (25 parallel)
 *
 * Cleans up only synthetic test records created by this benchmark.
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

const PORT = 3103;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const TARGET_DB = 'exitexam_migration_test';
const CONCURRENCY = 25;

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

function summarizeLatencies(name, latenciesMs, errors) {
  const sorted = [...latenciesMs].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const avg = sorted.length ? (sum / sorted.length).toFixed(1) : '0';
  const p95Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
  const p95 = sorted.length ? sorted[p95Idx].toFixed(1) : '0';
  const max = sorted.length ? sorted[sorted.length - 1].toFixed(1) : '0';
  const min = sorted.length ? sorted[0].toFixed(1) : '0';
  console.log(
    `  • ${name.padEnd(36)} n=${String(sorted.length).padEnd(4)} errors=${errors}  min=${min}ms  avg=${avg}ms  p95=${p95}ms  max=${max}ms`
  );
}

// Compile needed actions to temp CJS
const tmpBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exitexam-b8-load-'));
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
        path.join(repoRoot, 'src/actions/exams.ts'),
        path.join(repoRoot, 'src/actions/questions.ts'),
        path.join(repoRoot, 'src/actions/attempts.ts'),
        path.join(repoRoot, 'src/lib/db/student-exams.ts'),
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
  console.error('❌ Load harness compile failed:', compileRes.stdout, compileRes.stderr);
  fs.rmSync(tmpBuildDir, { recursive: true, force: true });
  process.exit(1);
}

const require = createRequire(import.meta.url);
const Module = require('module');
const { AsyncLocalStorage } = require('async_hooks');
const cookieContext = new AsyncLocalStorage();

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
        const cookie = cookieContext.getStore();
        if (cookie) h.set('cookie', cookie);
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
let totalErrors = 0;

try {
  const ready = await waitForServer(30000);
  if (!ready) throw new Error('Next.js load server failed to start');

  conn = await createConnection({ uri: testDbUrl, connectTimeout: 30000, timezone: 'Z' });
  await conn.query("SET time_zone = '+00:00'");

  // Seed admin, department, 5-question published exam
  const seedUser = async (name, email, password, role = 'student', deptId = null) => {
    const seeded = await seedTestUser({
      conn,
      baseUrl: BASE_URL,
      name,
      email,
      password,
      role,
      departmentId: deptId,
      extractSessionCookie,
    });
    createdUserIds.push(seeded.id);
    return { id: seeded.id, cookie: seeded.cookie };
  };

  const admin = await seedUser(`Load Admin ${runTag}`, `b8l-admin-${runTag}@example.com`, 'AdminPass123!', 'admin');

  const deptId = await cookieContext.run(admin.cookie, async () => {
    const fd = new FormData();
    fd.set('name', `B8 Load Dept ${runTag}`);
    fd.set('code', `B8L${runTag.slice(0, 4).toUpperCase()}`);
    await deptActions.createDepartment(null, fd);
    const [[row]] = await conn.query('SELECT id FROM `departments` WHERE code = ?', [
      `B8L${runTag.slice(0, 4).toUpperCase()}`,
    ]);
    return row.id;
  });
  createdDeptIds.push(deptId);

  const examId = await cookieContext.run(admin.cookie, async () => {
    const fd = new FormData();
    fd.set('title', `B8 Load Exam ${runTag}`);
    fd.set('departmentId', deptId);
    fd.set('examType', 'exit_exam');
    fd.set('examYear', '2026');
    fd.set('durationMinutes', '30');
    fd.set('maxAttempts', '1');
    fd.set('passingScore', '60');
    const res = await examActions.createExam(null, fd);
    createdExamIds.push(res.examId);
    for (let i = 1; i <= 5; i++) {
      await questionActions.createQuestion(res.examId, {
        questionText: `Load Question #${i} (${runTag})`,
        points: 2,
        options: ['A', 'B', 'C', 'D'].map((k) => ({
          optionKey: k,
          optionText: `Opt ${k}`,
          isCorrect: k === 'B',
        })),
      });
    }
    await examActions.publishExam(res.examId);
    return res.examId;
  });

  // Fetch question & correct option IDs
  const [qRows] = await conn.query(
    'SELECT q.id AS qid, o.id AS oid FROM `questions` q JOIN `question_options` o ON o.question_id = q.id WHERE q.exam_id = ? AND o.option_key = "B" ORDER BY q.question_order',
    [examId]
  );

  // Seed 25 concurrent-test students (batches respecting Better Auth 10s sign-up rate limit)
  console.log(`[phase8-load] Seeding ${CONCURRENCY} test student accounts...`);
  const students = [];
  for (let i = 0; i < CONCURRENCY; i++) {
    if (i > 0 && i % 15 === 0) {
      await new Promise((r) => setTimeout(r, 10500));
    }
    const stu = await seedUser(
      `Load Stu ${i} ${runTag}`,
      `b8l-stu-${i}-${runTag}@example.com`,
      'StudentPass123!',
      'student',
      deptId
    );
    students.push(stu);
  }

  console.log(`\n════════════════════════════════════════════════════════════════`);
  console.log(`  Phase B8 Load Benchmark (${CONCURRENCY} Simultaneous Authenticated Students)`);
  console.log(`════════════════════════════════════════════════════════════════`);

  // Wave 1: Concurrent GET /student/exams SSR page
  const w1Lat = [];
  let w1Err = 0;
  await Promise.all(
    students.map(async (s) => {
      const t0 = performance.now();
      const res = await fetch(`${BASE_URL}/student/exams`, {
        headers: { Cookie: s.cookie },
        redirect: 'manual',
      });
      await res.text();
      w1Lat.push(performance.now() - t0);
      if (res.status !== 200) w1Err++;
    })
  );
  totalErrors += w1Err;
  summarizeLatencies('GET /student/exams (SSR)', w1Lat, w1Err);

  // Wave 2: Concurrent startExamAttempt (25 students -> 25 MySQL attempt tx)
  const w2Lat = [];
  let w2Err = 0;
  const w2ErrSamples = [];
  const attemptIds = [];
  await Promise.all(
    students.map(async (s) => {
      const t0 = performance.now();
      const res = await cookieContext.run(s.cookie, () => attemptActions.startExamAttempt(examId));
      w2Lat.push(performance.now() - t0);
      if (!res.success || !res.attemptId) {
        w2Err++;
        if (w2ErrSamples.length < 5) w2ErrSamples.push(res.error || JSON.stringify(res));
      } else {
        attemptIds.push({ student: s, attemptId: res.attemptId });
      }
    })
  );
  totalErrors += w2Err;
  summarizeLatencies('startExamAttempt (MySQL tx)', w2Lat, w2Err);
  if (w2ErrSamples.length > 0) {
    console.log('    w2 sample errors:', w2ErrSamples);
  }

  // Wave 3: 5 sequential question waves x 25 concurrent saves (125 writes)
  const w3Lat = [];
  let w3Err = 0;
  for (const q of qRows) {
    await Promise.all(
      attemptIds.map(async ({ student, attemptId }) => {
        const t0 = performance.now();
        const res = await cookieContext.run(student.cookie, () =>
          attemptActions.saveStudentAnswer(attemptId, q.qid, q.oid)
        );
        w3Lat.push(performance.now() - t0);
        if (!res.success) w3Err++;
      })
    );
  }
  totalErrors += w3Err;
  summarizeLatencies('saveStudentAnswer (125 upserts)', w3Lat, w3Err);

  // Wave 4: 25 concurrent submitExamAttempt
  const w4Lat = [];
  let w4Err = 0;
  await Promise.all(
    attemptIds.map(async ({ student, attemptId }) => {
      const t0 = performance.now();
      const res = await cookieContext.run(student.cookie, () =>
        attemptActions.submitExamAttempt(attemptId)
      );
      w4Lat.push(performance.now() - t0);
      if (!res.success || res.attempt?.percentage !== 100) w4Err++;
    })
  );
  totalErrors += w4Err;
  summarizeLatencies('submitExamAttempt (tx + score)', w4Lat, w4Err);

  // Wave 5: 25 concurrent GET /student/results/[attemptId]
  const w5Lat = [];
  let w5Err = 0;
  await Promise.all(
    attemptIds.map(async ({ student, attemptId }) => {
      const t0 = performance.now();
      const res = await fetch(`${BASE_URL}/student/results/${attemptId}`, {
        headers: { Cookie: student.cookie },
        redirect: 'manual',
      });
      await res.text();
      w5Lat.push(performance.now() - t0);
      if (res.status !== 200) w5Err++;
    })
  );
  totalErrors += w5Err;
  summarizeLatencies('GET /student/results/[attemptId]', w5Lat, w5Err);

  const memMb = (process.memoryUsage().rss / (1024 * 1024)).toFixed(1);
  console.log(`\n  Runner RSS Memory: ${memMb} MB  |  Total Errors: ${totalErrors}`);
  console.log(`════════════════════════════════════════════════════════════════\n`);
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
    const [[{ attCnt }]] = await conn.query('SELECT COUNT(*) AS attCnt FROM `exam_attempts`');
    console.log(`Cleanup in ${TARGET_DB} — remaining rows: user=${userCnt}, exam_attempts=${attCnt}`);
    await conn.end();
  }
  await mysqlPool.end().catch(() => {});
  serverProc.kill('SIGTERM');
  fs.rmSync(tmpBuildDir, { recursive: true, force: true });
}

process.exit(totalErrors > 0 ? 1 : 0);
