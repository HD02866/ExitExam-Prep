import { createHmac, randomUUID } from 'node:crypto';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  or,
} from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import {
  departments,
  instructorDepartments,
  profiles,
} from '@/db/schema/mysql/academic';
import { adminActivityLogs } from '@/db/schema/mysql/audit';
import { exams } from '@/db/schema/mysql/exams';
import {
  conversationMessages,
  conversationReads,
  conversations,
} from '@/db/schema/mysql/messages';
import { logAdminActivity } from '@/lib/activity-logger';
import { getInstructorAssignedDepartments } from '@/lib/db/exams';
import { nowServerSecond } from '@/lib/db/student-exams';
import type {
  ConversationCategory,
  ConversationRecipientType,
  ConversationStatus,
  Profile,
  UserRole,
} from '@/types/database.types';

export const MAX_MESSAGE_SUBJECT_LENGTH = 200;
export const MAX_MESSAGE_BODY_LENGTH = 2000;
export const MESSAGES_PER_MINUTE_LIMIT = 10;

export interface MessagingExamOption {
  id: string;
  title: string;
  departmentId: string;
  departmentCode: string;
}

export interface MessagingStaffOption {
  id: string;
  fullName: string;
  role: 'admin' | 'instructor';
  departmentIds: string[];
}

export interface ConversationMessageDTO {
  id: string;
  senderName: string;
  senderRole: UserRole;
  isOwnMessage: boolean;
  body: string;
  createdAt: string;
}

export interface ConversationSummaryDTO {
  id: string;
  subject: string;
  category: ConversationCategory;
  status: ConversationStatus;
  recipientType: ConversationRecipientType;
  participantSummary: string;
  departmentName: string | null;
  departmentCode: string | null;
  examId: string | null;
  examTitle: string | null;
  assignedInstructorName: string | null;
  assignedAdminName: string | null;
  lastMessagePreview: string;
  lastMessageAt: string;
  isUnread: boolean;
  hasStaffReply: boolean;
  closedAt: string | null;
}

export interface ConversationDetailDTO extends ConversationSummaryDTO {
  departmentId: string | null;
  assignedInstructorId: string | null;
  assignedAdminId: string | null;
  messages: ConversationMessageDTO[];
}

export interface CommunicationAuditItemDTO {
  id: string;
  adminName: string;
  actionType: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface MessagingWorkspaceData {
  unreadCount: number;
  conversations: ConversationSummaryDTO[];
  examOptions: MessagingExamOption[];
  instructorOptions: MessagingStaffOption[];
  adminOptions: MessagingStaffOption[];
  auditLogs: CommunicationAuditItemDTO[];
}

function toIso(v: Date | string | null | undefined): string {
  if (!v) return new Date().toISOString();
  return v instanceof Date ? v.toISOString() : String(v);
}

export function makeStudentInstructorRef(studentId: string, instructorId: string): string {
  const secret = process.env.BETTER_AUTH_SECRET?.trim();
  if (!secret || secret.length < 32) {
    throw new Error('BETTER_AUTH_SECRET is missing or too short.');
  }
  const digest = createHmac('sha256', secret)
    .update(`student:${studentId}:inst:${instructorId}`)
    .digest('hex')
    .slice(0, 24);
  return `instref_${digest}`;
}

export async function resolveStudentInstructorTarget(
  studentId: string,
  departmentId: string,
  candidateRefOrId: string
): Promise<string | null> {
  const assignments = await mysqlDb
    .select({ instructorId: instructorDepartments.instructorId })
    .from(instructorDepartments)
    .where(eq(instructorDepartments.departmentId, departmentId));

  if (assignments.length === 0) return null;
  const instIds = Array.from(new Set(assignments.map((a) => a.instructorId)));
  const activeRows = await mysqlDb
    .select({ id: profiles.id })
    .from(profiles)
    .where(
      and(
        inArray(profiles.id, instIds),
        eq(profiles.role, 'instructor'),
        eq(profiles.accountStatus, 'active')
      )
    );

  for (const row of activeRows) {
    if (
      row.id === candidateRefOrId ||
      makeStudentInstructorRef(studentId, row.id) === candidateRefOrId
    ) {
      return row.id;
    }
  }
  return null;
}

export function sanitizeSingleLine(input: string, maxLen: number): string {
  return input
    .replace(/\0/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function sanitizeMessageBody(input: string): string {
  return input
    .replace(/\0/g, '')
    .replace(/\r\n/g, '\n')
    .trim();
}

export async function canAccessConversation(
  profile: Profile,
  conv: typeof conversations.$inferSelect,
  instructorDeptIds?: string[]
): Promise<boolean> {
  if (profile.role === 'student') {
    return conv.studentId === profile.id || conv.creatorId === profile.id;
  }

  if (profile.role === 'instructor') {
    if (conv.creatorId === profile.id) {
      return true;
    }
    if (conv.recipientType !== 'instructor' || !conv.departmentId) {
      return false;
    }
    const allowedDepts =
      instructorDeptIds ??
      (await getInstructorAssignedDepartments(profile.id)).map((d) => d.id);
    if (!allowedDepts.includes(conv.departmentId)) {
      return false;
    }
    if (conv.assignedInstructorId && conv.assignedInstructorId !== profile.id) {
      return false;
    }
    return true;
  }

  if (profile.role === 'admin') {
    // Role-authorized scope: direct admin support threads, technical/account support, or explicitly assigned threads
    return (
      conv.recipientType === 'admin' ||
      conv.assignedAdminId !== null ||
      conv.category === 'technical_support' ||
      conv.category === 'account'
    );
  }

  return false;
}

async function fetchEligibleExamsForUser(
  profile: Profile,
  assignedDeptIds: string[]
): Promise<MessagingExamOption[]> {
  if (profile.role === 'student') {
    if (!profile.department_id) return [];
    const [dept] = await mysqlDb
      .select({ id: departments.id, code: departments.code, isActive: departments.isActive })
      .from(departments)
      .where(eq(departments.id, profile.department_id))
      .limit(1);
    if (!dept || !dept.isActive) return [];

    const rows = await mysqlDb
      .select({
        id: exams.id,
        title: exams.title,
        departmentId: exams.departmentId,
      })
      .from(exams)
      .where(
        and(
          eq(exams.departmentId, profile.department_id),
          eq(exams.status, 'published')
        )
      )
      .orderBy(desc(exams.createdAt));

    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      departmentId: r.departmentId,
      departmentCode: dept.code,
    }));
  }

  if (profile.role === 'instructor') {
    if (assignedDeptIds.length === 0) return [];
    const [deptRows, examRows] = await Promise.all([
      mysqlDb
        .select({ id: departments.id, code: departments.code })
        .from(departments)
        .where(inArray(departments.id, assignedDeptIds)),
      mysqlDb
        .select({ id: exams.id, title: exams.title, departmentId: exams.departmentId })
        .from(exams)
        .where(inArray(exams.departmentId, assignedDeptIds))
        .orderBy(desc(exams.createdAt)),
    ]);
    const deptCodeMap = new Map(deptRows.map((d) => [d.id, d.code]));
    return examRows.map((r) => ({
      id: r.id,
      title: r.title,
      departmentId: r.departmentId,
      departmentCode: deptCodeMap.get(r.departmentId) ?? 'DEPT',
    }));
  }

  return [];
}

async function fetchActiveInstructorsForDepartments(
  deptIds: string[]
): Promise<MessagingStaffOption[]> {
  if (deptIds.length === 0) return [];

  const assignments = await mysqlDb
    .select({
      instructorId: instructorDepartments.instructorId,
      departmentId: instructorDepartments.departmentId,
    })
    .from(instructorDepartments)
    .where(inArray(instructorDepartments.departmentId, deptIds));

  if (assignments.length === 0) return [];

  const instIds = Array.from(new Set(assignments.map((a) => a.instructorId)));
  const staffRows = await mysqlDb
    .select({
      id: profiles.id,
      fullName: profiles.fullName,
      role: profiles.role,
      accountStatus: profiles.accountStatus,
    })
    .from(profiles)
    .where(
      and(
        inArray(profiles.id, instIds),
        eq(profiles.role, 'instructor'),
        eq(profiles.accountStatus, 'active')
      )
    )
    .orderBy(asc(profiles.fullName));

  const deptsByInst = new Map<string, string[]>();
  for (const a of assignments) {
    const list = deptsByInst.get(a.instructorId) ?? [];
    list.push(a.departmentId);
    deptsByInst.set(a.instructorId, list);
  }

  return staffRows.map((s) => ({
    id: s.id,
    fullName: s.fullName,
    role: 'instructor',
    departmentIds: deptsByInst.get(s.id) ?? [],
  }));
}

async function hydrateConversationSummaries(
  profile: Profile,
  rows: Array<typeof conversations.$inferSelect>
): Promise<ConversationSummaryDTO[]> {
  if (rows.length === 0) return [];

  const convIds = rows.map((r) => r.id);
  const deptIds = Array.from(
    new Set(rows.map((r) => r.departmentId).filter((v): v is string => Boolean(v)))
  );
  const examIds = Array.from(
    new Set(rows.map((r) => r.examId).filter((v): v is string => Boolean(v)))
  );
  const profileIds = Array.from(
    new Set(
      rows
        .flatMap((r) => [
          r.creatorId,
          r.studentId,
          r.assignedInstructorId,
          r.assignedAdminId,
        ])
        .filter((v): v is string => Boolean(v))
    )
  );

  const [deptRows, examRows, profileRows, readRows, staffReplyRows] = await Promise.all([
    deptIds.length > 0
      ? mysqlDb
          .select({ id: departments.id, code: departments.code, name: departments.name })
          .from(departments)
          .where(inArray(departments.id, deptIds))
      : Promise.resolve([]),
    examIds.length > 0
      ? mysqlDb
          .select({ id: exams.id, title: exams.title })
          .from(exams)
          .where(inArray(exams.id, examIds))
      : Promise.resolve([]),
    profileIds.length > 0
      ? mysqlDb
          .select({ id: profiles.id, fullName: profiles.fullName, role: profiles.role })
          .from(profiles)
          .where(inArray(profiles.id, profileIds))
      : Promise.resolve([]),
    mysqlDb
      .select({
        conversationId: conversationReads.conversationId,
        lastReadMessageId: conversationReads.lastReadMessageId,
      })
      .from(conversationReads)
      .where(
        and(
          inArray(conversationReads.conversationId, convIds),
          eq(conversationReads.userId, profile.id)
        )
      ),
    mysqlDb
      .select({
        conversationId: conversationMessages.conversationId,
        senderRole: conversationMessages.senderRole,
      })
      .from(conversationMessages)
      .where(inArray(conversationMessages.conversationId, convIds)),
  ]);

  const deptMap = new Map(deptRows.map((d) => [d.id, d]));
  const examMap = new Map(examRows.map((e) => [e.id, e]));
  const profileMap = new Map(profileRows.map((p) => [p.id, p]));
  const readMap = new Map(readRows.map((r) => [r.conversationId, r.lastReadMessageId]));

  const staffRepliedSet = new Set<string>();
  for (const m of staffReplyRows) {
    if (m.senderRole === 'admin' || m.senderRole === 'instructor') {
      staffRepliedSet.add(m.conversationId);
    }
  }

  return rows.map((c) => {
    const dept = c.departmentId ? deptMap.get(c.departmentId) : undefined;
    const exam = c.examId ? examMap.get(c.examId) : undefined;
    const student = c.studentId ? profileMap.get(c.studentId) : undefined;
    const creator = profileMap.get(c.creatorId);
    const assignedInst = c.assignedInstructorId
      ? profileMap.get(c.assignedInstructorId)
      : undefined;
    const assignedAdmin = c.assignedAdminId
      ? profileMap.get(c.assignedAdminId)
      : undefined;

    const lastReadMsgId = readMap.get(c.id);
    const isUnread =
      Boolean(c.lastMessageId) &&
      c.lastMessageSenderId !== profile.id &&
      lastReadMsgId !== c.lastMessageId;

    let participantSummary = 'Support Thread';
    if (profile.role === 'student') {
      participantSummary =
        c.recipientType === 'admin'
          ? assignedAdmin
            ? `Admin Support (${assignedAdmin.fullName})`
            : 'Administrator Support'
          : assignedInst
            ? `Instructor: ${assignedInst.fullName}`
            : dept
              ? `${dept.code} Department Faculty`
              : 'Department Instructor';
    } else if (c.studentId && student) {
      participantSummary = `Student: ${student.fullName}`;
    } else if (creator) {
      participantSummary = `${creator.role === 'instructor' ? 'Instructor' : 'User'}: ${creator.fullName}`;
    }

    return {
      id: c.id,
      subject: c.subject,
      category: c.category,
      status: c.status,
      recipientType: c.recipientType,
      participantSummary,
      departmentName: dept?.name ?? null,
      departmentCode: dept?.code ?? null,
      examId: c.examId ?? null,
      examTitle: exam?.title ?? null,
      assignedInstructorName: assignedInst?.fullName ?? null,
      assignedAdminName: assignedAdmin?.fullName ?? null,
      lastMessagePreview: c.lastMessagePreview,
      lastMessageAt: toIso(c.lastMessageAt),
      isUnread,
      hasStaffReply: staffRepliedSet.has(c.id),
      closedAt: c.closedAt ? toIso(c.closedAt) : null,
    };
  });
}

/**
 * Load role-authorized conversations, recipient targets, and unread counters.
 */
export async function fetchMessagingWorkspace(
  profile: Profile
): Promise<MessagingWorkspaceData> {
  const assignedDepts =
    profile.role === 'instructor'
      ? await getInstructorAssignedDepartments(profile.id)
      : [];
  const assignedDeptIds = assignedDepts.map((d) => d.id);

  let rawRows: Array<typeof conversations.$inferSelect> = [];

  if (profile.role === 'student') {
    rawRows = await mysqlDb
      .select()
      .from(conversations)
      .where(
        or(
          eq(conversations.studentId, profile.id),
          eq(conversations.creatorId, profile.id)
        )
      )
      .orderBy(desc(conversations.lastMessageAt), desc(conversations.createdAt));
  } else if (profile.role === 'instructor') {
    const candidateRows = await mysqlDb
      .select()
      .from(conversations)
      .where(
        assignedDeptIds.length > 0
          ? or(
              eq(conversations.creatorId, profile.id),
              and(
                eq(conversations.recipientType, 'instructor'),
                inArray(conversations.departmentId, assignedDeptIds)
              )
            )
          : eq(conversations.creatorId, profile.id)
      )
      .orderBy(desc(conversations.lastMessageAt), desc(conversations.createdAt));

    rawRows = candidateRows.filter(
      (c) =>
        c.creatorId === profile.id ||
        !c.assignedInstructorId ||
        c.assignedInstructorId === profile.id
    );
  } else if (profile.role === 'admin') {
    const candidateRows = await mysqlDb
      .select()
      .from(conversations)
      .orderBy(desc(conversations.lastMessageAt), desc(conversations.createdAt));

    rawRows = [];
    for (const row of candidateRows) {
      if (await canAccessConversation(profile, row)) {
        rawRows.push(row);
      }
    }
  }

  const [summaries, examOptions, instructorOptions, adminOptions, auditRows] =
    await Promise.all([
      hydrateConversationSummaries(profile, rawRows),
      fetchEligibleExamsForUser(profile, assignedDeptIds),
      profile.role === 'student' && profile.department_id
        ? fetchActiveInstructorsForDepartments([profile.department_id]).then((list) =>
            list.map((inst) => ({
              ...inst,
              id: makeStudentInstructorRef(profile.id, inst.id),
              departmentIds: [] as string[],
            }))
          )
        : profile.role === 'admin'
          ? fetchActiveInstructorsForDepartments(
              Array.from(
                new Set(
                  rawRows
                    .map((r) => r.departmentId)
                    .filter((d): d is string => Boolean(d))
                )
              )
            )
          : Promise.resolve([]),
      profile.role === 'admin'
        ? mysqlDb
            .select({
              id: profiles.id,
              fullName: profiles.fullName,
            })
            .from(profiles)
            .where(
              and(eq(profiles.role, 'admin'), eq(profiles.accountStatus, 'active'))
            )
            .orderBy(asc(profiles.fullName))
            .then((rows) =>
              rows.map((r) => ({
                id: r.id,
                fullName: r.fullName,
                role: 'admin' as const,
                departmentIds: [] as string[],
              }))
            )
        : Promise.resolve([]),
      profile.role === 'admin'
        ? mysqlDb
            .select()
            .from(adminActivityLogs)
            .where(eq(adminActivityLogs.entityType, 'conversation'))
            .orderBy(desc(adminActivityLogs.createdAt), desc(adminActivityLogs.id))
            .limit(30)
        : Promise.resolve([]),
    ]);

  const unreadCount = summaries.filter((s) => s.isUnread).length;

  return {
    unreadCount,
    conversations: summaries,
    examOptions,
    instructorOptions,
    adminOptions,
    auditLogs: auditRows.map((a) => ({
      id: a.id,
      adminName: a.adminName,
      actionType: a.actionType,
      details:
        a.details && typeof a.details === 'object'
          ? (a.details as Record<string, unknown>)
          : {},
      createdAt: toIso(a.createdAt),
    })),
  };
}

/**
 * Retrieve a single authorized conversation thread with chronological plain-text messages.
 * Automatically updates `conversation_reads` for the authenticated viewer.
 */
export async function fetchAuthorizedConversationDetail(
  profile: Profile,
  conversationId: string,
  options: { markRead?: boolean } = { markRead: true }
): Promise<{ data?: ConversationDetailDTO; error?: string }> {
  const [convRow] = await mysqlDb
    .select()
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .limit(1);

  if (!convRow) {
    return { error: 'Conversation not found.' };
  }

  const allowed = await canAccessConversation(profile, convRow);
  if (!allowed) {
    return {
      error: 'Unauthorized: You do not have permission to access this conversation.',
    };
  }

  if (options.markRead !== false && convRow.lastMessageId) {
    const now = nowServerSecond();
    await mysqlDb
      .insert(conversationReads)
      .values({
        id: randomUUID(),
        conversationId: convRow.id,
        userId: profile.id,
        lastReadMessageId: convRow.lastMessageId,
        lastReadAt: now,
      })
      .onDuplicateKeyUpdate({
        set: {
          lastReadMessageId: convRow.lastMessageId,
          lastReadAt: now,
        },
      });
  }

  const [msgRows, [summary]] = await Promise.all([
    mysqlDb
      .select({
        id: conversationMessages.id,
        senderId: conversationMessages.senderId,
        senderRole: conversationMessages.senderRole,
        body: conversationMessages.body,
        createdAt: conversationMessages.createdAt,
      })
      .from(conversationMessages)
      .where(eq(conversationMessages.conversationId, convRow.id))
      .orderBy(asc(conversationMessages.createdAt), asc(conversationMessages.id)),
    hydrateConversationSummaries(profile, [convRow]),
  ]);

  const senderIds = Array.from(new Set(msgRows.map((m) => m.senderId)));
  const senderRows =
    senderIds.length > 0
      ? await mysqlDb
          .select({ id: profiles.id, fullName: profiles.fullName })
          .from(profiles)
          .where(inArray(profiles.id, senderIds))
      : [];
  const senderMap = new Map(senderRows.map((s) => [s.id, s.fullName]));

  return {
    data: {
      ...summary,
      isUnread: options.markRead !== false ? false : summary.isUnread,
      departmentId: profile.role === 'student' ? null : (convRow.departmentId ?? null),
      assignedInstructorId:
        profile.role === 'student' ? null : (convRow.assignedInstructorId ?? null),
      assignedAdminId:
        profile.role === 'student' ? null : (convRow.assignedAdminId ?? null),
      messages: msgRows.map((m) => ({
        id: m.id,
        senderName:
          m.senderId === profile.id
            ? 'You'
            : senderMap.get(m.senderId) || 'Platform User',
        senderRole: m.senderRole,
        isOwnMessage: m.senderId === profile.id,
        body: m.body,
        createdAt: toIso(m.createdAt),
      })),
    },
  };
}

/**
 * Check per-user windowed messaging rate limit inside MySQL.
 */
export async function checkMessageRateLimit(senderId: string): Promise<{
  allowed: boolean;
  error?: string;
}> {
  const windowStart = new Date(Date.now() - 60_000);
  const [cntRow] = await mysqlDb
    .select({ total: count() })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.senderId, senderId),
        gte(conversationMessages.createdAt, windowStart)
      )
    );

  if (Number(cntRow?.total ?? 0) >= MESSAGES_PER_MINUTE_LIMIT) {
    return {
      allowed: false,
      error: `Rate limit exceeded: Maximum ${MESSAGES_PER_MINUTE_LIMIT} messages per minute. Please wait briefly before sending another message.`,
    };
  }

  return { allowed: true };
}

export async function logConversationAudit(
  actor: Profile,
  actionType: string,
  conversationId: string,
  details: Record<string, unknown>
): Promise<void> {
  await logAdminActivity({
    adminId: actor.id,
    adminEmail: actor.email,
    adminName: actor.full_name,
    actionType,
    entityType: 'conversation',
    entityId: conversationId,
    details,
  });
}
