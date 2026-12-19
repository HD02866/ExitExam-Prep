import { asc, desc } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { departments } from '@/db/schema/mysql/academic';
import { exams } from '@/db/schema/mysql/exams';
import { requireAdmin } from '@/lib/auth-helpers';
import { hydrateExamsWithDetails } from '@/lib/db/exams';
import { mapDepartmentRow } from '@/lib/db/mappers';
import { ExamsListClient } from '@/components/exams/ExamsListClient';

export const dynamic = 'force-dynamic';

export default async function AdminExamsPage() {
  await requireAdmin();

  const [examRows, deptRows] = await Promise.all([
    mysqlDb.select().from(exams).orderBy(desc(exams.createdAt)),
    mysqlDb.select().from(departments).orderBy(asc(departments.name)),
  ]);

  const [hydratedExams, mappedDepartments] = await Promise.all([
    hydrateExamsWithDetails(examRows),
    Promise.resolve(deptRows.map(mapDepartmentRow)),
  ]);

  return (
    <ExamsListClient
      initialExams={hydratedExams}
      departments={mappedDepartments}
      isInstructor={false}
      basePath="/admin/exams"
    />
  );
}
