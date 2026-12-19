import { asc, count } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { courses, departments, instructorDepartments } from '@/db/schema/mysql/academic';
import { requireAdmin } from '@/lib/auth-helpers';
import { mapDepartmentRow } from '@/lib/db/mappers';
import { DepartmentsClient } from './DepartmentsClient';

export const dynamic = 'force-dynamic';

export default async function AdminDepartmentsPage() {
  await requireAdmin();

  const [deptRows, courseAggRows, assignmentAggRows] = await Promise.all([
    mysqlDb.select().from(departments).orderBy(asc(departments.name)),
    mysqlDb
      .select({
        departmentId: courses.departmentId,
        total: count(),
      })
      .from(courses)
      .groupBy(courses.departmentId),
    mysqlDb
      .select({
        departmentId: instructorDepartments.departmentId,
        total: count(),
      })
      .from(instructorDepartments)
      .groupBy(instructorDepartments.departmentId),
  ]);

  const courseCounts: Record<string, number> = {};
  for (const row of courseAggRows) {
    courseCounts[row.departmentId] = Number(row.total);
  }

  const instructorCounts: Record<string, number> = {};
  for (const row of assignmentAggRows) {
    instructorCounts[row.departmentId] = Number(row.total);
  }

  const deptsWithCounts = deptRows.map((row) => {
    const mapped = mapDepartmentRow(row);
    return {
      ...mapped,
      courseCount: courseCounts[mapped.id] || 0,
      instructorCount: instructorCounts[mapped.id] || 0,
    };
  });

  return <DepartmentsClient initialDepartments={deptsWithCounts} />;
}
