import {
  mysqlTable,
  varchar,
  text,
  timestamp,
  boolean,
  int,
  mysqlEnum,
  index,
  uniqueIndex,
  check,
} from 'drizzle-orm/mysql-core';
import { sql } from 'drizzle-orm';

/**
 * Better Auth Core User Table (MySQL Dialect)
 * UUID primary key represented as varchar(36) preserving platform conventions.
 */
export const user = mysqlTable(
  'user',
  {
    id: varchar('id', { length: 36 })
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    name: varchar('name', { length: 255 }).notNull(),
    username: varchar('username', { length: 30 }).unique(),
    displayUsername: varchar('display_username', { length: 30 }),
    email: varchar('email', { length: 255 }).notNull().unique(),
    emailVerified: boolean('email_verified').default(false).notNull(),
    mustChangePassword: boolean('must_change_password').default(false).notNull(),
    image: text('image'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (table) => [
    index('idx_user_email').on(table.email),
  ]
);

/**
 * Better Auth Session Table (MySQL Dialect)
 * Database-backed session validation.
 */
export const session = mysqlTable(
  'session',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    userId: varchar('user_id', { length: 36 })
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    token: varchar('token', { length: 255 }).notNull().unique(),
    expiresAt: timestamp('expires_at').notNull(),
    ipAddress: varchar('ip_address', { length: 45 }),
    userAgent: text('user_agent'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (table) => [
    index('idx_session_user_id').on(table.userId),
    uniqueIndex('idx_session_token').on(table.token),
  ]
);

/**
 * Better Auth Account Table (MySQL Dialect)
 * Stores credentials, password hashes, and OAuth bindings.
 */
export const account = mysqlTable(
  'account',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    userId: varchar('user_id', { length: 36 })
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accountId: varchar('account_id', { length: 255 }).notNull(),
    providerId: varchar('provider_id', { length: 255 }).notNull(),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at'),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (table) => [
    index('idx_account_user_id').on(table.userId),
  ]
);

/**
 * Better Auth Verification Table (MySQL Dialect)
 * Email verification and password reset tokens.
 */
export const verification = mysqlTable(
  'verification',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    identifier: varchar('identifier', { length: 255 }).notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (table) => [
    index('idx_verification_identifier').on(table.identifier),
  ]
);

/**
 * Hardened Authentication Challenges Table (MySQL Dialect)
 * Stores hashed OTPs (registration) and password reset tokens with expiration,
 * brute-force attempt caps, resend cooldown tracking, and single-use locking.
 * Plaintext secrets are NEVER stored.
 */
export const authChallenges = mysqlTable(
  'auth_challenges',
  {
    id: varchar('id', { length: 36 })
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    purpose: mysqlEnum('purpose', [
      'registration_otp',
      'password_reset',
      'email_verification',
      'recovery_reset',
      'student_register',
    ]).notNull(),
    identifier: varchar('identifier', { length: 255 }).notNull(),
    userId: varchar('user_id', { length: 36 }).references(() => user.id, {
      onDelete: 'cascade',
    }),
    secretHash: varchar('secret_hash', { length: 128 }).notNull(),
    attemptCount: int('attempt_count').default(0).notNull(),
    maxAttempts: int('max_attempts').default(5).notNull(),
    resendCount: int('resend_count').default(1).notNull(),
    lastSentAt: timestamp('last_sent_at').defaultNow().notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    usedAt: timestamp('used_at'),
    requestedIp: varchar('requested_ip', { length: 64 }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (table) => [
    index('idx_auth_challenges_lookup').on(table.purpose, table.identifier, table.createdAt),
    index('idx_auth_challenges_hash').on(table.purpose, table.secretHash),
    index('idx_auth_challenges_ip').on(table.purpose, table.requestedIp, table.createdAt),
    check(
      'check_auth_challenge_purpose',
      sql`${table.purpose} IN ('registration_otp', 'password_reset', 'email_verification', 'recovery_reset', 'student_register')`
    ),
    check(
      'check_auth_challenge_attempts',
      sql`${table.attemptCount} >= 0 AND ${table.maxAttempts} >= 1`
    ),
    check('check_auth_challenge_resend', sql`${table.resendCount} >= 1`),
  ]
);

/**
 * Independent Personal Recovery Codes Table (MySQL Dialect)
 * Stores ONLY salted/HMAC hashes of single-use student recovery codes,
 * with brute-force attempt caps, revocation on rotation, and used timestamps.
 * Plaintext recovery codes are NEVER stored.
 */
export const recoveryCodes = mysqlTable(
  'recovery_codes',
  {
    id: varchar('id', { length: 36 })
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    userId: varchar('user_id', { length: 36 })
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    codeHash: varchar('code_hash', { length: 128 }).notNull(),
    failedAttempts: int('failed_attempts').default(0).notNull(),
    maxAttempts: int('max_attempts').default(5).notNull(),
    usedAt: timestamp('used_at'),
    revokedAt: timestamp('revoked_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (table) => [
    index('idx_recovery_codes_user').on(table.userId, table.createdAt),
    check(
      'check_recovery_code_attempts',
      sql`${table.failedAttempts} >= 0 AND ${table.maxAttempts} >= 1`
    ),
  ]
);

export type MySqlUser = typeof user.$inferSelect;
export type MySqlNewUser = typeof user.$inferInsert;
export type MySqlSession = typeof session.$inferSelect;
export type MySqlNewSession = typeof session.$inferInsert;
export type MySqlAccount = typeof account.$inferSelect;
export type MySqlNewAccount = typeof account.$inferInsert;
export type MySqlVerification = typeof verification.$inferSelect;
export type MySqlNewVerification = typeof verification.$inferInsert;
export type MySqlAuthChallenge = typeof authChallenges.$inferSelect;
export type MySqlNewAuthChallenge = typeof authChallenges.$inferInsert;
export type MySqlRecoveryCode = typeof recoveryCodes.$inferSelect;
export type MySqlNewRecoveryCode = typeof recoveryCodes.$inferInsert;
