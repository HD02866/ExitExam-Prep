'use server';

import { randomUUID } from 'crypto';
import { revalidatePath } from 'next/cache';
import { and, count, desc, eq } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { examAttempts, studentAnswers } from '@/db/schema/mysql/attempts';
import { exams, questionOptions, questions } from '@/db/schema/mysql/exams';
import { requireInstructor } from '@/lib/auth-helpers';
import { logAdminActivity } from '@/lib/activity-logger';
import {
  getDatabaseErrorMessage,
  isCheckConstraintViolationError,
  isDuplicateKeyError,
  isForeignKeyDeleteRestrictedError,
  isForeignKeyMissingParentError,
} from '@/lib/db/errors';
import {
  fetchQuestionsWithOptionsForExam,
  verifyDepartmentAuthorization,
} from '@/lib/db/exams';
import type { OptionKey, QuestionWithOptions } from '@/types/database.types';

export interface QuestionOptionInput {
  id?: string;
  optionKey: OptionKey;
  optionText: string;
  isCorrect: boolean;
}

export interface QuestionInput {
  questionText: string;
  points: number;
  explanation?: string | null;
  options: QuestionOptionInput[];
}

export interface QuestionActionResult {
  success?: boolean;
  error?: string;
  questionId?: string;
}

export interface QuestionListResult {
  questions: QuestionWithOptions[];
  error?: string;
}

const VALID_OPTION_KEYS: OptionKey[] = ['A', 'B', 'C', 'D'];

async function verifyExamAuthorization(userId: string, userRole: string, examId: string) {
  const [exam] = await mysqlDb
    .select({
      id: exams.id,
      title: exams.title,
      departmentId: exams.departmentId,
      status: exams.status,
    })
    .from(exams)
    .where(eq(exams.id, examId))
    .limit(1);

  if (!exam) {
    throw new Error('Examination not found.');
  }

  const isAuthorized = await verifyDepartmentAuthorization(userId, userRole, exam.departmentId);
  if (!isAuthorized) {
    throw new Error(
      userRole === 'instructor'
        ? 'Unauthorized: You are not authorized to manage questions for this department.'
        : 'Forbidden: Instructor or Admin permissions required.'
    );
  }

  return exam;
}

function validateQuestionData(data: QuestionInput): string | null {
  if (!data || !data.questionText || data.questionText.trim().length === 0) {
    return 'Question text is required.';
  }

  const pointsNum = Number(data.points);
  if (!Number.isFinite(pointsNum) || pointsNum <= 0 || pointsNum > 999.99) {
    return 'Question points must be a positive number greater than 0 (up to 999.99).';
  }

  if (!Array.isArray(data.options) || data.options.length !== 4) {
    return 'Each question must have exactly four answer options (Options A, B, C, and D).';
  }

  const presentKeys = new Set(data.options.map((o) => o.optionKey));
  for (const k of VALID_OPTION_KEYS) {
    if (!presentKeys.has(k)) {
      return `Answer option ${k} is missing.`;
    }
  }

  for (const opt of data.options) {
    if (!VALID_OPTION_KEYS.includes(opt.optionKey)) {
      return `Invalid option key "${String(opt.optionKey)}".`;
    }
    if (!opt.optionText || opt.optionText.trim().length === 0) {
      return `Answer text for Option ${opt.optionKey} cannot be empty.`;
    }
    if (typeof opt.isCorrect !== 'boolean') {
      return `Correct-answer flag for Option ${opt.optionKey} must be a boolean.`;
    }
  }

  const correctCount = data.options.filter((o) => o.isCorrect === true).length;
  if (correctCount === 0) {
    return 'Exactly one answer option must be marked as the correct answer.';
  }
  if (correctCount > 1) {
    return 'Only one answer option can be marked as the correct answer.';
  }

  return null;
}

/**
 * Check whether an examination already has any student attempts.
 */
async function hasExamAttempts(examId: string): Promise<boolean> {
  const [attempt] = await mysqlDb
    .select({ id: examAttempts.id })
    .from(examAttempts)
    .where(eq(examAttempts.examId, examId))
    .limit(1);
  return Boolean(attempt);
}

/**
 * Retrieve ordered questions and options for an authorized examination.
 */
export async function getQuestionsByExam(examId: string): Promise<QuestionListResult> {
  try {
    const { user, profile } = await requireInstructor();
    await verifyExamAuthorization(user.id, profile.role, examId);
    const list = await fetchQuestionsWithOptionsForExam(examId);
    return { questions: list };
  } catch (err: unknown) {
    return {
      questions: [],
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Failed to load questions.'
      ),
    };
  }
}

/**
 * Create a question with 4 answer options atomically inside a MySQL transaction.
 */
export async function createQuestion(
  examId: string,
  data: QuestionInput
): Promise<QuestionActionResult> {
  try {
    const { user, profile } = await requireInstructor();
    const exam = await verifyExamAuthorization(user.id, profile.role, examId);

    const validationError = validateQuestionData(data);
    if (validationError) {
      return { error: validationError };
    }

    if (await hasExamAttempts(examId)) {
      return {
        error: 'Cannot add questions to an examination that already has student attempts.',
      };
    }

    const orderedOptions = [...data.options].sort(
      (a, b) => VALID_OPTION_KEYS.indexOf(a.optionKey) - VALID_OPTION_KEYS.indexOf(b.optionKey)
    );

    const newQuestionId = randomUUID();
    let assignedOrder = 1;

    await mysqlDb.transaction(async (tx) => {
      const [latestQuestion] = await tx
        .select({ questionOrder: questions.questionOrder })
        .from(questions)
        .where(eq(questions.examId, examId))
        .orderBy(desc(questions.questionOrder))
        .limit(1);

      assignedOrder = latestQuestion ? Number(latestQuestion.questionOrder) + 1 : 1;

      await tx.insert(questions).values({
        id: newQuestionId,
        examId,
        questionText: data.questionText.trim(),
        points: Number(data.points).toFixed(2),
        explanation: data.explanation?.trim() || null,
        questionOrder: assignedOrder,
      });

      await tx.insert(questionOptions).values(
        orderedOptions.map((opt) => ({
          id: randomUUID(),
          questionId: newQuestionId,
          optionKey: opt.optionKey,
          optionText: opt.optionText.trim(),
          isCorrect: opt.isCorrect,
        }))
      );

      const [{ total }] = await tx
        .select({ total: count() })
        .from(questions)
        .where(eq(questions.examId, examId));

      await tx
        .update(exams)
        .set({ totalQuestions: Number(total) })
        .where(eq(exams.id, examId));
    });

    if (profile.role === 'admin') {
      await logAdminActivity({
        adminId: user.id,
        adminEmail: profile.email,
        adminName: profile.full_name,
        actionType: 'question_create',
        entityType: 'question',
        entityId: newQuestionId,
        details: {
          examId,
          examTitle: exam.title,
          points: Number(data.points),
          order: assignedOrder,
        },
      });
    }

    revalidatePath(`/admin/exams/${examId}`);
    revalidatePath(`/instructor/exams/${examId}`);
    revalidatePath('/admin/exams');
    revalidatePath('/instructor/exams');
    return { success: true, questionId: newQuestionId };
  } catch (err: unknown) {
    if (isDuplicateKeyError(err)) {
      return {
        error:
          'Option keys must be unique (A, B, C, D) and only one option may be marked as correct.',
      };
    }
    if (isForeignKeyMissingParentError(err)) {
      return { error: 'Examination record not found.' };
    }
    if (isCheckConstraintViolationError(err)) {
      return { error: 'Question values violated database integrity constraints.' };
    }
    if (isForeignKeyDeleteRestrictedError(err)) {
      return {
        error:
          'Cannot modify this question because student examination answers reference it.',
      };
    }
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'An error occurred'
      ),
    };
  }
}

/**
 * Update an existing question and its 4 options atomically inside a MySQL transaction.
 */
export async function updateQuestion(
  questionId: string,
  data: QuestionInput
): Promise<QuestionActionResult> {
  try {
    const { user, profile } = await requireInstructor();

    const [existingQ] = await mysqlDb
      .select({ id: questions.id, examId: questions.examId })
      .from(questions)
      .where(eq(questions.id, questionId))
      .limit(1);

    if (!existingQ) {
      return { error: 'Question not found.' };
    }

    const exam = await verifyExamAuthorization(user.id, profile.role, existingQ.examId);

    const validationError = validateQuestionData(data);
    if (validationError) {
      return { error: validationError };
    }

    const orderedOptions = [...data.options].sort(
      (a, b) => VALID_OPTION_KEYS.indexOf(a.optionKey) - VALID_OPTION_KEYS.indexOf(b.optionKey)
    );

    // Protect active or already-attempted exams from question/option mutations
    const [existingAnswerRef] = await mysqlDb
      .select({ id: studentAnswers.id })
      .from(studentAnswers)
      .where(eq(studentAnswers.questionId, questionId))
      .limit(1);

    if (existingAnswerRef) {
      return {
        error:
          'Cannot modify this question because students have already recorded answers for it.',
      };
    }

    if (await hasExamAttempts(existingQ.examId)) {
      return {
        error:
          'Cannot modify questions on an examination that already has student attempts.',
      };
    }

    await mysqlDb.transaction(async (tx) => {
      await tx
        .update(questions)
        .set({
          questionText: data.questionText.trim(),
          points: Number(data.points).toFixed(2),
          explanation: data.explanation?.trim() || null,
        })
        .where(eq(questions.id, questionId));

      await tx.delete(questionOptions).where(eq(questionOptions.questionId, questionId));

      await tx.insert(questionOptions).values(
        orderedOptions.map((opt) => ({
          id: randomUUID(),
          questionId,
          optionKey: opt.optionKey,
          optionText: opt.optionText.trim(),
          isCorrect: opt.isCorrect,
        }))
      );
    });

    if (profile.role === 'admin') {
      await logAdminActivity({
        adminId: user.id,
        adminEmail: profile.email,
        adminName: profile.full_name,
        actionType: 'question_update',
        entityType: 'question',
        entityId: questionId,
        details: {
          examId: existingQ.examId,
          examTitle: exam.title,
          points: Number(data.points),
        },
      });
    }

    revalidatePath(`/admin/exams/${existingQ.examId}`);
    revalidatePath(`/instructor/exams/${existingQ.examId}`);
    return { success: true, questionId };
  } catch (err: unknown) {
    if (isDuplicateKeyError(err)) {
      return {
        error:
          'Option keys must be unique (A, B, C, D) and only one option may be marked as correct.',
      };
    }
    if (isCheckConstraintViolationError(err)) {
      return { error: 'Question values violated database integrity constraints.' };
    }
    if (isForeignKeyDeleteRestrictedError(err)) {
      return {
        error:
          'Cannot modify this question because student examination answers reference it.',
      };
    }
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'An error occurred'
      ),
    };
  }
}

/**
 * Delete a question atomically and recalculate the parent exam's total_questions count.
 */
export async function deleteQuestion(questionId: string): Promise<QuestionActionResult> {
  try {
    const { user, profile } = await requireInstructor();

    const [existingQ] = await mysqlDb
      .select({ id: questions.id, examId: questions.examId })
      .from(questions)
      .where(eq(questions.id, questionId))
      .limit(1);

    if (!existingQ) {
      return { error: 'Question not found.' };
    }

    const exam = await verifyExamAuthorization(user.id, profile.role, existingQ.examId);

    if (await hasExamAttempts(existingQ.examId)) {
      return {
        error:
          'Cannot delete questions from an examination that already has student attempts.',
      };
    }

    await mysqlDb.transaction(async (tx) => {
      await tx.delete(questions).where(eq(questions.id, questionId));

      const [{ total }] = await tx
        .select({ total: count() })
        .from(questions)
        .where(eq(questions.examId, existingQ.examId));

      await tx
        .update(exams)
        .set({ totalQuestions: Number(total) })
        .where(eq(exams.id, existingQ.examId));
    });

    if (profile.role === 'admin') {
      await logAdminActivity({
        adminId: user.id,
        adminEmail: profile.email,
        adminName: profile.full_name,
        actionType: 'question_delete',
        entityType: 'question',
        entityId: questionId,
        details: {
          examId: existingQ.examId,
          examTitle: exam.title,
        },
      });
    }

    revalidatePath(`/admin/exams/${existingQ.examId}`);
    revalidatePath(`/instructor/exams/${existingQ.examId}`);
    revalidatePath('/admin/exams');
    revalidatePath('/instructor/exams');
    return { success: true };
  } catch (err: unknown) {
    if (isForeignKeyDeleteRestrictedError(err)) {
      return {
        error:
          'Cannot delete this question because student examination answers reference it.',
      };
    }
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'An error occurred'
      ),
    };
  }
}

/**
 * Reorder questions within an examination inside a MySQL transaction.
 */
export async function reorderQuestions(
  examId: string,
  orderedQuestionIds: string[]
): Promise<QuestionActionResult> {
  try {
    const { user, profile } = await requireInstructor();
    await verifyExamAuthorization(user.id, profile.role, examId);

    if (await hasExamAttempts(examId)) {
      return {
        error:
          'Cannot reorder questions on an examination that already has student attempts.',
      };
    }

    if (!Array.isArray(orderedQuestionIds) || orderedQuestionIds.length === 0) {
      return { error: 'Ordered question IDs list cannot be empty.' };
    }

    const uniqueIds = new Set(orderedQuestionIds);
    if (uniqueIds.size !== orderedQuestionIds.length) {
      return { error: 'Duplicate question IDs cannot be supplied for reordering.' };
    }

    const examQuestionRows = await mysqlDb
      .select({ id: questions.id })
      .from(questions)
      .where(eq(questions.examId, examId));

    const validIdSet = new Set(examQuestionRows.map((q) => q.id));
    for (const qId of orderedQuestionIds) {
      if (!validIdSet.has(qId)) {
        return { error: 'All reordered questions must belong to the target examination.' };
      }
    }

    await mysqlDb.transaction(async (tx) => {
      for (let index = 0; index < orderedQuestionIds.length; index++) {
        await tx
          .update(questions)
          .set({ questionOrder: index + 1 })
          .where(and(eq(questions.id, orderedQuestionIds[index]), eq(questions.examId, examId)));
      }
    });

    revalidatePath(`/admin/exams/${examId}`);
    revalidatePath(`/instructor/exams/${examId}`);
    return { success: true };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'An error occurred'
      ),
    };
  }
}
