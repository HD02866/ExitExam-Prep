import { NextResponse, type NextRequest } from 'next/server';
import { getCurrentSession } from '@/lib/auth-helpers';
import { isAllowedMutatingRequestOrigin, isHttpsRequest } from '@/lib/request-security';
import {
  getInactivityTimeoutMs,
  SESSION_COOKIE_NAMES,
} from '@/lib/session-security';
import { mysqlDb } from '@/db/mysql';
import { profiles } from '@/db/schema/mysql/academic';
import { eq } from 'drizzle-orm';

export const runtime = 'nodejs';

function clearAuthCookiesOnResponse(res: NextResponse, isHttps: boolean) {
  for (const name of SESSION_COOKIE_NAMES) {
    res.cookies.set(name, '', {
      path: '/',
      maxAge: 0,
      httpOnly: true,
      sameSite: 'lax',
      secure: isHttps && name.startsWith('__Secure-'),
    });
  }
}

/**
 * Explicit authenticated user-activity heartbeat.
 * Only POST requests with `x-activity-intent: user-interaction` and valid same-origin
 * headers can refresh the server-side inactivity deadline.
 */
export async function POST(request: NextRequest) {
  const isHttps = isHttpsRequest(request.headers, request.url);
  const originCheck = isAllowedMutatingRequestOrigin(
    request.headers,
    request.nextUrl.origin,
    { requireOriginOrReferer: true }
  );

  if (!originCheck.allowed) {
    return NextResponse.json(
      { authenticated: false, error: originCheck.reason || 'Forbidden' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const intent = request.headers.get('x-activity-intent')?.trim();
  if (intent !== 'user-interaction') {
    return NextResponse.json(
      { authenticated: false, error: 'Explicit user interaction intent is required.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const sessionData = await getCurrentSession({ touchActivity: true });
  if (!sessionData?.session?.id || !sessionData?.user?.id) {
    const res = NextResponse.json(
      { authenticated: false, reason: 'session_expired' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
    clearAuthCookiesOnResponse(res, isHttps);
    return res;
  }

  const [profile] = await mysqlDb
    .select({ role: profiles.role, accountStatus: profiles.accountStatus })
    .from(profiles)
    .where(eq(profiles.id, sessionData.user.id))
    .limit(1);

  if (!profile || profile.accountStatus !== 'active') {
    const res = NextResponse.json(
      { authenticated: false, reason: 'inactive_account' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
    clearAuthCookiesOnResponse(res, isHttps);
    return res;
  }

  const idleTimeoutMs = getInactivityTimeoutMs(profile.role);
  const expiresAtIso =
    sessionData.session.expiresAt instanceof Date
      ? sessionData.session.expiresAt.toISOString()
      : new Date(sessionData.session.expiresAt).toISOString();

  return NextResponse.json(
    {
      authenticated: true,
      role: profile.role,
      idleTimeoutMs,
      expiresAtIso,
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
