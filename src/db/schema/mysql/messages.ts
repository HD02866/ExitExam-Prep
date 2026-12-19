import {
  mysqlTable,
  varchar,
  text,
  timestamp,
  mysqlEnum,
  index,
  unique,
  check,
} from 'drizzle-orm/mysql-core';
import { sql } from 'drizzle-orm';
import { departments, profiles } from './academic';
import { exams } from './exams';

/**
 * Internal Communication Conversations Table (MySQL Dialect)
 * Structured role-authorized conversations between Students, Instructors, and Admins.
 */
export const conversations = mysqlTable(
  'conversations',
  {
    id: varchar('id', { length: 36 })
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    subject: varchar('subject', { length: 200 }).notNull(),
    category: mysqlEnum('category', [
      'examination',
      'technical_support',
      'account',
      'general',
    ])
      .default('general')
      .notNull(),
    status: mysqlEnum('status', ['open', 'closed']).default('open').notNull(),
    recipientType: mysqlEnum('recipient_type', ['instructor', 'admin']).notNull(),
    creatorId: varchar('creator_id', { length: 36 })
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    studentId: varchar('student_id', { length: 36 }).references(() => profiles.id, {
      onDelete: 'cascade',
    }),
    departmentId: varchar('department_id', { length: 36 }).references(
      () => departments.id,
      { onDelete: 'set null' }
    ),
    examId: varchar('exam_id', { length: 36 }).references(() => exams.id, {
      onDelete: 'set null',
    }),
    assignedInstructorId: varchar('assigned_instructor_id', { length: 36 }).references(
      () => profiles.id,
      { onDelete: 'set null' }
    ),
    assignedAdminId: varchar('assigned_admin_id', { length: 36 }).references(
      () => profiles.id,
      { onDelete: 'set null' }
    ),
    lastMessageId: varchar('last_message_id', { length: 36 }),
    lastMessageSenderId: varchar('last_message_sender_id', { length: 36 }).references(
      () => profiles.id,
      { onDelete: 'set null' }
    ),
    lastMessagePreview: varchar('last_message_preview', { length: 240 }).notNull(),
    lastMessageAt: timestamp('last_message_at').defaultNow().notNull(),
    closedAt: timestamp('closed_at'),
    closedBy: varchar('closed_by', { length: 36 }).references(() => profiles.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (table) => [
    index('idx_conversations_creator').on(table.creatorId),
    index('idx_conversations_student').on(table.studentId),
    index('idx_conversations_department').on(table.departmentId),
    index('idx_conversations_exam').on(table.examId),
    index('idx_conversations_assigned_inst').on(table.assignedInstructorId),
    index('idx_conversations_assigned_admin').on(table.assignedAdminId),
    index('idx_conversations_recipient_status').on(table.recipientType, table.status),
    index('idx_conversations_last_msg_at').on(table.lastMessageAt),
    check(
      'check_conversation_category',
      sql`${table.category} IN ('examination', 'technical_support', 'account', 'general')`
    ),
    check(
      'check_conversation_status',
      sql`${table.status} IN ('open', 'closed')`
    ),
    check(
      'check_conversation_recipient_type',
      sql`${table.recipientType} IN ('instructor', 'admin')`
    ),
  ]
);

/**
 * Conversation Messages Table (MySQL Dialect)
 * Chronological plain-text messages within an internal conversation.
 */
export const conversationMessages = mysqlTable(
  'conversation_messages',
  {
    id: varchar('id', { length: 36 })
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    conversationId: varchar('conversation_id', { length: 36 })
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    senderId: varchar('sender_id', { length: 36 })
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    senderRole: mysqlEnum('sender_role', ['admin', 'instructor', 'student']).notNull(),
    body: text('body').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_conv_messages_conv_created').on(table.conversationId, table.createdAt),
    index('idx_conv_messages_sender_created').on(table.senderId, table.createdAt),
    check(
      'check_conv_message_sender_role',
      sql`${table.senderRole} IN ('admin', 'instructor', 'student')`
    ),
  ]
);

/**
 * Conversation Per-User Read Tracking Table (MySQL Dialect)
 * Stores last_read_message_id so unread detection is exact even under sub-second replies.
 */
export const conversationReads = mysqlTable(
  'conversation_reads',
  {
    id: varchar('id', { length: 36 })
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    conversationId: varchar('conversation_id', { length: 36 })
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    userId: varchar('user_id', { length: 36 })
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    lastReadMessageId: varchar('last_read_message_id', { length: 36 }),
    lastReadAt: timestamp('last_read_at').defaultNow().notNull(),
  },
  (table) => [
    unique('uq_conv_read_user').on(table.conversationId, table.userId),
    index('idx_conv_reads_user').on(table.userId),
  ]
);

export type MySqlConversation = typeof conversations.$inferSelect;
export type MySqlNewConversation = typeof conversations.$inferInsert;
export type MySqlConversationMessage = typeof conversationMessages.$inferSelect;
export type MySqlNewConversationMessage = typeof conversationMessages.$inferInsert;
export type MySqlConversationRead = typeof conversationReads.$inferSelect;
export type MySqlNewConversationRead = typeof conversationReads.$inferInsert;
