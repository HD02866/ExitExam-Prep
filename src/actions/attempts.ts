'use server';

import { randomUUID } from 'crypto';
import { revalidatePath } from 'next/cache';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { courses, departments, profiles } from '@/db/schema/mysql/academic';
import {
  examAttempts,
  examRetakeAuthorizations,
  studentAnswers,
  studentQuestionFlags,
} from '@/db/schema/mysql/attempts';
import { exams, questionOptions, questions } from '@/db/schema/mysql/exams';
import { requireAuth } from '@/lib/auth-helpers';
import {
  getDatabaseErrorMessage,
  isCheckConstraintViolationError,
  isDuplicateKeyError,
  isForeignKeyMissingParentError,
} from '@/lib/db/errors';
import {
  mapCourseRow,
  mapDepartmentRow,
  mapExamAttemptRow,
  mapExamRow,
} from '@/lib/db/mappers';
import {
  checkStudentExamEligibility,
  evaluateAndFinalizeAttempt,
  fetchAttemptDetailForStudent,
  fetchAttemptHistoryForStudent,
  fetchAttemptReviewForStudent,
  fetchAvailableExamsForStudent,
  fetchStudentSafeQuestions,
  nowServerSecond,
  recordViolationForAttempt,
  syncExpiredAttemptsForStudent,
  toggleQuestionFlagForAttempt,
} from '@/lib/db/student-exams';
import {
  evaluateRetakeAuthorizationState,
  getIntegrityPolicy,
  type WarningLevel,
} from '@/lib/exam-integrity';
import type {
  ExamAttempt,
  ExamAttemptWithExam,
  ExamWithDetails,
  IntegrityPolicySummary,
  IntegrityStatus,
  OptionKey,
  Profile,
  SafeExamRoomSession,
  StudentAttemptReviewResult,
  StudentAvailableExam,
  StudentSafeQuestion,
  ViolationEventType,
} from '@/types/database.types';

export interface StartAttemptResult {
  success?: boolean;
  attemptId?: string;
  resumed?: boolean;
  error?: string;
}

export interface ActiveAttemptSessionResult {
  success?: boolean;
  attempt?: ExamAttempt;
  exam?: ExamWithDetails;
  questions?: StudentSafeQuestion[];
  savedAnswers?: Record<string, string>;
  flaggedQuestionIds?: string[];
  integrityPolicy?: IntegrityPolicySummary;
  serverNowIso?: string;
  remainingMs?: number;
  finalizedAttemptId?: string;
  terminated?: boolean;
  terminationReason?: string | null;
  error?: string;
}

export interface ToggleQuestionFlagResult {
  success?: boolean;
  flagged?: boolean;
  flaggedQuestionIds?: string[];
  expired?: boolean;
  terminated?: boolean;
  attemptId?: string;
  error?: string;
}

export interface RecordExamViolationResult {
  success?: boolean;
  deduplicated?: boolean;
  rateLimited?: boolean;
  violationCount?: number;
  integrityStatus?: IntegrityStatus;
  warningLevel?: WarningLevel;
  warningMessage?: string;
  terminated?: boolean;
  terminationReason?: string | null;
  autoSubmitted?: boolean;
  finalizedAttemptId?: string;
  expired?: boolean;
  policy?: IntegrityPolicySummary;
  error?: string;
}

export interface SaveAnswerResult {
  success?: boolean;
  savedAt?: string;
  expired?: boolean;
  terminated?: boolean;
  attemptId?: string;
  error?: string;
}

export interface SubmitAttemptResult {
  success?: boolean;
  attempt?: ExamAttempt;
  alreadyFinalized?: boolean;
  terminated?: boolean;
  error?: string;
}

async function requireStudentExamCaller(): Promise<{ profile: Profile }> {
  const { profile } = await requireAuth();
  if (profile.role !== 'student') {
    throw new Error('Forbidden: Only student accounts can take or submit examinations.');
  }
  return { profile };
}

/**
 * List available published examinations for the authenticated student.
 */
export async function listMyAvailableExams(): Promise<{
  exams: StudentAvailableExam[];
  error?: string;
}> {
  try {
    const { profile } = await requireStudentExamCaller();
    const { exams: available } = await fetchAvailableExamsForStudent(profile);
    return { exams: available };
  } catch (err: unknown) {
    return {
      exams: [],
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Failed to load examinations.'
      ),
    };
  }
}

/**
 * Start a new timed examination attempt or resume an existing valid `in_progress` attempt.
 */
export async function startExamAttempt(examId: string): Promise<StartAttemptResult> {
  try {
    const { profile } = await requireStudentExamCaller();
    if (!examId) {
      return { error: 'Examination ID is required.' };
    }

    // Auto-finalize any expired attempt for this student/exam before checking eligibility or limits
    await syncExpiredAttemptsForStudent(profile.id, examId);

    const eligibility = await checkStudentExamEligibility(profile, examId);
    if (!eligibility.eligible || !eligibility.exam) {
      return { error: eligibility.error || 'You are not eligible to take this examination.' };
    }

    const exam = eligibility.exam;

    const txResult = await mysqlDb.transaction(async (tx) => {
      // Lock the student's existing profile row first to serialize concurrent start calls
      // for the same student without triggering InnoDB gap-lock deadlocks on empty ranges.
      await tx
        .select({ id: profiles.id })
        .from(profiles)
        .where(eq(profiles.id, profile.id))
        .limit(1)
        .for('update');

      const [existingAttempts, retakeAuthRows] = await Promise.all([
        tx
          .select()
          .from(examAttempts)
          .where(
            and(
              eq(examAttempts.studentId, profile.id),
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
              eq(examRetakeAuthorizations.studentId, profile.id),
              eq(examRetakeAuthorizations.examId, examId),
              isNull(examRetakeAuthorizations.revokedAt)
            )
          ),
      ]);

      const activeAttempt = existingAttempts.find((a) => a.status === 'in_progress');
      if (activeAttempt) {
        return { success: true, attemptId: activeAttempt.id, resumed: true };
      }

      // Single authoritative rule: termination ALWAYS overrides unlimited attempts
      const retakeEval = evaluateRetakeAuthorizationState({
        allowUnlimitedAttempts: Boolean(exam.allowUnlimitedAttempts),
        maxAttempts: Number(exam.maxAttempts),
        attempts: existingAttempts.map((a) => ({
          id: a.id,
          attemptNumber: Number(a.attemptNumber),
          status: a.status,
          submittedAt: a.submittedAt,
        })),
        grants: retakeAuthRows,
      });

      if (!retakeEval.canStartNewAttempt) {
        return {
          error:
            retakeEval.blockReason ||
            'You are not currently permitted to start a new attempt for this examination.',
        };
      }

      const nextAttemptNumber =
        existingAttempts.length > 0 ? Number(existingAttempts[0].attemptNumber) + 1 : 1;

      const startedAt = nowServerSecond();
      const deadlineAt = new Date(startedAt.getTime() + Number(exam.durationMinutes) * 60_000);
      const newAttemptId = randomUUID();

      await tx.insert(examAttempts).values({
        id: newAttemptId,
        examId,
        studentId: profile.id,
        attemptNumber: nextAttemptNumber,
        status: 'in_progress',
        startedAt,
        deadlineAt,
      });

      return { success: true, attemptId: newAttemptId, resumed: false };
    });

    if (txResult.success) {
      revalidatePath('/student/exams');
      revalidatePath(`/student/exams/${examId}`);
      revalidatePath('/student');
    }

    return txResult;
  } catch (err: unknown) {
    // Handle concurrent double-click race hitting uq_attempt_one_active cleanly
    if (isDuplicateKeyError(err)) {
      try {
        const { profile } = await requireStudentExamCaller();
        const [activeAttempt] = await mysqlDb
          .select({ id: examAttempts.id })
          .from(examAttempts)
          .where(
            and(
              eq(examAttempts.studentId, profile.id),
              eq(examAttempts.examId, examId),
              eq(examAttempts.status, 'in_progress')
            )
          )
          .limit(1);

        if (activeAttempt) {
          return { success: true, attemptId: activeAttempt.id, resumed: true };
        }
      } catch {
        // Fall through to safe error below
      }
      return {
        error: 'An active examination attempt already exists. Please resume it.',
      };
    }

    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Unable to start examination attempt.'
      ),
    };
  }
}

/**
 * Retrieve active examination session state (student-safe questions, persisted answers,
 * and server-synchronized timer). Automatically finalizes overdue attempts.
 */
export async function getActiveAttemptSession(
  attemptId: string
): Promise<ActiveAttemptSessionResult> {
  try {
    const { profile } = await requireStudentExamCaller();

    const [attemptRow] = await mysqlDb
      .select()
      .from(examAttempts)
      .where(eq(examAttempts.id, attemptId))
      .limit(1);

    if (!attemptRow) {
      return { error: 'Examination attempt not found.' };
    }

    if (attemptRow.studentId !== profile.id) {
      return {
        error: 'Unauthorized: You do not have permission to access this attempt.',
      };
    }

    if (attemptRow.status !== 'in_progress') {
      return {
        finalizedAttemptId: attemptRow.id,
        terminated: attemptRow.status === 'terminated',
        terminationReason: attemptRow.terminationReason ?? null,
      };
    }

    // Check server deadline and finalize automatically if expired
    const checkExpire = await evaluateAndFinalizeAttempt(attemptId, {
      studentId: profile.id,
      mode: 'expire_if_overdue',
    });

    if (checkExpire.error && !checkExpire.stillInProgress) {
      return { error: checkExpire.error };
    }

    if (!checkExpire.stillInProgress && checkExpire.attempt?.status !== 'in_progress') {
      return { finalizedAttemptId: attemptId };
    }

    const activeAttempt = checkExpire.attempt!;

    const [[examRow], safeQuestions, savedRows, flagRows] = await Promise.all([
      mysqlDb.select().from(exams).where(eq(exams.id, activeAttempt.exam_id)).limit(1),
      fetchStudentSafeQuestions(activeAttempt.exam_id),
      mysqlDb
        .select({
          questionId: studentAnswers.questionId,
          selectedOptionId: studentAnswers.selectedOptionId,
        })
        .from(studentAnswers)
        .where(eq(studentAnswers.attemptId, activeAttempt.id)),
      mysqlDb
        .select({
          questionId: studentQuestionFlags.questionId,
        })
        .from(studentQuestionFlags)
        .where(eq(studentQuestionFlags.attemptId, activeAttempt.id)),
    ]);

    if (!examRow) {
      return { error: 'Associated examination record could not be found.' };
    }

    const [[deptRow], [courseRow]] = await Promise.all([
      mysqlDb
        .select()
        .from(departments)
        .where(eq(departments.id, examRow.departmentId))
        .limit(1),
      examRow.courseId
        ? mysqlDb.select().from(courses).where(eq(courses.id, examRow.courseId)).limit(1)
        : Promise.resolve([undefined]),
    ]);

    const savedAnswers: Record<string, string> = {};
    for (const row of savedRows) {
      if (row.selectedOptionId) {
        savedAnswers[row.questionId] = row.selectedOptionId;
      }
    }

    const serverNow = nowServerSecond();
    const deadlineMs = new Date(activeAttempt.deadline_at).getTime();
    const remainingMs = Math.max(0, deadlineMs - serverNow.getTime());

    const mappedExam: ExamWithDetails = {
      ...mapExamRow(examRow),
      department: deptRow ? mapDepartmentRow(deptRow) : null,
      course: courseRow ? mapCourseRow(courseRow) : null,
    };

    return {
      success: true,
      attempt: activeAttempt,
      exam: mappedExam,
      questions: safeQuestions,
      savedAnswers,
      flaggedQuestionIds: flagRows.map((f) => f.questionId),
      integrityPolicy: getIntegrityPolicy(),
      serverNowIso: serverNow.toISOString(),
      remainingMs,
    };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Failed to load examination session.'
      ),
    };
  }
}

/**
 * Save or update a single student answer for an active, unexpired attempt.
 * Uses row-locking and upsert so refreshes or concurrent saves remain consistent.
 */
export async function saveStudentAnswer(
  attemptId: string,
  questionId: string,
  selectedOptionId: string
): Promise<SaveAnswerResult> {
  try {
    const { profile } = await requireStudentExamCaller();

    if (!attemptId || !questionId || !selectedOptionId) {
      return { error: 'Attempt, question, and selected option are required.' };
    }

    let needsExpirationFinalize = false;

    const txResult = await mysqlDb.transaction(async (tx) => {
      const [lockedAttempt] = await tx
        .select()
        .from(examAttempts)
        .where(eq(examAttempts.id, attemptId))
        .limit(1)
        .for('update');

      if (!lockedAttempt) {
        return { error: 'Examination attempt not found.' };
      }

      if (lockedAttempt.studentId !== profile.id) {
        return { error: 'Unauthorized: You cannot submit answers for another student.' };
      }

      if (lockedAttempt.status === 'terminated') {
        return {
          terminated: true,
          attemptId: lockedAttempt.id,
          error:
            lockedAttempt.terminationReason ||
            'This examination attempt was terminated due to integrity violations and cannot accept further answers.',
        };
      }

      if (lockedAttempt.status !== 'in_progress') {
        return {
          error: 'This examination attempt has already ended and cannot be modified.',
        };
      }

      const serverNow = nowServerSecond();
      const deadlineMs =
        lockedAttempt.deadlineAt instanceof Date
          ? lockedAttempt.deadlineAt.getTime()
          : new Date(lockedAttempt.deadlineAt).getTime();

      if (serverNow.getTime() > deadlineMs) {
        needsExpirationFinalize = true;
        return {
          expired: true,
          attemptId: lockedAttempt.id,
          error:
            'Examination time has expired. Your attempt has been automatically submitted with previously saved answers.',
        };
      }

      // Verify question belongs to the attempt's exam
      const [questionRow] = await tx
        .select({ id: questions.id, examId: questions.examId })
        .from(questions)
        .where(and(eq(questions.id, questionId), eq(questions.examId, lockedAttempt.examId)))
        .limit(1);

      if (!questionRow) {
        return {
          error: 'Invalid question: This question does not belong to this examination.',
        };
      }

      // Verify option belongs to that question
      const [optionRow] = await tx
        .select({
          id: questionOptions.id,
          optionKey: questionOptions.optionKey,
        })
        .from(questionOptions)
        .where(
          and(
            eq(questionOptions.id, selectedOptionId),
            eq(questionOptions.questionId, questionId)
          )
        )
        .limit(1);

      if (!optionRow) {
        return {
          error: 'Invalid answer option selected for this question.',
        };
      }

      await tx
        .insert(studentAnswers)
        .values({
          id: randomUUID(),
          attemptId: lockedAttempt.id,
          questionId: questionRow.id,
          selectedOptionId: optionRow.id,
          selectedOptionKey: optionRow.optionKey,
          savedAt: serverNow,
        })
        .onDuplicateKeyUpdate({
          set: {
            selectedOptionId: optionRow.id,
            selectedOptionKey: optionRow.optionKey,
            savedAt: serverNow,
          },
        });

      return {
        success: true,
        savedAt: serverNow.toISOString(),
        attemptId: lockedAttempt.id,
      };
    });

    if (needsExpirationFinalize) {
      await evaluateAndFinalizeAttempt(attemptId, {
        studentId: profile.id,
        mode: 'expire_if_overdue',
      });
      revalidatePath('/student/exams');
      revalidatePath('/student/results');
      revalidatePath(`/student/results/${attemptId}`);
    }

    return txResult;
  } catch (err: unknown) {
    if (isForeignKeyMissingParentError(err) || isCheckConstraintViolationError(err)) {
      return { error: 'Invalid question or answer reference.' };
    }
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Failed to save answer.'
      ),
    };
  }
}

/**
 * Manually submit an examination attempt (or finalize as expired if deadline passed).
 * Strictly idempotent.
 */
export async function submitExamAttempt(attemptId: string): Promise<SubmitAttemptResult> {
  try {
    const { profile } = await requireStudentExamCaller();

    if (!attemptId) {
      return { error: 'Attempt ID is required.' };
    }

    const result = await evaluateAndFinalizeAttempt(attemptId, {
      studentId: profile.id,
      mode: 'manual_submit',
    });

    if (result.error) {
      return {
        error: result.error,
        terminated: result.terminated,
        attempt: result.attempt,
      };
    }

    revalidatePath('/student');
    revalidatePath('/student/exams');
    revalidatePath('/student/results');
    revalidatePath(`/student/results/${attemptId}`);

    return {
      success: true,
      attempt: result.attempt,
      alreadyFinalized: Boolean(result.alreadyFinalized),
    };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Failed to submit examination attempt.'
      ),
    };
  }
}

/**
 * Retrieve the authenticated student's complete attempt history.
 */
export async function listMyAttemptHistory(): Promise<{
  attempts: ExamAttemptWithExam[];
  error?: string;
}> {
  try {
    const { profile } = await requireStudentExamCaller();
    const attempts = await fetchAttemptHistoryForStudent(profile.id);
    return { attempts };
  } catch (err: unknown) {
    return {
      attempts: [],
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Failed to retrieve attempt history.'
      ),
    };
  }
}

/**
 * Retrieve a single completed attempt result owned by the authenticated student.
 */
export async function getMyAttemptResult(attemptId: string): Promise<{
  attempt: ExamAttemptWithExam | null;
  error?: string;
}> {
  try {
    const { profile } = await requireStudentExamCaller();
    return await fetchAttemptDetailForStudent(profile.id, attemptId);
  } catch (err: unknown) {
    return {
      attempt: null,
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Failed to retrieve attempt result.'
      ),
    };
  }
}

/**
 * Retrieve post-submission question review for an attempt owned by the authenticated student.
 * Strictly reads `exams.result_review_mode` from MySQL; never accepts a client-provided mode.
 */
export async function getMyAttemptReview(attemptId: string): Promise<{
  review: StudentAttemptReviewResult | null;
  error?: string;
}> {
  try {
    const { profile } = await requireStudentExamCaller();
    return await fetchAttemptReviewForStudent(profile.id, attemptId);
  } catch (err: unknown) {
    return {
      review: null,
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Failed to retrieve attempt review.'
      ),
    };
  }
}

/**
 * Toggle review flag state for a question within the student's active attempt.
 */
export async function toggleQuestionFlag(
  attemptId: string,
  questionId: string,
  flagged: boolean
): Promise<ToggleQuestionFlagResult> {
  try {
    const { profile } = await requireStudentExamCaller();
    const res = await toggleQuestionFlagForAttempt(
      attemptId,
      profile.id,
      questionId,
      Boolean(flagged)
    );
    if (res.expired || res.terminated) {
      revalidatePath('/student/exams');
      revalidatePath('/student/results');
      revalidatePath(`/student/results/${attemptId}`);
    }
    return res;
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Failed to update question flag.'
      ),
    };
  }
}

/**
 * Record an integrity monitoring event on the authenticated student's active attempt.
 * Authoritative policy thresholds are always evaluated on the server.
 */
export async function recordExamViolation(
  attemptId: string,
  eventType: ViolationEventType,
  clientEventId: string,
  details?: string
): Promise<RecordExamViolationResult> {
  try {
    const { profile } = await requireStudentExamCaller();
    const res = await recordViolationForAttempt(attemptId, profile.id, {
      eventType,
      clientEventId,
      details,
    });
    if (res.finalizedAttemptId || res.expired || res.autoSubmitted || res.terminated) {
      revalidatePath('/student');
      revalidatePath('/student/exams');
      revalidatePath('/student/results');
      revalidatePath(`/student/results/${attemptId}`);
      revalidatePath('/admin/integrity');
      revalidatePath('/instructor/integrity');
    }
    return res;
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Failed to record integrity event.'
      ),
    };
  }
}

async function resolveStudentAttemptForExam(
  studentId: string,
  examId: string
): Promise<{
  activeAttemptId?: string;
  redirectTo?: string;
  terminated?: boolean;
  terminationReason?: string | null;
  error?: string;
}> {
  await syncExpiredAttemptsForStudent(studentId, examId);

  const attemptRows = await mysqlDb
    .select({
      id: examAttempts.id,
      status: examAttempts.status,
      terminationReason: examAttempts.terminationReason,
    })
    .from(examAttempts)
    .where(and(eq(examAttempts.studentId, studentId), eq(examAttempts.examId, examId)))
    .orderBy(desc(examAttempts.attemptNumber));

  const active = attemptRows.find((a) => a.status === 'in_progress');
  if (active) {
    return { activeAttemptId: active.id };
  }

  const latest = attemptRows[0];
  if (latest) {
    return {
      redirectTo: `/student/results/${latest.id}`,
      terminated: latest.status === 'terminated',
      terminationReason: latest.terminationReason ?? null,
    };
  }

  return { redirectTo: `/student/exams/${examId}`, error: 'No active attempt found.' };
}

/**
 * Retrieve a zero-UUID student-safe session payload for the active exam room.
 * Strips internal database identifiers (attempt IDs, student IDs, question/option UUIDs,
 * author IDs, and internal integrity threshold settings) before reaching client state.
 */
export async function getSafeExamRoomSession(examId: string): Promise<{
  success?: boolean;
  session?: SafeExamRoomSession;
  redirectTo?: string;
  terminated?: boolean;
  terminationReason?: string | null;
  error?: string;
}> {
  try {
    const { profile } = await requireStudentExamCaller();
    if (!examId) {
      return { error: 'Examination identifier is required.' };
    }

    const resolved = await resolveStudentAttemptForExam(profile.id, examId);
    if (!resolved.activeAttemptId) {
      return {
        redirectTo: resolved.redirectTo,
        terminated: resolved.terminated,
        terminationReason: resolved.terminationReason,
        error: resolved.error,
      };
    }

    const fullSession = await getActiveAttemptSession(resolved.activeAttemptId);
    if (fullSession.finalizedAttemptId) {
      return {
        redirectTo: `/student/results/${fullSession.finalizedAttemptId}`,
        terminated: fullSession.terminated,
        terminationReason: fullSession.terminationReason,
      };
    }

    if (
      !fullSession.success ||
      !fullSession.attempt ||
      !fullSession.exam ||
      !fullSession.questions
    ) {
      return { error: fullSession.error || 'Unable to load examination session.' };
    }

    const qOrderById = new Map<string, number>();
    const optKeyByQuestionAndId = new Map<string, OptionKey>();

    const safeQuestions = [...fullSession.questions]
      .sort((a, b) => a.question_order - b.question_order || a.id.localeCompare(b.id))
      .map((q, index) => {
        const displayOrder = index + 1;
        qOrderById.set(q.id, displayOrder);
        for (const opt of q.options) {
          optKeyByQuestionAndId.set(`${q.id}:${opt.id}`, opt.option_key);
        }
        return {
          order: displayOrder,
          points: q.points,
          text: q.question_text,
          options: q.options.map((opt) => ({
            key: opt.option_key,
            text: opt.option_text,
          })),
        };
      });

    const initialAnswers: Record<number, OptionKey> = {};
    for (const [qId, optId] of Object.entries(fullSession.savedAnswers ?? {})) {
      const qOrder = qOrderById.get(qId);
      const optKey = optKeyByQuestionAndId.get(`${qId}:${optId}`);
      if (qOrder && optKey) {
        initialAnswers[qOrder] = optKey;
      }
    }

    const initialFlaggedOrders: number[] = [];
    for (const qId of fullSession.flaggedQuestionIds ?? []) {
      const qOrder = qOrderById.get(qId);
      if (qOrder) {
        initialFlaggedOrders.push(qOrder);
      }
    }

    const warningLevel: 'none' | 'warning_1' | 'final_warning_2' =
      fullSession.attempt.integrity_status === 'flagged_review'
        ? 'final_warning_2'
        : fullSession.attempt.integrity_status === 'warned'
          ? 'warning_1'
          : 'none';

    return {
      success: true,
      session: {
        examTitle: fullSession.exam.title,
        examTypeLabel:
          fullSession.exam.exam_type === 'exit_exam' ? 'Exit Exam' : 'Course Exam',
        departmentLabel: fullSession.exam.department?.name || 'Department',
        courseLabel: fullSession.exam.course
          ? `${fullSession.exam.course.code} — ${fullSession.exam.course.title}`
          : null,
        attemptNumber: fullSession.attempt.attempt_number,
        studentName: profile.full_name,
        remainingMs: fullSession.remainingMs ?? 0,
        warningLevel,
        questions: safeQuestions,
        initialAnswers,
        initialFlaggedOrders,
      },
    };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Unable to load examination session.'
      ),
    };
  }
}

async function resolveExamQuestionIdByOrder(
  examId: string,
  questionOrder: number
): Promise<string | null> {
  if (!Number.isInteger(questionOrder) || questionOrder < 1) {
    return null;
  }
  const qRows = await mysqlDb
    .select({ id: questions.id })
    .from(questions)
    .where(eq(questions.examId, examId))
    .orderBy(asc(questions.questionOrder), asc(questions.id));

  return qRows[questionOrder - 1]?.id ?? null;
}

export async function saveActiveExamAnswer(
  examId: string,
  questionOrder: number,
  optionKey: OptionKey
): Promise<{
  success?: boolean;
  savedAt?: string;
  expired?: boolean;
  terminated?: boolean;
  redirectTo?: string;
  error?: string;
}> {
  try {
    const { profile } = await requireStudentExamCaller();
    const resolved = await resolveStudentAttemptForExam(profile.id, examId);
    if (!resolved.activeAttemptId) {
      return {
        expired: !resolved.terminated,
        terminated: resolved.terminated,
        redirectTo: resolved.redirectTo,
        error: resolved.terminationReason || resolved.error || 'Examination session has ended.',
      };
    }

    const qId = await resolveExamQuestionIdByOrder(examId, questionOrder);
    if (!qId) {
      return { error: 'Invalid question reference.' };
    }
    const qRow = { id: qId };

    const [optRow] = await mysqlDb
      .select({ id: questionOptions.id })
      .from(questionOptions)
      .where(and(eq(questionOptions.questionId, qRow.id), eq(questionOptions.optionKey, optionKey)))
      .limit(1);

    if (!optRow) {
      return { error: 'Invalid answer option selected.' };
    }

    const res = await saveStudentAnswer(resolved.activeAttemptId, qRow.id, optRow.id);
    return {
      success: res.success,
      savedAt: res.savedAt,
      expired: res.expired,
      terminated: res.terminated,
      redirectTo:
        (res.expired || res.terminated) && res.attemptId
          ? `/student/results/${res.attemptId}`
          : undefined,
      error: res.error,
    };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Failed to save answer.'
      ),
    };
  }
}

export async function toggleActiveExamFlag(
  examId: string,
  questionOrder: number,
  flagged: boolean
): Promise<{
  success?: boolean;
  flagged?: boolean;
  expired?: boolean;
  terminated?: boolean;
  redirectTo?: string;
  error?: string;
}> {
  try {
    const { profile } = await requireStudentExamCaller();
    const resolved = await resolveStudentAttemptForExam(profile.id, examId);
    if (!resolved.activeAttemptId) {
      return {
        expired: !resolved.terminated,
        terminated: resolved.terminated,
        redirectTo: resolved.redirectTo,
        error: resolved.terminationReason || resolved.error || 'Examination session has ended.',
      };
    }

    const qId = await resolveExamQuestionIdByOrder(examId, questionOrder);
    if (!qId) {
      return { error: 'Invalid question reference.' };
    }
    const qRow = { id: qId };

    const res = await toggleQuestionFlag(resolved.activeAttemptId, qRow.id, flagged);
    return {
      success: res.success,
      flagged: res.flagged,
      expired: res.expired,
      terminated: res.terminated,
      redirectTo:
        (res.expired || res.terminated) && res.attemptId
          ? `/student/results/${res.attemptId}`
          : undefined,
      error: res.error,
    };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Failed to update review flag.'
      ),
    };
  }
}

export async function recordActiveExamViolation(
  examId: string,
  eventType: ViolationEventType,
  clientEventId: string,
  details?: string
): Promise<{
  success?: boolean;
  warningLevel?: WarningLevel;
  warningMessage?: string;
  terminated?: boolean;
  terminationReason?: string | null;
  expired?: boolean;
  redirectTo?: string;
  error?: string;
}> {
  try {
    const { profile } = await requireStudentExamCaller();
    const resolved = await resolveStudentAttemptForExam(profile.id, examId);
    if (!resolved.activeAttemptId) {
      return {
        terminated: resolved.terminated,
        terminationReason: resolved.terminationReason,
        expired: !resolved.terminated,
        redirectTo: resolved.redirectTo,
        error: resolved.error,
      };
    }

    const res = await recordExamViolation(
      resolved.activeAttemptId,
      eventType,
      clientEventId,
      details
    );

    const safeWarningMessage =
      res.warningLevel === 'final_warning_2'
        ? 'Final Warning: Repeated departure from the examination window will terminate this attempt.'
        : res.warningLevel === 'warning_1'
          ? 'Integrity Warning: Remain inside the active examination window during your test.'
          : undefined;

    return {
      success: res.success,
      warningLevel: res.warningLevel,
      warningMessage: safeWarningMessage,
      terminated: res.terminated,
      terminationReason: res.terminationReason,
      expired: res.expired,
      redirectTo: res.finalizedAttemptId
        ? `/student/results/${res.finalizedAttemptId}`
        : undefined,
      error: res.error,
    };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Failed to record monitoring event.'
      ),
    };
  }
}

export async function submitActiveExam(examId: string): Promise<{
  success?: boolean;
  terminated?: boolean;
  redirectTo?: string;
  error?: string;
}> {
  try {
    const { profile } = await requireStudentExamCaller();
    const resolved = await resolveStudentAttemptForExam(profile.id, examId);
    if (!resolved.activeAttemptId) {
      return {
        success: !resolved.terminated && !resolved.error,
        terminated: resolved.terminated,
        redirectTo: resolved.redirectTo,
        error: resolved.terminationReason || resolved.error,
      };
    }

    const res = await submitExamAttempt(resolved.activeAttemptId);
    if (res.error) {
      return {
        terminated: res.terminated,
        redirectTo: res.terminated ? `/student/results/${resolved.activeAttemptId}` : undefined,
        error: res.error,
      };
    }

    return {
      success: true,
      redirectTo: `/student/results/${resolved.activeAttemptId}`,
    };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Failed to submit examination.'
      ),
    };
  }
}
