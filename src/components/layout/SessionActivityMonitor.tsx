'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import type { UserRole } from '@/types/database.types';

interface SessionActivityMonitorProps {
  role: UserRole;
}

const CLIENT_TOUCH_THROTTLE_MS = 60 * 1000;
const WATCHDOG_POLL_INTERVAL_MS = 30 * 1000;

/**
 * Tracks genuine interactive user events (pointerdown, keydown, click) only while
 * the page is visible, sending throttled POST /api/auth/activity heartbeats.
 * Passive idle checks query GET /api/auth/get-session with `x-session-passive: 1`,
 * which never extends the server-side inactivity deadline.
 */
export function SessionActivityMonitor({ role }: SessionActivityMonitorProps) {
  const router = useRouter();
  const idleLimitMs = role === 'student' ? 30 * 60 * 1000 : 15 * 60 * 1000;
  const lastUserActivityRef = useRef<number>(Date.now());
  const lastHeartbeatSentRef = useRef<number>(Date.now());
  const isRedirectingRef = useRef(false);

  useEffect(() => {
    const redirectToExpiredLogin = () => {
      if (isRedirectingRef.current) return;
      isRedirectingRef.current = true;
      const currentPath =
        typeof window !== 'undefined'
          ? `${window.location.pathname}${window.location.search}`
          : '';
      const redirectQuery = currentPath.startsWith('/')
        ? `&redirect=${encodeURIComponent(currentPath)}`
        : '';
      router.replace(`/login?reason=session_expired${redirectQuery}`);
    };

    const sendUserActivityHeartbeat = async () => {
      if (document.visibilityState !== 'visible' || isRedirectingRef.current) {
        return;
      }
      const now = Date.now();
      if (now - lastHeartbeatSentRef.current < CLIENT_TOUCH_THROTTLE_MS) {
        return;
      }
      lastHeartbeatSentRef.current = now;

      try {
        const res = await fetch('/api/auth/activity', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'x-activity-intent': 'user-interaction',
          },
        });
        if (res.status === 401) {
          redirectToExpiredLogin();
        }
      } catch {
        // Transient network hiccup; server remains authoritative on next action
      }
    };

    const onUserInteraction = () => {
      if (document.visibilityState !== 'visible') return;
      lastUserActivityRef.current = Date.now();
      void sendUserActivityHeartbeat();
    };

    const passiveExpiryCheck = async () => {
      if (isRedirectingRef.current) return;
      if (Date.now() - lastUserActivityRef.current < idleLimitMs) {
        return;
      }
      try {
        const res = await fetch('/api/auth/get-session', {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: {
            'x-session-passive': '1',
          },
        });
        if (!res.ok) {
          redirectToExpiredLogin();
          return;
        }
        const data = await res.json().catch(() => null);
        if (!data?.session) {
          redirectToExpiredLogin();
        }
      } catch {
        // Ignore transient offline errors
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void passiveExpiryCheck();
      }
    };

    window.addEventListener('pointerdown', onUserInteraction, { passive: true });
    window.addEventListener('keydown', onUserInteraction, { passive: true });
    window.addEventListener('click', onUserInteraction, { passive: true });
    document.addEventListener('visibilitychange', onVisibilityChange);

    const watchdog = window.setInterval(() => {
      void passiveExpiryCheck();
    }, WATCHDOG_POLL_INTERVAL_MS);

    return () => {
      window.removeEventListener('pointerdown', onUserInteraction);
      window.removeEventListener('keydown', onUserInteraction);
      window.removeEventListener('click', onUserInteraction);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.clearInterval(watchdog);
    };
  }, [idleLimitMs, router]);

  return null;
}
