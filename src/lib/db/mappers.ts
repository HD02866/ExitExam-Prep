import { normalizeResultReviewMode } from '@/lib/result-review';
import type {
  MySqlProfile,
  MySqlDepartment,
  MySqlCourse,
} from '@/db/schema/mysql/academic';
import type { MySqlAdminActivityLog } from '@/db/schema/mysql/audit';
import type {
  MySqlExam,
  MySqlQuestion,
  MySqlQuestionOption,
} from '@/db/schema/mysql/exams';
import type {
  MySqlExamAttempt,
  MySqlStudentAnswer,
  MySqlStudentQuestionFlag,
  MySqlExamViolationEvent,
  MySqlExamRetakeAuthorization,
} from '@/db/schema/mysql/attempts';
import type {
  Profile,
  Department,
  Course,
  AdminActivityLog,
  Exam,
  Question,
  QuestionOption,
  ExamAttempt,
  StudentAnswer,
  StudentQuestionFlag,
  ExamViolationEvent,
  ExamRetakeAuthorization,
  StudentSafeOption,
  StudentSafeQuestion,
  OptionKey,
  Json,
} from '@/types/database.types';

function toIsoTimestamp(value: Date | string): string {
  if (value instanceof Date) {
    return value.toISOString();
  }
  return String(value);
}

function normalizeJsonValue(value: unknown): Json {
  if (value === null || value === undefined) {
    return {};
  }
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as Json;
    } catch {
      return value;
    }
  }
  return value as Json;
}

export function mapProfileRow(row: MySqlProfile): Profile {
  return {
    id: row.id,
    full_name: row.fullName,
    email: row.email,
    role: row.role,
    department_id: row.departmentId ?? null,
    account_status: row.accountStatus,
    created_at: toIsoTimestamp(row.createdAt),
    updated_at: toIsoTimestamp(row.updatedAt),
  };
}

export function mapDepartmentRow(row: MySqlDepartment): Department {
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    description: row.description ?? null,
    is_active: Boolean(row.isActive),
    created_at: toIsoTimestamp(row.createdAt),
    updated_at: toIsoTimestamp(row.updatedAt),
  };
}

export function mapCourseRow(row: MySqlCourse): Course {
  return {
    id: row.id,
    code: row.code,
    title: row.title,
    description: row.description ?? null,
    department_id: row.departmentId,
    is_active: Boolean(row.isActive),
    created_at: toIsoTimestamp(row.createdAt),
    updated_at: toIsoTimestamp(row.updatedAt),
  };
}

export function mapAdminActivityLogRow(row: MySqlAdminActivityLog): AdminActivityLog {
  return {
    id: row.id,
    admin_id: row.adminId ?? null,
    admin_email: row.adminEmail,
    admin_name: row.adminName,
    action_type: row.actionType,
    entity_type: row.entityType,
    entity_id: row.entityId ?? null,
    details: normalizeJsonValue(row.details),
    created_at: toIsoTimestamp(row.createdAt),
  };
}

export function mapExamRow(row: MySqlExam): Exam {
  return {
    id: row.id,
    title: row.title,
    description: row.description ?? null,
    department_id: row.departmentId,
    exam_type: row.examType,
    course_id: row.courseId ?? null,
    exam_year: Number(row.examYear),
    duration_minutes: Number(row.durationMinutes),
    total_questions: Number(row.totalQuestions),
    max_attempts: Number(row.maxAttempts),
    allow_unlimited_attempts: Boolean(row.allowUnlimitedAttempts),
    result_review_mode: normalizeResultReviewMode(row.resultReviewMode),
    passing_score: Number(row.passingScore),
    status: row.status,
    created_by: row.createdBy,
    created_at: toIsoTimestamp(row.createdAt),
    updated_at: toIsoTimestamp(row.updatedAt),
  };
}

export function mapQuestionRow(row: MySqlQuestion): Question {
  return {
    id: row.id,
    exam_id: row.examId,
    question_text: row.questionText,
    question_order: Number(row.questionOrder),
    explanation: row.explanation ?? null,
    points: Number(row.points),
    created_at: toIsoTimestamp(row.createdAt),
    updated_at: toIsoTimestamp(row.updatedAt),
  };
}

export function mapQuestionOptionRow(row: MySqlQuestionOption): QuestionOption {
  return {
    id: row.id,
    question_id: row.questionId,
    option_key: row.optionKey,
    option_text: row.optionText,
    is_correct: Boolean(row.isCorrect),
    created_at: toIsoTimestamp(row.createdAt),
    updated_at: toIsoTimestamp(row.updatedAt),
  };
}

export function mapExamAttemptRow(row: MySqlExamAttempt): ExamAttempt {
  return {
    id: row.id,
    exam_id: row.examId,
    student_id: row.studentId,
    attempt_number: Number(row.attemptNumber),
    status: row.status,
    started_at: toIsoTimestamp(row.startedAt),
    deadline_at: toIsoTimestamp(row.deadlineAt),
    submitted_at: row.submittedAt ? toIsoTimestamp(row.submittedAt) : null,
    earned_marks: row.earnedMarks !== null && row.earnedMarks !== undefined ? Number(row.earnedMarks) : null,
    max_marks: row.maxMarks !== null && row.maxMarks !== undefined ? Number(row.maxMarks) : null,
    percentage: row.percentage !== null && row.percentage !== undefined ? Number(row.percentage) : null,
    passed: row.passed !== null && row.passed !== undefined ? Boolean(row.passed) : null,
    violation_count: Number(row.violationCount ?? 0),
    integrity_status: row.integrityStatus ?? 'clean',
    termination_reason: row.terminationReason ?? null,
    created_at: toIsoTimestamp(row.createdAt),
    updated_at: toIsoTimestamp(row.updatedAt),
  };
}

export function mapStudentQuestionFlagRow(row: MySqlStudentQuestionFlag): StudentQuestionFlag {
  return {
    id: row.id,
    attempt_id: row.attemptId,
    question_id: row.questionId,
    created_at: toIsoTimestamp(row.createdAt),
  };
}

export function mapExamViolationEventRow(row: MySqlExamViolationEvent): ExamViolationEvent {
  return {
    id: row.id,
    attempt_id: row.attemptId,
    student_id: row.studentId,
    event_type: row.eventType,
    client_event_id: row.clientEventId,
    details: row.details ?? null,
    occurred_at: toIsoTimestamp(row.occurredAt),
  };
}

export function mapExamRetakeAuthorizationRow(
  row: MySqlExamRetakeAuthorization
): ExamRetakeAuthorization {
  return {
    id: row.id,
    exam_id: row.examId,
    student_id: row.studentId,
    source_attempt_id: row.sourceAttemptId ?? null,
    authorized_by: row.authorizedBy ?? null,
    authorized_by_name: row.authorizedByName,
    authorized_by_email: row.authorizedByEmail,
    authorized_by_role: row.authorizedByRole,
    additional_attempts: Number(row.additionalAttempts),
    reason: row.reason,
    revoked_at: row.revokedAt ? toIsoTimestamp(row.revokedAt) : null,
    revoked_by: row.revokedBy ?? null,
    revoked_by_name: row.revokedByName ?? null,
    revoked_by_email: row.revokedByEmail ?? null,
    revocation_reason: row.revocationReason ?? null,
    created_at: toIsoTimestamp(row.createdAt),
  };
}

export function mapStudentAnswerRow(row: MySqlStudentAnswer): StudentAnswer {
  return {
    id: row.id,
    attempt_id: row.attemptId,
    question_id: row.questionId,
    selected_option_id: row.selectedOptionId ?? null,
    selected_option_key: row.selectedOptionKey ?? null,
    saved_at: toIsoTimestamp(row.savedAt),
    updated_at: toIsoTimestamp(row.updatedAt),
  };
}

const SAFE_OPTION_ORDER: OptionKey[] = ['A', 'B', 'C', 'D'];

/**
 * Dedicated student-safe question mapper.
 * Strictly omits `is_correct`, `correct_question_id`, and `explanation`.
 */
export function mapStudentSafeQuestion(
  question: Pick<MySqlQuestion, 'id' | 'examId' | 'questionText' | 'questionOrder' | 'points'>,
  options: Array<Pick<MySqlQuestionOption, 'id' | 'optionKey' | 'optionText'>>
): StudentSafeQuestion {
  const safeOptions: StudentSafeOption[] = [...options]
    .sort((a, b) => SAFE_OPTION_ORDER.indexOf(a.optionKey) - SAFE_OPTION_ORDER.indexOf(b.optionKey))
    .map((opt) => ({
      id: opt.id,
      option_key: opt.optionKey,
      option_text: opt.optionText,
    }));

  return {
    id: question.id,
    exam_id: question.examId,
    question_text: question.questionText,
    question_order: Number(question.questionOrder),
    points: Number(question.points),
    options: safeOptions,
  };
}
