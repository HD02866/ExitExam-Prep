import Link from 'next/link';
import { notFound } from 'next/navigation';
import { asc, eq, inArray } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { courses } from '@/db/schema/mysql/academic';
import { exams } from '@/db/schema/mysql/exams';
import { requireInstructor } from '@/lib/auth-helpers';
import {
  fetchQuestionsWithOptionsForExam,
  getInstructorAssignedDepartments,
  hydrateExamsWithDetails,
  verifyDepartmentAuthorization,
} from '@/lib/db/exams';
import { mapCourseRow } from '@/lib/db/mappers';
import { fetchExamIntegrityReview } from '@/lib/db/exam-integrity-review';
import { ExamDetailManager } from '@/components/exams/ExamDetailManager';
import { ExamIntegrityReviewPanel } from '@/components/exams/ExamIntegrityReviewPanel';
import type { Course } from '@/types/database.types';
import { ArrowLeft, ShieldAlert } from 'lucide-react';

export const dynamic = 'force-dynamic';

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function InstructorExamDetailPage({ params }: PageProps) {
  const { id } = await params;
  const { profile } = await requireInstructor();

  const [examRow] = await mysqlDb
    .select()
    .from(exams)
    .where(eq(exams.id, id))
    .limit(1);

  if (!examRow) {
    notFound();
  }

  const [hydratedExam] = await hydrateExamsWithDetails([examRow]);

  const isAuthorized = await verifyDepartmentAuthorization(
    profile.id,
    profile.role,
    hydratedExam.department_id
  );

  if (!isAuthorized) {
    return (
      <div className="max-w-xl mx-auto py-12 text-center space-y-4">
        <div className="w-12 h-12 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center mx-auto">
          <ShieldAlert className="h-6 w-6" />
        </div>
        <h2 className="text-xl font-bold text-slate-900">Department Access Forbidden</h2>
        <p className="text-sm text-slate-500 leading-relaxed">
          You are not authorized to manage examinations for{' '}
          <strong>{hydratedExam.department?.name || 'this department'}</strong>. Instructors are
          strictly restricted to their assigned departments.
        </p>
        <div className="pt-2">
          <Link
            href="/instructor/exams"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1D4ED8] hover:text-[#1E40AF]"
          >
            <ArrowLeft className="h-4 w-4" />
            Return to Authorized Examinations
          </Link>
        </div>
      </div>
    );
  }

  const [questionList, assignedDepartments, integrityRes] = await Promise.all([
    fetchQuestionsWithOptionsForExam(id),
    getInstructorAssignedDepartments(profile.id),
    fetchExamIntegrityReview(id, profile.id, profile.role),
  ]);

  const deptIds = assignedDepartments.map((d) => d.id);
  let deptCourses: Course[] = [];
  if (deptIds.length > 0) {
    const courseRows = await mysqlDb
      .select()
      .from(courses)
      .where(inArray(courses.departmentId, deptIds))
      .orderBy(asc(courses.code));

    deptCourses = courseRows.map(mapCourseRow);
  }

  return (
    <>
      <ExamDetailManager
        exam={hydratedExam}
        initialQuestions={questionList}
        departments={assignedDepartments}
        courses={deptCourses}
        isInstructor={true}
        basePath="/instructor/exams"
      />
      {integrityRes.data && <ExamIntegrityReviewPanel review={integrityRes.data} />}
    </>
  );
}
