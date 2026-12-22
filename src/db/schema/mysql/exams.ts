import {
  mysqlTable,
  varchar,
  text,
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
import { departments, courses, profiles } from './academic';

/**
 * Examinations Table (MySQL Dialect)
 * Represents Exit Examinations and Course Examinations with lifecycle states and academic settings.
 */
export const exams = mysqlTable(
  'exams',
  {
    id: varchar('id', { length: 36 })
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    title: varchar('title', { length: 255 }).notNull(),
    description: text('description'),
    departmentId: varchar('department_id', { length: 36 })
      .notNull()
      .references(() => departments.id, { onDelete: 'restrict' }),
    examType: mysqlEnum('exam_type', ['exit_exam', 'course_exam']).notNull(),
    // MySQL 8.4 compatibility: uses ON DELETE RESTRICT instead of PostgreSQL's ON DELETE SET NULL
    // so MySQL permits check_exam_type_course on course_id (MySQL forbids CHECK constraints on
    // columns mutated by ON DELETE SET NULL / CASCADE FK actions). Matches src/actions/courses.ts
    // deleteCourse(), which blocks deleting any course referenced by any examination.
    courseId: varchar('course_id', { length: 36 }).references(() => courses.id, {
      onDelete: 'restrict',
    }),
    examYear: int('exam_year').notNull(),
    durationMinutes: int('duration_minutes').notNull(),
    totalQuestions: int('total_questions').default(0).notNull(),
    maxAttempts: int('max_attempts').default(1).notNull(),
    allowUnlimitedAttempts: boolean('allow_unlimited_attempts').default(false).notNull(),
    resultReviewMode: mysqlEnum('result_review_mode', [
      'no_review',
      'review_without_answers',
      'review_with_answers',
    ])
      .default('no_review')
      .notNull(),
    passingScore: decimal('passing_score', { precision: 5, scale: 2 }).default('50.00').notNull(),
    status: mysqlEnum('status', ['draft', 'published', 'archived']).default('draft').notNull(),
    createdBy: varchar('created_by', { length: 36 })
      .notNull()
      .references(() => profiles.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (table) => [
    index('idx_exams_department_id').on(table.departmentId),
    index('idx_exams_course_id').on(table.courseId),
    index('idx_exams_status').on(table.status),
    index('idx_exams_created_by').on(table.createdBy),
    index('idx_exams_exam_type').on(table.examType),
    index('idx_exams_exam_year').on(table.examYear),
    index('idx_exams_created_at').on(table.createdAt),
    check('check_exam_year', sql`${table.examYear} >= 2000 AND ${table.examYear} <= 2100`),
    check('check_exam_duration', sql`${table.durationMinutes} > 0`),
    check('check_exam_total_questions', sql`${table.totalQuestions} >= 0`),
    check('check_exam_max_attempts', sql`${table.maxAttempts} >= 1`),
    check(
      'check_exam_passing_score',
      sql`${table.passingScore} >= 0 AND ${table.passingScore} <= 100`
    ),
    check(
      'check_exam_type_course',
      sql`(${table.examType} = 'course_exam' AND ${table.courseId} IS NOT NULL) OR (${table.examType} = 'exit_exam')`
    ),
    check(
      'check_exam_result_review_mode',
      sql`${table.resultReviewMode} IN ('no_review', 'review_without_answers', 'review_with_answers')`
    ),
  ]
);

/**
 * Questions Table (MySQL Dialect)
 * Individual multiple choice questions belonging to an examination.
 */
export const questions = mysqlTable(
  'questions',
  {
    id: varchar('id', { length: 36 })
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    examId: varchar('exam_id', { length: 36 })
      .notNull()
      .references(() => exams.id, { onDelete: 'cascade' }),
    questionText: text('question_text').notNull(),
    questionOrder: int('question_order').default(1).notNull(),
    explanation: text('explanation'),
    points: decimal('points', { precision: 5, scale: 2 }).default('1.00').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (table) => [
    index('idx_questions_exam_id').on(table.examId),
    index('idx_questions_exam_order').on(table.examId, table.questionOrder),
    check('check_question_points', sql`${table.points} > 0`),
    check('check_question_order', sql`${table.questionOrder} >= 1`),
  ]
);

/**
 * Question Options Table (MySQL Dialect)
 * Stores exactly 4 answer options (A, B, C, D) per question with at most one correct answer.
 * Enforces single-correct-answer uniqueness across multiple questions and options using a
 * virtual generated column:
 * correct_question_id = CASE WHEN is_correct = 1 THEN question_id ELSE NULL END
 * Combined with a UNIQUE constraint, multiple NULL values are permitted by MySQL InnoDB,
 * strictly guaranteeing at most one correct option per question.
 */
export const questionOptions = mysqlTable(
  'question_options',
  {
    id: varchar('id', { length: 36 })
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    questionId: varchar('question_id', { length: 36 })
      .notNull()
      .references(() => questions.id, { onDelete: 'cascade' }),
    optionKey: mysqlEnum('option_key', ['A', 'B', 'C', 'D']).notNull(),
    optionText: text('option_text').notNull(),
    isCorrect: boolean('is_correct').default(false).notNull(),
    correctQuestionId: varchar('correct_question_id', { length: 36 }).generatedAlwaysAs(
      (): any => sql`(CASE WHEN \`is_correct\` = 1 THEN \`question_id\` ELSE NULL END)`,
      { mode: 'virtual' }
    ),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (table) => [
    unique('uq_question_option_key').on(table.questionId, table.optionKey),
    uniqueIndex('uq_question_one_correct').on(table.correctQuestionId),
    index('idx_question_options_question_id').on(table.questionId),
    index('idx_question_options_is_correct').on(table.questionId, table.isCorrect),
  ]
);

export type MySqlExam = typeof exams.$inferSelect;
export type MySqlNewExam = typeof exams.$inferInsert;
export type MySqlQuestion = typeof questions.$inferSelect;
export type MySqlNewQuestion = typeof questions.$inferInsert;
export type MySqlQuestionOption = typeof questionOptions.$inferSelect;
export type MySqlNewQuestionOption = typeof questionOptions.$inferInsert;
