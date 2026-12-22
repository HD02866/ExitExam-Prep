import { randomUUID } from 'crypto';
import { and, asc, count, desc, eq, gte, inArray, isNull, lt } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { courses, departments, profiles } from '@/db/schema/mysql/academic';
import { adminActivityLogs } from '@/db/schema/mysql/audit';
import { generateMonotonicAuditId } from '@/lib/activity-logger';
import {
  examAttempts,
  examRetakeAuthorizations,
  examViolationEvents,
  studentAnswers,
  studentQuestionFlags,
} from '@/db/schema/mysql/attempts';
import { exams, questionOptions, questions } from '@/db/schema/mysql/exams';
import { isDuplicateKeyError } from '@/lib/db/errors';
import {
  mapExamAttemptRow,
  mapStudentSafeQuestion,
} from '@/lib/db/mappers';
import {
  buildStrikeWarningMessage,
  evaluateIntegrityState,
  evaluateRetakeAuthorizationState,
  getIntegrityPolicy,
  getViolationEventLabel,
  isValidViolationEventType,
  type WarningLevel,
} from '@/lib/exam-integrity';
import {
  getResultReviewModeMeta,
  normalizeResultReviewMode,
} from '@/lib/result-review';
import type {
  Course,
  Department,
  ExamAttempt,
  ExamAttemptWithExam,
  IntegrityPolicySummary,
  IntegrityStatus,
  OptionKey,
  Profile,
  StudentAttemptReviewResult,
  StudentAvailableExam,
  StudentReviewOptionBase,
  StudentReviewOptionWithAnswer,
  StudentReviewQuestionWithAnswers,
  StudentReviewQuestionWithoutAnswers,
  StudentSafeQuestion,
  ViolationEventType,
} from '@/types/database.types';

/**
 * Truncate current server timestamp to whole-second resolution so
 * comparisons match MySQL TIMESTAMP(0) precision cleanly without drift.
 */
export function nowServerSecond(): Date {
  return new Date(Math.floor(Date.now() / 1000) * 1000);
}

export interface EligibilityResult {
  eligible: boolean;
  error?: string;
  department?: Department;
  course?: Course | null;
  exam?: typeof exams.$inferSelect;
}

/**
 * Verify whether an authenticated, active student profile is eligible to access or start an exam.
 */
export async function checkStudentExamEligibility(
  profile: Profile,
  examId: string
): Promise<EligibilityResult> {
  if (profile.role !== 'student') {
    return {
      eligible: false,
      error: 'Forbidden: Only student accounts can take examinations.',
    };
  }

  if (profile.account_status !== 'active') {
    return {
      eligible: false,
      error: `Forbidden: Account status is "${profile.account_status}".`,
    };
  }

  if (!profile.department_id) {
    return {
      eligible: false,
      error:
        'Please select your primary academic department before accessing examinations.',
    };
  }

  const [deptRow] = await mysqlDb
    .select()
    .from(departments)
    .where(eq(departments.id, profile.department_id))
    .limit(1);

  if (!deptRow) {
    return {
      eligible: false,
      error: 'Your assigned academic department could not be found.',
    };
  }

  if (!deptRow.isActive) {
    return {
      eligible: false,
      error: `Your department "${deptRow.name}" is currently inactive.`,
    };
  }

  const [examRow] = await mysqlDb
    .select()
    .from(exams)
    .where(eq(exams.id, examId))
    .limit(1);

  if (!examRow) {
    return { eligible: false, error: 'Examination not found.' };
  }

  if (examRow.departmentId !== profile.department_id) {
    return {
      eligible: false,
      error:
        'Unauthorized: This examination belongs to a different academic department.',
    };
  }

  if (examRow.status !== 'published') {
    return {
      eligible: false,
      error: 'This examination is not currently published for students.',
    };
  }

  if (examRow.durationMinutes <= 0) {
    return {
      eligible: false,
      error: 'This examination has an invalid duration configuration.',
    };
  }

  let courseRow: typeof courses.$inferSelect | undefined;
  if (examRow.courseId) {
    [courseRow] = await mysqlDb
      .select()
      .from(courses)
      .where(eq(courses.id, examRow.courseId))
      .limit(1);

    if (examRow.examType === 'course_exam') {
      if (!courseRow) {
        return {
          eligible: false,
          error: 'The course associated with this examination no longer exists.',
        };
      }
      if (courseRow.departmentId !== examRow.departmentId) {
        return {
          eligible: false,
          error: 'Examination course assignment is invalid.',
        };
      }
      if (!courseRow.isActive) {
        return {
          eligible: false,
          error: `Course "${courseRow.code} — ${courseRow.title}" is currently inactive.`,
        };
      }
    }
  } else if (examRow.examType === 'course_exam') {
    return {
      eligible: false,
      error: 'Course examination has no assigned course.',
    };
  }

  const qCheck = await mysqlDb
    .select({ id: questions.id })
    .from(questions)
    .where(eq(questions.examId, examId))
    .limit(1);

  if (qCheck.length === 0) {
    return {
      eligible: false,
      error: 'This examination currently contains no questions.',
    };
  }

  return {
    eligible: true,
    exam: examRow,
    department: {
      id: deptRow.id,
      name: deptRow.name,
      code: deptRow.code,
      description: deptRow.description ?? null,
      is_active: Boolean(deptRow.isActive),
      created_at:
        deptRow.createdAt instanceof Date
          ? deptRow.createdAt.toISOString()
          : String(deptRow.createdAt),
      updated_at:
        deptRow.updatedAt instanceof Date
          ? deptRow.updatedAt.toISOString()
          : String(deptRow.updatedAt),
    },
    course: courseRow
      ? {
          id: courseRow.id,
          code: courseRow.code,
          title: courseRow.title,
          description: courseRow.description ?? null,
          department_id: courseRow.departmentId,
          is_active: Boolean(courseRow.isActive),
          created_at:
            courseRow.createdAt instanceof Date
              ? courseRow.createdAt.toISOString()
              : String(courseRow.createdAt),
          updated_at:
            courseRow.updatedAt instanceof Date
              ? courseRow.updatedAt.toISOString()
              : String(courseRow.updatedAt),
        }
      : null,
  };
}

/**
 * Retrieve ordered questions and options for a student using strictly safe projection
 * (never selects `isCorrect`, `correctQuestionId`, or `explanation`).
 */
export async function fetchStudentSafeQuestions(
  examId: string
): Promise<StudentSafeQuestion[]> {
  const questionRows = await mysqlDb
    .select({
      id: questions.id,
      examId: questions.examId,
      questionText: questions.questionText,
      questionOrder: questions.questionOrder,
      points: questions.points,
    })
    .from(questions)
    .where(eq(questions.examId, examId))
    .orderBy(asc(questions.questionOrder));

  if (questionRows.length === 0) {
    return [];
  }

  const questionIds = questionRows.map((q) => q.id);
  const safeOptionRows = await mysqlDb
    .select({
      id: questionOptions.id,
      questionId: questionOptions.questionId,
      optionKey: questionOptions.optionKey,
      optionText: questionOptions.optionText,
    })
    .from(questionOptions)
    .where(inArray(questionOptions.questionId, questionIds));

  const optionsByQ = new Map<
    string,
    Array<Pick<typeof questionOptions.$inferSelect, 'id' | 'optionKey' | 'optionText'>>
  >();

  for (const row of safeOptionRows) {
    const existing = optionsByQ.get(row.questionId) ?? [];
    existing.push({
      id: row.id,
      optionKey: row.optionKey,
      optionText: row.optionText,
    });
    optionsByQ.set(row.questionId, existing);
  }

  return questionRows.map((q) =>
    mapStudentSafeQuestion(q, optionsByQ.get(q.id) ?? [])
  );
}

export interface FinalizeAttemptResult {
  attempt?: ExamAttempt;
  alreadyFinalized?: boolean;
  terminated?: boolean;
  stillInProgress?: boolean;
  notFound?: boolean;
  forbidden?: boolean;
  error?: string;
}

/**
 * Transactional, row-locked finalization and server-side scoring engine.
 * Idempotent: repeating against an already submitted/expired attempt returns
 * the existing persisted result without modifying scores or status.
 */
export async function evaluateAndFinalizeAttempt(
  attemptId: string,
  options: {
    studentId?: string;
    mode: 'manual_submit' | 'expire_if_overdue';
  }
): Promise<FinalizeAttemptResult> {
  return await mysqlDb.transaction(async (tx) => {
    const [lockedAttempt] = await tx
      .select()
      .from(examAttempts)
      .where(eq(examAttempts.id, attemptId))
      .limit(1)
      .for('update');

    if (!lockedAttempt) {
      return { notFound: true, error: 'Examination attempt not found.' };
    }

    if (options.studentId && lockedAttempt.studentId !== options.studentId) {
      return {
        forbidden: true,
        error: 'Unauthorized: You cannot access another student’s attempt.',
      };
    }

    if (lockedAttempt.status === 'terminated') {
      return {
        attempt: mapExamAttemptRow(lockedAttempt),
        alreadyFinalized: true,
        terminated: true,
        error:
          lockedAttempt.terminationReason ||
          'This examination attempt was terminated due to integrity violations and cannot be submitted.',
      };
    }

    if (lockedAttempt.status !== 'in_progress') {
      return {
        attempt: mapExamAttemptRow(lockedAttempt),
        alreadyFinalized: true,
      };
    }

    const serverNow = nowServerSecond();
    const deadlineMs =
      lockedAttempt.deadlineAt instanceof Date
        ? lockedAttempt.deadlineAt.getTime()
        : new Date(lockedAttempt.deadlineAt).getTime();
    const isOverdue = serverNow.getTime() > deadlineMs;

    if (options.mode === 'expire_if_overdue' && !isOverdue) {
      return {
        attempt: mapExamAttemptRow(lockedAttempt),
        alreadyFinalized: false,
        stillInProgress: true,
      };
    }

    const finalStatus: 'submitted' | 'expired' = isOverdue ? 'expired' : 'submitted';
    const finalSubmittedAt = isOverdue
      ? new Date(deadlineMs)
      : serverNow;

    const [examRow] = await tx
      .select({
        id: exams.id,
        passingScore: exams.passingScore,
      })
      .from(exams)
      .where(eq(exams.id, lockedAttempt.examId))
      .limit(1);

    if (!examRow) {
      return { error: 'Associated examination record could not be loaded.' };
    }

    const examQuestions = await tx
      .select({
        id: questions.id,
        points: questions.points,
      })
      .from(questions)
      .where(eq(questions.examId, lockedAttempt.examId));

    if (examQuestions.length === 0) {
      return {
        error: 'Examination has no gradable questions and cannot be scored.',
      };
    }

    const questionIds = examQuestions.map((q) => q.id);
    const [correctOptions, savedAnswers] = await Promise.all([
      tx
        .select({
          id: questionOptions.id,
          questionId: questionOptions.questionId,
          isCorrect: questionOptions.isCorrect,
        })
        .from(questionOptions)
        .where(inArray(questionOptions.questionId, questionIds)),
      tx
        .select({
          questionId: studentAnswers.questionId,
          selectedOptionId: studentAnswers.selectedOptionId,
        })
        .from(studentAnswers)
        .where(eq(studentAnswers.attemptId, lockedAttempt.id)),
    ]);

    const optionsByQuestion = new Map<string, Array<{ id: string; isCorrect: boolean }>>();
    for (const opt of correctOptions) {
      const arr = optionsByQuestion.get(opt.questionId) ?? [];
      arr.push({ id: opt.id, isCorrect: Boolean(opt.isCorrect) });
      optionsByQuestion.set(opt.questionId, arr);
    }

    const answerByQuestion = new Map<string, string | null>(
      savedAnswers.map((a) => [a.questionId, a.selectedOptionId])
    );

    let maxMarksCents = 0;
    let earnedMarksCents = 0;

    for (const q of examQuestions) {
      const qPointsCents = Math.round(Number(q.points) * 100);
      if (!Number.isFinite(qPointsCents) || qPointsCents <= 0) {
        return { error: 'Invalid question marks configuration detected during scoring.' };
      }

      const qOpts = optionsByQuestion.get(q.id) ?? [];
      const correctOpts = qOpts.filter((o) => o.isCorrect);
      if (correctOpts.length !== 1) {
        return {
          error:
            'Examination contains a question without a unique automatic answer key; manual grading is required.',
        };
      }

      maxMarksCents += qPointsCents;

      const selectedOptId = answerByQuestion.get(q.id);
      if (selectedOptId && selectedOptId === correctOpts[0].id) {
        earnedMarksCents += qPointsCents;
      }
    }

    earnedMarksCents = Math.min(earnedMarksCents, maxMarksCents);
    const earnedMarks = earnedMarksCents / 100;
    const maxMarks = maxMarksCents / 100;
    const percentage =
      maxMarksCents > 0
        ? Math.round((earnedMarksCents / maxMarksCents) * 10000) / 100
        : 0;

    const passingThresholdCents = Math.round(Number(examRow.passingScore) * 100);
    const percentageCents = Math.round(percentage * 100);
    const passed = percentageCents >= passingThresholdCents;

    await tx
      .update(examAttempts)
      .set({
        status: finalStatus,
        submittedAt: finalSubmittedAt,
        earnedMarks: earnedMarks.toFixed(2),
        maxMarks: maxMarks.toFixed(2),
        percentage: percentage.toFixed(2),
        passed,
      })
      .where(and(eq(examAttempts.id, lockedAttempt.id), eq(examAttempts.status, 'in_progress')));

    const [updatedAttempt] = await tx
      .select()
      .from(examAttempts)
      .where(eq(examAttempts.id, lockedAttempt.id))
      .limit(1);

    return {
      attempt: mapExamAttemptRow(updatedAttempt),
      alreadyFinalized: false,
    };
  });
}

/**
 * Automatically finalize any overdue `in_progress` attempts for a student.
 */
export async function syncExpiredAttemptsForStudent(
  studentId: string,
  examId?: string
): Promise<void> {
  const serverNow = nowServerSecond();
  const conditions = [
    eq(examAttempts.studentId, studentId),
    eq(examAttempts.status, 'in_progress'),
    lt(examAttempts.deadlineAt, serverNow),
  ];

  if (examId) {
    conditions.push(eq(examAttempts.examId, examId));
  }

  const overdueRows = await mysqlDb
    .select({ id: examAttempts.id })
    .from(examAttempts)
    .where(and(...conditions));

  for (const row of overdueRows) {
    await evaluateAndFinalizeAttempt(row.id, {
      studentId,
      mode: 'expire_if_overdue',
    });
  }
}

/**
 * List published, eligible examinations for a student's primary department with attempt state.
 */
export async function fetchAvailableExamsForStudent(
  profile: Profile
): Promise<{ department: Department | null; exams: StudentAvailableExam[] }> {
  await syncExpiredAttemptsForStudent(profile.id);

  if (!profile.department_id) {
    return { department: null, exams: [] };
  }

  const [deptRow] = await mysqlDb
    .select()
    .from(departments)
    .where(eq(departments.id, profile.department_id))
    .limit(1);

  if (!deptRow) {
    return { department: null, exams: [] };
  }

  const mappedDept: Department = {
    id: deptRow.id,
    name: deptRow.name,
    code: deptRow.code,
    description: deptRow.description ?? null,
    is_active: Boolean(deptRow.isActive),
    created_at:
      deptRow.createdAt instanceof Date
        ? deptRow.createdAt.toISOString()
        : String(deptRow.createdAt),
    updated_at:
      deptRow.updatedAt instanceof Date
        ? deptRow.updatedAt.toISOString()
        : String(deptRow.updatedAt),
  };

  if (!deptRow.isActive) {
    return { department: mappedDept, exams: [] };
  }

  const [publishedExamRows, deptCourseRows, studentAttemptRows, retakeAuthRows] = await Promise.all([
    mysqlDb
      .select()
      .from(exams)
      .where(
        and(
          eq(exams.departmentId, profile.department_id),
          eq(exams.status, 'published')
        )
      )
      .orderBy(desc(exams.createdAt)),
    mysqlDb
      .select()
      .from(courses)
      .where(eq(courses.departmentId, profile.department_id)),
    mysqlDb
      .select()
      .from(examAttempts)
      .where(eq(examAttempts.studentId, profile.id))
      .orderBy(desc(examAttempts.attemptNumber)),
    mysqlDb
      .select({
        id: examRetakeAuthorizations.id,
        examId: examRetakeAuthorizations.examId,
        sourceAttemptId: examRetakeAuthorizations.sourceAttemptId,
        additionalAttempts: examRetakeAuthorizations.additionalAttempts,
        revokedAt: examRetakeAuthorizations.revokedAt,
        createdAt: examRetakeAuthorizations.createdAt,
      })
      .from(examRetakeAuthorizations)
      .where(
        and(
          eq(examRetakeAuthorizations.studentId, profile.id),
          isNull(examRetakeAuthorizations.revokedAt)
        )
      ),
  ]);

  const retakeGrantsByExam = new Map<string, (typeof retakeAuthRows)>();
  for (const row of retakeAuthRows) {
    const arr = retakeGrantsByExam.get(row.examId) ?? [];
    arr.push(row);
    retakeGrantsByExam.set(row.examId, arr);
  }

  const courseMap = new Map(deptCourseRows.map((c) => [c.id, c]));
  const eligibleExamRows = publishedExamRows.filter((e) => {
    if (Number(e.totalQuestions) <= 0 || e.durationMinutes <= 0) {
      return false;
    }
    if (e.examType === 'course_exam') {
      if (!e.courseId) return false;
      const course = courseMap.get(e.courseId);
      return Boolean(course && course.isActive);
    }
    return true;
  });

  const attemptsByExam = new Map<string, (typeof studentAttemptRows)>();
  for (const att of studentAttemptRows) {
    const arr = attemptsByExam.get(att.examId) ?? [];
    arr.push(att);
    attemptsByExam.set(att.examId, arr);
  }

  const availableExams: StudentAvailableExam[] = eligibleExamRows.map((examRow) => {
    const course = examRow.courseId ? courseMap.get(examRow.courseId) ?? null : null;
    const examAtts = attemptsByExam.get(examRow.id) ?? [];
    const activeAttempt = examAtts.find((a) => a.status === 'in_progress') ?? null;
    const latestAttempt = examAtts[0] ?? null;
    const attemptsUsed = examAtts.length;
    const isUnlimited = Boolean(examRow.allowUnlimitedAttempts);
    const maxAttempts = Number(examRow.maxAttempts);
    const examGrants = retakeGrantsByExam.get(examRow.id) ?? [];

    const retakeEval = evaluateRetakeAuthorizationState({
      allowUnlimitedAttempts: isUnlimited,
      maxAttempts,
      attempts: examAtts.map((a) => ({
        id: a.id,
        attemptNumber: Number(a.attemptNumber),
        status: a.status,
        submittedAt: a.submittedAt,
      })),
      grants: examGrants,
    });

    const authorizedExtra = retakeEval.authorizedExtraAttempts;
    const effectiveMaxAttempts = retakeEval.effectiveMaxAttempts;

    let availabilityStatus: StudentAvailableExam['availability_status'] = 'available';
    if (activeAttempt) {
      availabilityStatus = 'in_progress';
    } else if (retakeEval.terminationHoldActive) {
      availabilityStatus = 'awaiting_retake_authorization';
    } else if (!isUnlimited && attemptsUsed >= effectiveMaxAttempts) {
      availabilityStatus = 'attempts_exhausted';
    } else if (latestAttempt) {
      availabilityStatus = 'completed';
    }

    const latestTs = latestAttempt?.submittedAt || latestAttempt?.startedAt || null;

    return {
      id: examRow.id,
      title: examRow.title,
      description: examRow.description ?? null,
      department_id: mappedDept.id,
      department_code: mappedDept.code,
      department_name: mappedDept.name,
      exam_type: examRow.examType,
      course_id: course?.id ?? null,
      course_code: course?.code ?? null,
      course_title: course?.title ?? null,
      exam_year: Number(examRow.examYear),
      duration_minutes: Number(examRow.durationMinutes),
      total_questions: Number(examRow.totalQuestions),
      max_attempts: maxAttempts,
      allow_unlimited_attempts: isUnlimited,
      result_review_mode: normalizeResultReviewMode(examRow.resultReviewMode),
      authorized_extra_attempts: authorizedExtra,
      effective_max_attempts: effectiveMaxAttempts,
      passing_score: Number(examRow.passingScore),
      attempts_used: attemptsUsed,
      in_progress_attempt_id: activeAttempt?.id ?? null,
      latest_attempt_id: latestAttempt?.id ?? null,
      latest_attempt_status: latestAttempt?.status ?? null,
      latest_attempt_date:
        latestTs instanceof Date
          ? latestTs.toISOString()
          : latestTs
            ? String(latestTs)
            : null,
      latest_percentage:
        latestAttempt?.percentage !== null && latestAttempt?.percentage !== undefined
          ? Number(latestAttempt.percentage)
          : null,
      latest_passed:
        latestAttempt?.passed !== null && latestAttempt?.passed !== undefined
          ? Boolean(latestAttempt.passed)
          : null,
      can_start: retakeEval.canStartNewAttempt,
      termination_hold_active: retakeEval.terminationHoldActive,
      termination_retake_authorized: retakeEval.terminationRetakeAuthorized,
      availability_status: availabilityStatus,
    };
  });

  return { department: mappedDept, exams: availableExams };
}

/**
 * Retrieve attempt history strictly scoped to the authenticated student.
 */
export async function fetchAttemptHistoryForStudent(
  studentId: string
): Promise<ExamAttemptWithExam[]> {
  await syncExpiredAttemptsForStudent(studentId);

  const attemptRows = await mysqlDb
    .select()
    .from(examAttempts)
    .where(eq(examAttempts.studentId, studentId))
    .orderBy(desc(examAttempts.createdAt), desc(examAttempts.attemptNumber));

  if (attemptRows.length === 0) {
    return [];
  }

  const examIds = Array.from(new Set(attemptRows.map((a) => a.examId)));
  const attemptIds = attemptRows.map((a) => a.id);

  const [examRows, answerAggRows] = await Promise.all([
    mysqlDb.select().from(exams).where(inArray(exams.id, examIds)),
    mysqlDb
      .select({
        attemptId: studentAnswers.attemptId,
        total: count(),
      })
      .from(studentAnswers)
      .where(inArray(studentAnswers.attemptId, attemptIds))
      .groupBy(studentAnswers.attemptId),
  ]);

  const deptIds = Array.from(new Set(examRows.map((e) => e.departmentId)));
  const courseIds = Array.from(
    new Set(examRows.map((e) => e.courseId).filter((id): id is string => Boolean(id)))
  );

  const [deptRows, courseRows] = await Promise.all([
    deptIds.length > 0
      ? mysqlDb.select().from(departments).where(inArray(departments.id, deptIds))
      : Promise.resolve([]),
    courseIds.length > 0
      ? mysqlDb.select().from(courses).where(inArray(courses.id, courseIds))
      : Promise.resolve([]),
  ]);

  const examMap = new Map(examRows.map((e) => [e.id, e]));
  const deptMap = new Map(deptRows.map((d) => [d.id, d]));
  const courseMap = new Map(courseRows.map((c) => [c.id, c]));
  const answerCountByAttempt = new Map<string, number>();
  for (const row of answerAggRows) {
    answerCountByAttempt.set(row.attemptId, Number(row.total));
  }

  return attemptRows
    .map((attRow) => {
      const exam = examMap.get(attRow.examId);
      if (!exam) return null;
      const dept = deptMap.get(exam.departmentId);
      const course = exam.courseId ? courseMap.get(exam.courseId) : undefined;
      const mapped = mapExamAttemptRow(attRow);
      return {
        ...mapped,
        exam_title: exam.title,
        exam_type: exam.examType,
        exam_year: Number(exam.examYear),
        duration_minutes: Number(exam.durationMinutes),
        total_questions: Number(exam.totalQuestions),
        passing_score: Number(exam.passingScore),
        max_attempts: Number(exam.maxAttempts),
        allow_unlimited_attempts: Boolean(exam.allowUnlimitedAttempts),
        result_review_mode: normalizeResultReviewMode(exam.resultReviewMode),
        department_code: dept?.code ?? null,
        department_name: dept?.name ?? null,
        course_code: course?.code ?? null,
        course_title: course?.title ?? null,
        answered_count: answerCountByAttempt.get(mapped.id) ?? 0,
      };
    })
    .filter((item): item is ExamAttemptWithExam => item !== null);
}

/**
 * Retrieve a single attempt result strictly owned by `studentId`.
 */
export async function fetchAttemptDetailForStudent(
  studentId: string,
  attemptId: string
): Promise<{ attempt: ExamAttemptWithExam | null; error?: string }> {
  await syncExpiredAttemptsForStudent(studentId);

  const [attemptRow] = await mysqlDb
    .select()
    .from(examAttempts)
    .where(eq(examAttempts.id, attemptId))
    .limit(1);

  if (!attemptRow) {
    return { attempt: null, error: 'Examination attempt not found.' };
  }

  if (attemptRow.studentId !== studentId) {
    return {
      attempt: null,
      error: 'Unauthorized: You may only view your own examination attempts.',
    };
  }

  const [[examRow], answerRows] = await Promise.all([
    mysqlDb.select().from(exams).where(eq(exams.id, attemptRow.examId)).limit(1),
    mysqlDb
      .select({ id: studentAnswers.id })
      .from(studentAnswers)
      .where(eq(studentAnswers.attemptId, attemptId)),
  ]);

  if (!examRow) {
    return { attempt: null, error: 'Associated examination not found.' };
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

  const mapped = mapExamAttemptRow(attemptRow);
  return {
    attempt: {
      ...mapped,
      exam_title: examRow.title,
      exam_type: examRow.examType,
      exam_year: Number(examRow.examYear),
      duration_minutes: Number(examRow.durationMinutes),
      total_questions: Number(examRow.totalQuestions),
      passing_score: Number(examRow.passingScore),
      max_attempts: Number(examRow.maxAttempts),
      allow_unlimited_attempts: Boolean(examRow.allowUnlimitedAttempts),
      result_review_mode: normalizeResultReviewMode(examRow.resultReviewMode),
      department_code: deptRow?.code ?? null,
      department_name: deptRow?.name ?? null,
      course_code: courseRow?.code ?? null,
      course_title: courseRow?.title ?? null,
      answered_count: answerRows.length,
    },
  };
}

export interface ToggleFlagOperationResult {
  success?: boolean;
  flagged?: boolean;
  flaggedQuestionIds?: string[];
  expired?: boolean;
  terminated?: boolean;
  attemptId?: string;
  error?: string;
}

/**
 * Toggle review flag state for a single question inside an active student attempt.
 * Strictly isolated from `student_answers` so unanswered question counts remain exact.
 */
export async function toggleQuestionFlagForAttempt(
  attemptId: string,
  studentId: string,
  questionId: string,
  flagged: boolean
): Promise<ToggleFlagOperationResult> {
  if (!attemptId || !questionId) {
    return { error: 'Attempt and question identifiers are required.' };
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

    if (lockedAttempt.studentId !== studentId) {
      return { error: 'Unauthorized: You cannot modify another student’s examination flags.' };
    }

    if (lockedAttempt.status === 'terminated') {
      return {
        terminated: true,
        attemptId: lockedAttempt.id,
        error:
          'This examination attempt was terminated due to integrity violations and flags cannot be changed.',
      };
    }

    if (lockedAttempt.status !== 'in_progress') {
      return {
        error: 'This examination attempt has already ended and flags cannot be changed.',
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
        error: 'Examination time has expired.',
      };
    }

    const [questionRow] = await tx
      .select({ id: questions.id })
      .from(questions)
      .where(and(eq(questions.id, questionId), eq(questions.examId, lockedAttempt.examId)))
      .limit(1);

    if (!questionRow) {
      return {
        error: 'Invalid question: This question does not belong to the active examination.',
      };
    }

    if (flagged) {
      await tx
        .insert(studentQuestionFlags)
        .values({
          id: randomUUID(),
          attemptId: lockedAttempt.id,
          questionId: questionRow.id,
        })
        .onDuplicateKeyUpdate({
          set: { questionId: questionRow.id },
        });
    } else {
      await tx
        .delete(studentQuestionFlags)
        .where(
          and(
            eq(studentQuestionFlags.attemptId, lockedAttempt.id),
            eq(studentQuestionFlags.questionId, questionRow.id)
          )
        );
    }

    const flagRows = await tx
      .select({ questionId: studentQuestionFlags.questionId })
      .from(studentQuestionFlags)
      .where(eq(studentQuestionFlags.attemptId, lockedAttempt.id));

    return {
      success: true,
      flagged,
      flaggedQuestionIds: flagRows.map((f) => f.questionId),
    };
  });

  if (needsExpirationFinalize) {
    await evaluateAndFinalizeAttempt(attemptId, {
      studentId,
      mode: 'expire_if_overdue',
    });
  }

  return txResult;
}

export interface RecordViolationOperationResult {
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

/**
 * Record an auditable examination integrity event on an active attempt.
 * Enforces the Three-Strike Policy atomically inside a row-locked transaction:
 *  - Strike 1: Warning 1 (`warned`)
 *  - Strike 2: Final Warning 2 (`flagged_review`)
 *  - Strike 3: Immediate Termination (`status = 'terminated'`, immutable `admin_activity_logs` audit entry)
 */
export async function recordViolationForAttempt(
  attemptId: string,
  studentId: string,
  input: {
    eventType: ViolationEventType;
    clientEventId: string;
    details?: string;
    policyOverride?: Partial<IntegrityPolicySummary>;
  }
): Promise<RecordViolationOperationResult> {
  if (!attemptId) {
    return { error: 'Attempt ID is required.' };
  }
  if (!isValidViolationEventType(input.eventType)) {
    return { error: 'Invalid integrity violation event type.' };
  }

  const normalizedClientEventId = (input.clientEventId || '').trim().slice(0, 64);
  if (!/^[a-zA-Z0-9_-]{6,64}$/.test(normalizedClientEventId)) {
    return { error: 'Invalid violation event identifier.' };
  }

  const sanitizedDetails = input.details
    ? input.details.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 500)
    : null;

  const policy = getIntegrityPolicy(input.policyOverride);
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

    if (lockedAttempt.studentId !== studentId) {
      return {
        error: 'Unauthorized: You cannot record events on another student’s attempt.',
      };
    }

    if (lockedAttempt.status === 'terminated') {
      return {
        success: false,
        terminated: true,
        deduplicated: true,
        violationCount: Number(lockedAttempt.violationCount ?? 3),
        integrityStatus: 'terminated' as IntegrityStatus,
        warningLevel: 'terminated_3' as WarningLevel,
        terminationReason: lockedAttempt.terminationReason ?? null,
        finalizedAttemptId: lockedAttempt.id,
        autoSubmitted: false,
        policy,
        error:
          lockedAttempt.terminationReason ||
          'This examination attempt has already been terminated due to integrity violations.',
      };
    }

    if (lockedAttempt.status !== 'in_progress') {
      return {
        success: true,
        deduplicated: true,
        violationCount: Number(lockedAttempt.violationCount ?? 0),
        integrityStatus: lockedAttempt.integrityStatus ?? 'clean',
        finalizedAttemptId: lockedAttempt.id,
        policy,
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
        policy,
        error: 'Examination time has expired.',
      };
    }

    // Deduplicate identical clientEventId retries cleanly
    const [existingEvent] = await tx
      .select({ id: examViolationEvents.id })
      .from(examViolationEvents)
      .where(
        and(
          eq(examViolationEvents.attemptId, lockedAttempt.id),
          eq(examViolationEvents.clientEventId, normalizedClientEventId)
        )
      )
      .limit(1);

    if (existingEvent) {
      return {
        success: true,
        deduplicated: true,
        violationCount: Number(lockedAttempt.violationCount ?? 0),
        integrityStatus: lockedAttempt.integrityStatus ?? 'clean',
        autoSubmitted: false,
        terminated: false,
        policy,
      };
    }

    // Anti-flood protection: cap at 10 events per 10 seconds and 100 events total per attempt
    const tenSecondsAgo = new Date(serverNow.getTime() - 10_000);
    const [[{ recentCount }], [{ totalEvents }]] = await Promise.all([
      tx
        .select({ recentCount: count() })
        .from(examViolationEvents)
        .where(
          and(
            eq(examViolationEvents.attemptId, lockedAttempt.id),
            gte(examViolationEvents.occurredAt, tenSecondsAgo)
          )
        ),
      tx
        .select({ totalEvents: count() })
        .from(examViolationEvents)
        .where(eq(examViolationEvents.attemptId, lockedAttempt.id)),
    ]);

    if (Number(recentCount) >= 10 || Number(totalEvents) >= 100) {
      return {
        success: true,
        deduplicated: true,
        rateLimited: true,
        violationCount: Number(lockedAttempt.violationCount ?? 0),
        integrityStatus: lockedAttempt.integrityStatus ?? 'clean',
        autoSubmitted: false,
        terminated: false,
        policy,
      };
    }

    try {
      await tx.insert(examViolationEvents).values({
        id: randomUUID(),
        attemptId: lockedAttempt.id,
        studentId: lockedAttempt.studentId,
        eventType: input.eventType,
        clientEventId: normalizedClientEventId,
        details: sanitizedDetails,
        occurredAt: serverNow,
      });
    } catch (insertErr: unknown) {
      if (isDuplicateKeyError(insertErr)) {
        return {
          success: true,
          deduplicated: true,
          violationCount: Number(lockedAttempt.violationCount ?? 0),
          integrityStatus: lockedAttempt.integrityStatus ?? 'clean',
          autoSubmitted: false,
          terminated: false,
          policy,
        };
      }
      throw insertErr;
    }

    const nextCount = Number(lockedAttempt.violationCount ?? 0) + 1;
    const evaluation = evaluateIntegrityState(nextCount, policy);
    const warningMessage = buildStrikeWarningMessage(nextCount, input.eventType, policy);

    if (evaluation.shouldTerminate) {
      const eventLabel = getViolationEventLabel(input.eventType);
      const terminationReason = `Terminated on strike ${nextCount}/${policy.autoSubmitThreshold}: ${eventLabel}${sanitizedDetails ? ` — ${sanitizedDetails}` : ''}.`.slice(
        0,
        500
      );

      const [studentProf] = await tx
        .select({
          email: profiles.email,
          fullName: profiles.fullName,
        })
        .from(profiles)
        .where(eq(profiles.id, lockedAttempt.studentId))
        .limit(1);

      const updateRes = await tx
        .update(examAttempts)
        .set({
          violationCount: nextCount,
          integrityStatus: 'terminated',
          status: 'terminated',
          submittedAt: serverNow,
          terminationReason,
          earnedMarks: null,
          maxMarks: null,
          percentage: null,
          passed: false,
        })
        .where(
          and(
            eq(examAttempts.id, lockedAttempt.id),
            eq(examAttempts.status, 'in_progress')
          )
        );

      const affected = Number((updateRes as unknown as Array<{ affectedRows?: number }>)[0]?.affectedRows ?? 1);
      if (affected === 1) {
        await tx.insert(adminActivityLogs).values({
          id: generateMonotonicAuditId(),
          adminId: null,
          adminEmail: studentProf?.email ?? 'integrity-monitor@exitexam.local',
          adminName: studentProf
            ? `Integrity Monitor (${studentProf.fullName})`
            : 'System Integrity Monitor',
          actionType: 'exam_attempt_terminated',
          entityType: 'exam_attempt',
          entityId: lockedAttempt.id,
          details: {
            attemptId: lockedAttempt.id,
            examId: lockedAttempt.examId,
            studentId: lockedAttempt.studentId,
            attemptNumber: Number(lockedAttempt.attemptNumber),
            violationCount: nextCount,
            triggerEventType: input.eventType,
            clientEventId: normalizedClientEventId,
            terminationReason,
          },
        });
      }

      return {
        success: true,
        deduplicated: false,
        violationCount: nextCount,
        integrityStatus: 'terminated' as IntegrityStatus,
        warningLevel: 'terminated_3' as WarningLevel,
        warningMessage,
        terminationReason,
        terminated: true,
        autoSubmitted: true,
        finalizedAttemptId: lockedAttempt.id,
        policy,
      };
    }

    await tx
      .update(examAttempts)
      .set({
        violationCount: nextCount,
        integrityStatus: evaluation.integrityStatus,
      })
      .where(
        and(
          eq(examAttempts.id, lockedAttempt.id),
          eq(examAttempts.status, 'in_progress')
        )
      );

    return {
      success: true,
      deduplicated: false,
      violationCount: nextCount,
      integrityStatus: evaluation.integrityStatus,
      warningLevel: evaluation.warningLevel,
      warningMessage,
      terminated: false,
      autoSubmitted: false,
      policy,
    };
  });

  if (needsExpirationFinalize) {
    await evaluateAndFinalizeAttempt(attemptId, {
      studentId,
      mode: 'expire_if_overdue',
    });
    return { ...txResult, finalizedAttemptId: attemptId };
  }

  return txResult;
}

const REVIEW_OPTION_ORDER: OptionKey[] = ['A', 'B', 'C', 'D'];

/**
 * Retrieve post-submission question review strictly scoped to `studentId` and filtered
 * server-side according to the authoritative `exams.result_review_mode` stored in MySQL.
 *
 * Security guarantees:
 *   - Ownership verified (`attemptRow.studentId === studentId`).
 *   - Denied for `in_progress` attempts (zero answer leakage mid-exam).
 *   - Denied for `terminated` attempts (ungraded integrity terminations).
 *   - Mode 1 (`no_review`): does NOT query questions, options, or answers.
 *   - Mode 2 (`review_without_answers`): never selects `explanation` or `questionOptions.isCorrect`
 *     and constructs DTOs WITHOUT `is_submitted_correct`, `earned_points`, `correct_option_id`,
 *     `correct_option_key`, `is_correct` on options, or `explanation`.
 *   - Mode 3 (`review_with_answers`): includes correct option key/id and explanation.
 */
export async function fetchAttemptReviewForStudent(
  studentId: string,
  attemptId: string
): Promise<{ review: StudentAttemptReviewResult | null; error?: string }> {
  if (!attemptId) {
    return { review: null, error: 'Attempt identifier is required.' };
  }

  await syncExpiredAttemptsForStudent(studentId);

  const [attemptRow] = await mysqlDb
    .select({
      id: examAttempts.id,
      examId: examAttempts.examId,
      studentId: examAttempts.studentId,
      status: examAttempts.status,
    })
    .from(examAttempts)
    .where(eq(examAttempts.id, attemptId))
    .limit(1);

  if (!attemptRow) {
    return { review: null, error: 'Examination attempt not found.' };
  }

  if (attemptRow.studentId !== studentId) {
    return {
      review: null,
      error: 'Unauthorized: You may only review your own examination attempts.',
    };
  }

  if (attemptRow.status === 'in_progress') {
    return {
      review: null,
      error: 'Post-submission review is unavailable while an examination attempt is in progress.',
    };
  }

  if (attemptRow.status === 'terminated') {
    return {
      review: {
        mode: 'no_review',
        allowed: false,
        questions: [],
        message: 'Post-submission question review is unavailable for terminated attempts.',
      },
    };
  }

  const [examRow] = await mysqlDb
    .select({
      id: exams.id,
      resultReviewMode: exams.resultReviewMode,
    })
    .from(exams)
    .where(eq(exams.id, attemptRow.examId))
    .limit(1);

  if (!examRow) {
    return { review: null, error: 'Associated examination not found.' };
  }

  const mode = normalizeResultReviewMode(examRow.resultReviewMode);

  // Mode 1: Fail-closed — do not even query questions, options, or student answers.
  if (mode === 'no_review') {
    return {
      review: {
        mode: 'no_review',
        allowed: false,
        questions: [],
        message: getResultReviewModeMeta('no_review').studentSummary,
      },
    };
  }

  const includeCorrectAnswers = mode === 'review_with_answers';

  const questionRows: Array<{
    id: string;
    questionOrder: number;
    questionText: string;
    points: string;
    explanation?: string | null;
  }> = includeCorrectAnswers
    ? await mysqlDb
        .select({
          id: questions.id,
          questionOrder: questions.questionOrder,
          questionText: questions.questionText,
          points: questions.points,
          explanation: questions.explanation,
        })
        .from(questions)
        .where(eq(questions.examId, examRow.id))
        .orderBy(asc(questions.questionOrder), asc(questions.createdAt))
    : await mysqlDb
        .select({
          id: questions.id,
          questionOrder: questions.questionOrder,
          questionText: questions.questionText,
          points: questions.points,
        })
        .from(questions)
        .where(eq(questions.examId, examRow.id))
        .orderBy(asc(questions.questionOrder), asc(questions.createdAt));

  if (questionRows.length === 0) {
    return includeCorrectAnswers
      ? { review: { mode: 'review_with_answers', allowed: true, questions: [] } }
      : { review: { mode: 'review_without_answers', allowed: true, questions: [] } };
  }

  const questionIds = questionRows.map((q) => q.id);

  if (includeCorrectAnswers) {
    const [optionRows, answerRows] = await Promise.all([
      mysqlDb
        .select({
          id: questionOptions.id,
          questionId: questionOptions.questionId,
          optionKey: questionOptions.optionKey,
          optionText: questionOptions.optionText,
          isCorrect: questionOptions.isCorrect,
        })
        .from(questionOptions)
        .where(inArray(questionOptions.questionId, questionIds)),
      mysqlDb
        .select({
          questionId: studentAnswers.questionId,
          selectedOptionId: studentAnswers.selectedOptionId,
          selectedOptionKey: studentAnswers.selectedOptionKey,
        })
        .from(studentAnswers)
        .where(eq(studentAnswers.attemptId, attemptRow.id)),
    ]);

    const optionsByQuestion = new Map<string, (typeof optionRows)>();
    for (const opt of optionRows) {
      const list = optionsByQuestion.get(opt.questionId) ?? [];
      list.push(opt);
      optionsByQuestion.set(opt.questionId, list);
    }

    const answerByQuestion = new Map(answerRows.map((a) => [a.questionId, a]));

    const fullQuestions: StudentReviewQuestionWithAnswers[] = questionRows.map((q) => {
      const sortedOpts = [...(optionsByQuestion.get(q.id) ?? [])].sort(
        (a, b) =>
          REVIEW_OPTION_ORDER.indexOf(a.optionKey) -
          REVIEW_OPTION_ORDER.indexOf(b.optionKey)
      );
      const ans = answerByQuestion.get(q.id) ?? null;
      const submittedOpt = ans?.selectedOptionId
        ? sortedOpts.find((o) => o.id === ans.selectedOptionId) ?? null
        : null;
      const correctOpt = sortedOpts.find((o) => Boolean(o.isCorrect)) ?? null;
      const isSubmittedCorrect = Boolean(
        submittedOpt && correctOpt && submittedOpt.id === correctOpt.id
      );
      const qPoints = Number(q.points);
      const optionsWithAnswer: StudentReviewOptionWithAnswer[] = sortedOpts.map((opt) => ({
        id: opt.id,
        option_key: opt.optionKey,
        option_text: opt.optionText,
        is_correct: Boolean(opt.isCorrect),
      }));

      return {
        id: q.id,
        question_order: Number(q.questionOrder),
        question_text: q.questionText,
        points: qPoints,
        options: optionsWithAnswer,
        submitted_option_id: submittedOpt?.id ?? null,
        submitted_option_key: submittedOpt?.optionKey ?? ans?.selectedOptionKey ?? null,
        answered: Boolean(submittedOpt),
        is_submitted_correct: isSubmittedCorrect,
        earned_points: isSubmittedCorrect ? qPoints : 0,
        correct_option_id: correctOpt?.id ?? null,
        correct_option_key: correctOpt?.optionKey ?? null,
        explanation: 'explanation' in q ? (q.explanation ?? null) : null,
      };
    });

    return {
      review: {
        mode: 'review_with_answers',
        allowed: true,
        questions: fullQuestions,
      },
    };
  }

  // Mode 2: Do not select `questionOptions.isCorrect` or calculate correctness internally.
  // Strictly omit `is_submitted_correct`, `earned_points`, `is_correct`, `correct_option_id`,
  // `correct_option_key`, and `explanation`.
  const [optionRows, answerRows] = await Promise.all([
    mysqlDb
      .select({
        id: questionOptions.id,
        questionId: questionOptions.questionId,
        optionKey: questionOptions.optionKey,
        optionText: questionOptions.optionText,
      })
      .from(questionOptions)
      .where(inArray(questionOptions.questionId, questionIds)),
    mysqlDb
      .select({
        questionId: studentAnswers.questionId,
        selectedOptionId: studentAnswers.selectedOptionId,
        selectedOptionKey: studentAnswers.selectedOptionKey,
      })
      .from(studentAnswers)
      .where(eq(studentAnswers.attemptId, attemptRow.id)),
  ]);

  const optionsByQuestion = new Map<string, (typeof optionRows)>();
  for (const opt of optionRows) {
    const list = optionsByQuestion.get(opt.questionId) ?? [];
    list.push(opt);
    optionsByQuestion.set(opt.questionId, list);
  }

  const answerByQuestion = new Map(answerRows.map((a) => [a.questionId, a]));

  const redactedQuestions: StudentReviewQuestionWithoutAnswers[] = questionRows.map((q) => {
    const sortedOpts = [...(optionsByQuestion.get(q.id) ?? [])].sort(
      (a, b) =>
        REVIEW_OPTION_ORDER.indexOf(a.optionKey) -
        REVIEW_OPTION_ORDER.indexOf(b.optionKey)
    );
    const ans = answerByQuestion.get(q.id) ?? null;
    const submittedOpt = ans?.selectedOptionId
      ? sortedOpts.find((o) => o.id === ans.selectedOptionId) ?? null
      : null;
    const baseOptions: StudentReviewOptionBase[] = sortedOpts.map((opt) => ({
      id: opt.id,
      option_key: opt.optionKey,
      option_text: opt.optionText,
    }));

    return {
      id: q.id,
      question_order: Number(q.questionOrder),
      question_text: q.questionText,
      points: Number(q.points),
      options: baseOptions,
      submitted_option_id: submittedOpt?.id ?? null,
      submitted_option_key: submittedOpt?.optionKey ?? ans?.selectedOptionKey ?? null,
      answered: Boolean(submittedOpt),
    };
  });

  return {
    review: {
      mode: 'review_without_answers',
      allowed: true,
      questions: redactedQuestions,
    },
  };
}
