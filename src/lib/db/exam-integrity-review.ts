import { asc, desc, eq, inArray } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { departments, profiles } from '@/db/schema/mysql/academic';
import { user } from '@/db/schema/mysql/auth';
import {
  examAttempts,
  examRetakeAuthorizations,
  examViolationEvents,
} from '@/db/schema/mysql/attempts';
import { exams } from '@/db/schema/mysql/exams';
import {
  getInstructorAssignedDepartments,
  verifyDepartmentAuthorization,
} from '@/lib/db/exams';
import type {
  AttemptStatus,
  IntegrityStatus,
  UserRole,
  ViolationEventType,
} from '@/types/database.types';

export interface IntegrityReviewEventItem {
  id: string;
  eventType: ViolationEventType;
  details: string | null;
  occurredAt: string;
}

export interface IntegrityReviewStudentStats {
  attemptsUsed: number;
  baseMaxAttempts: number;
  allowUnlimitedAttempts: boolean;
  authorizedExtraAttempts: number;
  effectiveMaxAttempts: number;
  hasActiveAttempt: boolean;
}

export interface IntegrityReviewAttemptItem {
  attemptId: string;
  examId: string;
  examTitle: string;
  departmentId: string;
  departmentCode: string;
  departmentName: string;
  attemptNumber: number;
  status: AttemptStatus;
  integrityStatus: IntegrityStatus;
  terminationReason: string | null;
  violationCount: number;
  percentage: number | null;
  passed: boolean | null;
  startedAt: string;
  submittedAt: string | null;
  student: {
    id: string;
    fullName: string;
    email: string;
    username: string | null;
  };
  studentStats: IntegrityReviewStudentStats;
  events: IntegrityReviewEventItem[];
}

export interface IntegrityRetakeAuthorizationItem {
  id: string;
  examId: string;
  examTitle: string;
  departmentId: string;
  departmentCode: string;
  studentId: string;
  studentName: string;
  studentEmail: string;
  sourceAttemptId: string | null;
  sourceAttemptNumber: number | null;
  authorizedBy: string | null;
  authorizedByName: string;
  authorizedByEmail: string;
  authorizedByRole: 'admin' | 'instructor';
  additionalAttempts: number;
  reason: string;
  revokedAt: string | null;
  revokedByName: string | null;
  revokedByEmail: string | null;
  revocationReason: string | null;
  canRevoke: boolean;
  createdAt: string;
}

export interface ExamIntegrityReviewData {
  examId: string;
  examTitle: string;
  departmentId: string;
  departmentCode: string;
  departmentName: string;
  examMaxAttempts: number;
  attempts: IntegrityReviewAttemptItem[];
  retakeAuthorizations: IntegrityRetakeAuthorizationItem[];
}

export interface IntegrityOverviewExamSummary {
  id: string;
  title: string;
  departmentId: string;
  departmentCode: string;
  departmentName: string;
  maxAttempts: number;
  totalAttempts: number;
  terminatedOrFlaggedCount: number;
}

export interface IntegrityOverviewData {
  exams: IntegrityOverviewExamSummary[];
  attempts: IntegrityReviewAttemptItem[];
  retakeAuthorizations: IntegrityRetakeAuthorizationItem[];
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

async function hydrateIntegrityDataset(
  examRows: Array<{
    id: string;
    title: string;
    departmentId: string;
    maxAttempts: number;
    allowUnlimitedAttempts?: boolean;
  }>,
  options: { includeStudentEmail?: boolean } = {}
): Promise<{
  attempts: IntegrityReviewAttemptItem[];
  retakeAuthorizations: IntegrityRetakeAuthorizationItem[];
  examMetaMap: Map<string, { code: string; name: string }>;
}> {
  const includeStudentEmail = options.includeStudentEmail !== false;
  if (examRows.length === 0) {
    return { attempts: [], retakeAuthorizations: [], examMetaMap: new Map() };
  }

  const examIds = examRows.map((e) => e.id);
  const deptIds = Array.from(new Set(examRows.map((e) => e.departmentId)));

  const [deptRows, attemptRows, retakeRows] = await Promise.all([
    deptIds.length > 0
      ? mysqlDb
          .select({ id: departments.id, code: departments.code, name: departments.name })
          .from(departments)
          .where(inArray(departments.id, deptIds))
      : Promise.resolve([]),
    mysqlDb
      .select({
        id: examAttempts.id,
        examId: examAttempts.examId,
        attemptNumber: examAttempts.attemptNumber,
        status: examAttempts.status,
        integrityStatus: examAttempts.integrityStatus,
        terminationReason: examAttempts.terminationReason,
        violationCount: examAttempts.violationCount,
        percentage: examAttempts.percentage,
        passed: examAttempts.passed,
        startedAt: examAttempts.startedAt,
        submittedAt: examAttempts.submittedAt,
        studentId: examAttempts.studentId,
      })
      .from(examAttempts)
      .where(inArray(examAttempts.examId, examIds))
      .orderBy(desc(examAttempts.violationCount), desc(examAttempts.startedAt)),
    mysqlDb
      .select()
      .from(examRetakeAuthorizations)
      .where(inArray(examRetakeAuthorizations.examId, examIds))
      .orderBy(desc(examRetakeAuthorizations.createdAt)),
  ]);

  const deptMap = new Map(deptRows.map((d) => [d.id, d]));
  const examMap = new Map(examRows.map((e) => [e.id, e]));
  const examMetaMap = new Map(
    deptRows.map((d) => [d.id, { code: d.code, name: d.name }])
  );

  const studentIds = Array.from(
    new Set([
      ...attemptRows.map((a) => a.studentId),
      ...retakeRows.map((r) => r.studentId),
    ])
  );
  const attemptIds = attemptRows.map((a) => a.id);

  const [studentRows, eventRows] = await Promise.all([
    studentIds.length > 0
      ? mysqlDb
          .select({
            id: profiles.id,
            fullName: profiles.fullName,
            email: profiles.email,
            username: user.username,
          })
          .from(profiles)
          .leftJoin(user, eq(user.id, profiles.id))
          .where(inArray(profiles.id, studentIds))
      : Promise.resolve([]),
    attemptIds.length > 0
      ? mysqlDb
          .select({
            id: examViolationEvents.id,
            attemptId: examViolationEvents.attemptId,
            eventType: examViolationEvents.eventType,
            details: examViolationEvents.details,
            occurredAt: examViolationEvents.occurredAt,
          })
          .from(examViolationEvents)
          .where(inArray(examViolationEvents.attemptId, attemptIds))
          .orderBy(asc(examViolationEvents.occurredAt))
      : Promise.resolve([]),
  ]);

  const studentMap = new Map(studentRows.map((s) => [s.id, s]));
  const eventsByAttempt = new Map<string, IntegrityReviewEventItem[]>();
  for (const ev of eventRows) {
    const list = eventsByAttempt.get(ev.attemptId) ?? [];
    list.push({
      id: ev.id,
      eventType: ev.eventType,
      details: ev.details ?? null,
      occurredAt: toIso(ev.occurredAt),
    });
    eventsByAttempt.set(ev.attemptId, list);
  }

  const attemptNumberMap = new Map(
    attemptRows.map((a) => [a.id, Number(a.attemptNumber)])
  );

  // Per-(student, exam) totals so retake authorization knows real attempt limits & active sessions
  const attemptCountByPair = new Map<string, number>();
  const activeAttemptByPair = new Map<string, boolean>();
  for (const att of attemptRows) {
    const key = `${att.studentId}:${att.examId}`;
    attemptCountByPair.set(key, (attemptCountByPair.get(key) ?? 0) + 1);
    if (att.status === 'in_progress') {
      activeAttemptByPair.set(key, true);
    }
  }

  const extraByPair = new Map<string, number>();
  for (const r of retakeRows) {
    if (r.revokedAt) continue;
    const key = `${r.studentId}:${r.examId}`;
    extraByPair.set(key, (extraByPair.get(key) ?? 0) + Number(r.additionalAttempts ?? 0));
  }

  const attempts: IntegrityReviewAttemptItem[] = attemptRows.map((att) => {
    const exam = examMap.get(att.examId)!;
    const dept = deptMap.get(exam.departmentId);
    const student = studentMap.get(att.studentId);
    const key = `${att.studentId}:${att.examId}`;
    const baseMax = Number(exam.maxAttempts);
    const extra = extraByPair.get(key) ?? 0;

    return {
      attemptId: att.id,
      examId: exam.id,
      examTitle: exam.title,
      departmentId: exam.departmentId,
      departmentCode: dept?.code ?? 'DEPT',
      departmentName: dept?.name ?? 'Department',
      attemptNumber: Number(att.attemptNumber),
      status: att.status,
      integrityStatus: att.integrityStatus,
      terminationReason: att.terminationReason ?? null,
      violationCount: Number(att.violationCount ?? 0),
      percentage:
        att.percentage !== null && att.percentage !== undefined
          ? Number(att.percentage)
          : null,
      passed: att.passed !== null && att.passed !== undefined ? Boolean(att.passed) : null,
      startedAt: toIso(att.startedAt),
      submittedAt: att.submittedAt ? toIso(att.submittedAt) : null,
      student: {
        id: att.studentId,
        fullName: student?.fullName || 'Unknown Student',
        email: includeStudentEmail ? student?.email || '' : '',
        username: student?.username ?? null,
      },
      studentStats: {
        attemptsUsed: attemptCountByPair.get(key) ?? 1,
        baseMaxAttempts: baseMax,
        allowUnlimitedAttempts: Boolean(exam.allowUnlimitedAttempts),
        authorizedExtraAttempts: extra,
        effectiveMaxAttempts: baseMax + extra,
        hasActiveAttempt: Boolean(activeAttemptByPair.get(key)),
      },
      events: eventsByAttempt.get(att.id) ?? [],
    };
  });

  const retakeAuthorizations: IntegrityRetakeAuthorizationItem[] = retakeRows.map((r) => {
    const exam = examMap.get(r.examId);
    const dept = exam ? deptMap.get(exam.departmentId) : undefined;
    const student = studentMap.get(r.studentId);
    const key = `${r.studentId}:${r.examId}`;
    const attemptsUsed = attemptCountByPair.get(key) ?? 0;
    const hasActive = Boolean(activeAttemptByPair.get(key));
    const currentExtra = extraByPair.get(key) ?? 0;
    const withoutThisMax =
      Number(exam?.maxAttempts ?? 1) + Math.max(0, currentExtra - Number(r.additionalAttempts ?? 0));
    const isRevoked = Boolean(r.revokedAt);
    const canRevoke =
      !isRevoked &&
      !hasActive &&
      (Boolean(exam?.allowUnlimitedAttempts) || attemptsUsed <= withoutThisMax);

    return {
      id: r.id,
      examId: r.examId,
      examTitle: exam?.title || 'Examination',
      departmentId: exam?.departmentId || '',
      departmentCode: dept?.code ?? 'DEPT',
      studentId: r.studentId,
      studentName: student?.fullName || 'Unknown Student',
      studentEmail: includeStudentEmail ? student?.email || '' : '',
      sourceAttemptId: r.sourceAttemptId ?? null,
      sourceAttemptNumber: r.sourceAttemptId
        ? attemptNumberMap.get(r.sourceAttemptId) ?? null
        : null,
      authorizedBy: r.authorizedBy ?? null,
      authorizedByName: r.authorizedByName,
      authorizedByEmail: r.authorizedByEmail,
      authorizedByRole: r.authorizedByRole,
      additionalAttempts: Number(r.additionalAttempts),
      reason: r.reason,
      revokedAt: r.revokedAt ? toIso(r.revokedAt) : null,
      revokedByName: r.revokedByName ?? null,
      revokedByEmail: r.revokedByEmail ?? null,
      revocationReason: r.revocationReason ?? null,
      canRevoke,
      createdAt: toIso(r.createdAt),
    };
  });

  return { attempts, retakeAuthorizations, examMetaMap };
}

/**
 * Fetch attempt integrity status, violation events, and retake authorizations for one exam.
 * Strictly enforces department authorization: Admins see all departments;
 * Instructors are restricted exclusively to examinations in assigned departments.
 */
export async function fetchExamIntegrityReview(
  examId: string,
  callerUserId: string,
  callerRole: UserRole
): Promise<{ data?: ExamIntegrityReviewData; error?: string }> {
  if (callerRole !== 'admin' && callerRole !== 'instructor') {
    return { error: 'Forbidden: Only administrators or instructors may review attempt integrity.' };
  }

  const [examRow] = await mysqlDb
    .select({
      id: exams.id,
      title: exams.title,
      departmentId: exams.departmentId,
      maxAttempts: exams.maxAttempts,
      allowUnlimitedAttempts: exams.allowUnlimitedAttempts,
    })
    .from(exams)
    .where(eq(exams.id, examId))
    .limit(1);

  if (!examRow) {
    return { error: 'Examination not found.' };
  }

  const isAuthorized = await verifyDepartmentAuthorization(
    callerUserId,
    callerRole,
    examRow.departmentId
  );

  if (!isAuthorized) {
    return {
      error: 'Unauthorized: You are only permitted to review examinations within your assigned departments.',
    };
  }

  const hydrated = await hydrateIntegrityDataset([examRow], {
    includeStudentEmail: false,
  });
  const deptMeta = hydrated.examMetaMap.get(examRow.departmentId);

  return {
    data: {
      examId: examRow.id,
      examTitle: examRow.title,
      departmentId: examRow.departmentId,
      departmentCode: deptMeta?.code ?? 'DEPT',
      departmentName: deptMeta?.name ?? 'Department',
      examMaxAttempts: Number(examRow.maxAttempts),
      attempts: hydrated.attempts,
      retakeAuthorizations: hydrated.retakeAuthorizations,
    },
  };
}

/**
 * Fetch cross-exam integrity attempts, violation events, and retake authorizations
 * scoped strictly by caller role & department assignments.
 */
export async function fetchIntegrityOverviewForReviewer(
  callerUserId: string,
  callerRole: UserRole
): Promise<{ data?: IntegrityOverviewData; error?: string }> {
  if (callerRole !== 'admin' && callerRole !== 'instructor') {
    return { error: 'Forbidden: Only administrators or instructors may access integrity reviews.' };
  }

  let examRows: Array<{
    id: string;
    title: string;
    departmentId: string;
    maxAttempts: number;
    allowUnlimitedAttempts: boolean;
  }> = [];

  if (callerRole === 'admin') {
    examRows = await mysqlDb
      .select({
        id: exams.id,
        title: exams.title,
        departmentId: exams.departmentId,
        maxAttempts: exams.maxAttempts,
        allowUnlimitedAttempts: exams.allowUnlimitedAttempts,
      })
      .from(exams)
      .orderBy(desc(exams.createdAt));
  } else {
    const assignedDepts = await getInstructorAssignedDepartments(callerUserId);
    const deptIds = assignedDepts.map((d) => d.id);
    if (deptIds.length > 0) {
      examRows = await mysqlDb
        .select({
          id: exams.id,
          title: exams.title,
          departmentId: exams.departmentId,
          maxAttempts: exams.maxAttempts,
          allowUnlimitedAttempts: exams.allowUnlimitedAttempts,
        })
        .from(exams)
        .where(inArray(exams.departmentId, deptIds))
        .orderBy(desc(exams.createdAt));
    }
  }

  const hydrated = await hydrateIntegrityDataset(examRows);

  const countByExam = new Map<string, { total: number; flagged: number }>();
  for (const att of hydrated.attempts) {
    const cur = countByExam.get(att.examId) ?? { total: 0, flagged: 0 };
    cur.total++;
    if (
      att.status === 'terminated' ||
      att.integrityStatus === 'terminated' ||
      att.integrityStatus === 'flagged_review' ||
      att.integrityStatus === 'auto_submitted' ||
      att.violationCount > 0
    ) {
      cur.flagged++;
    }
    countByExam.set(att.examId, cur);
  }

  const examSummaries: IntegrityOverviewExamSummary[] = examRows.map((e) => {
    const dept = hydrated.examMetaMap.get(e.departmentId);
    const counts = countByExam.get(e.id) ?? { total: 0, flagged: 0 };
    return {
      id: e.id,
      title: e.title,
      departmentId: e.departmentId,
      departmentCode: dept?.code ?? 'DEPT',
      departmentName: dept?.name ?? 'Department',
      maxAttempts: Number(e.maxAttempts),
      totalAttempts: counts.total,
      terminatedOrFlaggedCount: counts.flagged,
    };
  });

  return {
    data: {
      exams: examSummaries,
      attempts: hydrated.attempts,
      retakeAuthorizations: hydrated.retakeAuthorizations,
    },
  };
}
