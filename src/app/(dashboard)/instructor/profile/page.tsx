import Link from 'next/link';
import { asc, count, eq, inArray } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import {
  courses,
  departments,
  instructorDepartments,
} from '@/db/schema/mysql/academic';
import { exams } from '@/db/schema/mysql/exams';
import { requireInstructor, getCurrentUserAuthFlags } from '@/lib/auth-helpers';
import { isEmailDeliveryConfigured } from '@/lib/email/mailer';
import { mapCourseRow, mapDepartmentRow } from '@/lib/db/mappers';
import { ProfileForm } from '@/components/profile/ProfileForm';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import type { Course, Department } from '@/types/database.types';
import {
  ArrowRight,
  BookOpen,
  Building2,
  ClipboardCheck,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';

export const dynamic = 'force-dynamic';

export default async function InstructorProfilePage() {
  const { user, profile } = await requireInstructor();

  const [authFlags, assignmentRows, [{ authoredExamsCount }]] = await Promise.all([
    getCurrentUserAuthFlags(user.id),
    mysqlDb
      .select({ department: departments })
      .from(instructorDepartments)
      .innerJoin(departments, eq(instructorDepartments.departmentId, departments.id))
      .where(eq(instructorDepartments.instructorId, profile.id))
      .orderBy(asc(departments.name)),
    mysqlDb
      .select({ authoredExamsCount: count() })
      .from(exams)
      .where(eq(exams.createdBy, profile.id)),
  ]);

  const assignedDepartments: Department[] = assignmentRows.map((row) =>
    mapDepartmentRow(row.department)
  );
  const deptIds = assignedDepartments.map((d) => d.id);

  let authorizedCourses: Course[] = [];
  let departmentExamsCount = 0;

  if (deptIds.length > 0) {
    const [courseRows, [{ totalDeptExams }]] = await Promise.all([
      mysqlDb
        .select()
        .from(courses)
        .where(inArray(courses.departmentId, deptIds))
        .orderBy(asc(courses.code)),
      mysqlDb
        .select({ totalDeptExams: count() })
        .from(exams)
        .where(inArray(exams.departmentId, deptIds)),
    ]);

    authorizedCourses = courseRows.map(mapCourseRow);
    departmentExamsCount = Number(totalDeptExams ?? 0);
  }

  const currentUsername = authFlags?.username ?? null;
  const emailVerified = authFlags?.emailVerified ?? true;
  const emailDeliveryConfigured = isEmailDeliveryConfigured();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Faculty Profile</h1>
        <p className="text-sm text-slate-500 mt-1">
          Manage your personal credentials, password security, and review your authorized departmental teaching scope
        </p>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-7">
          <ProfileForm
            profile={profile}
            username={currentUsername}
            emailVerified={emailVerified}
            emailDeliveryConfigured={emailDeliveryConfigured}
            allowDepartmentChange={false}
            fullWidth
          />
        </div>

        <div className="xl:col-span-5 space-y-6">
          <Card
            title="Assigned Departments & Courses"
            subtitle="Departments and courses authorized for your faculty profile"
            action={
              <Link
                href="/instructor/departments"
                className="text-xs font-semibold text-[#1D4ED8] hover:text-[#1E40AF] inline-flex items-center gap-1"
              >
                Details <ArrowRight className="h-3 w-3" />
              </Link>
            }
          >
            <div className="space-y-4">
              <div className="grid grid-cols-3 gap-2.5">
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-100">
                  <span className="text-[11px] text-slate-500 block">Departments</span>
                  <span className="text-lg font-bold text-slate-900">
                    {assignedDepartments.length}
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-100">
                  <span className="text-[11px] text-slate-500 block">Courses</span>
                  <span className="text-lg font-bold text-slate-900">
                    {authorizedCourses.length}
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-100">
                  <span className="text-[11px] text-slate-500 block">Dept Exams</span>
                  <span className="text-lg font-bold text-slate-900">
                    {departmentExamsCount}
                  </span>
                </div>
              </div>

              {assignedDepartments.length > 0 ? (
                <div className="space-y-3">
                  {assignedDepartments.map((dept) => {
                    const coursesInDept = authorizedCourses.filter(
                      (c) => c.department_id === dept.id
                    );
                    return (
                      <div
                        key={dept.id}
                        className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/50 space-y-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-blue-100 text-[#1D4ED8]">
                              {dept.code}
                            </span>
                            <span className="text-sm font-semibold text-slate-900">
                              {dept.name}
                            </span>
                          </div>
                          <Badge variant={dept.is_active ? 'success' : 'warning'}>
                            {dept.is_active ? 'Active' : 'Inactive'}
                          </Badge>
                        </div>

                        {coursesInDept.length > 0 ? (
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {coursesInDept.map((course) => (
                              <span
                                key={course.id}
                                className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-md bg-white border border-slate-200 text-slate-700"
                              >
                                <BookOpen className="h-3 w-3 text-[#1D4ED8]" />
                                <strong className="font-mono">{course.code}</strong>
                                <span className="truncate max-w-[140px]">{course.title}</span>
                              </span>
                            ))}
                          </div>
                        ) : (
                          <p className="text-[11px] text-slate-500">
                            No courses currently listed under this department.
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="p-4 rounded-xl border border-dashed border-slate-200 text-center space-y-1">
                  <Building2 className="h-6 w-6 text-slate-400 mx-auto" />
                  <p className="text-xs font-semibold text-slate-800">No departments assigned</p>
                  <p className="text-[11px] text-slate-500">
                    Contact a university administrator to assign your academic departments.
                  </p>
                </div>
              )}

              <div className="text-[11px] text-slate-500 flex items-center justify-between pt-1 border-t border-slate-100">
                <span>Exams authored by you:</span>
                <strong className="text-slate-800">{Number(authoredExamsCount ?? 0)}</strong>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Link
                  href="/instructor/exams"
                  className="flex items-center justify-between p-2.5 rounded-xl border border-slate-200 hover:border-blue-300 text-xs font-semibold text-slate-700 transition-colors"
                >
                  <span className="flex items-center gap-1.5">
                    <ClipboardCheck className="h-3.5 w-3.5 text-[#1D4ED8]" />
                    My Dept Exams
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
                </Link>
                <Link
                  href="/instructor/integrity"
                  className="flex items-center justify-between p-2.5 rounded-xl border border-slate-200 hover:border-blue-300 text-xs font-semibold text-slate-700 transition-colors"
                >
                  <span className="flex items-center gap-1.5">
                    <ShieldAlert className="h-3.5 w-3.5 text-[#1D4ED8]" />
                    Integrity &amp; Retakes
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
                </Link>
              </div>
            </div>
          </Card>

          <div className="p-4 rounded-xl border border-blue-200 bg-blue-50/70 text-xs text-blue-900 flex items-start gap-3">
            <ShieldCheck className="h-4 w-4 text-blue-600 shrink-0 mt-0.5" />
            <div className="leading-relaxed">
              <p className="font-semibold">Faculty Governance Scope:</p>
              <p className="mt-0.5">
                Department assignments are controlled exclusively by university administrators. Exam authoring and student integrity reviews are restricted to your assigned departments.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
