'use server';

import { randomUUID } from 'crypto';
import { revalidatePath } from 'next/cache';
import { and, count, eq, ne, sql } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import {
  courses,
  departments,
  instructorDepartments,
  profiles,
} from '@/db/schema/mysql/academic';
import { exams } from '@/db/schema/mysql/exams';
import { requireAdmin } from '@/lib/auth-helpers';
import { logAdminActivity } from '@/lib/activity-logger';
import {
  getDatabaseErrorMessage,
  isDuplicateKeyError,
  isForeignKeyDeleteRestrictedError,
} from '@/lib/db/errors';

export interface DepartmentActionResult {
  success?: boolean;
  error?: string;
}

export async function createDepartment(
  prevState: DepartmentActionResult | null,
  formData: FormData
): Promise<DepartmentActionResult> {
  try {
    const { user: adminUser, profile: adminProfile } = await requireAdmin();

    const name = formData.get('name')?.toString().trim();
    const code = formData.get('code')?.toString().trim().toUpperCase();
    const description = formData.get('description')?.toString().trim() || null;

    if (!name || !code) {
      return { error: 'Department name and department code are required.' };
    }

    if (name.length > 255) {
      return { error: 'Department name must be 255 characters or fewer.' };
    }

    if (code.length > 50) {
      return { error: 'Department code must be 50 characters or fewer.' };
    }

    // Case-insensitive duplicate checks
    const [existingCode] = await mysqlDb
      .select({ id: departments.id, code: departments.code })
      .from(departments)
      .where(sql`LOWER(${departments.code}) = ${code.toLowerCase()}`)
      .limit(1);

    if (existingCode) {
      return { error: `Department code "${code}" already exists.` };
    }

    const [existingName] = await mysqlDb
      .select({ id: departments.id, name: departments.name })
      .from(departments)
      .where(sql`LOWER(${departments.name}) = ${name.toLowerCase()}`)
      .limit(1);

    if (existingName) {
      return { error: `Department with name "${name}" already exists.` };
    }

    const newDeptId = randomUUID();
    await mysqlDb.insert(departments).values({
      id: newDeptId,
      name,
      code,
      description,
      isActive: true,
    });

    await logAdminActivity({
      adminId: adminUser.id,
      adminEmail: adminProfile.email,
      adminName: adminProfile.full_name,
      actionType: 'department_create',
      entityType: 'department',
      entityId: newDeptId,
      details: { name, code, description, is_active: true },
    });

    revalidatePath('/admin/departments');
    revalidatePath('/admin/courses');
    revalidatePath('/admin/instructors');
    revalidatePath('/admin');
    revalidatePath('/student/departments');
    revalidatePath('/');
    return { success: true };
  } catch (err: unknown) {
    if (isDuplicateKeyError(err)) {
      const code = formData.get('code')?.toString().trim().toUpperCase() || '';
      return { error: `Department code "${code}" or name already exists.` };
    }
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'An error occurred'
      ),
    };
  }
}

export async function updateDepartment(
  id: string,
  prevState: DepartmentActionResult | null,
  formData: FormData
): Promise<DepartmentActionResult> {
  try {
    const { user: adminUser, profile: adminProfile } = await requireAdmin();

    const name = formData.get('name')?.toString().trim();
    const code = formData.get('code')?.toString().trim().toUpperCase();
    const description = formData.get('description')?.toString().trim() || null;
    const isActive = formData.get('isActive') === 'true';

    if (!name || !code) {
      return { error: 'Department name and code are required.' };
    }

    if (name.length > 255) {
      return { error: 'Department name must be 255 characters or fewer.' };
    }

    if (code.length > 50) {
      return { error: 'Department code must be 50 characters or fewer.' };
    }

    const [previousDept] = await mysqlDb
      .select({
        id: departments.id,
        name: departments.name,
        code: departments.code,
        isActive: departments.isActive,
      })
      .from(departments)
      .where(eq(departments.id, id))
      .limit(1);

    if (!previousDept) {
      return { error: 'Department not found.' };
    }

    // Case-insensitive duplicate checks excluding current department
    const [existingCode] = await mysqlDb
      .select({ id: departments.id })
      .from(departments)
      .where(and(sql`LOWER(${departments.code}) = ${code.toLowerCase()}`, ne(departments.id, id)))
      .limit(1);

    if (existingCode) {
      return { error: `Department code "${code}" is already in use by another department.` };
    }

    const [existingName] = await mysqlDb
      .select({ id: departments.id })
      .from(departments)
      .where(and(sql`LOWER(${departments.name}) = ${name.toLowerCase()}`, ne(departments.id, id)))
      .limit(1);

    if (existingName) {
      return { error: `Department name "${name}" is already in use by another department.` };
    }

    await mysqlDb
      .update(departments)
      .set({
        name,
        code,
        description,
        isActive,
      })
      .where(eq(departments.id, id));

    await logAdminActivity({
      adminId: adminUser.id,
      adminEmail: adminProfile.email,
      adminName: adminProfile.full_name,
      actionType: 'department_update',
      entityType: 'department',
      entityId: id,
      details: {
        previous: {
          name: previousDept.name,
          code: previousDept.code,
          is_active: previousDept.isActive,
        },
        updated: { name, code, description, is_active: isActive },
      },
    });

    revalidatePath('/admin/departments');
    revalidatePath('/admin/courses');
    revalidatePath('/admin/instructors');
    revalidatePath('/admin');
    revalidatePath('/student/departments');
    revalidatePath('/');
    return { success: true };
  } catch (err: unknown) {
    if (isDuplicateKeyError(err)) {
      const code = formData.get('code')?.toString().trim().toUpperCase() || '';
      return { error: `Department code "${code}" or name is already in use.` };
    }
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'An error occurred'
      ),
    };
  }
}

export async function toggleDepartmentStatus(
  id: string,
  currentStatus: boolean
): Promise<DepartmentActionResult> {
  try {
    const { user: adminUser, profile: adminProfile } = await requireAdmin();

    const [dept] = await mysqlDb
      .select({ id: departments.id, name: departments.name, code: departments.code })
      .from(departments)
      .where(eq(departments.id, id))
      .limit(1);

    if (!dept) {
      return { error: 'Department not found.' };
    }

    const newStatus = !currentStatus;

    await mysqlDb
      .update(departments)
      .set({ isActive: newStatus })
      .where(eq(departments.id, id));

    await logAdminActivity({
      adminId: adminUser.id,
      adminEmail: adminProfile.email,
      adminName: adminProfile.full_name,
      actionType: newStatus ? 'department_activate' : 'department_deactivate',
      entityType: 'department',
      entityId: id,
      details: {
        departmentName: dept.name,
        departmentCode: dept.code,
        previousStatus: currentStatus,
        newStatus,
      },
    });

    revalidatePath('/admin/departments');
    revalidatePath('/admin/instructors');
    revalidatePath('/admin');
    revalidatePath('/student/departments');
    revalidatePath('/');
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

export async function deleteDepartment(id: string): Promise<DepartmentActionResult> {
  try {
    const { user: adminUser, profile: adminProfile } = await requireAdmin();

    const [dept] = await mysqlDb
      .select({ id: departments.id, name: departments.name, code: departments.code })
      .from(departments)
      .where(eq(departments.id, id))
      .limit(1);

    if (!dept) {
      return { error: 'Department not found.' };
    }

    // 1. Dependency check: Courses
    const [{ total: courseCount }] = await mysqlDb
      .select({ total: count() })
      .from(courses)
      .where(eq(courses.departmentId, id));

    if (Number(courseCount) > 0) {
      return {
        error: `Cannot delete department: ${courseCount} course(s) are associated with "${dept.name}". Please delete or reassign the courses first, or deactivate the department instead.`,
      };
    }

    // 2. Dependency check: Instructor assignments
    const [{ total: instructorCount }] = await mysqlDb
      .select({ total: count() })
      .from(instructorDepartments)
      .where(eq(instructorDepartments.departmentId, id));

    if (Number(instructorCount) > 0) {
      return {
        error: `Cannot delete department: ${instructorCount} instructor(s) are assigned to "${dept.name}". Please remove their department assignments first.`,
      };
    }

    // 3. Dependency check: Enrolled students / linked profiles
    const [{ total: studentCount }] = await mysqlDb
      .select({ total: count() })
      .from(profiles)
      .where(eq(profiles.departmentId, id));

    if (Number(studentCount) > 0) {
      return {
        error: `Cannot delete department: ${studentCount} student(s) belong to "${dept.name}". Please reassign them to another department first.`,
      };
    }

    // 4. Dependency check: Examinations
    const [{ total: examCount }] = await mysqlDb
      .select({ total: count() })
      .from(exams)
      .where(eq(exams.departmentId, id));

    if (Number(examCount) > 0) {
      return {
        error: `Cannot delete department: ${examCount} examination(s) exist for "${dept.name}". Please delete or reassign the examinations first.`,
      };
    }

    await mysqlDb.delete(departments).where(eq(departments.id, id));

    await logAdminActivity({
      adminId: adminUser.id,
      adminEmail: adminProfile.email,
      adminName: adminProfile.full_name,
      actionType: 'department_delete',
      entityType: 'department',
      entityId: id,
      details: {
        deletedDepartmentName: dept.name,
        deletedDepartmentCode: dept.code,
      },
    });

    revalidatePath('/admin/departments');
    revalidatePath('/admin/courses');
    revalidatePath('/admin/instructors');
    revalidatePath('/admin');
    revalidatePath('/student/departments');
    revalidatePath('/');
    return { success: true };
  } catch (err: unknown) {
    if (isForeignKeyDeleteRestrictedError(err)) {
      return {
        error:
          'Cannot delete department because it is still referenced by courses, instructors, students, or examinations.',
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
