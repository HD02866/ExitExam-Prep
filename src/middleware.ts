import { NextResponse, type NextRequest } from 'next/server';
import {
  isAllowedMutatingRequestOrigin,
  isHttpsRequest,
} from '@/lib/request-security';
import {
  buildContentSecurityPolicy,
  generateCspNonce,
  getSecurityHeadersRecord,
} from '@/lib/security-headers';

const SESSION_COOKIE_NAMES = [
  '__Secure-exitexam.session_token',
  'exitexam.session_token',
  '__Secure-exitexam-session_token',
  'exitexam-session_token',
] as const;

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const MAX_AUTH_BODY_BYTES = 64 * 1024; // 64 KB
const MAX_GENERAL_BODY_BYTES = 1024 * 1024; // 1 MB

function applyHeaders(
  response: NextResponse,
  securityHeaders: Record<string, string>,
  isApiRoute: boolean
): NextResponse {
  for (const [key, value] of Object.entries(securityHeaders)) {
    response.headers.set(key, value);
  }
  if (isApiRoute) {
    response.headers.set('Vary', 'Origin');
  }
  return response;
}

export async function middleware(request: NextRequest) {
  const path = request.nextUrl.pathname;
  const method = request.method.toUpperCase();
  const isApiRoute = path.startsWith('/api/');
  const isAuthApiRoute = path.startsWith('/api/auth');
  const isHttps = isHttpsRequest(request.headers, request.url);
  const nonce = generateCspNonce();
  const securityHeaders = getSecurityHeadersRecord({
    nonce,
    isHttps,
    includeCsp: true,
  });

  if (MUTATING_METHODS.has(method)) {
    const rawContentLength = request.headers.get('content-length');
    if (rawContentLength) {
      const contentLength = Number.parseInt(rawContentLength, 10);
      const maxAllowed = isAuthApiRoute ? MAX_AUTH_BODY_BYTES : MAX_GENERAL_BODY_BYTES;
      if (Number.isFinite(contentLength) && contentLength > maxAllowed) {
        return applyHeaders(
          NextResponse.json(
            { error: 'Request payload exceeds allowed size limit.' },
            { status: 413 }
          ),
          securityHeaders,
          isApiRoute
        );
      }
    }

    const originCheck = isAllowedMutatingRequestOrigin(
      request.headers,
      request.nextUrl.origin
    );
    if (!originCheck.allowed) {
      return applyHeaders(
        NextResponse.json(
          { error: originCheck.reason || 'Cross-origin request rejected.' },
          { status: 403 }
        ),
        securityHeaders,
        isApiRoute
      );
    }
  }

  // Never intercept Better Auth API logic beyond origin, payload-size, and security headers
  if (isAuthApiRoute) {
    return applyHeaders(NextResponse.next(), securityHeaders, true);
  }

  const isProtectedRoute =
    path.startsWith('/admin') ||
    path.startsWith('/instructor') ||
    path.startsWith('/student');

  if (isProtectedRoute) {
    // Lightweight Edge-compatible Better Auth session cookie check.
    // Authoritative DB session verification, inactivity timeouts, account_status,
    // and role checks are enforced in Node.js server layouts and server actions.
    const sessionCookie = SESSION_COOKIE_NAMES.map(
      (cookieName) => request.cookies.get(cookieName)?.value
    ).find((v): v is string => Boolean(v));

    if (!sessionCookie) {
      const url = request.nextUrl.clone();
      url.pathname = '/login';
      url.searchParams.set('redirect', path);
      return applyHeaders(NextResponse.redirect(url), securityHeaders, false);
    }
  }

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set(
    'content-security-policy',
    buildContentSecurityPolicy({ nonce, isHttps })
  );

  const response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });

  return applyHeaders(response, securityHeaders, isApiRoute);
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
