import { randomBytes } from 'node:crypto';
import { mysqlDb } from '@/db/mysql';
import { adminActivityLogs } from '@/db/schema/mysql/audit';
import { getDatabaseErrorMessage } from '@/lib/db/errors';
import type { Json } from '@/types/database.types';

let lastAuditMs = 0;
let lastAuditSeq = 0;

/**
 * Generate a monotonic RFC 9562 UUIDv7 string for `admin_activity_logs.id` so
 * rows inserted within the same MySQL TIMESTAMP(0) second maintain strict
 * chronological ordering when sorted by `(created_at DESC, id DESC)`.
 */
export function generateMonotonicAuditId(): string {
  let nowMs = Date.now();
  if (nowMs < lastAuditMs) {
    nowMs = lastAuditMs;
  }

  if (nowMs === lastAuditMs) {
    lastAuditSeq = (lastAuditSeq + 1) & 0x0fff;
    if (lastAuditSeq === 0) {
      nowMs += 1;
    }
  } else {
    lastAuditSeq = randomBytes(2).readUInt16BE(0) & 0x03ff;
  }
  lastAuditMs = nowMs;

  const buf = randomBytes(16);
  const hi = Math.floor(nowMs / 0x100000000);
  const lo = nowMs >>> 0;
  buf[0] = (hi >>> 8) & 0xff;
  buf[1] = hi & 0xff;
  buf[2] = (lo >>> 24) & 0xff;
  buf[3] = (lo >>> 16) & 0xff;
  buf[4] = (lo >>> 8) & 0xff;
  buf[5] = lo & 0xff;
  buf[6] = 0x70 | ((lastAuditSeq >> 8) & 0x0f);
  buf[7] = lastAuditSeq & 0xff;
  buf[8] = (buf[8] & 0x3f) | 0x80;

  const hex = buf.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export interface LogAdminActivityParams {
  adminId: string | null;
  adminEmail: string;
  adminName: string;
  actionType: string;
  entityType:
    | 'user'
    | 'department'
    | 'course'
    | 'instructor_assignment'
    | 'exam'
    | 'question'
    | 'exam_attempt'
    | 'conversation'
    | 'contact_submission';
  entityId?: string | null;
  details?: Record<string, unknown>;
}

// Keys that must NEVER be persisted in activity logs
const FORBIDDEN_DETAIL_KEYS = new Set([
  'password',
  'token',
  'secret',
  'key',
  'service_role_key',
  'accessToken',
  'refreshToken',
  'hash',
  'authorization',
  'apikey',
]);

function sanitizeValue(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;

  if (Array.isArray(value)) {
    return value.map(sanitizeValue);
  }

  const sanitizedObj: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const lowerKey = k.toLowerCase();
    const isSensitive = Array.from(FORBIDDEN_DETAIL_KEYS).some((forbidden) =>
      lowerKey.includes(forbidden)
    );

    if (isSensitive) {
      sanitizedObj[k] = '[REDACTED]';
    } else {
      sanitizedObj[k] = sanitizeValue(v);
    }
  }
  return sanitizedObj;
}

export function sanitizeDetails(details?: Record<string, unknown>): Json {
  if (!details) return {};
  return sanitizeValue(details) as Json;
}

export async function logAdminActivity(params: LogAdminActivityParams): Promise<void> {
  const sanitized = sanitizeDetails(params.details);
  const detailsRecord = (
    sanitized && typeof sanitized === 'object' && !Array.isArray(sanitized) ? sanitized : {}
  ) as Record<string, unknown>;

  try {
    await mysqlDb.insert(adminActivityLogs).values({
      id: generateMonotonicAuditId(),
      adminId: params.adminId,
      adminEmail: params.adminEmail,
      adminName: params.adminName,
      actionType: params.actionType,
      entityType: params.entityType,
      entityId: params.entityId || null,
      details: detailsRecord,
    });
  } catch (err: unknown) {
    const errorMsg = `[AUDIT ERROR] Mandatory audit logging failed: ${getDatabaseErrorMessage(err)} (action: ${params.actionType}, entity: ${params.entityType})`;
    console.error(errorMsg);
    throw new Error(errorMsg);
  }
}
