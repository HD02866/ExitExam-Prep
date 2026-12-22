/**
 * Phase 4 — Exam Room Typography & Readability Verification
 *
 * Verifies bold Times New Roman responsive typography across question text AND
 * all four answer option labels/texts (A, B, C, D) in both source CSS/TSX and
 * live rendered SSR HTML + compiled production CSS bundle.
 * Strictly executes against isolated test DB `exitexam_migration_test`.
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

const PORT = 3115;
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

function checkCssRuleBlock(cssText, className) {
  const escaped = className.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const cleaned = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const ruleRegex = new RegExp(`([^{}]*)\\{([^}]+)\\}`, 'g');
  const bodies = [];
  let match;
  while ((match = ruleRegex.exec(cleaned)) !== null) {
    const selectors = match[1].split(',').map((s) => s.trim());
    if (selectors.some((sel) => new RegExp(`^\\.${escaped}$`).test(sel))) {
      bodies.push(match[2]);
    }
  }
  return { found: bodies.length > 0, body: bodies.join(';') };
}

// 1. Source CSS & TSX contract checks
const globalsCss = fs.readFileSync('src/app/globals.css', 'utf8');
const runnerTsx = fs.readFileSync(
  'src/app/(exam-room)/student/exams/[id]/take/ExamRunnerClient.tsx',
  'utf8'
);

for (const cls of ['exam-question-text', 'exam-option-label', 'exam-option-text']) {
  const rule = checkCssRuleBlock(globalsCss, cls);
  const hasTimes = /Times New Roman/i.test(rule.body);
  const hasBold = /font-weight:\s*700/.test(rule.body);
  const hasClamp = /font-size:\s*clamp\(/.test(rule.body);
  const wraps =
    cls === 'exam-option-label' ||
    (/overflow-wrap:\s*anywhere/.test(rule.body) && /word-break:\s*break-word/.test(rule.body));
  assert(
    rule.found && hasTimes && hasBold && hasClamp && wraps,
    `Source CSS .${cls} defines bold (700) Times New Roman with responsive clamp() and safe wrapping`
  );
}

assert(
  runnerTsx.includes('exam-question-text') &&
    runnerTsx.includes('exam-option-label') &&
    runnerTsx.includes('exam-option-text') &&
    !runnerTsx.includes('font-mono text-sm font-bold flex items-center justify-center') &&
    !runnerTsx.includes('font-medium leading-relaxed pt-0.5'),
  'ExamRunnerClient applies typography classes to question text and all options without overriding font-mono or font-medium'
);

// 2. Live SSR + compiled CSS bundle verification against isolated DB
const tmpBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exitexam-p4-'));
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

async function run() {
  conn = await createConnection({ uri: process.env.MYSQL_DATABASE_URL });
  const [[dbRow]] = await conn.query('SELECT DATABASE() AS db');
  if (dbRow.db !== TARGET_DB) {
    throw new Error(`ABORT: Refusing to run against ${dbRow.db}, expected ${TARGET_DB}`);
  }

  serverProc = spawn(
    process.execPath,
    ['./node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(PORT)],
    { env: { ...process.env, NODE_ENV: 'production' }, stdio: 'pipe' }
  );
  const up = await waitForServer();
  if (!up) throw new Error('Test server failed to start on port ' + PORT);

  const pw = 'Phase4Typo!2026';
  const admin = await seedTestUser({
    conn,
    baseUrl: BASE_URL,
    name: 'P4 Admin',
    email: `p4-admin-${runTag}@example.com`,
    password: pw,
    role: 'admin',
    extractSessionCookie,
    onCreated: (id) => createdUserIds.push(id),
  });
  const stu = await seedTestUser({
    conn,
    baseUrl: BASE_URL,
    name: 'P4 Student',
    email: `p4-stu-${runTag}@example.com`,
    password: pw,
    role: 'student',
    extractSessionCookie,
    onCreated: (id) => createdUserIds.push(id),
  });

  currentRequestCookie = admin.cookie;
  const deptFd = new FormData();
  deptFd.set('name', `P4 Dept ${runTag}`);
  deptFd.set('code', `P4T${runTag.slice(0, 4)}`);
  await deptActions.createDepartment(null, deptFd);
  const [[deptRow]] = await conn.query('SELECT id FROM departments WHERE code = ? LIMIT 1', [
    `P4T${runTag.slice(0, 4)}`.toUpperCase(),
  ]);
  createdDeptIds.push(deptRow.id);
  await conn.query('UPDATE profiles SET department_id = ? WHERE id = ?', [deptRow.id, stu.id]);

  const examFd = new FormData();
  examFd.set('title', `P4 Typography Exam ${runTag}`);
  examFd.set('departmentId', deptRow.id);
  examFd.set('examType', 'exit_exam');
  examFd.set('examYear', '2026');
  examFd.set('durationMinutes', '20');
  examFd.set('maxAttempts', '1');
  examFd.set('passingScore', '50');
  const cr = await examActions.createExam(null, examFd);
  const examId = cr.examId;
  createdExamIds.push(examId);

  const longToken = 'SUPERLONGUNBROKENTOKEN_'.repeat(6);
  const explanationSecret = `P4_SECRET_EXPL_${runTag}`;
  await questionActions.createQuestion(examId, {
    questionText: `Phase 4 long wrapping question with token ${longToken} — verify bold Times New Roman rendering.`,
    points: 1,
    explanation: explanationSecret,
    options: [
      { optionKey: 'A', optionText: `Option A long text ${longToken}`, isCorrect: false },
      { optionKey: 'B', optionText: 'Option B concise text', isCorrect: true },
      { optionKey: 'C', optionText: 'Option C second paragraph\nwith line break', isCorrect: false },
      { optionKey: 'D', optionText: 'Option D mathematical expression: O(n log n) <= c * n^2', isCorrect: false },
    ],
  });
  await examActions.publishExam(examId);

  currentRequestCookie = stu.cookie;
  const start = await attemptActions.startExamAttempt(examId);
  assert(start.success && start.attemptId, 'Student starts isolated typography test attempt');

  const takeRes = await fetch(`${BASE_URL}/student/exams/${examId}/take`, {
    headers: { Cookie: stu.cookie },
    redirect: 'manual',
  });
  const takeHtml = await takeRes.text();

  const qDivMatch = takeHtml.match(/<div[^>]*class="[^"]*exam-question-text[^"]*"[^>]*>([\s\S]*?)<\/div>/);
  const radioGroupMatch = takeHtml.match(/<div[^>]*role="radiogroup"[^>]*aria-label="Answer Options"[^>]*>([\s\S]*?)<\/div>/);
  const radioButtons = radioGroupMatch
    ? Array.from(radioGroupMatch[1].matchAll(/<button[^>]*role="radio"[^>]*>([\s\S]*?)<\/button>/g)).map((m) => m[1])
    : [];
  const optionKeysFound = radioButtons.map((btnHtml) => {
    const lm = btnHtml.match(/<span[^>]*class="[^"]*exam-option-label[^"]*"[^>]*>\s*([ABCD])\s*<\/span>/);
    const tm = btnHtml.match(/<span[^>]*class="[^"]*exam-option-text[^"]*"[^>]*>([\s\S]*?)<\/span>/);
    return lm && tm ? { key: lm[1], text: tm[1] } : null;
  });
  assert(
    takeRes.status === 200 &&
      Boolean(qDivMatch && qDivMatch[1].includes(longToken)) &&
      radioButtons.length === 4 &&
      optionKeysFound.every((o) => o !== null) &&
      optionKeysFound.map((o) => o.key).join(',') === 'A,B,C,D' &&
      optionKeysFound[0].text.includes(longToken) &&
      optionKeysFound[1].text.includes('Option B concise text') &&
      optionKeysFound[2].text.includes('Option C second paragraph') &&
      optionKeysFound[3].text.includes('Option D mathematical expression') &&
      !takeHtml.includes(explanationSecret) &&
      !takeHtml.includes('is_correct'),
    'Live SSR Exam Room wraps question text (with long token) in .exam-question-text and all 4 radio options (A-D) in .exam-option-label/.exam-option-text with zero answer leakage',
    `status=${takeRes.status}, radios=${radioButtons.length}, keys=${optionKeysFound.map((o) => o?.key ?? 'MISS').join(',')}`
  );

  // Verify compiled production CSS bundle served by Next.js contains the exact minified rules
  const cssLinks = Array.from(takeHtml.matchAll(/href="(\/_next\/static\/css\/[^"]+\.css)"/g)).map(
    (m) => m[1]
  );
  let combinedCss = '';
  for (const href of cssLinks) {
    const cssRes = await fetch(`${BASE_URL}${href}`);
    if (cssRes.status === 200) combinedCss += await cssRes.text();
  }
  const allBundled = ['exam-question-text', 'exam-option-label', 'exam-option-text'].every((cls) => {
    const r = checkCssRuleBlock(combinedCss, cls);
    return r.found && /Times New Roman/i.test(r.body) && /font-weight:\s*700/.test(r.body);
  });
  assert(
    cssLinks.length > 0 && allBundled,
    'Served production CSS bundle contains bold (700) Times New Roman rules for question text, option labels, and option texts'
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
        await conn.query(`DELETE FROM exam_attempts WHERE exam_id IN (${ph})`, createdExamIds);
        await conn.query(`DELETE FROM question_options WHERE question_id IN (SELECT id FROM questions WHERE exam_id IN (${ph}))`, createdExamIds);
        await conn.query(`DELETE FROM questions WHERE exam_id IN (${ph})`, createdExamIds);
        await conn.query(`DELETE FROM exams WHERE id IN (${ph})`, createdExamIds);
      }
      if (createdUserIds.length > 0) {
        const ph = createdUserIds.map(() => '?').join(',');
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

console.log('\n=== Phase 4 Exam Room Typography Verification ===');
for (const line of results) console.log(line);
console.log(`\nSummary: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
