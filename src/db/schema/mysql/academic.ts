import {
  mysqlTable,
  varchar,
  text,
  timestamp,
  boolean,
  mysqlEnum,
  index,
  uniqueIndex,
  unique,
  check,
} from 'drizzle-orm/mysql-core';
import { sql } from 'drizzle-orm';
import { user } from './auth';

/**
 * Academic Departments Table (MySQL Dialect)
 * Represents university academic departments.
 */
export const departments = mysqlTable(
  'departments',
  {
    id: varchar('id', { length: 36 })
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    name: varchar('name', { length: 255 }).notNull(),
    code: varchar('code', { length: 50 }).notNull().unique(),
    description: text('description'),
    isActive: boolean('is_active').default(true).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (table) => [
    index('idx_departments_active').on(table.isActive),
    uniqueIndex('uq_departments_name').on(table.name),
    uniqueIndex('uq_departments_code').on(table.code),
  ]
);

/**
 * User Profiles Table (MySQL Dialect)
 * Domain profile information linked 1:1 with Better Auth's user table.
 */
export const profiles = mysqlTable(
  'profiles',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .references(() => user.id, { onDelete: 'cascade' }),
    fullName: varchar('full_name', { length: 255 }).notNull(),
    email: varchar('email', { length: 255 }).notNull().unique(),
    role: mysqlEnum('role', ['admin', 'instructor', 'student']).default('student').notNull(),
    departmentId: varchar('department_id', { length: 36 }).references(() => departments.id, {
      onDelete: 'set null',
    }),
    accountStatus: mysqlEnum('account_status', ['active', 'inactive', 'suspended'])
      .default('active')
      .notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (table) => [
    index('idx_profiles_role').on(table.role),
    index('idx_profiles_dept').on(table.departmentId),
    index('idx_profiles_status').on(table.accountStatus),
    check('check_profile_role', sql`${table.role} IN ('admin', 'instructor', 'student')`),
    check(
      'check_profile_account_status',
      sql`${table.accountStatus} IN ('active', 'inactive', 'suspended')`
    ),
  ]
);

/**
 * Courses Table (MySQL Dialect)
 * Specific academic courses within departments.
 */
export const courses = mysqlTable(
  'courses',
  {
    id: varchar('id', { length: 36 })
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    code: varchar('code', { length: 50 }).notNull(),
    title: varchar('title', { length: 255 }).notNull(),
    description: text('description'),
    departmentId: varchar('department_id', { length: 36 })
      .notNull()
      .references(() => departments.id, { onDelete: 'cascade' }),
    isActive: boolean('is_active').default(true).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().onUpdateNow().notNull(),
  },
  (table) => [
    unique('uq_course_dept_code').on(table.departmentId, table.code),
    index('idx_courses_dept').on(table.departmentId),
    index('idx_courses_active').on(table.isActive),
  ]
);

/**
 * Instructor Department Assignments Table (MySQL Dialect)
 * Scopes instructor authorization to assigned academic departments.
 */
export const instructorDepartments = mysqlTable(
  'instructor_departments',
  {
    id: varchar('id', { length: 36 })
      .$defaultFn(() => crypto.randomUUID())
      .primaryKey(),
    instructorId: varchar('instructor_id', { length: 36 })
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    departmentId: varchar('department_id', { length: 36 })
      .notNull()
      .references(() => departments.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    unique('uq_instructor_dept').on(table.instructorId, table.departmentId),
    index('idx_inst_dept_inst').on(table.instructorId),
    index('idx_inst_dept_dept').on(table.departmentId),
  ]
);

export type MySqlDepartment = typeof departments.$inferSelect;
export type MySqlNewDepartment = typeof departments.$inferInsert;
export type MySqlProfile = typeof profiles.$inferSelect;
export type MySqlNewProfile = typeof profiles.$inferInsert;
export type MySqlCourse = typeof courses.$inferSelect;
export type MySqlNewCourse = typeof courses.$inferInsert;
export type MySqlInstructorDepartment = typeof instructorDepartments.$inferSelect;
export type MySqlNewInstructorDepartment = typeof instructorDepartments.$inferInsert;
