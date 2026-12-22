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
import { evaluateRetakeAuthorizationState } from '@/lib/exam-integrity';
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
  terminationHoldActive: boolean;
  terminationRetakeAuthorized: boolean;
  isLatestAttempt: boolean;
  canAuthorizeRetake: boolean;
  authorizeBlockedReason: string | null;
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
  isConsumed: boolean;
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

  // Per-(student, exam) grouping so shared evaluateRetakeAuthorizationState drives all flags
  const attemptsByPair = new Map<string, typeof attemptRows>();
  for (const att of attemptRows) {
    const key = `${att.studentId}:${att.examId}`;
    const list = attemptsByPair.get(key) ?? [];
    list.push(att);
    attemptsByPair.set(key, list);
  }

  const grantsByPair = new Map<string, typeof retakeRows>();
  for (const r of retakeRows) {
    const key = `${r.studentId}:${r.examId}`;
    const list = grantsByPair.get(key) ?? [];
    list.push(r);
    grantsByPair.set(key, list);
  }

  const evalByPair = new Map<string, ReturnType<typeof evaluateRetakeAuthorizationState>>();
  for (const [key, pairAtts] of attemptsByPair.entries()) {
    const sampleExam = examMap.get(pairAtts[0].examId)!;
    const pairGrants = grantsByPair.get(key) ?? [];
    evalByPair.set(
      key,
      evaluateRetakeAuthorizationState({
        allowUnlimitedAttempts: Boolean(sampleExam.allowUnlimitedAttempts),
        maxAttempts: Number(sampleExam.maxAttempts),
        attempts: pairAtts.map((a) => ({
          id: a.id,
          attemptNumber: Number(a.attemptNumber),
          status: a.status,
          submittedAt: a.submittedAt,
        })),
        grants: pairGrants.map((g) => ({
          id: g.id,
          sourceAttemptId: g.sourceAttemptId ?? null,
          additionalAttempts: Number(g.additionalAttempts ?? 0),
          revokedAt: g.revokedAt,
          createdAt: g.createdAt,
        })),
      })
    );
  }

  const attempts: IntegrityReviewAttemptItem[] = attemptRows.map((att) => {
    const exam = examMap.get(att.examId)!;
    const dept = deptMap.get(exam.departmentId);
    const student = studentMap.get(att.studentId);
    const key = `${att.studentId}:${att.examId}`;
    const baseMax = Number(exam.maxAttempts);
    const pairAtts = attemptsByPair.get(key) ?? [att];
    const evalState =
      evalByPair.get(key) ??
      evaluateRetakeAuthorizationState({
        allowUnlimitedAttempts: Boolean(exam.allowUnlimitedAttempts),
        maxAttempts: baseMax,
        attempts: pairAtts.map((a) => ({
          id: a.id,
          attemptNumber: Number(a.attemptNumber),
          status: a.status,
          submittedAt: a.submittedAt,
        })),
        grants: [],
      });
    const isLatestAttempt = evalState.latestAttemptId === att.id;
    const canAuthorizeOnRow = evalState.canAuthorizeRetake && isLatestAttempt;
    const rowBlockedReason = !isLatestAttempt
      ? 'Use the student’s latest attempt record to authorize a retake.'
      : evalState.authorizeBlockedReason;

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
        attemptsUsed: pairAtts.length,
        baseMaxAttempts: baseMax,
        allowUnlimitedAttempts: Boolean(exam.allowUnlimitedAttempts),
        authorizedExtraAttempts: evalState.authorizedExtraAttempts,
        effectiveMaxAttempts: evalState.effectiveMaxAttempts,
        hasActiveAttempt: evalState.hasActiveAttempt,
        terminationHoldActive: evalState.terminationHoldActive,
        terminationRetakeAuthorized: evalState.terminationRetakeAuthorized,
        isLatestAttempt,
        canAuthorizeRetake: canAuthorizeOnRow,
        authorizeBlockedReason: rowBlockedReason,
      },
      events: eventsByAttempt.get(att.id) ?? [],
    };
  });

  const retakeAuthorizations: IntegrityRetakeAuthorizationItem[] = retakeRows.map((r) => {
    const exam = examMap.get(r.examId);
    const dept = exam ? deptMap.get(exam.departmentId) : undefined;
    const student = studentMap.get(r.studentId);
    const key = `${r.studentId}:${r.examId}`;
    const pairAtts = attemptsByPair.get(key) ?? [];
    const evalState = evalByPair.get(key);
    const attemptsUsed = pairAtts.length;
    const hasActive = Boolean(evalState?.hasActiveAttempt);
    const currentExtra = evalState?.authorizedExtraAttempts ?? 0;
    const withoutThisMax =
      Number(exam?.maxAttempts ?? 1) + Math.max(0, currentExtra - Number(r.additionalAttempts ?? 0));
    const isRevoked = Boolean(r.revokedAt);

    let isConsumed = false;
    if (!isRevoked) {
      if (r.sourceAttemptId) {
        const sourceNum = attemptNumberMap.get(r.sourceAttemptId);
        if (
          sourceNum !== undefined &&
          pairAtts.some((a) => Number(a.attemptNumber) > sourceNum)
        ) {
          isConsumed = true;
        }
      }
      if (!isConsumed && !exam?.allowUnlimitedAttempts && attemptsUsed > withoutThisMax) {
        isConsumed = true;
      }
    }

    const canRevoke = !isRevoked && !hasActive && !isConsumed;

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
      isConsumed,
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
