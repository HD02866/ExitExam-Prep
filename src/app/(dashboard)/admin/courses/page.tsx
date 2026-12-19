import { asc } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { courses, departments } from '@/db/schema/mysql/academic';
import { requireAdmin } from '@/lib/auth-helpers';
import { mapCourseRow, mapDepartmentRow } from '@/lib/db/mappers';
import { CoursesClient } from './CoursesClient';
import type { Department } from '@/types/database.types';

export const dynamic = 'force-dynamic';

export default async function AdminCoursesPage() {
  await requireAdmin();

  const [courseRows, deptRows] = await Promise.all([
    mysqlDb.select().from(courses).orderBy(asc(courses.code)),
    mysqlDb.select().from(departments).orderBy(asc(departments.name)),
  ]);

  const mappedDepartments = deptRows.map(mapDepartmentRow);
  const deptById = new Map<string, Department>(mappedDepartments.map((d) => [d.id, d]));

  const mappedCourses = courseRows.map((row) => {
    const course = mapCourseRow(row);
    return {
      ...course,
      department: deptById.get(course.department_id) ?? null,
    };
  });

  return <CoursesClient initialCourses={mappedCourses} departments={mappedDepartments} />;
}
