'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { registerStudent } from '@/actions/auth';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  KeyRound,
  ShieldAlert,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';
import type { Department } from '@/types/database.types';

interface RegisterFormProps {
  departments: Department[];
}

export function RegisterForm({ departments }: RegisterFormProps) {
  const router = useRouter();
  const [step, setStep] = useState<'details' | 'recovery'>('details');
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [departmentId, setDepartmentId] = useState('');

  const [issuedRecoveryCode, setIssuedRecoveryCode] = useState<string | null>(null);
  const [pendingRedirect, setPendingRedirect] = useState<string>('/student');
  const [sessionEstablished, setSessionEstablished] = useState(true);
  const [sessionFallbackMessage, setSessionFallbackMessage] = useState<string | null>(null);
  const [acknowledgedSaved, setAcknowledgedSaved] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  const deptOptions = departments.map((d) => ({
    value: d.id,
    label: `${d.code} — ${d.name}`,
  }));

  async function handleSubmitRegistration(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setIsLoading(true);
    setErrorMessage(null);

    if (
      password.length < 8 ||
      !/[a-z]/.test(password) ||
      !/[A-Z]/.test(password) ||
      !/[0-9]/.test(password)
    ) {
      setErrorMessage(
        'Password must be at least 8 characters and include uppercase, lowercase, and a number.'
      );
      setIsLoading(false);
      return;
    }

    const fd = new FormData();
    fd.set('fullName', fullName);
    fd.set('email', email);
    fd.set('username', username);
    fd.set('password', password);
    fd.set('departmentId', departmentId);

    const res = await registerStudent(null, fd);
    setIsLoading(false);

    if (res.error) {
      setErrorMessage(res.error);
      return;
    }

    if (res.recoveryCode) {
      const targetRedirect = res.redirectTo || '/student';
      const hasSession = res.sessionEstablished !== false && !targetRedirect.startsWith('/login');
      setIssuedRecoveryCode(res.recoveryCode);
      setPendingRedirect(targetRedirect);
      setSessionEstablished(hasSession);
      setSessionFallbackMessage(hasSession ? null : res.message || 'Your account was created, but automatic sign-in could not be verified. Please sign in after saving your recovery code.');
      setAcknowledgedSaved(false);
      setCopiedCode(false);
      setStep('recovery');
      return;
    }

    if (res.redirectTo) {
      router.push(res.redirectTo);
      router.refresh();
    }
  }

  async function handleCopyCode() {
    if (!issuedRecoveryCode) return;
    try {
      await navigator.clipboard.writeText(issuedRecoveryCode);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2500);
    } catch {
      // Clipboard API may be blocked in restricted browser contexts; user can copy manually
    }
  }

  function handleContinueAfterAcknowledge() {
    if (!acknowledgedSaved) return;
    router.push(pendingRedirect || '/student');
    router.refresh();
  }

  return (
    <div className="bg-white/95 backdrop-blur-xs py-8 px-6 shadow-md border border-slate-200/90 rounded-2xl sm:px-10">
      <div className="flex items-center gap-2 mb-4 text-[11px] font-semibold">
        <span
          className={`px-2.5 py-1 rounded-full border ${
            step === 'details'
              ? 'bg-blue-50 border-blue-200 text-[#1D4ED8]'
              : 'bg-slate-50 border-slate-200 text-slate-500'
          }`}
        >
          1. Account Details
        </span>
        <span className="text-slate-300" aria-hidden="true">
          &rarr;
        </span>
        <span
          className={`px-2.5 py-1 rounded-full border ${
            step === 'recovery'
              ? 'bg-blue-50 border-blue-200 text-[#1D4ED8]'
              : 'bg-slate-50 border-slate-200 text-slate-500'
          }`}
        >
          2. Recovery Code
        </span>
      </div>

      <div className="mb-6">
        <h2 className="text-2xl font-bold text-[#142B4D] tracking-tight">
          {step === 'details' ? 'Student Registration' : 'Save Your Personal Recovery Code'}
        </h2>
        <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
          {step === 'details'
            ? 'Create your student account using any valid email address and set up your personal recovery code'
            : 'Store this one-time recovery code safely before entering the examination portal'}
        </p>
      </div>

      {step === 'details' ? (
        <>
          <div className="mb-5 p-3 rounded-lg bg-amber-50 border border-amber-200/80 flex items-start gap-2 text-xs text-amber-800">
            <ShieldAlert className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <strong className="block text-amber-900">Student notice</strong>
              <span>
                Public registration is strictly for students. Instructor and Admin accounts are provisioned directly by university administrators.
              </span>
            </div>
          </div>

          {errorMessage && <Alert type="error" message={errorMessage} className="mb-5" />}

          <form onSubmit={handleSubmitRegistration} className="space-y-4">
            <Input
              label="Full Legal Name"
              name="fullName"
              type="text"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="e.g. Samuel Bekele"
              required
            />

            <Input
              label="Email Address"
              name="email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="student@example.com or name@university.edu"
              helperText="Any valid email address is accepted"
              required
            />

            <Input
              label="Username (Optional)"
              name="username"
              type="text"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. samuel.bekele"
              helperText="Optional: 3–30 characters (letters, numbers, underscores, dots) for quick sign-in"
            />

            <Input
              label="Create Password"
              name="password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 8 characters (A-Z, a-z, 0-9)"
              helperText="Use 8+ characters with at least one uppercase letter, lowercase letter, and number"
              required
            />

            <Select
              label="Academic Department"
              name="departmentId"
              value={departmentId}
              onChange={(e) => setDepartmentId(e.target.value)}
              options={deptOptions}
              placeholder="Select your major department (optional)"
              helperText="You can also update your department later in your dashboard"
            />

            <Button
              type="submit"
              variant="primary"
              className="w-full mt-4"
              size="lg"
              isLoading={isLoading}
            >
              <UserPlus className="h-4 w-4 mr-2" />
              Create Student Account
            </Button>
          </form>

          <div className="mt-6 border-t border-slate-100 pt-5 text-center space-y-2.5 text-xs text-slate-600">
            <div>
              <span>Already have an account? </span>
              <Link
                href="/login"
                className="font-semibold text-[#1D4ED8] hover:text-[#1E40AF] inline-flex items-center gap-1 hover:underline"
              >
                <ArrowLeft className="h-3 w-3" /> Back to Sign In
              </Link>
            </div>
            <p className="text-xs text-slate-600">
              Need help?{' '}
              <Link
                href="/#contact"
                className="font-semibold text-[#1D4ED8] hover:text-[#1E40AF] hover:underline transition-colors"
              >
                Contact us
              </Link>
            </p>
          </div>
        </>
      ) : (
        <div className="space-y-5">
          <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 flex items-start gap-3 text-xs text-emerald-900">
            <ShieldCheck className="h-5 w-5 text-emerald-600 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <strong className="block text-sm">Account Created Successfully</strong>
              <p>
                Write down or copy your single-use personal recovery code below. Only a cryptographic hash is stored on the server — this code{' '}
                <strong>cannot be retrieved or displayed again</strong> after leaving this screen.
              </p>
            </div>
          </div>

          {!sessionEstablished && sessionFallbackMessage && (
            <Alert type="warning" message={sessionFallbackMessage} />
          )}

          <div className="p-5 rounded-xl bg-[#0F1F3A] text-white border border-[#1E3A63] space-y-3 text-center shadow-xs">
            <div className="text-[11px] uppercase tracking-wider text-blue-200/80 flex items-center justify-center gap-1.5">
              <KeyRound className="h-3.5 w-3.5 text-[#3B82F6]" />
              Personal Password Recovery Code (Single-Use)
            </div>
            <div
              data-testid="issued-recovery-code"
              className="text-xl sm:text-2xl font-mono font-bold tracking-widest text-blue-200 select-all break-all"
            >
              {issuedRecoveryCode}
            </div>
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleCopyCode}
                className="bg-[#142B4D] border-[#264675] text-slate-100 hover:bg-[#1B3863]"
              >
                {copiedCode ? (
                  <>
                    <Check className="h-3.5 w-3.5 mr-1.5 text-emerald-400" />
                    Copied to Clipboard
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5 mr-1.5" />
                    Copy Recovery Code
                  </>
                )}
              </Button>
            </div>
          </div>

          <label className="flex items-start gap-2.5 p-3.5 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer text-xs text-slate-700">
            <input
              type="checkbox"
              checked={acknowledgedSaved}
              onChange={(e) => setAcknowledgedSaved(e.target.checked)}
              className="mt-0.5 rounded border-slate-300 text-[#1D4ED8] focus:ring-[#1D4ED8]"
            />
            <span>
              I confirm that I have saved this personal recovery code securely. I understand it can be used once to reset a forgotten password and that I can generate a replacement code later from my profile.
            </span>
          </label>

          <Button
            type="button"
            variant="primary"
            size="lg"
            className="w-full"
            disabled={!acknowledgedSaved}
            onClick={handleContinueAfterAcknowledge}
          >
            {sessionEstablished ? 'Continue to Student Portal' : 'Continue to Sign In'}
            <ArrowRight className="h-4 w-4 ml-2" />
          </Button>
        </div>
      )}
    </div>
  );
}
