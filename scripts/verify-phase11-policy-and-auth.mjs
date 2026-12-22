/**
 * Phase 11 — Three-Strike Policy, Auth Security Remediation & SMTP TLS Verification Suite
 *
 * Tests strictly against `exitexam_migration_test` (never touches `exitexam_prep`):
 *  - Three-strike integrity policy (Warning 1, Final Warning 2, Strike-3 termination,
 *    concurrency race safety, mutation/submission/resume locks, retake limits, admin/instructor review).
 *  - Unconditional OTP enforcement (`/api/auth/sign-up/email` blocked regardless of email config,
 *    `registerStudent` fails closed without OTP, no unverified student creation).
 *  - Registration OTP security (HMAC storage, expiry, 5-attempt brute-force lockout, resend cooldown,
 *    rate limit before username probe, anti-enumeration, single-use replay prevention).
 *  - Proxy header trust (`AUTH_TRUST_PROXY=false` ignores spoofed `X-Forwarded-For`,
 *    `AUTH_TRUST_PROXY=true` trusts rightmost hop), `/is-username-available` HTTP 429 rate limiting.
 *  - SMTP TLS hardening: insecure remote rejected, plaintext production rejected,
 *    missing STARTTLS aborted before AUTH, rejected STARTTLS aborted before AUTH,
 *    STARTTLS TLS upgrade + AUTH PLAIN ordering verified, implicit TLS (`SMTP_SECURE=true`) verified.
 *  - Username & email login + suspended user block + password reset + session revocation.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createConnection } from 'mysql2/promise';
import { config } from 'dotenv';
import { seedTestUser } from './_test-seed.mjs';

config({ path: '.env.local' });

const PORT = 3106;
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

function generateLocalhostTlsCert(outDir) {
  const opensslBin = fs.existsSync('C:\\Program Files\\Git\\usr\\bin\\openssl.exe')
    ? 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe'
    : 'openssl';
  const keyPath = path.join(outDir, 'smtp-test.key.pem');
  const certPath = path.join(outDir, 'smtp-test.cert.pem');
  const confPath = path.join(outDir, 'smtp-openssl.cnf');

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

/**
 * Local SMTP sink supporting multiple security modes:
 * - 'plaintext': no STARTTLS
 * - 'missing_starttls': EHLO omits STARTTLS
 * - 'reject_starttls': EHLO advertises STARTTLS, STARTTLS replies 454
 * - 'starttls': EHLO advertises STARTTLS, upgrades socket to TLS, requires AUTH PLAIN over TLS
 * - 'implicit_tls': tls.createServer requiring AUTH PLAIN on implicit TLS
 */
function startLocalSmtpSink({ mode = 'plaintext', tlsCreds = null } = {}) {
  const received = [];
  const observedCommands = [];

  const handleSocket = (initialSock, initiallyEncrypted) => {
    let activeSock = initialSock;
    let isEncrypted = initiallyEncrypted;
    let buffer = '';
    let inData = false;
    let current = { from: '', to: [], rawData: '', authCommandEncrypted: null };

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
          observedCommands.push({ cmd: line.split(' ')[0].toUpperCase(), encrypted: isEncrypted });

          if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
            if (mode === 'missing_starttls' || mode === 'plaintext') {
              activeSock.write('250-localhost\r\n250 8BITMIME\r\n');
            } else if (!isEncrypted) {
              activeSock.write('250-localhost\r\n250-STARTTLS\r\n250 8BITMIME\r\n');
            } else {
              activeSock.write('250-localhost\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n');
            }
          } else if (upper === 'STARTTLS') {
            if (mode === 'reject_starttls') {
              activeSock.write('454 4.7.0 TLS not available due to temporary reason\r\n');
            } else if (mode === 'starttls' && tlsCreds) {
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
            } else {
              activeSock.write('502 Command not implemented\r\n');
            }
          } else if (upper.startsWith('AUTH ')) {
            current.authCommandEncrypted = isEncrypted;
            activeSock.write('235 2.7.0 Authentication successful\r\n');
          } else if (upper.startsWith('MAIL FROM:')) {
            current.from = line.slice(10).trim();
            activeSock.write('250 2.1.0 OK\r\n');
          } else if (upper.startsWith('RCPT TO:')) {
            current.to.push(line.slice(8).trim());
            activeSock.write('250 2.1.5 OK\r\n');
          } else if (upper === 'DATA') {
            inData = true;
            activeSock.write('354 Start mail input\r\n');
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
            activeSock.write('221 2.0.0 Bye\r\n');
            activeSock.end();
          } else {
            activeSock.write('250 OK\r\n');
          }
        }
      });
    };

    attach(activeSock);
    activeSock.write('220 localhost ExitExam-Test-SMTP Ready\r\n');
  };

  const server =
    mode === 'implicit_tls'
      ? tls.createServer({ key: tlsCreds.key, cert: tlsCreds.cert }, (s) => handleSocket(s, true))
      : net.createServer((s) => handleSocket(s, false));

  return { server, received, observedCommands };
}

function startLocalEmailWebhook() {
  const received = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c.toString('utf8')));
    req.on('end', () => {
      try {
        const parsed = JSON.parse(body);
        received.push(parsed);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: `msg_${randomUUID().slice(0, 8)}` }));
      } catch {
        res.writeHead(400);
        res.end('bad json');
      }
    });
  });
  return { server, received };
}

const tmpBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exitexam-p11-'));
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
        path.join(repoRoot, 'src/actions/integrity.ts'),
        path.join(repoRoot, 'src/lib/db/student-exams.ts'),
        path.join(repoRoot, 'src/lib/exam-integrity.ts'),
        path.join(repoRoot, 'src/lib/email/mailer.ts'),
        path.join(repoRoot, 'src/lib/auth-challenges.ts'),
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
let currentXForwardedFor = '198.51.100.77';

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
        if (currentXForwardedFor) h.set('x-forwarded-for', currentXForwardedFor);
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
const deptActions = require(path.join(tmpBuildDir, 'actions/departments.js'));
const examActions = require(path.join(tmpBuildDir, 'actions/exams.js'));
const questionActions = require(path.join(tmpBuildDir, 'actions/questions.js'));
const attemptActions = require(path.join(tmpBuildDir, 'actions/attempts.js'));
const integrityActions = require(path.join(tmpBuildDir, 'actions/integrity.js'));
const studentExamLib = require(path.join(tmpBuildDir, 'lib/db/student-exams.js'));
const mailerLib = require(path.join(tmpBuildDir, 'lib/email/mailer.js'));
const challengeLib = require(path.join(tmpBuildDir, 'lib/auth-challenges.js'));
const { mysqlPool } = require(path.join(tmpBuildDir, 'db/mysql.js'));

const tlsCreds = generateLocalhostTlsCert(tmpBuildDir);
const webhookSink = startLocalEmailWebhook();
const smtpPlainSink = startLocalSmtpSink({ mode: 'plaintext' });
const smtpMissingStartTlsSink = startLocalSmtpSink({ mode: 'missing_starttls' });
const smtpRejectStartTlsSink = startLocalSmtpSink({ mode: 'reject_starttls' });
const smtpStartTlsSink = startLocalSmtpSink({ mode: 'starttls', tlsCreds });
const smtpImplicitTlsSink = startLocalSmtpSink({ mode: 'implicit_tls', tlsCreds });

const createdUserIds = [];
const createdDeptIds = [];
const createdExamIds = [];
const createdChallengeEmails = [];
const runTag = randomUUID().slice(0, 8);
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
  await Promise.all([
    new Promise((resolve) => webhookSink.server.listen(0, '127.0.0.1', resolve)),
    new Promise((resolve) => smtpPlainSink.server.listen(0, '127.0.0.1', resolve)),
    new Promise((resolve) => smtpMissingStartTlsSink.server.listen(0, '127.0.0.1', resolve)),
    new Promise((resolve) => smtpRejectStartTlsSink.server.listen(0, '127.0.0.1', resolve)),
    new Promise((resolve) => smtpStartTlsSink.server.listen(0, '127.0.0.1', resolve)),
    new Promise((resolve) => smtpImplicitTlsSink.server.listen(0, '127.0.0.1', resolve)),
  ]);
  const webhookUrl = `http://127.0.0.1:${webhookSink.server.address().port}/send`;

  serverProc = spawn(
    process.execPath,
    ['./node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(PORT)],
    {
      env: {
        ...process.env,
        MYSQL_DATABASE_URL: testDbUrl,
        BETTER_AUTH_URL: BASE_URL,
        NEXT_PUBLIC_APP_URL: BASE_URL,
        BETTER_AUTH_TRUSTED_ORIGINS: BASE_URL,
        EMAIL_PROVIDER: 'webhook',
        EMAIL_FROM: 'ExitExam Prep <noreply@test.local>',
        EMAIL_API_URL: webhookUrl,
        PORT: String(PORT),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }
  );

  const ready = await waitForServer(30000);
  assert(ready, `Next.js production server started cleanly on port ${PORT}`);
  if (!ready) throw new Error('Server failed to start');

  conn = await createConnection({ uri: testDbUrl, connectTimeout: 30000, timezone: 'Z' });

  // ── 1. Unconfigured email fails safely ─────────────────────────────────────
  clearEmailEnv();
  assert(
    mailerLib.isEmailDeliveryConfigured() === false,
    'Email delivery reports configured=false when no provider env vars exist'
  );
  const unconfiguredOtp = await challengeLib.issueStudentRegistrationOtp({
    email: `unconf-${runTag}@example.com`,
    fullName: 'Unconfigured Test',
    ipAddress: null,
  });
  const unconfiguredReset = await challengeLib.issuePasswordResetChallenge({
    email: `unconf-${runTag}@example.com`,
    ipAddress: null,
    appBaseUrl: BASE_URL,
  });
  assert(
    unconfiguredOtp.configured === false &&
      Boolean(unconfiguredOtp.error) &&
      unconfiguredReset.configured === false &&
      Boolean(unconfiguredReset.error),
    'Unconfigured email delivery rejects OTP & reset requests honestly without faking delivery'
  );

  // Also test unconfigured registration role guard & OTP consume fail-safe
  const unconfRoleEscalationFd = new FormData();
  unconfRoleEscalationFd.set('fullName', 'Escalation Attempt');
  unconfRoleEscalationFd.set('email', `escalate-${runTag}@example.com`);
  unconfRoleEscalationFd.set('password', 'Password123!');
  unconfRoleEscalationFd.set('role', 'admin');
  const escRegRes = await authActions.registerStudent(null, unconfRoleEscalationFd);
  const badOtpDirect = await challengeLib.verifyAndConsumeRegistrationOtp({
    email: `bypass-reg-${runTag}@example.com`,
    otp: '000000',
  });
  const [[escRegRow]] = await conn.query('SELECT id FROM `user` WHERE email = ?', [
    `escalate-${runTag}@example.com`,
  ]);
  assert(
    Boolean(escRegRes.error) && !badOtpDirect.valid && !escRegRow,
    'registerStudent blocks role escalation and OTP verification fails closed cleanly'
  );

  // ── 2. SMTP TLS Enforcement & STARTTLS Security Tests ──────────────────────
  const origNodeEnv = process.env.NODE_ENV;
  clearEmailEnv();
  process.env.EMAIL_PROVIDER = 'smtp';
  process.env.EMAIL_FROM = 'ExitExam Prep <noreply@test.local>';
  process.env.SMTP_HOST = 'smtp.remote.example.com';
  process.env.SMTP_PORT = '587';
  process.env.SMTP_SECURE = 'false';
  process.env.SMTP_REQUIRE_TLS = 'false';
  process.env.SMTP_ALLOW_INSECURE_LOCAL_TEST = 'true';
  const insecureRemoteCfg = mailerLib.resolveEmailConfig();
  assert(
    insecureRemoteCfg.configured === false && /remote/i.test(insecureRemoteCfg.reason || ''),
    'Insecure remote SMTP configuration is rejected even when SMTP_REQUIRE_TLS=false'
  );

  // Insecure localhost blocked in NODE_ENV=production or without explicit opt-in
  process.env.SMTP_HOST = '127.0.0.1';
  process.env.SMTP_PORT = String(smtpPlainSink.server.address().port);
  process.env.NODE_ENV = 'production';
  const prodPlainCfg = mailerLib.resolveEmailConfig();
  process.env.NODE_ENV = 'test';
  delete process.env.SMTP_ALLOW_INSECURE_LOCAL_TEST;
  const noOptInPlainCfg = mailerLib.resolveEmailConfig();
  assert(
    prodPlainCfg.configured === false && noOptInPlainCfg.configured === false,
    'Insecure localhost SMTP is rejected in production and without explicit test opt-in'
  );

  // Plaintext localhost test-only transport works ONLY with opt-in & no AUTH credentials
  process.env.SMTP_ALLOW_INSECURE_LOCAL_TEST = 'true';
  const plainTestSend = await mailerLib.sendTransactionalEmail({
    to: `smtp-plain-${runTag}@example.com`,
    subject: `Localhost Test ${runTag}`,
    text: `Plain local test ${runTag}`,
    html: `<p>${runTag}</p>`,
  });
  process.env.SMTP_USER = 'smtp-user';
  process.env.SMTP_PASS = 'smtp-secret';
  const authWithoutTlsCfg = mailerLib.resolveEmailConfig();
  assert(
    plainTestSend.sent === true &&
      smtpPlainSink.received.length === 1 &&
      authWithoutTlsCfg.configured === false &&
      /TLS/i.test(authWithoutTlsCfg.reason || ''),
    'Unauthenticated non-prod localhost opt-in works, while SMTP credentials without TLS are blocked'
  );

  // Missing STARTTLS: server omits STARTTLS -> abort BEFORE AUTH
  clearEmailEnv();
  process.env.EMAIL_PROVIDER = 'smtp';
  process.env.EMAIL_FROM = 'ExitExam Prep <noreply@test.local>';
  process.env.SMTP_HOST = '127.0.0.1';
  process.env.SMTP_PORT = String(smtpMissingStartTlsSink.server.address().port);
  process.env.SMTP_SECURE = 'false';
  process.env.SMTP_REQUIRE_TLS = 'true';
  process.env.SMTP_USER = 'testuser';
  process.env.SMTP_PASS = 'NeverSendCleartext!';
  process.env.SMTP_CA_CERT_FILE = tlsCreds.certPath;
  const missingStartTlsRes = await mailerLib.sendTransactionalEmail({
    to: `no-starttls-${runTag}@example.com`,
    subject: 'Missing STARTTLS',
    text: 'Body',
    html: '<p>Body</p>',
  });
  const missingAuthSent = smtpMissingStartTlsSink.observedCommands.some((c) => c.cmd === 'AUTH');
  assert(
    missingStartTlsRes.sent === false &&
      /STARTTLS/i.test(missingStartTlsRes.error || '') &&
      !missingAuthSent,
    'Missing STARTTLS aborts immediately without transmitting SMTP AUTH credentials'
  );

  // Rejected STARTTLS (454): abort BEFORE AUTH
  process.env.SMTP_PORT = String(smtpRejectStartTlsSink.server.address().port);
  const rejectStartTlsRes = await mailerLib.sendTransactionalEmail({
    to: `rej-starttls-${runTag}@example.com`,
    subject: 'Rejected STARTTLS',
    text: 'Body',
    html: '<p>Body</p>',
  });
  const rejectAuthSent = smtpRejectStartTlsSink.observedCommands.some((c) => c.cmd === 'AUTH');
  assert(
    rejectStartTlsRes.sent === false &&
      /454/.test(rejectStartTlsRes.error || '') &&
      !rejectAuthSent,
    'Rejected STARTTLS (454) never falls back to plaintext AUTH'
  );

  // Successful STARTTLS upgrade -> AUTH PLAIN strictly over TLS -> MIME delivery
  process.env.SMTP_PORT = String(smtpStartTlsSink.server.address().port);
  const startTlsRes = await mailerLib.sendTransactionalEmail({
    to: `ok-starttls-${runTag}@example.com`,
    subject: `STARTTLS Verified ${runTag}`,
    text: `Encrypted STARTTLS body ${runTag}`,
    html: `<p>${runTag}</p>`,
  });
  const authCmdRecord = smtpStartTlsSink.observedCommands.find((c) => c.cmd === 'AUTH');
  const startTlsCmdRecord = smtpStartTlsSink.observedCommands.find((c) => c.cmd === 'STARTTLS');
  assert(
    startTlsRes.sent === true &&
      startTlsCmdRecord?.encrypted === false &&
      authCmdRecord?.encrypted === true &&
      smtpStartTlsSink.received[0]?.authCommandEncrypted === true &&
      smtpStartTlsSink.received[0]?.rawData.includes(`Encrypted STARTTLS body ${runTag}`),
    'STARTTLS upgrades connection cleanly and transmits AUTH PLAIN strictly after TLS handshake'
  );

  // Implicit TLS (`SMTP_SECURE=true`)
  process.env.SMTP_PORT = String(smtpImplicitTlsSink.server.address().port);
  process.env.SMTP_SECURE = 'true';
  const implicitTlsRes = await mailerLib.sendTransactionalEmail({
    to: `ok-implicittls-${runTag}@example.com`,
    subject: `Implicit TLS ${runTag}`,
    text: `Implicit TLS body ${runTag}`,
    html: `<p>${runTag}</p>`,
  });
  assert(
    implicitTlsRes.sent === true &&
      smtpImplicitTlsSink.received[0]?.authCommandEncrypted === true &&
      smtpImplicitTlsSink.received[0]?.rawData.includes(`Implicit TLS body ${runTag}`),
    'Implicit TLS (`SMTP_SECURE=true`) negotiates TLS before AUTH and delivers message cleanly'
  );

  process.env.NODE_ENV = origNodeEnv;

  // Switch active mailer env to HTTP webhook for Part A & Part B runtime tests
  clearEmailEnv();
  process.env.EMAIL_PROVIDER = 'webhook';
  process.env.EMAIL_FROM = 'ExitExam Prep <noreply@test.local>';
  process.env.EMAIL_API_URL = webhookUrl;

  // Seed Part A users via isolated DB seed (NOT /api/auth/sign-up/email!)
  const admin = await seedTestUser({
    conn, baseUrl: BASE_URL, name: `P11 Admin ${runTag}`,
    email: `p11-adm-${runTag}@example.com`, username: `p11adm_${runTag}`,
    password: 'AdminPass123!', role: 'admin', extractSessionCookie,
  });
  const instA = await seedTestUser({
    conn, baseUrl: BASE_URL, name: `P11 InstA ${runTag}`,
    email: `p11-insta-${runTag}@example.com`, username: `p11ia_${runTag}`,
    password: 'InstPass123!', role: 'instructor', extractSessionCookie,
  });
  const instB = await seedTestUser({
    conn, baseUrl: BASE_URL, name: `P11 InstB ${runTag}`,
    email: `p11-instb-${runTag}@example.com`, username: `p11ib_${runTag}`,
    password: 'InstPass123!', role: 'instructor', extractSessionCookie,
  });
  const student1 = await seedTestUser({
    conn, baseUrl: BASE_URL, name: `P11 Stu ${runTag}`,
    email: `p11-stu-${runTag}@example.com`, username: `p11stu_${runTag}`,
    password: 'StudentPass123!', role: 'student', extractSessionCookie,
  });
  createdUserIds.push(admin.id, instA.id, instB.id, student1.id);

  // Setup department, instructor assignment, exam
  currentRequestCookie = admin.cookie;
  const deptFd = new FormData();
  deptFd.set('name', `P11 Dept ${runTag}`);
  deptFd.set('code', `P11${runTag.slice(0, 4).toUpperCase()}`);
  await deptActions.createDepartment(null, deptFd);
  const [[dept]] = await conn.query('SELECT id FROM `departments` WHERE code = ?', [
    `P11${runTag.slice(0, 4).toUpperCase()}`,
  ]);
  createdDeptIds.push(dept.id);

  await conn.query(
    'INSERT INTO `instructor_departments` (id, instructor_id, department_id) VALUES (?, ?, ?)',
    [randomUUID(), instA.id, dept.id]
  );
  currentRequestCookie = student1.cookie;
  await authActions.updateStudentDepartment(dept.id);

  currentRequestCookie = admin.cookie;
  const examFd = new FormData();
  examFd.set('title', `P11 Three-Strike Exam ${runTag}`);
  examFd.set('departmentId', dept.id);
  examFd.set('examType', 'exit_exam');
  examFd.set('examYear', '2026');
  examFd.set('durationMinutes', '20');
  examFd.set('maxAttempts', '2');
  examFd.set('passingScore', '50');
  const exRes = await examActions.createExam(null, examFd);
  createdExamIds.push(exRes.examId);

  const q1 = await questionActions.createQuestion(exRes.examId, {
    questionText: `P11 Question 1 (${runTag})`,
    points: 5,
    options: ['A', 'B', 'C', 'D'].map((k) => ({ optionKey: k, optionText: `Opt ${k}`, isCorrect: k === 'B' })),
  });
  await examActions.publishExam(exRes.examId);

  const [[q1OptB]] = await conn.query(
    'SELECT id FROM `question_options` WHERE question_id = ? AND option_key = "B"',
    [q1.questionId]
  );

  // ══════════════════════════════════════════════════════════════════════════════
  // PART A — THREE-STRIKE POLICY TESTS
  // ══════════════════════════════════════════════════════════════════════════════
  currentRequestCookie = student1.cookie;
  const start1 = await attemptActions.startExamAttempt(exRes.examId);
  const att1Id = start1.attemptId;
  await attemptActions.saveStudentAnswer(att1Id, q1.questionId, q1OptB.id);

  const s1 = await attemptActions.recordExamViolation(att1Id, 'fullscreen_exit', `p11_${runTag}_s1`, 'Exited fullscreen');
  assert(
    s1.success === true &&
      s1.violationCount === 1 &&
      s1.warningLevel === 'warning_1' &&
      s1.integrityStatus === 'warned' &&
      s1.terminated === false &&
      /Warning 1/i.test(s1.warningMessage || ''),
    'Strike 1 issues Warning 1 and keeps attempt active'
  );

  const s2 = await attemptActions.recordExamViolation(att1Id, 'tab_hidden', `p11_${runTag}_s2`, 'Tab switched');
  assert(
    s2.success === true &&
      s2.violationCount === 2 &&
      s2.warningLevel === 'final_warning_2' &&
      s2.integrityStatus === 'flagged_review' &&
      s2.terminated === false &&
      /FINAL WARNING/i.test(s2.warningMessage || ''),
    'Strike 2 issues Final Warning 2 and flags attempt without terminating yet'
  );

  const [raceA, raceB] = await Promise.all([
    studentExamLib.recordViolationForAttempt(att1Id, student1.id, {
      eventType: 'window_blur',
      clientEventId: `p11_${runTag}_s3a`,
      details: 'Focus lost race A',
    }),
    studentExamLib.recordViolationForAttempt(att1Id, student1.id, {
      eventType: 'navigation_attempt',
      clientEventId: `p11_${runTag}_s3b`,
      details: 'Navigation race B',
    }),
  ]);

  const [[att1Db]] = await conn.query(
    'SELECT status, integrity_status, violation_count, termination_reason, earned_marks, passed FROM `exam_attempts` WHERE id = ?',
    [att1Id]
  );
  const [auditLogsAtt1] = await conn.query(
    'SELECT action_type FROM `admin_activity_logs` WHERE entity_type = "exam_attempt" AND entity_id = ?',
    [att1Id]
  );
  const [violationRowsAtt1] = await conn.query(
    'SELECT id FROM `exam_violation_events` WHERE attempt_id = ?',
    [att1Id]
  );

  const exactlyOneTriggered =
    Number(raceA.deduplicated === false && raceA.terminated === true) +
      Number(raceB.deduplicated === false && raceB.terminated === true) ===
    1;

  assert(
    exactlyOneTriggered &&
      att1Db.status === 'terminated' &&
      att1Db.integrity_status === 'terminated' &&
      Number(att1Db.violation_count) === 3 &&
      Boolean(att1Db.termination_reason) &&
      att1Db.earned_marks === null &&
      Boolean(att1Db.passed) === false &&
      violationRowsAtt1.length === 3 &&
      auditLogsAtt1.length === 1 &&
      auditLogsAtt1[0].action_type === 'exam_attempt_terminated',
    'Strike 3 terminates immediately under concurrent race with zero duplicate audit logs or violation overflow'
  );

  const [[q1OptA]] = await conn.query(
    'SELECT id FROM `question_options` WHERE question_id = ? AND option_key = "A"',
    [q1.questionId]
  );
  const postTermSave = await attemptActions.saveStudentAnswer(att1Id, q1.questionId, q1OptA.id);
  const postTermFlag = await attemptActions.toggleQuestionFlag(att1Id, q1.questionId, true);
  const postTermSubmit = await attemptActions.submitExamAttempt(att1Id);
  const postTermSession = await attemptActions.getActiveAttemptSession(att1Id);
  const takeRedirectRes = await fetch(`${BASE_URL}/student/exams/${exRes.examId}/take`, {
    headers: { Cookie: student1.cookie },
    redirect: 'manual',
  });
  const takeRedirectHtml = await takeRedirectRes.text();
  const resultPageRes = await fetch(`${BASE_URL}/student/results/${att1Id}`, {
    headers: { Cookie: student1.cookie },
    redirect: 'manual',
  });
  const resultPageHtml = await resultPageRes.text();
  const [[savedAnswerAfterTerm]] = await conn.query(
    'SELECT selected_option_id FROM `student_answers` WHERE attempt_id = ? AND question_id = ?',
    [att1Id, q1.questionId]
  );

  const blockedTakePageRedirected =
    (takeRedirectRes.status === 307 &&
      (takeRedirectRes.headers.get('location') || '').includes(`/student/results/${att1Id}`)) ||
    (takeRedirectRes.status === 200 &&
      takeRedirectHtml.includes('NEXT_REDIRECT') &&
      takeRedirectHtml.includes(`/student/results/${att1Id}`) &&
      !takeRedirectHtml.includes('Question Navigator'));

  assert(
    postTermSave.terminated === true &&
      savedAnswerAfterTerm.selected_option_id === q1OptB.id &&
      postTermFlag.terminated === true &&
      postTermSubmit.terminated === true &&
      postTermSession.finalizedAttemptId === att1Id &&
      postTermSession.terminated === true &&
      blockedTakePageRedirected &&
      resultPageRes.status === 200 &&
      resultPageHtml.includes('Examination Attempt Terminated') &&
      resultPageHtml.includes('Terminated on strike'),
    'Terminated attempt blocks answer saves, flag edits, submission manipulation, and resume, and renders termination reason on result page'
  );

  const start2Blocked = await attemptActions.startExamAttempt(exRes.examId);
  assert(
    Boolean(
      start2Blocked.error && /terminated|explicitly authorize a retake/i.test(start2Blocked.error)
    ),
    'Terminated attempt blocks starting Attempt #2 until staff explicitly authorizes a retake'
  );

  currentRequestCookie = admin.cookie;
  const auth2 = await integrityActions.authorizeAdditionalExamAttempt({
    examId: exRes.examId,
    studentId: student1.id,
    sourceAttemptId: att1Id,
    reason: 'Phase 11 verification: authorized post-termination retake attempt #2',
    additionalAttempts: 1,
  });
  assert(
    auth2.success === true,
    'Admin can explicitly authorize a retake after a terminated attempt'
  );

  currentRequestCookie = student1.cookie;
  const start2 = await attemptActions.startExamAttempt(exRes.examId);
  assert(
    start2.success === true && start2.attemptId !== att1Id && start2.resumed === false,
    'Authorized retake after termination creates a new attempt (#2) instead of resuming terminated Attempt #1'
  );
  await attemptActions.recordExamViolation(start2.attemptId, 'tab_hidden', `p11_${runTag}_2_1`);
  await attemptActions.recordExamViolation(start2.attemptId, 'tab_hidden', `p11_${runTag}_2_2`);
  await attemptActions.recordExamViolation(start2.attemptId, 'tab_hidden', `p11_${runTag}_2_3`);

  const start3Blocked = await attemptActions.startExamAttempt(exRes.examId);
  assert(
    Boolean(start3Blocked.error && /terminated|explicitly authorize a retake/i.test(start3Blocked.error)),
    'Second terminated attempt again requires explicit staff authorization before another attempt'
  );

  currentRequestCookie = admin.cookie;
  const admRev = await examActions.listExamIntegrityReviews(exRes.examId);
  currentRequestCookie = instA.cookie;
  const instARev = await examActions.listExamIntegrityReviews(exRes.examId);
  currentRequestCookie = instB.cookie;
  const instBRev = await examActions.listExamIntegrityReviews(exRes.examId);
  const instADetailHtml = await (
    await fetch(`${BASE_URL}/instructor/exams/${exRes.examId}`, {
      headers: { Cookie: instA.cookie },
      redirect: 'manual',
    })
  ).text();

  assert(
    admRev.review?.attempts.length === 2 &&
      admRev.review.attempts[0].status === 'terminated' &&
      Boolean(admRev.review.attempts[0].terminationReason) &&
      instARev.review?.attempts.length === 2 &&
      Boolean(instBRev.error && /unauthorized/i.test(instBRev.error)) &&
      instADetailHtml.includes('Termination Reason:'),
    'Admin and assigned Instructor can review terminated attempts & termination reasons within department scope'
  );

  // ══════════════════════════════════════════════════════════════════════════════
  // PART B — OTP, X-FORWARDED-FOR, RATE LIMITS, USERNAME LOGIN & PASSWORD RESET
  // ══════════════════════════════════════════════════════════════════════════════
  const bypassSignUpRes = await fetch(`${BASE_URL}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
    body: JSON.stringify({
      name: 'Bypass Attempt',
      email: `bypass-${runTag}@example.com`,
      password: 'Password123!',
    }),
  });
  assert(
    bypassSignUpRes.status >= 400,
    'Direct /api/auth/sign-up/email bypass is rejected unconditionally',
    `status=${bypassSignUpRes.status}`
  );

  // Proxy header trust check: untrusted proxy ignores XFF -> requested_ip IS NULL
  delete process.env.AUTH_TRUST_PROXY;
  currentXForwardedFor = '203.0.113.99';
  const untrustedProxyEmail = `p11-xff-off-${runTag}@example.com`;
  createdChallengeEmails.push(untrustedProxyEmail);
  const xffOffFd = new FormData();
  xffOffFd.set('fullName', `XFF Off ${runTag}`);
  xffOffFd.set('email', untrustedProxyEmail);
  xffOffFd.set('password', 'StudentPass123!');
  await authActions.requestRegistrationOtp(xffOffFd);
  const [[xffOffRow]] = await conn.query(
    'SELECT requested_ip FROM `auth_challenges` WHERE identifier = ? ORDER BY created_at DESC LIMIT 1',
    [untrustedProxyEmail]
  );

  // Trusted proxy uses rightmost hop (ignoring left client-spoofed hop)
  process.env.AUTH_TRUST_PROXY = 'true';
  currentXForwardedFor = '198.51.100.1, 203.0.113.42';
  const trustedProxyEmail = `p11-xff-on-${runTag}@example.com`;
  createdChallengeEmails.push(trustedProxyEmail);
  const xffOnFd = new FormData();
  xffOnFd.set('fullName', `XFF On ${runTag}`);
  xffOnFd.set('email', trustedProxyEmail);
  xffOnFd.set('password', 'StudentPass123!');
  await authActions.requestRegistrationOtp(xffOnFd);
  const [[xffOnRow]] = await conn.query(
    'SELECT requested_ip FROM `auth_challenges` WHERE identifier = ? ORDER BY created_at DESC LIMIT 1',
    [trustedProxyEmail]
  );
  delete process.env.AUTH_TRUST_PROXY;

  assert(
    xffOffRow?.requested_ip === null && xffOnRow?.requested_ip === '203.0.113.42',
    'Spoofed X-Forwarded-For is ignored when AUTH_TRUST_PROXY is false and uses rightmost hop when enabled'
  );

  // Rate limit before username probing in requestRegistrationOtp
  const probeEmail = `p11-probe-${runTag}@example.com`;
  createdChallengeEmails.push(probeEmail);
  const probeFd = new FormData();
  probeFd.set('fullName', `Probe ${runTag}`);
  probeFd.set('email', probeEmail);
  probeFd.set('username', student1.username); // existing username
  probeFd.set('password', 'StudentPass123!');
  const probe1 = await authActions.requestRegistrationOtp(probeFd);
  const probe2 = await authActions.requestRegistrationOtp(probeFd);
  assert(
    Boolean(probe1.error && /taken/i.test(probe1.error)) &&
      Boolean(probe2.error && /wait/i.test(probe2.error)),
    'Registration OTP rate limits and cooldown apply even when username is already taken'
  );

  // HTTP /api/auth/is-username-available rate limit enforcement
  let hitUsernameEndpointRateLimit = false;
  for (let i = 0; i < 15; i++) {
    const r = await fetch(`${BASE_URL}/api/auth/is-username-available`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
      body: JSON.stringify({ username: `check_${runTag}_${i}` }),
    });
    if (r.status === 429) {
      hitUsernameEndpointRateLimit = true;
      break;
    }
  }
  assert(
    hitUsernameEndpointRateLimit,
    'Public /api/auth/is-username-available endpoint enforces rate limit (429)'
  );

  // Full OTP registration, brute force, expiry, replay, anti-enum, username login & reset
  process.env.AUTH_RESEND_COOLDOWN_SECONDS = '60';
  process.env.AUTH_OTP_EXPIRES_SECONDS = '600';

  const newStuEmail = `p11-otp-${runTag}@example.com`;
  const newStuUsername = `stu.otp_${runTag}`;
  const newStuPass = 'OtpStudent123!';
  createdChallengeEmails.push(newStuEmail);

  const otpFd1 = new FormData();
  otpFd1.set('fullName', `OTP Student ${runTag}`);
  otpFd1.set('email', newStuEmail);
  otpFd1.set('username', newStuUsername);
  otpFd1.set('password', newStuPass);
  otpFd1.set('departmentId', dept.id);

  const otpReq1 = await authActions.requestRegistrationOtp(otpFd1);
  const deliveredMail1 = webhookSink.received.find((m) => m.to === newStuEmail);
  const otpCode1 = deliveredMail1?.text?.match(/Verification Code:\s*(\d{6})/)?.[1];

  const [[storedOtpRow]] = await conn.query(
    'SELECT id, secret_hash FROM `auth_challenges` WHERE purpose = "registration_otp" AND identifier = ? ORDER BY created_at DESC LIMIT 1',
    [newStuEmail]
  );
  const otpCooldownRes = await authActions.requestRegistrationOtp(otpFd1);

  assert(
    otpReq1.success === true &&
      Boolean(otpCode1) &&
      Boolean(storedOtpRow?.secret_hash) &&
      !deliveredMail1.text.includes(storedOtpRow.secret_hash) &&
      storedOtpRow.secret_hash !== otpCode1 &&
      Boolean(otpCooldownRes.error && /wait/i.test(otpCooldownRes.error)),
    'Registration OTP delivered via transactional email, HMAC-hashed in DB, and enforces resend cooldown'
  );

  for (let i = 0; i < 5; i++) {
    await challengeLib.verifyAndConsumeRegistrationOtp({
      email: newStuEmail,
      otp: '000001',
    });
  }
  const lockedResult = await challengeLib.verifyAndConsumeRegistrationOtp({
    email: newStuEmail,
    otp: otpCode1,
  });
  assert(
    !lockedResult.valid && Boolean(lockedResult.error && /locked|used|invalid|request a new/i.test(lockedResult.error)),
    'OTP brute-force protection locks challenge after 5 failed guesses even if real OTP is tried next'
  );

  await conn.query(
    'UPDATE `auth_challenges` SET last_sent_at = UTC_TIMESTAMP() - INTERVAL 120 SECOND WHERE identifier = ?',
    [newStuEmail]
  );
  const otpReq2 = await authActions.requestRegistrationOtp(otpFd1);
  const mail2 = webhookSink.received.filter((m) => m.to === newStuEmail).at(-1);
  const otpCode2 = mail2?.text?.match(/Verification Code:\s*(\d{6})/)?.[1];

  await conn.query(
    'UPDATE `auth_challenges` SET expires_at = UTC_TIMESTAMP() - INTERVAL 10 SECOND WHERE purpose = "registration_otp" AND identifier = ? AND used_at IS NULL',
    [newStuEmail]
  );
  const expiredOtpRes = await challengeLib.verifyAndConsumeRegistrationOtp({
    email: newStuEmail,
    otp: otpCode2,
  });
  assert(
    otpReq2.success === true && !expiredOtpRes.valid && Boolean(expiredOtpRes.error && /expired/i.test(expiredOtpRes.error)),
    'Expired registration OTP is rejected'
  );

  await conn.query(
    'UPDATE `auth_challenges` SET last_sent_at = UTC_TIMESTAMP() - INTERVAL 120 SECOND WHERE identifier = ?',
    [newStuEmail]
  );
  const otpReq3 = await authActions.requestRegistrationOtp(otpFd1);
  const mail3 = webhookSink.received.filter((m) => m.to === newStuEmail).at(-1);
  const otpCode3 = mail3?.text?.match(/Verification Code:\s*(\d{6})/)?.[1];
  const otpConsumeValid = await challengeLib.verifyAndConsumeRegistrationOtp({
    email: newStuEmail,
    otp: otpCode3,
  });
  const otpConsumeReplay = await challengeLib.verifyAndConsumeRegistrationOtp({
    email: newStuEmail,
    otp: otpCode3,
  });

  const regGoodFd = new FormData();
  regGoodFd.set('fullName', `Student ${runTag}`);
  regGoodFd.set('email', newStuEmail);
  regGoodFd.set('username', newStuUsername);
  regGoodFd.set('password', newStuPass);
  regGoodFd.set('departmentId', dept.id);

  const regSuccess = await authActions.registerStudent(null, regGoodFd);
  const [[createdOtpUser]] = await conn.query(
    'SELECT u.id, u.username, u.email_verified, p.role FROM `user` u JOIN `profiles` p ON p.id = u.id WHERE u.email = ?',
    [newStuEmail]
  );
  if (createdOtpUser?.id) createdUserIds.push(createdOtpUser.id);
  createdChallengeEmails.push(newStuUsername.toLowerCase());

  const countBeforeEnum = webhookSink.received.length;
  await conn.query(
    'UPDATE `auth_challenges` SET last_sent_at = UTC_TIMESTAMP() - INTERVAL 120 SECOND WHERE identifier = ?',
    [newStuEmail]
  );
  const enumFd = new FormData();
  enumFd.set('fullName', `OTP Student ${runTag}`);
  enumFd.set('email', newStuEmail);
  enumFd.set('username', `unused_${runTag}`);
  enumFd.set('password', newStuPass);
  const existingEmailOtpRes = await authActions.requestRegistrationOtp(enumFd);
  const countAfterEnum = webhookSink.received.length;

  assert(
    otpReq3.success === true &&
      otpConsumeValid.valid === true &&
      otpConsumeReplay.valid === false &&
      regSuccess.success === true &&
      Boolean(regSuccess.recoveryCode) &&
      createdOtpUser?.username === newStuUsername.toLowerCase() &&
      createdOtpUser?.role === 'student' &&
      existingEmailOtpRes.success === true &&
      existingEmailOtpRes.message === otpReq3.message &&
      countBeforeEnum === countAfterEnum,
    'Student registration succeeds without email OTP, creates strictly student with recovery code, and preserves OTP challenge replay & anti-enumeration'
  );

  // Username & email login + suspended restriction
  const usernameHttpRes = await fetch(`${BASE_URL}/api/auth/sign-in/username`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
    body: JSON.stringify({ username: newStuUsername, password: newStuPass }),
  });
  const usernameCookie = extractSessionCookie(usernameHttpRes);

  const badLoginFd = new FormData();
  badLoginFd.set('identifier', 'unknown_user_xyz');
  badLoginFd.set('password', 'WrongPass123!');
  const badLoginRes = await authActions.loginUser(null, badLoginFd);

  const goodUsernameActionFd = new FormData();
  goodUsernameActionFd.set('identifier', newStuUsername);
  goodUsernameActionFd.set('password', newStuPass);
  const goodUsernameActionRes = await authActions.loginUser(null, goodUsernameActionFd);

  await conn.query("UPDATE `profiles` SET account_status = 'suspended' WHERE id = ?", [createdOtpUser.id]);
  const suspendedUsernameHttpRes = await fetch(`${BASE_URL}/api/auth/sign-in/username`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
    body: JSON.stringify({ username: newStuUsername, password: newStuPass }),
  });
  await conn.query("UPDATE `profiles` SET account_status = 'active' WHERE id = ?", [createdOtpUser.id]);

  assert(
    usernameHttpRes.status === 200 &&
      Boolean(usernameCookie) &&
      goodUsernameActionRes.success === true &&
      Boolean(badLoginRes.error && !/found|exist/i.test(badLoginRes.error)) &&
      suspendedUsernameHttpRes.status === 403 &&
      !extractSessionCookie(suspendedUsernameHttpRes),
    'Username & email login succeed for active users, hide enumeration on errors, and block suspended accounts'
  );

  // Password reset anti-enumeration, expiration, single-use & session revocation
  const nonExistentEmail = `nobody-${runTag}@example.com`;
  createdChallengeEmails.push(nonExistentEmail);
  const mailCountBeforeUnknownReset = webhookSink.received.length;
  const resetReqUnknownFd = new FormData();
  resetReqUnknownFd.set('email', nonExistentEmail);
  const resetReqUnknownRes = await authActions.requestPasswordReset(null, resetReqUnknownFd);
  const mailCountAfterUnknownReset = webhookSink.received.length;

  const resetReqActiveFd = new FormData();
  resetReqActiveFd.set('email', newStuEmail);
  const resetReqActiveRes = await authActions.requestPasswordReset(null, resetReqActiveFd);
  const resetMail = webhookSink.received.filter((m) => m.to === newStuEmail).at(-1);
  const resetToken1 = resetMail?.text?.match(/Reset Token:\s*(\S+)/)?.[1];

  await conn.query(
    'UPDATE `auth_challenges` SET expires_at = UTC_TIMESTAMP() - INTERVAL 10 SECOND WHERE purpose = "password_reset" AND identifier = ? AND used_at IS NULL',
    [newStuEmail]
  );
  const expiredResetFd = new FormData();
  expiredResetFd.set('email', newStuEmail);
  expiredResetFd.set('token', resetToken1);
  expiredResetFd.set('password', 'NewResetPass123!');
  expiredResetFd.set('confirmPassword', 'NewResetPass123!');
  const expiredResetRes = await authActions.resetPasswordWithToken(null, expiredResetFd);

  await conn.query(
    'UPDATE `auth_challenges` SET last_sent_at = UTC_TIMESTAMP() - INTERVAL 120 SECOND WHERE purpose = "password_reset" AND identifier = ?',
    [newStuEmail]
  );
  const resetReqActive2Res = await authActions.requestPasswordReset(null, resetReqActiveFd);
  const resetMail2 = webhookSink.received.filter((m) => m.to === newStuEmail).at(-1);
  const resetToken2 = resetMail2?.text?.match(/Reset Token:\s*(\S+)/)?.[1];

  const [[activeSessionsBeforeReset]] = await conn.query(
    'SELECT COUNT(*) AS cnt FROM `session` WHERE user_id = ?',
    [createdOtpUser.id]
  );

  const confirmResetFd = new FormData();
  confirmResetFd.set('email', newStuEmail);
  confirmResetFd.set('token', resetToken2);
  confirmResetFd.set('password', 'FreshPass987!');
  confirmResetFd.set('confirmPassword', 'FreshPass987!');
  const confirmResetRes = await authActions.resetPasswordWithToken(null, confirmResetFd);
  const replayResetRes = await authActions.resetPasswordWithToken(null, confirmResetFd);

  const [[activeSessionsAfterReset]] = await conn.query(
    'SELECT COUNT(*) AS cnt FROM `session` WHERE user_id = ?',
    [createdOtpUser.id]
  );

  const oldPwdLogin = await fetch(`${BASE_URL}/api/auth/sign-in/username`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
    body: JSON.stringify({ username: newStuUsername, password: newStuPass }),
  });
  const newPwdLogin = await fetch(`${BASE_URL}/api/auth/sign-in/username`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
    body: JSON.stringify({ username: newStuUsername, password: 'FreshPass987!' }),
  });

  assert(
    resetReqUnknownRes.success === true &&
      resetReqActiveRes.success === true &&
      resetReqUnknownRes.message === resetReqActiveRes.message &&
      mailCountBeforeUnknownReset === mailCountAfterUnknownReset &&
      Boolean(resetToken1) &&
      Boolean(expiredResetRes.error && /expired/i.test(expiredResetRes.error)) &&
      resetReqActive2Res.success === true &&
      Number(activeSessionsBeforeReset.cnt) >= 1 &&
      confirmResetRes.success === true &&
      Number(activeSessionsAfterReset.cnt) === 0 &&
      Boolean(replayResetRes.error) &&
      oldPwdLogin.status === 401 &&
      newPwdLogin.status === 200 &&
      Boolean(extractSessionCookie(newPwdLogin)),
    'Password reset enforces anti-enumeration, expiration, single-use, session revocation, and credential update'
  );
} catch (err) {
  console.error('❌ Verification error:', err instanceof Error ? err.stack || err.message : err);
  failed++;
} finally {
  clearEmailEnv();
  if (conn) {
    for (const examId of createdExamIds) {
      await conn.query('DELETE FROM `admin_activity_logs` WHERE entity_type = "exam_attempt" AND JSON_EXTRACT(details, "$.examId") = ?', [examId]).catch(() => {});
      await conn.query('DELETE FROM `exam_attempts` WHERE exam_id = ?', [examId]).catch(() => {});
      await conn.query('DELETE FROM `admin_activity_logs` WHERE entity_id = ?', [examId]).catch(() => {});
      await conn.query('DELETE FROM `exams` WHERE id = ?', [examId]).catch(() => {});
    }
    for (const email of createdChallengeEmails) {
      await conn.query('DELETE FROM `auth_challenges` WHERE identifier = ?', [email]).catch(() => {});
    }
    for (const uid of createdUserIds) {
      await conn.query('DELETE FROM `admin_activity_logs` WHERE admin_id = ? OR entity_id = ?', [uid, uid]).catch(() => {});
      await conn.query('DELETE FROM `user` WHERE id = ?', [uid]).catch(() => {});
    }
    for (const did of createdDeptIds) {
      await conn.query('DELETE FROM `admin_activity_logs` WHERE entity_id = ?', [did]).catch(() => {});
      await conn.query('DELETE FROM `departments` WHERE id = ?', [did]).catch(() => {});
    }
    await conn.end();
  }
  await mysqlPool.end().catch(() => {});
  if (serverProc) serverProc.kill('SIGTERM');
  for (const s of [
    webhookSink.server,
    smtpPlainSink.server,
    smtpMissingStartTlsSink.server,
    smtpRejectStartTlsSink.server,
    smtpStartTlsSink.server,
    smtpImplicitTlsSink.server,
  ]) {
    s.close();
  }
  fs.rmSync(tmpBuildDir, { recursive: true, force: true });
}

console.log('\n════════════════════════════════════════════════════════════════');
console.log('  Phase 11 — Security Remediation & Regression Suite');
console.log('════════════════════════════════════════════════════════════════');
results.forEach((r) => console.log(r));
console.log(`\n  Total: ${passed + failed}  |  PASSED: ${passed}  |  FAILED: ${failed}`);
console.log('════════════════════════════════════════════════════════════════\n');

process.exit(failed > 0 ? 1 : 0);
