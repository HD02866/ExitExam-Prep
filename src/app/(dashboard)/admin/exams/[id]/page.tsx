import { notFound } from 'next/navigation';
import { asc, eq } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { courses, departments } from '@/db/schema/mysql/academic';
import { exams } from '@/db/schema/mysql/exams';
import { requireAdmin } from '@/lib/auth-helpers';
import {
  fetchQuestionsWithOptionsForExam,
  hydrateExamsWithDetails,
} from '@/lib/db/exams';
import { mapCourseRow, mapDepartmentRow } from '@/lib/db/mappers';
import { fetchExamIntegrityReview } from '@/lib/db/exam-integrity-review';
import { ExamDetailManager } from '@/components/exams/ExamDetailManager';
import { ExamIntegrityReviewPanel } from '@/components/exams/ExamIntegrityReviewPanel';

export const dynamic = 'force-dynamic';

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function AdminExamDetailPage({ params }: PageProps) {
  const { id } = await params;
  const { user, profile } = await requireAdmin();

  const [[examRow], questionList, deptRows, courseRows, integrityRes] = await Promise.all([
    mysqlDb.select().from(exams).where(eq(exams.id, id)).limit(1),
    fetchQuestionsWithOptionsForExam(id),
    mysqlDb.select().from(departments).orderBy(asc(departments.name)),
    mysqlDb.select().from(courses).orderBy(asc(courses.code)),
    fetchExamIntegrityReview(id, user.id, profile.role),
  ]);

  if (!examRow) {
    notFound();
  }

  const [hydratedExam] = await hydrateExamsWithDetails([examRow]);
  const mappedDepartments = deptRows.map(mapDepartmentRow);
  const mappedCourses = courseRows.map(mapCourseRow);

  return (
    <>
      <ExamDetailManager
        exam={hydratedExam}
        initialQuestions={questionList}
        departments={mappedDepartments}
        courses={mappedCourses}
        isInstructor={false}
        basePath="/admin/exams"
      />
      {integrityRes.data && <ExamIntegrityReviewPanel review={integrityRes.data} />}
    </>
  );
}
