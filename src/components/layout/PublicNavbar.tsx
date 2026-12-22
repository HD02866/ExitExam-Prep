'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Menu, X } from 'lucide-react';
import { BrandMark } from '@/components/ui/BrandMark';
import { PublicThemeToggle } from '@/components/layout/PortalThemeFrame';

const NAV_LINKS = [
  { id: 'home', label: 'Home' },
  { id: 'about', label: 'About Us' },
  { id: 'contact', label: 'Contact' },
] as const;

export function PublicNavbar() {
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    if (!mobileOpen) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setMobileOpen(false);
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mobileOpen]);

  function handleSectionClick(e: React.MouseEvent<HTMLAnchorElement>, sectionId: string) {
    const target = document.getElementById(sectionId);
    if (!target) return;
    e.preventDefault();
    setMobileOpen(false);
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView({ behavior: prefersReduced ? 'auto' : 'smooth', block: 'start' });
    if (typeof window !== 'undefined' && window.history?.replaceState) {
      window.history.replaceState(null, '', `#${sectionId}`);
    }
  }

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur shadow-xs transition-colors">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-3">
        <a
          href="#home"
          onClick={(e) => handleSectionClick(e, 'home')}
          className="rounded-lg min-w-0 shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]"
        >
          <BrandMark size="md" subtitle="University Examination Platform" />
        </a>

        {/* Desktop navigation links */}
        <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-1 lg:gap-2">
          {NAV_LINKS.map((item) => (
            <a
              key={item.id}
              href={`#${item.id}`}
              onClick={(e) => handleSectionClick(e, item.id)}
              className="text-sm font-medium text-slate-700 hover:text-[#1D4ED8] hover:bg-slate-50 px-3 py-2 rounded-lg transition-colors whitespace-nowrap"
            >
              {item.label}
            </a>
          ))}
        </nav>

        {/* Actions */}
        <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
          <PublicThemeToggle />
          <Link
            href="/login"
            className="btn-corner-glow btn-outline-glow hidden sm:inline-flex text-xs sm:text-sm font-semibold px-3.5 py-2 rounded-lg whitespace-nowrap"
          >
            <span>Login</span>
          </Link>
          <Link
            href="/register"
            className="btn-corner-glow btn-primary-glow hidden sm:inline-flex text-xs sm:text-sm font-semibold px-3.5 py-2 rounded-lg whitespace-nowrap"
          >
            <span>Register</span>
          </Link>

          <button
            type="button"
            aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileOpen}
            aria-controls="public-mobile-menu"
            onClick={() => setMobileOpen((prev) => !prev)}
            className="md:hidden inline-flex items-center justify-center p-2 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 transition-colors"
          >
            {mobileOpen ? (
              <X className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Menu className="h-5 w-5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* Mobile collapsible navigation menu */}
      {mobileOpen && (
        <nav
          id="public-mobile-menu"
          aria-label="Mobile navigation"
          className="md:hidden border-t border-slate-200 bg-white px-4 py-3 space-y-1 shadow-sm"
        >
          {NAV_LINKS.map((item) => (
            <a
              key={item.id}
              href={`#${item.id}`}
              onClick={(e) => handleSectionClick(e, item.id)}
              className="block w-full text-sm font-medium text-slate-700 hover:text-[#1D4ED8] hover:bg-slate-50 px-3 py-2.5 rounded-lg transition-colors"
            >
              {item.label}
            </a>
          ))}
          <div className="pt-2 mt-2 border-t border-slate-100 flex flex-col sm:hidden gap-2">
            <Link
              href="/login"
              onClick={() => setMobileOpen(false)}
              className="btn-corner-glow btn-outline-glow w-full text-center text-sm font-semibold px-4 py-2 rounded-lg"
            >
              <span>Login</span>
            </Link>
            <Link
              href="/register"
              onClick={() => setMobileOpen(false)}
              className="btn-corner-glow btn-primary-glow w-full text-center text-sm font-semibold px-4 py-2 rounded-lg"
            >
              <span>Register</span>
            </Link>
          </div>
        </nav>
      )}
    </header>
  );
}
