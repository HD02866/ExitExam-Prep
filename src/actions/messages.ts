'use server';

import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { and, eq } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import {
  departments,
  instructorDepartments,
  profiles,
} from '@/db/schema/mysql/academic';
import { exams } from '@/db/schema/mysql/exams';
import {
  conversationMessages,
  conversationReads,
  conversations,
} from '@/db/schema/mysql/messages';
import { requireAdmin, requireAuth } from '@/lib/auth-helpers';
import { getDatabaseErrorMessage } from '@/lib/db/errors';
import { getInstructorAssignedDepartments } from '@/lib/db/exams';
import {
  canAccessConversation,
  checkMessageRateLimit,
  fetchAuthorizedConversationDetail,
  fetchMessagingWorkspace,
  logConversationAudit,
  MAX_MESSAGE_BODY_LENGTH,
  MAX_MESSAGE_SUBJECT_LENGTH,
  resolveStudentInstructorTarget,
  sanitizeMessageBody,
  sanitizeSingleLine,
  type ConversationDetailDTO,
  type MessagingWorkspaceData,
} from '@/lib/db/messages';
import { nowServerSecond } from '@/lib/db/student-exams';
import type {
  ConversationCategory,
  ConversationRecipientType,
  ConversationStatus,
} from '@/types/database.types';

const VALID_CATEGORIES = new Set<ConversationCategory>([
  'examination',
  'technical_support',
  'account',
  'general',
]);

function revalidateMessageRoutes() {
  revalidatePath('/student/messages');
  revalidatePath('/instructor/messages');
  revalidatePath('/admin/messages');
  revalidatePath('/admin/activity');
}

export async function getMessagingWorkspaceAction(): Promise<{
  data?: MessagingWorkspaceData;
  error?: string;
}> {
  try {
    const { profile } = await requireAuth();
    const data = await fetchMessagingWorkspace(profile);
    return { data };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Unable to load messages.'
      ),
    };
  }
}

export async function getConversationDetailAction(conversationId: string): Promise<{
  data?: ConversationDetailDTO;
  error?: string;
}> {
  try {
    const { profile } = await requireAuth();
    if (!conversationId) {
      return { error: 'Conversation identifier is required.' };
    }
    const res = await fetchAuthorizedConversationDetail(profile, conversationId, {
      markRead: true,
    });
    if (res.data) {
      revalidateMessageRoutes();
    }
    return res;
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Failed to load conversation thread.'
      ),
    };
  }
}

export interface CreateConversationInput {
  subject: string;
  category?: ConversationCategory;
  recipientType: ConversationRecipientType;
  examId?: string | null;
  assignedInstructorId?: string | null;
  message: string;
}

/**
 * Create a new role-authorized internal conversation with initial plain-text message.
 */
export async function createConversationAction(
  input: CreateConversationInput
): Promise<{
  success?: boolean;
  conversationId?: string;
  error?: string;
}> {
  try {
    const { profile } = await requireAuth();

    const subject = sanitizeSingleLine(input.subject || '', MAX_MESSAGE_SUBJECT_LENGTH);
    const body = sanitizeMessageBody(input.message || '');
    const category: ConversationCategory =
      input.category && VALID_CATEGORIES.has(input.category)
        ? input.category
        : 'general';
    const recipientType = input.recipientType;
    const examId = (input.examId || '').trim() || null;
    const explicitInstructorId = (input.assignedInstructorId || '').trim() || null;

    if (subject.length < 3) {
      return { error: 'Subject must be at least 3 characters long.' };
    }
    if (body.length < 2) {
      return { error: 'Message content must be at least 2 characters long.' };
    }
    if (body.length > MAX_MESSAGE_BODY_LENGTH) {
      return {
        error: `Message content cannot exceed ${MAX_MESSAGE_BODY_LENGTH} characters.`,
      };
    }
    if (recipientType !== 'instructor' && recipientType !== 'admin') {
      return { error: 'Invalid conversation recipient group selected.' };
    }

    const rate = await checkMessageRateLimit(profile.id);
    if (!rate.allowed) {
      return { error: rate.error };
    }

    let resolvedDeptId: string | null = null;
    let resolvedExamId: string | null = null;
    let resolvedStudentId: string | null = null;
    let resolvedInstructorId: string | null = null;

    if (profile.role === 'student') {
      resolvedStudentId = profile.id;
      resolvedDeptId = profile.department_id ?? null;

      if (recipientType === 'instructor' && !resolvedDeptId) {
        return {
          error:
            'Please select your primary department in your profile before messaging an instructor.',
        };
      }

      if (resolvedDeptId) {
        const [deptRow] = await mysqlDb
          .select({ id: departments.id, isActive: departments.isActive })
          .from(departments)
          .where(eq(departments.id, resolvedDeptId))
          .limit(1);

        if (recipientType === 'instructor' && (!deptRow || !deptRow.isActive)) {
          return { error: 'Your assigned department is inactive or unavailable.' };
        }
      }

      if (examId) {
        const [examRow] = await mysqlDb
          .select({
            id: exams.id,
            departmentId: exams.departmentId,
            status: exams.status,
          })
          .from(exams)
          .where(eq(exams.id, examId))
          .limit(1);

        if (!examRow || examRow.status !== 'published') {
          return { error: 'Selected examination is unavailable.' };
        }
        if (!resolvedDeptId || examRow.departmentId !== resolvedDeptId) {
          return {
            error:
              'Unauthorized: You can only select published examinations within your own department.',
          };
        }
        resolvedExamId = examRow.id;
        resolvedDeptId = examRow.departmentId;
      }

      if (explicitInstructorId) {
        if (recipientType !== 'instructor') {
          return { error: 'Instructor selection applies only to instructor messages.' };
        }
        if (!resolvedDeptId) {
          return { error: 'Academic department context is required to select an instructor.' };
        }
        const matchedInstructorId = await resolveStudentInstructorTarget(
          profile.id,
          resolvedDeptId,
          explicitInstructorId
        );
        if (!matchedInstructorId) {
          return {
            error:
              'Unauthorized: Selected instructor is not active or not assigned to this department.',
          };
        }
        resolvedInstructorId = matchedInstructorId;
      }
    } else if (profile.role === 'instructor') {
      if (recipientType !== 'admin') {
        return {
          error:
            'Instructors start new support threads with Administration; reply directly to student inquiries in your inbox.',
        };
      }
      const assigned = await getInstructorAssignedDepartments(profile.id);
      const allowedDeptIds = assigned.map((d) => d.id);
      if (examId) {
        const [examRow] = await mysqlDb
          .select({ id: exams.id, departmentId: exams.departmentId })
          .from(exams)
          .where(eq(exams.id, examId))
          .limit(1);

        if (!examRow || !allowedDeptIds.includes(examRow.departmentId)) {
          return {
            error:
              'Unauthorized: You may only attach examinations belonging to your assigned departments.',
          };
        }
        resolvedExamId = examRow.id;
        resolvedDeptId = examRow.departmentId;
      } else if (allowedDeptIds.length === 1) {
        resolvedDeptId = allowedDeptIds[0];
      }
    } else {
      return {
        error:
          'Administrators respond to student and instructor conversations directly from the inbox.',
      };
    }

    const conversationId = randomUUID();
    const messageId = randomUUID();
    const now = nowServerSecond();
    const preview = sanitizeSingleLine(body, 235);

    await mysqlDb.transaction(async (tx) => {
      await tx.insert(conversations).values({
        id: conversationId,
        subject,
        category,
        status: 'open',
        recipientType,
        creatorId: profile.id,
        studentId: resolvedStudentId,
        departmentId: resolvedDeptId,
        examId: resolvedExamId,
        assignedInstructorId: resolvedInstructorId,
        lastMessageId: messageId,
        lastMessageSenderId: profile.id,
        lastMessagePreview: preview,
        lastMessageAt: now,
        createdAt: now,
      });

      await tx.insert(conversationMessages).values({
        id: messageId,
        conversationId,
        senderId: profile.id,
        senderRole: profile.role,
        body,
        createdAt: now,
      });

      await tx.insert(conversationReads).values({
        id: randomUUID(),
        conversationId,
        userId: profile.id,
        lastReadMessageId: messageId,
        lastReadAt: now,
      });
    });

    revalidateMessageRoutes();
    return { success: true, conversationId };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Failed to send message.'
      ),
    };
  }
}

/**
 * Append a chronological reply to an existing authorized open conversation.
 */
export async function replyToConversationAction(input: {
  conversationId: string;
  message: string;
}): Promise<{
  success?: boolean;
  messageId?: string;
  error?: string;
}> {
  try {
    const { profile } = await requireAuth();
    const conversationId = (input.conversationId || '').trim();
    const body = sanitizeMessageBody(input.message || '');

    if (!conversationId) {
      return { error: 'Conversation identifier is required.' };
    }
    if (body.length < 2) {
      return { error: 'Reply content must be at least 2 characters long.' };
    }
    if (body.length > MAX_MESSAGE_BODY_LENGTH) {
      return {
        error: `Reply content cannot exceed ${MAX_MESSAGE_BODY_LENGTH} characters.`,
      };
    }

    const rate = await checkMessageRateLimit(profile.id);
    if (!rate.allowed) {
      return { error: rate.error };
    }

    const [convHeader] = await mysqlDb
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .limit(1);

    if (!convHeader) {
      return { error: 'Conversation not found.' };
    }

    const allowed = await canAccessConversation(profile, convHeader);
    if (!allowed) {
      return {
        error: 'Unauthorized: You do not have permission to reply to this conversation.',
      };
    }

    const messageId = randomUUID();
    const now = nowServerSecond();
    const preview = sanitizeSingleLine(body, 235);

    const txResult = await mysqlDb.transaction(async (tx) => {
      const [lockedConv] = await tx
        .select()
        .from(conversations)
        .where(eq(conversations.id, conversationId))
        .limit(1)
        .for('update');

      if (!lockedConv) {
        return { error: 'Conversation not found.' };
      }

      if (lockedConv.status === 'closed') {
        return {
          error: 'This conversation is closed. Reopen it before sending additional messages.',
        };
      }

      await tx.insert(conversationMessages).values({
        id: messageId,
        conversationId,
        senderId: profile.id,
        senderRole: profile.role,
        body,
        createdAt: now,
      });

      await tx
        .update(conversations)
        .set({
          lastMessageId: messageId,
          lastMessageSenderId: profile.id,
          lastMessagePreview: preview,
          lastMessageAt: now,
        })
        .where(eq(conversations.id, conversationId));

      await tx
        .insert(conversationReads)
        .values({
          id: randomUUID(),
          conversationId,
          userId: profile.id,
          lastReadMessageId: messageId,
          lastReadAt: now,
        })
        .onDuplicateKeyUpdate({
          set: {
            lastReadMessageId: messageId,
            lastReadAt: now,
          },
        });

      return { success: true };
    });

    if (txResult.error) {
      return { error: txResult.error };
    }

    if (profile.role === 'admin') {
      await logConversationAudit(profile, 'conversation_admin_reply', conversationId, {
        subject: convHeader.subject,
        recipientType: convHeader.recipientType,
      });
    }

    revalidateMessageRoutes();
    return { success: true, messageId };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Failed to send reply.'
      ),
    };
  }
}

/**
 * Open or close an authorized conversation (permitted for Admins and authorized Instructors).
 */
export async function setConversationStatusAction(input: {
  conversationId: string;
  status: ConversationStatus;
}): Promise<{ success?: boolean; error?: string }> {
  try {
    const { profile } = await requireAuth();
    if (profile.role !== 'admin' && profile.role !== 'instructor') {
      return {
        error: 'Forbidden: Only authorized instructors or administrators can change conversation status.',
      };
    }

    const conversationId = (input.conversationId || '').trim();
    const nextStatus = input.status;
    if (!conversationId || (nextStatus !== 'open' && nextStatus !== 'closed')) {
      return { error: 'Valid conversation identifier and status are required.' };
    }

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
        error: 'Unauthorized: You cannot change the status of this conversation.',
      };
    }

    if (convRow.status === nextStatus) {
      return { success: true };
    }

    const now = nowServerSecond();
    await mysqlDb
      .update(conversations)
      .set({
        status: nextStatus,
        closedAt: nextStatus === 'closed' ? now : null,
        closedBy: nextStatus === 'closed' ? profile.id : null,
      })
      .where(eq(conversations.id, conversationId));

    await logConversationAudit(
      profile,
      nextStatus === 'closed' ? 'conversation_close' : 'conversation_reopen',
      conversationId,
      {
        subject: convRow.subject,
        previousStatus: convRow.status,
        newStatus: nextStatus,
      }
    );

    revalidateMessageRoutes();
    return { success: true };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Failed to update conversation status.'
      ),
    };
  }
}

/**
 * Admin staff assignment / reassignment on authorized conversations.
 */
export async function assignConversationStaffAction(input: {
  conversationId: string;
  assigneeRole: 'admin' | 'instructor';
  assigneeId: string | null;
}): Promise<{ success?: boolean; error?: string }> {
  try {
    const { profile } = await requireAdmin();
    const conversationId = (input.conversationId || '').trim();
    const assigneeId = input.assigneeId ? input.assigneeId.trim() : null;

    if (!conversationId) {
      return { error: 'Conversation identifier is required.' };
    }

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
        error: 'Unauthorized: This conversation is not routed within administrative support scope.',
      };
    }

    if (input.assigneeRole === 'admin') {
      let targetName: string | null = null;
      if (assigneeId) {
        const [target] = await mysqlDb
          .select({
            id: profiles.id,
            fullName: profiles.fullName,
            role: profiles.role,
            accountStatus: profiles.accountStatus,
          })
          .from(profiles)
          .where(eq(profiles.id, assigneeId))
          .limit(1);
        if (!target || target.role !== 'admin' || target.accountStatus !== 'active') {
          return { error: 'Target administrator account is invalid or inactive.' };
        }
        targetName = target.fullName;
      }

      await mysqlDb
        .update(conversations)
        .set({ assignedAdminId: assigneeId })
        .where(eq(conversations.id, conversationId));

      await logConversationAudit(profile, 'conversation_assign_staff', conversationId, {
        subject: convRow.subject,
        assigneeRole: 'admin',
        assignedToName: targetName || 'Unassigned',
      });
    } else {
      let targetName: string | null = null;
      if (assigneeId) {
        if (!convRow.departmentId) {
          return { error: 'Cannot assign an instructor without an academic department context.' };
        }
        const [[target], [assign]] = await Promise.all([
          mysqlDb
            .select({
              id: profiles.id,
              fullName: profiles.fullName,
              role: profiles.role,
              accountStatus: profiles.accountStatus,
            })
            .from(profiles)
            .where(eq(profiles.id, assigneeId))
            .limit(1),
          mysqlDb
            .select({ id: instructorDepartments.id })
            .from(instructorDepartments)
            .where(
              and(
                eq(instructorDepartments.instructorId, assigneeId),
                eq(instructorDepartments.departmentId, convRow.departmentId)
              )
            )
            .limit(1),
        ]);
        if (
          !target ||
          target.role !== 'instructor' ||
          target.accountStatus !== 'active' ||
          !assign
        ) {
          return {
            error: 'Target instructor must be active and assigned to the conversation department.',
          };
        }
        targetName = target.fullName;
      }

      await mysqlDb
        .update(conversations)
        .set({
          recipientType: assigneeId ? 'instructor' : convRow.recipientType,
          assignedInstructorId: assigneeId,
        })
        .where(eq(conversations.id, conversationId));

      await logConversationAudit(profile, 'conversation_assign_staff', conversationId, {
        subject: convRow.subject,
        assigneeRole: 'instructor',
        assignedToName: targetName || 'Unassigned',
      });
    }

    revalidateMessageRoutes();
    return { success: true };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Failed to update staff assignment.'
      ),
    };
  }
}
