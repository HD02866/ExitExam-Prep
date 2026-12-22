'use client';

import React, { useEffect, useState } from 'react';

const HERO_PHRASES = [
  'Master Your University Examinations With Confidence',
  'Practice Smarter With Timed Assessments',
  'Strengthen Knowledge Through Structured Preparation',
] as const;

const FULL_STATIC_HEADLINE = HERO_PHRASES[0];

/**
 * Smooth typing/deleting hero headline respecting `prefers-reduced-motion`
 * and reserving vertical height to eliminate cumulative layout shift.
 */
export function HeroTypewriter() {
  const [phraseIndex, setPhraseIndex] = useState(0);
  const [displayText, setDisplayText] = useState<string>(FULL_STATIC_HEADLINE);
  const [isDeleting, setIsDeleting] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(true);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReducedMotion(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    if (reducedMotion) {
      setDisplayText(FULL_STATIC_HEADLINE);
      return;
    }

    const currentPhrase = HERO_PHRASES[phraseIndex];
    let delayMs = isDeleting ? 28 : 54;

    if (!isDeleting && displayText === currentPhrase) {
      delayMs = 2400;
    } else if (isDeleting && displayText.length === 0) {
      delayMs = 420;
    }

    const timer = window.setTimeout(() => {
      if (!isDeleting && displayText === currentPhrase) {
        setIsDeleting(true);
      } else if (isDeleting && displayText.length === 0) {
        setIsDeleting(false);
        setPhraseIndex((prev) => (prev + 1) % HERO_PHRASES.length);
      } else if (isDeleting) {
        setDisplayText(currentPhrase.slice(0, displayText.length - 1));
      } else {
        setDisplayText(currentPhrase.slice(0, displayText.length + 1));
      }
    }, delayMs);

    return () => window.clearTimeout(timer);
  }, [displayText, isDeleting, phraseIndex, reducedMotion]);

  return (
    <h1
      aria-label={FULL_STATIC_HEADLINE}
      className="text-3xl sm:text-5xl lg:text-[3.6rem] font-extrabold text-[#142B4D] tracking-tight max-w-4xl mx-auto leading-[1.14] min-h-[2.45em] sm:min-h-[2.3em] flex items-center justify-center"
    >
      <span aria-hidden="true" className="inline-block text-center">
        {displayText}
        {!reducedMotion && <span className="hero-cursor" />}
      </span>
    </h1>
  );
}
