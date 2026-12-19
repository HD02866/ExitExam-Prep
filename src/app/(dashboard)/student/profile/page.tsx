import Link from 'next/link';
import { and, asc, eq } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { courses, departments } from '@/db/schema/mysql/academic';
import { requireAuth, getCurrentUserAuthFlags } from '@/lib/auth-helpers';
import { getOwnRecoveryCodeStatus } from '@/lib/auth-challenges';
import { isEmailDeliveryConfigured } from '@/lib/email/mailer';
import { mapCourseRow, mapDepartmentRow } from '@/lib/db/mappers';
import { fetchAttemptHistoryForStudent } from '@/lib/db/student-exams';
import { ProfileForm } from '@/components/profile/ProfileForm';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import type { Course, Department, ExamAttemptWithExam } from '@/types/database.types';
import {
  ArrowRight,
  Award,
  BookOpen,
  Building2,
  ClipboardCheck,
  Clock,
} from 'lucide-react';

export const dynamic = 'force-dynamic';

export default async function StudentProfilePage() {
  const { user, profile } = await requireAuth();

  const [authFlags, recoveryStatus, deptRows, attempts] = await Promise.all([
    getCurrentUserAuthFlags(user.id),
    getOwnRecoveryCodeStatus(profile.id),
    mysqlDb
      .select()
      .from(departments)
      .where(eq(departments.isActive, true))
      .orderBy(asc(departments.name)),
    profile.role === 'student'
      ? fetchAttemptHistoryForStudent(profile.id)
      : Promise.resolve([] as ExamAttemptWithExam[]),
  ]);

  const currentUsername = authFlags?.username ?? null;
  const emailVerified = authFlags?.emailVerified ?? false;
  const emailDeliveryConfigured = isEmailDeliveryConfigured();
  const activeDepartments: Department[] = deptRows.map(mapDepartmentRow);

  let declaredDepartment: Department | null =
    activeDepartments.find((d) => d.id === profile.department_id) ?? null;
  let declaredCourses: Course[] = [];

  if (profile.department_id) {
    const [declaredDeptRows, courseRows] = await Promise.all([
      declaredDepartment
        ? Promise.resolve([])
        : mysqlDb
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
    ]);

    if (!declaredDepartment && declaredDeptRows[0]) {
      declaredDepartment = mapDepartmentRow(declaredDeptRows[0]);
    }
    declaredCourses = courseRows.map(mapCourseRow);
  }

  const completedAttempts = attempts.filter((a) => a.status !== 'in_progress');
  const passedCount = completedAttempts.filter((a) => a.passed === true).length;
  const bestPercentage =
    completedAttempts.length > 0
      ? Math.max(...completedAttempts.map((a) => Number(a.percentage ?? 0)))
      : 0;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Student Profile</h1>
        <p className="text-sm text-slate-500 mt-1">
          Manage your identity, password, recovery code, declared department, and examination summary
        </p>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-7">
          <ProfileForm
            profile={profile}
            username={currentUsername}
            emailVerified={emailVerified}
            emailDeliveryConfigured={emailDeliveryConfigured}
            recoveryCodeStatus={recoveryStatus}
            departments={activeDepartments}
            allowDepartmentChange={true}
            fullWidth
          />
        </div>

        <div className="xl:col-span-5 space-y-6">
          {/* Declared Department & Curriculum Courses */}
          <Card
            title="Academic Department & Courses"
            subtitle="Your declared degree major and active curriculum courses"
            action={
              <Link
                href="/student/departments"
                className="text-xs font-semibold text-[#1D4ED8] hover:text-[#1E40AF] inline-flex items-center gap-1"
              >
                Explore <ArrowRight className="h-3 w-3" />
              </Link>
            }
          >
            {declaredDepartment ? (
              <div className="space-y-4">
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2">
                  <div>
                    <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-blue-100 text-[#1D4ED8]">
                      {declaredDepartment.code}
                    </span>
                    <h4 className="text-sm font-bold text-slate-900 mt-1.5">
                      {declaredDepartment.name}
                    </h4>
                  </div>
                  <Badge variant={declaredDepartment.is_active ? 'success' : 'warning'}>
                    {declaredDepartment.is_active ? 'Active' : 'Inactive'}
                  </Badge>
                </div>

                {declaredCourses.length > 0 ? (
                  <div className="space-y-2">
                    <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                      <BookOpen className="h-3.5 w-3.5" />
                      Active Courses ({declaredCourses.length})
                    </span>
                    <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden text-xs">
                      {declaredCourses.slice(0, 6).map((course) => (
                        <div
                          key={course.id}
                          className="p-2.5 bg-white flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <span className="font-mono font-bold text-slate-800 mr-2">
                              {course.code}
                            </span>
                            <span className="text-slate-700 truncate">{course.title}</span>
                          </div>
                          <Badge variant="success">Active</Badge>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">
                    No active courses are listed under this department yet.
                  </p>
                )}
              </div>
            ) : (
              <div className="p-4 rounded-xl border border-dashed border-amber-300 bg-amber-50/60 text-xs space-y-2">
                <div className="flex items-center gap-2 font-semibold text-amber-900">
                  <Building2 className="h-4 w-4 text-amber-600" />
                  Department Not Declared
                </div>
                <p className="text-amber-800">
                  Select your primary department using the form or the Departments page to unlock tailored examinations.
                </p>
              </div>
            )}
          </Card>

          {/* Student Examination & Result History */}
          {profile.role === 'student' && (
            <Card
              title="Examination & Result History"
              subtitle="Overview of your personal examination attempts and scores"
              action={
                <Link
                  href="/student/results"
                  className="text-xs font-semibold text-[#1D4ED8] hover:text-[#1E40AF] inline-flex items-center gap-1"
                >
                  All Results <ArrowRight className="h-3 w-3" />
                </Link>
              }
            >
              <div className="space-y-4">
                <div className="grid grid-cols-3 gap-2.5">
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-100">
                    <span className="text-[11px] text-slate-500 block">Attempts</span>
                    <span className="text-lg font-bold text-slate-900">{attempts.length}</span>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-100">
                    <span className="text-[11px] text-slate-500 block">Passed</span>
                    <span className="text-lg font-bold text-emerald-700">{passedCount}</span>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-100">
                    <span className="text-[11px] text-slate-500 block">Best Score</span>
                    <span className="text-lg font-bold text-slate-900">
                      {completedAttempts.length > 0 ? `${bestPercentage.toFixed(1)}%` : '—'}
                    </span>
                  </div>
                </div>

                {attempts.length > 0 ? (
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden text-xs">
                    {attempts.slice(0, 4).map((att) => (
                      <div key={att.id} className="p-3 bg-white flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 truncate">
                            {att.exam_title}
                          </div>
                          <div className="text-[11px] text-slate-500 flex items-center gap-2 mt-0.5">
                            <span>Attempt #{att.attempt_number}</span>
                            <span className="inline-flex items-center gap-1">
                              <Clock className="h-3 w-3" />
                              {new Date(att.submitted_at || att.started_at).toLocaleDateString()}
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {att.percentage !== null && (
                            <span className="font-semibold text-slate-800">
                              {Number(att.percentage).toFixed(1)}%
                            </span>
                          )}
                          <Link
                            href={
                              att.status === 'in_progress'
                                ? `/student/exams/${att.exam_id}/take`
                                : `/student/results/${att.id}`
                            }
                            className="text-[#1D4ED8] font-semibold hover:underline"
                          >
                            {att.status === 'in_progress' ? 'Resume' : 'View'}
                          </Link>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-slate-500 bg-slate-50 p-3 rounded-xl border border-slate-100">
                    You have not started any examinations yet.
                  </p>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <Link
                    href="/student/exams"
                    className="flex items-center justify-between p-2.5 rounded-xl border border-slate-200 hover:border-blue-300 text-xs font-semibold text-slate-700 transition-colors"
                  >
                    <span className="flex items-center gap-1.5">
                      <ClipboardCheck className="h-3.5 w-3.5 text-[#1D4ED8]" />
                      Available Exams
                    </span>
                    <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
                  </Link>
                  <Link
                    href="/student/results"
                    className="flex items-center justify-between p-2.5 rounded-xl border border-slate-200 hover:border-blue-300 text-xs font-semibold text-slate-700 transition-colors"
                  >
                    <span className="flex items-center gap-1.5">
                      <Award className="h-3.5 w-3.5 text-[#1D4ED8]" />
                      My Results
                    </span>
                    <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
                  </Link>
                </div>
              </div>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
