'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { completeRequiredPasswordChange, logoutUser } from '@/actions/auth';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { KeyRound, LogOut, ShieldAlert } from 'lucide-react';
import type { UserRole } from '@/types/database.types';

interface ChangePasswordFormProps {
  userEmail: string;
  userName: string;
  mustChange: boolean;
  role: UserRole;
}

export function ChangePasswordForm({
  userEmail,
  userName,
  mustChange,
  role,
}: ChangePasswordFormProps) {
  const router = useRouter();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setIsLoading(true);
    setErrorMessage(null);

    const fd = new FormData();
    fd.set('currentPassword', currentPassword);
    fd.set('newPassword', newPassword);
    fd.set('confirmPassword', confirmPassword);

    const res = await completeRequiredPasswordChange(null, fd);
    setIsLoading(false);

    if (res.error) {
      setErrorMessage(res.error);
      return;
    }

    router.push(res.redirectTo || `/${role}`);
    router.refresh();
  }

  return (
    <div className="bg-white/95 backdrop-blur-xs py-8 px-6 shadow-md border border-slate-200/90 rounded-2xl sm:px-10">
      <div className="mb-5">
        <h2 className="text-2xl font-bold text-[#142B4D] tracking-tight">
          {mustChange ? 'Password Change Required' : 'Update Your Password'}
        </h2>
        <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
          Signed in as <strong>{userName}</strong> ({userEmail})
        </p>
      </div>

      {mustChange && (
        <div className="mb-5 p-3.5 rounded-xl bg-amber-50 border border-amber-200 flex items-start gap-2.5 text-xs text-amber-900">
          <ShieldAlert className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
          <span>
            An administrator set a temporary password for your account. For security, you must set a new personal password before accessing your portal.
          </span>
        </div>
      )}

      {errorMessage && <Alert type="error" message={errorMessage} className="mb-5" />}

      <form onSubmit={handleSubmit} className="space-y-4">
        <Input
          label={mustChange ? 'Temporary Password' : 'Current Password'}
          name="currentPassword"
          type="password"
          autoComplete="current-password"
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
          placeholder="Enter your temporary/current password"
          required
        />

        <Input
          label="New Personal Password"
          name="newPassword"
          type="password"
          autoComplete="new-password"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          placeholder={
            role === 'student'
              ? 'Min 8 characters (uppercase, lowercase, number)'
              : 'Min 10 characters (uppercase, lowercase, number)'
          }
          required
        />

        <Input
          label="Confirm New Password"
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          placeholder="Re-enter your new password"
          required
        />

        <Button
          type="submit"
          variant="primary"
          size="lg"
          className="w-full mt-2"
          isLoading={isLoading}
        >
          <KeyRound className="h-4 w-4 mr-2" />
          Save New Password &amp; Continue
        </Button>
      </form>

      <div className="mt-6 border-t border-slate-100 pt-5 flex items-center justify-between text-xs text-slate-600">
        {!mustChange ? (
          <Link href={`/${role}`} className="font-semibold text-[#1D4ED8] hover:underline">
            &larr; Return to Dashboard
          </Link>
        ) : (
          <span className="text-slate-400">Required security step</span>
        )}
        <form action={logoutUser}>
          <button
            type="submit"
            className="inline-flex items-center gap-1 font-semibold text-slate-600 hover:text-rose-600"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </form>
      </div>
    </div>
  );
}
