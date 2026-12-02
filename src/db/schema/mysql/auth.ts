import {
  mysqlTable,
  varchar,
  text,
  timestamp,
  boolean,
  index,
  uniqueIndex,
} from 'drizzle-orm/mysql-core';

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
    email: varchar('email', { length: 255 }).notNull().unique(),
    emailVerified: boolean('email_verified').default(false).notNull(),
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

export type MySqlUser = typeof user.$inferSelect;
export type MySqlNewUser = typeof user.$inferInsert;
export type MySqlSession = typeof session.$inferSelect;
export type MySqlNewSession = typeof session.$inferInsert;
export type MySqlAccount = typeof account.$inferSelect;
export type MySqlNewAccount = typeof account.$inferInsert;
export type MySqlVerification = typeof verification.$inferSelect;
export type MySqlNewVerification = typeof verification.$inferInsert;
