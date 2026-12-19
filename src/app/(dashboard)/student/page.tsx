import Link from 'next/link';
import { and, asc, eq } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { courses, departments } from '@/db/schema/mysql/academic';
import { exams } from '@/db/schema/mysql/exams';
import { requireAuth } from '@/lib/auth-helpers';
import { mapCourseRow, mapDepartmentRow } from '@/lib/db/mappers';
import { fetchAttemptHistoryForStudent } from '@/lib/db/student-exams';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import type { Course, Department, ExamAttemptWithExam } from '@/types/database.types';
import {
  GraduationCap,
  BookOpen,
  ArrowRight,
  ShieldCheck,
  AlertCircle,
  CheckCircle2,
  ClipboardCheck,
  Award,
  MessageSquare,
  TrendingUp,
} from 'lucide-react';

export const dynamic = 'force-dynamic';

export default async function StudentDashboardPage() {
  const { profile } = await requireAuth();

  let studentDepartment: Department | null = null;
  let departmentCourses: Course[] = [];
  let publishedExamCount = 0;

  const [deptData, attempts] = await Promise.all([
    profile.department_id
      ? Promise.all([
          mysqlDb
            .select()
            .from(departments)
            .where(eq(departments.id, profile.department_id))
            .limit(1),
          mysqlDb
            .select()
            .from(courses)
            .where(
              and(
                eq(courses.departmentId, profile.department_id),
                eq(courses.isActive, true)
              )
            )
            .orderBy(asc(courses.code)),
          mysqlDb
            .select({ id: exams.id })
            .from(exams)
            .where(
              and(
                eq(exams.departmentId, profile.department_id),
                eq(exams.status, 'published')
              )
            ),
        ])
      : Promise.resolve([[], [], []] as const),
    profile.role === 'student'
      ? fetchAttemptHistoryForStudent(profile.id)
      : Promise.resolve([] as ExamAttemptWithExam[]),
  ]);

  if (profile.department_id) {
    const [deptRows, courseRows, publishedRows] = deptData;
    studentDepartment = deptRows[0] ? mapDepartmentRow(deptRows[0]) : null;
    departmentCourses = courseRows.map(mapCourseRow);
    publishedExamCount = publishedRows.length;
  }

  const completedAttempts = attempts.filter((a) => a.status !== 'in_progress');
  const latestAttempt = attempts[0] ?? null;
  const passedAttempts = completedAttempts.filter((a) => a.passed === true).length;
  const bestPercentage =
    completedAttempts.length > 0
      ? Math.max(...completedAttempts.map((a) => Number(a.percentage ?? 0)))
      : null;

  return (
    <div className="space-y-8">
      {/* Banner */}
      <div className="bg-gradient-to-r from-[#0F1F3A] via-[#142B4D] to-[#1E3A8A] rounded-2xl p-6 sm:p-8 text-white shadow-sm border border-[#1E3A63]">
        <div className="max-w-3xl">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-blue-500/20 text-blue-200 text-xs font-semibold mb-3 border border-blue-400/30">
            <GraduationCap className="h-3.5 w-3.5" />
            Undergraduate Student Portal
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">
            Welcome back, {profile.full_name}
          </h1>
          <p className="mt-2 text-sm text-slate-300 leading-relaxed">
            Prepare for your upcoming university exit examinations and course-level assessments. Explore academic departments and master curriculum concepts.
          </p>
        </div>
      </div>

      {/* Department Status Banner */}
      {!studentDepartment ? (
        <div className="p-5 rounded-2xl border border-amber-200 bg-amber-50/80 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <AlertCircle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-sm font-bold text-amber-900">Academic Department Not Selected</h3>
              <p className="text-xs text-amber-700 mt-0.5">
                Please select your primary university department to filter curriculum courses and tailored exit exam modules.
              </p>
            </div>
          </div>
          <Link href="/student/departments">
            <Button size="sm" variant="primary">
              Select Department &rarr;
            </Button>
          </Link>
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="h-12 w-12 rounded-xl bg-blue-50 text-[#1D4ED8] flex items-center justify-center font-bold text-base border border-blue-200 shrink-0">
              {studentDepartment.code}
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Your Primary Department
                </span>
                <Badge variant={studentDepartment.is_active ? 'success' : 'warning'}>
                  {studentDepartment.is_active ? 'Active' : 'Inactive'}
                </Badge>
              </div>
              <h2 className="text-lg font-bold text-slate-900 mt-0.5">
                {studentDepartment.name}
              </h2>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <Link href="/student/departments">
              <Button size="sm" variant="outline">
                Change Department
              </Button>
            </Link>
          </div>
        </div>
      )}

      {/* Progress & Preparation Snapshot (Students) */}
      {profile.role === 'student' && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <Link
            href="/student/exams"
            className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs hover:border-blue-300 transition-all"
          >
            <span className="text-xs font-medium text-slate-500">Published Exams</span>
            <div className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
              {publishedExamCount}
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">Ready in your department</p>
          </Link>

          <Link
            href="/student/results"
            className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs hover:border-slate-300 transition-all"
          >
            <span className="text-xs font-medium text-slate-500">Attempts Logged</span>
            <div className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
              {attempts.length}
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              {completedAttempts.length} finalized
            </p>
          </Link>

          <Link
            href="/student/results"
            className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs hover:border-blue-300 transition-all"
          >
            <span className="text-xs font-medium text-slate-500">Examinations Passed</span>
            <div className="text-2xl font-bold text-emerald-700 mt-1 tabular-nums">
              {passedAttempts}
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">Met passing score</p>
          </Link>

          <Link
            href="/student/profile"
            className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs hover:border-blue-300 transition-all"
          >
            <span className="text-xs font-medium text-slate-500 flex items-center gap-1">
              <TrendingUp className="h-3.5 w-3.5 text-[#1D4ED8]" aria-hidden="true" />
              Best Score
            </span>
            <div className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
              {bestPercentage !== null ? `${bestPercentage.toFixed(1)}%` : '—'}
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">Personal highest mark</p>
          </Link>
        </div>
      )}

      {/* Latest Attempt Summary (Students) */}
      {profile.role === 'student' && latestAttempt && (
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-blue-50 text-[#1D4ED8] border border-blue-200">
                Recent Result • Attempt #{latestAttempt.attempt_number}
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
                  {latestAttempt.passed ? 'Passed' : 'Failed'}{' '}
                  {latestAttempt.percentage !== null ? `(${latestAttempt.percentage.toFixed(1)}%)` : ''}
                </Badge>
              )}
            </div>
            <h3 className="text-base font-bold text-slate-900">{latestAttempt.exam_title}</h3>
            <p className="text-xs text-slate-500">
              {new Date(latestAttempt.submitted_at || latestAttempt.started_at).toLocaleString()}
            </p>
          </div>
          <Link
            href={
              latestAttempt.status === 'in_progress'
                ? `/student/exams/${latestAttempt.exam_id}/take`
                : `/student/results/${latestAttempt.id}`
            }
          >
            <Button size="sm" variant="outline">
              {latestAttempt.status === 'in_progress' ? 'Resume Examination' : 'Inspect Latest Result'}
              <ArrowRight className="h-3.5 w-3.5 ml-1.5" />
            </Button>
          </Link>
        </div>
      )}

      {/* Courses in Department */}
      <Card
        title={
          studentDepartment
            ? `Curriculum Courses (${studentDepartment.code})`
            : 'Curriculum Courses'
        }
        subtitle={
          studentDepartment
            ? `Active courses tested in ${studentDepartment.name}`
            : 'Select your department to view curriculum courses'
        }
        action={
          <Link
            href="/student/departments"
            className="text-xs font-semibold text-[#1D4ED8] hover:text-[#1E40AF] inline-flex items-center gap-1"
          >
            Explore all departments <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        }
      >
        {departmentCourses.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {departmentCourses.map((course) => (
              <div
                key={course.id}
                className="p-4 rounded-xl border border-slate-200 bg-slate-50/50 hover:bg-white transition-all flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-blue-100 text-[#1D4ED8]">
                      {course.code}
                    </span>
                    <Badge variant="success">Active</Badge>
                  </div>
                  <h4 className="font-semibold text-slate-900 text-sm">{course.title}</h4>
                  <p className="text-xs text-slate-500 mt-1 line-clamp-2">
                    {course.description || 'Exit exam syllabus coverage.'}
                  </p>
                </div>
                <div className="mt-4 pt-3 border-t border-slate-200/60 flex items-center justify-between text-xs text-slate-500">
                  <span className="flex items-center gap-1">
                    <CheckCircle2 className="h-3.5 w-3.5 text-[#1D4ED8]" /> Standardized
                  </span>
                  <span className="text-[11px] font-medium text-slate-400">Exit Tested</span>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="text-center py-8">
            <BookOpen className="mx-auto h-8 w-8 text-slate-400 mb-2" />
            <p className="text-sm font-semibold text-slate-800">
              {studentDepartment
                ? 'No courses active in your department yet'
                : 'No department selected'}
            </p>
            <p className="text-xs text-slate-500 max-w-sm mx-auto mt-1">
              Browse all participating departments to explore course structures across the university.
            </p>
            <div className="mt-4">
              <Link href="/student/departments">
                <Button size="sm" variant="outline">
                  Browse University Departments
                </Button>
              </Link>
            </div>
          </div>
        )}
      </Card>

      {/* Quick Examination & Results Actions */}
      {profile.role === 'student' && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Link
            href="/student/exams"
            className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs hover:border-blue-300 hover:shadow-sm transition-all flex items-center justify-between gap-4"
          >
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-blue-50 text-[#1D4ED8]">
                <ClipboardCheck className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">Take Examinations</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Browse published exit &amp; course exams
                </p>
              </div>
            </div>
            <ArrowRight className="h-4 w-4 text-slate-400 shrink-0" />
          </Link>

          <Link
            href="/student/results"
            className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs hover:border-slate-300 hover:shadow-sm transition-all flex items-center justify-between gap-4"
          >
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-blue-50 text-blue-700">
                <Award className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">Attempt History &amp; Results</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Review scores and previous attempts
                </p>
              </div>
            </div>
            <ArrowRight className="h-4 w-4 text-slate-400 shrink-0" />
          </Link>

          <Link
            href="/student/messages"
            className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs hover:border-blue-300 hover:shadow-sm transition-all flex items-center justify-between gap-4"
          >
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-slate-100 text-slate-700">
                <MessageSquare className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">Contact Faculty &amp; Support</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Message department instructors or admin
                </p>
              </div>
            </div>
            <ArrowRight className="h-4 w-4 text-slate-400 shrink-0" />
          </Link>
        </div>
      )}

      {/* Academic Structure Guidance */}
      <div className="p-4 rounded-xl border border-blue-200/80 bg-blue-50/50 text-xs text-[#142B4D] flex items-start gap-3 shadow-xs">
        <ShieldCheck className="h-4 w-4 text-[#1D4ED8] shrink-0 mt-0.5" />
        <div className="leading-relaxed">
          <p className="font-semibold text-slate-800">Academic Preparation Environment:</p>
          <p className="mt-0.5">
            Your student profile is linked securely to university records. Select your primary department to browse active courses calibrated to your degree curriculum.
          </p>
        </div>
      </div>
    </div>
  );
}
