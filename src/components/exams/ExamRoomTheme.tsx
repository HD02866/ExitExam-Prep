'use client';

import React, { useEffect, useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import { BrandMark } from '@/components/ui/BrandMark';

export type ExamTheme = 'light' | 'dark';

const STORAGE_KEY = 'exitexam-exam-theme';
const THEME_EVENT = 'exitexam-theme-change';

export function useExamTheme(): {
  theme: ExamTheme;
  isDark: boolean;
  toggleTheme: () => void;
} {
  const [theme, setTheme] = useState<ExamTheme>('light');

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === 'dark' || saved === 'light') {
        setTheme(saved);
      }
    } catch {
      // Ignore storage access restrictions
    }

    const handleSync = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY && (e.newValue === 'dark' || e.newValue === 'light')) {
        setTheme(e.newValue);
      }
    };
    const handleLocalSync = (e: Event) => {
      const detail = (e as CustomEvent<ExamTheme>).detail;
      if (detail === 'dark' || detail === 'light') {
        setTheme(detail);
      }
    };
    window.addEventListener('storage', handleSync);
    window.addEventListener(THEME_EVENT, handleLocalSync);
    return () => {
      window.removeEventListener('storage', handleSync);
      window.removeEventListener(THEME_EVENT, handleLocalSync);
    };
  }, []);

  const toggleTheme = () => {
    setTheme((prev) => {
      const next: ExamTheme = prev === 'light' ? 'dark' : 'light';
      try {
        window.localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // Ignore storage errors
      }
      window.dispatchEvent(new CustomEvent<ExamTheme>(THEME_EVENT, { detail: next }));
      return next;
    });
  };

  return {
    theme,
    isDark: theme === 'dark',
    toggleTheme,
  };
}

export function ExamBrandMark({ dark = false }: { dark?: boolean }) {
  return <BrandMark size="sm" subtitle="Examination Assessment Room" dark={dark} />;
}

export function ExamThemeToggleButton({
  isDark,
  onToggle,
}: {
  isDark: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={isDark ? 'Switch to Light Day Theme' : 'Switch to Dark Night Theme'}
      aria-pressed={isDark}
      title={isDark ? 'Switch to Light Day Theme' : 'Switch to Dark Night Theme'}
      className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] ${
        isDark
          ? 'bg-[#18253D] border-[#26354D] text-slate-200 hover:bg-[#1E2D47]'
          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
      }`}
    >
      {isDark ? (
        <Sun className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
      ) : (
        <Moon className="h-3.5 w-3.5 text-[#142B4D]" aria-hidden="true" />
      )}
      <span className="hidden sm:inline">{isDark ? 'Day' : 'Night'}</span>
    </button>
  );
}
