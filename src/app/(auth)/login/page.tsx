import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { getCurrentProfile } from '@/lib/auth-helpers';
import { LoginForm } from './LoginForm';

export const dynamic = 'force-dynamic';

export default async function LoginPage() {
  const profile = await getCurrentProfile();
  if (profile && profile.account_status === 'active') {
    redirect(`/${profile.role}`);
  }

  return (
    <Suspense fallback={<div className="p-8 text-center text-sm text-slate-500">Loading sign in...</div>}>
      <LoginForm />
    </Suspense>
  );
}
