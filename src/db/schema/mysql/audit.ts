import { mysqlTable, varchar, timestamp, json, index } from 'drizzle-orm/mysql-core';
import { profiles } from './academic';

/**
 * Administrative Activity Logs Table (MySQL Dialect)
 * Immutable audit trail recording administrative governance actions.
 * Preserves audit log rows when admin profiles are removed (ON DELETE SET NULL).
 */
export const adminActivityLogs = mysqlTable(
  'admin_activity_logs',
  {
    id: varchar('id', { length: 36 })
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    adminId: varchar('admin_id', { length: 36 }).references(() => profiles.id, {
      onDelete: 'set null',
    }),
    adminEmail: varchar('admin_email', { length: 255 }).notNull(),
    adminName: varchar('admin_name', { length: 255 }).notNull(),
    actionType: varchar('action_type', { length: 100 }).notNull(),
    entityType: varchar('entity_type', { length: 100 }).notNull(),
    entityId: varchar('entity_id', { length: 255 }),
    details: json('details').$type<Record<string, unknown>>().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_activity_logs_admin_id').on(table.adminId),
    index('idx_activity_logs_action').on(table.actionType),
    index('idx_activity_logs_entity').on(table.entityType),
    index('idx_activity_logs_created_at').on(table.createdAt),
  ]
);

export type MySqlAdminActivityLog = typeof adminActivityLogs.$inferSelect;
export type MySqlNewAdminActivityLog = typeof adminActivityLogs.$inferInsert;
