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
