import Link from 'next/link';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { courses } from '@/db/schema/mysql/academic';
import { requireInstructor } from '@/lib/auth-helpers';
import { getInstructorAssignedDepartments } from '@/lib/db/exams';
import { mapCourseRow } from '@/lib/db/mappers';
import { ExamForm } from '@/components/exams/ExamForm';
import type { Course } from '@/types/database.types';
import { ArrowLeft } from 'lucide-react';

export const dynamic = 'force-dynamic';

export default async function InstructorNewExamPage() {
  const { profile } = await requireInstructor();

  const allAssigned = await getInstructorAssignedDepartments(profile.id);
  const assignedDepartments = allAssigned.filter((d) => d.is_active);
  const deptIds = assignedDepartments.map((d) => d.id);

  let deptCourses: Course[] = [];
  if (deptIds.length > 0) {
    const courseRows = await mysqlDb
      .select()
      .from(courses)
      .where(and(inArray(courses.departmentId, deptIds), eq(courses.isActive, true)))
      .orderBy(asc(courses.code));

    deptCourses = courseRows.map(mapCourseRow);
  }

  return (
    <div className="space-y-6">
      <div>
        <Link
          href="/instructor/exams"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-900 transition-colors"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Examinations
        </Link>
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight mt-2">
          Author New Examination
        </h1>
        <p className="text-sm text-slate-500 mt-0.5">
          Create an authorized Exit Exam or Course Exam for your assigned academic faculty
        </p>
      </div>

      <ExamForm
        departments={assignedDepartments}
        courses={deptCourses}
        isInstructor={true}
        basePath="/instructor/exams"
      />
    </div>
  );
}
