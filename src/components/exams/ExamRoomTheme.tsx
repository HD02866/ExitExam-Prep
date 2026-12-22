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
    const syncRoot = (nextTheme: ExamTheme) => {
      document.documentElement.classList.toggle('portal-dark-root', nextTheme === 'dark');
      document.documentElement.setAttribute('data-portal-theme', nextTheme);
    };

    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved === 'dark' || saved === 'light') {
        setTheme(saved);
        syncRoot(saved);
      } else {
        syncRoot('light');
      }
    } catch {
      syncRoot('light');
    }

    const handleSync = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY && (e.newValue === 'dark' || e.newValue === 'light')) {
        setTheme(e.newValue);
        syncRoot(e.newValue);
      }
    };
    const handleLocalSync = (e: Event) => {
      const detail = (e as CustomEvent<ExamTheme>).detail;
      if (detail === 'dark' || detail === 'light') {
        setTheme(detail);
        syncRoot(detail);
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
      document.documentElement.classList.toggle('portal-dark-root', next === 'dark');
      document.documentElement.setAttribute('data-portal-theme', next);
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
      className={`btn-corner-glow btn-outline-glow inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]`}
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
