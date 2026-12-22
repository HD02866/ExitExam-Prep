'use server';

import { randomUUID } from 'crypto';
import { revalidatePath } from 'next/cache';
import { and, count, desc, eq, inArray, type SQL } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { courses, departments } from '@/db/schema/mysql/academic';
import { examAttempts } from '@/db/schema/mysql/attempts';
import { exams } from '@/db/schema/mysql/exams';
import { requireInstructor } from '@/lib/auth-helpers';
import { logAdminActivity } from '@/lib/activity-logger';
import {
  getDatabaseErrorMessage,
  isCheckConstraintViolationError,
  isForeignKeyDeleteRestrictedError,
  isForeignKeyMissingParentError,
} from '@/lib/db/errors';
import {
  fetchQuestionsWithOptionsForExam,
  getInstructorAssignedDepartments,
  hydrateExamsWithDetails,
  verifyDepartmentAuthorization,
} from '@/lib/db/exams';
import {
  fetchExamIntegrityReview,
  type ExamIntegrityReviewData,
} from '@/lib/db/exam-integrity-review';
import {
  DEFAULT_RESULT_REVIEW_MODE,
  isValidResultReviewMode,
} from '@/lib/result-review';
import type {
  ExamStatus,
  ExamType,
  ExamWithDetails,
  ResultReviewMode,
} from '@/types/database.types';

export interface ExamActionResult {
  success?: boolean;
  error?: string;
  examId?: string;
  validationErrors?: string[];
}

export interface ExamValidationResult {
  isValid: boolean;
  errors: string[];
  questionCount: number;
  totalPoints: number;
}

export interface ExamListFilters {
  departmentId?: string;
  courseId?: string;
  status?: ExamStatus;
  examType?: ExamType;
  search?: string;
}

export interface ExamListResult {
  exams: ExamWithDetails[];
  error?: string;
}

export interface ExamDetailResult {
  exam: ExamWithDetails | null;
  error?: string;
}

/**
 * List examinations scoped to the caller's role and assigned departments.
 */
export async function listExams(filters: ExamListFilters = {}): Promise<ExamListResult> {
  try {
    const { user, profile } = await requireInstructor();

    const conditions: SQL[] = [];

    if (profile.role !== 'admin') {
      const assignedDepts = await getInstructorAssignedDepartments(user.id);
      const allowedDeptIds = assignedDepts.map((d) => d.id);
      if (allowedDeptIds.length === 0) {
        return { exams: [] };
      }

      if (filters.departmentId) {
        if (!allowedDeptIds.includes(filters.departmentId)) {
          return { exams: [] };
        }
        conditions.push(eq(exams.departmentId, filters.departmentId));
      } else {
        conditions.push(inArray(exams.departmentId, allowedDeptIds));
      }
    } else if (filters.departmentId) {
      conditions.push(eq(exams.departmentId, filters.departmentId));
    }

    if (filters.courseId) {
      conditions.push(eq(exams.courseId, filters.courseId));
    }
    if (filters.status) {
      conditions.push(eq(exams.status, filters.status));
    }
    if (filters.examType) {
      conditions.push(eq(exams.examType, filters.examType));
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
    const examRows = await mysqlDb
      .select()
      .from(exams)
      .where(whereClause)
      .orderBy(desc(exams.createdAt));

    let hydrated = await hydrateExamsWithDetails(examRows);

    const search = filters.search?.trim().toLowerCase();
    if (search) {
      hydrated = hydrated.filter(
        (e) =>
          e.title.toLowerCase().includes(search) ||
          (e.description && e.description.toLowerCase().includes(search)) ||
          (e.department && e.department.name.toLowerCase().includes(search)) ||
          (e.department && e.department.code.toLowerCase().includes(search)) ||
          (e.course && e.course.code.toLowerCase().includes(search))
      );
    }

    return { exams: hydrated };
  } catch (err: unknown) {
    return {
      exams: [],
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Failed to list examinations.'
      ),
    };
  }
}

/**
 * Retrieve single examination with department & course details, enforcing department access control.
 */
export async function getExamById(examId: string): Promise<ExamDetailResult> {
  try {
    const { user, profile } = await requireInstructor();

    const [examRow] = await mysqlDb
      .select()
      .from(exams)
      .where(eq(exams.id, examId))
      .limit(1);

    if (!examRow) {
      return { exam: null, error: 'Examination not found.' };
    }

    const isAuthorized = await verifyDepartmentAuthorization(
      user.id,
      profile.role,
      examRow.departmentId
    );
    if (!isAuthorized) {
      return {
        exam: null,
        error: 'Unauthorized: You do not have permission to view or manage this examination.',
      };
    }

    const [hydrated] = await hydrateExamsWithDetails([examRow]);
    return { exam: hydrated ?? null };
  } catch (err: unknown) {
    return {
      exam: null,
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Failed to load examination.'
      ),
    };
  }
}

/**
 * Validate an examination for publication against all academic and architectural rules.
 */
export async function validateExamForPublication(examId: string): Promise<ExamValidationResult> {
  try {
    const { profile } = await requireInstructor();

    const [examRow] = await mysqlDb
      .select()
      .from(exams)
      .where(eq(exams.id, examId))
      .limit(1);

    if (!examRow) {
      return {
        isValid: false,
        errors: ['Examination record not found.'],
        questionCount: 0,
        totalPoints: 0,
      };
    }

    const isAuthorized = await verifyDepartmentAuthorization(
      profile.id,
      profile.role,
      examRow.departmentId
    );
    if (!isAuthorized) {
      return {
        isValid: false,
        errors: ['Unauthorized: You do not have permission to view or manage this examination.'],
        questionCount: 0,
        totalPoints: 0,
      };
    }

    const [hydrated] = await hydrateExamsWithDetails([examRow]);
    const exam = hydrated;
    const errors: string[] = [];

    if (!exam.title || exam.title.trim().length < 3) {
      errors.push('Examination title must be at least 3 characters long.');
    }

    if (!exam.department) {
      errors.push('The associated academic department does not exist.');
    } else if (!exam.department.is_active) {
      errors.push(`The academic department "${exam.department.name}" is currently inactive.`);
    }

    if (exam.exam_type === 'course_exam') {
      if (!exam.course_id || !exam.course) {
        errors.push('Course examinations must be associated with a valid course.');
      } else {
        if (exam.course.department_id !== exam.department_id) {
          errors.push('The associated course does not belong to the selected academic department.');
        }
        if (!exam.course.is_active) {
          errors.push(
            `The associated course "${exam.course.code} — ${exam.course.title}" is inactive.`
          );
        }
      }
    } else if (exam.course_id && exam.course) {
      if (exam.course.department_id !== exam.department_id) {
        errors.push('The associated course does not belong to the selected academic department.');
      }
    }

    if (exam.duration_minutes <= 0) {
      errors.push('Examination duration must be greater than 0 minutes.');
    }

    if (exam.passing_score < 0 || exam.passing_score > 100) {
      errors.push('Passing score must be between 0% and 100%.');
    }

    const questionList = await fetchQuestionsWithOptionsForExam(examId);
    const questionCount = questionList.length;
    let totalPoints = 0;

    if (questionCount === 0) {
      errors.push('At least one question is required before an examination can be published.');
    }

    questionList.forEach((q, idx) => {
      const qNum = idx + 1;
      const pts = Number(q.points) || 0;
      totalPoints += pts;

      if (!q.points || pts <= 0) {
        errors.push(`Question #${qNum} has invalid points (must be greater than 0).`);
      }

      if (!q.question_text || q.question_text.trim().length === 0) {
        errors.push(`Question #${qNum} question text is empty.`);
      }

      const options = q.options || [];
      if (options.length !== 4) {
        errors.push(
          `Question #${qNum} has ${options.length} options (exactly 4 options A, B, C, D are required).`
        );
      } else {
        const keys = new Set(options.map((o) => o.option_key));
        (['A', 'B', 'C', 'D'] as const).forEach((k) => {
          if (!keys.has(k)) {
            errors.push(`Question #${qNum} is missing Option ${k}.`);
          }
        });

        const emptyOptions = options.filter(
          (o) => !o.option_text || o.option_text.trim().length === 0
        );
        if (emptyOptions.length > 0) {
          errors.push(`Question #${qNum} has ${emptyOptions.length} blank answer option(s).`);
        }
      }

      const correctCount = options.filter((o) => o.is_correct === true).length;
      if (correctCount === 0) {
        errors.push(`Question #${qNum} does not have a correct answer selected.`);
      } else if (correctCount > 1) {
        errors.push(
          `Question #${qNum} has multiple correct answers marked (${correctCount}). Exactly one must be correct.`
        );
      }
    });

    return {
      isValid: errors.length === 0,
      errors,
      questionCount,
      totalPoints,
    };
  } catch (err: unknown) {
    return {
      isValid: false,
      errors: [
        getDatabaseErrorMessage(
          err,
          err instanceof Error ? err.message : 'Failed to validate examination.'
        ),
      ],
      questionCount: 0,
      totalPoints: 0,
    };
  }
}

/**
 * Create a new examination (strictly initialized in 'draft' status).
 */
export async function createExam(
  prevState: ExamActionResult | null,
  formData: FormData
): Promise<ExamActionResult> {
  try {
    const { user, profile } = await requireInstructor();

    const title = formData.get('title')?.toString().trim();
    const description = formData.get('description')?.toString().trim() || null;
    const departmentId = formData.get('departmentId')?.toString().trim();
    const examType = formData.get('examType')?.toString().trim() as ExamType;
    const courseId = formData.get('courseId')?.toString().trim() || null;
    const examYear = parseInt(
      formData.get('examYear')?.toString().trim() || new Date().getFullYear().toString(),
      10
    );
    const durationMinutes = parseInt(
      formData.get('durationMinutes')?.toString().trim() || '60',
      10
    );
    const maxAttemptsRaw = parseInt(formData.get('maxAttempts')?.toString().trim() || '1', 10);
    const allowUnlimitedAttempts =
      formData.get('allowUnlimitedAttempts')?.toString().trim().toLowerCase() === 'true';
    const maxAttempts = allowUnlimitedAttempts ? 1 : maxAttemptsRaw;
    const rawReviewMode = formData.get('resultReviewMode')?.toString().trim();
    if (rawReviewMode && !isValidResultReviewMode(rawReviewMode)) {
      return { error: 'Invalid result review mode selected.' };
    }
    const resultReviewMode: ResultReviewMode = rawReviewMode
      ? (rawReviewMode as ResultReviewMode)
      : DEFAULT_RESULT_REVIEW_MODE;
    const passingScore = parseFloat(
      formData.get('passingScore')?.toString().trim() || '50.00'
    );

    if (!title || title.length < 3) {
      return { error: 'Examination title must be at least 3 characters long.' };
    }
    if (title.length > 255) {
      return { error: 'Examination title must be 255 characters or fewer.' };
    }

    if (!departmentId) {
      return { error: 'Academic department is required.' };
    }

    const isAuthorized = await verifyDepartmentAuthorization(user.id, profile.role, departmentId);
    if (!isAuthorized) {
      return {
        error:
          'Unauthorized: You are only permitted to create examinations within your assigned departments.',
      };
    }

    const [dept] = await mysqlDb
      .select({
        id: departments.id,
        name: departments.name,
        code: departments.code,
        isActive: departments.isActive,
      })
      .from(departments)
      .where(eq(departments.id, departmentId))
      .limit(1);

    if (!dept) {
      return { error: 'Selected academic department does not exist.' };
    }
    if (!dept.isActive) {
      return {
        error: `Department "${dept.name}" is currently inactive. Cannot create examinations.`,
      };
    }

    if (examType !== 'exit_exam' && examType !== 'course_exam') {
      return { error: 'Invalid examination type selected.' };
    }

    if (examType === 'course_exam') {
      if (!courseId) {
        return { error: 'Course examinations require an associated academic course.' };
      }
      const [course] = await mysqlDb
        .select({
          id: courses.id,
          code: courses.code,
          title: courses.title,
          departmentId: courses.departmentId,
          isActive: courses.isActive,
        })
        .from(courses)
        .where(eq(courses.id, courseId))
        .limit(1);

      if (!course) {
        return { error: 'Selected course does not exist.' };
      }
      if (course.departmentId !== departmentId) {
        return { error: 'Selected course does not belong to the selected department.' };
      }
      if (!course.isActive) {
        return { error: `Selected course "${course.code} — ${course.title}" is inactive.` };
      }
    } else if (courseId) {
      const [course] = await mysqlDb
        .select({ id: courses.id, departmentId: courses.departmentId })
        .from(courses)
        .where(eq(courses.id, courseId))
        .limit(1);

      if (!course) {
        return { error: 'Selected course does not exist.' };
      }
      if (course.departmentId !== departmentId) {
        return { error: 'Selected course does not belong to the selected department.' };
      }
    }

    if (Number.isNaN(examYear) || examYear < 2000 || examYear > 2100) {
      return { error: 'Examination year must be a valid year between 2000 and 2100.' };
    }
    if (Number.isNaN(durationMinutes) || durationMinutes <= 0) {
      return { error: 'Examination duration must be a positive number of minutes.' };
    }
    if (!allowUnlimitedAttempts && (Number.isNaN(maxAttempts) || maxAttempts < 1 || maxAttempts > 1000)) {
      return { error: 'Maximum attempts must be a valid integer between 1 and 1000.' };
    }
    if (!Number.isFinite(passingScore) || passingScore < 0 || passingScore > 100) {
      return { error: 'Passing score must be between 0% and 100%.' };
    }

    const newExamId = randomUUID();
    await mysqlDb.insert(exams).values({
      id: newExamId,
      title,
      description,
      departmentId,
      examType,
      courseId,
      examYear,
      durationMinutes,
      totalQuestions: 0,
      maxAttempts,
      allowUnlimitedAttempts,
      resultReviewMode,
      passingScore: passingScore.toFixed(2),
      status: 'draft',
      createdBy: user.id,
    });

    if (profile.role === 'admin') {
      await logAdminActivity({
        adminId: user.id,
        adminEmail: profile.email,
        adminName: profile.full_name,
        actionType: 'exam_create',
        entityType: 'exam',
        entityId: newExamId,
        details: {
          title,
          departmentId,
          departmentCode: dept.code,
          examType,
          courseId,
          status: 'draft',
        },
      });
    }

    revalidatePath('/admin/exams');
    revalidatePath('/instructor/exams');
    return { success: true, examId: newExamId };
  } catch (err: unknown) {
    if (isForeignKeyMissingParentError(err)) {
      return { error: 'Selected department or course record was not found.' };
    }
    if (isCheckConstraintViolationError(err)) {
      return { error: 'Examination parameters violated database integrity constraints.' };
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
 * Update examination metadata and settings.
 */
export async function updateExam(
  examId: string,
  prevState: ExamActionResult | null,
  formData: FormData
): Promise<ExamActionResult> {
  try {
    const { user, profile } = await requireInstructor();

    const [existingExam] = await mysqlDb
      .select()
      .from(exams)
      .where(eq(exams.id, examId))
      .limit(1);

    if (!existingExam) {
      return { error: 'Examination not found.' };
    }

    const isAuthorized = await verifyDepartmentAuthorization(
      user.id,
      profile.role,
      existingExam.departmentId
    );
    if (!isAuthorized) {
      return {
        error: 'Unauthorized: You are not authorized to modify examinations in this department.',
      };
    }

    const title = formData.get('title')?.toString().trim();
    const description = formData.get('description')?.toString().trim() || null;
    const departmentId =
      formData.get('departmentId')?.toString().trim() || existingExam.departmentId;
    const examType = (
      formData.get('examType')?.toString().trim() || existingExam.examType
    ) as ExamType;
    const courseId = formData.get('courseId')?.toString().trim() || null;
    const examYear = parseInt(
      formData.get('examYear')?.toString().trim() || String(existingExam.examYear),
      10
    );
    const durationMinutes = parseInt(
      formData.get('durationMinutes')?.toString().trim() || String(existingExam.durationMinutes),
      10
    );
    const hasUnlimitedField = formData.has('allowUnlimitedAttempts');
    const allowUnlimitedAttempts = hasUnlimitedField
      ? formData.get('allowUnlimitedAttempts')?.toString().trim().toLowerCase() === 'true'
      : Boolean(existingExam.allowUnlimitedAttempts);
    const parsedMaxAttempts = parseInt(
      formData.get('maxAttempts')?.toString().trim() || String(existingExam.maxAttempts),
      10
    );
    const maxAttempts = allowUnlimitedAttempts ? Number(existingExam.maxAttempts) || 1 : parsedMaxAttempts;
    const hasReviewModeField = formData.has('resultReviewMode');
    const rawReviewMode = hasReviewModeField
      ? formData.get('resultReviewMode')?.toString().trim()
      : undefined;
    if (hasReviewModeField && !isValidResultReviewMode(rawReviewMode)) {
      return { error: 'Invalid result review mode selected.' };
    }
    const resultReviewMode: ResultReviewMode = hasReviewModeField
      ? (rawReviewMode as ResultReviewMode)
      : existingExam.resultReviewMode;
    const passingScore = parseFloat(
      formData.get('passingScore')?.toString().trim() || String(existingExam.passingScore)
    );

    const structuralChanged =
      departmentId !== existingExam.departmentId ||
      examType !== existingExam.examType ||
      (courseId ?? null) !== (existingExam.courseId ?? null);

    const scoringOrAttemptSettingsChanged =
      durationMinutes !== Number(existingExam.durationMinutes) ||
      allowUnlimitedAttempts !== Boolean(existingExam.allowUnlimitedAttempts) ||
      (!allowUnlimitedAttempts && maxAttempts !== Number(existingExam.maxAttempts)) ||
      (Number.isFinite(passingScore) &&
        Number(passingScore.toFixed(2)) !== Number(existingExam.passingScore));

    if (structuralChanged || scoringOrAttemptSettingsChanged) {
      const [existingAttempt] = await mysqlDb
        .select({ id: examAttempts.id })
        .from(examAttempts)
        .where(eq(examAttempts.examId, examId))
        .limit(1);

      if (existingAttempt) {
        return {
          error: structuralChanged
            ? 'Cannot change department, exam type, or course on an examination that already has student attempts.'
            : 'Cannot change duration, maximum attempts, or passing score on an examination that already has student attempts.',
        };
      }
    }

    if (!title || title.length < 3) {
      return { error: 'Examination title must be at least 3 characters long.' };
    }
    if (title.length > 255) {
      return { error: 'Examination title must be 255 characters or fewer.' };
    }

    if (departmentId !== existingExam.departmentId) {
      const isNewDeptAuthorized = await verifyDepartmentAuthorization(
        user.id,
        profile.role,
        departmentId
      );
      if (!isNewDeptAuthorized) {
        return {
          error: 'Unauthorized: You cannot reassign an examination to an unassigned department.',
        };
      }

      const [targetDept] = await mysqlDb
        .select({ id: departments.id, name: departments.name, isActive: departments.isActive })
        .from(departments)
        .where(eq(departments.id, departmentId))
        .limit(1);

      if (!targetDept) {
        return { error: 'Selected academic department does not exist.' };
      }
      if (!targetDept.isActive) {
        return { error: `Department "${targetDept.name}" is currently inactive.` };
      }
    }

    if (examType !== 'exit_exam' && examType !== 'course_exam') {
      return { error: 'Invalid examination type selected.' };
    }

    if (examType === 'course_exam') {
      if (!courseId) {
        return { error: 'Course examinations require an associated academic course.' };
      }
      const [course] = await mysqlDb
        .select({
          id: courses.id,
          departmentId: courses.departmentId,
          isActive: courses.isActive,
        })
        .from(courses)
        .where(eq(courses.id, courseId))
        .limit(1);

      if (!course) {
        return { error: 'Selected course does not exist.' };
      }
      if (course.departmentId !== departmentId) {
        return { error: 'Selected course does not belong to the selected department.' };
      }
    } else if (courseId) {
      const [course] = await mysqlDb
        .select({ id: courses.id, departmentId: courses.departmentId })
        .from(courses)
        .where(eq(courses.id, courseId))
        .limit(1);

      if (!course) {
        return { error: 'Selected course does not exist.' };
      }
      if (course.departmentId !== departmentId) {
        return { error: 'Selected course does not belong to the selected department.' };
      }
    }

    if (Number.isNaN(examYear) || examYear < 2000 || examYear > 2100) {
      return { error: 'Examination year must be between 2000 and 2100.' };
    }
    if (Number.isNaN(durationMinutes) || durationMinutes <= 0) {
      return { error: 'Duration must be positive.' };
    }
    if (!allowUnlimitedAttempts && (Number.isNaN(maxAttempts) || maxAttempts < 1 || maxAttempts > 1000)) {
      return { error: 'Maximum attempts must be a valid integer between 1 and 1000.' };
    }
    if (!Number.isFinite(passingScore) || passingScore < 0 || passingScore > 100) {
      return { error: 'Passing score must be between 0% and 100%.' };
    }

    await mysqlDb
      .update(exams)
      .set({
        title,
        description,
        departmentId,
        examType,
        courseId,
        examYear,
        durationMinutes,
        maxAttempts,
        allowUnlimitedAttempts,
        resultReviewMode,
        passingScore: passingScore.toFixed(2),
      })
      .where(eq(exams.id, examId));

    if (profile.role === 'admin' || resultReviewMode !== existingExam.resultReviewMode) {
      await logAdminActivity({
        adminId: user.id,
        adminEmail: profile.email,
        adminName: profile.full_name,
        actionType:
          resultReviewMode !== existingExam.resultReviewMode
            ? 'exam_review_mode_update'
            : 'exam_update',
        entityType: 'exam',
        entityId: examId,
        details: {
          title,
          departmentId,
          examType,
          courseId,
          previousReviewMode: existingExam.resultReviewMode,
          resultReviewMode,
        },
      });
    }

    revalidatePath(`/admin/exams/${examId}`);
    revalidatePath(`/instructor/exams/${examId}`);
    revalidatePath('/admin/exams');
    revalidatePath('/instructor/exams');
    revalidatePath('/student/results');
    return { success: true };
  } catch (err: unknown) {
    if (isForeignKeyMissingParentError(err)) {
      return { error: 'Selected department or course record was not found.' };
    }
    if (isCheckConstraintViolationError(err)) {
      return { error: 'Examination settings violated database integrity constraints.' };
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
 * Publish an examination after verifying all publication requirements.
 */
export async function publishExam(examId: string): Promise<ExamActionResult> {
  try {
    const { user, profile } = await requireInstructor();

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
      return { error: 'Examination not found.' };
    }

    const isAuthorized = await verifyDepartmentAuthorization(
      user.id,
      profile.role,
      exam.departmentId
    );
    if (!isAuthorized) {
      return {
        error: 'Unauthorized: You do not have permission to publish examinations for this department.',
      };
    }

    const validation = await validateExamForPublication(examId);
    if (!validation.isValid) {
      return {
        error: `Cannot publish examination: ${validation.errors.join(' ')}`,
        validationErrors: validation.errors,
      };
    }

    await mysqlDb.update(exams).set({ status: 'published' }).where(eq(exams.id, examId));

    if (profile.role === 'admin') {
      await logAdminActivity({
        adminId: user.id,
        adminEmail: profile.email,
        adminName: profile.full_name,
        actionType: 'exam_publish',
        entityType: 'exam',
        entityId: examId,
        details: {
          title: exam.title,
          departmentId: exam.departmentId,
          questionsCount: validation.questionCount,
          totalPoints: validation.totalPoints,
        },
      });
    }

    revalidatePath(`/admin/exams/${examId}`);
    revalidatePath(`/instructor/exams/${examId}`);
    revalidatePath('/admin/exams');
    revalidatePath('/instructor/exams');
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

/**
 * Unpublish an examination (revert to draft).
 */
export async function unpublishExam(examId: string): Promise<ExamActionResult> {
  try {
    const { user, profile } = await requireInstructor();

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
      return { error: 'Examination not found.' };
    }

    const isAuthorized = await verifyDepartmentAuthorization(
      user.id,
      profile.role,
      exam.departmentId
    );
    if (!isAuthorized) {
      return { error: 'Unauthorized: Access restricted to assigned departments.' };
    }

    await mysqlDb.update(exams).set({ status: 'draft' }).where(eq(exams.id, examId));

    if (profile.role === 'admin') {
      await logAdminActivity({
        adminId: user.id,
        adminEmail: profile.email,
        adminName: profile.full_name,
        actionType: 'exam_unpublish',
        entityType: 'exam',
        entityId: examId,
        details: { title: exam.title, previousStatus: exam.status, newStatus: 'draft' },
      });
    }

    revalidatePath(`/admin/exams/${examId}`);
    revalidatePath(`/instructor/exams/${examId}`);
    revalidatePath('/admin/exams');
    revalidatePath('/instructor/exams');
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

/**
 * Archive an examination (status -> archived).
 */
export async function archiveExam(examId: string): Promise<ExamActionResult> {
  try {
    const { user, profile } = await requireInstructor();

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
      return { error: 'Examination not found.' };
    }

    const isAuthorized = await verifyDepartmentAuthorization(
      user.id,
      profile.role,
      exam.departmentId
    );
    if (!isAuthorized) {
      return { error: 'Unauthorized: Access restricted to assigned departments.' };
    }

    await mysqlDb.update(exams).set({ status: 'archived' }).where(eq(exams.id, examId));

    if (profile.role === 'admin') {
      await logAdminActivity({
        adminId: user.id,
        adminEmail: profile.email,
        adminName: profile.full_name,
        actionType: 'exam_archive',
        entityType: 'exam',
        entityId: examId,
        details: { title: exam.title, previousStatus: exam.status, newStatus: 'archived' },
      });
    }

    revalidatePath(`/admin/exams/${examId}`);
    revalidatePath(`/instructor/exams/${examId}`);
    revalidatePath('/admin/exams');
    revalidatePath('/instructor/exams');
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

/**
 * Delete an examination.
 */
export async function deleteExam(examId: string): Promise<ExamActionResult> {
  try {
    const { user, profile } = await requireInstructor();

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
      return { error: 'Examination not found.' };
    }

    const isAuthorized = await verifyDepartmentAuthorization(
      user.id,
      profile.role,
      exam.departmentId
    );
    if (!isAuthorized) {
      return {
        error: 'Unauthorized: You cannot delete examinations outside your assigned departments.',
      };
    }

    await mysqlDb.delete(exams).where(eq(exams.id, examId));

    if (profile.role === 'admin') {
      await logAdminActivity({
        adminId: user.id,
        adminEmail: profile.email,
        adminName: profile.full_name,
        actionType: 'exam_delete',
        entityType: 'exam',
        entityId: examId,
        details: { title: exam.title, departmentId: exam.departmentId },
      });
    }

    revalidatePath('/admin/exams');
    revalidatePath('/instructor/exams');
    return { success: true };
  } catch (err: unknown) {
    if (isForeignKeyDeleteRestrictedError(err)) {
      return {
        error:
          'Cannot delete examination: student examination attempts or dependent records reference this exam.',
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
 * Retrieve attempt integrity and violation review logs for an examination.
 * Admins may inspect all departments; instructors are restricted to assigned departments.
 */
export async function listExamIntegrityReviews(examId: string): Promise<{
  review?: ExamIntegrityReviewData;
  error?: string;
}> {
  try {
    const { user, profile } = await requireInstructor();
    const res = await fetchExamIntegrityReview(examId, user.id, profile.role);
    if (res.error || !res.data) {
      return { error: res.error || 'Unable to load integrity review.' };
    }
    return { review: res.data };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Failed to load examination integrity review.'
      ),
    };
  }
}

export interface UpdateReviewModeResult {
  success?: boolean;
  resultReviewMode?: ResultReviewMode;
  updatedAt?: string;
  conflict?: boolean;
  error?: string;
}

/**
 * Configure post-submission result review policy for a single examination.
 * Editable even after student attempts exist (does not alter historical grading or scores).
 * Uses `SELECT ... FOR UPDATE` + optional optimistic `expectedUpdatedAt` concurrency check.
 */
export async function updateExamResultReviewMode(
  examId: string,
  mode: ResultReviewMode,
  expectedUpdatedAt?: string | null
): Promise<UpdateReviewModeResult> {
  try {
    const { user, profile } = await requireInstructor();

    if (profile.role !== 'admin' && profile.role !== 'instructor') {
      return {
        error: 'Forbidden: Only administrators or authorized instructors may configure result review settings.',
      };
    }

    const cleanExamId = (examId || '').trim();
    if (!cleanExamId) {
      return { error: 'Examination ID is required.' };
    }

    if (!isValidResultReviewMode(mode)) {
      return { error: 'Invalid result review mode selected.' };
    }

    let expectedMs: number | null = null;
    if (expectedUpdatedAt) {
      const parsed = new Date(expectedUpdatedAt).getTime();
      if (!Number.isFinite(parsed)) {
        return { error: 'Invalid concurrency timestamp provided.' };
      }
      expectedMs = parsed;
    }

    const txResult = await mysqlDb.transaction(async (tx) => {
      const [lockedExam] = await tx
        .select({
          id: exams.id,
          title: exams.title,
          departmentId: exams.departmentId,
          resultReviewMode: exams.resultReviewMode,
          updatedAt: exams.updatedAt,
        })
        .from(exams)
        .where(eq(exams.id, cleanExamId))
        .limit(1)
        .for('update');

      if (!lockedExam) {
        return { error: 'Examination not found.' };
      }

      const isAuthorized = await verifyDepartmentAuthorization(
        user.id,
        profile.role,
        lockedExam.departmentId
      );
      if (!isAuthorized) {
        return {
          error:
            'Unauthorized: You are only permitted to configure result review settings within your assigned departments.',
        };
      }

      const currentMs =
        lockedExam.updatedAt instanceof Date
          ? lockedExam.updatedAt.getTime()
          : new Date(lockedExam.updatedAt).getTime();

      if (expectedMs !== null && Math.abs(currentMs - expectedMs) >= 1000) {
        return {
          conflict: true,
          error:
            'Review settings were updated by another session. Please refresh the page and try again.',
        };
      }

      const nowSecMs = Math.floor(Date.now() / 1000) * 1000;
      const currentSecMs = Math.floor(currentMs / 1000) * 1000;
      // Ensure `updatedAt` advances by at least 1s under MySQL TIMESTAMP(0) precision
      // so concurrent same-second stale-tab updates reliably detect conflicts.
      const nextUpdatedAt = new Date(Math.max(nowSecMs, currentSecMs + 1000));

      await tx
        .update(exams)
        .set({
          resultReviewMode: mode,
          updatedAt: nextUpdatedAt,
        })
        .where(eq(exams.id, cleanExamId));

      return {
        success: true,
        examTitle: lockedExam.title,
        departmentId: lockedExam.departmentId,
        previousMode: lockedExam.resultReviewMode,
        newMode: mode,
        updatedAt: nextUpdatedAt.toISOString(),
      };
    });

    if (txResult.error) {
      return {
        error: txResult.error,
        conflict: txResult.conflict,
      };
    }

    await logAdminActivity({
      adminId: user.id,
      adminEmail: profile.email,
      adminName: profile.full_name,
      actionType: 'exam_review_mode_update',
      entityType: 'exam',
      entityId: cleanExamId,
      details: {
        examTitle: txResult.examTitle,
        departmentId: txResult.departmentId,
        actorRole: profile.role,
        previousMode: txResult.previousMode,
        newMode: txResult.newMode,
      },
    });

    revalidatePath(`/admin/exams/${cleanExamId}`);
    revalidatePath(`/instructor/exams/${cleanExamId}`);
    revalidatePath('/admin/exams');
    revalidatePath('/instructor/exams');
    revalidatePath('/student/results');

    return {
      success: true,
      resultReviewMode: txResult.newMode,
      updatedAt: txResult.updatedAt,
    };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(
        err,
        err instanceof Error ? err.message : 'Failed to update result review settings.'
      ),
    };
  }
}
