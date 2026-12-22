'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { authorizeAdditionalExamAttempt } from '@/actions/integrity';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import type {
  ExamIntegrityReviewData,
  IntegrityReviewAttemptItem,
} from '@/lib/db/exam-integrity-review';
import { getViolationEventLabel } from '@/lib/exam-integrity';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  History,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  User,
} from 'lucide-react';

interface ExamIntegrityReviewPanelProps {
  review: ExamIntegrityReviewData;
}

export function ExamIntegrityReviewPanel({ review }: ExamIntegrityReviewPanelProps) {
  const router = useRouter();
  const [selectedAttempt, setSelectedAttempt] = useState<IntegrityReviewAttemptItem | null>(null);
  const [reason, setReason] = useState('');
  const [additionalAttempts, setAdditionalAttempts] = useState('1');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const flaggedCount = review.attempts.filter(
    (a) =>
      a.integrityStatus === 'flagged_review' ||
      a.integrityStatus === 'auto_submitted' ||
      a.integrityStatus === 'terminated' ||
      a.status === 'terminated'
  ).length;
  const totalEvents = review.attempts.reduce((sum, a) => sum + a.violationCount, 0);

  function openAuthorizeModal(att: IntegrityReviewAttemptItem) {
    setSelectedAttempt(att);
    setReason('');
    setAdditionalAttempts('1');
    setActionError(null);
  }

  async function handleAuthorizeSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selectedAttempt) return;

    setIsSubmitting(true);
    setActionError(null);
    setActionSuccess(null);

    const isTerminationHold = selectedAttempt.studentStats.terminationHoldActive;
    const parsedCount = isTerminationHold
      ? 1
      : Number.parseInt(additionalAttempts, 10) || 1;
    const res = await authorizeAdditionalExamAttempt({
      examId: selectedAttempt.examId,
      studentId: selectedAttempt.student.id,
      sourceAttemptId: selectedAttempt.attemptId,
      reason,
      additionalAttempts: parsedCount,
    });

    setIsSubmitting(false);

    if (res.error) {
      setActionError(res.error);
      return;
    }

    setActionSuccess(
      isTerminationHold
        ? `Authorized 1 explicit post-termination retake attempt for ${selectedAttempt.student.fullName}. Original termination record remains preserved.`
        : `Authorized +${res.additionalAttempts ?? parsedCount} additional attempt(s) for ${selectedAttempt.student.fullName} (new limit: ${res.newEffectiveMaxAttempts}).`
    );
    setSelectedAttempt(null);
    setReason('');
    router.refresh();
  }

  return (
    <section
      aria-labelledby="integrity-review-heading"
      className="mt-8 bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-5"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
        <div>
          <h2
            id="integrity-review-heading"
            className="text-base font-bold text-slate-900 flex items-center gap-2"
          >
            <ShieldCheck className="h-5 w-5 text-[#1D4ED8]" />
            Attempt Integrity, Violation Events &amp; Retake Authorizations
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Auditable browser integrity records for{' '}
            <span className="font-semibold text-slate-700">{review.examTitle}</span> ({review.departmentCode})
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 font-semibold">
            Attempts: {review.attempts.length}
          </span>
          <span
            className={`px-2.5 py-1 rounded-lg font-semibold ${
              flaggedCount > 0
                ? 'bg-rose-50 text-rose-700 border border-rose-200'
                : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
            }`}
          >
            Terminated / Flagged: {flaggedCount}
          </span>
          <span className="px-2.5 py-1 rounded-lg bg-amber-50 text-amber-800 border border-amber-200 font-semibold">
            Total Events: {totalEvents}
          </span>
          <span className="px-2.5 py-1 rounded-lg bg-blue-50 text-blue-800 border border-blue-200 font-semibold">
            Retake Grants: {review.retakeAuthorizations.length}
          </span>
        </div>
      </div>

      {actionSuccess && <Alert type="success" message={actionSuccess} />}
      {actionError && !selectedAttempt && <Alert type="error" message={actionError} />}

      {review.attempts.length === 0 ? (
        <div className="py-8 text-center text-xs text-slate-500 bg-slate-50 rounded-xl border border-dashed border-slate-200">
          No student examination attempts or integrity events have been recorded yet.
        </div>
      ) : (
        <div className="space-y-4">
          {review.attempts.map((att) => {
            const integrityVariant =
              att.integrityStatus === 'flagged_review' ||
              att.integrityStatus === 'auto_submitted' ||
              att.integrityStatus === 'terminated'
                ? 'danger'
                : att.integrityStatus === 'warned'
                  ? 'warning'
                  : 'success';

            return (
              <div
                key={att.attemptId}
                className="rounded-xl border border-slate-200 p-4 space-y-3 bg-slate-50/40"
              >
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 text-sm font-bold text-slate-900">
                      <User className="h-4 w-4 text-slate-500" />
                      {att.student.fullName}
                    </span>
                    {att.student.username && (
                      <span className="text-xs font-mono text-slate-500">
                        (@{att.student.username})
                      </span>
                    )}
                    <span className="text-xs text-slate-600 font-mono">
                      Attempt #{att.attemptNumber}
                    </span>
                    <Badge
                      variant={
                        att.status === 'submitted'
                          ? 'success'
                          : att.status === 'expired'
                            ? 'warning'
                            : att.status === 'terminated'
                              ? 'danger'
                              : 'info'
                      }
                    >
                      {att.status.replace('_', ' ')}
                    </Badge>
                    <Badge variant={integrityVariant}>
                      {att.integrityStatus.replace('_', ' ')}
                    </Badge>
                    {att.studentStats.isLatestAttempt &&
                      att.studentStats.terminationHoldActive && (
                        <Badge variant="danger">Awaiting Retake Authorization</Badge>
                      )}
                    {att.studentStats.isLatestAttempt &&
                      att.studentStats.terminationRetakeAuthorized && (
                        <Badge variant="info">Retake Authorized</Badge>
                      )}
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
                    <span className="font-semibold text-slate-800">
                      Violations: {att.violationCount}
                    </span>
                    <span>
                      Usage:{' '}
                      <strong>
                        {att.studentStats.allowUnlimitedAttempts
                          ? `${att.studentStats.attemptsUsed} (Unlimited)`
                          : `${att.studentStats.attemptsUsed} / ${att.studentStats.effectiveMaxAttempts}`}
                      </strong>
                      {!att.studentStats.allowUnlimitedAttempts &&
                        att.studentStats.authorizedExtraAttempts > 0 && (
                          <span className="text-emerald-700 font-semibold ml-1">
                            (+{att.studentStats.authorizedExtraAttempts})
                          </span>
                        )}
                    </span>
                    {att.percentage !== null && (
                      <span>
                        Score: <strong>{att.percentage.toFixed(2)}%</strong>
                      </span>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!att.studentStats.canAuthorizeRetake}
                      onClick={() => openAuthorizeModal(att)}
                      title={
                        att.studentStats.authorizeBlockedReason ||
                        'Authorize an additional retake attempt with audit reason'
                      }
                    >
                      <RotateCcw className="h-3.5 w-3.5 mr-1" />
                      Authorize Retake
                    </Button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-500">
                  <span>Started: {new Date(att.startedAt).toLocaleString()}</span>
                  {att.submittedAt && (
                    <span>
                      {att.status === 'terminated' ? 'Terminated' : 'Ended'}:{' '}
                      {new Date(att.submittedAt).toLocaleString()}
                    </span>
                  )}
                </div>

                {att.terminationReason && (
                  <div className="px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-900">
                    <span className="font-semibold">Termination Reason: </span>
                    {att.terminationReason}
                  </div>
                )}

                {att.events.length === 0 ? (
                  <div className="text-xs text-emerald-700 flex items-center gap-1.5">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Clean session — zero integrity notices recorded.
                  </div>
                ) : (
                  <div className="bg-white rounded-lg border border-slate-200 divide-y divide-slate-100">
                    {att.events.map((ev) => (
                      <div
                        key={ev.id}
                        className="px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs"
                      >
                        <div className="flex items-start gap-2">
                          {att.integrityStatus === 'flagged_review' ||
                          att.integrityStatus === 'auto_submitted' ||
                          att.integrityStatus === 'terminated' ? (
                            <ShieldAlert className="h-3.5 w-3.5 text-rose-500 shrink-0 mt-0.5" />
                          ) : (
                            <AlertTriangle className="h-3.5 w-3.5 text-amber-500 shrink-0 mt-0.5" />
                          )}
                          <div>
                            <span className="font-semibold text-slate-800">
                              {getViolationEventLabel(ev.eventType)}
                            </span>
                            {ev.details && (
                              <span className="text-slate-500 ml-2">— {ev.details}</span>
                            )}
                          </div>
                        </div>
                        <span className="text-[11px] font-mono text-slate-400 flex items-center gap-1 shrink-0">
                          <Clock className="h-3 w-3" />
                          {new Date(ev.occurredAt).toISOString()}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Additional-Attempt Authorization History */}
      <div className="pt-4 border-t border-slate-100 space-y-3">
        <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
          <History className="h-4 w-4 text-blue-600" />
          Additional-Attempt Authorization History
        </h3>

        {review.retakeAuthorizations.length === 0 ? (
          <p className="text-xs text-slate-500">
            No additional retake attempts have been authorized for this examination yet.
          </p>
        ) : (
          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500">
                  <th className="py-2.5 px-3">Student</th>
                  <th className="py-2.5 px-3">Extra Granted</th>
                  <th className="py-2.5 px-3">Authorized By</th>
                  <th className="py-2.5 px-3">Reason &amp; Status</th>
                  <th className="py-2.5 px-3">Authorized At</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {review.retakeAuthorizations.map((authItem) => (
                  <tr key={authItem.id} className="hover:bg-slate-50/60">
                    <td className="py-2.5 px-3 font-semibold text-slate-800">
                      {authItem.studentName}
                      {authItem.studentEmail && (
                        <span className="block font-normal text-[11px] text-slate-500">
                          {authItem.studentEmail}
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <Badge variant={authItem.revokedAt ? 'default' : 'info'}>
                        +{authItem.additionalAttempts}
                      </Badge>
                    </td>
                    <td className="py-2.5 px-3">
                      <span className="font-medium text-slate-800">
                        {authItem.authorizedByName}
                      </span>{' '}
                      <Badge role={authItem.authorizedByRole} size="sm" />
                    </td>
                    <td className="py-2.5 px-3 text-slate-700 max-w-xs space-y-1">
                      <p>{authItem.reason}</p>
                      {authItem.revokedAt ? (
                        <Badge variant="danger" size="sm">Revoked</Badge>
                      ) : authItem.isConsumed ? (
                        <Badge variant="default" size="sm">Consumed</Badge>
                      ) : (
                        <Badge variant="success" size="sm">Active Grant</Badge>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                      {new Date(authItem.createdAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Modal: Authorize Additional Retake Attempt */}
      <Modal
        isOpen={Boolean(selectedAttempt)}
        onClose={() => !isSubmitting && setSelectedAttempt(null)}
        title="Authorize Additional Examination Attempt"
        description={
          selectedAttempt
            ? `Grant a new retake attempt for ${selectedAttempt.student.fullName} on "${selectedAttempt.examTitle}". Original terminated/submitted attempts remain permanently preserved.`
            : ''
        }
        maxWidth="md"
      >
        {selectedAttempt && (
          <form onSubmit={handleAuthorizeSubmit} className="space-y-4">
            {actionError && <Alert type="error" message={actionError} />}

            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700 space-y-1">
              <div>
                <strong>Student:</strong> {selectedAttempt.student.fullName}
                {selectedAttempt.student.username ? ` (@${selectedAttempt.student.username})` : ''}
              </div>
              <div>
                <strong>Current Usage:</strong>{' '}
                {selectedAttempt.studentStats.allowUnlimitedAttempts
                  ? `${selectedAttempt.studentStats.attemptsUsed} attempt(s) (Unlimited policy — termination hold active)`
                  : `${selectedAttempt.studentStats.attemptsUsed} / ${selectedAttempt.studentStats.effectiveMaxAttempts} (Base limit: ${selectedAttempt.studentStats.baseMaxAttempts}${
                      selectedAttempt.studentStats.authorizedExtraAttempts > 0
                        ? `, Extra authorized: +${selectedAttempt.studentStats.authorizedExtraAttempts}`
                        : ''
                    })`}
              </div>
            </div>

            {selectedAttempt.studentStats.terminationHoldActive ? (
              <div className="p-3 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-900">
                Authorizing a terminated attempt grants <strong>1 explicit one-time post-termination retake attempt</strong> linked to Attempt #{selectedAttempt.attemptNumber}. Original termination history stays permanently preserved.
              </div>
            ) : (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Additional Attempts to Grant
                </label>
                <select
                  value={additionalAttempts}
                  onChange={(e) => setAdditionalAttempts(e.target.value)}
                  className="w-full text-sm rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-200 focus:border-[#1D4ED8]"
                >
                  {[1, 2, 3, 4, 5, 10].map((num) => (
                    <option key={num} value={String(num)}>
                      +{num} Additional Attempt{num > 1 ? 's' : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <Input
              label="Mandatory Authorization Reason"
              name="reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Approved medical/proctor retake after Strike-3 interruption review"
              helperText="Minimum 5 characters. Permanently logged with your name, role, and timestamp."
              required
            />

            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
              <Button
                type="button"
                variant="outline"
                disabled={isSubmitting}
                onClick={() => setSelectedAttempt(null)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" isLoading={isSubmitting}>
                Authorize Additional Attempt
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </section>
  );
}
