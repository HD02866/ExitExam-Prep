'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { startExamAttempt } from '@/actions/attempts';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import {
  ExamBrandMark,
  ExamThemeToggleButton,
  useExamTheme,
} from '@/components/exams/ExamRoomTheme';
import type { Course, Department, Exam, ExamAttempt } from '@/types/database.types';
import {
  AlertTriangle,
  ArrowLeft,
  Award,
  BookOpen,
  CheckCircle2,
  Clock,
  Eye,
  FileCheck,
  Maximize2,
  PlayCircle,
  ShieldCheck,
} from 'lucide-react';

interface ExamInstructionsClientProps {
  exam: Exam;
  department: Department;
  course: Course | null;
  attempts: ExamAttempt[];
  authorizedExtraAttempts?: number;
  terminationHoldActive?: boolean;
  terminationRetakeAuthorized?: boolean;
  startBlockReason?: string | null;
}

export function ExamInstructionsClient({
  exam,
  department,
  course,
  attempts,
  authorizedExtraAttempts = 0,
  terminationHoldActive = false,
  terminationRetakeAuthorized = false,
  startBlockReason = null,
}: ExamInstructionsClientProps) {
  const router = useRouter();
  const { isDark, toggleTheme } = useExamTheme();
  const [isStarting, setIsStarting] = useState(false);
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  const [acknowledgedRules, setAcknowledgedRules] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeAttempt = attempts.find((a) => a.status === 'in_progress') ?? null;
  const attemptsUsed = attempts.length;
  const isUnlimited = Boolean(exam.allow_unlimited_attempts);
  const effectiveMaxAttempts = exam.max_attempts + authorizedExtraAttempts;
  const attemptsRemaining = isUnlimited
    ? Number.POSITIVE_INFINITY
    : Math.max(0, effectiveMaxAttempts - attemptsUsed);
  const canStartNew =
    !activeAttempt &&
    !terminationHoldActive &&
    (isUnlimited || attemptsRemaining > 0);

  async function requestFullscreenSafely() {
    try {
      if (
        typeof document !== 'undefined' &&
        document.documentElement?.requestFullscreen &&
        !document.fullscreenElement
      ) {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      // Browser may block fullscreen or user may decline; the exam room shows a manual prompt
    }
  }

  async function executeStartOrResume() {
    setIsStarting(true);
    setError(null);

    await requestFullscreenSafely();

    if (activeAttempt) {
      router.push(`/student/exams/${exam.id}/take`);
      return;
    }

    const res = await startExamAttempt(exam.id);
    if (res.error) {
      setError(res.error);
      setIsStarting(false);
      setIsConfirmOpen(false);
      return;
    }

    router.push(`/student/exams/${exam.id}/take`);
  }

  function handlePrimaryAction() {
    if (activeAttempt) {
      void executeStartOrResume();
      return;
    }
    setAcknowledgedRules(false);
    setIsConfirmOpen(true);
  }

  const cardSurface = isDark
    ? 'bg-slate-900 border-slate-800 text-slate-100'
    : 'bg-white border-slate-200 text-slate-900';

  const subtleSurface = isDark
    ? 'bg-slate-800/70 border-slate-700 text-slate-200'
    : 'bg-slate-50 border-slate-100 text-slate-900';

  return (
    <div
      data-portal-theme={isDark ? 'dark' : 'light'}
      className={`max-w-3xl mx-auto space-y-6 rounded-2xl transition-colors ${
        isDark ? 'portal-dark p-4 sm:p-6 bg-slate-950 text-slate-100' : ''
      }`}
    >
      <div className="flex items-center justify-between gap-3">
        <Link
          href="/student/exams"
          className={`inline-flex items-center gap-1.5 text-xs font-semibold transition-colors ${
            isDark
              ? 'text-slate-400 hover:text-white'
              : 'text-slate-500 hover:text-slate-900'
          }`}
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Available Examinations
        </Link>

        <ExamThemeToggleButton isDark={isDark} onToggle={toggleTheme} />
      </div>

      {error && <Alert type="error" title="Cannot Start Examination" message={error} />}

      {terminationHoldActive && (
        <Alert
          type="error"
          title="Retake Authorization Required"
          message={
            startBlockReason ||
            'Your previous examination attempt was terminated due to integrity violations. An administrator or authorized instructor must explicitly authorize a retake before you can start another attempt.'
          }
        />
      )}

      {!terminationHoldActive && terminationRetakeAuthorized && (
        <Alert
          type="info"
          title="Retake Authorized by Staff"
          message="An administrator or authorized instructor has explicitly authorized a new retake attempt following your previous terminated attempt. Your previous termination record remains preserved."
        />
      )}

      <div className={`rounded-2xl border shadow-xs overflow-hidden ${cardSurface}`}>
        <div className="p-6 sm:p-8 border-b border-[#1E3A63] bg-gradient-to-r from-[#0F1F3A] via-[#142B4D] to-[#1E3A8A] text-white space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <ExamBrandMark dark />
            <span className="font-mono text-xs px-2.5 py-1 rounded-full bg-white/10 text-slate-200 border border-white/15">
              {department.code} — {department.name}
            </span>
          </div>

          <div>
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <Badge variant={exam.exam_type === 'exit_exam' ? 'purple' : 'info'}>
                {exam.exam_type === 'exit_exam' ? 'Exit Examination' : 'Course Examination'}
              </Badge>
              <span className="text-xs text-slate-300 font-mono">Year {exam.exam_year}</span>
            </div>
            <h1 className="text-2xl font-bold tracking-tight">{exam.title}</h1>
            {course && (
              <p className="text-sm text-blue-200 mt-1 flex items-center gap-1.5">
                <BookOpen className="h-4 w-4" />
                {course.code} — {course.title}
              </p>
            )}
            {exam.description && (
              <p className="text-sm text-slate-300 mt-3 leading-relaxed">
                {exam.description}
              </p>
            )}
          </div>
        </div>

        <div className="p-6 sm:p-8 space-y-6">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className={`p-3.5 rounded-xl border ${subtleSurface}`}>
              <span className="text-[11px] font-medium text-slate-400 uppercase block">
                Duration
              </span>
              <span className="text-base font-bold flex items-center gap-1.5 mt-1">
                <Clock className="h-4 w-4 text-[#1D4ED8]" />
                {exam.duration_minutes} min
              </span>
            </div>
            <div className={`p-3.5 rounded-xl border ${subtleSurface}`}>
              <span className="text-[11px] font-medium text-slate-400 uppercase block">
                Questions
              </span>
              <span className="text-base font-bold flex items-center gap-1.5 mt-1">
                <FileCheck className="h-4 w-4 text-blue-500" />
                {exam.total_questions}
              </span>
            </div>
            <div className={`p-3.5 rounded-xl border ${subtleSurface}`}>
              <span className="text-[11px] font-medium text-slate-400 uppercase block">
                Passing Score
              </span>
              <span className="text-base font-bold flex items-center gap-1.5 mt-1">
                <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                {exam.passing_score}%
              </span>
            </div>
            <div className={`p-3.5 rounded-xl border ${subtleSurface}`}>
              <span className="text-[11px] font-medium text-slate-400 uppercase block">
                Attempts Used
              </span>
              <span className="text-base font-bold block mt-1">
                {isUnlimited
                  ? `${attemptsUsed} (Unlimited)`
                  : `${attemptsUsed} / ${effectiveMaxAttempts}`}
              </span>
              {isUnlimited ? (
                <span className="text-[10px] font-semibold text-[#3B82F6] block mt-0.5">
                  Unlimited sequential retakes
                </span>
              ) : authorizedExtraAttempts > 0 ? (
                <span className="text-[10px] font-semibold text-[#3B82F6] block mt-0.5">
                  Includes +{authorizedExtraAttempts} authorized retake(s)
                </span>
              ) : (
                <span className="text-[10px] text-slate-400 block mt-0.5">
                  {attemptsRemaining} remaining
                </span>
              )}
            </div>
          </div>

          <div
            className={`p-4 rounded-xl border space-y-2.5 text-xs ${
              isDark
                ? 'border-slate-700 bg-slate-800/50 text-slate-300'
                : 'border-slate-200 bg-slate-50/70 text-slate-700'
            }`}
          >
            <div
              className={`flex items-center gap-2 font-semibold text-sm ${
                isDark ? 'text-white' : 'text-slate-900'
              }`}
            >
              <ShieldCheck className="h-4 w-4 text-emerald-500" />
              Examination Rules, Integrity Monitoring &amp; Timing Policy
            </div>
            <ul className="list-disc pl-5 space-y-1.5 leading-relaxed">
              <li>
                The examination timer begins when you start an attempt and is strictly controlled by the server ({exam.duration_minutes} minutes from start time).
              </li>
              <li>
                Selected answers and review flags are persisted to the server. Refreshing or reconnecting resumes your active session without resetting the clock.
              </li>
              <li className="flex items-start gap-1.5">
                <span className="inline-flex items-center gap-1 font-semibold">
                  <Maximize2 className="h-3.5 w-3.5 text-emerald-500 inline shrink-0" />
                  Fullscreen &amp; focus monitoring:
                </span>
                <span>
                  The exam room requests fullscreen mode and enforces a three-strike integrity policy on fullscreen exits, tab switches, window blur, and navigation attempts: <strong>Strike 1 = Warning 1</strong>, <strong>Strike 2 = Final Warning</strong>, <strong>Strike 3 = Immediate Attempt Termination</strong> (counted toward your attempt limit).
                </span>
              </li>
              <li>
                Once the official deadline expires, further answer modifications are rejected and your attempt is finalized automatically using your saved responses.
              </li>
              <li>
                Submitting an examination is final and cannot be reopened.
              </li>
            </ul>
          </div>

          <div
            className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t ${
              isDark ? 'border-slate-800' : 'border-slate-100'
            }`}
          >
            <span className={`text-xs ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
              {activeAttempt
                ? `Active Attempt #${activeAttempt.attempt_number} is currently in progress.`
                : terminationHoldActive
                  ? 'Retake blocked pending explicit staff authorization after termination.'
                  : terminationRetakeAuthorized
                    ? 'Staff retake authorization granted. You may start your new attempt now.'
                    : isUnlimited
                      ? attemptsUsed > 0
                        ? 'Unlimited sequential retakes enabled. Another attempt is available now.'
                        : 'Unlimited sequential attempts policy active.'
                      : attemptsRemaining > 0
                        ? `${attemptsRemaining} attempt(s) remaining.`
                        : 'You have used all permitted attempts for this examination.'}
            </span>

            {activeAttempt || canStartNew ? (
              <Button
                variant="primary"
                size="md"
                onClick={handlePrimaryAction}
                isLoading={isStarting}
              >
                <PlayCircle className="h-4 w-4 mr-2" />
                {activeAttempt
                  ? 'Resume Active Examination'
                  : attemptsUsed > 0
                    ? 'Retake Examination'
                    : 'Start Examination'}
              </Button>
            ) : attempts[0] ? (
              <Link href={`/student/results/${attempts[0].id}`}>
                <Button variant="outline" size="md">
                  <Award className="h-4 w-4 mr-2" />
                  View Latest Result
                </Button>
              </Link>
            ) : null}
          </div>
        </div>
      </div>

      {attempts.length > 0 && (
        <div className={`rounded-xl border p-5 shadow-xs space-y-3 ${cardSurface}`}>
          <h2 className="text-sm font-bold">Your Previous Attempts</h2>
          <div
            className={`divide-y text-xs ${
              isDark ? 'divide-slate-800' : 'divide-slate-100'
            }`}
          >
            {attempts.map((att) => (
              <div
                key={att.id}
                className="py-2.5 flex items-center justify-between gap-3"
              >
                <div className="flex items-center gap-2.5">
                  <span className="font-semibold">Attempt #{att.attempt_number}</span>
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
                  <span className={isDark ? 'text-slate-400' : 'text-slate-500'}>
                    {new Date(att.started_at).toLocaleString()}
                  </span>
                </div>
                {att.status === 'in_progress' ? (
                  <Link
                    href={`/student/exams/${exam.id}/take`}
                    className="font-semibold text-[#3B82F6] hover:underline"
                  >
                    Resume &rarr;
                  </Link>
                ) : att.status === 'terminated' ? (
                  <Link
                    href={`/student/results/${att.id}`}
                    className="font-semibold text-rose-600 hover:underline"
                  >
                    Terminated ({att.violation_count}/3) &rarr;
                  </Link>
                ) : (
                  <Link
                    href={`/student/results/${att.id}`}
                    className="font-semibold text-[#1D4ED8] hover:underline"
                  >
                    {att.percentage !== null ? `${att.percentage}%` : 'View'} &rarr;
                  </Link>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Pre-Start Confirmation Modal */}
      <Modal
        isOpen={isConfirmOpen}
        onClose={() => !isStarting && setIsConfirmOpen(false)}
        title="Ready to Begin Examination?"
        maxWidth="sm"
      >
        <div className="space-y-4">
          <div className="flex items-start gap-3">
            <div className="p-2 rounded-full bg-blue-50 text-[#1D4ED8] shrink-0">
              <Eye className="h-5 w-5" />
            </div>
            <div className="text-xs text-slate-600 leading-relaxed space-y-2">
              <p>
                {isUnlimited ? (
                  <>
                    Once started, your <strong>{exam.duration_minutes}-minute</strong> countdown begins immediately on the server (Unlimited sequential attempt policy).
                  </>
                ) : (
                  <>
                    Once started, your <strong>{exam.duration_minutes}-minute</strong> countdown begins immediately on the server and consumes <strong>1 of your {effectiveMaxAttempts}</strong> permitted attempt(s).
                  </>
                )}
              </p>
              <p>
                Fullscreen examination mode will be requested and tab/window switches will be audited. Ensure a stable environment before continuing.
              </p>
            </div>
          </div>

          <label className="flex items-start gap-2.5 p-3 rounded-lg bg-slate-50 border border-slate-200 cursor-pointer text-xs text-slate-700">
            <input
              type="checkbox"
              checked={acknowledgedRules}
              onChange={(e) => setAcknowledgedRules(e.target.checked)}
              className="mt-0.5 rounded border-slate-300 text-[#1D4ED8] focus:ring-[#1D4ED8]"
            />
            <span>
              I have read the instructions and agree to complete this examination independently under integrity monitoring.
            </span>
          </label>

          {!acknowledgedRules && (
            <div className="flex items-center gap-1.5 text-[11px] text-amber-700">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              Please acknowledge the examination rules above to begin.
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isStarting}
              onClick={() => setIsConfirmOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              isLoading={isStarting}
              disabled={!acknowledgedRules}
              onClick={executeStartOrResume}
            >
              Confirm &amp; Enter Exam Room
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
