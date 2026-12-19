import { requireInstructor } from '@/lib/auth-helpers';
import { fetchIntegrityOverviewForReviewer } from '@/lib/db/exam-integrity-review';
import { IntegrityCenterClient } from '@/components/exams/IntegrityCenterClient';
import { Alert } from '@/components/ui/Alert';

export const dynamic = 'force-dynamic';

export default async function InstructorIntegrityPage() {
  const { profile } = await requireInstructor();
  const res = await fetchIntegrityOverviewForReviewer(profile.id, profile.role);

  if (res.error || !res.data) {
    return (
      <Alert
        type="error"
        title="Unable to Load Integrity Review"
        message={res.error || 'Could not load integrity overview.'}
      />
    );
  }

  return (
    <IntegrityCenterClient
      data={res.data}
      baseExamPath="/instructor/exams"
      roleLabel="Instructor"
    />
  );
}
