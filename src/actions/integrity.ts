'use server';

import { randomUUID } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { profiles } from '@/db/schema/mysql/academic';
import { examAttempts, examRetakeAuthorizations } from '@/db/schema/mysql/attempts';
import { exams } from '@/db/schema/mysql/exams';
import { logAdminActivity } from '@/lib/activity-logger';
import { requireAdmin, requireInstructor } from '@/lib/auth-helpers';
import { getDatabaseErrorMessage } from '@/lib/db/errors';
import {
  fetchExamIntegrityReview,
  fetchIntegrityOverviewForReviewer,
  type ExamIntegrityReviewData,
  type IntegrityOverviewData,
} from '@/lib/db/exam-integrity-review';
import { verifyDepartmentAuthorization } from '@/lib/db/exams';
import { evaluateRetakeAuthorizationState } from '@/lib/exam-integrity';

export interface AuthorizeRetakeInput {
  examId: string;
  studentId: string;
  reason: string;
  additionalAttempts?: number;
  sourceAttemptId?: string;
}

export interface RevokeRetakeInput {
  authorizationId: string;
  reason: string;
}

export interface RevokeRetakeResult {
  success?: boolean;
  authorizationId?: string;
  newEffectiveMaxAttempts?: number;
  error?: string;
}

export interface AuthorizeRetakeResult {
  success?: boolean;
  authorizationId?: string;
  additionalAttempts?: number;
  previousEffectiveMaxAttempts?: number;
  newEffectiveMaxAttempts?: number;
  error?: string;
}

/**
 * Authorize additional examination retake attempt(s) for a specific student and exam.
 * Enforces:
 *  - Admin: permitted across all departments
 *  - Instructor: restricted strictly to exams within their assigned departments
 *  - Mandatory audit reason & permanent preservation of previous/terminated attempts
 *  - Transactional student-row locking so concurrent retake authorizations/starts stay consistent
 */
export async function authorizeAdditionalExamAttempt(
  input: AuthorizeRetakeInput
): Promise<AuthorizeRetakeResult> {
  try {
    const { profile } = await requireInstructor();

    if (profile.role !== 'admin' && profile.role !== 'instructor') {
      return {
        error: 'Forbidden: Only administrators or instructors may authorize additional attempts.',
      };
    }

    const examId = (input.examId || '').trim();
    const studentId = (input.studentId || '').trim();
    const explicitSourceAttemptId = (input.sourceAttemptId || '').trim() || null;
    const reason = (input.reason || '').replace(/[\r\n\t]+/g, ' ').trim();
    const rawCount = input.additionalAttempts ?? 1;
    const additionalAttempts = Number.isInteger(rawCount) ? rawCount : Number.parseInt(String(rawCount), 10);

    if (!examId || !studentId) {
      return { error: 'Examination ID and student ID are required.' };
    }

    if (reason.length < 5 || reason.length > 500) {
      return {
        error: 'Please enter a clear authorization reason between 5 and 500 characters.',
      };
    }

    if (!Number.isInteger(additionalAttempts) || additionalAttempts < 1 || additionalAttempts > 10) {
      return {
        error: 'Additional attempts granted per authorization must be an integer between 1 and 10.',
      };
    }

    const [[examRow], [studentRow]] = await Promise.all([
      mysqlDb
        .select({
          id: exams.id,
          title: exams.title,
          departmentId: exams.departmentId,
          maxAttempts: exams.maxAttempts,
          allowUnlimitedAttempts: exams.allowUnlimitedAttempts,
        })
        .from(exams)
        .where(eq(exams.id, examId))
        .limit(1),
      mysqlDb
        .select({
          id: profiles.id,
          fullName: profiles.fullName,
          email: profiles.email,
          role: profiles.role,
          departmentId: profiles.departmentId,
          accountStatus: profiles.accountStatus,
        })
        .from(profiles)
        .where(eq(profiles.id, studentId))
        .limit(1),
    ]);

    if (!examRow) {
      return { error: 'Examination not found.' };
    }

    const isAuthorized = await verifyDepartmentAuthorization(
      profile.id,
      profile.role,
      examRow.departmentId
    );

    if (!isAuthorized) {
      return {
        error:
          'Unauthorized: Instructors can only authorize additional attempts for examinations within their assigned departments.',
      };
    }

    if (!studentRow || studentRow.role !== 'student') {
      return { error: 'Target student account was not found.' };
    }

    const authorizationId = randomUUID();
    const authorizedRole = profile.role === 'admin' ? 'admin' : 'instructor';

    const txResult = await mysqlDb.transaction(async (tx) => {
      // Serialize concurrent retake authorizations & starts for this student
      await tx
        .select({ id: profiles.id })
        .from(profiles)
        .where(eq(profiles.id, studentId))
        .limit(1)
        .for('update');

      const [attemptRows, existingRetakeRows] = await Promise.all([
        tx
          .select({
            id: examAttempts.id,
            status: examAttempts.status,
            attemptNumber: examAttempts.attemptNumber,
            submittedAt: examAttempts.submittedAt,
          })
          .from(examAttempts)
          .where(
            and(
              eq(examAttempts.studentId, studentId),
              eq(examAttempts.examId, examId)
            )
          )
          .orderBy(desc(examAttempts.attemptNumber)),
        tx
          .select({
            id: examRetakeAuthorizations.id,
            sourceAttemptId: examRetakeAuthorizations.sourceAttemptId,
            additionalAttempts: examRetakeAuthorizations.additionalAttempts,
            revokedAt: examRetakeAuthorizations.revokedAt,
            createdAt: examRetakeAuthorizations.createdAt,
          })
          .from(examRetakeAuthorizations)
          .where(
            and(
              eq(examRetakeAuthorizations.studentId, studentId),
              eq(examRetakeAuthorizations.examId, examId),
              isNull(examRetakeAuthorizations.revokedAt)
            )
          ),
      ]);

      const evalState = evaluateRetakeAuthorizationState({
        allowUnlimitedAttempts: Boolean(examRow.allowUnlimitedAttempts),
        maxAttempts: Number(examRow.maxAttempts),
        attempts: attemptRows,
        grants: existingRetakeRows,
      });

      if (!evalState.canAuthorizeRetake) {
        return {
          error:
            evalState.authorizeBlockedReason ||
            'A retake authorization cannot be granted for this attempt right now.',
        };
      }

      let resolvedSourceAttemptId: string | null = null;
      if (explicitSourceAttemptId) {
        const matched = attemptRows.find((a) => a.id === explicitSourceAttemptId);
        if (!matched) {
          return { error: 'Referenced source attempt does not match this student and examination.' };
        }
        // Whenever a termination hold is active, authorization must reference the latest terminated attempt.
        if (
          evalState.terminationHoldActive &&
          matched.id !== evalState.latestTerminatedAttemptId
        ) {
          return {
            error:
              'When a termination hold is active, retake authorization must reference the student’s latest terminated attempt.',
          };
        }
        resolvedSourceAttemptId = matched.id;
      } else {
        resolvedSourceAttemptId =
          evalState.latestTerminatedAttemptId ?? attemptRows[0].id;
      }

      // Every termination-linked grant (on BOTH unlimited- and limited-attempt exams)
      // strictly authorizes exactly 1 post-termination retake attempt.
      const effectiveGrantedCount = evalState.terminationHoldActive
        ? 1
        : additionalAttempts;

      const previousEffectiveMax = evalState.effectiveMaxAttempts;
      const newEffectiveMax = previousEffectiveMax + effectiveGrantedCount;

      await tx.insert(examRetakeAuthorizations).values({
        id: authorizationId,
        examId: examRow.id,
        studentId: studentRow.id,
        sourceAttemptId: resolvedSourceAttemptId,
        authorizedBy: profile.id,
        authorizedByName: profile.full_name,
        authorizedByEmail: profile.email,
        authorizedByRole: authorizedRole,
        additionalAttempts: effectiveGrantedCount,
        reason,
      });

      return {
        success: true,
        sourceAttemptId: resolvedSourceAttemptId,
        effectiveGrantedCount,
        attemptsUsed: attemptRows.length,
        previousEffectiveMax,
        newEffectiveMax,
        wasTerminationHold: evalState.terminationHoldActive,
      };
    });

    if (txResult.error) {
      return { error: txResult.error };
    }

    await logAdminActivity({
      adminId: profile.id,
      adminEmail: profile.email,
      adminName: profile.full_name,
      actionType: 'exam_retake_authorize',
      entityType: 'exam_attempt',
      entityId: examRow.id,
      details: {
        authorizationId,
        sourceAttemptId: txResult.sourceAttemptId,
        examId: examRow.id,
        examTitle: examRow.title,
        departmentId: examRow.departmentId,
        studentId: studentRow.id,
        studentName: studentRow.fullName,
        studentEmail: studentRow.email,
        authorizedByRole: authorizedRole,
        additionalAttempts: txResult.effectiveGrantedCount,
        wasTerminationHold: txResult.wasTerminationHold,
        reason,
        attemptsUsed: txResult.attemptsUsed,
        previousEffectiveMaxAttempts: txResult.previousEffectiveMax,
        newEffectiveMaxAttempts: txResult.newEffectiveMax,
      },
    });

    revalidatePath('/admin/integrity');
    revalidatePath('/instructor/integrity');
    revalidatePath(`/admin/exams/${examRow.id}`);
    revalidatePath(`/instructor/exams/${examRow.id}`);
    revalidatePath('/admin/activity');
    revalidatePath('/student/exams');
    revalidatePath(`/student/exams/${examRow.id}`);
    revalidatePath('/student');

    return {
      success: true,
      authorizationId,
      additionalAttempts: txResult.effectiveGrantedCount,
      previousEffectiveMaxAttempts: txResult.previousEffectiveMax,
      newEffectiveMaxAttempts: txResult.newEffectiveMax,
    };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Failed to authorize additional attempt.'
      ),
    };
  }
}

export async function getExamIntegrityReviewAction(examId: string): Promise<{
  data?: ExamIntegrityReviewData;
  error?: string;
}> {
  try {
    const { profile } = await requireInstructor();
    return await fetchExamIntegrityReview(examId, profile.id, profile.role);
  } catch (err: unknown) {
    return {
      error: err instanceof Error ? err.message : 'Unauthorized integrity access.',
    };
  }
}

export async function getIntegrityOverviewAction(): Promise<{
  data?: IntegrityOverviewData;
  error?: string;
}> {
  try {
    const { profile } = await requireInstructor();
    return await fetchIntegrityOverviewForReviewer(profile.id, profile.role);
  } catch (err: unknown) {
    return {
      error: err instanceof Error ? err.message : 'Unauthorized integrity access.',
    };
  }
}

/**
 * Revoke a previously issued, completely unused retake authorization.
 * Restricted strictly to Administrators and preserves the original immutable grant record
 * alongside who revoked it, when, and why.
 */
export async function revokeRetakeAuthorization(
  input: RevokeRetakeInput
): Promise<RevokeRetakeResult> {
  try {
    const { profile } = await requireAdmin();

    const authorizationId = (input.authorizationId || '').trim();
    const reason = (input.reason || '').replace(/[\r\n\t]+/g, ' ').trim();

    if (!authorizationId) {
      return { error: 'Authorization ID is required.' };
    }

    if (reason.length < 5 || reason.length > 500) {
      return {
        error: 'Please enter a revocation reason between 5 and 500 characters.',
      };
    }

    const [authHeader] = await mysqlDb
      .select({
        id: examRetakeAuthorizations.id,
        studentId: examRetakeAuthorizations.studentId,
        examId: examRetakeAuthorizations.examId,
        revokedAt: examRetakeAuthorizations.revokedAt,
      })
      .from(examRetakeAuthorizations)
      .where(eq(examRetakeAuthorizations.id, authorizationId))
      .limit(1);

    if (!authHeader) {
      return { error: 'Retake authorization record not found.' };
    }

    if (authHeader.revokedAt) {
      return { error: 'This retake authorization has already been revoked.' };
    }

    const txResult = await mysqlDb.transaction(async (tx) => {
      await tx
        .select({ id: profiles.id })
        .from(profiles)
        .where(eq(profiles.id, authHeader.studentId))
        .limit(1)
        .for('update');

      const [lockedAuth] = await tx
        .select()
        .from(examRetakeAuthorizations)
        .where(eq(examRetakeAuthorizations.id, authorizationId))
        .limit(1)
        .for('update');

      if (!lockedAuth) {
        return { error: 'Retake authorization record not found.' };
      }
      if (lockedAuth.revokedAt) {
        return { error: 'This retake authorization has already been revoked.' };
      }

      const [[examRow], attemptRows, activeAuthRows] = await Promise.all([
        tx
          .select({
            id: exams.id,
            title: exams.title,
            departmentId: exams.departmentId,
            maxAttempts: exams.maxAttempts,
            allowUnlimitedAttempts: exams.allowUnlimitedAttempts,
          })
          .from(exams)
          .where(eq(exams.id, lockedAuth.examId))
          .limit(1),
        tx
          .select({
            id: examAttempts.id,
            status: examAttempts.status,
            attemptNumber: examAttempts.attemptNumber,
            submittedAt: examAttempts.submittedAt,
          })
          .from(examAttempts)
          .where(
            and(
              eq(examAttempts.studentId, lockedAuth.studentId),
              eq(examAttempts.examId, lockedAuth.examId)
            )
          ),
        tx
          .select({
            id: examRetakeAuthorizations.id,
            additionalAttempts: examRetakeAuthorizations.additionalAttempts,
          })
          .from(examRetakeAuthorizations)
          .where(
            and(
              eq(examRetakeAuthorizations.studentId, lockedAuth.studentId),
              eq(examRetakeAuthorizations.examId, lockedAuth.examId),
              isNull(examRetakeAuthorizations.revokedAt)
            )
          ),
      ]);

      if (!examRow) {
        return { error: 'Associated examination record not found.' };
      }

      if (attemptRows.some((a) => a.status === 'in_progress')) {
        return {
          error:
            'Cannot revoke this authorization while the student has an active in-progress attempt.',
        };
      }

      const otherExtra = activeAuthRows
        .filter((r) => r.id !== lockedAuth.id)
        .reduce((sum, r) => sum + Number(r.additionalAttempts ?? 0), 0);
      const newEffectiveMax = Number(examRow.maxAttempts) + otherExtra;

      if (lockedAuth.sourceAttemptId) {
        const sourceAtt = attemptRows.find((a) => a.id === lockedAuth.sourceAttemptId);
        if (
          sourceAtt &&
          attemptRows.some((a) => Number(a.attemptNumber) > Number(sourceAtt.attemptNumber))
        ) {
          return {
            error:
              'Cannot revoke this authorization because the student has already used the granted retake attempt(s).',
          };
        }
      } else if (examRow.allowUnlimitedAttempts) {
        const grantMs = lockedAuth.createdAt ? new Date(lockedAuth.createdAt).getTime() : 0;
        const consumedByPostTerm = attemptRows.some((a) => {
          if (a.status !== 'terminated') return false;
          const termMs = a.submittedAt ? new Date(a.submittedAt).getTime() : 0;
          if (!termMs || grantMs < termMs) return false;
          return attemptRows.some((b) => Number(b.attemptNumber) > Number(a.attemptNumber));
        });
        if (consumedByPostTerm) {
          return {
            error:
              'Cannot revoke this authorization because the student has already used the granted retake attempt(s).',
          };
        }
      }

      if (!examRow.allowUnlimitedAttempts && attemptRows.length > newEffectiveMax) {
        return {
          error:
            'Cannot revoke this authorization because the student has already used the granted retake attempt(s).',
        };
      }

      const revokedAt = new Date(Math.floor(Date.now() / 1000) * 1000);
      await tx
        .update(examRetakeAuthorizations)
        .set({
          revokedAt,
          revokedBy: profile.id,
          revokedByName: profile.full_name,
          revokedByEmail: profile.email,
          revocationReason: reason,
        })
        .where(
          and(
            eq(examRetakeAuthorizations.id, authorizationId),
            isNull(examRetakeAuthorizations.revokedAt)
          )
        );

      return {
        success: true,
        examId: examRow.id,
        examTitle: examRow.title,
        departmentId: examRow.departmentId,
        studentId: lockedAuth.studentId,
        additionalAttempts: Number(lockedAuth.additionalAttempts),
        newEffectiveMax,
      };
    });

    if (txResult.error) {
      return { error: txResult.error };
    }

    await logAdminActivity({
      adminId: profile.id,
      adminEmail: profile.email,
      adminName: profile.full_name,
      actionType: 'exam_retake_revoke',
      entityType: 'exam_attempt',
      entityId: txResult.examId!,
      details: {
        authorizationId,
        examId: txResult.examId,
        examTitle: txResult.examTitle,
        departmentId: txResult.departmentId,
        studentId: txResult.studentId,
        revokedAdditionalAttempts: txResult.additionalAttempts,
        newEffectiveMaxAttempts: txResult.newEffectiveMax,
        reason,
      },
    });

    revalidatePath('/admin/integrity');
    revalidatePath('/instructor/integrity');
    revalidatePath(`/admin/exams/${txResult.examId}`);
    revalidatePath(`/instructor/exams/${txResult.examId}`);
    revalidatePath('/admin/activity');
    revalidatePath('/student/exams');
    revalidatePath(`/student/exams/${txResult.examId}`);

    return {
      success: true,
      authorizationId,
      newEffectiveMaxAttempts: txResult.newEffectiveMax,
    };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Failed to revoke retake authorization.'
      ),
    };
  }
}
