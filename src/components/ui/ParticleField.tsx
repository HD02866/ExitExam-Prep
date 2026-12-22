'use client';

import React, { useEffect, useRef } from 'react';

interface ParticleFieldProps {
  className?: string;
  density?: 'hero' | 'auth';
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  alpha: number;
  colorIndex: number;
  phase: number;
  driftSpeed: number;
  mouseAffinity: number;
  orbitSign: number;
}

const LIGHT_COLORS = [
  '255, 255, 255', // soft illuminated white
  '59, 130, 246',  // academic blue
  '52, 211, 153',  // soft mint green
  '234, 179, 8',   // warm pale gold
];

const DARK_COLORS = [
  '248, 250, 252', // softly glowing white
  '147, 197, 253', // soft sky blue
  '110, 231, 183', // soft pale green
  '253, 224, 71',  // pale warm yellow
];

/**
 * Lightweight, dependency-free Canvas particle field inspired by organic swarm motion.
 * - Adapts particle count to container size & mobile screens.
 * - Reacts individually to cursor movement on desktop pointers with smooth easing.
 * - Runs autonomous gentle drift on touch devices.
 * - Respects `prefers-reduced-motion`, tab visibility, and viewport intersection.
 * - Never intercepts pointer events or shifts layout.
 */
export function ParticleField({ className = '', density = 'hero' }: ParticleFieldProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const isCoarsePointer = window.matchMedia('(pointer: coarse)').matches;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let particles: Particle[] = [];
    let rafId: number | null = null;
    let lastTime = 0;
    let isPageVisible = document.visibilityState === 'visible';
    let isInViewport = true;
    let isDarkTheme = Boolean(container.closest('[data-portal-theme="dark"]'));

    const pointer = {
      x: 0,
      y: 0,
      active: false,
      lastMoveAt: 0,
    };

    function createParticles(w: number, h: number): Particle[] {
      const areaDivisor = density === 'auth' ? 24000 : 21000;
      const maxDesktop = density === 'auth' ? 48 : 64;
      const maxMobile = density === 'auth' ? 20 : 26;
      const isMobile = w < 640;
      const targetCount = Math.min(
        isMobile ? maxMobile : maxDesktop,
        Math.max(16, Math.floor((w * h) / areaDivisor))
      );

      return Array.from({ length: targetCount }, (_, i) => {
        const angle = Math.random() * Math.PI * 2;
        const speed = 0.14 + Math.random() * 0.28;
        return {
          x: Math.random() * w,
          y: Math.random() * h,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          radius: i % 5 === 0 ? 2.4 + Math.random() * 1.1 : 1.35 + Math.random() * 1.15,
          alpha: i % 3 === 0 ? 0.58 + Math.random() * 0.28 : 0.34 + Math.random() * 0.32,
          colorIndex: i % 4,
          phase: Math.random() * Math.PI * 2,
          driftSpeed: 0.4 + Math.random() * 0.6,
          mouseAffinity: 0.3 + Math.random() * 0.7,
          orbitSign: Math.random() > 0.5 ? 1 : -1,
        };
      });
    }

    function resize() {
      if (!container || !canvas || !ctx) return;
      const rect = container.getBoundingClientRect();
      width = Math.max(1, Math.floor(rect.width));
      height = Math.max(1, Math.floor(rect.height));
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      particles = createParticles(width, height);
    }

    function drawFrame(now: number) {
      if (!ctx) return;
      ctx.clearRect(0, 0, width, height);
      const palette = isDarkTheme ? DARK_COLORS : LIGHT_COLORS;
      const linkMaxDist = width < 640 ? 84 : 112;
      const linkMaxDistSq = linkMaxDist * linkMaxDist;

      // Subtle interconnected lines for nearby particles
      ctx.lineWidth = 0.75;
      for (let i = 0; i < particles.length; i++) {
        const a = particles[i];
        for (let j = i + 1; j < particles.length; j++) {
          const b = particles[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const distSq = dx * dx + dy * dy;
          if (distSq < linkMaxDistSq) {
            const fade = 1 - Math.sqrt(distSq) / linkMaxDist;
            ctx.strokeStyle = isDarkTheme
              ? `rgba(147, 197, 253, ${(fade * 0.14).toFixed(3)})`
              : `rgba(59, 130, 246, ${(fade * 0.11).toFixed(3)})`;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
        }
      }

      // Draw softly illuminated dots
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        const rgb = palette[p.colorIndex];
        const pulse = 0.85 + 0.15 * Math.sin(now * 0.0014 * p.driftSpeed + p.phase);
        const effAlpha = Math.min(0.95, p.alpha * pulse);

        // Soft outer halo for bright white / ambient glow
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius * 2.6, 0, Math.PI * 2);
        ctx.fillStyle =
          p.colorIndex === 0 && !isDarkTheme
            ? `rgba(59, 130, 246, ${(effAlpha * 0.14).toFixed(3)})`
            : `rgba(${rgb}, ${(effAlpha * 0.16).toFixed(3)})`;
        ctx.fill();

        // Crisp dot core
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${rgb}, ${effAlpha.toFixed(3)})`;
        ctx.fill();
      }
    }

    function step(now: number) {
      if (!isPageVisible || !isInViewport || prefersReducedMotion.matches) {
        rafId = null;
        return;
      }

      const dt = lastTime ? Math.min(32, now - lastTime) / 16.67 : 1;
      lastTime = now;

      const cursorActive =
        !isCoarsePointer && pointer.active && now - pointer.lastMoveAt < 2800;
      const influenceRadius = 175;

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];

        // Gentle autonomous organic drift (firefly-like curving motion)
        const sway = now * 0.0007 * p.driftSpeed + p.phase;
        p.vx += Math.cos(sway) * 0.004 * dt;
        p.vy += Math.sin(sway * 1.13) * 0.004 * dt;

        // Smooth individual mouse attraction / subtle swirl on desktop
        if (cursorActive) {
          const dx = pointer.x - p.x;
          const dy = pointer.y - p.y;
          const dist = Math.hypot(dx, dy);
          if (dist > 18 && dist < influenceRadius) {
            const strength = (1 - dist / influenceRadius) * 0.032 * p.mouseAffinity;
            const nx = dx / dist;
            const ny = dy / dist;
            // Combine gentle pull with subtle tangential swirl so dots do not clump identically
            p.vx += (nx * strength - ny * strength * 0.28 * p.orbitSign) * dt;
            p.vy += (ny * strength + nx * strength * 0.28 * p.orbitSign) * dt;
          }
        }

        // Smooth damping + speed clamp
        p.vx *= 0.985;
        p.vy *= 0.985;
        const speed = Math.hypot(p.vx, p.vy);
        const maxSpeed = cursorActive ? 1.55 : 0.62;
        if (speed > maxSpeed) {
          p.vx = (p.vx / speed) * maxSpeed;
          p.vy = (p.vy / speed) * maxSpeed;
        } else if (speed < 0.08) {
          p.vx += Math.cos(sway) * 0.025;
          p.vy += Math.sin(sway) * 0.025;
        }

        p.x += p.vx * dt;
        p.y += p.vy * dt;

        // Seamless edge wrap with margin
        const margin = 12;
        if (p.x < -margin) p.x = width + margin;
        else if (p.x > width + margin) p.x = -margin;
        if (p.y < -margin) p.y = height + margin;
        else if (p.y > height + margin) p.y = -margin;
      }

      drawFrame(now);
      rafId = window.requestAnimationFrame(step);
    }

    function startLoop() {
      if (rafId !== null || !isPageVisible || !isInViewport || prefersReducedMotion.matches) {
        return;
      }
      lastTime = 0;
      rafId = window.requestAnimationFrame(step);
    }

    function stopLoop() {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    }

    const handlePointerMove = (e: PointerEvent) => {
      if (isCoarsePointer || prefersReducedMotion.matches || !container) return;
      const rect = container.getBoundingClientRect();
      const inside =
        e.clientX >= rect.left &&
        e.clientX <= rect.right &&
        e.clientY >= rect.top &&
        e.clientY <= rect.bottom;
      if (inside) {
        pointer.x = e.clientX - rect.left;
        pointer.y = e.clientY - rect.top;
        pointer.active = true;
        pointer.lastMoveAt = performance.now();
      } else {
        pointer.active = false;
      }
    };

    const handleVisibility = () => {
      isPageVisible = document.visibilityState === 'visible';
      if (isPageVisible) startLoop();
      else stopLoop();
    };

    const handleMotionPref = () => {
      if (prefersReducedMotion.matches) {
        stopLoop();
        drawFrame(performance.now());
      } else {
        startLoop();
      }
    };

    const resizeObserver = new ResizeObserver(() => {
      resize();
      drawFrame(performance.now());
    });
    resizeObserver.observe(container);

    const intersectionObserver = new IntersectionObserver(
      (entries) => {
        isInViewport = entries.some((entry) => entry.isIntersecting);
        if (isInViewport) startLoop();
        else stopLoop();
      },
      { threshold: 0.01 }
    );
    intersectionObserver.observe(container);

    const themeTarget = container.closest('[data-portal-theme]');
    const themeObserver = themeTarget
      ? new MutationObserver(() => {
          isDarkTheme = themeTarget.getAttribute('data-portal-theme') === 'dark';
          drawFrame(performance.now());
        })
      : null;
    if (themeObserver && themeTarget) {
      themeObserver.observe(themeTarget, {
        attributes: true,
        attributeFilter: ['data-portal-theme'],
      });
    }

    resize();
    drawFrame(performance.now());
    if (!prefersReducedMotion.matches) {
      startLoop();
    }

    if (!isCoarsePointer) {
      window.addEventListener('pointermove', handlePointerMove, { passive: true });
    }
    document.addEventListener('visibilitychange', handleVisibility);
    prefersReducedMotion.addEventListener('change', handleMotionPref);

    return () => {
      stopLoop();
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      themeObserver?.disconnect();
      if (!isCoarsePointer) {
        window.removeEventListener('pointermove', handlePointerMove);
      }
      document.removeEventListener('visibilitychange', handleVisibility);
      prefersReducedMotion.removeEventListener('change', handleMotionPref);
    };
  }, [density]);

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className={`pointer-events-none absolute inset-0 overflow-hidden z-0 ${className}`.trim()}
    >
      <canvas ref={canvasRef} className="block h-full w-full" />
    </div>
  );
}
