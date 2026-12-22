import { and, count, eq, gte, gt, ne } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { profiles } from '@/db/schema/mysql/academic';
import { session } from '@/db/schema/mysql/auth';
import type { AccountStatus, UserRole } from '@/types/database.types';

export const ADMIN_INACTIVITY_TIMEOUT_MS = 15 * 60 * 1000;
export const INSTRUCTOR_INACTIVITY_TIMEOUT_MS = 15 * 60 * 1000;
export const STUDENT_INACTIVITY_TIMEOUT_MS = 30 * 60 * 1000;
export const ABSOLUTE_SESSION_LIFETIME_MS = 12 * 60 * 60 * 1000;
export const ACTIVITY_TOUCH_DEBOUNCE_MS = 5 * 1000;

export const SESSION_COOKIE_NAMES = [
  '__Secure-exitexam.session_token',
  'exitexam.session_token',
  '__Secure-exitexam-session_token',
  'exitexam-session_token',
  '__Secure-exitexam.dont_remember',
  'exitexam.dont_remember',
] as const;

export type SessionInvalidationReason =
  | 'missing'
  | 'inactive_account'
  | 'idle_expired'
  | 'absolute_expired'
  | 'expired'
  | 'concurrent_revocation';

export function getInactivityTimeoutMs(role: UserRole): number {
  if (role === 'student') {
    return STUDENT_INACTIVITY_TIMEOUT_MS;
  }
  if (role === 'instructor') {
    return INSTRUCTOR_INACTIVITY_TIMEOUT_MS;
  }
  return ADMIN_INACTIVITY_TIMEOUT_MS;
}

export function isPassiveOrPrefetchRequest(hdrs: Headers): boolean {
  if (hdrs.get('next-router-prefetch') === '1') return true;
  if (hdrs.get('x-middleware-prefetch') === '1') return true;
  if (hdrs.get('x-session-passive') === '1') return true;

  const purpose = hdrs.get('purpose')?.trim().toLowerCase();
  if (purpose === 'prefetch') return true;

  const secPurpose = hdrs.get('sec-purpose')?.trim().toLowerCase();
  if (secPurpose && secPurpose.includes('prefetch')) return true;

  return false;
}

function toTimestampMs(value: Date | string | number): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  return new Date(value).getTime();
}

export function nowWholeSecond(nowMs: number = Date.now()): Date {
  return new Date(Math.floor(nowMs / 1000) * 1000);
}

export function computeNextSessionExpiry(params: {
  role: UserRole;
  createdAt: Date | string;
  nowMs?: number;
}): Date {
  const nowMs = Math.floor((params.nowMs ?? Date.now()) / 1000) * 1000;
  const idleLimitMs = getInactivityTimeoutMs(params.role);
  const createdMs = toTimestampMs(params.createdAt);
  const absoluteCapMs = Number.isFinite(createdMs)
    ? createdMs + ABSOLUTE_SESSION_LIFETIME_MS
    : nowMs + ABSOLUTE_SESSION_LIFETIME_MS;
  return new Date(Math.min(nowMs + idleLimitMs, absoluteCapMs));
}

export function evaluateSessionValidity(input: {
  role: UserRole;
  accountStatus: AccountStatus;
  createdAt: Date | string;
  updatedAt: Date | string;
  expiresAt: Date | string;
  nowMs?: number;
}): {
  valid: boolean;
  reason?: SessionInvalidationReason;
  idleLimitMs: number;
  effectiveExpiresAtMs: number;
} {
  const nowMs = input.nowMs ?? Date.now();
  const idleLimitMs = getInactivityTimeoutMs(input.role);

  if (input.accountStatus !== 'active') {
    return {
      valid: false,
      reason: 'inactive_account',
      idleLimitMs,
      effectiveExpiresAtMs: 0,
    };
  }

  const createdMs = toTimestampMs(input.createdAt);
  const updatedMs = toTimestampMs(input.updatedAt);
  const expiresMs = toTimestampMs(input.expiresAt);

  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    return {
      valid: false,
      reason: 'expired',
      idleLimitMs,
      effectiveExpiresAtMs: 0,
    };
  }

  if (!Number.isFinite(updatedMs) || nowMs - updatedMs >= idleLimitMs) {
    return {
      valid: false,
      reason: 'idle_expired',
      idleLimitMs,
      effectiveExpiresAtMs: 0,
    };
  }

  if (!Number.isFinite(createdMs) || nowMs - createdMs >= ABSOLUTE_SESSION_LIFETIME_MS) {
    return {
      valid: false,
      reason: 'absolute_expired',
      idleLimitMs,
      effectiveExpiresAtMs: 0,
    };
  }

  const effectiveExpiresAtMs = Math.min(
    expiresMs,
    updatedMs + idleLimitMs,
    createdMs + ABSOLUTE_SESSION_LIFETIME_MS
  );

  return {
    valid: true,
    idleLimitMs,
    effectiveExpiresAtMs,
  };
}

export interface SessionValidationResult {
  valid: boolean;
  reason?: SessionInvalidationReason;
  role?: UserRole;
  accountStatus?: AccountStatus;
  idleLimitMs?: number;
  expiresAt?: Date;
}

/**
 * Authoritatively validates a session against MySQL `session` + `profiles`
 * (`role`, `accountStatus`), enforces role-specific inactivity and absolute
 * lifetime limits, deletes expired/unauthorized rows immediately, and atomically
 * refreshes `expiresAt`/`updatedAt` ONLY on qualifying user activity.
 */
export async function validateAndMaybeTouchSession(params: {
  sessionId: string;
  userId: string;
  touchActivity: boolean;
  nowMs?: number;
}): Promise<SessionValidationResult> {
  const nowMs = params.nowMs ?? Date.now();
  const serverNow = nowWholeSecond(nowMs);

  const [row] = await mysqlDb
    .select({
      sessionId: session.id,
      userId: session.userId,
      expiresAt: session.expiresAt,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      role: profiles.role,
      accountStatus: profiles.accountStatus,
    })
    .from(session)
    .leftJoin(profiles, eq(profiles.id, session.userId))
    .where(and(eq(session.id, params.sessionId), eq(session.userId, params.userId)))
    .limit(1);

  if (!row) {
    return { valid: false, reason: 'missing' };
  }

  if (!row.role || !row.accountStatus) {
    await mysqlDb.delete(session).where(eq(session.id, row.sessionId)).catch(() => undefined);
    return { valid: false, reason: 'inactive_account' };
  }

  if (row.accountStatus !== 'active') {
    await mysqlDb.delete(session).where(eq(session.userId, row.userId)).catch(() => undefined);
    return {
      valid: false,
      reason: 'inactive_account',
      role: row.role,
      accountStatus: row.accountStatus,
    };
  }

  const check = evaluateSessionValidity({
    role: row.role,
    accountStatus: row.accountStatus,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    expiresAt: row.expiresAt,
    nowMs: serverNow.getTime(),
  });

  if (!check.valid) {
    await mysqlDb.delete(session).where(eq(session.id, row.sessionId)).catch(() => undefined);
    return {
      valid: false,
      reason: check.reason,
      role: row.role,
      accountStatus: row.accountStatus,
      idleLimitMs: check.idleLimitMs,
    };
  }

  if (!params.touchActivity) {
    return {
      valid: true,
      role: row.role,
      accountStatus: row.accountStatus,
      idleLimitMs: check.idleLimitMs,
      expiresAt: new Date(check.effectiveExpiresAtMs),
    };
  }

  const currentExpiresMs = toTimestampMs(row.expiresAt);
  const currentUpdatedMs = toTimestampMs(row.updatedAt);
  const nextExpiresAt = computeNextSessionExpiry({
    role: row.role,
    createdAt: row.createdAt,
    nowMs: serverNow.getTime(),
  });

  const shouldTouch =
    nextExpiresAt.getTime() - currentExpiresMs >= ACTIVITY_TOUCH_DEBOUNCE_MS ||
    serverNow.getTime() - currentUpdatedMs >= ACTIVITY_TOUCH_DEBOUNCE_MS;

  if (!shouldTouch) {
    return {
      valid: true,
      role: row.role,
      accountStatus: row.accountStatus,
      idleLimitMs: check.idleLimitMs,
      expiresAt: new Date(check.effectiveExpiresAtMs),
    };
  }

  const minUpdatedAt = new Date(serverNow.getTime() - check.idleLimitMs);
  const minCreatedAt = new Date(serverNow.getTime() - ABSOLUTE_SESSION_LIFETIME_MS);

  const [updateResult] = await mysqlDb
    .update(session)
    .set({
      expiresAt: nextExpiresAt,
      updatedAt: serverNow,
    })
    .where(
      and(
        eq(session.id, row.sessionId),
        gt(session.expiresAt, serverNow),
        gt(session.updatedAt, minUpdatedAt),
        gt(session.createdAt, minCreatedAt)
      )
    );

  const affected =
    typeof (updateResult as { affectedRows?: number } | undefined)?.affectedRows === 'number'
      ? (updateResult as { affectedRows: number }).affectedRows
      : 1;

  if (affected === 0) {
    // Re-check row: if another concurrent request deleted or expired it, reject cleanly.
    const [recheck] = await mysqlDb
      .select({
        id: session.id,
        expiresAt: session.expiresAt,
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
      })
      .from(session)
      .where(eq(session.id, row.sessionId))
      .limit(1);

    if (!recheck) {
      return { valid: false, reason: 'concurrent_revocation' };
    }

    const recheckValidity = evaluateSessionValidity({
      role: row.role,
      accountStatus: row.accountStatus,
      createdAt: recheck.createdAt,
      updatedAt: recheck.updatedAt,
      expiresAt: recheck.expiresAt,
      nowMs: serverNow.getTime(),
    });

    if (!recheckValidity.valid) {
      await mysqlDb.delete(session).where(eq(session.id, row.sessionId)).catch(() => undefined);
      return { valid: false, reason: recheckValidity.reason };
    }

    return {
      valid: true,
      role: row.role,
      accountStatus: row.accountStatus,
      idleLimitMs: recheckValidity.idleLimitMs,
      expiresAt: new Date(recheckValidity.effectiveExpiresAtMs),
    };
  }

  return {
    valid: true,
    role: row.role,
    accountStatus: row.accountStatus,
    idleLimitMs: check.idleLimitMs,
    expiresAt: nextExpiresAt,
  };
}

export async function revokeUserSessions(
  userId: string,
  options?: { exceptSessionId?: string }
): Promise<number> {
  const condition = options?.exceptSessionId
    ? and(eq(session.userId, userId), ne(session.id, options.exceptSessionId))
    : eq(session.userId, userId);

  const [{ existingCount }] = await mysqlDb
    .select({ existingCount: count() })
    .from(session)
    .where(condition);

  const total = Number(existingCount ?? 0);
  if (total > 0) {
    await mysqlDb.delete(session).where(condition);
  }
  return total;
}

/**
 * Strips `Max-Age` and `Expires` attributes from non-clearing `session_token`
 * `Set-Cookie` entries so session cookies always remain non-persistent.
 */
export function stripSessionCookiePersistence(setCookieHeader: string): string {
  const isSessionTokenCookie =
    /(?:^|\s)(?:__Secure-|__Host-)?exitexam[.-]session_token=/i.test(setCookieHeader);
  if (!isSessionTokenCookie) {
    return setCookieHeader;
  }

  // Preserve clearing cookies (`Max-Age=0` or empty value)
  if (/\bMax-Age=0\b/i.test(setCookieHeader)) {
    return setCookieHeader;
  }

  return setCookieHeader
    .split(';')
    .map((part) => part.trim())
    .filter((part) => {
      const lower = part.toLowerCase();
      return !lower.startsWith('max-age=') && !lower.startsWith('expires=');
    })
    .join('; ');
}
