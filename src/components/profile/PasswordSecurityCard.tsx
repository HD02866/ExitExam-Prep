'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { completeRequiredPasswordChange } from '@/actions/auth';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { KeyRound, Lock } from 'lucide-react';

export function PasswordSecurityCard() {
  const router = useRouter();
  const [isExpanded, setIsExpanded] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setIsLoading(true);
    setError(null);
    setSuccess(null);

    const fd = new FormData();
    fd.set('currentPassword', currentPassword);
    fd.set('newPassword', newPassword);
    fd.set('confirmPassword', confirmPassword);

    const res = await completeRequiredPasswordChange(null, fd);
    setIsLoading(false);

    if (res.error) {
      setError(res.error);
      return;
    }

    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setIsExpanded(false);
    setSuccess(
      'Your password has been updated and other active sessions were signed out.'
    );
    router.refresh();
  }

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-6 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Lock className="h-4 w-4 text-[#1D4ED8]" />
            Password &amp; Session Security
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Update your personal password. Changing your password immediately signs out other active browser sessions.
          </p>
        </div>

        {!isExpanded && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setError(null);
              setSuccess(null);
              setIsExpanded(true);
            }}
          >
            <KeyRound className="h-3.5 w-3.5 mr-1.5" />
            Change Password
          </Button>
        )}
      </div>

      {success && <Alert type="success" message={success} />}
      {error && <Alert type="error" message={error} />}

      {isExpanded && (
        <form
          onSubmit={handleSubmit}
          className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-4"
        >
          <Input
            label="Current Password"
            name="currentPassword"
            type="password"
            autoComplete="current-password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            placeholder="Enter your current password"
            required
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input
              label="New Password"
              name="newPassword"
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="Min 8+ chars (uppercase, lowercase, number)"
              required
            />

            <Input
              label="Confirm New Password"
              name="confirmPassword"
              type="password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Re-enter new password"
              required
            />
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setIsExpanded(false);
                setCurrentPassword('');
                setNewPassword('');
                setConfirmPassword('');
                setError(null);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" size="sm" variant="primary" isLoading={isLoading}>
              Update Password
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
