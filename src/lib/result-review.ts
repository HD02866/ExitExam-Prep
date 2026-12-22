import type { ResultReviewMode } from '@/types/database.types';

export const VALID_RESULT_REVIEW_MODES: readonly ResultReviewMode[] = [
  'no_review',
  'review_without_answers',
  'review_with_answers',
] as const;

export const DEFAULT_RESULT_REVIEW_MODE: ResultReviewMode = 'no_review';

export function isValidResultReviewMode(value: unknown): value is ResultReviewMode {
  return (
    typeof value === 'string' &&
    (VALID_RESULT_REVIEW_MODES as readonly string[]).includes(value)
  );
}

/**
 * Fail-closed normalization: any missing, null, or unrecognized value
 * resolves strictly to `'no_review'`.
 */
export function normalizeResultReviewMode(value: unknown): ResultReviewMode {
  if (isValidResultReviewMode(value)) {
    return value;
  }
  return DEFAULT_RESULT_REVIEW_MODE;
}

export interface ResultReviewModeMeta {
  value: ResultReviewMode;
  label: string;
  shortLabel: string;
  description: string;
  studentSummary: string;
}

export const RESULT_REVIEW_MODE_LIST: readonly ResultReviewModeMeta[] = [
  {
    value: 'no_review',
    label: 'No Review',
    shortLabel: 'No Review',
    description:
      'Students see only their final score summary. Questions, submitted answers, correctness, correct answers, and explanations remain hidden.',
    studentSummary:
      'Post-submission question review is disabled for this examination. Only your score summary is displayed.',
  },
  {
    value: 'review_without_answers',
    label: 'Review Without Correct Answers',
    shortLabel: 'Review (No Key)',
    description:
      'Students can review questions and their submitted answers. Correctness, correct answer keys, and explanations remain hidden.',
    studentSummary:
      'You may review each question and your submitted answer. Correctness, correct answer keys, and explanations remain hidden.',
  },
  {
    value: 'review_with_answers',
    label: 'Review With Correct Answers',
    shortLabel: 'Full Review',
    description:
      'Students can review questions, their submitted answers, correctness, the correct answer keys, and any recorded explanations.',
    studentSummary:
      'Full post-submission review is enabled, including your submitted answers, correctness, correct answers, and explanations.',
  },
] as const;

export function getResultReviewModeMeta(mode: ResultReviewMode): ResultReviewModeMeta {
  return (
    RESULT_REVIEW_MODE_LIST.find((item) => item.value === mode) ??
    RESULT_REVIEW_MODE_LIST[0]
  );
}
