import { Suspense } from 'react';
import { isEmailDeliveryConfigured } from '@/lib/email/mailer';
import { ResetPasswordForm } from './ResetPasswordForm';

export const dynamic = 'force-dynamic';

export default function ResetPasswordPage() {
  const emailDeliveryConfigured = isEmailDeliveryConfigured();
  return (
    <Suspense fallback={<div className="p-8 text-center text-sm text-slate-500">Loading password reset...</div>}>
      <ResetPasswordForm emailDeliveryConfigured={emailDeliveryConfigured} />
    </Suspense>
  );
}
