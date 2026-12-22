import React from 'react';

interface FooterProps {
  className?: string;
}

export function Footer({ className = '' }: FooterProps) {
  return (
    <footer
      className={`mt-auto shrink-0 w-full border-t border-slate-200 bg-white px-4 sm:px-6 lg:px-8 py-5 transition-colors ${className}`.trim()}
    >
      <div className="max-w-7xl mx-auto text-center space-y-1">
        <p className="text-xs text-slate-500 leading-relaxed">
          &copy; 2026 Exam Preparation. All rights reserved.
        </p>
        <p className="text-[11px] sm:text-xs text-slate-500 leading-relaxed">
          Developed By:{' '}
          <strong className="font-semibold text-slate-700">Hamdi Seid</strong>
          <span className="mx-1.5 text-slate-400" aria-hidden="true">
            |
          </span>
          <span>V1.0</span>
        </p>
      </div>
    </footer>
  );
}
