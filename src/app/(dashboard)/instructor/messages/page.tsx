import { requireInstructor } from '@/lib/auth-helpers';
import { fetchMessagingWorkspace } from '@/lib/db/messages';
import { MessagesWorkspaceClient } from '@/components/messages/MessagesWorkspaceClient';

export const dynamic = 'force-dynamic';

export default async function InstructorMessagesPage() {
  const { profile } = await requireInstructor();
  const workspace = await fetchMessagingWorkspace(profile);
  return <MessagesWorkspaceClient role="instructor" initialWorkspace={workspace} />;
}
