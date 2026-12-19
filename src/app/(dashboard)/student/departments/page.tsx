import { asc, eq } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { courses, departments } from '@/db/schema/mysql/academic';
import { requireAuth } from '@/lib/auth-helpers';
import { mapCourseRow, mapDepartmentRow } from '@/lib/db/mappers';
import { StudentDepartmentsClient } from './StudentDepartmentsClient';
import type { Course, Department } from '@/types/database.types';

export const dynamic = 'force-dynamic';

export default async function StudentDepartmentsPage() {
  const { profile } = await requireAuth();

  const [deptRows, courseRows] = await Promise.all([
    mysqlDb
      .select()
      .from(departments)
      .where(eq(departments.isActive, true))
      .orderBy(asc(departments.name)),
    mysqlDb
      .select()
      .from(courses)
      .where(eq(courses.isActive, true))
      .orderBy(asc(courses.code)),
  ]);

  const deptList: Department[] = deptRows.map(mapDepartmentRow);
  const courseList: Course[] = courseRows.map(mapCourseRow);

  const deptsWithCourses = deptList.map((d) => ({
    ...d,
    courses: courseList.filter((c) => c.department_id === d.id),
  }));

  return (
    <StudentDepartmentsClient
      departments={deptsWithCourses}
      currentDepartmentId={profile.department_id}
    />
  );
}
