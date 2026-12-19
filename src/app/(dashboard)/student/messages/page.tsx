import Link from 'next/link';
import { requireAuth } from '@/lib/auth-helpers';
import { fetchMessagingWorkspace } from '@/lib/db/messages';
import { MessagesWorkspaceClient } from '@/components/messages/MessagesWorkspaceClient';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';

export const dynamic = 'force-dynamic';

export default async function StudentMessagesPage() {
  const { profile } = await requireAuth();

  if (profile.role !== 'student') {
    return (
      <div className="max-w-xl mx-auto py-10 space-y-4">
        <Alert
          type="info"
          title="Student Messages Portal"
          message="Please open the messaging inbox matching your portal role."
        />
        <Link href={`/${profile.role}/messages`}>
          <Button size="sm" variant="primary">
            Open My Messages
          </Button>
        </Link>
      </div>
    );
  }

  const workspace = await fetchMessagingWorkspace(profile);
  return <MessagesWorkspaceClient role="student" initialWorkspace={workspace} />;
}
