import {
  mysqlTable,
  varchar,
  timestamp,
  boolean,
  int,
  decimal,
  mysqlEnum,
  index,
  uniqueIndex,
  unique,
  check,
} from 'drizzle-orm/mysql-core';
import { sql } from 'drizzle-orm';
import { profiles } from './academic';
import { exams, questionOptions, questions } from './exams';

/**
 * Exam Attempts Table (MySQL Dialect)
 * Tracks each student's timed examination attempt, server deadline, and finalized score.
 *
 * Uses a virtual generated column `active_attempt_key` combined with a UNIQUE index so
 * MySQL InnoDB enforces at most one `in_progress` attempt per (student_id, exam_id)
 * even under concurrent requests, while allowing multiple completed/expired attempts.
 */
export const examAttempts = mysqlTable(
  'exam_attempts',
  {
    id: varchar('id', { length: 36 })
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    examId: varchar('exam_id', { length: 36 })
      .notNull()
      .references(() => exams.id, { onDelete: 'restrict' }),
    studentId: varchar('student_id', { length: 36 })
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    attemptNumber: int('attempt_number').notNull(),
    status: mysqlEnum('status', ['in_progress', 'submitted', 'expired', 'terminated'])
      .default('in_progress')
      .notNull(),
    activeAttemptKey: varchar('active_attempt_key', { length: 80 }).generatedAlwaysAs(
      (): any =>
        sql`(CASE WHEN \`status\` = 'in_progress' THEN CONCAT(\`student_id\`, ':', \`exam_id\`) ELSE NULL END)`,
      { mode: 'virtual' }
    ),
    startedAt: timestamp('started_at').defaultNow().notNull(),
    deadlineAt: timestamp('deadline_at').notNull(),
    submittedAt: timestamp('submitted_at'),
    earnedMarks: decimal('earned_marks', { precision: 7, scale: 2 }),
    maxMarks: decimal('max_marks', { precision: 7, scale: 2 }),
    percentage: decimal('percentage', { precision: 5, scale: 2 }),
    passed: boolean('passed'),
    violationCount: int('violation_count').default(0).notNull(),
    integrityStatus: mysqlEnum('integrity_status', [
      'clean',
      'warned',
      'flagged_review',
      'auto_submitted',
      'terminated',
    ])
      .default('clean')
      .notNull(),
    terminationReason: varchar('termination_reason', { length: 500 }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (table) => [
    unique('uq_exam_student_attempt_num').on(
      table.examId,
      table.studentId,
      table.attemptNumber
    ),
    uniqueIndex('uq_attempt_one_active').on(table.activeAttemptKey),
    index('idx_attempts_exam_id').on(table.examId),
    index('idx_attempts_student_id').on(table.studentId),
    index('idx_attempts_status').on(table.status),
    index('idx_attempts_student_exam').on(table.studentId, table.examId),
    check(
      'check_attempt_status',
      sql`${table.status} IN ('in_progress', 'submitted', 'expired', 'terminated')`
    ),
    check('check_attempt_number', sql`${table.attemptNumber} >= 1`),
    check('check_attempt_deadline', sql`${table.deadlineAt} >= ${table.startedAt}`),
    check(
      'check_attempt_marks',
      sql`(${table.earnedMarks} IS NULL AND ${table.maxMarks} IS NULL) OR (${table.earnedMarks} >= 0 AND ${table.maxMarks} >= 0 AND ${table.earnedMarks} <= ${table.maxMarks})`
    ),
    check(
      'check_attempt_percentage',
      sql`${table.percentage} IS NULL OR (${table.percentage} >= 0 AND ${table.percentage} <= 100)`
    ),
    check('check_attempt_violation_count', sql`${table.violationCount} >= 0`),
    check(
      'check_attempt_integrity_status',
      sql`${table.integrityStatus} IN ('clean', 'warned', 'flagged_review', 'auto_submitted', 'terminated')`
    ),
  ]
);

/**
 * Student Answers Table (MySQL Dialect)
 * Stores at most one authoritative answer per (attempt_id, question_id).
 */
export const studentAnswers = mysqlTable(
  'student_answers',
  {
    id: varchar('id', { length: 36 })
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    attemptId: varchar('attempt_id', { length: 36 })
      .notNull()
      .references(() => examAttempts.id, { onDelete: 'cascade' }),
    questionId: varchar('question_id', { length: 36 })
      .notNull()
      .references(() => questions.id, { onDelete: 'restrict' }),
    selectedOptionId: varchar('selected_option_id', { length: 36 }).references(
      () => questionOptions.id,
      { onDelete: 'restrict' }
    ),
    selectedOptionKey: mysqlEnum('selected_option_key', ['A', 'B', 'C', 'D']),
    savedAt: timestamp('saved_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (table) => [
    unique('uq_answer_attempt_question').on(table.attemptId, table.questionId),
    index('idx_answers_attempt_id').on(table.attemptId),
    index('idx_answers_question_id').on(table.questionId),
    index('idx_answers_option_id').on(table.selectedOptionId),
  ]
);

/**
 * Student Question Flags Table (MySQL Dialect)
 * Tracks per-attempt question review flags completely separate from selected answers.
 */
export const studentQuestionFlags = mysqlTable(
  'student_question_flags',
  {
    id: varchar('id', { length: 36 })
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    attemptId: varchar('attempt_id', { length: 36 })
      .notNull()
      .references(() => examAttempts.id, { onDelete: 'cascade' }),
    questionId: varchar('question_id', { length: 36 })
      .notNull()
      .references(() => questions.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    unique('uq_flag_attempt_question').on(table.attemptId, table.questionId),
    index('idx_flags_attempt_id').on(table.attemptId),
    index('idx_flags_question_id').on(table.questionId),
  ]
);

/**
 * Examination Violation Events Table (MySQL Dialect)
 * Auditable, server-timestamped integrity events recorded during an active attempt.
 */
export const examViolationEvents = mysqlTable(
  'exam_violation_events',
  {
    id: varchar('id', { length: 36 })
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    attemptId: varchar('attempt_id', { length: 36 })
      .notNull()
      .references(() => examAttempts.id, { onDelete: 'cascade' }),
    studentId: varchar('student_id', { length: 36 })
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    eventType: mysqlEnum('event_type', [
      'fullscreen_exit',
      'tab_hidden',
      'window_blur',
      'navigation_attempt',
      'fullscreen_denied',
    ]).notNull(),
    clientEventId: varchar('client_event_id', { length: 64 }).notNull(),
    details: varchar('details', { length: 500 }),
    occurredAt: timestamp('occurred_at').defaultNow().notNull(),
  },
  (table) => [
    unique('uq_violation_attempt_client_evt').on(table.attemptId, table.clientEventId),
    index('idx_violations_attempt_id').on(table.attemptId),
    index('idx_violations_student_id').on(table.studentId),
    index('idx_violations_attempt_occurred').on(table.attemptId, table.occurredAt),
    check(
      'check_violation_event_type',
      sql`${table.eventType} IN ('fullscreen_exit', 'tab_hidden', 'window_blur', 'navigation_attempt', 'fullscreen_denied')`
    ),
  ]
);

export const examRetakeAuthorizations = mysqlTable(
  'exam_retake_authorizations',
  {
    id: varchar('id', { length: 36 })
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    examId: varchar('exam_id', { length: 36 })
      .notNull()
      .references(() => exams.id, { onDelete: 'cascade' }),
    studentId: varchar('student_id', { length: 36 })
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    authorizedBy: varchar('authorized_by', { length: 36 }).references(
      () => profiles.id,
      { onDelete: 'set null' }
    ),
    authorizedByName: varchar('authorized_by_name', { length: 255 }).notNull(),
    authorizedByEmail: varchar('authorized_by_email', { length: 255 }).notNull(),
    authorizedByRole: mysqlEnum('authorized_by_role', ['admin', 'instructor']).notNull(),
    sourceAttemptId: varchar('source_attempt_id', { length: 36 }).references(
      () => examAttempts.id,
      { onDelete: 'set null' }
    ),
    additionalAttempts: int('additional_attempts').default(1).notNull(),
    reason: varchar('reason', { length: 500 }).notNull(),
    revokedAt: timestamp('revoked_at'),
    revokedBy: varchar('revoked_by', { length: 36 }).references(
      () => profiles.id,
      { onDelete: 'set null' }
    ),
    revokedByName: varchar('revoked_by_name', { length: 255 }),
    revokedByEmail: varchar('revoked_by_email', { length: 255 }),
    revocationReason: varchar('revocation_reason', { length: 500 }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_retake_auth_student_exam').on(table.studentId, table.examId),
    index('idx_retake_auth_exam_created').on(table.examId, table.createdAt),
    index('idx_retake_auth_authorized_by').on(table.authorizedBy),
    index('idx_retake_auth_source_attempt').on(table.sourceAttemptId),
    index('idx_retake_auth_revoked_at').on(table.revokedAt),
    check(
      'check_retake_additional_attempts',
      sql`${table.additionalAttempts} >= 1 AND ${table.additionalAttempts} <= 10`
    ),
    check(
      'check_retake_authorized_role',
      sql`${table.authorizedByRole} IN ('admin', 'instructor')`
    ),
  ]
);

export type MySqlExamAttempt = typeof examAttempts.$inferSelect;
export type MySqlNewExamAttempt = typeof examAttempts.$inferInsert;
export type MySqlStudentAnswer = typeof studentAnswers.$inferSelect;
export type MySqlNewStudentAnswer = typeof studentAnswers.$inferInsert;
export type MySqlStudentQuestionFlag = typeof studentQuestionFlags.$inferSelect;
export type MySqlNewStudentQuestionFlag = typeof studentQuestionFlags.$inferInsert;
export type MySqlExamViolationEvent = typeof examViolationEvents.$inferSelect;
export type MySqlNewExamViolationEvent = typeof examViolationEvents.$inferInsert;
export type MySqlExamRetakeAuthorization = typeof examRetakeAuthorizations.$inferSelect;
export type MySqlNewExamRetakeAuthorization = typeof examRetakeAuthorizations.$inferInsert;
