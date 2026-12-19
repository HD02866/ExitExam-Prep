import { requireAdmin } from '@/lib/auth-helpers';
import { fetchMessagingWorkspace } from '@/lib/db/messages';
import { MessagesWorkspaceClient } from '@/components/messages/MessagesWorkspaceClient';

export const dynamic = 'force-dynamic';

export default async function AdminMessagesPage() {
  const { profile } = await requireAdmin();
  const workspace = await fetchMessagingWorkspace(profile);
  return <MessagesWorkspaceClient role="admin" initialWorkspace={workspace} />;
}
