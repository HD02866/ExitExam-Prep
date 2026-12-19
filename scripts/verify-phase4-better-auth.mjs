/**
 * Phase B4 — Better Auth + MySQL + RBAC End-to-End Verification Suite
 *
 * Spawns a temporary Next.js production server bound to `exitexam_migration_test`
 * (keeping `exitexam_prep` 100% untouched), exercises real HTTP auth & RBAC flows,
 * verifies MySQL session/account/profile state, cleans up all synthetic records,
 * and terminates the server cleanly.
 */
import { spawn } from 'child_process';
import { createConnection } from 'mysql2/promise';
import { config } from 'dotenv';
import { randomUUID } from 'crypto';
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
      // keep polling until ready
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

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

const createdEmails = [];
let conn;

try {
  const ready = await waitForServer(30000);
  assert(ready, 'Next.js production server started and /api/auth/get-session responded');
  if (!ready) {
    console.error('Server logs:\n', serverLogs);
    throw new Error('Server failed to start in time');
  }

  conn = await createConnection({ uri: testDbUrl, connectTimeout: 30000 });

  // ── 1. Unauthenticated route protection ─────────────────────────────────────
  for (const protectedPath of ['/admin', '/instructor', '/student']) {
    const res = await fetch(`${BASE_URL}${protectedPath}`, { redirect: 'manual' });
    const loc = res.headers.get('location') || '';
    assert(
      res.status >= 300 && res.status < 400 && loc.includes('/login'),
      `Unauthenticated GET ${protectedPath} redirects to /login`,
      `status=${res.status}, location=${loc}`
    );
  }

  const unauthSessionRes = await fetch(`${BASE_URL}/api/auth/get-session`);
  const unauthSessionJson = await unauthSessionRes.json();
  assert(
    unauthSessionRes.status === 200 && unauthSessionJson === null,
    'Unauthenticated GET /api/auth/get-session returns null'
  );

  // ── 2. Forged cookie rejection ──────────────────────────────────────────────
  const forgedRes = await fetch(`${BASE_URL}/admin`, {
    headers: { Cookie: 'exitexam.session_token=forged.invalid.token' },
    redirect: 'manual',
  });
  assert(
    forgedRes.status >= 300 &&
      forgedRes.status < 400 &&
      (forgedRes.headers.get('location') || '').includes('/login'),
    'Forged session cookie on GET /admin is rejected and redirected to /login',
    `status=${forgedRes.status}, loc=${forgedRes.headers.get('location')}`
  );

  // ── 3. Unconditional /sign-up/email block + isolated seeded student verification ──
  const studentEmail = `b4-student-${randomUUID().slice(0, 8)}@example.com`;
  const studentPassword = 'StudentPass123!';
  createdEmails.push(studentEmail);

  const directSignUpRes = await fetch(`${BASE_URL}/api/auth/sign-up/email`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: BASE_URL,
    },
    body: JSON.stringify({
      name: 'B4 Direct Bypass Attempt',
      email: studentEmail,
      password: studentPassword,
      role: 'admin',
    }),
  });
  const [[unverifiedRow]] = await conn.query(
    'SELECT id FROM `user` WHERE email = ?',
    [studentEmail]
  );
  assert(
    directSignUpRes.status >= 400 && !extractSessionCookie(directSignUpRes) && !unverifiedRow,
    'Direct /api/auth/sign-up/email is unconditionally blocked even when email provider is unconfigured',
    `status=${directSignUpRes.status}`
  );

  const seededStu = await seedTestUser({
    conn,
    baseUrl: BASE_URL,
    name: 'B4 Test Student',
    email: studentEmail,
    password: studentPassword,
    role: 'student',
    extractSessionCookie,
  });
  const studentCookie = seededStu.cookie;
  const studentUserId = seededStu.id;

  const [[studentProfile]] = await conn.query(
    'SELECT id, role, account_status FROM `profiles` WHERE id = ?',
    [studentUserId]
  );
  assert(
    studentProfile?.role === 'student' &&
      studentProfile?.account_status === 'active' &&
      Boolean(studentCookie),
    'Seeded student authenticates via Better Auth and issues HttpOnly session cookie',
    JSON.stringify(studentProfile)
  );

  const [[studentAccount]] = await conn.query(
    'SELECT password, provider_id FROM `account` WHERE user_id = ?',
    [studentUserId]
  );
  assert(
    Boolean(studentAccount?.password) &&
      studentAccount.password !== studentPassword &&
      studentAccount.password.includes(':'),
    'Password stored hashed (scrypt) in account.password, never plaintext'
  );

  let dupEmailRejected = false;
  try {
    await conn.query(
      'INSERT INTO `user` (id, name, email, email_verified) VALUES (?, ?, ?, 1)',
      [randomUUID(), 'Duplicate User', studentEmail]
    );
  } catch (err) {
    dupEmailRejected = err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062;
  }
  assert(
    dupEmailRejected,
    'Duplicate email user creation is rejected at DB uniqueness constraint'
  );

  // ── 4. Session persistence & Student route access ───────────────────────────
  const sessionCheck1 = await fetch(`${BASE_URL}/api/auth/get-session`, {
    headers: { Cookie: studentCookie },
  });
  const sessionJson1 = await sessionCheck1.json();
  assert(
    sessionJson1?.user?.id === studentUserId && Boolean(sessionJson1?.session?.expiresAt),
    'Session persists across requests and exposes expiresAt'
  );

  const studentDashRes = await fetch(`${BASE_URL}/student`, {
    headers: { Cookie: studentCookie },
    redirect: 'manual',
  });
  assert(
    studentDashRes.status === 200,
    'Authenticated active student can access GET /student',
    `status=${studentDashRes.status}`
  );

  // Student blocked from Admin & Instructor
  const stuToAdmin = await fetch(`${BASE_URL}/admin`, {
    headers: { Cookie: studentCookie },
    redirect: 'manual',
  });
  assert(
    stuToAdmin.status >= 300 && (stuToAdmin.headers.get('location') || '').endsWith('/student'),
    'Student blocked from GET /admin and redirected to /student',
    `status=${stuToAdmin.status}, loc=${stuToAdmin.headers.get('location')}`
  );

  const stuToInst = await fetch(`${BASE_URL}/instructor`, {
    headers: { Cookie: studentCookie },
    redirect: 'manual',
  });
  assert(
    stuToInst.status >= 300 && (stuToInst.headers.get('location') || '').endsWith('/student'),
    'Student blocked from GET /instructor and redirected to /student',
    `status=${stuToInst.status}, loc=${stuToInst.headers.get('location')}`
  );

  // ── 5. Logout & session invalidation ────────────────────────────────────────
  const signOutRes = await fetch(`${BASE_URL}/api/auth/sign-out`, {
    method: 'POST',
    headers: { Cookie: studentCookie, Origin: BASE_URL },
  });
  assert(signOutRes.status === 200, 'POST /api/auth/sign-out succeeds', `status=${signOutRes.status}`);

  const [[{ remainingSessions }]] = await conn.query(
    'SELECT COUNT(*) AS remainingSessions FROM `session` WHERE user_id = ?',
    [studentUserId]
  );
  assert(Number(remainingSessions) === 0, 'Session row deleted from MySQL after logout');

  const postLogoutSessionRes = await fetch(`${BASE_URL}/api/auth/get-session`, {
    headers: { Cookie: studentCookie },
  });
  const postLogoutJson = await postLogoutSessionRes.json();
  assert(postLogoutJson === null, 'Replayed cookie after logout returns null session');

  const postLogoutRouteRes = await fetch(`${BASE_URL}/student`, {
    headers: { Cookie: studentCookie },
    redirect: 'manual',
  });
  assert(
    postLogoutRouteRes.status >= 300 &&
      (postLogoutRouteRes.headers.get('location') || '').includes('/login'),
    'Replayed cookie after logout cannot access GET /student (redirects to /login)',
    `status=${postLogoutRouteRes.status}, loc=${postLogoutRouteRes.headers.get('location')}`
  );

  // ── 6. Incorrect credentials & valid login ──────────────────────────────────
  const badPassRes = await fetch(`${BASE_URL}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
    body: JSON.stringify({ email: studentEmail, password: 'WrongPassword999!' }),
  });
  assert(
    badPassRes.status === 401 && !extractSessionCookie(badPassRes),
    'Incorrect password rejected (401) with no session cookie issued',
    `status=${badPassRes.status}`
  );

  const badEmailRes = await fetch(`${BASE_URL}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
    body: JSON.stringify({ email: 'nonexistent-b4@example.com', password: studentPassword }),
  });
  assert(
    badEmailRes.status === 401 && !extractSessionCookie(badEmailRes),
    'Non-existent email rejected (401)',
    `status=${badEmailRes.status}`
  );

  const goodLoginRes = await fetch(`${BASE_URL}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
    body: JSON.stringify({ email: studentEmail, password: studentPassword }),
  });
  const goodLoginCookie = extractSessionCookie(goodLoginRes);
  assert(
    goodLoginRes.status === 200 && Boolean(goodLoginCookie),
    'Valid credentials login succeeds and creates persistent session cookie',
    `status=${goodLoginRes.status}`
  );

  // ── 7. Suspended account rejection ──────────────────────────────────────────
  await conn.query("UPDATE `profiles` SET account_status = 'suspended' WHERE id = ?", [studentUserId]);
  const suspendedLoginRes = await fetch(`${BASE_URL}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE_URL },
    body: JSON.stringify({ email: studentEmail, password: studentPassword }),
  });
  assert(
    suspendedLoginRes.status === 403 && !extractSessionCookie(suspendedLoginRes),
    'Suspended account login rejected (403) by session.create.before hook',
    `status=${suspendedLoginRes.status}`
  );

  // Suspended user with existing cookie also blocked by server layout
  const suspendedRouteRes = await fetch(`${BASE_URL}/student`, {
    headers: { Cookie: goodLoginCookie },
    redirect: 'manual',
  });
  assert(
    suspendedRouteRes.status >= 300 &&
      (suspendedRouteRes.headers.get('location') || '').includes('/login'),
    'Existing cookie for newly suspended account is blocked on GET /student',
    `status=${suspendedRouteRes.status}, loc=${suspendedRouteRes.headers.get('location')}`
  );

  // ── 8. Instructor-only access verification ──────────────────────────────────
  const instEmail = `b4-instructor-${randomUUID().slice(0, 8)}@example.com`;
  const instPassword = 'InstructorPass123!';
  createdEmails.push(instEmail);

  const seededInst = await seedTestUser({
    conn,
    baseUrl: BASE_URL,
    name: 'B4 Instructor',
    email: instEmail,
    password: instPassword,
    role: 'instructor',
    extractSessionCookie,
  });
  const instCookie = seededInst.cookie;

  const instDashRes = await fetch(`${BASE_URL}/instructor`, {
    headers: { Cookie: instCookie },
    redirect: 'manual',
  });
  assert(instDashRes.status === 200, 'Instructor can access GET /instructor', `status=${instDashRes.status}`);

  const instToAdmin = await fetch(`${BASE_URL}/admin`, {
    headers: { Cookie: instCookie },
    redirect: 'manual',
  });
  assert(
    instToAdmin.status >= 300 && (instToAdmin.headers.get('location') || '').endsWith('/instructor'),
    'Instructor blocked from GET /admin and redirected to /instructor',
    `status=${instToAdmin.status}, loc=${instToAdmin.headers.get('location')}`
  );

  const instToStudent = await fetch(`${BASE_URL}/student`, {
    headers: { Cookie: instCookie },
    redirect: 'manual',
  });
  assert(
    instToStudent.status >= 300 && (instToStudent.headers.get('location') || '').endsWith('/instructor'),
    'Instructor blocked from GET /student and redirected to /instructor',
    `status=${instToStudent.status}, loc=${instToStudent.headers.get('location')}`
  );

  // ── 9. Admin-only access verification ───────────────────────────────────────
  const adminEmail = `b4-admin-${randomUUID().slice(0, 8)}@example.com`;
  const adminPassword = 'AdminPass123!';
  createdEmails.push(adminEmail);

  const seededAdmin = await seedTestUser({
    conn,
    baseUrl: BASE_URL,
    name: 'B4 Admin',
    email: adminEmail,
    password: adminPassword,
    role: 'admin',
    extractSessionCookie,
  });
  const adminCookie = seededAdmin.cookie;

  const adminDashRes = await fetch(`${BASE_URL}/admin`, {
    headers: { Cookie: adminCookie },
    redirect: 'manual',
  });
  assert(adminDashRes.status === 200, 'Admin can access GET /admin', `status=${adminDashRes.status}`);

  const adminUsersRes = await fetch(`${BASE_URL}/admin/users`, {
    headers: { Cookie: adminCookie },
    redirect: 'manual',
  });
  assert(adminUsersRes.status === 200, 'Admin can access GET /admin/users', `status=${adminUsersRes.status}`);

  const adminToInst = await fetch(`${BASE_URL}/instructor`, {
    headers: { Cookie: adminCookie },
    redirect: 'manual',
  });
  assert(adminToInst.status === 200, 'Admin can access GET /instructor', `status=${adminToInst.status}`);

  const adminToStu = await fetch(`${BASE_URL}/student`, {
    headers: { Cookie: adminCookie },
    redirect: 'manual',
  });
  assert(adminToStu.status === 200, 'Admin can access GET /student', `status=${adminToStu.status}`);
} catch (err) {
  console.error('❌ Test runner error:', err instanceof Error ? err.message : err);
  failed++;
} finally {
  if (conn) {
    for (const email of createdEmails) {
      await conn.query('DELETE FROM `user` WHERE email = ?', [email]).catch(() => {});
    }
    const [[{ userCnt }]] = await conn.query('SELECT COUNT(*) AS userCnt FROM `user`');
    const [[{ profCnt }]] = await conn.query('SELECT COUNT(*) AS profCnt FROM `profiles`');
    const [[{ sessCnt }]] = await conn.query('SELECT COUNT(*) AS sessCnt FROM `session`');
    console.log(`\nCleanup in ${TARGET_DB} — remaining rows: user=${userCnt}, profiles=${profCnt}, session=${sessCnt}`);
    await conn.end();
  }
  serverProc.kill('SIGTERM');
}

console.log('\n════════════════════════════════════════════════════════════════');
console.log('  Phase B4 Better Auth & RBAC E2E Verification Results');
console.log('════════════════════════════════════════════════════════════════');
results.forEach((r) => console.log(r));
console.log(`\n  Total: ${passed + failed}  |  PASSED: ${passed}  |  FAILED: ${failed}`);
console.log('════════════════════════════════════════════════════════════════\n');

process.exit(failed > 0 ? 1 : 0);
