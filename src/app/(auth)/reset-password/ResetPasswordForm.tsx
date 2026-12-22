'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  requestPasswordReset,
  resetPasswordWithRecoveryCode,
  resetPasswordWithToken,
} from '@/actions/auth';
import { Input } from '@/components/ui/Input';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { ArrowLeft, CheckCircle2, KeyRound, Mail, ShieldCheck } from 'lucide-react';

interface ResetPasswordFormProps {
  emailDeliveryConfigured: boolean;
}

type ResetMode = 'recovery_code' | 'email_request' | 'email_confirm';

export function ResetPasswordForm({ emailDeliveryConfigured }: ResetPasswordFormProps) {
  const searchParams = useSearchParams();
  const initialToken = searchParams.get('token') || '';
  const initialEmail = searchParams.get('email') || '';

  const [mode, setMode] = useState<ResetMode>(initialToken ? 'email_confirm' : 'recovery_code');
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [requestNotice, setRequestNotice] = useState<string | null>(null);
  const [resetSuccessMessage, setResetSuccessMessage] = useState<string | null>(null);

  // Recovery code fields
  const [identifier, setIdentifier] = useState(initialEmail);
  const [recoveryCode, setRecoveryCode] = useState('');

  // Email reset fields
  const [email, setEmail] = useState(initialEmail);
  const [token, setToken] = useState(initialToken);

  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  async function handleRecoveryCodeReset(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setIsLoading(true);
    setErrorMessage(null);

    if (password !== confirmPassword) {
      setErrorMessage('Password confirmation does not match.');
      setIsLoading(false);
      return;
    }

    const formData = new FormData();
    formData.set('identifier', identifier);
    formData.set('recoveryCode', recoveryCode);
    formData.set('password', password);
    formData.set('confirmPassword', confirmPassword);

    const res = await resetPasswordWithRecoveryCode(null, formData);
    setIsLoading(false);

    if (res.error) {
      setErrorMessage(res.error);
      return;
    }

    setResetSuccessMessage(
      res.message ||
        'Your password has been reset using your personal recovery code and all existing sessions have been signed out.'
    );
  }

  async function handleRequestResetEmail(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setIsLoading(true);
    setErrorMessage(null);
    setRequestNotice(null);

    const formData = new FormData();
    formData.set('email', email);
    const result = await requestPasswordReset(null, formData);

    setIsLoading(false);
    if (result.error) {
      setErrorMessage(result.error);
    } else {
      setRequestNotice(
        result.message ||
          'If an active account exists with that email address, password reset instructions have been sent.'
      );
    }
  }

  async function handleConfirmEmailToken(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setIsLoading(true);
    setErrorMessage(null);

    if (password !== confirmPassword) {
      setErrorMessage('Password confirmation does not match.');
      setIsLoading(false);
      return;
    }

    const formData = new FormData();
    formData.set('email', email);
    formData.set('token', token);
    formData.set('password', password);
    formData.set('confirmPassword', confirmPassword);

    const result = await resetPasswordWithToken(null, formData);
    setIsLoading(false);

    if (result.error) {
      setErrorMessage(result.error);
      return;
    }

    setResetSuccessMessage(
      result.message ||
        'Your password has been updated and existing sessions have been signed out.'
    );
  }

  return (
    <div className="bg-white/95 backdrop-blur-xs py-8 px-6 shadow-md border border-slate-200/90 rounded-2xl sm:px-10">
      <div className="mb-5">
        <h2 className="text-2xl font-bold text-[#142B4D] tracking-tight">
          {mode === 'recovery_code'
            ? 'Recover Account with Recovery Code'
            : mode === 'email_request'
              ? 'Reset Password via Email'
              : 'Choose a New Password'}
        </h2>
        <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
          {mode === 'recovery_code'
            ? 'Enter your email or username and single-use personal recovery code'
            : mode === 'email_request'
              ? 'Request a password reset link if your institution has transactional email enabled'
              : 'Enter the single-use reset token from your email and choose a new password'}
        </p>
      </div>

      {!resetSuccessMessage && (
        <div className="mb-5 grid grid-cols-2 gap-2 p-1 rounded-xl bg-slate-100 border border-slate-200 text-xs font-semibold">
          <button
            type="button"
            onClick={() => {
              setMode('recovery_code');
              setErrorMessage(null);
            }}
            className={`py-2 px-3 rounded-lg flex items-center justify-center gap-1.5 transition-colors ${
              mode === 'recovery_code'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5 text-[#1D4ED8]" />
            Recovery Code
          </button>
          <button
            type="button"
            onClick={() => {
              setMode(initialToken ? 'email_confirm' : 'email_request');
              setErrorMessage(null);
            }}
            className={`py-2 px-3 rounded-lg flex items-center justify-center gap-1.5 transition-colors ${
              mode !== 'recovery_code'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Mail className="h-3.5 w-3.5 text-blue-600" />
            Email Link
          </button>
        </div>
      )}

      {resetSuccessMessage ? (
        <div className="space-y-4">
          <Alert type="success" title="Password Updated" message={resetSuccessMessage} />
          <Link
            href="/login?message=Password+reset+complete.+Please+sign+in."
            className="btn-corner-glow btn-primary-glow inline-flex items-center justify-center w-full gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold"
          >
            <span className="inline-flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4" />
              Sign In With New Password
            </span>
          </Link>
        </div>
      ) : mode === 'recovery_code' ? (
        <>
          {errorMessage && <Alert type="error" message={errorMessage} className="mb-5" />}

          <form onSubmit={handleRecoveryCodeReset} className="space-y-4">
            <Input
              label="Registered Email Address or Username"
              name="identifier"
              type="text"
              autoComplete="username"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              placeholder="student@example.com or samuel.bekele"
              required
            />

            <Input
              label="Personal Recovery Code"
              name="recoveryCode"
              type="text"
              value={recoveryCode}
              onChange={(e) => setRecoveryCode(e.target.value.toUpperCase())}
              placeholder="XXXX-XXXX-XXXX-XXXX"
              helperText="Single-use 16-character recovery code saved during registration or profile setup"
              required
            />

            <Input
              label="New Password"
              name="password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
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
              placeholder="Re-enter your new password"
              required
            />

            <Button
              type="submit"
              variant="primary"
              className="w-full mt-2"
              size="lg"
              isLoading={isLoading}
            >
              <KeyRound className="h-4 w-4 mr-2" />
              Reset Password with Recovery Code
            </Button>
          </form>

          <p className="mt-4 text-[11px] text-slate-500 text-center">
            Lost your recovery code? Contact a university administrator for an assisted temporary password reset.
          </p>
        </>
      ) : mode === 'email_request' ? (
        <>
          {!emailDeliveryConfigured && (
            <Alert
              type="info"
              title="Email Delivery Not Configured"
              message="Automated reset emails are unavailable in this environment. Use the Recovery Code tab above or request an administrator-issued temporary password."
              className="mb-5"
            />
          )}

          {requestNotice && (
            <Alert type="success" title="Reset Request Received" message={requestNotice} className="mb-5" />
          )}
          {errorMessage && <Alert type="error" message={errorMessage} className="mb-5" />}

          <form onSubmit={handleRequestResetEmail} className="space-y-4">
            <Input
              label="Account Email Address"
              name="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="user@university.edu"
              required
            />

            <Button
              type="submit"
              variant="primary"
              className="w-full mt-2"
              size="lg"
              isLoading={isLoading}
            >
              <Mail className="h-4 w-4 mr-2" />
              Send Password Reset Email
            </Button>
          </form>

          <div className="mt-5 text-center">
            <button
              type="button"
              onClick={() => {
                setMode('email_confirm');
                setErrorMessage(null);
              }}
              className="text-xs font-semibold text-[#1D4ED8] hover:underline"
            >
              Already have an email reset token? Enter it here
            </button>
          </div>
        </>
      ) : (
        <>
          {errorMessage && <Alert type="error" message={errorMessage} className="mb-5" />}

          <form onSubmit={handleConfirmEmailToken} className="space-y-4">
            <Input
              label="Account Email Address"
              name="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="user@university.edu"
              required
            />

            <Input
              label="Single-Use Reset Token"
              name="token"
              type="text"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Paste the token from your reset email"
              required
            />

            <Input
              label="New Password"
              name="password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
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
              placeholder="Re-enter your new password"
              required
            />

            <Button
              type="submit"
              variant="primary"
              className="w-full mt-2"
              size="lg"
              isLoading={isLoading}
            >
              <KeyRound className="h-4 w-4 mr-2" />
              Confirm Password Reset
            </Button>
          </form>

          <div className="mt-5 text-center">
            <button
              type="button"
              onClick={() => {
                setMode('email_request');
                setErrorMessage(null);
              }}
              className="text-xs font-semibold text-[#1D4ED8] hover:underline"
            >
              Need a new reset email? Request one
            </button>
          </div>
        </>
      )}

      <div className="mt-8 border-t border-slate-100 pt-6 text-center text-xs text-slate-600">
        <Link
          href="/login"
          className="font-semibold text-[#1D4ED8] hover:text-[#1E40AF] inline-flex items-center gap-1"
        >
          <ArrowLeft className="h-3 w-3" /> Back to Sign In
        </Link>
      </div>
    </div>
  );
}
