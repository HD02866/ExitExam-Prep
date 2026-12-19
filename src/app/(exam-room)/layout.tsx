import { requireLayoutProfile } from '@/lib/auth-helpers';

/**
 * Isolated, distraction-free Exam Room layout.
 * Intentionally omits DashboardShell, Sidebar, Navbar, and user profile prop payloads
 * so zero administrative/dashboard navigation or internal user IDs are serialized.
 */
export default async function ExamRoomLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await requireLayoutProfile(['student', 'admin'], '/student');
  return <div className="min-h-screen w-full">{children}</div>;
}
