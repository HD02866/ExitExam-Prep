import mysql, { type Pool, type PoolOptions } from 'mysql2/promise';
import { drizzle, type MySql2Database } from 'drizzle-orm/mysql2';
import * as schema from './schema/mysql/index';

// Server-side boundary protection
if (typeof window !== 'undefined') {
  throw new Error('Database modules cannot be loaded on the client.');
}

declare global {
  // eslint-disable-next-line no-var
  var __mysqlPool: Pool | undefined;
}

/**
 * Configure MySQL connection pool.
 *
 * Reads configuration from environment variables:
 * - MYSQL_DATABASE_URL: Full connection URI (e.g., mysql://user:pass@host:3306/db)
 * - Or individual variables: MYSQL_HOST, MYSQL_PORT, MYSQL_USER, MYSQL_PASSWORD, MYSQL_DATABASE
 * - Pool tuning: MYSQL_POOL_MAX (default 10), MYSQL_SSL (default false)
 *
 * Lazy connection pooling: creating the pool does not connect or execute queries immediately.
 */
function createMySqlPool(): Pool {
  const discreteConfigAvailable = Boolean(
    process.env.MYSQL_HOST &&
    process.env.MYSQL_USER &&
    process.env.MYSQL_PASSWORD &&
    process.env.MYSQL_DATABASE
  );

  const connectionUri =
    process.env.MYSQL_DATABASE_URL ||
    (process.env.DATABASE_URL?.startsWith('mysql://') ? process.env.DATABASE_URL : undefined) ||
    (discreteConfigAvailable
      ? `mysql://${encodeURIComponent(process.env.MYSQL_USER!)}:${encodeURIComponent(process.env.MYSQL_PASSWORD!)}@${process.env.MYSQL_HOST}:${process.env.MYSQL_PORT || '3306'}/${encodeURIComponent(process.env.MYSQL_DATABASE!)}`
      : undefined);

  if (!connectionUri) {
    throw new Error(
      'MySQL configuration missing: set MYSQL_DATABASE_URL or all required MYSQL_* connection variables.'
    );
  }

  const poolOptions: PoolOptions = {
    uri: connectionUri,
    timezone: 'Z',
    waitForConnections: true,
    connectionLimit: parseInt(process.env.MYSQL_POOL_MAX || '10', 10),
    maxIdle: parseInt(process.env.MYSQL_POOL_MAX || '10', 10),
    idleTimeout: 30000,
    connectTimeout: 10000,
    queueLimit: 0,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
  };

  // Optional discrete overrides
  if (process.env.MYSQL_HOST) poolOptions.host = process.env.MYSQL_HOST;
  if (process.env.MYSQL_PORT) poolOptions.port = parseInt(process.env.MYSQL_PORT, 10);
  if (process.env.MYSQL_USER) poolOptions.user = process.env.MYSQL_USER;
  if (process.env.MYSQL_PASSWORD) poolOptions.password = process.env.MYSQL_PASSWORD;
  if (process.env.MYSQL_DATABASE) poolOptions.database = process.env.MYSQL_DATABASE;

  if (process.env.MYSQL_SSL === 'true') {
    poolOptions.ssl = { rejectUnauthorized: false };
  }

  const pool = mysql.createPool(poolOptions);
  const rawPool = (pool as unknown as { pool?: { on?: (ev: string, cb: (conn: { query: (sql: string) => void }) => void) => void } }).pool;
  if (rawPool?.on) {
    rawPool.on('connection', (connection) => {
      connection.query("SET time_zone = '+00:00'");
    });
  }

  return pool;
}

// In development, preserve pool instance across Hot Module Reloads (HMR)
const mysqlPool: Pool = global.__mysqlPool || createMySqlPool();
if (process.env.NODE_ENV !== 'production') {
  global.__mysqlPool = mysqlPool;
}

/**
 * Drizzle ORM MySQL Client Instance
 * Configured with MySQL dialect, relational schema support, and connection pooling.
 */
export const mysqlDb: MySql2Database<typeof schema> = drizzle(mysqlPool, {
  schema,
  mode: 'default',
  logger: process.env.NODE_ENV === 'development' && process.env.DEBUG_DRIZZLE === 'true',
});

export { mysqlPool };

/**
 * Diagnostic MySQL connection check utility.
 * Safe to call at runtime; does not connect during module initialization.
 */
export async function testMySqlConnection(): Promise<{ ok: boolean; message: string }> {
  try {
    const connection = await mysqlPool.getConnection();
    try {
      await connection.query('SELECT 1 as connected');
      return { ok: true, message: 'MySQL connection successful' };
    } finally {
      connection.release();
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown MySQL connection error';
    return { ok: false, message };
  }
}
