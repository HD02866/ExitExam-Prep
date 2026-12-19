import Link from 'next/link';
import { requireAuth } from '@/lib/auth-helpers';
import { fetchAttemptHistoryForStudent } from '@/lib/db/student-exams';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import {
  ArrowRight,
  Award,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  PlayCircle,
  XCircle,
} from 'lucide-react';

export const dynamic = 'force-dynamic';

function formatAttemptDuration(startedAt: string, endedAt: string | null): string {
  if (!endedAt) return 'In progress';
  const startMs = Date.parse(startedAt);
  const endMs = Date.parse(endedAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return '—';
  const totalSec = Math.round((endMs - startMs) / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins === 0) return `${secs}s`;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

export default async function StudentResultsHistoryPage() {
  const { profile } = await requireAuth();

  if (profile.role !== 'student') {
    return (
      <div className="max-w-xl mx-auto py-10 space-y-4">
        <Alert
          type="info"
          title="Student Attempt History"
          message="Examination attempt history is reserved for student accounts."
        />
        <Link href={`/${profile.role}`}>
          <Button size="sm" variant="outline">
            Return to Dashboard
          </Button>
        </Link>
      </div>
    );
  }

  const attempts = await fetchAttemptHistoryForStudent(profile.id);
  const completedAttempts = attempts.filter((a) => a.status !== 'in_progress');
  const latestAttempt = attempts[0] ?? null;
  const passedCount = completedAttempts.filter((a) => a.passed === true).length;
  const bestPercentage =
    completedAttempts.length > 0
      ? Math.max(...completedAttempts.map((a) => Number(a.percentage ?? 0)))
      : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            My Examination Results &amp; History
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Review your completed examinations, scores, and in-progress sessions
          </p>
        </div>

        <Link href="/student/exams">
          <Button size="sm" variant="primary">
            <ClipboardCheck className="h-4 w-4 mr-1.5" />
            Browse Examinations
          </Button>
        </Link>
      </div>

      {/* Summary Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
          <span className="text-xs font-medium text-slate-500">Total Attempts</span>
          <div className="text-2xl font-bold text-slate-900 mt-1">{attempts.length}</div>
          <p className="text-xs text-slate-400 mt-0.5">
            {completedAttempts.length} finalized
          </p>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
          <span className="text-xs font-medium text-slate-500">Examinations Passed</span>
          <div className="text-2xl font-bold text-emerald-700 mt-1">{passedCount}</div>
          <p className="text-xs text-slate-400 mt-0.5">
            Met departmental pass mark
          </p>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
          <span className="text-xs font-medium text-slate-500">Highest Score</span>
          <div className="text-2xl font-bold text-slate-900 mt-1">
            {completedAttempts.length > 0 ? `${bestPercentage.toFixed(2)}%` : '—'}
          </div>
          <p className="text-xs text-slate-400 mt-0.5">Best finalized percentage</p>
        </div>
      </div>

      {/* Latest Attempt Highlight */}
      {latestAttempt && (
        <div className="bg-white rounded-2xl border border-blue-200/80 p-5 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-blue-50 text-[#1D4ED8] border border-blue-200">
                Latest Attempt (#{latestAttempt.attempt_number})
              </span>
              <Badge
                variant={
                  latestAttempt.status === 'submitted'
                    ? 'success'
                    : latestAttempt.status === 'expired'
                      ? 'warning'
                      : latestAttempt.status === 'terminated'
                        ? 'danger'
                        : 'info'
                }
              >
                {latestAttempt.status.replace('_', ' ')}
              </Badge>
              {latestAttempt.status !== 'in_progress' && latestAttempt.status !== 'terminated' && (
                <Badge variant={latestAttempt.passed ? 'success' : 'danger'}>
                  {latestAttempt.passed ? 'Passed' : 'Did Not Pass'} (
                  {latestAttempt.percentage !== null ? `${latestAttempt.percentage.toFixed(2)}%` : '—'})
                </Badge>
              )}
            </div>
            <h2 className="text-base font-bold text-slate-900">{latestAttempt.exam_title}</h2>
            <p className="text-xs text-slate-500">
              Recorded {new Date(latestAttempt.submitted_at || latestAttempt.started_at).toLocaleString()}
              {' • '}Duration: {formatAttemptDuration(latestAttempt.started_at, latestAttempt.submitted_at)}
            </p>
          </div>
          <Link
            href={
              latestAttempt.status === 'in_progress'
                ? `/student/exams/${latestAttempt.exam_id}/take`
                : `/student/results/${latestAttempt.id}`
            }
          >
            <Button size="sm" variant={latestAttempt.status === 'in_progress' ? 'primary' : 'outline'}>
              {latestAttempt.status === 'in_progress' ? 'Resume Active Attempt' : 'View Latest Result'}
              <ArrowRight className="h-3.5 w-3.5 ml-1.5" />
            </Button>
          </Link>
        </div>
      )}

      {attempts.length > 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/75 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="py-3 px-4">Examination</th>
                  <th className="py-3 px-4">Course</th>
                  <th className="py-3 px-4">Attempt</th>
                  <th className="py-3 px-4">Duration</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Integrity</th>
                  <th className="py-3 px-4">Marks</th>
                  <th className="py-3 px-4">Score / Outcome</th>
                  <th className="py-3 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {attempts.map((att) => (
                  <tr key={att.id} className="hover:bg-slate-50/60 transition-colors">
                    <td className="py-3.5 px-4">
                      <div className="font-semibold text-slate-900">{att.exam_title}</div>
                      <div className="text-xs text-slate-500 flex items-center gap-1 mt-0.5">
                        <Clock className="h-3 w-3" />
                        {new Date(att.submitted_at || att.started_at).toLocaleString()}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-600">
                      {att.course_code ? (
                        <span className="font-mono font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-800">
                          {att.course_code}
                        </span>
                      ) : (
                        <span className="text-slate-400">Exit Exam ({att.department_code})</span>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-xs font-medium text-slate-700">
                      #{att.attempt_number}
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-600 font-mono whitespace-nowrap">
                      {formatAttemptDuration(att.started_at, att.submitted_at)}
                    </td>
                    <td className="py-3.5 px-4">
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
                        {att.status === 'in_progress'
                          ? 'In Progress'
                          : att.status === 'expired'
                            ? 'Expired'
                            : att.status === 'terminated'
                              ? 'Terminated'
                              : 'Submitted'}
                      </Badge>
                    </td>
                    <td className="py-3.5 px-4">
                      <Badge
                        variant={
                          att.integrity_status === 'clean'
                            ? 'success'
                            : att.integrity_status === 'warned'
                              ? 'warning'
                              : 'danger'
                        }
                      >
                        {att.integrity_status.replace('_', ' ')} ({att.violation_count})
                      </Badge>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-700 font-medium">
                      {att.status === 'terminated'
                        ? 'Voided (Integrity)'
                        : att.earned_marks !== null && att.max_marks !== null
                          ? `${att.earned_marks} / ${att.max_marks}`
                          : 'Pending'}
                    </td>
                    <td className="py-3.5 px-4">
                      {att.status === 'in_progress' ? (
                        <span className="text-xs text-slate-400">Active session</span>
                      ) : att.status === 'terminated' ? (
                        <div className="flex items-center gap-2">
                          <Badge variant="danger">
                            <XCircle className="h-3 w-3 mr-1" />
                            Terminated ({att.violation_count}/3)
                          </Badge>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-slate-900">
                            {att.percentage !== null ? `${att.percentage.toFixed(2)}%` : '—'}
                          </span>
                          {att.passed ? (
                            <Badge variant="success">
                              <CheckCircle2 className="h-3 w-3 mr-1" />
                              Passed
                            </Badge>
                          ) : (
                            <Badge variant="danger">
                              <XCircle className="h-3 w-3 mr-1" />
                              Failed
                            </Badge>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      {att.status === 'in_progress' ? (
                        <Link
                          href={`/student/exams/${att.exam_id}/take`}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[#1D4ED8] hover:text-[#1E40AF]"
                        >
                          <PlayCircle className="h-3.5 w-3.5" />
                          Resume
                        </Link>
                      ) : (
                        <Link
                          href={`/student/results/${att.id}`}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700 hover:text-[#1D4ED8]"
                        >
                          Details <ArrowRight className="h-3.5 w-3.5" />
                        </Link>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <EmptyState
            title="No examination attempts yet"
            description="Once you start or submit an examination, your attempt records and official scores will appear here."
            icon={<Award className="h-6 w-6" />}
          />
          <div className="text-center">
            <Link href="/student/exams">
              <Button size="sm" variant="primary">
                Browse Available Examinations
              </Button>
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
