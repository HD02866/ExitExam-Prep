import { redirect } from 'next/navigation';
import { getCurrentProfile, getCurrentUserAuthFlags } from '@/lib/auth-helpers';
import { ChangePasswordForm } from './ChangePasswordForm';

export const dynamic = 'force-dynamic';

export default async function ChangePasswordPage() {
  const profile = await getCurrentProfile({ touchActivity: true });
  if (!profile) {
    redirect('/login');
  }

  if (profile.account_status !== 'active') {
    redirect(
      `/login?error=${encodeURIComponent(
        `Your account status is "${profile.account_status}". Please contact an administrator.`
      )}`
    );
  }

  const flags = await getCurrentUserAuthFlags(profile.id);
  const mustChange = Boolean(flags?.mustChangePassword);

  return (
    <ChangePasswordForm
      userEmail={profile.email}
      userName={profile.full_name}
      mustChange={mustChange}
      role={profile.role}
    />
  );
}
