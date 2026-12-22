'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  authorizeAdditionalExamAttempt,
  revokeRetakeAuthorization,
} from '@/actions/integrity';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import type {
  IntegrityOverviewData,
  IntegrityRetakeAuthorizationItem,
  IntegrityReviewAttemptItem,
} from '@/lib/db/exam-integrity-review';
import { getViolationEventLabel } from '@/lib/exam-integrity';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Filter,
  History,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  User,
} from 'lucide-react';

interface IntegrityCenterClientProps {
  data: IntegrityOverviewData;
  baseExamPath: '/admin/exams' | '/instructor/exams';
  roleLabel: 'Administrator' | 'Instructor';
}

export function IntegrityCenterClient({
  data,
  baseExamPath,
  roleLabel,
}: IntegrityCenterClientProps) {
  const router = useRouter();
  const [searchQuery, setSearchQuery] = useState('');
  const [examFilter, setExamFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'terminated_only' | 'terminated_or_flagged' | 'clean'>('all');

  const [selectedAttempt, setSelectedAttempt] = useState<IntegrityReviewAttemptItem | null>(null);
  const [reason, setReason] = useState('');
  const [additionalAttempts, setAdditionalAttempts] = useState('1');
  const [revokeTarget, setRevokeTarget] = useState<IntegrityRetakeAuthorizationItem | null>(null);
  const [revokeReason, setRevokeReason] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const terminatedCount = data.attempts.filter((a) => a.status === 'terminated').length;
  const flaggedCount = data.attempts.filter(
    (a) =>
      a.status === 'terminated' ||
      a.integrityStatus === 'terminated' ||
      a.integrityStatus === 'flagged_review' ||
      a.integrityStatus === 'auto_submitted' ||
      a.violationCount > 0
  ).length;

  const filteredAttempts = data.attempts.filter((att) => {
    const q = searchQuery.trim().toLowerCase();
    const matchesSearch =
      !q ||
      att.student.fullName.toLowerCase().includes(q) ||
      att.student.email.toLowerCase().includes(q) ||
      att.examTitle.toLowerCase().includes(q) ||
      att.departmentCode.toLowerCase().includes(q) ||
      (att.terminationReason && att.terminationReason.toLowerCase().includes(q));

    const matchesExam = examFilter === 'all' || att.examId === examFilter;

    const isFlagged =
      att.status === 'terminated' ||
      att.integrityStatus === 'terminated' ||
      att.integrityStatus === 'flagged_review' ||
      att.integrityStatus === 'auto_submitted' ||
      att.violationCount > 0;

    const matchesStatus =
      statusFilter === 'all'
        ? true
        : statusFilter === 'terminated_only'
          ? att.status === 'terminated'
          : statusFilter === 'terminated_or_flagged'
            ? isFlagged
            : !isFlagged;

    return matchesSearch && matchesExam && matchesStatus;
  });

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
        ? `Authorized 1 explicit post-termination retake attempt for ${selectedAttempt.student.fullName} on "${selectedAttempt.examTitle}". Original termination record remains preserved.`
        : `Authorized +${res.additionalAttempts ?? parsedCount} additional attempt(s) for ${selectedAttempt.student.fullName} on "${selectedAttempt.examTitle}" (new effective limit: ${res.newEffectiveMaxAttempts}).`
    );
    setSelectedAttempt(null);
    setReason('');
    router.refresh();
  }

  async function handleRevokeSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!revokeTarget) return;

    setIsSubmitting(true);
    setActionError(null);
    setActionSuccess(null);

    const res = await revokeRetakeAuthorization({
      authorizationId: revokeTarget.id,
      reason: revokeReason,
    });

    setIsSubmitting(false);

    if (res.error) {
      setActionError(res.error);
      return;
    }

    setActionSuccess(
      `Revoked unused retake authorization for ${revokeTarget.studentName} on "${revokeTarget.examTitle}" (new effective limit: ${res.newEffectiveMaxAttempts}).`
    );
    setRevokeTarget(null);
    setRevokeReason('');
    router.refresh();
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
          Examination Integrity &amp; Retake Review
        </h1>
        <p className="text-sm text-slate-500 mt-1">
          {roleLabel === 'Administrator'
            ? 'Review all three-strike terminations, violation events, and authorized retake grants across all departments.'
            : 'Review three-strike terminations, violation events, and retake authorizations strictly within your assigned departments.'}
        </p>
      </div>

      {/* Metrics */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs">
          <span className="text-xs font-medium text-slate-500">Total Attempts Audited</span>
          <div className="text-2xl font-bold text-slate-900 mt-1">{data.attempts.length}</div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs">
          <span className="text-xs font-medium text-slate-500">Terminated Attempts</span>
          <div className="text-2xl font-bold text-rose-700 mt-1">{terminatedCount}</div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs">
          <span className="text-xs font-medium text-slate-500">Flagged / Violations</span>
          <div className="text-2xl font-bold text-amber-700 mt-1">{flaggedCount}</div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs">
          <span className="text-xs font-medium text-slate-500">Authorized Retakes</span>
          <div className="text-2xl font-bold text-blue-700 mt-1">
            {data.retakeAuthorizations.length}
          </div>
        </div>
      </div>

      {actionSuccess && <Alert type="success" message={actionSuccess} />}
      {actionError && !selectedAttempt && <Alert type="error" message={actionError} />}

      {/* Filter Bar */}
      <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs flex flex-col lg:flex-row gap-3 items-center justify-between">
        <div className="w-full lg:w-80 relative">
          <Search className="h-4 w-4 absolute left-3 top-2.5 text-slate-400" />
          <input
            type="text"
            placeholder="Search student, email, exam, or reason..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-9 pr-3 py-1.5 text-sm rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-200 focus:border-[#1D4ED8]"
          />
        </div>

        <div className="flex flex-wrap w-full lg:w-auto items-center gap-2.5">
          <div className="flex items-center gap-1.5 text-xs text-slate-500">
            <Filter className="h-3.5 w-3.5" /> Filter:
          </div>

          <select
            value={examFilter}
            onChange={(e) => setExamFilter(e.target.value)}
            className="text-xs rounded-lg border border-slate-300 py-1.5 px-2.5 bg-white text-slate-700 focus:outline-none focus:border-[#1D4ED8] max-w-xs"
          >
            <option value="all">All Permitted Exams ({data.exams.length})</option>
            {data.exams.map((ex) => (
              <option key={ex.id} value={ex.id}>
                [{ex.departmentCode}] {ex.title}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) =>
              setStatusFilter(
                e.target.value as 'all' | 'terminated_only' | 'terminated_or_flagged' | 'clean'
              )
            }
            className="text-xs rounded-lg border border-slate-300 py-1.5 px-2.5 bg-white text-slate-700 focus:outline-none focus:border-[#1D4ED8]"
          >
            <option value="all">All Integrity States</option>
            <option value="terminated_only">Terminated Attempts Only</option>
            <option value="terminated_or_flagged">Terminated / With Violations</option>
            <option value="clean">Clean Attempts Only</option>
          </select>
        </div>
      </div>

      {/* Attempts List */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-4">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-[#1D4ED8]" />
            Examination Attempt Records ({filteredAttempts.length})
          </h2>
        </div>

        {filteredAttempts.length === 0 ? (
          <EmptyState
            title="No matching integrity records"
            description="No examination attempts match your current search or integrity filter within your permitted scope."
          />
        ) : (
          <div className="space-y-4">
            {filteredAttempts.map((att) => {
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
                  <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center gap-1.5 text-sm font-bold text-slate-900">
                          <User className="h-4 w-4 text-slate-500" />
                          {att.student.fullName}
                        </span>
                        <span className="text-xs text-slate-500">({att.student.email})</span>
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

                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                        <Link
                          href={`${baseExamPath}/${att.examId}`}
                          className="font-semibold text-[#1D4ED8] hover:underline inline-flex items-center gap-1"
                        >
                          [{att.departmentCode}] {att.examTitle}
                          <ArrowUpRight className="h-3 w-3" />
                        </Link>
                        <span>• Attempt #{att.attemptNumber}</span>
                        <span>• Violations: {att.violationCount}</span>
                        <span>
                          • Usage:{' '}
                          {att.studentStats.allowUnlimitedAttempts
                            ? `${att.studentStats.attemptsUsed} (Unlimited)`
                            : `${att.studentStats.attemptsUsed} / ${att.studentStats.effectiveMaxAttempts}`}
                          {!att.studentStats.allowUnlimitedAttempts &&
                            att.studentStats.authorizedExtraAttempts > 0 && (
                              <span className="text-emerald-700 font-semibold ml-1">
                                (+{att.studentStats.authorizedExtraAttempts} extra)
                              </span>
                            )}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={!att.studentStats.canAuthorizeRetake}
                        onClick={() => openAuthorizeModal(att)}
                        title={
                          att.studentStats.authorizeBlockedReason ||
                          'Grant additional retake attempt(s)'
                        }
                      >
                        <RotateCcw className="h-3.5 w-3.5 mr-1.5" />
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
                    {att.percentage !== null && (
                      <span>Score: {att.percentage.toFixed(2)}%</span>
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
                      Clean session — zero violation events recorded.
                    </div>
                  ) : (
                    <div className="bg-white rounded-lg border border-slate-200 divide-y divide-slate-100">
                      {att.events.map((ev) => (
                        <div
                          key={ev.id}
                          className="px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs"
                        >
                          <div className="flex items-start gap-2">
                            {att.status === 'terminated' ? (
                              <ShieldAlert className="h-3.5 w-3.5 text-rose-500 shrink-0 mt-0.5" />
                            ) : (
                              <AlertTriangle className="h-3.5 w-3.5 text-amber-500 shrink-0 mt-0.5" />
                            )}
                            <div>
                              <span className="font-semibold text-slate-800">
                                {getViolationEventLabel(ev.eventType)}
                              </span>{' '}
                              <span className="text-[11px] font-mono text-slate-400">
                                ({ev.eventType})
                              </span>
                              {ev.details && (
                                <span className="text-slate-600 ml-2">— {ev.details}</span>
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
      </div>

      {/* Additional-Attempt Authorizations History */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-4">
        <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
          <History className="h-5 w-5 text-blue-600" />
          Additional-Attempt Authorizations History ({data.retakeAuthorizations.length})
        </h2>

        {data.retakeAuthorizations.length === 0 ? (
          <p className="text-xs text-slate-500">
            No additional retake attempts have been authorized yet.
          </p>
        ) : (
          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500">
                  <th className="py-2.5 px-3">Student</th>
                  <th className="py-2.5 px-3">Examination</th>
                  <th className="py-2.5 px-3">Source Attempt</th>
                  <th className="py-2.5 px-3">Extra Granted</th>
                  <th className="py-2.5 px-3">Authorized By</th>
                  <th className="py-2.5 px-3">Reason &amp; Status</th>
                  <th className="py-2.5 px-3">Authorized At</th>
                  {roleLabel === 'Administrator' && <th className="py-2.5 px-3 text-right">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.retakeAuthorizations.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/60">
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-slate-900">{item.studentName}</div>
                      <div className="text-[11px] text-slate-500">{item.studentEmail}</div>
                    </td>
                    <td className="py-2.5 px-3">
                      <Link
                        href={`${baseExamPath}/${item.examId}`}
                        className="font-medium text-[#1D4ED8] hover:underline"
                      >
                        [{item.departmentCode}] {item.examTitle}
                      </Link>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-xs text-slate-600">
                      {item.sourceAttemptNumber ? `Attempt #${item.sourceAttemptNumber}` : '—'}
                    </td>
                    <td className="py-2.5 px-3">
                      <Badge variant={item.revokedAt ? 'default' : 'info'}>
                        +{item.additionalAttempts}
                      </Badge>
                    </td>
                    <td className="py-2.5 px-3">
                      <span className="font-medium text-slate-800">
                        {item.authorizedByName}
                      </span>{' '}
                      <Badge role={item.authorizedByRole} size="sm" />
                    </td>
                    <td className="py-2.5 px-3 text-slate-700 max-w-sm space-y-1">
                      <p>{item.reason}</p>
                      {item.revokedAt ? (
                        <p className="text-[11px] text-rose-700 bg-rose-50 px-2 py-1 rounded border border-rose-200">
                          <strong>Revoked</strong> by {item.revokedByName} — {item.revocationReason}
                        </p>
                      ) : item.isConsumed ? (
                        <Badge variant="default" size="sm">Consumed</Badge>
                      ) : (
                        <Badge variant="success" size="sm">Active Grant</Badge>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                      {new Date(item.createdAt).toLocaleString()}
                    </td>
                    {roleLabel === 'Administrator' && (
                      <td className="py-2.5 px-3 text-right">
                        {item.canRevoke ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setRevokeTarget(item);
                              setRevokeReason('');
                              setActionError(null);
                            }}
                          >
                            Revoke Unused
                          </Button>
                        ) : (
                          <span className="text-[11px] text-slate-400">
                            {item.revokedAt ? 'Revoked' : 'Consumed'}
                          </span>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Modal: Authorize Additional Retake */}
      <Modal
        isOpen={Boolean(selectedAttempt)}
        onClose={() => !isSubmitting && setSelectedAttempt(null)}
        title="Authorize Additional Examination Attempt"
        description={
          selectedAttempt
            ? `Grant additional retake attempt(s) for ${selectedAttempt.student.fullName} on "${selectedAttempt.examTitle}".`
            : ''
        }
        maxWidth="md"
      >
        {selectedAttempt && (
          <form onSubmit={handleAuthorizeSubmit} className="space-y-4">
            {actionError && <Alert type="error" message={actionError} />}

            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700 space-y-1">
              <div>
                <strong>Student:</strong> {selectedAttempt.student.fullName} ({selectedAttempt.student.email})
              </div>
              <div>
                <strong>Examination:</strong> [{selectedAttempt.departmentCode}] {selectedAttempt.examTitle}
              </div>
              <div>
                <strong>Attempts Used / Effective Limit:</strong>{' '}
                {selectedAttempt.studentStats.allowUnlimitedAttempts
                  ? `${selectedAttempt.studentStats.attemptsUsed} attempt(s) (Unlimited policy — termination hold active)`
                  : `${selectedAttempt.studentStats.attemptsUsed} / ${selectedAttempt.studentStats.effectiveMaxAttempts}`}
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
              placeholder="e.g. Proctor approved retake after technical/fullscreen interruption"
              helperText="Minimum 5 characters. Recorded permanently in retake history & audit logs."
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

      {/* Modal: Revoke Unused Retake Authorization (Admin only) */}
      <Modal
        isOpen={Boolean(revokeTarget)}
        onClose={() => !isSubmitting && setRevokeTarget(null)}
        title="Revoke Unused Retake Authorization"
        description={
          revokeTarget
            ? `Revoke +${revokeTarget.additionalAttempts} extra attempt(s) for ${revokeTarget.studentName} on "${revokeTarget.examTitle}". Historical authorization records remain intact.`
            : ''
        }
        maxWidth="md"
      >
        {revokeTarget && (
          <form onSubmit={handleRevokeSubmit} className="space-y-4">
            {actionError && <Alert type="error" message={actionError} />}
            <Input
              label="Mandatory Revocation Reason"
              name="revocationReason"
              value={revokeReason}
              onChange={(e) => setRevokeReason(e.target.value)}
              placeholder="e.g. Retake granted in error before review completed"
              helperText="Minimum 5 characters. Audited permanently."
              required
            />
            <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
              <Button
                type="button"
                variant="outline"
                disabled={isSubmitting}
                onClick={() => setRevokeTarget(null)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="danger" isLoading={isSubmitting}>
                Confirm Revocation
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
