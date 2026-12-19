import Link from 'next/link';
import { requireAuth } from '@/lib/auth-helpers';
import { fetchAvailableExamsForStudent } from '@/lib/db/student-exams';
import { StudentExamsClient } from './StudentExamsClient';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';

export const dynamic = 'force-dynamic';

export default async function StudentExamsPage() {
  const { profile } = await requireAuth();

  if (profile.role !== 'student') {
    return (
      <div className="max-w-xl mx-auto py-10 space-y-4">
        <Alert
          type="info"
          title="Student Examination Portal"
          message="Only student accounts can start and submit examinations. Administrators manage exams from the Admin Examinations console."
        />
        <Link href="/admin/exams">
          <Button size="sm" variant="primary">
            Go to Admin Examinations
          </Button>
        </Link>
      </div>
    );
  }

  const { department, exams } = await fetchAvailableExamsForStudent(profile);

  return (
    <StudentExamsClient
      department={department}
      initialExams={exams}
    />
  );
}
