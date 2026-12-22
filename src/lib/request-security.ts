/**
 * Edge-safe request origin, HTTPS detection, and trusted proxy utilities.
 *
 * Forwarding headers (`x-real-ip`, `x-forwarded-for`, `x-forwarded-proto`) are
 * strictly ignored unless `AUTH_TRUST_PROXY === 'true'`.
 */

export function isTrustProxyEnabled(): boolean {
  return process.env.AUTH_TRUST_PROXY === 'true';
}

export function getTrustedClientIp(hdrs: Headers): string | null {
  if (!isTrustProxyEnabled()) {
    return null;
  }

  const xRealIp = hdrs.get('x-real-ip')?.trim();
  if (xRealIp) {
    return xRealIp.slice(0, 64);
  }

  const xff = hdrs.get('x-forwarded-for');
  if (xff) {
    const hops = xff
      .split(',')
      .map((h) => h.trim())
      .filter(Boolean);
    const rightmost = hops.at(-1);
    return rightmost ? rightmost.slice(0, 64) : null;
  }

  return null;
}

export function isConfiguredHttpsOrigin(): boolean {
  const candidates = [
    process.env.BETTER_AUTH_URL,
    process.env.NEXT_PUBLIC_APP_URL,
  ];
  return candidates.some((url) => typeof url === 'string' && url.trim().startsWith('https://'));
}

export function isHttpsRequest(hdrs?: Headers | null, requestUrl?: string): boolean {
  if (isConfiguredHttpsOrigin()) {
    return true;
  }
  if (requestUrl && requestUrl.startsWith('https://')) {
    return true;
  }
  if (hdrs && isTrustProxyEnabled()) {
    const proto = hdrs.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
    if (proto === 'https') {
      return true;
    }
  }
  return false;
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  } catch {
    return false;
  }
}

export function getAllowedOrigins(requestOrigin?: string): Set<string> {
  const origins = new Set<string>();
  const configuredPrimary = [
    process.env.BETTER_AUTH_URL,
    process.env.NEXT_PUBLIC_APP_URL,
    ...(process.env.BETTER_AUTH_TRUSTED_ORIGINS || '')
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean),
  ].filter((v): v is string => Boolean(v));

  const allowLoopbackFallback = !isConfiguredHttpsOrigin();
  const safeRequestOrigin =
    requestOrigin && (configuredPrimary.length === 0 || isLoopbackOrigin(requestOrigin))
      ? requestOrigin
      : undefined;

  const candidates = [
    safeRequestOrigin,
    ...configuredPrimary,
    ...(allowLoopbackFallback ? ['http://localhost:3000', 'http://127.0.0.1:3000'] : []),
  ];

  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const parsed = new URL(candidate);
      origins.add(parsed.origin);
    } catch {
      // Ignore malformed env entries
    }
  }

  return origins;
}

export function isAllowedMutatingRequestOrigin(
  hdrs: Headers,
  requestOrigin?: string,
  options?: { requireOriginOrReferer?: boolean }
): { allowed: boolean; reason?: string } {
  const secFetchSite = hdrs.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    return { allowed: false, reason: 'Cross-site request rejected.' };
  }

  const allowedOrigins = getAllowedOrigins(requestOrigin);
  const expectedHost =
    (isTrustProxyEnabled() ? hdrs.get('x-forwarded-host')?.split(',')[0]?.trim() : null) ||
    hdrs.get('host')?.trim() ||
    null;

  const rawOrigin = hdrs.get('origin')?.trim();
  if (rawOrigin) {
    if (rawOrigin === 'null') {
      return { allowed: false, reason: 'Null origin rejected.' };
    }
    try {
      const parsed = new URL(rawOrigin);
      if (!allowedOrigins.has(parsed.origin)) {
        return { allowed: false, reason: 'Untrusted request origin.' };
      }
      if (expectedHost && parsed.host.toLowerCase() !== expectedHost.toLowerCase()) {
        return { allowed: false, reason: 'Request origin/host mismatch.' };
      }
      return { allowed: true };
    } catch {
      return { allowed: false, reason: 'Malformed request origin.' };
    }
  }

  const rawReferer = hdrs.get('referer')?.trim();
  if (rawReferer) {
    try {
      const parsed = new URL(rawReferer);
      if (!allowedOrigins.has(parsed.origin)) {
        return { allowed: false, reason: 'Untrusted request referer.' };
      }
      if (expectedHost && parsed.host.toLowerCase() !== expectedHost.toLowerCase()) {
        return { allowed: false, reason: 'Request referer/host mismatch.' };
      }
      return { allowed: true };
    } catch {
      return { allowed: false, reason: 'Malformed request referer.' };
    }
  }

  if (options?.requireOriginOrReferer) {
    return { allowed: false, reason: 'Origin or Referer header required.' };
  }

  return { allowed: true };
}
