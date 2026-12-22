import type {
  IntegrityPolicySummary,
  IntegrityStatus,
  ViolationEventType,
} from '@/types/database.types';

export const VALID_VIOLATION_EVENT_TYPES: readonly ViolationEventType[] = [
  'fullscreen_exit',
  'tab_hidden',
  'window_blur',
  'navigation_attempt',
  'fullscreen_denied',
] as const;

export type WarningLevel = 'none' | 'warning_1' | 'final_warning_2' | 'terminated_3';

export interface IntegrityEvaluation {
  integrityStatus: IntegrityStatus;
  warningLevel: WarningLevel;
  shouldTerminate: boolean;
  shouldAutoSubmit: boolean;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return parsed;
}

/**
 * Authoritative Three-Strike Examination Integrity Policy:
 * - Strike 1: Warning 1 (`warned`)
 * - Strike 2: Final Warning 2 (`flagged_review`)
 * - Strike 3: Immediate Termination (`terminated`)
 * Never permits single-event disqualification (minimum termination threshold = 3).
 */
export function getIntegrityPolicy(
  overrides?: Partial<IntegrityPolicySummary>
): IntegrityPolicySummary {
  const rawWarn =
    overrides?.warnThreshold ??
    parsePositiveInt(process.env.EXAM_VIOLATION_WARN_THRESHOLD, 1);
  const warnThreshold = Math.max(1, rawWarn);

  const rawReview =
    overrides?.reviewThreshold ??
    parsePositiveInt(process.env.EXAM_VIOLATION_REVIEW_THRESHOLD, 2);
  const reviewThreshold = Math.max(warnThreshold, rawReview);

  const rawTerminate =
    overrides?.autoSubmitThreshold ??
    parsePositiveInt(process.env.EXAM_VIOLATION_TERMINATE_THRESHOLD, 3);
  // Three-strike policy defaults to 3 and enforces >= 3 so 1 event never disqualifies.
  const autoSubmitThreshold =
    rawTerminate > 0 ? Math.max(3, reviewThreshold, rawTerminate) : 3;

  return {
    warnThreshold,
    reviewThreshold,
    autoSubmitThreshold,
  };
}

/**
 * Compute authoritative attempt integrity status and warning level from violation count.
 */
export function evaluateIntegrityState(
  violationCount: number,
  policy: IntegrityPolicySummary
): IntegrityEvaluation {
  if (violationCount <= 0) {
    return {
      integrityStatus: 'clean',
      warningLevel: 'none',
      shouldTerminate: false,
      shouldAutoSubmit: false,
    };
  }

  if (policy.autoSubmitThreshold > 0 && violationCount >= policy.autoSubmitThreshold) {
    return {
      integrityStatus: 'terminated',
      warningLevel: 'terminated_3',
      shouldTerminate: true,
      shouldAutoSubmit: true,
    };
  }

  if (violationCount >= policy.reviewThreshold) {
    return {
      integrityStatus: 'flagged_review',
      warningLevel: 'final_warning_2',
      shouldTerminate: false,
      shouldAutoSubmit: false,
    };
  }

  if (violationCount >= policy.warnThreshold) {
    return {
      integrityStatus: 'warned',
      warningLevel: 'warning_1',
      shouldTerminate: false,
      shouldAutoSubmit: false,
    };
  }

  return {
    integrityStatus: 'clean',
    warningLevel: 'none',
    shouldTerminate: false,
    shouldAutoSubmit: false,
  };
}

export function buildStrikeWarningMessage(
  violationCount: number,
  eventType: ViolationEventType,
  policy: IntegrityPolicySummary
): string {
  const label = getViolationEventLabel(eventType);
  if (violationCount >= policy.autoSubmitThreshold) {
    return `Attempt terminated on strike ${violationCount} of ${policy.autoSubmitThreshold}: ${label}.`;
  }
  if (violationCount >= policy.reviewThreshold) {
    return `FINAL WARNING (Strike ${violationCount} of ${policy.autoSubmitThreshold}): ${label}. One more integrity violation will immediately terminate your examination attempt.`;
  }
  return `Warning ${violationCount} of ${policy.autoSubmitThreshold}: ${label}. Further integrity violations will escalate to a final warning and terminate your attempt on the 3rd strike.`;
}

export function isValidViolationEventType(value: unknown): value is ViolationEventType {
  return (
    typeof value === 'string' &&
    (VALID_VIOLATION_EVENT_TYPES as readonly string[]).includes(value)
  );
}

export function getViolationEventLabel(eventType: ViolationEventType): string {
  switch (eventType) {
    case 'fullscreen_exit':
      return 'Exited fullscreen mode';
    case 'tab_hidden':
      return 'Switched browser tab or minimized window';
    case 'window_blur':
      return 'Window lost keyboard/focus';
    case 'navigation_attempt':
      return 'Attempted to leave or reload examination page';
    case 'fullscreen_denied':
      return 'Fullscreen request declined or unsupported';
  }
}

export interface RetakeAttemptSnapshot {
  id: string;
  attemptNumber: number;
  status: string;
  submittedAt?: Date | string | null;
}

export interface RetakeGrantSnapshot {
  id: string;
  sourceAttemptId: string | null;
  additionalAttempts: number;
  revokedAt?: Date | string | null;
  createdAt?: Date | string | null;
}

export interface RetakeAuthorizationEvaluation {
  hasTerminatedAttempt: boolean;
  latestAttemptId: string | null;
  latestAttemptStatus: string | null;
  latestTerminatedAttemptId: string | null;
  latestTerminatedAttemptNumber: number | null;
  /** True iff the latest attempt is `terminated` and NO active unconsumed grant covers it. */
  terminationHoldActive: boolean;
  /** True iff the latest attempt is `terminated` and an active unconsumed grant explicitly authorizes a retake. */
  terminationRetakeAuthorized: boolean;
  /** Remaining authorized slots specifically tied to the latest termination. */
  terminationGrantsRemaining: number;
  /** Total active non-revoked extra attempts across all grants for this student+exam. */
  authorizedExtraAttempts: number;
  /** Effective max attempts for limited-attempt exams. */
  effectiveMaxAttempts: number;
  hasActiveAttempt: boolean;
  /** True iff the student may start a new attempt right now (excluding resuming an active one). */
  canStartNewAttempt: boolean;
  /** User-facing reason when `canStartNewAttempt` is false. */
  blockReason: string | null;
  /** True iff authorized staff can issue a new retake grant for this student+exam right now. */
  canAuthorizeRetake: boolean;
  /** Staff-facing reason when `canAuthorizeRetake` is false. */
  authorizeBlockedReason: string | null;
}

function toTimestampMs(value: Date | string | null | undefined): number {
  if (!value) return 0;
  const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Authoritative shared rule for termination holds and staff-controlled retake authorization.
 *
 * Mandatory business rule:
 *   Termination ALWAYS overrides `allow_unlimited_attempts`.
 *   A student whose latest attempt is `terminated` cannot start a new attempt on either
 *   limited- or unlimited-attempt exams until authorized staff explicitly issues an active,
 *   unconsumed retake grant linked to that termination.
 */
export function evaluateRetakeAuthorizationState(params: {
  allowUnlimitedAttempts: boolean;
  maxAttempts: number;
  attempts: RetakeAttemptSnapshot[];
  grants: RetakeGrantSnapshot[];
}): RetakeAuthorizationEvaluation {
  const isUnlimited = Boolean(params.allowUnlimitedAttempts);
  const baseMaxAttempts = Math.max(1, Number(params.maxAttempts || 1));

  const attemptsDesc = [...params.attempts].sort(
    (a, b) => Number(b.attemptNumber) - Number(a.attemptNumber)
  );
  const activeGrants = params.grants.filter((g) => !g.revokedAt);

  const hasActiveAttempt = attemptsDesc.some((a) => a.status === 'in_progress');
  const latestAttempt = attemptsDesc[0] ?? null;
  const latestTerminated = attemptsDesc.find((a) => a.status === 'terminated') ?? null;
  const latestIsTerminated = latestAttempt?.status === 'terminated';

  const authorizedExtraAttempts = activeGrants.reduce(
    (sum, g) => sum + Math.max(0, Number(g.additionalAttempts ?? 0)),
    0
  );
  const effectiveMaxAttempts = baseMaxAttempts + authorizedExtraAttempts;

  let terminationGrantsRemaining = 0;
  if (latestTerminated) {
    const latestTermNumber = Number(latestTerminated.attemptNumber);
    const postTermAttempts = attemptsDesc.filter(
      (a) => Number(a.attemptNumber) > latestTermNumber
    ).length;
    const termEndedMs = toTimestampMs(latestTerminated.submittedAt);

    const grantsForLatestTerm = activeGrants.filter((g) => {
      if (g.sourceAttemptId) {
        return g.sourceAttemptId === latestTerminated.id;
      }
      // Backward compatibility for legacy grants created without explicit sourceAttemptId
      const grantMs = toTimestampMs(g.createdAt);
      return termEndedMs > 0 && grantMs >= termEndedMs;
    });

    const grantedForLatestTerm = grantsForLatestTerm.reduce(
      (sum, g) => sum + Math.max(0, Number(g.additionalAttempts ?? 0)),
      0
    );
    terminationGrantsRemaining = Math.max(0, grantedForLatestTerm - postTermAttempts);
  }

  const terminationHoldActive = latestIsTerminated && terminationGrantsRemaining === 0;
  const terminationRetakeAuthorized = latestIsTerminated && terminationGrantsRemaining > 0;

  let canStartNewAttempt = true;
  let blockReason: string | null = null;

  if (hasActiveAttempt) {
    canStartNewAttempt = false;
    blockReason = 'An examination attempt is already in progress. Please resume it.';
  } else if (terminationHoldActive) {
    canStartNewAttempt = false;
    if (!isUnlimited && attemptsDesc.length >= effectiveMaxAttempts) {
      blockReason = `Maximum attempts reached (${effectiveMaxAttempts}) for this examination. Your previous attempt was terminated; an administrator or authorized instructor must explicitly authorize a retake.`;
    } else {
      blockReason =
        'Your previous examination attempt was terminated due to integrity violations. An administrator or authorized instructor must explicitly authorize a retake before you can start another attempt.';
    }
  } else if (!isUnlimited && attemptsDesc.length >= effectiveMaxAttempts) {
    canStartNewAttempt = false;
    blockReason = `Maximum attempts reached (${effectiveMaxAttempts}) for this examination.`;
  }

  let canAuthorizeRetake = true;
  let authorizeBlockedReason: string | null = null;

  if (hasActiveAttempt) {
    canAuthorizeRetake = false;
    authorizeBlockedReason = 'Student currently has an active in-progress attempt.';
  } else if (attemptsDesc.length === 0) {
    canAuthorizeRetake = false;
    authorizeBlockedReason = 'Student has not recorded any attempt for this examination yet.';
  } else if (latestIsTerminated && terminationGrantsRemaining > 0) {
    canAuthorizeRetake = false;
    authorizeBlockedReason =
      'A retake authorization has already been granted for this terminated attempt and is waiting to be used.';
  } else if (isUnlimited && !latestIsTerminated) {
    canAuthorizeRetake = false;
    authorizeBlockedReason =
      'Unlimited sequential attempts are enabled; staff authorization is only required after a terminated attempt.';
  }

  return {
    hasTerminatedAttempt: Boolean(latestTerminated),
    latestAttemptId: latestAttempt?.id ?? null,
    latestAttemptStatus: latestAttempt?.status ?? null,
    latestTerminatedAttemptId: latestTerminated?.id ?? null,
    latestTerminatedAttemptNumber: latestTerminated
      ? Number(latestTerminated.attemptNumber)
      : null,
    terminationHoldActive,
    terminationRetakeAuthorized,
    terminationGrantsRemaining,
    authorizedExtraAttempts,
    effectiveMaxAttempts,
    hasActiveAttempt,
    canStartNewAttempt,
    blockReason,
    canAuthorizeRetake,
    authorizeBlockedReason,
  };
}
