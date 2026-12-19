import { desc, inArray } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { exams } from '@/db/schema/mysql/exams';
import { requireInstructor } from '@/lib/auth-helpers';
import {
  getInstructorAssignedDepartments,
  hydrateExamsWithDetails,
} from '@/lib/db/exams';
import { ExamsListClient } from '@/components/exams/ExamsListClient';
import type { ExamWithDetails } from '@/types/database.types';

export const dynamic = 'force-dynamic';

export default async function InstructorExamsPage() {
  const { profile } = await requireInstructor();

  const assignedDepartments = await getInstructorAssignedDepartments(profile.id);
  const deptIds = assignedDepartments.map((d) => d.id);

  let hydratedExams: ExamWithDetails[] = [];
  if (deptIds.length > 0) {
    const examRows = await mysqlDb
      .select()
      .from(exams)
      .where(inArray(exams.departmentId, deptIds))
      .orderBy(desc(exams.createdAt));

    hydratedExams = await hydrateExamsWithDetails(examRows);
  }

  return (
    <ExamsListClient
      initialExams={hydratedExams}
      departments={assignedDepartments}
      isInstructor={true}
      basePath="/instructor/exams"
    />
  );
}
