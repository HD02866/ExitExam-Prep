import { asc, desc, eq } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { departments, instructorDepartments, profiles } from '@/db/schema/mysql/academic';
import { user } from '@/db/schema/mysql/auth';
import { requireAdmin } from '@/lib/auth-helpers';
import { mapDepartmentRow, mapProfileRow } from '@/lib/db/mappers';
import { UsersClient } from './UsersClient';
import type { AdminManagedUser } from '@/types/database.types';

export const dynamic = 'force-dynamic';

export default async function AdminUsersPage() {
  const { user: currentAdmin } = await requireAdmin();

  const [profileRows, departmentRows, assignmentRows] = await Promise.all([
    mysqlDb
      .select({
        profile: profiles,
        username: user.username,
        emailVerified: user.emailVerified,
        mustChangePassword: user.mustChangePassword,
        departmentName: departments.name,
        departmentCode: departments.code,
      })
      .from(profiles)
      .leftJoin(user, eq(profiles.id, user.id))
      .leftJoin(departments, eq(profiles.departmentId, departments.id))
      .orderBy(desc(profiles.createdAt)),
    mysqlDb
      .select()
      .from(departments)
      .where(eq(departments.isActive, true))
      .orderBy(asc(departments.name)),
    mysqlDb
      .select({
        instructorId: instructorDepartments.instructorId,
        departmentId: departments.id,
        departmentCode: departments.code,
        departmentName: departments.name,
      })
      .from(instructorDepartments)
      .innerJoin(departments, eq(instructorDepartments.departmentId, departments.id))
      .orderBy(asc(departments.code)),
  ]);

  const assignmentsByUser = new Map<
    string,
    Array<{ id: string; code: string; name: string }>
  >();
  for (const row of assignmentRows) {
    const existing = assignmentsByUser.get(row.instructorId) ?? [];
    existing.push({
      id: row.departmentId,
      code: row.departmentCode,
      name: row.departmentName,
    });
    assignmentsByUser.set(row.instructorId, existing);
  }

  const initialProfiles: AdminManagedUser[] = profileRows.map((row) => ({
    ...mapProfileRow(row.profile),
    username: row.username ?? null,
    email_verified: Boolean(row.emailVerified),
    must_change_password: Boolean(row.mustChangePassword),
    department:
      row.departmentName && row.departmentCode
        ? { name: row.departmentName, code: row.departmentCode }
        : null,
    assigned_departments: assignmentsByUser.get(row.profile.id) ?? [],
  }));

  const activeDepartments = departmentRows.map(mapDepartmentRow);

  return (
    <UsersClient
      initialProfiles={initialProfiles}
      departments={activeDepartments}
      currentAdminId={currentAdmin.id}
    />
  );
}
