'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { loginUser } from '@/actions/auth';
import { Input } from '@/components/ui/Input';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { LogIn, ArrowRight } from 'lucide-react';

export function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const redirectPath = searchParams.get('redirect');
  const reasonParam = searchParams.get('reason');
  const initialMessage = searchParams.get('message');
  const initialError =
    searchParams.get('error') ||
    (reasonParam === 'session_expired'
      ? 'Your session expired due to inactivity or was signed out. Please sign in again.'
      : null);

  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(initialError);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setIsLoading(true);
    setErrorMessage(null);

    const formData = new FormData(e.currentTarget);
    const result = await loginUser(null, formData);

    if (result.error) {
      setErrorMessage(result.error);
      setIsLoading(false);
    } else if (result.redirectTo) {
      let safeRedirect: string | null = null;
      if (
        redirectPath &&
        redirectPath.startsWith('/') &&
        !redirectPath.startsWith('//') &&
        !redirectPath.startsWith('/\\')
      ) {
        try {
          const parsed = new URL(redirectPath, 'http://localhost');
          if (parsed.origin === 'http://localhost') {
            safeRedirect = `${parsed.pathname}${parsed.search}${parsed.hash}`;
          }
        } catch {
          safeRedirect = null;
        }
      }
      const destination = safeRedirect || result.redirectTo;
      router.push(destination);
      router.refresh();
    }
  }

  return (
    <div className="bg-white/95 backdrop-blur-xs py-8 px-6 shadow-md border border-slate-200/90 rounded-2xl sm:px-10">
      <div className="mb-6">
        <h2 className="text-2xl font-bold text-[#142B4D] tracking-tight">Sign in to your account</h2>
        <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
          Access your exams, courses, and department resources
        </p>
      </div>

      {initialMessage && !errorMessage && (
        <Alert type="success" message={initialMessage} className="mb-6" />
      )}

      {errorMessage && (
        <Alert type="error" message={errorMessage} className="mb-6" />
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <Input
          label="Email Address or Username"
          name="identifier"
          type="text"
          autoComplete="username"
          placeholder="your.email@university.edu or username"
          required
        />

        <Input
          label="Password"
          name="password"
          type="password"
          autoComplete="current-password"
          placeholder="••••••••"
          required
        />

        <Button
          type="submit"
          variant="primary"
          className="w-full mt-2"
          size="lg"
          isLoading={isLoading}
        >
          <LogIn className="h-4 w-4 mr-2" />
          Sign In
        </Button>

        <div className="flex items-center justify-center text-xs pt-2">
          <Link
            href="/reset-password"
            className="font-semibold text-[#1D4ED8] hover:text-[#1E40AF] hover:underline transition-colors"
          >
            Forgot your password?
          </Link>
        </div>
      </form>

      <div className="mt-6 border-t border-slate-100 pt-5 text-center space-y-2.5 text-xs text-slate-600">
        <div>
          <span>Are you a university student without an account? </span>
          <Link
            href="/register"
            className="font-semibold text-[#1D4ED8] hover:text-[#1E40AF] inline-flex items-center gap-1 hover:underline"
          >
            Register here <ArrowRight className="h-3 w-3" />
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
    </div>
  );
}
