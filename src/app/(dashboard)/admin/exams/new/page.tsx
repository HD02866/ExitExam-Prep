import Link from 'next/link';
import { asc, eq } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { courses, departments } from '@/db/schema/mysql/academic';
import { requireAdmin } from '@/lib/auth-helpers';
import { mapCourseRow, mapDepartmentRow } from '@/lib/db/mappers';
import { ExamForm } from '@/components/exams/ExamForm';
import { ArrowLeft } from 'lucide-react';

export const dynamic = 'force-dynamic';

export default async function AdminNewExamPage() {
  await requireAdmin();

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

  const mappedDepartments = deptRows.map(mapDepartmentRow);
  const mappedCourses = courseRows.map(mapCourseRow);

  return (
    <div className="space-y-6">
      <div>
        <Link
          href="/admin/exams"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-900 transition-colors"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Examinations
        </Link>
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight mt-2">
          Create New Examination
        </h1>
        <p className="text-sm text-slate-500 mt-0.5">
          Define university examination parameters and prepare question bank authoring
        </p>
      </div>

      <ExamForm
        departments={mappedDepartments}
        courses={mappedCourses}
        isInstructor={false}
        basePath="/admin/exams"
      />
    </div>
  );
}
