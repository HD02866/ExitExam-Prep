import React from 'react';
import Image from 'next/image';

interface InstitutionalLogoProps {
  size?: 'xs' | 'sm' | 'md' | 'lg';
  dark?: boolean;
  className?: string;
}

/**
 * Official Oda Bultum University circular emblem wrapper.
 * Uses unoptimized next/image to preserve exact pixel proportions, aspect ratio,
 * and emblem colors with a white halo across both Day and Night themes.
 */
export function InstitutionalLogo({
  size = 'md',
  dark = false,
  className = '',
}: InstitutionalLogoProps) {
  const dimensions =
    size === 'xs'
      ? 'h-6 w-6'
      : size === 'sm'
        ? 'h-9 w-9'
        : size === 'lg'
          ? 'h-12 w-12'
          : 'h-10 w-10';

  const pixelSize = size === 'xs' ? 24 : size === 'sm' ? 36 : size === 'lg' ? 48 : 40;

  return (
    <span
      style={{ backgroundColor: '#ffffff' }}
      className={`${dimensions} aspect-square rounded-full p-0.5 inline-flex items-center justify-center shrink-0 ring-1 overflow-hidden transition-shadow ${
        dark ? 'ring-blue-300/50 shadow-sm' : 'ring-[#142B4D]/15 shadow-xs'
      } ${className}`}
    >
      <Image
        src="/images/oda-bultum-university-logo.png"
        alt="Oda Bultum University Logo"
        width={pixelSize}
        height={pixelSize}
        unoptimized
        priority
        className="h-full w-full object-contain"
      />
    </span>
  );
}

interface BrandMarkProps {
  subtitle?: string;
  size?: 'sm' | 'md' | 'lg';
  variant?: 'full' | 'compact';
  dark?: boolean;
  className?: string;
}

/**
 * Official institutional emblem (Oda Bultum University) and wordmark for Exam Prep.
 */
export function BrandMark({
  subtitle = 'Academic Examination Platform',
  size = 'md',
  variant = 'full',
  dark = false,
  className = '',
}: BrandMarkProps) {
  const titleClass =
    size === 'sm'
      ? 'text-xs sm:text-sm font-extrabold tracking-wide'
      : size === 'lg'
        ? 'text-xl sm:text-2xl font-extrabold tracking-tight'
        : 'text-base font-bold tracking-tight';

  const isCompact = variant === 'compact';

  return (
    <div className={`inline-flex items-center gap-2.5 select-none ${className}`}>
      <InstitutionalLogo size={size} dark={dark} />

      <div className="leading-tight min-w-0">
        <span
          className={`block leading-none ${titleClass} ${
            dark ? 'text-white' : 'text-[#142B4D]'
          }`}
        >
          Exam Prep
        </span>
        {!isCompact && subtitle && (
          <span
            className={`text-[10px] font-semibold uppercase tracking-wider hidden sm:block mt-0.5 truncate ${
              dark ? 'text-blue-300/80' : 'text-slate-500'
            }`}
          >
            {subtitle}
          </span>
        )}
      </div>
    </div>
  );
}
