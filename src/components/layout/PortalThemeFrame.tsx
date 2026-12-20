'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { BrandMark } from '@/components/ui/BrandMark';
import { Footer } from '@/components/layout/Footer';
import { ParticleField } from '@/components/ui/ParticleField';
import {
  ExamThemeToggleButton,
  useExamTheme,
} from '@/components/exams/ExamRoomTheme';

interface PortalThemeFrameProps {
  children: React.ReactNode;
  variant?: 'auth' | 'public';
}

/**
 * Shared client theme container for public and authentication pages so the user's
 * Day/Night preference remains synchronized across every route.
 */
export function PortalThemeFrame({ children, variant = 'public' }: PortalThemeFrameProps) {
  const { isDark, toggleTheme } = useExamTheme();
  const pathname = usePathname();
  const showAuthParticles = pathname === '/login' || pathname === '/register';

  if (variant === 'auth') {
    return (
      <div
        data-portal-theme={isDark ? 'dark' : 'light'}
        className={`relative min-h-screen flex flex-col overflow-x-hidden ambient-canvas-surface transition-colors ${
          isDark ? 'portal-dark text-slate-100' : 'text-slate-900'
        }`}
      >
        {showAuthParticles && <ParticleField density="auth" />}
        <main className="relative z-10 flex-1 flex flex-col justify-center py-8 sm:py-12 px-4 sm:px-6 lg:px-8">
          <div className="mx-auto w-full max-w-md flex items-center justify-between gap-3 mb-6">
            <Link href="/" className="rounded-lg min-w-0">
              <BrandMark
                size="md"
                subtitle="Academic Examination Portal"
                dark={isDark}
              />
            </Link>
            <ExamThemeToggleButton isDark={isDark} onToggle={toggleTheme} />
          </div>

          <div className="mx-auto w-full max-w-md">{children}</div>
        </main>
        <Footer className="relative z-10" />
      </div>
    );
  }

  return (
    <div
      data-portal-theme={isDark ? 'dark' : 'light'}
      className={`min-h-screen flex flex-col justify-between transition-colors ${
        isDark ? 'portal-dark bg-[#0B1220] text-slate-100' : 'bg-[#F8FAFC] text-slate-900'
      }`}
    >
      {children}
    </div>
  );
}

export function PublicThemeToggle() {
  const { isDark, toggleTheme } = useExamTheme();
  return <ExamThemeToggleButton isDark={isDark} onToggle={toggleTheme} />;
}
