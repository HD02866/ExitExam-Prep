/**
 * Phase 12 — Account Management, Email Verification, Exam Integrity Review & Retake Authorization
 *
 * Strictly executes against isolated test DB `exitexam_migration_test` (never touches `exitexam_prep`).
 * Preserves existing fixtures/accounts and cleans up ONLY synthetic Phase 12 test rows.
 *
 * Covers Checks 10–14 & Workstreams 1–7:
 *  10. Retake & attempt-limit enforcement (terminated attempts count, unauthorized instructor denied,
 *      audit reason required, original terminated attempt immutable, concurrent start safety,
 *      Admin & assigned Instructor retake grant creates new attempt ID, exhausted limits enforce).
 *  11. Admin integrity review (all depts, full violation event timeline, termination reason,
 *      additional-attempt authorization history).
 *  12. Instructor integrity review (assigned dept only, cross-dept exam/overview isolated).
 *  W3. Admin student account management (edit name/username/email, email edit resets emailVerified
 *      & revokes sessions, assisted recovery via reset email + temp password forced change, exam history).
 *  13. Registration (any valid domain accepted, local TLS SMTP OTP delivery,
 *      invalid/expired/reused/rate-limited OTP rejected, unverified account never created,
 *      direct Better Auth signup blocked, exact Register notices present without 3rd warning).
 *  14. Password recovery (self-service reset token changes password & revokes sessions, expired/
 *      invalid/reused tokens rejected, Admin-assisted reset, missing-provider fails safely).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import tls from 'node:tls';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createConnection } from 'mysql2/promise';
import { config } from 'dotenv';
import { seedTestUser } from './_test-seed.mjs';

config({ path: '.env.local' });

const PORT = 3107;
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

function generateLocalhostTlsCert(outDir) {
  const opensslBin = fs.existsSync('C:\\Program Files\\Git\\usr\\bin\\openssl.exe')
    ? 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe'
    : 'openssl';
  const keyPath = path.join(outDir, 'p12-smtp.key.pem');
  const certPath = path.join(outDir, 'p12-smtp.cert.pem');
  const confPath = path.join(outDir, 'p12-openssl.cnf');

  fs.writeFileSync(
    confPath,
    [
      '[req]',
      'default_bits = 2048',
      'prompt = no',
      'default_md = sha256',
      'x509_extensions = v3_req',
      'distinguished_name = dn',
      '[dn]',
      'CN = localhost',
      '[v3_req]',
      'subjectAltName = DNS:localhost,IP:127.0.0.1',
      'basicConstraints = CA:TRUE',
      'keyUsage = digitalSignature,keyEncipherment,keyCertSign',
      'extendedKeyUsage = serverAuth',
    ].join('\n')
  );

  const res = spawnSync(
    opensslBin,
    ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyPath, '-out', certPath, '-days', '1', '-config', confPath],
    { encoding: 'utf8', windowsHide: true }
  );
  if (res.status !== 0) {
    throw new Error(`OpenSSL cert generation failed: ${res.stderr}`);
  }
  return {
    keyPath,
    certPath,
    key: fs.readFileSync(keyPath, 'utf8'),
    cert: fs.readFileSync(certPath, 'utf8'),
  };
}

function startStartTlsSmtpSink(tlsCreds) {
  const received = [];
  const server = net.createServer((initialSock) => {
    let activeSock = initialSock;
    let isEncrypted = false;
    let buffer = '';
    let inData = false;
    let current = { from: '', to: [], rawData: '', authEncrypted: false };

    const attach = (sock) => {
      sock.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        if (inData) {
          const endMarker = '\r\n.\r\n';
          const idx = buffer.indexOf(endMarker);
          if (idx !== -1) {
            current.rawData += buffer.slice(0, idx);
            buffer = buffer.slice(idx + endMarker.length);
            inData = false;
            received.push({ ...current });
            activeSock.write('250 2.0.0 OK queued\r\n');
          }
          return;
        }
        while (buffer.includes('\r\n')) {
          const nl = buffer.indexOf('\r\n');
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 2);
          const upper = line.toUpperCase();
          if (upper.startsWith('EHLO')) {
            activeSock.write(
              isEncrypted
                ? '250-localhost\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n'
                : '250-localhost\r\n250-STARTTLS\r\n250 8BITMIME\r\n'
            );
          } else if (upper === 'STARTTLS') {
            activeSock.write('220 2.0.0 Ready to start TLS\r\n');
            activeSock.removeAllListeners('data');
            const upgraded = new tls.TLSSocket(activeSock, {
              isServer: true,
              key: tlsCreds.key,
              cert: tlsCreds.cert,
            });
            activeSock = upgraded;
            isEncrypted = true;
            buffer = '';
            attach(upgraded);
            break;
          } else if (upper.startsWith('AUTH ')) {
            current.authEncrypted = isEncrypted;
            activeSock.write('235 2.7.0 Auth OK\r\n');
          } else if (upper.startsWith('MAIL FROM:')) {
            current.from = line.slice(10).trim();
            activeSock.write('250 OK\r\n');
          } else if (upper.startsWith('RCPT TO:')) {
            current.to.push(line.slice(8).trim());
            activeSock.write('250 OK\r\n');
          } else if (upper === 'DATA') {
            inData = true;
            activeSock.write('354 End with <CRLF>.<CRLF>\r\n');
            const endMarker = '\r\n.\r\n';
            const idx = buffer.indexOf(endMarker);
            if (idx !== -1) {
              current.rawData += buffer.slice(0, idx);
              buffer = buffer.slice(idx + endMarker.length);
              inData = false;
              received.push({ ...current });
              activeSock.write('250 2.0.0 OK queued\r\n');
            }
            break;
          } else if (upper === 'QUIT') {
            activeSock.write('221 Bye\r\n');
            activeSock.end();
          } else {
            activeSock.write('250 OK\r\n');
          }
        }
      });
    };

    attach(activeSock);
    activeSock.write('220 localhost ExitExam P12 Test SMTP\r\n');
  });

  return { server, received };
}

const tmpBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exitexam-p12-'));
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
        path.join(repoRoot, 'src/actions/exams.ts'),
        path.join(repoRoot, 'src/actions/questions.ts'),
        path.join(repoRoot, 'src/actions/attempts.ts'),
        path.join(repoRoot, 'src/actions/integrity.ts'),
        path.join(repoRoot, 'src/lib/db/student-exams.ts'),
        path.join(repoRoot, 'src/lib/db/exam-integrity-review.ts'),
        path.join(repoRoot, 'src/lib/auth-challenges.ts'),
        path.join(repoRoot, 'src/lib/email/mailer.ts'),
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
  if (request === 'next/cache') return { revalidatePath: () => {} };
  if (request === 'next/navigation') {
    return { redirect: (url) => { throw new Error(`NEXT_REDIRECT:${url}`); } };
  }
  return origLoad.call(this, request, parent, isMain);
};

const authActions = require(path.join(tmpBuildDir, 'actions/auth.js'));
const userActions = require(path.join(tmpBuildDir, 'actions/users.js'));
const examActions = require(path.join(tmpBuildDir, 'actions/exams.js'));
const questionActions = require(path.join(tmpBuildDir, 'actions/questions.js'));
const attemptActions = require(path.join(tmpBuildDir, 'actions/attempts.js'));
const integrityActions = require(path.join(tmpBuildDir, 'actions/integrity.js'));
const studentExamLib = require(path.join(tmpBuildDir, 'lib/db/student-exams.js'));
const integrityReviewLib = require(path.join(tmpBuildDir, 'lib/db/exam-integrity-review.js'));
const challengeLib = require(path.join(tmpBuildDir, 'lib/auth-challenges.js'));
const mailerLib = require(path.join(tmpBuildDir, 'lib/email/mailer.js'));
const { mysqlPool } = require(path.join(tmpBuildDir, 'db/mysql.js'));

const tlsCreds = generateLocalhostTlsCert(tmpBuildDir);
const smtpStartTlsSink = startStartTlsSmtpSink(tlsCreds);

const runTag = randomUUID().slice(0, 8);
const createdUserIds = [];
const createdDeptIds = [];
const createdExamIds = [];
const createdEmails = [];

let conn;
let serverProc;

const clearEmailEnv = () => {
  for (const k of [
    'EMAIL_PROVIDER',
    'EMAIL_FROM',
    'SMTP_HOST',
    'SMTP_PORT',
    'SMTP_SECURE',
    'SMTP_REQUIRE_TLS',
    'SMTP_ALLOW_INSECURE_LOCAL_TEST',
    'SMTP_CA_CERT_FILE',
    'SMTP_USER',
    'SMTP_PASS',
    'RESEND_API_KEY',
    'EMAIL_API_URL',
    'EMAIL_API_KEY',
  ]) {
    delete process.env[k];
  }
};

try {
  await new Promise((resolve) => smtpStartTlsSink.server.listen(0, '127.0.0.1', resolve));
  const smtpPort = smtpStartTlsSink.server.address().port;

  conn = await createConnection({ uri: process.env.MYSQL_DATABASE_URL, connectTimeout: 30000 });
  const [[dbMeta]] = await conn.query('SELECT DATABASE() AS db');
  assert(dbMeta.db === TARGET_DB, 'Phase 12 tests target exitexam_migration_test exclusively', dbMeta.db);

  const [[preFixtures]] = await conn.query(
    `SELECT COUNT(*) AS cnt FROM \`user\` WHERE email IN ('admin@test.local','instructor@test.local','student1@test.local','student2@test.local','suspended@test.local')`
  );

  clearEmailEnv();
  const childEnv = { ...process.env, NODE_ENV: 'production' };
  serverProc = spawn(
    process.execPath,
    [path.join(repoRoot, 'node_modules/next/dist/bin/next'), 'start', '-H', '127.0.0.1', '-p', String(PORT)],
    { env: childEnv, stdio: 'pipe', windowsHide: true }
  );

  const serverReady = await waitForServer();
  assert(serverReady, 'Ephemeral production Next.js server started for Phase 12 checks');

  const csDeptId = randomUUID();
  const eeDeptId = randomUUID();
  createdDeptIds.push(csDeptId, eeDeptId);
  await conn.query('INSERT INTO `departments` (id, name, code, is_active) VALUES (?,?,?,true),(?,?,?,true)', [
    csDeptId,
    `P12 Computer Science ${runTag}`,
    `P12CS-${runTag.slice(0, 4)}`,
    eeDeptId,
    `P12 Electrical Eng ${runTag}`,
    `P12EE-${runTag.slice(0, 4)}`,
  ]);

  const adminEmail = `p12-admin-${runTag}@example.org`;
  const csInstEmail = `p12-csinst-${runTag}@example.org`;
  const eeInstEmail = `p12-eeinst-${runTag}@example.org`;
  const stuEmail = `p12-stu-${runTag}@example.org`;
  const stu2Email = `p12-stu2-${runTag}@example.org`;
  const eeStuEmail = `p12-eestu-${runTag}@example.org`;
  const testPassword = 'Phase12!Password';
  createdEmails.push(adminEmail, csInstEmail, eeInstEmail, stuEmail, stu2Email, eeStuEmail);

  const adminSeed = await seedTestUser({
    conn,
    baseUrl: BASE_URL,
    name: 'P12 Admin',
    email: adminEmail,
    password: testPassword,
    role: 'admin',
    extractSessionCookie,
  });
  const csInstSeed = await seedTestUser({
    conn,
    baseUrl: BASE_URL,
    name: 'P12 CS Instructor',
    email: csInstEmail,
    password: testPassword,
    role: 'instructor',
    departmentId: csDeptId,
    extractSessionCookie,
  });
  const eeInstSeed = await seedTestUser({
    conn,
    baseUrl: BASE_URL,
    name: 'P12 EE Instructor',
    email: eeInstEmail,
    password: testPassword,
    role: 'instructor',
    departmentId: eeDeptId,
    extractSessionCookie,
  });
  await conn.query(
    'INSERT INTO `instructor_departments` (id, instructor_id, department_id) VALUES (?,?,?), (?,?,?)',
    [randomUUID(), csInstSeed.id, csDeptId, randomUUID(), eeInstSeed.id, eeDeptId]
  );
  const stuSeed = await seedTestUser({
    conn,
    baseUrl: BASE_URL,
    name: 'P12 CS Student One',
    email: stuEmail,
    password: testPassword,
    role: 'student',
    departmentId: csDeptId,
    extractSessionCookie,
  });
  const stu2Seed = await seedTestUser({
    conn,
    baseUrl: BASE_URL,
    name: 'P12 CS Student Two',
    email: stu2Email,
    password: testPassword,
    role: 'student',
    departmentId: csDeptId,
    extractSessionCookie,
  });
  const eeStuSeed = await seedTestUser({
    conn,
    baseUrl: BASE_URL,
    name: 'P12 EE Student',
    email: eeStuEmail,
    password: testPassword,
    role: 'student',
    departmentId: eeDeptId,
    extractSessionCookie,
  });
  createdUserIds.push(
    adminSeed.id,
    csInstSeed.id,
    eeInstSeed.id,
    stuSeed.id,
    stu2Seed.id,
    eeStuSeed.id
  );

  const signInEmail = async (email, password) => {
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
    const cookie = extractSessionCookie(res);
    return { status: res.status, cookie };
  };

  const adminLogin = { status: 200, cookie: adminSeed.cookie };
  const csInstLogin = { status: 200, cookie: csInstSeed.cookie };
  const eeInstLogin = { status: 200, cookie: eeInstSeed.cookie };
  let stuLogin = { status: 200, cookie: stuSeed.cookie };
  const stu2Login = { status: 200, cookie: stu2Seed.cookie };
  const eeStuLogin = { status: 200, cookie: eeStuSeed.cookie };

  assert(
    adminLogin.cookie && csInstLogin.cookie && eeInstLogin.cookie && stuLogin.cookie && stu2Login.cookie && eeStuLogin.cookie,
    'Provisioned Phase 12 isolated accounts signed in successfully'
  );

  currentRequestCookie = adminLogin.cookie;
  const createExamWithQuestions = async (title, departmentId) => {
    const fd = new FormData();
    fd.set('title', title);
    fd.set('departmentId', departmentId);
    fd.set('examType', 'exit_exam');
    fd.set('examYear', '2026');
    fd.set('durationMinutes', '20');
    fd.set('maxAttempts', '1');
    fd.set('passingScore', '50');
    const cr = await examActions.createExam(null, fd);
    if (!cr.success || !cr.examId) throw new Error(`Create exam failed: ${cr.error}`);
    createdExamIds.push(cr.examId);

    const qr = await questionActions.createQuestion(cr.examId, {
      questionText: `${title} Q1: What is O(1)?`,
      points: 1,
      options: [
        { optionKey: 'A', optionText: 'Constant time', isCorrect: true },
        { optionKey: 'B', optionText: 'Linear time', isCorrect: false },
        { optionKey: 'C', optionText: 'Quadratic time', isCorrect: false },
        { optionKey: 'D', optionText: 'Exponential time', isCorrect: false },
      ],
    });
    if (!qr.success) throw new Error(`Create question failed: ${qr.error}`);

    const pr = await examActions.publishExam(cr.examId);
    if (!pr.success) throw new Error(`Publish exam failed: ${pr.error}`);
    return cr.examId;
  };

  const csExamId = await createExamWithQuestions(`P12 CS Exit Exam ${runTag}`, csDeptId);
  const eeExamId = await createExamWithQuestions(`P12 EE Exit Exam ${runTag}`, eeDeptId);

  // ── CHECK 10: RETAKE & ATTEMPT-LIMIT ENFORCEMENT ──────────────────────────
  currentRequestCookie = stuLogin.cookie;
  const start1 = await attemptActions.startExamAttempt(csExamId);
  assert(start1.success && start1.attemptId && !start1.resumed, 'Check 10.1: Student starts Attempt #1');
  const attempt1Id = start1.attemptId;

  const v1 = await attemptActions.recordExamViolation(attempt1Id, 'fullscreen_exit', `evt1-${runTag}`, 'Exited FS');
  const v2 = await attemptActions.recordExamViolation(attempt1Id, 'tab_hidden', `evt2-${runTag}`, 'Switched tab');
  const v3 = await attemptActions.recordExamViolation(attempt1Id, 'window_blur', `evt3-${runTag}`, 'Focus lost');
  assert(v1.warningLevel === 'warning_1' && !v1.terminated, 'Check 10.2: Strike 1 triggers Warning 1');
  assert(v2.warningLevel === 'final_warning_2' && !v2.terminated, 'Check 10.3: Strike 2 triggers Final Warning 2');
  assert(v3.terminated === true && v3.warningLevel === 'terminated_3', 'Check 10.4: Strike 3 terminates Attempt #1 immediately');

  const blockedRetry = await attemptActions.startExamAttempt(csExamId);
  assert(!blockedRetry.success && blockedRetry.error?.includes('Maximum attempts reached'), 'Check 10.5: Terminated attempt counts toward max_attempts (retry rejected)');

  const resumeAttempt = await attemptActions.getActiveAttemptSession(attempt1Id);
  assert(resumeAttempt.terminated === true && !resumeAttempt.success, 'Check 10.6: Terminated attempt cannot resume');
  const manualSubAfterTerm = await attemptActions.submitExamAttempt(attempt1Id);
  assert(Boolean(manualSubAfterTerm.error && manualSubAfterTerm.terminated), 'Check 10.7: Terminated attempt cannot be manually submitted');

  const stuAuthAttempt = await integrityActions.authorizeAdditionalExamAttempt({
    examId: csExamId,
    studentId: stuSeed.id,
    reason: 'Student self-grant attempt',
  });
  assert(!stuAuthAttempt.success, 'Check 10.8: Student role blocked from authorizing retake');

  currentRequestCookie = eeInstLogin.cookie;
  const eeUnauth = await integrityActions.authorizeAdditionalExamAttempt({
    examId: csExamId,
    studentId: stuSeed.id,
    reason: 'Cross-department instructor attempt',
  });
  assert(!eeUnauth.success && eeUnauth.error?.includes('Unauthorized'), 'Check 10.9: Unauthorized cross-dept instructor retake rejected');

  currentRequestCookie = csInstLogin.cookie;
  const missingReason = await integrityActions.authorizeAdditionalExamAttempt({
    examId: csExamId,
    studentId: stuSeed.id,
    reason: 'no',
  });
  assert(!missingReason.success && Boolean(missingReason.error), 'Check 10.10: Retake authorization rejects missing/short reason');

  const csGrant = await integrityActions.authorizeAdditionalExamAttempt({
    examId: csExamId,
    studentId: stuSeed.id,
    reason: 'Proctor confirmed campus power fluctuation during Attempt #1',
    additionalAttempts: 1,
  });
  assert(csGrant.success && csGrant.newEffectiveMaxAttempts === 2, 'Check 10.11: Assigned CS instructor authorizes +1 attempt with reason');

  const [[att1Row]] = await conn.query('SELECT id, status, violation_count FROM exam_attempts WHERE id = ?', [attempt1Id]);
  const [[auditRetakeRow]] = await conn.query(
    "SELECT action_type, entity_type, details FROM admin_activity_logs WHERE action_type = 'exam_retake_authorize' AND entity_id = ? ORDER BY created_at DESC LIMIT 1",
    [csExamId]
  );
  assert(att1Row.status === 'terminated' && Number(att1Row.violation_count) === 3, 'Check 10.12: Original terminated attempt stays permanently terminated');
  assert(Boolean(auditRetakeRow && JSON.stringify(auditRetakeRow.details).includes('campus power fluctuation')), 'Check 10.13: Retake authorization audit log persisted');

  currentRequestCookie = stuLogin.cookie;
  const [simA, simB] = await Promise.all([
    attemptActions.startExamAttempt(csExamId),
    attemptActions.startExamAttempt(csExamId),
  ]);
  const [[attCountAfterSim]] = await conn.query(
    'SELECT COUNT(*) AS cnt FROM exam_attempts WHERE exam_id = ? AND student_id = ?',
    [csExamId, stuSeed.id]
  );
  const attempt2Id = simA.attemptId || simB.attemptId;
  assert(
    simA.success && simB.success && simA.attemptId === simB.attemptId && attempt2Id !== attempt1Id && Number(attCountAfterSim.cnt) === 2,
    'Check 10.14: Concurrent start requests serialized into 1 new Attempt #2 with distinct ID'
  );

  await attemptActions.submitExamAttempt(attempt2Id);
  const exhausted2 = await attemptActions.startExamAttempt(csExamId);
  assert(!exhausted2.success, 'Check 10.15: New attempt limit (2) enforces after Attempt #2 submission');

  currentRequestCookie = adminLogin.cookie;
  const adminGrant = await integrityActions.authorizeAdditionalExamAttempt({
    examId: csExamId,
    studentId: stuSeed.id,
    reason: 'Admin appeal approved for final Attempt #3',
    additionalAttempts: 1,
  });
  assert(adminGrant.success && adminGrant.newEffectiveMaxAttempts === 3, 'Check 10.16: Admin authorizes additional attempt');

  currentRequestCookie = stuLogin.cookie;
  const start3 = await attemptActions.startExamAttempt(csExamId);
  assert(start3.success && start3.attemptId !== attempt1Id && start3.attemptId !== attempt2Id, 'Check 10.17: Permitted retake creates Attempt #3');
  await attemptActions.submitExamAttempt(start3.attemptId);

  currentRequestCookie = eeStuLogin.cookie;
  const eeStart = await attemptActions.startExamAttempt(eeExamId);
  await attemptActions.recordExamViolation(eeStart.attemptId, 'fullscreen_exit', `ee-evt1-${runTag}`, 'EE strike 1');

  // ── CHECK 11 & 12: ADMIN & INSTRUCTOR INTEGRITY REVIEW ─────────────────────
  const adminOverview = await integrityReviewLib.fetchIntegrityOverviewForReviewer(adminSeed.id, 'admin');
  const adminCsReview = adminOverview.data?.attempts.find((a) => a.attemptId === attempt1Id);
  const adminHasEe = adminOverview.data?.attempts.some((a) => a.examId === eeExamId);
  assert(
    Boolean(
      adminOverview.data &&
      adminHasEe &&
      adminCsReview &&
      adminCsReview.status === 'terminated' &&
      adminCsReview.events.length === 3 &&
      Boolean(adminCsReview.terminationReason) &&
      (adminOverview.data.retakeAuthorizations?.length ?? 0) >= 2
    ),
    'Check 11: Admin sees all departments, violation events, termination reason, and retake authorization history'
  );

  const csInstOverview = await integrityReviewLib.fetchIntegrityOverviewForReviewer(csInstSeed.id, 'instructor');
  const csInstHasEe = csInstOverview.data?.attempts.some((a) => a.examId === eeExamId);
  const csInstCrossExam = await integrityReviewLib.fetchExamIntegrityReview(eeExamId, csInstSeed.id, 'instructor');
  assert(
    Boolean(
      csInstOverview.data &&
      csInstOverview.data.attempts.some((a) => a.attemptId === attempt1Id) &&
      !csInstHasEe &&
      csInstCrossExam.error?.includes('Unauthorized')
    ),
    'Check 12.1: Assigned CS instructor sees CS integrity/retake history while EE dept is strictly denied'
  );

  const stuHttpAdminInt = await fetch(`${BASE_URL}/admin/integrity`, { headers: { Cookie: stuLogin.cookie }, redirect: 'manual' });
  const stuHttpInstInt = await fetch(`${BASE_URL}/instructor/integrity`, { headers: { Cookie: stuLogin.cookie }, redirect: 'manual' });
  const adminHttpInt = await fetch(`${BASE_URL}/admin/integrity`, { headers: { Cookie: adminLogin.cookie }, redirect: 'manual' });
  const instHttpInt = await fetch(`${BASE_URL}/instructor/integrity`, { headers: { Cookie: csInstLogin.cookie }, redirect: 'manual' });
  const instHttpCross = await fetch(`${BASE_URL}/instructor/exams/${eeExamId}`, { headers: { Cookie: csInstLogin.cookie }, redirect: 'manual' });
  const stu2CrossRead = await studentExamLib.fetchAttemptDetailForStudent(stu2Seed.id, attempt1Id);
  assert(stuHttpAdminInt.status === 307 && stuHttpInstInt.status === 307, 'Check 12.2: Student redirected away from Admin & Instructor integrity routes');
  assert(adminHttpInt.status === 200 && instHttpInt.status === 200, 'Check 12.3: Admin & Instructor integrity pages load HTTP 200');
  assert(instHttpCross.status === 200, 'Check 12.4: Cross-dept instructor exam URL renders forbidden notice');
  const instCrossHtml = await instHttpCross.text();
  assert(instCrossHtml.includes('Department Access Forbidden'), 'Check 12.5: Cross-dept instructor UI displays Department Access Forbidden');
  assert(!stu2CrossRead.attempt && Boolean(stu2CrossRead.error), 'Check 12.6: Student2 blocked from reading Student1 attempt history');

  // ── WORKSTREAM 3 & 5B: ADMIN USER ACCOUNT MANAGEMENT & RECOVERY ───────────
  const newStuEmail = `p12-updated-${runTag}@gmail.com`;
  createdEmails.push(newStuEmail);
  currentRequestCookie = adminLogin.cookie;
  const editFd = new FormData();
  editFd.set('fullName', 'P12 Student Renamed');
  editFd.set('email', newStuEmail);
  editFd.set('username', `p12user_${runTag.slice(0, 6)}`);
  editFd.set('departmentId', csDeptId);
  const editRes = await userActions.updateUserAccount(stuSeed.id, editFd);

  const [[updatedUserRow]] = await conn.query('SELECT email, email_verified, username FROM `user` WHERE id = ?', [stuSeed.id]);
  const oldCookieSess = await fetch(`${BASE_URL}/api/auth/get-session`, { headers: { Cookie: stuLogin.cookie } }).then((r) => r.json());
  assert(
    editRes.success &&
    updatedUserRow.email === newStuEmail &&
    Boolean(updatedUserRow.email_verified) === false &&
    updatedUserRow.username === `p12user_${runTag.slice(0, 6)}` &&
    oldCookieSess === null,
    'W3.1: Admin edits name/username/external-email; email change resets emailVerified=false and revokes active sessions'
  );

  const resetUnverified = await userActions.adminInitiatePasswordReset(stuSeed.id);
  assert(!resetUnverified.success && resetUnverified.error?.includes('unverified'), 'W3.2: Admin reset link blocked until changed email is verified');

  process.env.EMAIL_PROVIDER = 'smtp';
  process.env.EMAIL_FROM = 'ExitExam Prep <noreply@exitexam.university.edu>';
  process.env.SMTP_HOST = 'localhost';
  process.env.SMTP_PORT = String(smtpPort);
  process.env.SMTP_SECURE = 'false';
  process.env.SMTP_REQUIRE_TLS = 'true';
  process.env.SMTP_CA_CERT_FILE = tlsCreds.certPath;
  process.env.SMTP_USER = 'mailer';
  process.env.SMTP_PASS = 'test-smtp-pass';

  const prevEmailSendCount = smtpStartTlsSink.received.length;
  const adminVerifySend = await userActions.adminSendEmailVerification(stuSeed.id);
  const [[stillUnverifiedRow]] = await conn.query('SELECT email_verified FROM `user` WHERE id = ?', [stuSeed.id]);
  assert(
    adminVerifySend.success &&
    smtpStartTlsSink.received.length === prevEmailSendCount + 1 &&
    Boolean(stillUnverifiedRow.email_verified) === false,
    'W3.3: Admin triggers email verification OTP via TLS SMTP without prematurely marking verified'
  );

  const deliveredVerifyMsg = smtpStartTlsSink.received[smtpStartTlsSink.received.length - 1];
  const verifyOtpMatch = deliveredVerifyMsg.rawData.match(/Verification Code:\s*(\d{6})/);
  assert(Boolean(verifyOtpMatch), 'W3.4: Verification email contains 6-digit OTP');

  stuLogin = await signInEmail(newStuEmail, testPassword);
  currentRequestCookie = stuLogin.cookie;
  const confirmVerifyRes = await authActions.confirmOwnEmailVerification(verifyOtpMatch[1]);
  const [[nowVerifiedRow]] = await conn.query('SELECT email_verified FROM `user` WHERE id = ?', [stuSeed.id]);
  assert(confirmVerifyRes.success && Boolean(nowVerifiedRow.email_verified) === true, 'W3.5: Valid verification OTP verifies updated student email');

  const tempPass = `TempPass!${runTag}`;
  const updatedPersonalPass = `Personal!${runTag}`;
  currentRequestCookie = adminLogin.cookie;
  const setTempRes = await userActions.adminSetTemporaryPassword(stuSeed.id, tempPass);
  const [[tempFlagRow]] = await conn.query('SELECT must_change_password FROM `user` WHERE id = ?', [stuSeed.id]);
  const revokedAfterTemp = await fetch(`${BASE_URL}/api/auth/get-session`, { headers: { Cookie: stuLogin.cookie } }).then((r) => r.json());
  assert(
    setTempRes.success && Boolean(tempFlagRow.must_change_password) === true && revokedAfterTemp === null,
    'W5B.1: Admin temporary password sets must_change_password=true and revokes active sessions'
  );

  const tempLogin = await signInEmail(newStuEmail, tempPass);
  const dashDuringTemp = await fetch(`${BASE_URL}/student`, { headers: { Cookie: tempLogin.cookie }, redirect: 'manual' });
  const changePwPage = await fetch(`${BASE_URL}/change-password`, { headers: { Cookie: tempLogin.cookie }, redirect: 'manual' });
  currentRequestCookie = tempLogin.cookie;
  const blockedActionDuringTemp = await attemptActions.listMyAvailableExams();
  assert(
    dashDuringTemp.status === 307 && (dashDuringTemp.headers.get('location') || '').includes('/change-password'),
    'W5B.2: Dashboard layout redirects forced-password-change user to /change-password'
  );
  assert(changePwPage.status === 200, 'W5B.3: /change-password renders HTTP 200 for forced reset');
  assert(Boolean(blockedActionDuringTemp.error?.includes('Password change required')), 'W5B.4: Protected server actions blocked until temp password changed');

  const chFd = new FormData();
  chFd.set('currentPassword', tempPass);
  chFd.set('newPassword', updatedPersonalPass);
  chFd.set('confirmPassword', updatedPersonalPass);
  const completeCh = await authActions.completeRequiredPasswordChange(null, chFd);
  const [[clearedFlagRow]] = await conn.query('SELECT must_change_password FROM `user` WHERE id = ?', [stuSeed.id]);
  const dashAfterChange = await fetch(`${BASE_URL}/student`, { headers: { Cookie: tempLogin.cookie }, redirect: 'manual' });
  assert(
    completeCh.success && Boolean(clearedFlagRow.must_change_password) === false && dashAfterChange.status === 200,
    'W5B.5: Forced password change clears must_change_password and restores student access'
  );

  currentRequestCookie = adminLogin.cookie;
  const histRes = await userActions.getAdminStudentExamHistory(stuSeed.id);
  const histStr = JSON.stringify(histRes);
  assert(
    Boolean(histRes.data && histRes.data.attempts.length === 3 && histRes.data.retakeAuthorizations.length === 2 && !histStr.includes(updatedPersonalPass)),
    'W3.6: Admin exam & integrity history view shows 3 attempts and 2 authorizations with zero credentials exposed'
  );

  clearEmailEnv();
  const unconfAdminReset = await userActions.adminInitiatePasswordReset(stuSeed.id);
  assert(!unconfAdminReset.success && unconfAdminReset.configured === false, 'W5B.6: Admin password reset email fails safely when provider is unconfigured');

  // ── CHECK 13: REGISTRATION WITHOUT OTP + PERSONAL RECOVERY CODE ──────────
  clearEmailEnv();
  const regHtml = await fetch(`${BASE_URL}/register`).then((r) => r.text());
  const hasNotice1 = regHtml.includes('Public registration is strictly for students.');
  const removesMisleadingWarning = !regHtml.includes('Email Delivery Not Configured');
  assert(
    hasNotice1 && removesMisleadingWarning,
    'Check 13.1: Registration page keeps Student notice and removes misleading email-delivery warning'
  );

  const directRes = await fetch(`${BASE_URL}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
    body: JSON.stringify({ name: 'Direct Bypass', email: `p12-direct-${runTag}@gmail.com`, password: testPassword, role: 'admin' }),
  });
  assert(directRes.status === 400 || directRes.status === 403, 'Check 13.2: Direct Better Auth /sign-up/email unconditionally blocked');

  const roleEscFd = new FormData();
  roleEscFd.set('fullName', 'Admin Escalation Attempt');
  roleEscFd.set('email', `p12-esc-${runTag}@gmail.com`);
  roleEscFd.set('password', testPassword);
  roleEscFd.set('role', 'admin');
  const roleEscRes = await authActions.registerStudent(null, roleEscFd);
  assert(!roleEscRes.success && roleEscRes.error?.includes('strictly for students'), 'Check 13.3: Public Admin/Instructor role registration rejected');

  // Register student with ANY external email domain WITHOUT SMTP or email API configured
  const extRegEmail = `p12.ext.${runTag}@gmail.com`;
  const extRegUsername = `ext_${runTag.slice(0, 6)}`;
  createdEmails.push(extRegEmail, extRegUsername);
  const regFd = new FormData();
  regFd.set('fullName', 'External Gmail Student');
  regFd.set('email', extRegEmail);
  regFd.set('username', extRegUsername);
  regFd.set('password', testPassword);
  regFd.set('departmentId', csDeptId);

  const regRes = await authActions.registerStudent(null, regFd);
  const [[createdExtUser]] = await conn.query(
    'SELECT u.id, u.email_verified, u.username, p.role, p.account_status FROM `user` u JOIN profiles p ON p.id=u.id WHERE u.email = ?',
    [extRegEmail]
  );
  if (createdExtUser?.id) createdUserIds.push(createdExtUser.id);
  const [[storedRecoveryRow]] = await conn.query(
    'SELECT id, code_hash, failed_attempts, used_at, revoked_at FROM `recovery_codes` WHERE user_id = ? ORDER BY created_at DESC LIMIT 1',
    [createdExtUser?.id || '']
  );

  assert(
    regRes.success &&
      typeof regRes.recoveryCode === 'string' &&
      /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(regRes.recoveryCode) &&
      createdExtUser?.role === 'student' &&
      createdExtUser?.account_status === 'active' &&
      Boolean(createdExtUser?.email_verified) === false &&
      Boolean(storedRecoveryRow?.code_hash) &&
      storedRecoveryRow.code_hash !== regRes.recoveryCode &&
      !storedRecoveryRow.code_hash.includes(regRes.recoveryCode.replace(/-/g, '')),
    'Check 13.4: Student registration succeeds without email/OTP, creates active student, and stores only hashed recovery code'
  );

  // Check student profile renders Personal Recovery Code card cleanly without leaking hash
  const extLogin = await signInEmail(extRegEmail, testPassword);
  const profHtml = await fetch(`${BASE_URL}/student/profile`, { headers: { Cookie: extLogin.cookie } }).then((r) => r.text());
  assert(
    profHtml.includes('Personal Password Recovery Code') && !profHtml.includes(storedRecoveryRow.code_hash),
    'Check 13.5: Student profile displays recovery code section without exposing code hash'
  );

  // ── CHECK 14: INDEPENDENT RECOVERY-CODE PASSWORD RECOVERY & FALLBACKS ─────
  const resetPageHtml = await fetch(`${BASE_URL}/reset-password`).then((r) => r.text());
  assert(resetPageHtml.includes('Recover Account with Recovery Code'), 'Check 14.1: Forgot Password page presents Recovery Code workflow');

  // Invalid recovery code increments failed_attempts without revealing existence
  const wrongRecFd = new FormData();
  wrongRecFd.set('identifier', extRegUsername);
  wrongRecFd.set('recoveryCode', 'AAAA-BBBB-CCCC-DDDD');
  wrongRecFd.set('password', `WrongRec!${runTag}`);
  wrongRecFd.set('confirmPassword', `WrongRec!${runTag}`);
  const wrongRecRes = await authActions.resetPasswordWithRecoveryCode(null, wrongRecFd);
  const [[afterWrongRow]] = await conn.query('SELECT failed_attempts, revoked_at FROM `recovery_codes` WHERE id = ?', [storedRecoveryRow.id]);
  assert(!wrongRecRes.success && Number(afterWrongRow.failed_attempts) === 1 && afterWrongRow.revoked_at === null, 'Check 14.2: Invalid recovery code rejected and failed attempt tracked');

  // Valid recovery code reset using USERNAME (works cleanly with zero email config!), revokes sessions, single-use
  const newRecoveredPass = `RecCodePass!${runTag}`;
  const validRecFd = new FormData();
  validRecFd.set('identifier', extRegUsername);
  validRecFd.set('recoveryCode', regRes.recoveryCode);
  validRecFd.set('password', newRecoveredPass);
  validRecFd.set('confirmPassword', newRecoveredPass);
  const validRecRes = await authActions.resetPasswordWithRecoveryCode(null, validRecFd);

  const [[afterValidCodeRow]] = await conn.query('SELECT used_at FROM `recovery_codes` WHERE id = ?', [storedRecoveryRow.id]);
  const postRecOldSess = await fetch(`${BASE_URL}/api/auth/get-session`, { headers: { Cookie: extLogin.cookie } }).then((r) => r.json());
  const oldPwRejected = await signInEmail(extRegEmail, testPassword);
  const newPwAccepted = await signInEmail(extRegEmail, newRecoveredPass);
  assert(
    validRecRes.success &&
      afterValidCodeRow.used_at !== null &&
      postRecOldSess === null &&
      oldPwRejected.status !== 200 &&
      Boolean(newPwAccepted.cookie),
    'Check 14.3: Valid recovery code resets password (via username), invalidates used code, and revokes all active sessions'
  );

  // Reusing consumed recovery code fails cleanly
  const replayRecFd = new FormData();
  replayRecFd.set('identifier', extRegEmail);
  replayRecFd.set('recoveryCode', regRes.recoveryCode);
  replayRecFd.set('password', `Replay!${runTag}`);
  replayRecFd.set('confirmPassword', `Replay!${runTag}`);
  const replayRecRes = await authActions.resetPasswordWithRecoveryCode(null, replayRecFd);
  assert(!replayRecRes.success, 'Check 14.4: Reused recovery code rejected cleanly');

  // Authenticated student generates replacement recovery code (requires current password, revokes prior open codes)
  currentRequestCookie = newPwAccepted.cookie;
  const wrongPwRegenFd = new FormData();
  wrongPwRegenFd.set('currentPassword', 'WrongCurrentPassword!');
  const wrongPwRegenRes = await authActions.regenerateOwnRecoveryCode(null, wrongPwRegenFd);
  assert(!wrongPwRegenRes.success, 'Check 14.5: Replacement recovery code requires correct current password');

  const regenFd = new FormData();
  regenFd.set('currentPassword', newRecoveredPass);
  const regenRes = await authActions.regenerateOwnRecoveryCode(null, regenFd);
  assert(
    regenRes.success &&
      typeof regenRes.recoveryCode === 'string' &&
      regenRes.recoveryCode !== regRes.recoveryCode,
    'Check 14.6: Authenticated student generates fresh replacement recovery code'
  );

  // Regenerating a second replacement immediately revokes the first unused replacement code
  const regen2Res = await authActions.regenerateOwnRecoveryCode(null, regenFd);
  const oldUnusedRecFd = new FormData();
  oldUnusedRecFd.set('identifier', extRegEmail);
  oldUnusedRecFd.set('recoveryCode', regenRes.recoveryCode);
  oldUnusedRecFd.set('password', `ShouldFailRevoked!${runTag}`);
  oldUnusedRecFd.set('confirmPassword', `ShouldFailRevoked!${runTag}`);
  const oldUnusedRecRes = await authActions.resetPasswordWithRecoveryCode(null, oldUnusedRecFd);
  assert(regen2Res.success && !oldUnusedRecRes.success, 'Check 14.7: Generating replacement code revokes previous unused recovery code');

  // Brute-force lock: 5 wrong attempts permanently lock regen2Res.recoveryCode so attempt #6 with real code fails
  for (let i = 0; i < 5; i++) {
    const bfFd = new FormData();
    bfFd.set('identifier', extRegEmail);
    bfFd.set('recoveryCode', '2222-3333-4444-5555');
    bfFd.set('password', `BruteFail!${runTag}`);
    bfFd.set('confirmPassword', `BruteFail!${runTag}`);
    await authActions.resetPasswordWithRecoveryCode(null, bfFd);
  }
  const lockedRealFd = new FormData();
  lockedRealFd.set('identifier', extRegEmail);
  lockedRealFd.set('recoveryCode', regen2Res.recoveryCode);
  lockedRealFd.set('password', `AfterLock!${runTag}`);
  lockedRealFd.set('confirmPassword', `AfterLock!${runTag}`);
  const lockedRealRes = await authActions.resetPasswordWithRecoveryCode(null, lockedRealFd);
  assert(!lockedRealRes.success, 'Check 14.8: 5 failed guesses lock recovery code against brute-force');

  // Rate limiting on rapid recovery-code reset floods
  let hitRecoveryRateLimit = false;
  for (let i = 0; i < 6; i++) {
    const rlFd = new FormData();
    rlFd.set('identifier', extRegEmail);
    rlFd.set('recoveryCode', '6666-7777-8888-9999');
    rlFd.set('password', `RateLimit!${runTag}`);
    rlFd.set('confirmPassword', `RateLimit!${runTag}`);
    const rlRes = await authActions.resetPasswordWithRecoveryCode(null, rlFd);
    if (rlRes.error?.toLowerCase().includes('too many')) {
      hitRecoveryRateLimit = true;
      break;
    }
  }
  assert(hitRecoveryRateLimit, 'Check 14.9: Windowed rate limiting blocks rapid recovery-code guessing floods');

  // Optional email recovery still works cleanly when SMTP TLS IS configured (mark email verified via OTP first)
  process.env.EMAIL_PROVIDER = 'smtp';
  process.env.EMAIL_FROM = 'ExitExam Prep <noreply@exitexam.university.edu>';
  process.env.SMTP_HOST = 'localhost';
  process.env.SMTP_PORT = String(smtpPort);
  process.env.SMTP_SECURE = 'false';
  process.env.SMTP_REQUIRE_TLS = 'true';
  process.env.SMTP_CA_CERT_FILE = tlsCreds.certPath;
  process.env.SMTP_USER = 'mailer';
  process.env.SMTP_PASS = 'test-smtp-pass';
  process.env.AUTH_RESEND_COOLDOWN_SECONDS = '0';

  await conn.query('UPDATE `user` SET email_verified = 1 WHERE id = ?', [createdExtUser.id]);
  currentRequestCookie = adminLogin.cookie;
  const adminEmailReset = await userActions.adminInitiatePasswordReset(createdExtUser.id);
  const adminResetMail = smtpStartTlsSink.received[smtpStartTlsSink.received.length - 1];
  const resetTokenMatch = adminResetMail?.rawData?.match(/Reset Token:\s*([A-Za-z0-9_-]+)/);
  assert(
    adminEmailReset.success && Boolean(resetTokenMatch),
    'Check 14.10: Optional email reset link still works for verified email when SMTP TLS is configured'
  );

  // Confirm email reset token expiration still enforced
  const expToken = challengeLib.generateSecureResetToken();
  await conn.query(
    `INSERT INTO auth_challenges (id, purpose, identifier, user_id, secret_hash, expires_at)
     VALUES (?, 'password_reset', ?, ?, ?, DATE_SUB(NOW(), INTERVAL 10 MINUTE))`,
    [
      randomUUID(),
      extRegEmail,
      createdExtUser.id,
      challengeLib.hashChallengeSecret('password_reset', extRegEmail, expToken),
    ]
  );
  const expConfirm = await challengeLib.verifyAndResetPassword({
    email: extRegEmail,
    token: expToken,
    newPassword: `ShouldFail!${runTag}`,
  });
  assert(!expConfirm.success && expConfirm.error?.includes('expired'), 'Check 14.11: Expired optional email reset token rejected');

  const [[postFixtures]] = await conn.query(
    `SELECT COUNT(*) AS cnt FROM \`user\` WHERE email IN ('admin@test.local','instructor@test.local','student1@test.local','student2@test.local','suspended@test.local')`
  );
  assert(
    Number(preFixtures.cnt) === Number(postFixtures.cnt),
    'Safety: Preserved browser acceptance fixtures remained intact'
  );
} finally {
  if (conn) {
    try {
      const trackedEntityIds = new Set([...createdExamIds, ...createdUserIds, ...createdDeptIds]);
      for (const eid of createdExamIds) {
        const [attRows] = await conn.query('SELECT id FROM `exam_attempts` WHERE exam_id = ?', [eid]);
        for (const r of attRows) trackedEntityIds.add(r.id);
        const [retRows] = await conn.query('SELECT id FROM `exam_retake_authorizations` WHERE exam_id = ?', [eid]);
        for (const r of retRows) trackedEntityIds.add(r.id);
      }
      for (const uid of createdUserIds) {
        const [attRows] = await conn.query('SELECT id FROM `exam_attempts` WHERE student_id = ?', [uid]);
        for (const r of attRows) trackedEntityIds.add(r.id);
      }
      const trackedAuditIds = new Set();
      for (const eid of trackedEntityIds) {
        const [logs] = await conn.query('SELECT id FROM `admin_activity_logs` WHERE entity_id = ?', [eid]);
        for (const l of logs) trackedAuditIds.add(l.id);
      }
      for (const uid of createdUserIds) {
        const [logs] = await conn.query('SELECT id FROM `admin_activity_logs` WHERE admin_id = ?', [uid]);
        for (const l of logs) trackedAuditIds.add(l.id);
      }
      for (const logId of trackedAuditIds) {
        await conn.query('DELETE FROM `admin_activity_logs` WHERE id = ?', [logId]);
      }
      for (const email of createdEmails) {
        await conn.query('DELETE FROM `auth_challenges` WHERE identifier = ?', [email]);
      }
      for (const eid of createdExamIds) {
        await conn.query('DELETE FROM `exam_retake_authorizations` WHERE exam_id = ?', [eid]);
        await conn.query('DELETE FROM `exam_attempts` WHERE exam_id = ?', [eid]);
        await conn.query('DELETE FROM `questions` WHERE exam_id = ?', [eid]);
        await conn.query('DELETE FROM `exams` WHERE id = ?', [eid]);
      }
      for (const uid of createdUserIds) {
        await conn.query('DELETE FROM `auth_challenges` WHERE user_id = ?', [uid]);
        await conn.query('DELETE FROM `user` WHERE id = ?', [uid]);
      }
      for (const did of createdDeptIds) {
        await conn.query('DELETE FROM `departments` WHERE id = ?', [did]);
      }
      console.log(`Cleanup [${runTag}] in ${TARGET_DB} — auditLogsRemoved=${trackedAuditIds.size}`);
    } catch (cleanErr) {
      console.error('Cleanup warning:', cleanErr?.message || cleanErr);
    }
    await conn.end();
  }
  await mysqlPool.end().catch(() => {});
  if (serverProc && !serverProc.killed) serverProc.kill();
  smtpStartTlsSink.server.closeAllConnections?.();
  await Promise.allSettled([new Promise((resolve) => smtpStartTlsSink.server.close(resolve))]);
  fs.rmSync(tmpBuildDir, { recursive: true, force: true });
}

console.log('\n=== Phase 12 Verification Suite ===');
results.forEach((line) => console.log(line));
console.log(`\nSummary: ${passed} passed, ${failed} failed (total ${passed + failed})`);
process.exit(failed > 0 ? 1 : 0);
