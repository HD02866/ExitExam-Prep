import {
  mysqlTable,
  varchar,
  text,
  timestamp,
  mysqlEnum,
  index,
  check,
} from 'drizzle-orm/mysql-core';
import { sql } from 'drizzle-orm';

/**
 * Public Contact Form Submissions Table (MySQL Dialect)
 * Dedicated storage for unauthenticated and authenticated homepage Contact Us inquiries.
 * Keeps internal role-authorized `conversations` / `conversation_messages` untouched.
 */
export const contactSubmissions = mysqlTable(
  'contact_submissions',
  {
    id: varchar('id', { length: 36 })
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    fullName: varchar('full_name', { length: 120 }).notNull(),
    email: varchar('email', { length: 254 }).notNull(),
    subject: varchar('subject', { length: 160 }).notNull(),
    message: text('message').notNull(),
    status: mysqlEnum('status', ['new', 'in_review', 'resolved', 'archived'])
      .default('new')
      .notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_contact_submissions_status_created').on(table.status, table.createdAt),
    index('idx_contact_submissions_email_created').on(table.email, table.createdAt),
    check(
      'check_contact_submission_status',
      sql`${table.status} IN ('new', 'in_review', 'resolved', 'archived')`
    ),
  ]
);

export type MySqlContactSubmission = typeof contactSubmissions.$inferSelect;
export type MySqlNewContactSubmission = typeof contactSubmissions.$inferInsert;
export type ContactSubmissionStatus = MySqlContactSubmission['status'];
