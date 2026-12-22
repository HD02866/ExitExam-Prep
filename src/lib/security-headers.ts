/**
 * Edge-safe Content Security Policy and HTTP security header builders.
 *
 * HSTS and `upgrade-insecure-requests` are emitted ONLY when HTTPS is
 * actually configured/active so HTTP LAN testing is not broken.
 */

export function generateCspNonce(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function buildContentSecurityPolicy(options: {
  nonce?: string;
  isHttps: boolean;
}): string {
  const scriptSrc = options.nonce
    ? `script-src 'self' 'nonce-${options.nonce}'`
    : "script-src 'self'";

  const directives = [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "frame-src 'none'",
    "form-action 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self'",
  ];

  if (options.isHttps) {
    directives.push('upgrade-insecure-requests');
  }

  return directives.join('; ');
}

export function getSecurityHeadersRecord(options: {
  nonce?: string;
  isHttps: boolean;
  includeCsp?: boolean;
}): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'X-DNS-Prefetch-Control': 'off',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
  };

  if (options.includeCsp !== false) {
    headers['Content-Security-Policy'] = buildContentSecurityPolicy({
      nonce: options.nonce,
      isHttps: options.isHttps,
    });
  }

  if (options.isHttps) {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  }

  return headers;
}
