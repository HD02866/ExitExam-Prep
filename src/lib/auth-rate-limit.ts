/**
 * Process-scoped sliding-window authentication rate limiter for login attempts.
 *
 * Tracks failed credential attempts by normalized identifier, trusted proxy IP,
 * and an unattributed direct-mode burst ceiling. Bounded to prevent unbounded
 * memory growth under identifier spraying.
 */

export const LOGIN_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
export const LOGIN_MAX_FAILURES_PER_IDENTIFIER = 5;
export const LOGIN_MAX_FAILURES_PER_IP = 20;
export const LOGIN_MAX_FAILURES_UNATTRIBUTED = 60;
const MAX_TRACKED_KEYS = 10000;

interface FailureBucket {
  timestamps: number[];
}

declare global {
  // eslint-disable-next-line no-var
  var __exitexamLoginRateBuckets: Map<string, FailureBucket> | undefined;
}

const buckets: Map<string, FailureBucket> =
  global.__exitexamLoginRateBuckets ?? new Map<string, FailureBucket>();
if (!global.__exitexamLoginRateBuckets) {
  global.__exitexamLoginRateBuckets = buckets;
}

function normalizeIdentifierKey(identifier: string): string {
  return identifier.trim().toLowerCase();
}

function pruneWindow(timestamps: number[], nowMs: number): number[] {
  const cutoff = nowMs - LOGIN_RATE_LIMIT_WINDOW_MS;
  return timestamps.filter((ts) => ts > cutoff);
}

function cleanupBuckets(nowMs: number) {
  if (buckets.size <= MAX_TRACKED_KEYS) return;
  for (const [key, bucket] of buckets.entries()) {
    const active = pruneWindow(bucket.timestamps, nowMs);
    if (active.length === 0) {
      buckets.delete(key);
    } else {
      bucket.timestamps = active;
    }
  }
  while (buckets.size > MAX_TRACKED_KEYS) {
    const oldestKey = buckets.keys().next().value;
    if (!oldestKey) break;
    buckets.delete(oldestKey);
  }
}

function buildRateKeys(params: {
  identifier?: string | null;
  ipAddress?: string | null;
}): Array<{ key: string; limit: number }> {
  const keys: Array<{ key: string; limit: number }> = [];
  const normId = params.identifier ? normalizeIdentifierKey(params.identifier) : '';
  if (normId) {
    keys.push({ key: `id:${normId}`, limit: LOGIN_MAX_FAILURES_PER_IDENTIFIER });
  }
  if (params.ipAddress) {
    keys.push({ key: `ip:${params.ipAddress}`, limit: LOGIN_MAX_FAILURES_PER_IP });
  } else {
    keys.push({ key: 'direct:global', limit: LOGIN_MAX_FAILURES_UNATTRIBUTED });
  }
  return keys;
}

export function checkLoginRateLimit(params: {
  identifier?: string | null;
  ipAddress?: string | null;
  nowMs?: number;
}): { allowed: boolean; retryAfterSeconds?: number; error?: string } {
  const nowMs = params.nowMs ?? Date.now();
  cleanupBuckets(nowMs);

  const keys = buildRateKeys(params);
  for (const { key, limit } of keys) {
    const bucket = buckets.get(key);
    if (!bucket) continue;
    const active = pruneWindow(bucket.timestamps, nowMs);
    if (active.length === 0) {
      buckets.delete(key);
      continue;
    }
    bucket.timestamps = active;
    if (active.length >= limit) {
      const oldestActive = active[0];
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldestActive + LOGIN_RATE_LIMIT_WINDOW_MS - nowMs) / 1000)
      );
      return {
        allowed: false,
        retryAfterSeconds,
        error:
          'Too many failed sign-in attempts. Please wait a few minutes before trying again.',
      };
    }
  }

  return { allowed: true };
}

export function recordFailedLoginAttempt(params: {
  identifier?: string | null;
  ipAddress?: string | null;
  nowMs?: number;
}): void {
  const nowMs = params.nowMs ?? Date.now();
  cleanupBuckets(nowMs);

  for (const { key } of buildRateKeys(params)) {
    const existing = buckets.get(key);
    const active = existing ? pruneWindow(existing.timestamps, nowMs) : [];
    active.push(nowMs);
    buckets.set(key, { timestamps: active });
  }
}

export function clearFailedLoginAttempts(params: {
  identifier?: string | null;
}): void {
  const normId = params.identifier ? normalizeIdentifierKey(params.identifier) : '';
  if (!normId) return;
  buckets.delete(`id:${normId}`);
}

export function resetAllLoginRateLimitsForTesting(): void {
  buckets.clear();
}
