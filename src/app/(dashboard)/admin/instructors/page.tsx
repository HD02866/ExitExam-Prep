import { asc, desc, eq, inArray } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import {
  departments,
  instructorDepartments,
  profiles,
} from '@/db/schema/mysql/academic';
import { requireAdmin } from '@/lib/auth-helpers';
import { mapDepartmentRow, mapProfileRow } from '@/lib/db/mappers';
import { InstructorsClient } from './InstructorsClient';
import type { Department, Profile } from '@/types/database.types';

export const dynamic = 'force-dynamic';

export default async function AdminInstructorsPage() {
  await requireAdmin();

  const [assignmentRows, instructorRows, deptRows] = await Promise.all([
    mysqlDb
      .select()
      .from(instructorDepartments)
      .orderBy(desc(instructorDepartments.createdAt)),
    mysqlDb
      .select()
      .from(profiles)
      .where(eq(profiles.role, 'instructor'))
      .orderBy(asc(profiles.fullName)),
    mysqlDb.select().from(departments).orderBy(asc(departments.name)),
  ]);

  const mappedInstructors = instructorRows.map(mapProfileRow);
  const mappedProfilesById = new Map<string, Profile>(
    mappedInstructors.map((p) => [p.id, p])
  );

  // Fetch only extra assigned profiles (e.g. admins) not already in instructorRows
  const missingProfileIds = Array.from(
    new Set(
      assignmentRows
        .map((a) => a.instructorId)
        .filter((id) => !mappedProfilesById.has(id))
    )
  );
  if (missingProfileIds.length > 0) {
    const extraRows = await mysqlDb
      .select()
      .from(profiles)
      .where(inArray(profiles.id, missingProfileIds));
    for (const row of extraRows) {
      const mapped = mapProfileRow(row);
      mappedProfilesById.set(mapped.id, mapped);
    }
  }

  const mappedDepts = deptRows.map(mapDepartmentRow);
  const mappedDeptsById = new Map<string, Department>(
    mappedDepts.map((dept) => [dept.id, dept])
  );

  const validAssignments = assignmentRows
    .map((a) => {
      const instructor = mappedProfilesById.get(a.instructorId);
      const department = mappedDeptsById.get(a.departmentId);
      if (!instructor || !department) return null;
      return {
        id: a.id,
        instructor_id: a.instructorId,
        department_id: a.departmentId,
        created_at:
          a.createdAt instanceof Date ? a.createdAt.toISOString() : String(a.createdAt),
        instructor,
        department,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  const activeDepartments = mappedDepts.filter((d) => d.is_active);

  return (
    <InstructorsClient
      assignments={validAssignments}
      instructors={mappedInstructors}
      departments={activeDepartments}
    />
  );
}
