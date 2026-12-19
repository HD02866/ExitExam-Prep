'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Badge } from '@/components/ui/Badge';
import { Alert } from '@/components/ui/Alert';
import {
  confirmOwnEmailVerification,
  regenerateOwnRecoveryCode,
  requestOwnEmailVerification,
  updateOwnProfile,
} from '@/actions/auth';
import { PasswordSecurityCard } from './PasswordSecurityCard';
import type { Profile, Department } from '@/types/database.types';
import { Check, CheckCircle2, Copy, KeyRound, MailCheck, ShieldAlert } from 'lucide-react';

interface RecoveryCodeStatusInfo {
  hasActiveCode: boolean;
  lastCreatedAt: string | null;
  lastUsedAt: string | null;
}

interface ProfileFormProps {
  profile: Profile;
  username?: string | null;
  emailVerified?: boolean;
  emailDeliveryConfigured?: boolean;
  recoveryCodeStatus?: RecoveryCodeStatusInfo;
  departments?: Department[];
  allowDepartmentChange?: boolean;
  fullWidth?: boolean;
}

export function ProfileForm({
  profile,
  username = null,
  emailVerified = true,
  emailDeliveryConfigured = false,
  recoveryCodeStatus,
  departments = [],
  allowDepartmentChange = false,
  fullWidth = false,
}: ProfileFormProps) {
  const router = useRouter();
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [verifyStep, setVerifyStep] = useState<'idle' | 'sent'>('idle');
  const [verifyOtp, setVerifyOtp] = useState('');
  const [verifyLoading, setVerifyLoading] = useState(false);
  const [verifyMessage, setVerifyMessage] = useState<string | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  // Replacement recovery code state (students only)
  const [showRecoveryForm, setShowRecoveryForm] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [recoveryLoading, setRecoveryLoading] = useState(false);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [newRecoveryCode, setNewRecoveryCode] = useState<string | null>(null);
  const [copiedRecovery, setCopiedRecovery] = useState(false);

  async function handleSendVerificationOtp() {
    setVerifyLoading(true);
    setVerifyError(null);
    setVerifyMessage(null);
    const res = await requestOwnEmailVerification();
    setVerifyLoading(false);
    if (res.error) {
      setVerifyError(res.error);
      return;
    }
    setVerifyStep('sent');
    setVerifyMessage(res.message || 'Verification code sent to your email.');
  }

  async function handleConfirmVerificationOtp(e: React.FormEvent) {
    e.preventDefault();
    setVerifyLoading(true);
    setVerifyError(null);
    setVerifyMessage(null);
    const res = await confirmOwnEmailVerification(verifyOtp);
    setVerifyLoading(false);
    if (res.error) {
      setVerifyError(res.error);
      return;
    }
    setVerifyStep('idle');
    setVerifyOtp('');
    setSuccess(res.message || 'Email verified successfully.');
    router.refresh();
  }

  async function handleRegenerateRecoveryCode(e: React.FormEvent) {
    e.preventDefault();
    setRecoveryLoading(true);
    setRecoveryError(null);

    const fd = new FormData();
    fd.set('currentPassword', currentPassword);

    const res = await regenerateOwnRecoveryCode(null, fd);
    setRecoveryLoading(false);

    if (res.error || !res.recoveryCode) {
      setRecoveryError(res.error || 'Unable to generate replacement recovery code.');
      return;
    }

    setNewRecoveryCode(res.recoveryCode);
    setCurrentPassword('');
    setShowRecoveryForm(false);
    setCopiedRecovery(false);
    router.refresh();
  }

  async function handleCopyRecovery() {
    if (!newRecoveryCode) return;
    try {
      await navigator.clipboard.writeText(newRecoveryCode);
      setCopiedRecovery(true);
      setTimeout(() => setCopiedRecovery(false), 2500);
    } catch {
      // Clipboard API unavailable
    }
  }

  const deptOptions = departments.map((d) => ({
    value: d.id,
    label: `${d.code} — ${d.name}`,
  }));

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setIsLoading(true);
    setError(null);
    setSuccess(null);

    const formData = new FormData(e.currentTarget);
    const result = await updateOwnProfile(null, formData);

    setIsLoading(false);
    if (result.error) {
      setError(result.error);
    } else {
      setSuccess('Profile details successfully updated.');
      router.refresh();
    }
  }

  return (
    <div className={`space-y-6 ${fullWidth ? 'w-full' : 'max-w-3xl'}`}>
      {success && <Alert type="success" message={success} />}
      {error && <Alert type="error" message={error} />}

      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        {/* Profile Card Header */}
        <div className="p-6 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="h-12 w-12 rounded-2xl bg-slate-900 border border-slate-700/60 text-white flex items-center justify-center font-bold text-lg shrink-0">
              {profile.full_name.charAt(0).toUpperCase()}
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-900">{profile.full_name}</h2>
              <p className="text-xs text-slate-500">{profile.email}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge role={profile.role} size="md" />
            <Badge status={profile.account_status} size="md" />
            {emailVerified ? (
              <Badge variant="success" size="md">
                <CheckCircle2 className="h-3 w-3 mr-1" />
                Email Verified
              </Badge>
            ) : (
              <Badge variant="default" size="md">
                <ShieldAlert className="h-3 w-3 mr-1" />
                Email Unverified (Optional)
              </Badge>
            )}
          </div>
        </div>

        {/* Optional Email Verification Section (only interactive when transactional email is configured) */}
        {!emailVerified && emailDeliveryConfigured && (
          <div className="p-5 bg-amber-50/80 border-b border-amber-200 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs text-amber-900">
                <strong className="block text-sm">Optional Email Verification</strong>
                <span>
                  Your email address ({profile.email}) can be verified via one-time code to also support email password recovery links.
                </span>
              </div>
              {verifyStep === 'idle' && (
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  isLoading={verifyLoading}
                  onClick={handleSendVerificationOtp}
                >
                  <MailCheck className="h-4 w-4 mr-1.5" />
                  Send Verification Code
                </Button>
              )}
            </div>

            {verifyMessage && <Alert type="success" message={verifyMessage} />}
            {verifyError && <Alert type="error" message={verifyError} />}

            {verifyStep === 'sent' && (
              <form
                onSubmit={handleConfirmVerificationOtp}
                className="flex flex-col sm:flex-row items-stretch sm:items-end gap-2 pt-1"
              >
                <div className="flex-1">
                  <Input
                    label="6-Digit Verification Code"
                    name="emailVerifyOtp"
                    inputMode="numeric"
                    maxLength={6}
                    value={verifyOtp}
                    onChange={(e) => setVerifyOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="000000"
                    required
                  />
                </div>
                <Button type="submit" size="md" variant="primary" isLoading={verifyLoading}>
                  Verify Email
                </Button>
                <Button
                  type="button"
                  size="md"
                  variant="outline"
                  disabled={verifyLoading}
                  onClick={handleSendVerificationOtp}
                >
                  Resend
                </Button>
              </form>
            )}
          </div>
        )}

        {/* Profile Edit Form */}
        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input
              label="Full Name"
              name="fullName"
              defaultValue={profile.full_name}
              required
            />

            <Input
              label="Email Address (Fixed)"
              name="email"
              defaultValue={profile.email}
              disabled
              helperText="Contact an administrator if your registered email needs updating"
            />

            <Input
              label="Username (Optional Login ID)"
              name="username"
              defaultValue={username || ''}
              placeholder="e.g. samuel.bekele"
              helperText="3–30 characters using letters, numbers, underscores, or dots"
            />
          </div>

          {allowDepartmentChange && (
            <Select
              label="Primary Academic Department"
              name="departmentId"
              defaultValue={profile.department_id || ''}
              options={deptOptions}
              placeholder="Select your major department"
              helperText="Set or update your declared degree department"
            />
          )}

          {/* Read-Only System Security Metadata */}
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-100 space-y-2.5 text-xs text-slate-600">
            <div className="flex items-center justify-between">
              <span className="font-medium text-slate-500">System Role:</span>
              <span className="font-semibold text-slate-800 capitalize">{profile.role}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="font-medium text-slate-500">Account Status:</span>
              <span className="font-semibold text-slate-800 capitalize">{profile.account_status}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="font-medium text-slate-500">User Identification (UUID):</span>
              <span className="font-mono text-slate-700 text-[11px]">{profile.id}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="font-medium text-slate-500">Account Enrolled Date:</span>
              <span>{new Date(profile.created_at).toLocaleString()}</span>
            </div>
          </div>

          <div className="flex justify-end pt-2">
            <Button type="submit" variant="primary" isLoading={isLoading}>
              Save Changes
            </Button>
          </div>
        </form>
      </div>

      {/* Password & Session Security Card (All Roles) */}
      <PasswordSecurityCard />

      {/* Personal Recovery Code Management Card (Students) */}
      {profile.role === 'student' && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-[#1D4ED8]" />
                Personal Password Recovery Code
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Use this single-use code on the Forgot Password page to reset your password independently if you ever forget it.
              </p>
            </div>
            {recoveryCodeStatus?.hasActiveCode ? (
              <Badge variant="success">Active Code Configured</Badge>
            ) : (
              <Badge variant="warning">Replacement Code Recommended</Badge>
            )}
          </div>

          {recoveryCodeStatus && (
            <div className="text-xs text-slate-600 bg-slate-50 border border-slate-100 rounded-xl p-3.5 flex flex-wrap gap-4">
              <span>
                Status:{' '}
                <strong>
                  {recoveryCodeStatus.hasActiveCode
                    ? 'Active single-use code hashed on server'
                    : 'No unused recovery code active (used, locked, or unset)'}
                </strong>
              </span>
              {recoveryCodeStatus.lastCreatedAt && (
                <span>
                  Latest Generated: {new Date(recoveryCodeStatus.lastCreatedAt).toLocaleString()}
                </span>
              )}
            </div>
          )}

          {recoveryError && <Alert type="error" message={recoveryError} />}

          {newRecoveryCode && (
            <div className="p-5 rounded-xl bg-[#0F1F3A] text-white border border-[#1E3A63] space-y-3">
              <div className="text-xs text-blue-200 font-semibold">
                Save your new personal recovery code now — any previous code has been invalidated and this code will not be shown again:
              </div>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <span
                  data-testid="replacement-recovery-code"
                  className="text-lg sm:text-xl font-mono font-bold tracking-widest text-white select-all"
                >
                  {newRecoveryCode}
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={handleCopyRecovery}
                    className="bg-[#142B4D] border-[#264675] text-slate-100 hover:bg-[#1B3863]"
                  >
                    {copiedRecovery ? (
                      <>
                        <Check className="h-3.5 w-3.5 mr-1 text-emerald-400" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5 mr-1" />
                        Copy
                      </>
                    )}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    onClick={() => setNewRecoveryCode(null)}
                  >
                    Done
                  </Button>
                </div>
              </div>
            </div>
          )}

          {!newRecoveryCode && !showRecoveryForm && (
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setRecoveryError(null);
                  setShowRecoveryForm(true);
                }}
              >
                <KeyRound className="h-3.5 w-3.5 mr-1.5" />
                Generate Replacement Recovery Code
              </Button>
            </div>
          )}

          {showRecoveryForm && (
            <form
              onSubmit={handleRegenerateRecoveryCode}
              className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3"
            >
              <Input
                label="Confirm Current Password"
                name="currentPasswordForRecovery"
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Enter your current password"
                helperText="Confirming your password invalidates any older recovery code and generates a fresh single-use code."
                required
              />
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setShowRecoveryForm(false);
                    setCurrentPassword('');
                    setRecoveryError(null);
                  }}
                >
                  Cancel
                </Button>
                <Button type="submit" size="sm" variant="primary" isLoading={recoveryLoading}>
                  Generate New Code
                </Button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
