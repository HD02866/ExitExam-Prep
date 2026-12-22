import Link from 'next/link';
import { requireAuth } from '@/lib/auth-helpers';
import {
  fetchAttemptDetailForStudent,
  fetchAttemptReviewForStudent,
} from '@/lib/db/student-exams';
import { getResultReviewModeMeta } from '@/lib/result-review';
import type { StudentAttemptReviewResult } from '@/types/database.types';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import {
  ArrowLeft,
  Award,
  BookOpen,
  Calendar,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  PlayCircle,
  ShieldAlert,
  XCircle,
} from 'lucide-react';

export const dynamic = 'force-dynamic';

interface PageProps {
  params: Promise<{ attemptId: string }>;
}

export default async function StudentAttemptResultDetailPage({ params }: PageProps) {
  const { attemptId } = await params;
  const { profile } = await requireAuth();

  if (profile.role !== 'student') {
    return (
      <div className="max-w-xl mx-auto py-10 space-y-4">
        <Alert
          type="info"
          title="Student Result View"
          message="Only student accounts may view individual examination result pages."
        />
        <Link href={`/${profile.role}`}>
          <Button size="sm" variant="outline">
            Return to Dashboard
          </Button>
        </Link>
      </div>
    );
  }

  const { attempt, error } = await fetchAttemptDetailForStudent(
    profile.id,
    attemptId
  );

  if (!attempt || error) {
    return (
      <div className="max-w-xl mx-auto py-12 text-center space-y-4">
        <div className="w-12 h-12 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center mx-auto">
          <ShieldAlert className="h-6 w-6" />
        </div>
        <h2 className="text-xl font-bold text-slate-900">Result Unavailable</h2>
        <p className="text-sm text-slate-500 leading-relaxed">
          {error || 'This examination result could not be found or belongs to another student.'}
        </p>
        <div className="pt-2">
          <Link
            href="/student/results"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1D4ED8] hover:text-[#1E40AF]"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to My Results
          </Link>
        </div>
      </div>
    );
  }

  if (attempt.status === 'in_progress') {
    return (
      <div className="max-w-xl mx-auto py-10 space-y-4">
        <Alert
          type="warning"
          title="Examination Still In Progress"
          message="This attempt has not been submitted yet. Complete or submit your active examination to view final marks."
        />
        <div className="flex gap-3">
          <Link href={`/student/exams/${attempt.exam_id}/take`}>
            <Button size="sm" variant="primary">
              <PlayCircle className="h-4 w-4 mr-1.5" />
              Resume Examination
            </Button>
          </Link>
          <Link href="/student/results">
            <Button size="sm" variant="outline">
              Back to My Results
            </Button>
          </Link>
        </div>
      </div>
    );
  }

  const passed = attempt.passed === true && attempt.status !== 'terminated';
  const isTerminated = attempt.status === 'terminated';
  const unansweredCount = Math.max(0, attempt.total_questions - attempt.answered_count);
  const reviewModeMeta = getResultReviewModeMeta(attempt.result_review_mode);

  let reviewResult: StudentAttemptReviewResult | null = null;
  if (!isTerminated && attempt.result_review_mode !== 'no_review') {
    const revRes = await fetchAttemptReviewForStudent(profile.id, attemptId);
    if (revRes.review) {
      reviewResult = revRes.review;
    }
  }

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="flex items-center justify-between gap-4">
        <Link
          href="/student/results"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-900 transition-colors"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to My Results
        </Link>
        <Link
          href="/student/exams"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1D4ED8] hover:text-[#1E40AF]"
        >
          <ClipboardCheck className="h-4 w-4" />
          Browse Examinations
        </Link>
      </div>

      {isTerminated && (
        <Alert
          type="error"
          title="Examination Attempt Terminated (Three-Strike Integrity Policy)"
          message={
            attempt.termination_reason ||
            'This attempt was permanently terminated after 3 integrity violations. You cannot resume this attempt; a new attempt is required if retakes remain under this examination limit.'
          }
        />
      )}

      {/* Outcome Banner */}
      <div
        className={`rounded-2xl p-6 sm:p-8 border shadow-xs ${
          passed
            ? 'bg-gradient-to-br from-emerald-900 to-slate-900 border-emerald-700 text-white'
            : 'bg-gradient-to-br from-slate-900 to-rose-950 border-rose-800 text-white'
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <Badge variant={passed ? 'success' : 'danger'} size="md">
                {isTerminated ? 'TERMINATED' : passed ? 'PASSED' : 'DID NOT PASS'}
              </Badge>
              <Badge variant={attempt.status === 'expired' ? 'warning' : isTerminated ? 'danger' : 'info'}>
                {isTerminated
                  ? 'Terminated (Integrity Violation)'
                  : attempt.status === 'expired'
                    ? 'Auto-Submitted (Time Expired)'
                    : attempt.integrity_status === 'auto_submitted'
                      ? 'Auto-Submitted (Integrity Policy)'
                      : 'Submitted'}
              </Badge>
              <Badge
                variant={
                  attempt.integrity_status === 'clean'
                    ? 'success'
                    : attempt.integrity_status === 'warned'
                      ? 'warning'
                      : 'danger'
                }
              >
                Integrity: {attempt.integrity_status.replace('_', ' ')} ({attempt.violation_count}/3)
              </Badge>
            </div>
            <h1 className="text-2xl font-bold tracking-tight">{attempt.exam_title}</h1>
            <p className="text-xs text-slate-300 mt-1 flex items-center gap-2">
              {attempt.department_code && <span>{attempt.department_code}</span>}
              {attempt.course_code && (
                <span className="inline-flex items-center gap-1">
                  <BookOpen className="h-3.5 w-3.5" />
                  {attempt.course_code} — {attempt.course_title}
                </span>
              )}
              <span>• Attempt #{attempt.attempt_number}</span>
            </p>
          </div>

          <div className="text-left sm:text-right shrink-0">
            <span className="text-xs uppercase tracking-wider text-slate-300 block">
              {isTerminated ? 'Integrity Strikes' : 'Final Score'}
            </span>
            <span className="text-4xl font-extrabold tracking-tight">
              {isTerminated
                ? `${attempt.violation_count} / 3`
                : attempt.percentage !== null
                  ? `${attempt.percentage.toFixed(2)}%`
                  : '—'}
            </span>
          </div>
        </div>
      </div>

      {/* Metrics Breakdown */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs">
          <span className="text-xs text-slate-500">Marks Earned</span>
          <div className="text-xl font-bold text-slate-900 mt-1">
            {attempt.earned_marks ?? 0} / {attempt.max_marks ?? 0}
          </div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs">
          <span className="text-xs text-slate-500">Passing Threshold</span>
          <div className="text-xl font-bold text-slate-900 mt-1">
            {attempt.passing_score}%
          </div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs">
          <span className="text-xs text-slate-500">Questions Answered</span>
          <div className="text-xl font-bold text-[#1D4ED8] mt-1">
            {attempt.answered_count} / {attempt.total_questions}
          </div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs">
          <span className="text-xs text-slate-500">Unanswered</span>
          <div className="text-xl font-bold text-slate-700 mt-1">{unansweredCount}</div>
        </div>
      </div>

      {/* Attempt Metadata */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-3 text-xs">
        <h2 className="text-sm font-bold text-slate-900 mb-2 flex items-center gap-2">
          <Award className="h-4 w-4 text-[#1D4ED8]" />
          Attempt Summary &amp; Timestamps
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-slate-600">
          <div className="p-3 rounded-lg bg-slate-50 border border-slate-100 flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-slate-500">
              <Calendar className="h-3.5 w-3.5" /> Started At
            </span>
            <span className="font-medium text-slate-800">
              {new Date(attempt.started_at).toLocaleString()}
            </span>
          </div>
          <div className="p-3 rounded-lg bg-slate-50 border border-slate-100 flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-slate-500">
              <Clock className="h-3.5 w-3.5" /> {isTerminated ? 'Terminated At' : 'Completed At'}
            </span>
            <span className="font-medium text-slate-800">
              {attempt.submitted_at
                ? new Date(attempt.submitted_at).toLocaleString()
                : '—'}
            </span>
          </div>
        </div>

        {isTerminated && (
          <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 space-y-1">
            <div className="font-semibold">Termination Reason Recorded for Review</div>
            <p>{attempt.termination_reason || 'Three-strike integrity threshold reached (3/3).'}</p>
            <div className="pt-1">
              <Link
                href={`/student/exams/${attempt.exam_id}`}
                className="font-semibold underline text-rose-900"
              >
                Check examination retake availability &rarr;
              </Link>
            </div>
          </div>
        )}

        <div className="pt-2 flex items-center gap-2 text-slate-500">
          {passed ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
          ) : (
            <XCircle className="h-4 w-4 text-rose-500 shrink-0" />
          )}
          <span>
            {isTerminated
              ? 'Post-submission question review is unavailable for terminated attempts.'
              : reviewModeMeta.studentSummary}
          </span>
        </div>
      </div>

      {/* Configurable Post-Submission Question Review (server-side filtered) */}
      {!isTerminated && reviewResult && reviewResult.allowed && (
        <section
          aria-labelledby="question-review-heading"
          className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-5"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-4">
            <div>
              <h2
                id="question-review-heading"
                className="text-base font-bold text-slate-900"
              >
                Question-by-Question Review
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {reviewResult.mode === 'review_with_answers'
                  ? 'Showing your submitted answers, correctness, correct answer keys, and explanations.'
                  : 'Showing the questions and your submitted answers. Correctness, correct answer keys, and explanations remain hidden.'}
              </p>
            </div>
            <Badge
              variant={
                reviewResult.mode === 'review_with_answers' ? 'success' : 'info'
              }
            >
              {reviewResult.mode === 'review_with_answers'
                ? 'Full Review'
                : 'Review (No Answer Key)'}
            </Badge>
          </div>

          {reviewResult.questions.length === 0 ? (
            <p className="text-xs text-slate-500">
              No questions are available to review for this examination.
            </p>
          ) : (
            <div className="space-y-4">
              {reviewResult.questions.map((q) => {
                const isFullReview = reviewResult.mode === 'review_with_answers';
                const isSubmittedCorrect =
                  isFullReview && 'is_submitted_correct' in q && Boolean(q.is_submitted_correct);

                const statusBadge = !q.answered ? (
                  <Badge variant="default">Unanswered</Badge>
                ) : isFullReview ? (
                  isSubmittedCorrect ? (
                    <Badge variant="success">Correct</Badge>
                  ) : (
                    <Badge variant="danger">Incorrect</Badge>
                  )
                ) : (
                  <Badge variant="info">Answered</Badge>
                );

                return (
                  <div
                    key={q.id}
                    className="rounded-xl border border-slate-200 p-4 sm:p-5 space-y-3 bg-slate-50/40"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex h-6 min-w-6 px-2 items-center justify-center rounded-md bg-slate-900 text-white font-mono text-xs font-bold">
                          Q{q.question_order}
                        </span>
                        {statusBadge}
                      </div>
                      <span className="text-xs font-semibold text-slate-600 tabular-nums">
                        {isFullReview && 'earned_points' in q
                          ? `${q.earned_points} / ${q.points} pt${q.points !== 1 ? 's' : ''}`
                          : `${q.points} pt${q.points !== 1 ? 's' : ''}`}
                      </span>
                    </div>

                    <p className="text-sm font-semibold text-slate-900 leading-relaxed whitespace-pre-wrap">
                      {q.question_text}
                    </p>

                    <div className="space-y-2">
                      {q.options.map((opt) => {
                        const isSubmittedChoice = q.submitted_option_id === opt.id;
                        const isCorrectOption =
                          isFullReview && 'is_correct' in opt && Boolean(opt.is_correct);

                        let optionClasses = 'border-slate-200 bg-white text-slate-700';
                        let keyBadgeClasses = 'bg-slate-200 text-slate-700';
                        let yourAnswerPillClasses = 'bg-blue-100 text-[#1D4ED8]';

                        if (isFullReview) {
                          if (isSubmittedChoice && isSubmittedCorrect) {
                            optionClasses =
                              'border-emerald-500 bg-emerald-50 text-emerald-950 font-semibold';
                            keyBadgeClasses = 'bg-emerald-600 text-white';
                            yourAnswerPillClasses = 'bg-emerald-100 text-emerald-800';
                          } else if (isSubmittedChoice && !isSubmittedCorrect) {
                            optionClasses =
                              'border-rose-400 bg-rose-50 text-rose-950 font-semibold';
                            keyBadgeClasses = 'bg-rose-600 text-white';
                            yourAnswerPillClasses = 'bg-rose-100 text-rose-800';
                          } else if (isCorrectOption) {
                            optionClasses =
                              'border-emerald-500 bg-emerald-50/70 text-emerald-950 font-semibold';
                            keyBadgeClasses = 'bg-emerald-600 text-white';
                          }
                        } else if (isSubmittedChoice) {
                          optionClasses =
                            'border-[#1D4ED8] bg-blue-50/70 text-slate-900 font-semibold';
                          keyBadgeClasses = 'bg-[#1D4ED8] text-white';
                        }

                        return (
                          <div
                            key={opt.id}
                            className={`p-3 rounded-lg border text-xs flex flex-wrap items-center justify-between gap-2 ${optionClasses}`}
                          >
                            <div className="flex items-center gap-2.5">
                              <span
                                className={`h-5 w-5 rounded font-mono text-[10px] font-bold flex items-center justify-center shrink-0 ${keyBadgeClasses}`}
                              >
                                {opt.option_key}
                              </span>
                              <span>{opt.option_text}</span>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              {isSubmittedChoice && (
                                <span
                                  className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${yourAnswerPillClasses}`}
                                >
                                  Your Answer
                                </span>
                              )}
                              {isCorrectOption && (
                                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800">
                                  Correct Answer
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {isFullReview &&
                      'explanation' in q &&
                      typeof q.explanation === 'string' &&
                      q.explanation.trim().length > 0 && (
                        <div className="p-3 rounded-lg bg-amber-50/70 border border-amber-200 text-xs text-amber-950">
                          <span className="font-bold">Explanation: </span>
                          {q.explanation}
                        </div>
                      )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
