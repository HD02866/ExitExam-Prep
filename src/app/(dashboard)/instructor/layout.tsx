import { requireLayoutProfile } from '@/lib/auth-helpers';
import { DashboardShell } from '@/components/layout/DashboardShell';

export default async function InstructorLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const profile = await requireLayoutProfile(['instructor', 'admin'], '/instructor');
  return <DashboardShell profile={profile}>{children}</DashboardShell>;
}
