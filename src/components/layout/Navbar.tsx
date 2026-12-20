'use client';

import React from 'react';
import Link from 'next/link';
import { Badge } from '@/components/ui/Badge';
import { InstitutionalLogo } from '@/components/ui/BrandMark';
import { Button } from '@/components/ui/Button';
import { ExamThemeToggleButton } from '@/components/exams/ExamRoomTheme';
import { logoutUser } from '@/actions/auth';
import type { Profile } from '@/types/database.types';
import { LogOut, Menu } from 'lucide-react';

interface NavbarProps {
  profile: Profile;
  onMenuToggle?: () => void;
  isDark?: boolean;
  onToggleTheme?: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  profile,
  onMenuToggle,
  isDark = false,
  onToggleTheme,
}) => {
  return (
    <header className="sticky top-0 z-30 flex h-16 w-full items-center justify-between border-b border-slate-200 bg-white/95 shadow-xs px-4 sm:px-6 backdrop-blur">
      <div className="flex items-center gap-3 min-w-0">
        {onMenuToggle && (
          <button
            type="button"
            onClick={onMenuToggle}
            className="md:hidden p-2 rounded-lg text-slate-500 hover:bg-slate-100 transition-colors"
            aria-label="Toggle navigation"
          >
            <Menu className="h-5 w-5" aria-hidden="true" />
          </button>
        )}
        <div className="flex items-center gap-2 min-w-0">
          <span className="md:hidden shrink-0">
            <InstitutionalLogo size="xs" dark={isDark} className="!h-7 !w-7" />
          </span>
          <span className="text-sm font-bold text-[#142B4D] hidden sm:inline-block truncate tracking-tight">
            Exam Prep
          </span>
          <span className="text-slate-300 hidden sm:inline" aria-hidden="true">
            |
          </span>
          <span className="text-xs text-[#1D4ED8] uppercase tracking-wider font-semibold capitalize truncate">
            {profile.role} Portal
          </span>
        </div>
      </div>

      <div className="flex items-center gap-2 sm:gap-3 shrink-0">
        {onToggleTheme && (
          <ExamThemeToggleButton isDark={isDark} onToggle={onToggleTheme} />
        )}

        <Link
          href={`/${profile.role}/profile`}
          title="Open My Profile"
          aria-label="Open My Profile"
          className="flex items-center gap-2 text-right rounded-lg px-2 py-1 hover:bg-slate-100/70 transition-colors"
        >
          <div className="hidden sm:block max-w-[180px]">
            <p className="text-sm font-semibold text-slate-900 leading-tight truncate">
              {profile.full_name}
            </p>
            <p className="text-xs font-medium text-slate-600 truncate">{profile.email}</p>
          </div>
          <Badge role={profile.role} />
        </Link>

        <form action={logoutUser}>
          <Button
            variant="ghost"
            size="sm"
            type="submit"
            className="text-slate-700 hover:text-rose-700 hover:bg-rose-50"
            aria-label="Sign Out"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">Sign Out</span>
          </Button>
        </form>
      </div>
    </header>
  );
};
