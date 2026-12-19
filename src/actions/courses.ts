'use server';

import { randomUUID } from 'crypto';
import { revalidatePath } from 'next/cache';
import { and, count, eq, ne, sql } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { courses, departments } from '@/db/schema/mysql/academic';
import { exams } from '@/db/schema/mysql/exams';
import { requireAdmin } from '@/lib/auth-helpers';
import { logAdminActivity } from '@/lib/activity-logger';
import {
  getDatabaseErrorMessage,
  isDuplicateKeyError,
  isForeignKeyDeleteRestrictedError,
  isForeignKeyMissingParentError,
} from '@/lib/db/errors';

export interface CourseActionResult {
  success?: boolean;
  error?: string;
}

export async function createCourse(
  prevState: CourseActionResult | null,
  formData: FormData
): Promise<CourseActionResult> {
  try {
    const { user: adminUser, profile: adminProfile } = await requireAdmin();

    const code = formData.get('code')?.toString().trim().toUpperCase();
    const title = formData.get('title')?.toString().trim();
    const description = formData.get('description')?.toString().trim() || null;
    const departmentId = formData.get('departmentId')?.toString().trim();

    if (!code || !title || !departmentId) {
      return { error: 'Course code, title, and department are required.' };
    }

    if (code.length > 50) {
      return { error: 'Course code must be 50 characters or fewer.' };
    }

    if (title.length > 255) {
      return { error: 'Course title must be 255 characters or fewer.' };
    }

    const [dept] = await mysqlDb
      .select({ id: departments.id, name: departments.name, code: departments.code })
      .from(departments)
      .where(eq(departments.id, departmentId))
      .limit(1);

    if (!dept) {
      return { error: 'Selected academic department does not exist.' };
    }

    // Check duplicate code within the target department (case-insensitive)
    const [existingCourse] = await mysqlDb
      .select({ id: courses.id })
      .from(courses)
      .where(
        and(
          eq(courses.departmentId, departmentId),
          sql`LOWER(${courses.code}) = ${code.toLowerCase()}`
        )
      )
      .limit(1);

    if (existingCourse) {
      return {
        error: `Course code "${code}" already exists in ${dept.name} (${dept.code}).`,
      };
    }

    const newCourseId = randomUUID();
    await mysqlDb.insert(courses).values({
      id: newCourseId,
      code,
      title,
      description,
      departmentId,
      isActive: true,
    });

    await logAdminActivity({
      adminId: adminUser.id,
      adminEmail: adminProfile.email,
      adminName: adminProfile.full_name,
      actionType: 'course_create',
      entityType: 'course',
      entityId: newCourseId,
      details: {
        code,
        title,
        departmentId,
        departmentCode: dept.code,
        departmentName: dept.name,
      },
    });

    revalidatePath('/admin/courses');
    revalidatePath('/admin/departments');
    revalidatePath('/admin');
    revalidatePath('/instructor');
    revalidatePath('/instructor/departments');
    revalidatePath('/student');
    revalidatePath('/student/departments');
    return { success: true };
  } catch (err: unknown) {
    if (isDuplicateKeyError(err)) {
      const code = formData.get('code')?.toString().trim().toUpperCase() || '';
      return { error: `Course code "${code}" already exists in this department.` };
    }
    if (isForeignKeyMissingParentError(err)) {
      return { error: 'Selected academic department does not exist.' };
    }
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'An error occurred'
      ),
    };
  }
}

export async function updateCourse(
  id: string,
  prevState: CourseActionResult | null,
  formData: FormData
): Promise<CourseActionResult> {
  try {
    const { user: adminUser, profile: adminProfile } = await requireAdmin();

    const code = formData.get('code')?.toString().trim().toUpperCase();
    const title = formData.get('title')?.toString().trim();
    const description = formData.get('description')?.toString().trim() || null;
    const departmentId = formData.get('departmentId')?.toString().trim();
    const isActive = formData.get('isActive') === 'true';

    if (!code || !title || !departmentId) {
      return { error: 'Course code, title, and department are required.' };
    }

    if (code.length > 50) {
      return { error: 'Course code must be 50 characters or fewer.' };
    }

    if (title.length > 255) {
      return { error: 'Course title must be 255 characters or fewer.' };
    }

    const [previousCourse] = await mysqlDb
      .select({
        id: courses.id,
        code: courses.code,
        title: courses.title,
        departmentId: courses.departmentId,
        isActive: courses.isActive,
      })
      .from(courses)
      .where(eq(courses.id, id))
      .limit(1);

    if (!previousCourse) {
      return { error: 'Course not found.' };
    }

    const [dept] = await mysqlDb
      .select({ id: departments.id, name: departments.name, code: departments.code })
      .from(departments)
      .where(eq(departments.id, departmentId))
      .limit(1);

    if (!dept) {
      return { error: 'Selected academic department does not exist.' };
    }

    // Check duplicate code within target department excluding current course
    const [existingCourse] = await mysqlDb
      .select({ id: courses.id })
      .from(courses)
      .where(
        and(
          eq(courses.departmentId, departmentId),
          sql`LOWER(${courses.code}) = ${code.toLowerCase()}`,
          ne(courses.id, id)
        )
      )
      .limit(1);

    if (existingCourse) {
      return {
        error: `Course code "${code}" is already in use in ${dept.name}.`,
      };
    }

    await mysqlDb
      .update(courses)
      .set({
        code,
        title,
        description,
        departmentId,
        isActive,
      })
      .where(eq(courses.id, id));

    await logAdminActivity({
      adminId: adminUser.id,
      adminEmail: adminProfile.email,
      adminName: adminProfile.full_name,
      actionType: 'course_update',
      entityType: 'course',
      entityId: id,
      details: {
        previous: {
          code: previousCourse.code,
          title: previousCourse.title,
          departmentId: previousCourse.departmentId,
          is_active: previousCourse.isActive,
        },
        updated: {
          code,
          title,
          departmentId,
          departmentCode: dept.code,
          is_active: isActive,
        },
      },
    });

    revalidatePath('/admin/courses');
    revalidatePath('/admin/departments');
    revalidatePath('/admin');
    revalidatePath('/instructor');
    revalidatePath('/instructor/departments');
    revalidatePath('/student');
    revalidatePath('/student/departments');
    return { success: true };
  } catch (err: unknown) {
    if (isDuplicateKeyError(err)) {
      const code = formData.get('code')?.toString().trim().toUpperCase() || '';
      return { error: `Course code "${code}" already exists in this department.` };
    }
    if (isForeignKeyMissingParentError(err)) {
      return { error: 'Selected academic department does not exist.' };
    }
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'An error occurred'
      ),
    };
  }
}

export async function toggleCourseStatus(
  id: string,
  currentStatus: boolean
): Promise<CourseActionResult> {
  try {
    const { user: adminUser, profile: adminProfile } = await requireAdmin();

    const [course] = await mysqlDb
      .select({ id: courses.id, code: courses.code, title: courses.title })
      .from(courses)
      .where(eq(courses.id, id))
      .limit(1);

    if (!course) {
      return { error: 'Course not found.' };
    }

    const newStatus = !currentStatus;

    await mysqlDb
      .update(courses)
      .set({ isActive: newStatus })
      .where(eq(courses.id, id));

    await logAdminActivity({
      adminId: adminUser.id,
      adminEmail: adminProfile.email,
      adminName: adminProfile.full_name,
      actionType: newStatus ? 'course_activate' : 'course_deactivate',
      entityType: 'course',
      entityId: id,
      details: {
        courseCode: course.code,
        courseTitle: course.title,
        previousStatus: currentStatus,
        newStatus,
      },
    });

    revalidatePath('/admin/courses');
    revalidatePath('/admin');
    revalidatePath('/instructor');
    revalidatePath('/instructor/departments');
    revalidatePath('/student');
    revalidatePath('/student/departments');
    return { success: true };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'An error occurred'
      ),
    };
  }
}

export async function deleteCourse(id: string): Promise<CourseActionResult> {
  try {
    const { user: adminUser, profile: adminProfile } = await requireAdmin();

    const [course] = await mysqlDb
      .select({
        id: courses.id,
        code: courses.code,
        title: courses.title,
        departmentId: courses.departmentId,
      })
      .from(courses)
      .where(eq(courses.id, id))
      .limit(1);

    if (!course) {
      return { error: 'Course not found.' };
    }

    // Dependency check: Examinations referencing this course
    const [{ total: examCount }] = await mysqlDb
      .select({ total: count() })
      .from(exams)
      .where(eq(exams.courseId, id));

    if (Number(examCount) > 0) {
      return {
        error: `Cannot delete course: ${examCount} examination(s) reference this course. Please delete or reassign the examinations first.`,
      };
    }

    await mysqlDb.delete(courses).where(eq(courses.id, id));

    await logAdminActivity({
      adminId: adminUser.id,
      adminEmail: adminProfile.email,
      adminName: adminProfile.full_name,
      actionType: 'course_delete',
      entityType: 'course',
      entityId: id,
      details: {
        courseCode: course.code,
        courseTitle: course.title,
        departmentId: course.departmentId,
      },
    });

    revalidatePath('/admin/courses');
    revalidatePath('/admin/departments');
    revalidatePath('/admin');
    revalidatePath('/instructor');
    revalidatePath('/instructor/departments');
    revalidatePath('/student');
    revalidatePath('/student/departments');
    return { success: true };
  } catch (err: unknown) {
    if (isForeignKeyDeleteRestrictedError(err)) {
      return {
        error:
          'Cannot delete course: one or more examinations reference this course. Please delete or reassign the examinations first.',
      };
    }
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'An error occurred'
      ),
    };
  }
}
