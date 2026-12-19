'use server';

import { randomUUID } from 'crypto';
import { revalidatePath } from 'next/cache';
import { and, eq } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import {
  departments,
  instructorDepartments,
  profiles,
} from '@/db/schema/mysql/academic';
import { requireAdmin } from '@/lib/auth-helpers';
import { logAdminActivity } from '@/lib/activity-logger';
import {
  getDatabaseErrorMessage,
  isDuplicateKeyError,
  isForeignKeyMissingParentError,
} from '@/lib/db/errors';

export interface InstructorActionResult {
  success?: boolean;
  error?: string;
}

export async function assignInstructorToDepartment(
  instructorId: string,
  departmentId: string
): Promise<InstructorActionResult> {
  try {
    const { user: adminUser, profile: adminProfile } = await requireAdmin();

    if (!instructorId || !departmentId) {
      return { error: 'Both instructor and department are required.' };
    }

    const [profile] = await mysqlDb
      .select({
        id: profiles.id,
        fullName: profiles.fullName,
        email: profiles.email,
        role: profiles.role,
        accountStatus: profiles.accountStatus,
      })
      .from(profiles)
      .where(eq(profiles.id, instructorId))
      .limit(1);

    if (!profile) {
      return { error: 'Instructor profile not found.' };
    }

    if (profile.role !== 'instructor' && profile.role !== 'admin') {
      return { error: 'Selected user is not an authorized faculty member or instructor.' };
    }

    if (profile.accountStatus !== 'active') {
      return {
        error: `Cannot assign instructor: Account is currently "${profile.accountStatus}".`,
      };
    }

    const [dept] = await mysqlDb
      .select({
        id: departments.id,
        name: departments.name,
        code: departments.code,
        isActive: departments.isActive,
      })
      .from(departments)
      .where(eq(departments.id, departmentId))
      .limit(1);

    if (!dept) {
      return { error: 'Academic department not found.' };
    }

    const [existingAssignment] = await mysqlDb
      .select({ id: instructorDepartments.id })
      .from(instructorDepartments)
      .where(
        and(
          eq(instructorDepartments.instructorId, instructorId),
          eq(instructorDepartments.departmentId, departmentId)
        )
      )
      .limit(1);

    if (existingAssignment) {
      return { error: `Instructor is already assigned to ${dept.name} (${dept.code}).` };
    }

    await mysqlDb.insert(instructorDepartments).values({
      id: randomUUID(),
      instructorId,
      departmentId,
    });

    await logAdminActivity({
      adminId: adminUser.id,
      adminEmail: adminProfile.email,
      adminName: adminProfile.full_name,
      actionType: 'instructor_assign',
      entityType: 'instructor_assignment',
      entityId: `${instructorId}:${departmentId}`,
      details: {
        instructorName: profile.fullName,
        instructorEmail: profile.email,
        departmentName: dept.name,
        departmentCode: dept.code,
      },
    });

    revalidatePath('/admin/instructors');
    revalidatePath('/admin/departments');
    revalidatePath('/admin');
    revalidatePath('/instructor');
    revalidatePath('/instructor/departments');
    return { success: true };
  } catch (err: unknown) {
    if (isDuplicateKeyError(err)) {
      return { error: 'Instructor is already assigned to this department.' };
    }
    if (isForeignKeyMissingParentError(err)) {
      return { error: 'Instructor or department record was not found.' };
    }
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'An error occurred'
      ),
    };
  }
}

export async function removeInstructorFromDepartment(
  instructorId: string,
  departmentId: string
): Promise<InstructorActionResult> {
  try {
    const { user: adminUser, profile: adminProfile } = await requireAdmin();

    if (!instructorId || !departmentId) {
      return { error: 'Both instructor and department are required.' };
    }

    const [[instructor], [dept]] = await Promise.all([
      mysqlDb
        .select({ fullName: profiles.fullName, email: profiles.email })
        .from(profiles)
        .where(eq(profiles.id, instructorId))
        .limit(1),
      mysqlDb
        .select({ name: departments.name, code: departments.code })
        .from(departments)
        .where(eq(departments.id, departmentId))
        .limit(1),
    ]);

    await mysqlDb
      .delete(instructorDepartments)
      .where(
        and(
          eq(instructorDepartments.instructorId, instructorId),
          eq(instructorDepartments.departmentId, departmentId)
        )
      );

    await logAdminActivity({
      adminId: adminUser.id,
      adminEmail: adminProfile.email,
      adminName: adminProfile.full_name,
      actionType: 'instructor_remove',
      entityType: 'instructor_assignment',
      entityId: `${instructorId}:${departmentId}`,
      details: {
        instructorName: instructor?.fullName,
        instructorEmail: instructor?.email,
        departmentName: dept?.name,
        departmentCode: dept?.code,
      },
    });

    revalidatePath('/admin/instructors');
    revalidatePath('/admin/departments');
    revalidatePath('/admin');
    revalidatePath('/instructor');
    revalidatePath('/instructor/departments');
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
