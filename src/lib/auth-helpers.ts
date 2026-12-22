import * as React from 'react';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { eq } from 'drizzle-orm';
import { auth } from '@/lib/auth';
import { mysqlDb } from '@/db/mysql';
import { user as authUserTable } from '@/db/schema/mysql/auth';
import { profiles } from '@/db/schema/mysql/academic';
import {
  isPassiveOrPrefetchRequest,
  SESSION_COOKIE_NAMES,
  validateAndMaybeTouchSession,
} from '@/lib/session-security';
import type { Profile, UserRole } from '@/types/database.types';

function mapProfileRow(row: typeof profiles.$inferSelect): Profile {
  return {
    id: row.id,
    full_name: row.fullName,
    email: row.email,
    role: row.role,
    department_id: row.departmentId ?? null,
    account_status: row.accountStatus,
    created_at: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
    updated_at: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
  };
}

const requestCache: typeof React.cache =
  typeof React.cache === 'function' ? React.cache : ((fn) => fn) as typeof React.cache;

const getRawBetterAuthSession = requestCache(async () => {
  const sessionData = await auth.api.getSession({
    headers: await headers(),
  });
  return sessionData ?? null;
});

const validateRequestSession = requestCache(async (touchActivity: boolean) => {
  const raw = await getRawBetterAuthSession();
  if (!raw?.session?.id || !raw?.user?.id) {
    return null;
  }

  let effectiveTouch = touchActivity;
  if (effectiveTouch) {
    try {
      const hdrs = await headers();
      if (isPassiveOrPrefetchRequest(hdrs)) {
        effectiveTouch = false;
      }
    } catch {
      effectiveTouch = false;
    }
  }

  const validation = await validateAndMaybeTouchSession({
    sessionId: raw.session.id,
    userId: raw.user.id,
    touchActivity: effectiveTouch,
  });

  if (!validation.valid) {
    return null;
  }

  return {
    ...raw,
    session: {
      ...raw.session,
      expiresAt: validation.expiresAt ?? raw.session.expiresAt,
    },
  };
});

export async function getCurrentSession(options?: { touchActivity?: boolean }) {
  return await validateRequestSession(Boolean(options?.touchActivity));
}

export async function getCurrentUser(options?: { touchActivity?: boolean }) {
  const sessionData = await getCurrentSession(options);
  return sessionData?.user ?? null;
}

const getCachedProfileById = requestCache(async (userId: string): Promise<Profile | null> => {
  const [row] = await mysqlDb
    .select()
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1);

  if (!row) return null;
  return mapProfileRow(row);
});

export async function getCurrentProfile(options?: {
  touchActivity?: boolean;
}): Promise<Profile | null> {
  const user = await getCurrentUser(options);
  if (!user) return null;
  return await getCachedProfileById(user.id);
}

export async function getCurrentUserAuthFlags(userId: string): Promise<{
  emailVerified: boolean;
  mustChangePassword: boolean;
  username: string | null;
} | null> {
  const [row] = await mysqlDb
    .select({
      emailVerified: authUserTable.emailVerified,
      mustChangePassword: authUserTable.mustChangePassword,
      username: authUserTable.username,
    })
    .from(authUserTable)
    .where(eq(authUserTable.id, userId))
    .limit(1);

  if (!row) return null;
  return {
    emailVerified: Boolean(row.emailVerified),
    mustChangePassword: Boolean(row.mustChangePassword),
    username: row.username ?? null,
  };
}

export async function requireAuth(options?: {
  allowPendingPasswordChange?: boolean;
  touchActivity?: boolean;
}): Promise<{
  user: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>;
  profile: Profile;
}> {
  const touchActivity = options?.touchActivity ?? true;
  const user = await getCurrentUser({ touchActivity });
  if (!user) {
    throw new Error('Unauthorized: Authentication required.');
  }

  const profile = await getCachedProfileById(user.id);
  if (!profile) {
    throw new Error('Unauthorized: User profile not found.');
  }

  if (profile.account_status !== 'active') {
    throw new Error(`Forbidden: Account is ${profile.account_status}.`);
  }

  if (!options?.allowPendingPasswordChange) {
    const flags = await getCurrentUserAuthFlags(user.id);
    if (flags?.mustChangePassword) {
      throw new Error(
        'Password change required: You must change your temporary password before continuing.'
      );
    }
  }

  return { user, profile };
}

export async function requireAdmin(): Promise<{
  user: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>;
  profile: Profile;
}> {
  const { user, profile } = await requireAuth();

  if (profile.role !== 'admin') {
    throw new Error('Forbidden: Admin access required.');
  }

  return { user, profile };
}

export async function requireInstructor(): Promise<{
  user: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>;
  profile: Profile;
}> {
  const { user, profile } = await requireAuth();

  if (profile.role !== 'instructor' && profile.role !== 'admin') {
    throw new Error('Forbidden: Instructor access required.');
  }

  return { user, profile };
}

export async function requireStudent(): Promise<{
  user: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>;
  profile: Profile;
}> {
  const { user, profile } = await requireAuth();

  if (profile.role !== 'student' && profile.role !== 'admin') {
    throw new Error('Forbidden: Student access required.');
  }

  return { user, profile };
}

async function hasAnySessionCookieInRequest(): Promise<boolean> {
  try {
    const cookieStore = await cookies();
    return SESSION_COOKIE_NAMES.some((name) => Boolean(cookieStore.get(name)?.value));
  } catch {
    return false;
  }
}

/**
 * Shared server-layout authorization guard.
 * Verifies live Better Auth session, role-specific inactivity timeout,
 * active profile status, and allowed roles.
 */
export async function requireLayoutProfile(
  allowedRoles: UserRole[],
  currentPath: string
): Promise<Profile> {
  const profile = await getCurrentProfile({ touchActivity: true });
  if (!profile) {
    const hadCookie = await hasAnySessionCookieInRequest();
    const reasonParam = hadCookie ? '&reason=session_expired' : '';
    redirect(`/login?redirect=${encodeURIComponent(currentPath)}${reasonParam}`);
  }

  if (profile.account_status !== 'active') {
    redirect(
      `/login?error=${encodeURIComponent(
        `Your account status is "${profile.account_status}". Please contact an administrator.`
      )}`
    );
  }

  if (!allowedRoles.includes(profile.role)) {
    redirect(`/${profile.role}`);
  }

  const flags = await getCurrentUserAuthFlags(profile.id);
  if (flags?.mustChangePassword && currentPath !== '/change-password') {
    redirect('/change-password?required=1');
  }

  return profile;
}
