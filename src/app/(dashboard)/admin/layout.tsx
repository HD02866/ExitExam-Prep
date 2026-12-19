import { requireLayoutProfile } from '@/lib/auth-helpers';
import { DashboardShell } from '@/components/layout/DashboardShell';

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const profile = await requireLayoutProfile(['admin'], '/admin');
  return <DashboardShell profile={profile}>{children}</DashboardShell>;
}
