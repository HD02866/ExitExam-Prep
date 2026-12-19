import { randomUUID } from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';

/**
 * Isolated test-only user provisioning directly into `exitexam_migration_test`.
 * Uses Better Auth's scrypt `hashPassword` so test users authenticate through
 * genuine Better Auth `/api/auth/sign-in/email` without needing any bypass route.
 */
export async function seedTestUser({
  conn,
  baseUrl,
  name,
  email,
  password,
  role = 'student',
  departmentId = null,
  status = 'active',
  username = null,
  extractSessionCookie,
  onCreated,
}) {
  const [[dbRow]] = await conn.query('SELECT DATABASE() AS db');
  if (dbRow?.db !== 'exitexam_migration_test') {
    throw new Error(`Refusing test seed outside exitexam_migration_test (got ${dbRow?.db})`);
  }

  const userId = randomUUID();
  const normalizedEmail = email.trim().toLowerCase();
  const normalizedUsername = username ? username.trim().toLowerCase() : null;
  const pwdHash = await hashPassword(password);

  await conn.query(
    'INSERT INTO `user` (id, name, username, display_username, email, email_verified) VALUES (?, ?, ?, ?, ?, 1)',
    [userId, name, normalizedUsername, username || null, normalizedEmail]
  );
  await conn.query(
    'INSERT INTO `account` (id, user_id, account_id, provider_id, password) VALUES (?, ?, ?, "credential", ?)',
    [randomUUID(), userId, userId, pwdHash]
  );
  await conn.query(
    'INSERT INTO `profiles` (id, full_name, email, role, department_id, account_status) VALUES (?, ?, ?, ?, ?, ?)',
    [userId, name, normalizedEmail, role, departmentId, status]
  );

  // Register the synthetic ID immediately so failed sign-in cannot orphan it.
  onCreated?.(userId);

  let cookie = null;
  if (status === 'active') {
    let res = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ email: normalizedEmail, password }),
    });
    if (res.status === 429) {
      await new Promise((r) => setTimeout(r, 10500));
      res = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: baseUrl },
        body: JSON.stringify({ email: normalizedEmail, password }),
      });
    }
    if (res.status !== 200) {
      const errorBody = await res.json().catch(() => null);
      const safeCode = typeof errorBody?.code === 'string' ? errorBody.code : 'unknown';
      const safeMessage =
        typeof errorBody?.message === 'string'
          ? errorBody.message.slice(0, 500)
          : 'No readable error message';
      throw new Error(
        `Seeded sign-in failed: status=${res.status}, code=${safeCode}, message=${safeMessage}`
      );
    }
    cookie = extractSessionCookie(res);
  }

  return {
    id: userId,
    name,
    email: normalizedEmail,
    username: normalizedUsername,
    password,
    cookie,
  };
}
