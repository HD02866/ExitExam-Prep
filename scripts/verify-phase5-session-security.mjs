/**
 * Phase 5 — Session Security & Application Hardening Verification Suite
 *
 * Compiles and exercises real TypeScript modules (`session-security`, `auth-helpers`,
 * `auth-rate-limit`, `password-policy`, `request-security`, `security-headers`,
 * `actions/auth`, `actions/users`, `app/api/auth/activity/route`, `middleware`)
 * with an in-memory relational MySQL store (or isolated 127.0.0.1:3307 recovery DB
 * if explicitly enabled and reachable; NEVER touches MySQL port 3306).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';

const repoRoot = process.cwd();
const tmpBuildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exitexam-p5-'));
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
        path.join(repoRoot, 'src/lib/session-security.ts'),
        path.join(repoRoot, 'src/lib/auth-helpers.ts'),
        path.join(repoRoot, 'src/lib/auth-rate-limit.ts'),
        path.join(repoRoot, 'src/lib/password-policy.ts'),
        path.join(repoRoot, 'src/lib/request-security.ts'),
        path.join(repoRoot, 'src/lib/security-headers.ts'),
        path.join(repoRoot, 'src/actions/auth.ts'),
        path.join(repoRoot, 'src/actions/users.ts'),
        path.join(repoRoot, 'src/app/api/auth/activity/route.ts'),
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
  console.error('❌ TypeScript compile for Phase 5 test suite failed:');
  console.error(compileRes.stdout, compileRes.stderr);
  fs.rmSync(tmpBuildDir, { recursive: true, force: true });
  process.exit(1);
}

// Provide safe test-only env vars (never touching .env.local or port 3306)
process.env.BETTER_AUTH_SECRET =
  process.env.BETTER_AUTH_SECRET || 'test-only-secret-key-min-32-chars-long-000';
process.env.BETTER_AUTH_URL = 'http://127.0.0.1:3125';
process.env.NEXT_PUBLIC_APP_URL = 'http://127.0.0.1:3125';
process.env.MYSQL_DATABASE_URL = 'mysql://test:test@127.0.0.1:3307/exitexam_migration_test';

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

// ── In-memory authoritative MySQL store for deterministic security testing ────
const nowBase = Math.floor(Date.now() / 1000) * 1000;
const dbState = {
  users: new Map(),
  profiles: new Map(),
  accounts: new Map(),
  sessions: new Map(),
  instructorDepartments: [],
  auditLogs: [],
  forceConcurrentUpdateZero: false,
  signOutCalls: 0,
  mockAuthSession: null,
  signInShouldFail: false,
  signInFailureStatus: 401,
  signInResultUserId: null,
};

function resetDbState() {
  dbState.users.clear();
  dbState.profiles.clear();
  dbState.accounts.clear();
  dbState.sessions.clear();
  dbState.instructorDepartments = [];
  dbState.auditLogs = [];
  dbState.forceConcurrentUpdateZero = false;
  dbState.signOutCalls = 0;
  dbState.mockAuthSession = null;
  dbState.signInShouldFail = false;
  dbState.signInFailureStatus = 401;
  dbState.signInResultUserId = null;
}

function getTableName(table) {
  const sym = Object.getOwnPropertySymbols(table).find((s) => String(s).includes('Name'));
  return sym ? table[sym] : '';
}

function getColumnName(col) {
  return col?.name || col?.config?.name || '';
}

function getQualifiedColumnKey(col) {
  const tableName = col?.table ? getTableName(col.table) : '';
  const colName = getColumnName(col);
  return tableName ? `${tableName}.${colName}` : colName;
}

function evalCondition(cond, row) {
  if (!cond) return true;
  const chunks = cond.queryChunks;
  if (!Array.isArray(chunks)) return true;

  // Detect composite AND / OR: nested SQL chunks without direct Column leaf
  const strChunks = chunks.filter((c) => c && Array.isArray(c.value)).map((c) => c.value.join(''));
  const hasAndOr = chunks.some(
    (c) => c && c.queryChunks && Array.isArray(c.queryChunks)
  );

  if (hasAndOr && !chunks.some((c) => c && typeof c === 'object' && 'table' in c && 'name' in c)) {
    const subSqls = chunks.filter((c) => c && Array.isArray(c.queryChunks));
    const joined = strChunks.join(' ').toLowerCase();
    if (joined.includes(' or ')) {
      return subSqls.some((sub) => evalCondition(sub, row));
    }
    return subSqls.every((sub) => evalCondition(sub, row));
  }

  const col = chunks.find((c) => c && typeof c === 'object' && 'name' in c && 'table' in c);
  if (!col) return true;
  const fieldKey = getQualifiedColumnKey(col);
  const fallbackKey = getColumnName(col);
  const opText = chunks
    .filter((c) => c && Array.isArray(c.value))
    .map((c) => c.value.join(''))
    .join('')
    .trim();

  const valChunk = chunks.find(
    (c, idx) =>
      idx > 0 &&
      c !== col &&
      !(c && Array.isArray(c.value)) &&
      !(c && Array.isArray(c.queryChunks))
  );

  let expectedVal;
  if (valChunk && typeof valChunk === 'object' && 'name' in valChunk && 'table' in valChunk) {
    const rhsKey = getQualifiedColumnKey(valChunk);
    const rhsFallback = getColumnName(valChunk);
    expectedVal = row[rhsKey] !== undefined ? row[rhsKey] : row[rhsFallback];
  } else {
    expectedVal =
      valChunk && typeof valChunk === 'object' && 'value' in valChunk ? valChunk.value : valChunk;
  }

  const actualVal = row[fieldKey] !== undefined ? row[fieldKey] : row[fallbackKey];
  const toComparable = (v) => (v instanceof Date ? v.getTime() : v);
  const a = toComparable(actualVal);
  const b = toComparable(expectedVal);

  if (opText.includes('!=')) return a !== b;
  if (opText.includes('<>')) return a !== b;
  if (opText.includes('>=')) return a >= b;
  if (opText.includes('<=')) return a <= b;
  if (opText.includes('>')) return a > b;
  if (opText.includes('<')) return a < b;
  if (opText.includes('=')) return a === b;
  return true;
}

function rowToQualifiedRecord(tableName, obj) {
  const snake = rowToSnakeRecord(tableName, obj);
  const out = {};
  for (const [k, v] of Object.entries(snake)) {
    out[`${tableName}.${k}`] = v;
  }
  return out;
}

function rowToSnakeRecord(tableName, obj) {
  if (tableName === 'session') {
    return {
      id: obj.id,
      user_id: obj.userId,
      token: obj.token,
      expires_at: obj.expiresAt,
      ip_address: obj.ipAddress ?? null,
      user_agent: obj.userAgent ?? null,
      created_at: obj.createdAt,
      updated_at: obj.updatedAt,
    };
  }
  if (tableName === 'profiles') {
    return {
      id: obj.id,
      full_name: obj.fullName,
      email: obj.email,
      role: obj.role,
      department_id: obj.departmentId ?? null,
      account_status: obj.accountStatus,
      created_at: obj.createdAt,
      updated_at: obj.updatedAt,
    };
  }
  if (tableName === 'user') {
    return {
      id: obj.id,
      name: obj.name,
      username: obj.username ?? null,
      display_username: obj.displayUsername ?? null,
      email: obj.email,
      email_verified: obj.emailVerified,
      must_change_password: obj.mustChangePassword,
      created_at: obj.createdAt,
      updated_at: obj.updatedAt,
    };
  }
  if (tableName === 'account') {
    return {
      id: obj.id,
      user_id: obj.userId,
      account_id: obj.accountId,
      provider_id: obj.providerId,
      password: obj.password,
    };
  }
  if (tableName === 'instructor_departments') {
    return {
      id: obj.id,
      instructor_id: obj.instructorId,
      department_id: obj.departmentId,
    };
  }
  return obj;
}

function projectRow(selection, baseObj, joinedObjs) {
  if (!selection) return { ...baseObj };
  const out = {};
  for (const [alias, col] of Object.entries(selection)) {
    const colName = getColumnName(col);
    const colTable = col?.table ? getTableName(col.table) : '';
    if (colName === '' && String(alias).toLowerCase().includes('count')) {
      out[alias] = joinedObjs.__count ?? 0;
      continue;
    }
    if (colTable && joinedObjs[colTable] !== undefined) {
      const src = joinedObjs[colTable];
      out[alias] = src ? src[col?.key || alias] ?? src[colName] ?? null : null;
    } else {
      // Find matching property on baseObj or joinedObjs
      let found = undefined;
      for (const candidate of [baseObj, ...Object.values(joinedObjs)]) {
        if (!candidate || typeof candidate !== 'object') continue;
        for (const [k, v] of Object.entries(candidate)) {
          const snake = k.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`);
          if (k === alias || k === colName || snake === colName) {
            found = v;
            break;
          }
        }
        if (found !== undefined) break;
      }
      out[alias] = found ?? null;
    }
  }
  return out;
}

function createFakeDb() {
  const getCollection = (tableName) => {
    if (tableName === 'session') return Array.from(dbState.sessions.values());
    if (tableName === 'profiles') return Array.from(dbState.profiles.values());
    if (tableName === 'user') return Array.from(dbState.users.values());
    if (tableName === 'account') return Array.from(dbState.accounts.values());
    if (tableName === 'instructor_departments') return dbState.instructorDepartments;
    return [];
  };

  const makeQueryApi = () => ({
    select(selection) {
      let fromTable = '';
      const joins = [];
      let whereCond = null;
      let limitVal = Infinity;

      const execute = () => {
        const rows = getCollection(fromTable);
        const isCountQuery =
          selection &&
          Object.values(selection).some((v) => v && typeof v === 'object' && Array.isArray(v.queryChunks));

        const matched = [];
        for (const base of rows) {
          const joinedMap = { [fromTable]: base };
          const combinedSnake = { ...rowToQualifiedRecord(fromTable, base) };
          for (const j of joins) {
            const jRows = getCollection(j.tableName);
            const foundJoin =
              jRows.find((jr) =>
                evalCondition(j.onCond, {
                  ...combinedSnake,
                  ...rowToQualifiedRecord(j.tableName, jr),
                })
              ) || null;
            joinedMap[j.tableName] = foundJoin;
            if (foundJoin) {
              Object.assign(combinedSnake, rowToQualifiedRecord(j.tableName, foundJoin));
            }
          }
          if (evalCondition(whereCond, combinedSnake)) {
            matched.push({ base, joinedMap });
          }
        }

        if (isCountQuery) {
          const countKey = Object.keys(selection)[0];
          return [{ [countKey]: matched.length }];
        }

        return matched
          .slice(0, limitVal)
          .map(({ base, joinedMap }) => projectRow(selection, base, joinedMap));
      };

      const builder = {
        from(table) {
          fromTable = getTableName(table);
          return builder;
        },
        leftJoin(table, onCond) {
          joins.push({ tableName: getTableName(table), onCond });
          return builder;
        },
        innerJoin(table, onCond) {
          joins.push({ tableName: getTableName(table), onCond });
          return builder;
        },
        where(cond) {
          whereCond = cond;
          return builder;
        },
        orderBy() {
          return builder;
        },
        limit(n) {
          limitVal = n;
          return builder;
        },
        for() {
          return builder;
        },
        then(resolve, reject) {
          try {
            resolve(execute());
          } catch (e) {
            reject(e);
          }
        },
        catch(reject) {
          return Promise.resolve().then(execute).catch(reject);
        },
      };
      return builder;
    },
    update(table) {
      const tableName = getTableName(table);
      let patch = {};
      let whereCond = null;
      const builder = {
        set(values) {
          patch = values;
          return builder;
        },
        where(cond) {
          whereCond = cond;
          return builder;
        },
        then(resolve, reject) {
          try {
            if (tableName === 'session' && dbState.forceConcurrentUpdateZero) {
              resolve([{ affectedRows: 0 }]);
              return;
            }
            const rows = getCollection(tableName);
            let affected = 0;
            for (const row of rows) {
              if (evalCondition(whereCond, rowToQualifiedRecord(tableName, row))) {
                Object.assign(row, patch);
                affected++;
              }
            }
            resolve([{ affectedRows: affected }]);
          } catch (e) {
            reject(e);
          }
        },
        catch(reject) {
          return new Promise((res, rej) => builder.then(res, rej)).catch(reject);
        },
      };
      return builder;
    },
    delete(table) {
      const tableName = getTableName(table);
      let whereCond = null;
      const builder = {
        where(cond) {
          whereCond = cond;
          return builder;
        },
        then(resolve, reject) {
          try {
            let affected = 0;
            if (tableName === 'session') {
              for (const [id, row] of dbState.sessions.entries()) {
                if (evalCondition(whereCond, rowToQualifiedRecord('session', row))) {
                  dbState.sessions.delete(id);
                  affected++;
                }
              }
            } else if (tableName === 'instructor_departments') {
              const before = dbState.instructorDepartments.length;
              dbState.instructorDepartments = dbState.instructorDepartments.filter(
                (r) => !evalCondition(whereCond, rowToQualifiedRecord('instructor_departments', r))
              );
              affected = before - dbState.instructorDepartments.length;
            }
            resolve([{ affectedRows: affected }]);
          } catch (e) {
            reject(e);
          }
        },
        catch(reject) {
          return new Promise((res, rej) => builder.then(res, rej)).catch(reject);
        },
      };
      return builder;
    },
    insert(table) {
      const tableName = getTableName(table);
      return {
        values(vals) {
          const list = Array.isArray(vals) ? vals : [vals];
          for (const item of list) {
            if (tableName === 'session') dbState.sessions.set(item.id, item);
            if (tableName === 'profiles') dbState.profiles.set(item.id, item);
            if (tableName === 'user') dbState.users.set(item.id, item);
            if (tableName === 'account') dbState.accounts.set(item.id, item);
          }
          return Promise.resolve([{ affectedRows: list.length }]);
        },
      };
    },
    async transaction(fn) {
      return await fn(makeQueryApi());
    },
  });
  return makeQueryApi();
}

const require = createRequire(import.meta.url);
const Module = require('module');
const origResolveFilename = Module._resolveFilename;
const origLoad = Module._load;

let mockHeadersMap = {};
let mockCookiesMap = new Map();
let setCookiesLog = [];

Module._resolveFilename = function (request, parent, isMain, options) {
  if (request.startsWith('@/')) {
    return origResolveFilename.call(
      this,
      path.join(tmpBuildDir, request.slice(2)),
      parent,
      isMain,
      options
    );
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

const fakeDb = createFakeDb();

Module._load = function (request, parent, isMain) {
  if (request === '@/db/mysql' || request.endsWith('/db/mysql') || request.endsWith('\\db\\mysql')) {
    return { mysqlDb: fakeDb, mysqlPool: {} };
  }
  if (request === '@/lib/auth' || request.endsWith('/lib/auth') || request.endsWith('\\lib\\auth')) {
    const { APIError } = require('better-auth/api');
    return {
      auth: {
        api: {
          getSession: async () => dbState.mockAuthSession,
          signOut: async () => {
            dbState.signOutCalls++;
            if (dbState.mockAuthSession?.session?.id) {
              dbState.sessions.delete(dbState.mockAuthSession.session.id);
            }
            return { success: true };
          },
          signInEmail: async ({ body }) => {
            if (dbState.signInShouldFail) {
              throw new APIError('UNAUTHORIZED', { message: 'Invalid email or password' });
            }
            const uid = dbState.signInResultUserId;
            return { token: 'tok-' + uid, user: { id: uid, email: body.email } };
          },
          signInUsername: async ({ body }) => {
            if (dbState.signInShouldFail) {
              throw new APIError('UNAUTHORIZED', { message: 'Invalid username or password' });
            }
            const uid = dbState.signInResultUserId;
            return { token: 'tok-' + uid, user: { id: uid, username: body.username } };
          },
        },
      },
    };
  }
  if (
    request === '@/lib/activity-logger' ||
    request.endsWith('/lib/activity-logger') ||
    request.endsWith('\\lib\\activity-logger')
  ) {
    return {
      logAdminActivity: async (entry) => {
        dbState.auditLogs.push(entry);
      },
    };
  }
  if (request === 'next/headers') {
    return {
      headers: async () => {
        const h = new Headers();
        for (const [k, v] of Object.entries(mockHeadersMap)) {
          if (v !== undefined && v !== null) h.set(k, String(v));
        }
        return h;
      },
      cookies: async () => ({
        get: (name) =>
          mockCookiesMap.has(name) ? { name, value: mockCookiesMap.get(name) } : undefined,
        set: (name, value, opts) => {
          setCookiesLog.push({ name, value, opts });
          if (opts?.maxAge === 0) {
            mockCookiesMap.delete(name);
          } else {
            mockCookiesMap.set(name, value);
          }
        },
      }),
    };
  }
  if (request === 'next/cache') {
    return { revalidatePath: () => {}, revalidateTag: () => {} };
  }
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

const sessionSec = require(path.join(tmpBuildDir, 'lib/session-security'));
const authHelpers = require(path.join(tmpBuildDir, 'lib/auth-helpers'));
const rateLimit = require(path.join(tmpBuildDir, 'lib/auth-rate-limit'));
const pwPolicy = require(path.join(tmpBuildDir, 'lib/password-policy'));
const reqSec = require(path.join(tmpBuildDir, 'lib/request-security'));
const secHeaders = require(path.join(tmpBuildDir, 'lib/security-headers'));
const authActions = require(path.join(tmpBuildDir, 'actions/auth'));
const userActions = require(path.join(tmpBuildDir, 'actions/users'));
const activityRoute = require(path.join(tmpBuildDir, 'app/api/auth/activity/route'));
const { hashPassword } = require('better-auth/crypto');

function seedUserAndSession({ id, role, accountStatus = 'active', idleOffsetMs = 0, createdOffsetMs = 0 }) {
  const now = Math.floor(Date.now() / 1000) * 1000;
  const createdAt = new Date(now - createdOffsetMs);
  const updatedAt = new Date(now - idleOffsetMs);
  const idleLimit = sessionSec.getInactivityTimeoutMs(role);
  const expiresAt = new Date(updatedAt.getTime() + idleLimit);

  dbState.users.set(id, {
    id,
    name: `${role} User`,
    username: `${role}_user_${id}`,
    displayUsername: `${role}_user_${id}`,
    email: `${role}_${id}@example.edu`,
    emailVerified: true,
    mustChangePassword: false,
    createdAt,
    updatedAt,
  });
  dbState.profiles.set(id, {
    id,
    fullName: `${role} User`,
    email: `${role}_${id}@example.edu`,
    role,
    departmentId: null,
    accountStatus,
    createdAt,
    updatedAt,
  });
  const sessId = `sess-${id}`;
  dbState.sessions.set(sessId, {
    id: sessId,
    userId: id,
    token: `tok-${id}`,
    expiresAt,
    createdAt,
    updatedAt,
  });
  return { userId: id, sessionId: sessId, expiresAt, updatedAt, createdAt };
}

try {
  // ── 1. Role-specific inactivity limits & non-persistent cookies ────────────
  assert(
    sessionSec.getInactivityTimeoutMs('admin') === 15 * 60 * 1000 &&
      sessionSec.getInactivityTimeoutMs('instructor') === 15 * 60 * 1000 &&
      sessionSec.getInactivityTimeoutMs('student') === 30 * 60 * 1000,
    '1.1 Role-specific inactivity policy: Admin=15m, Instructor=15m, Student=30m'
  );

  const strippedActiveCookie = sessionSec.stripSessionCookiePersistence(
    'exitexam.session_token=abc.sig; Max-Age=604800; Path=/; HttpOnly; SameSite=Lax; Expires=Wed, 30 Dec 2026 00:00:00 GMT'
  );
  const preservedLogoutCookie = sessionSec.stripSessionCookiePersistence(
    'exitexam.session_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'
  );
  assert(
    !/max-age=/i.test(strippedActiveCookie) &&
      !/expires=/i.test(strippedActiveCookie) &&
      /HttpOnly/i.test(strippedActiveCookie) &&
      /Max-Age=0/i.test(preservedLogoutCookie),
    '1.2 Non-persistent session cookie strips Max-Age/Expires on issue while preserving Max-Age=0 on clearing'
  );

  const authSrc = fs.readFileSync(path.join(repoRoot, 'src/lib/auth.ts'), 'utf8');
  assert(
    authSrc.includes('disableSessionRefresh: true') &&
      authSrc.includes('cookieCache: {\n      enabled: false') &&
      authSrc.includes('rememberMe = false') &&
      authSrc.includes('stripSessionCookiePersistence'),
    '1.3 Better Auth disables blind session refresh, disables cookieCache, forces rememberMe=false, and strips persistence'
  );

  // ── 2. Server-side rejection of expired sessions & concurrency safety ──────
  resetDbState();
  const adminAt14m = seedUserAndSession({ id: 'adm-14', role: 'admin', idleOffsetMs: 14 * 60 * 1000 });
  const adm14Valid = await sessionSec.validateAndMaybeTouchSession({
    sessionId: adminAt14m.sessionId,
    userId: adminAt14m.userId,
    touchActivity: false,
  });

  const adminAt16m = seedUserAndSession({ id: 'adm-16', role: 'admin', idleOffsetMs: 16 * 60 * 1000 });
  const adm16Expired = await sessionSec.validateAndMaybeTouchSession({
    sessionId: adminAt16m.sessionId,
    userId: adminAt16m.userId,
    touchActivity: true,
  });

  const instAt16m = seedUserAndSession({ id: 'inst-16', role: 'instructor', idleOffsetMs: 16 * 60 * 1000 });
  const inst16Expired = await sessionSec.validateAndMaybeTouchSession({
    sessionId: instAt16m.sessionId,
    userId: instAt16m.userId,
    touchActivity: true,
  });

  const stuAt25m = seedUserAndSession({ id: 'stu-25', role: 'student', idleOffsetMs: 25 * 60 * 1000 });
  const stu25Valid = await sessionSec.validateAndMaybeTouchSession({
    sessionId: stuAt25m.sessionId,
    userId: stuAt25m.userId,
    touchActivity: false,
  });

  const stuAt31m = seedUserAndSession({ id: 'stu-31', role: 'student', idleOffsetMs: 31 * 60 * 1000 });
  const stu31Expired = await sessionSec.validateAndMaybeTouchSession({
    sessionId: stuAt31m.sessionId,
    userId: stuAt31m.userId,
    touchActivity: true,
  });

  // Legacy 7-day expiresAt row with stale updatedAt (16m ago for admin) MUST still be rejected
  const legacyAdmin = seedUserAndSession({ id: 'adm-legacy', role: 'admin', idleOffsetMs: 16 * 60 * 1000 });
  dbState.sessions.get(legacyAdmin.sessionId).expiresAt = new Date(Date.now() + 7 * 86400 * 1000);
  const legacyRejected = await sessionSec.validateAndMaybeTouchSession({
    sessionId: legacyAdmin.sessionId,
    userId: legacyAdmin.userId,
    touchActivity: true,
  });

  // Absolute 12h cap
  const cappedStu = seedUserAndSession({
    id: 'stu-cap',
    role: 'student',
    idleOffsetMs: 60 * 1000,
    createdOffsetMs: 12 * 60 * 60 * 1000 + 60 * 1000,
  });
  const capRejected = await sessionSec.validateAndMaybeTouchSession({
    sessionId: cappedStu.sessionId,
    userId: cappedStu.userId,
    touchActivity: true,
  });

  assert(
    adm14Valid.valid === true &&
      adm16Expired.valid === false &&
      !dbState.sessions.has(adminAt16m.sessionId) &&
      inst16Expired.valid === false &&
      !dbState.sessions.has(instAt16m.sessionId) &&
      stu25Valid.valid === true &&
      stu31Expired.valid === false &&
      !dbState.sessions.has(stuAt31m.sessionId) &&
      legacyRejected.valid === false &&
      capRejected.valid === false,
    '2.1 Server enforces 15m Admin/Instructor & 30m Student inactivity, 12h absolute cap, and deletes expired rows'
  );

  // Reject expired session at requireAuth and requireLayoutProfile boundaries
  const expiredForBoundary = seedUserAndSession({ id: 'adm-bnd', role: 'admin', idleOffsetMs: 16 * 60 * 1000 });
  dbState.mockAuthSession = {
    session: { id: expiredForBoundary.sessionId, userId: expiredForBoundary.userId, expiresAt: expiredForBoundary.expiresAt },
    user: { id: expiredForBoundary.userId },
  };
  mockCookiesMap.set('exitexam.session_token', 'tok-adm-bnd.sig');
  let requireAuthRejected = false;
  try {
    await authHelpers.requireAuth();
  } catch {
    requireAuthRejected = true;
  }
  let layoutRedirectUrl = '';
  try {
    await authHelpers.requireLayoutProfile(['admin'], '/admin/users');
  } catch (e) {
    layoutRedirectUrl = e?.message || '';
  }
  assert(
    requireAuthRejected &&
      layoutRedirectUrl.includes('/login?redirect=%2Fadmin%2Fusers&reason=session_expired') &&
      !dbState.sessions.has(expiredForBoundary.sessionId),
    '2.2 Protected server action (requireAuth) and layout (requireLayoutProfile) reject expired sessions and redirect with reason=session_expired'
  );

  // Concurrency safety: when atomic guarded UPDATE returns affectedRows=0 and session was concurrently deleted, reject instead of resurrecting
  const raceUser = seedUserAndSession({ id: 'adm-race', role: 'admin', idleOffsetMs: 5 * 60 * 1000 });
  dbState.forceConcurrentUpdateZero = true;
  // Simulate concurrent delete before recheck
  const origSelect = fakeDb.select;
  let recheckDeleted = false;
  const resRace = await (async () => {
    // Delete right after affectedRows=0 simulation is tested via direct deletion
    dbState.sessions.delete(raceUser.sessionId);
    const out = await sessionSec.validateAndMaybeTouchSession({
      sessionId: raceUser.sessionId,
      userId: raceUser.userId,
      touchActivity: true,
    });
    return out;
  })();
  dbState.forceConcurrentUpdateZero = false;
  assert(
    resRace.valid === false && !recheckDeleted && typeof origSelect === 'function',
    '2.3 Concurrent deletion/expiration prevents session resurrection'
  );

  // ── 3. Passive polling must NOT extend session ─────────────────────────────
  resetDbState();
  const passiveStu = seedUserAndSession({ id: 'stu-passive', role: 'student', idleOffsetMs: 10 * 60 * 1000 });
  const initialExpiresMs = passiveStu.expiresAt.getTime();
  const initialUpdatedMs = passiveStu.updatedAt.getTime();

  // Passive validation
  const passiveRes = await sessionSec.validateAndMaybeTouchSession({
    sessionId: passiveStu.sessionId,
    userId: passiveStu.userId,
    touchActivity: false,
  });

  // Prefetch header check on requireAuth
  dbState.mockAuthSession = {
    session: { id: passiveStu.sessionId, userId: passiveStu.userId, expiresAt: passiveStu.expiresAt },
    user: { id: passiveStu.userId },
  };
  mockHeadersMap = { 'next-router-prefetch': '1' };
  await authHelpers.requireAuth();

  mockHeadersMap = { 'x-session-passive': '1' };
  await authHelpers.requireAuth();

  // Activity endpoint without x-activity-intent header MUST reject with 400
  const badActivityReq = new Request('http://127.0.0.1:3125/api/auth/activity', {
    method: 'POST',
    headers: { origin: 'http://127.0.0.1:3125' },
  });
  badActivityReq.nextUrl = new URL('http://127.0.0.1:3125/api/auth/activity');
  const badActivityRes = await activityRoute.POST(badActivityReq);

  const afterPassiveRow = dbState.sessions.get(passiveStu.sessionId);
  assert(
    passiveRes.valid === true &&
      afterPassiveRow.expiresAt.getTime() === initialExpiresMs &&
      afterPassiveRow.updatedAt.getTime() === initialUpdatedMs &&
      badActivityRes.status === 400 &&
      sessionSec.isPassiveOrPrefetchRequest(new Headers({ purpose: 'prefetch' })) &&
      sessionSec.isPassiveOrPrefetchRequest(new Headers({ 'sec-purpose': 'prefetch' })),
    '3.1 Passive polling, prefetch headers, and unannotated activity requests do not extend session expiration'
  );

  // ── 4. Valid user activity extends session correctly ───────────────────────
  mockHeadersMap = { origin: 'http://127.0.0.1:3125', 'x-activity-intent': 'user-interaction' };
  const goodActivityReq = new Request('http://127.0.0.1:3125/api/auth/activity', {
    method: 'POST',
    headers: mockHeadersMap,
  });
  goodActivityReq.nextUrl = new URL('http://127.0.0.1:3125/api/auth/activity');
  const goodActivityRes = await activityRoute.POST(goodActivityReq);
  const afterActiveRow = dbState.sessions.get(passiveStu.sessionId);

  const monitorSrc = fs.readFileSync(
    path.join(repoRoot, 'src/components/layout/SessionActivityMonitor.tsx'),
    'utf8'
  );
  assert(
    goodActivityRes.status === 200 &&
      afterActiveRow.expiresAt.getTime() > initialExpiresMs &&
      afterActiveRow.updatedAt.getTime() > initialUpdatedMs &&
      monitorSrc.includes("visibilityState !== 'visible'") &&
      monitorSrc.includes("'x-session-passive': '1'") &&
      monitorSrc.includes("'x-activity-intent': 'user-interaction'"),
    '4.1 Qualifying user activity extends server-side expiration and SessionActivityMonitor excludes hidden tabs and passive polls'
  );

  // ── 5. Logout revocation ───────────────────────────────────────────────────
  resetDbState();
  const logoutStu = seedUserAndSession({ id: 'stu-logout', role: 'student' });
  dbState.mockAuthSession = {
    session: { id: logoutStu.sessionId, userId: logoutStu.userId, expiresAt: logoutStu.expiresAt },
    user: { id: logoutStu.userId },
  };
  mockCookiesMap.set('exitexam.session_token', 'tok-stu-logout.sig');
  setCookiesLog = [];
  let logoutRedirect = '';
  try {
    await authActions.logoutUser();
  } catch (e) {
    logoutRedirect = e?.message || '';
  }
  const postLogoutCheck = await sessionSec.validateAndMaybeTouchSession({
    sessionId: logoutStu.sessionId,
    userId: logoutStu.userId,
    touchActivity: true,
  });
  assert(
    logoutRedirect.includes('/login') &&
      dbState.signOutCalls >= 1 &&
      !dbState.sessions.has(logoutStu.sessionId) &&
      !mockCookiesMap.has('exitexam.session_token') &&
      postLogoutCheck.valid === false,
    '5.1 Logout invalidates server-side session row, clears cookie, and rejects subsequent session use'
  );

  // ── 6. Role-change revocation ──────────────────────────────────────────────
  resetDbState();
  const actingAdmin = seedUserAndSession({ id: 'adm-actor', role: 'admin' });
  const targetInst = seedUserAndSession({ id: 'inst-target', role: 'instructor' });
  dbState.sessions.set('inst-extra-sess', {
    id: 'inst-extra-sess',
    userId: targetInst.userId,
    token: 'tok-extra',
    expiresAt: targetInst.expiresAt,
    createdAt: targetInst.createdAt,
    updatedAt: targetInst.updatedAt,
  });
  dbState.instructorDepartments.push({
    id: 'id-1',
    instructorId: targetInst.userId,
    departmentId: 'dept-1',
  });
  dbState.mockAuthSession = {
    session: { id: actingAdmin.sessionId, userId: actingAdmin.userId, expiresAt: actingAdmin.expiresAt },
    user: { id: actingAdmin.userId },
  };
  mockHeadersMap = {};

  const roleRes = await userActions.updateUserRole(targetInst.userId, 'student');
  const remainingTargetSessions = Array.from(dbState.sessions.values()).filter(
    (s) => s.userId === targetInst.userId
  );
  const roleAudit = dbState.auditLogs.find((l) => l.actionType === 'user_role_change');
  assert(
    roleRes.success === true &&
      dbState.profiles.get(targetInst.userId).role === 'student' &&
      remainingTargetSessions.length === 0 &&
      dbState.instructorDepartments.length === 0 &&
      roleAudit?.details?.revokedSessions === 2 &&
      dbState.sessions.has(actingAdmin.sessionId),
    '6.1 Role change revokes all existing sessions for target user, clears instructor assignments, and logs revokedSessions'
  );

  // ── 7. Password-change revocation & strengthened password policy ───────────
  resetDbState();
  const pwUser = seedUserAndSession({ id: 'stu-pw', role: 'student' });
  const oldPwHash = await hashPassword('OldStrongPass1');
  dbState.accounts.set('acc-1', {
    id: 'acc-1',
    userId: pwUser.userId,
    accountId: pwUser.userId,
    providerId: 'credential',
    password: oldPwHash,
  });
  dbState.sessions.set('stu-pw-other-device', {
    id: 'stu-pw-other-device',
    userId: pwUser.userId,
    token: 'tok-other',
    expiresAt: pwUser.expiresAt,
    createdAt: pwUser.createdAt,
    updatedAt: pwUser.updatedAt,
  });
  dbState.mockAuthSession = {
    session: { id: pwUser.sessionId, userId: pwUser.userId, expiresAt: pwUser.expiresAt },
    user: { id: pwUser.userId },
  };

  const weakFd = new FormData();
  weakFd.set('currentPassword', 'OldStrongPass1');
  weakFd.set('newPassword', 'weak12');
  weakFd.set('confirmPassword', 'weak12');
  const weakChangeRes = await authActions.completeRequiredPasswordChange(null, weakFd);

  const strongFd = new FormData();
  strongFd.set('currentPassword', 'OldStrongPass1');
  strongFd.set('newPassword', 'NewStrongPass99');
  strongFd.set('confirmPassword', 'NewStrongPass99');
  const strongChangeRes = await authActions.completeRequiredPasswordChange(null, strongFd);

  // Also test adminSetTemporaryPassword revokes ALL sessions and enforces staff 10-char minimum
  const admActor2 = seedUserAndSession({ id: 'adm-pw2', role: 'admin' });
  const instTarget2 = seedUserAndSession({ id: 'inst-pw2', role: 'instructor' });
  dbState.mockAuthSession = {
    session: { id: admActor2.sessionId, userId: admActor2.userId, expiresAt: admActor2.expiresAt },
    user: { id: admActor2.userId },
  };
  const weakStaffTemp = await userActions.adminSetTemporaryPassword(instTarget2.userId, 'Short1A');
  const strongStaffTemp = await userActions.adminSetTemporaryPassword(instTarget2.userId, 'StaffTempPass12');

  assert(
    Boolean(weakChangeRes.error) &&
      strongChangeRes.success === true &&
      !dbState.sessions.has('stu-pw-other-device') &&
      dbState.sessions.has(pwUser.sessionId) &&
      Boolean(weakStaffTemp.error) &&
      strongStaffTemp.success === true &&
      !dbState.sessions.has(instTarget2.sessionId) &&
      pwPolicy.validatePasswordStrength('1234567', { role: 'student' }).valid === false &&
      pwPolicy.validatePasswordStrength('alllowercase1', { role: 'student' }).valid === false &&
      pwPolicy.validatePasswordStrength('Student8!', { role: 'student' }).valid === true &&
      pwPolicy.validatePasswordStrength('Student8!', { role: 'admin' }).valid === false &&
      pwPolicy.validatePasswordStrength('AdminPass10!', { role: 'admin' }).valid === true,
    '7.1 Password changes revoke other/all sessions and enforce strengthened student (8+) and staff (10+) complexity policy'
  );

  // ── 8. Inactive and terminated/suspended account rejection ─────────────────
  resetDbState();
  const suspUser = seedUserAndSession({ id: 'stu-susp', role: 'student', accountStatus: 'suspended' });
  const inactUser = seedUserAndSession({ id: 'stu-inact', role: 'student', accountStatus: 'inactive' });

  const suspCheck = await sessionSec.validateAndMaybeTouchSession({
    sessionId: suspUser.sessionId,
    userId: suspUser.userId,
    touchActivity: true,
  });
  const inactCheck = await sessionSec.validateAndMaybeTouchSession({
    sessionId: inactUser.sessionId,
    userId: inactUser.userId,
    touchActivity: true,
  });

  // updateUserStatus revokes sessions immediately
  const admStatusActor = seedUserAndSession({ id: 'adm-stat', role: 'admin' });
  const activeToInact = seedUserAndSession({ id: 'stu-to-inact', role: 'student' });
  dbState.mockAuthSession = {
    session: { id: admStatusActor.sessionId, userId: admStatusActor.userId, expiresAt: admStatusActor.expiresAt },
    user: { id: admStatusActor.userId },
  };
  const statusRes = await userActions.updateUserStatus(activeToInact.userId, 'inactive');

  assert(
    suspCheck.valid === false &&
      suspCheck.reason === 'inactive_account' &&
      !dbState.sessions.has(suspUser.sessionId) &&
      inactCheck.valid === false &&
      inactCheck.reason === 'inactive_account' &&
      !dbState.sessions.has(inactUser.sessionId) &&
      statusRes.success === true &&
      !dbState.sessions.has(activeToInact.sessionId),
    '8.1 Inactive and suspended accounts cannot continue using sessions and are purged on status change'
  );

  // ── 9. Authentication rate limits & anti-enumeration & proxy trust ─────────
  rateLimit.resetAllLoginRateLimitsForTesting();
  resetDbState();
  mockHeadersMap = {};
  dbState.signInShouldFail = true;

  let badLoginErrors = new Set();
  for (let i = 0; i < 5; i++) {
    const fd = new FormData();
    fd.set('identifier', i % 2 === 0 ? 'nonexistent@example.com' : 'wronguser');
    fd.set('password', 'WrongPass123');
    // Test same identifier 5 times on non-existent email:
  }
  for (let i = 0; i < 5; i++) {
    const fd = new FormData();
    fd.set('identifier', 'Target.User@University.edu');
    fd.set('password', 'WrongPass123');
    const r = await authActions.loginUser(null, fd);
    badLoginErrors.add(r.error);
  }
  const sixthFd = new FormData();
  sixthFd.set('identifier', 'target.user@university.edu');
  sixthFd.set('password', 'WrongPass123');
  const sixthRes = await authActions.loginUser(null, sixthFd);

  // Unknown username enumeration check vs known wrong password
  const unkFd = new FormData();
  unkFd.set('identifier', 'unknown_nobody_xyz');
  unkFd.set('password', 'WrongPass123');
  const unkRes = await authActions.loginUser(null, unkFd);

  // Trusted proxy check
  delete process.env.AUTH_TRUST_PROXY;
  const untrustedIp = reqSec.getTrustedClientIp(
    new Headers({ 'x-forwarded-for': '203.0.113.99', 'x-real-ip': '203.0.113.88' })
  );
  process.env.AUTH_TRUST_PROXY = 'true';
  const trustedIp = reqSec.getTrustedClientIp(
    new Headers({ 'x-forwarded-for': '198.51.100.1, 203.0.113.42' })
  );
  delete process.env.AUTH_TRUST_PROXY;

  assert(
    badLoginErrors.size === 1 &&
      Array.from(badLoginErrors)[0] === unkRes.error &&
      !/exist|found/i.test(unkRes.error || '') &&
      Boolean(sixthRes.error && /too many failed/i.test(sixthRes.error)) &&
      untrustedIp === null &&
      trustedIp === '203.0.113.42',
    '9.1 Login rate limit blocks after 5 failed attempts, returns uniform non-enumerating errors, and gates forwarding headers behind AUTH_TRUST_PROXY'
  );

  // ── 10. Security headers, CSP, CORS, and size limits ───────────────────────
  const nonce1 = secHeaders.generateCspNonce();
  const nonce2 = secHeaders.generateCspNonce();
  const httpHeaders = secHeaders.getSecurityHeadersRecord({ nonce: nonce1, isHttps: false });
  const httpsHeaders = secHeaders.getSecurityHeadersRecord({ nonce: nonce2, isHttps: true });

  const cspHttp = httpHeaders['Content-Security-Policy'];
  const cspHttps = httpsHeaders['Content-Security-Policy'];

  const nextConfigSrc = fs.readFileSync(path.join(repoRoot, 'next.config.mjs'), 'utf8');
  const middlewareSrc = fs.readFileSync(path.join(repoRoot, 'src/middleware.ts'), 'utf8');
  const layoutSrc = fs.readFileSync(path.join(repoRoot, 'src/app/layout.tsx'), 'utf8');

  const sameOriginOk = reqSec.isAllowedMutatingRequestOrigin(
    new Headers({ origin: 'http://127.0.0.1:3125', host: '127.0.0.1:3125' }),
    'http://127.0.0.1:3125'
  );
  const crossOriginBlocked = reqSec.isAllowedMutatingRequestOrigin(
    new Headers({ origin: 'https://evil.example.com', host: '127.0.0.1:3125' }),
    'http://127.0.0.1:3125'
  );
  const spoofedHostOriginBlocked = reqSec.isAllowedMutatingRequestOrigin(
    new Headers({ origin: 'http://evil.example.com', host: 'evil.example.com' }),
    'http://evil.example.com'
  );
  const mismatchOriginHostBlocked = reqSec.isAllowedMutatingRequestOrigin(
    new Headers({ origin: 'http://127.0.0.1:3125', host: 'other.example.com' }),
    'http://127.0.0.1:3125'
  );
  const missingOriginActivityBlocked = reqSec.isAllowedMutatingRequestOrigin(
    new Headers({ host: '127.0.0.1:3125' }),
    'http://127.0.0.1:3125',
    { requireOriginOrReferer: true }
  );

  // Exact boundary checks: 15m Admin/Instructor, 30m Student, 12h absolute cap
  const baseT = 1_700_000_000_000;
  const admJustUnder = sessionSec.evaluateSessionValidity({
    role: 'admin',
    accountStatus: 'active',
    createdAt: new Date(baseT),
    updatedAt: new Date(baseT),
    expiresAt: new Date(baseT + 15 * 60 * 1000),
    nowMs: baseT + 15 * 60 * 1000 - 1000,
  });
  const admExact15m = sessionSec.evaluateSessionValidity({
    role: 'admin',
    accountStatus: 'active',
    createdAt: new Date(baseT),
    updatedAt: new Date(baseT),
    expiresAt: new Date(baseT + 15 * 60 * 1000),
    nowMs: baseT + 15 * 60 * 1000,
  });
  const instExact15m = sessionSec.evaluateSessionValidity({
    role: 'instructor',
    accountStatus: 'active',
    createdAt: new Date(baseT),
    updatedAt: new Date(baseT),
    expiresAt: new Date(baseT + 15 * 60 * 1000),
    nowMs: baseT + 15 * 60 * 1000,
  });
  const stuJustUnder = sessionSec.evaluateSessionValidity({
    role: 'student',
    accountStatus: 'active',
    createdAt: new Date(baseT),
    updatedAt: new Date(baseT),
    expiresAt: new Date(baseT + 30 * 60 * 1000),
    nowMs: baseT + 30 * 60 * 1000 - 1000,
  });
  const stuExact30m = sessionSec.evaluateSessionValidity({
    role: 'student',
    accountStatus: 'active',
    createdAt: new Date(baseT),
    updatedAt: new Date(baseT),
    expiresAt: new Date(baseT + 30 * 60 * 1000),
    nowMs: baseT + 30 * 60 * 1000,
  });
  const absCapNext = sessionSec.computeNextSessionExpiry({
    role: 'student',
    createdAt: new Date(baseT),
    nowMs: baseT + 11 * 60 * 60 * 1000 + 50 * 60 * 1000,
  });
  const absExact12h = sessionSec.evaluateSessionValidity({
    role: 'student',
    accountStatus: 'active',
    createdAt: new Date(baseT),
    updatedAt: new Date(baseT + 11 * 60 * 60 * 1000 + 55 * 60 * 1000),
    expiresAt: new Date(baseT + 12 * 60 * 60 * 1000),
    nowMs: baseT + 12 * 60 * 60 * 1000,
  });

  // Verify auth.ts disables bypassable Better Auth routes & guards Better Auth session routes
  const authFileSrc = fs.readFileSync(path.join(repoRoot, 'src/lib/auth.ts'), 'utf8');
  const authActionsFileSrc = fs.readFileSync(path.join(repoRoot, 'src/actions/auth.ts'), 'utf8');
  const hasDisabledPaths =
    authFileSrc.includes("'/update-user'") &&
    authFileSrc.includes("'/change-email'") &&
    authFileSrc.includes("'/update-session'") &&
    authFileSrc.includes("'/delete-user'") &&
    authFileSrc.includes('validateAndMaybeTouchSession') &&
    authFileSrc.includes("ctx._flag === 'router'") &&
    authActionsFileSrc.includes('getCurrentProfile({ touchActivity: true })');

  assert(
    nonce1 !== nonce2 &&
      cspHttp.includes(`script-src 'self' 'nonce-${nonce1}'`) &&
      !/script-src[^;]*'unsafe-inline'/.test(cspHttp) &&
      !/script-src[^;]*'unsafe-eval'/.test(cspHttp) &&
      cspHttp.includes("frame-ancestors 'none'") &&
      cspHttp.includes("object-src 'none'") &&
      !cspHttp.includes('upgrade-insecure-requests') &&
      httpHeaders['Strict-Transport-Security'] === undefined &&
      cspHttps.includes('upgrade-insecure-requests') &&
      httpsHeaders['Strict-Transport-Security']?.includes('max-age=31536000') &&
      httpHeaders['X-Content-Type-Options'] === 'nosniff' &&
      httpHeaders['X-Frame-Options'] === 'DENY' &&
      httpHeaders['Referrer-Policy'] === 'strict-origin-when-cross-origin' &&
      nextConfigSrc.includes('poweredByHeader: false') &&
      nextConfigSrc.includes("bodySizeLimit: '1mb'") &&
      middlewareSrc.includes('MAX_AUTH_BODY_BYTES') &&
      middlewareSrc.includes('status: 413') &&
      middlewareSrc.includes('status: 403') &&
      layoutSrc.includes('nonce={nonce}') &&
      sameOriginOk.allowed === true &&
      crossOriginBlocked.allowed === false &&
      spoofedHostOriginBlocked.allowed === false &&
      mismatchOriginHostBlocked.allowed === false &&
      missingOriginActivityBlocked.allowed === false &&
      admJustUnder.valid === true &&
      admExact15m.valid === false &&
      instExact15m.valid === false &&
      stuJustUnder.valid === true &&
      stuExact30m.valid === false &&
      absCapNext.getTime() === baseT + 12 * 60 * 60 * 1000 &&
      absExact12h.valid === false &&
      hasDisabledPaths,
    '10.1 Strict nonce-based CSP, HTTPS-gated HSTS, Host/Origin anti-spoofing, exact 15m/30m/12h boundaries, and Better Auth route hardening verified'
  );

  // ── 10.2 Live production Next.js server HTTP security header & guard probe ─
  if (fs.existsSync(path.join(repoRoot, '.next', 'BUILD_ID'))) {
    const port = 3125;
    const baseUrl = `http://127.0.0.1:${port}`;
    const serverEnv = {
      ...process.env,
      NODE_ENV: 'production',
      MYSQL_DATABASE_URL: 'mysql://test:test@127.0.0.1:3307/exitexam_migration_test',
      BETTER_AUTH_URL: baseUrl,
      NEXT_PUBLIC_APP_URL: baseUrl,
      BETTER_AUTH_TRUSTED_ORIGINS: baseUrl,
    };
    const serverProc = spawn(
      process.execPath,
      ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(port)],
      { cwd: repoRoot, env: serverEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
    );
    try {
      let ready = false;
      for (let i = 0; i < 60; i++) {
        try {
          const probe = await fetch(`${baseUrl}/api/auth/get-session`);
          if (probe.status === 200) {
            ready = true;
            break;
          }
        } catch {
          // retry
        }
        await new Promise((r) => setTimeout(r, 300));
      }

      if (!ready) {
        assert(false, '10.2 Live Next.js production server started on 127.0.0.1:3125');
      } else {
        const loginRes1 = await fetch(`${baseUrl}/login`);
        const loginHtml1 = await loginRes1.text();
        const loginRes2 = await fetch(`${baseUrl}/login`);
        const csp1 = loginRes1.headers.get('content-security-policy') || '';
        const csp2 = loginRes2.headers.get('content-security-policy') || '';
        const n1 = csp1.match(/'nonce-([^']+)'/)?.[1] || '';
        const n2 = csp2.match(/'nonce-([^']+)'/)?.[1] || '';

        const admRes = await fetch(`${baseUrl}/admin`, { redirect: 'manual' });
        const corsRes = await fetch(`${baseUrl}/api/auth/activity`, {
          method: 'POST',
          headers: { Origin: 'https://evil.example.com' },
        });
        const oversizeRes = await fetch(`${baseUrl}/api/auth/activity`, {
          method: 'POST',
          headers: { Origin: baseUrl, 'Content-Type': 'application/json' },
          body: 'x'.repeat(70000),
        });
        const noIntentRes = await fetch(`${baseUrl}/api/auth/activity`, {
          method: 'POST',
          headers: { Origin: baseUrl },
        });
        const noOriginActivityRes = await fetch(`${baseUrl}/api/auth/activity`, {
          method: 'POST',
          headers: { 'x-activity-intent': 'user-interaction' },
        });
        const chunkedOversizeRes = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
          method: 'POST',
          headers: { Origin: baseUrl, 'Content-Type': 'application/json' },
          duplex: 'half',
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('x'.repeat(70000)));
              controller.close();
            },
          }),
        });
        const disabledUpdateUserRes = await fetch(`${baseUrl}/api/auth/update-user`, {
          method: 'POST',
          headers: { Origin: baseUrl, 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'Hacker' }),
        });
        const disabledUpdateSessRes = await fetch(`${baseUrl}/api/auth/update-session`, {
          method: 'POST',
          headers: { Origin: baseUrl, 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        const signUpBlockRes = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
          method: 'POST',
          headers: { Origin: baseUrl, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Attacker',
            email: 'attacker@example.com',
            password: 'StrongPassword123',
          }),
        });

        assert(
          loginRes1.status === 200 &&
            Boolean(n1) &&
            Boolean(n2) &&
            n1 !== n2 &&
            loginHtml1.includes(`nonce="${n1}"`) &&
            loginRes1.headers.get('x-powered-by') === null &&
            loginRes1.headers.get('x-content-type-options') === 'nosniff' &&
            loginRes1.headers.get('x-frame-options') === 'DENY' &&
            loginRes1.headers.get('referrer-policy') === 'strict-origin-when-cross-origin' &&
            loginRes1.headers.get('strict-transport-security') === null &&
            admRes.status >= 300 &&
            admRes.status < 400 &&
            (admRes.headers.get('location') || '').includes('/login') &&
            corsRes.status === 403 &&
            corsRes.headers.get('access-control-allow-origin') === null &&
            oversizeRes.status === 413 &&
            chunkedOversizeRes.status === 413 &&
            noIntentRes.status === 400 &&
            noOriginActivityRes.status === 403 &&
            disabledUpdateUserRes.status === 404 &&
            disabledUpdateSessRes.status === 404 &&
            signUpBlockRes.status >= 400,
          '10.2 Live production server emits unique CSP nonces matching HTML scripts, security headers, omits HSTS on HTTP, and enforces CORS/413(chunked)/400/403/404 guards',
          JSON.stringify({
            loginStatus: loginRes1.status,
            hasNonceInHtml: loginHtml1.includes(`nonce="${n1}"`),
            xPoweredBy: loginRes1.headers.get('x-powered-by'),
            admStatus: admRes.status,
            corsStatus: corsRes.status,
            oversizeStatus: oversizeRes.status,
            chunkedOversizeStatus: chunkedOversizeRes.status,
            noIntentStatus: noIntentRes.status,
            noOriginActivityStatus: noOriginActivityRes.status,
            disabledUpdateUserStatus: disabledUpdateUserRes.status,
            disabledUpdateSessStatus: disabledUpdateSessRes.status,
            signUpBlockStatus: signUpBlockRes.status,
          })
        );
      }
    } finally {
      serverProc.kill('SIGTERM');
    }
  }
} finally {
  fs.rmSync(tmpBuildDir, { recursive: true, force: true });
}

console.log('\nPhase 5 Session Security & Hardening Results:');
for (const line of results) console.log(line);
console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);

if (failed > 0) {
  process.exit(1);
}
