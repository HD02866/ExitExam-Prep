'use server';

import { randomUUID } from 'node:crypto';
import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { and, count, desc, eq, gte } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import {
  contactSubmissions,
  type ContactSubmissionStatus,
} from '@/db/schema/mysql/contact';
import { logAdminActivity } from '@/lib/activity-logger';
import { requireAdmin } from '@/lib/auth-helpers';
import { EMAIL_REGEX, normalizeEmail } from '@/lib/auth-challenges';
import { getDatabaseErrorMessage } from '@/lib/db/errors';
import { sanitizeMessageBody, sanitizeSingleLine } from '@/lib/db/messages';
import { nowServerSecond } from '@/lib/db/student-exams';

const CONTACT_WINDOW_MS = 15 * 60 * 1000;
const CONTACT_MAX_PER_EMAIL = 5;
const CONTACT_MAX_PER_IP = 5;
const CONTACT_MAX_UNATTRIBUTED = 30;
const CONTACT_RATE_STORE_MAX_KEYS = 2000;
const MAX_CONTACT_NAME_LENGTH = 120;
const MAX_CONTACT_EMAIL_LENGTH = 254;
const MAX_CONTACT_SUBJECT_LENGTH = 160;
const MAX_CONTACT_MESSAGE_LENGTH = 2000;

const VALID_STATUSES = new Set<ContactSubmissionStatus>([
  'new',
  'in_review',
  'resolved',
  'archived',
]);

const contactRateBuckets = new Map<string, number[]>();

function pruneContactRateBuckets(now: number) {
  if (contactRateBuckets.size <= CONTACT_RATE_STORE_MAX_KEYS) return;
  for (const [key, timestamps] of contactRateBuckets.entries()) {
    const active = timestamps.filter((t) => now - t < CONTACT_WINDOW_MS);
    if (active.length === 0) {
      contactRateBuckets.delete(key);
    } else {
      contactRateBuckets.set(key, active);
    }
  }
}

function checkInMemoryRateLimit(keys: Array<{ key: string; limit: number }>): boolean {
  const now = Date.now();
  pruneContactRateBuckets(now);

  for (const { key, limit } of keys) {
    const recent = (contactRateBuckets.get(key) || []).filter(
      (t) => now - t < CONTACT_WINDOW_MS
    );
    if (recent.length >= limit) {
      return false;
    }
  }
  for (const { key } of keys) {
    const recent = (contactRateBuckets.get(key) || []).filter(
      (t) => now - t < CONTACT_WINDOW_MS
    );
    recent.push(now);
    contactRateBuckets.set(key, recent);
  }
  return true;
}

async function getContactClientIp(): Promise<string | null> {
  if (process.env.AUTH_TRUST_PROXY !== 'true') {
    return null;
  }
  try {
    const hdrs = await headers();
    const xRealIp = hdrs.get('x-real-ip')?.trim();
    if (xRealIp) return xRealIp.slice(0, 64);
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
  } catch {
    return null;
  }
}

export interface ContactSubmissionDTO {
  id: string;
  fullName: string;
  email: string;
  subject: string;
  message: string;
  status: ContactSubmissionStatus;
  createdAt: string;
}

export interface ContactActionResult {
  success?: boolean;
  submissionId?: string;
  message?: string;
  error?: string;
}

function toDto(row: typeof contactSubmissions.$inferSelect): ContactSubmissionDTO {
  return {
    id: row.id,
    fullName: row.fullName,
    email: row.email,
    subject: row.subject,
    message: row.message,
    status: row.status,
    createdAt:
      row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
  };
}

/**
 * Public server action for homepage Contact Us submissions.
 * Supports unauthenticated guests and signed-in users equally without modifying
 * internal `conversations` / `conversation_messages` tables or weakening RBAC.
 */
export async function submitPublicContactMessage(
  _prevState: ContactActionResult | null,
  formData: FormData
): Promise<ContactActionResult> {
  try {
    // Silent honeypot spam trap
    const honeypot = formData.get('website')?.toString().trim() || '';
    if (honeypot.length > 0) {
      return {
        success: true,
        message: 'Thank you. Your message has been received by our administrative team.',
      };
    }

    const fullName = sanitizeSingleLine(
      formData.get('fullName')?.toString() || '',
      MAX_CONTACT_NAME_LENGTH
    );
    const email = normalizeEmail(formData.get('email')?.toString() || '').slice(
      0,
      MAX_CONTACT_EMAIL_LENGTH
    );
    const subject = sanitizeSingleLine(
      formData.get('subject')?.toString() || '',
      MAX_CONTACT_SUBJECT_LENGTH
    );
    const messageBody = sanitizeMessageBody(formData.get('message')?.toString() || '');

    if (fullName.length < 2) {
      return { error: 'Please enter your full name (at least 2 characters).' };
    }
    if (!email || !EMAIL_REGEX.test(email)) {
      return { error: 'Please enter a valid email address.' };
    }
    if (subject.length < 3) {
      return { error: 'Please enter a subject (at least 3 characters).' };
    }
    if (messageBody.length < 10) {
      return { error: 'Please enter a message of at least 10 characters.' };
    }
    if (messageBody.length > MAX_CONTACT_MESSAGE_LENGTH) {
      return {
        error: `Message content cannot exceed ${MAX_CONTACT_MESSAGE_LENGTH.toLocaleString()} characters.`,
      };
    }

    const clientIp = await getContactClientIp();
    const rateKeys = [
      { key: `email:${email}`, limit: CONTACT_MAX_PER_EMAIL },
      clientIp
        ? { key: `ip:${clientIp}`, limit: CONTACT_MAX_PER_IP }
        : { key: 'direct:global', limit: CONTACT_MAX_UNATTRIBUTED },
    ];
    if (!checkInMemoryRateLimit(rateKeys)) {
      return {
        error:
          'Too many contact submissions received. Please wait a few minutes before trying again.',
      };
    }

    // Durable DB-backed per-email sliding window check so restarts cannot bypass limits
    const now = nowServerSecond();
    const windowStart = new Date(now.getTime() - CONTACT_WINDOW_MS);
    const [recentEmailRow] = await mysqlDb
      .select({ total: count() })
      .from(contactSubmissions)
      .where(
        and(
          eq(contactSubmissions.email, email),
          gte(contactSubmissions.createdAt, windowStart)
        )
      );

    if (Number(recentEmailRow?.total ?? 0) >= CONTACT_MAX_PER_EMAIL) {
      return {
        error:
          'Too many contact submissions received for this email address. Please wait before trying again.',
      };
    }

    const submissionId = randomUUID();
    await mysqlDb.insert(contactSubmissions).values({
      id: submissionId,
      fullName,
      email,
      subject,
      message: messageBody,
      status: 'new',
      createdAt: now,
    });

    revalidatePath('/admin/contact');
    return {
      success: true,
      submissionId,
      message:
        'Thank you. Your message has been received and saved for our administrative team.',
    };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(
        err,
        'Unable to save your message right now. Please try again shortly.'
      ),
    };
  }
}

/**
 * Admin-only listing of public Contact Us submissions.
 */
export async function listContactSubmissionsAction(
  statusFilter?: ContactSubmissionStatus | 'all'
): Promise<{
  submissions?: ContactSubmissionDTO[];
  error?: string;
}> {
  try {
    await requireAdmin();

    const rows =
      statusFilter && statusFilter !== 'all' && VALID_STATUSES.has(statusFilter)
        ? await mysqlDb
            .select()
            .from(contactSubmissions)
            .where(eq(contactSubmissions.status, statusFilter))
            .orderBy(desc(contactSubmissions.createdAt))
            .limit(500)
        : await mysqlDb
            .select()
            .from(contactSubmissions)
            .orderBy(desc(contactSubmissions.createdAt))
            .limit(500);

    return { submissions: rows.map(toDto) };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Unable to load contact submissions.'
      ),
    };
  }
}

/**
 * Admin-only status update for a Contact Us submission with audit trail.
 */
export async function updateContactSubmissionStatusAction(input: {
  id: string;
  status: ContactSubmissionStatus;
}): Promise<{
  success?: boolean;
  submission?: ContactSubmissionDTO;
  error?: string;
}> {
  try {
    const { profile } = await requireAdmin();
    const id = (input.id || '').trim();
    const nextStatus = input.status;

    if (!id || id.length > 36 || !VALID_STATUSES.has(nextStatus)) {
      return { error: 'Valid submission identifier and status are required.' };
    }

    const [existing] = await mysqlDb
      .select()
      .from(contactSubmissions)
      .where(eq(contactSubmissions.id, id))
      .limit(1);

    if (!existing) {
      return { error: 'Contact submission not found.' };
    }

    await mysqlDb
      .update(contactSubmissions)
      .set({ status: nextStatus })
      .where(eq(contactSubmissions.id, id));

    await logAdminActivity({
      adminId: profile.id,
      adminEmail: profile.email,
      adminName: profile.full_name,
      actionType: 'contact_submission_status_update',
      entityType: 'contact_submission',
      entityId: id,
      details: {
        subject: existing.subject,
        previousStatus: existing.status,
        newStatus: nextStatus,
      },
    });

    revalidatePath('/admin/contact');
    revalidatePath('/admin/activity');
    return {
      success: true,
      submission: toDto({ ...existing, status: nextStatus }),
    };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Unable to update submission status.'
      ),
    };
  }
}

/**
 * Admin-only deletion for a Contact Us submission (e.g., spam cleanup) with audit trail.
 */
export async function deleteContactSubmissionAction(idInput: string): Promise<{
  success?: boolean;
  error?: string;
}> {
  try {
    const { profile } = await requireAdmin();
    const id = (idInput || '').trim();
    if (!id || id.length > 36) {
      return { error: 'Valid submission identifier is required.' };
    }

    const [existing] = await mysqlDb
      .select({
        id: contactSubmissions.id,
        subject: contactSubmissions.subject,
        status: contactSubmissions.status,
      })
      .from(contactSubmissions)
      .where(eq(contactSubmissions.id, id))
      .limit(1);

    if (!existing) {
      return { error: 'Contact submission not found.' };
    }

    await mysqlDb.delete(contactSubmissions).where(eq(contactSubmissions.id, id));

    await logAdminActivity({
      adminId: profile.id,
      adminEmail: profile.email,
      adminName: profile.full_name,
      actionType: 'contact_submission_delete',
      entityType: 'contact_submission',
      entityId: id,
      details: {
        subject: existing.subject,
        previousStatus: existing.status,
      },
    });

    revalidatePath('/admin/contact');
    revalidatePath('/admin/activity');
    return { success: true };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Unable to delete contact submission.'
      ),
    };
  }
}
