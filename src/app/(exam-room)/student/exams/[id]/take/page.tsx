import Link from 'next/link';
import { redirect } from 'next/navigation';
import { requireAuth } from '@/lib/auth-helpers';
import { getSafeExamRoomSession } from '@/actions/attempts';
import { ExamRunnerClient } from './ExamRunnerClient';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';

export const dynamic = 'force-dynamic';

interface PageProps {
  params: Promise<{ id: string }>;
}

export default async function StudentTakeExamPage({ params }: PageProps) {
  const { id } = await params;
  const { profile } = await requireAuth();

  if (profile.role !== 'student') {
    return (
      <div className="max-w-xl mx-auto py-10 px-4 space-y-4">
        <Alert
          type="info"
          title="Student Account Required"
          message="Only student accounts can access active examination sessions."
        />
        <Link href={`/${profile.role}`}>
          <Button size="sm" variant="outline">
            Return to Dashboard
          </Button>
        </Link>
      </div>
    );
  }

  const res = await getSafeExamRoomSession(id);

  if (res.redirectTo) {
    redirect(res.redirectTo);
  }

  if (!res.success || !res.session) {
    return (
      <div className="max-w-xl mx-auto py-10 px-4 space-y-4">
        <Alert
          type="error"
          title="Unable to Load Examination Session"
          message={res.error || 'Could not initialize your examination session.'}
        />
        <Link href={`/student/exams/${id}`}>
          <Button size="sm" variant="outline">
            Return to Exam Instructions
          </Button>
        </Link>
      </div>
    );
  }

  return <ExamRunnerClient examId={id} session={res.session} />;
}
