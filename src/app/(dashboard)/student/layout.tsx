import { requireLayoutProfile } from '@/lib/auth-helpers';
import { DashboardShell } from '@/components/layout/DashboardShell';

export default async function StudentLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const profile = await requireLayoutProfile(['student', 'admin'], '/student');
  // Omit internal database user ID and department UUID from client shell props
  const safeShellProfile = { ...profile, id: '' };
  return <DashboardShell profile={safeShellProfile}>{children}</DashboardShell>;
}
