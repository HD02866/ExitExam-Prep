import { NextResponse, type NextRequest } from 'next/server';

const SESSION_COOKIE_NAMES = [
  '__Secure-exitexam.session_token',
  'exitexam.session_token',
  '__Secure-exitexam-session_token',
  'exitexam-session_token',
] as const;

export async function middleware(request: NextRequest) {
  const path = request.nextUrl.pathname;

  // Never intercept Better Auth API routes
  if (path.startsWith('/api/auth')) {
    return NextResponse.next();
  }

  const isProtectedRoute =
    path.startsWith('/admin') ||
    path.startsWith('/instructor') ||
    path.startsWith('/student');

  if (!isProtectedRoute) {
    return NextResponse.next();
  }

  // Lightweight Edge-compatible Better Auth session cookie check without pulling
  // better-auth/cookies (which imports jose DEFLATE helpers for JWE cache).
  // Authoritative DB session verification, account_status, and role checks
  // are enforced in Node.js server layouts and server actions.
  const sessionCookie = SESSION_COOKIE_NAMES.map(
    (cookieName) => request.cookies.get(cookieName)?.value
  ).find((v): v is string => Boolean(v));

  if (!sessionCookie) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    url.searchParams.set('redirect', path);
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    /*
     * Match all request paths except for:
     * - _next/static (static files)
     * - _next/image (image optimization files)
     * - favicon.ico (favicon file)
     * - public files (images, svg, etc.)
     */
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
