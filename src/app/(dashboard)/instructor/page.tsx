import Link from 'next/link';
import { asc, count, eq, inArray } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import {
  courses,
  departments,
  instructorDepartments,
} from '@/db/schema/mysql/academic';
import { examAttempts } from '@/db/schema/mysql/attempts';
import { exams } from '@/db/schema/mysql/exams';
import { requireInstructor } from '@/lib/auth-helpers';
import { mapCourseRow, mapDepartmentRow } from '@/lib/db/mappers';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import type { Course, Department } from '@/types/database.types';
import {
  Building2,
  BookOpen,
  ClipboardCheck,
  GraduationCap,
  ArrowRight,
  ShieldAlert,
  ShieldCheck,
  UserCircle,
} from 'lucide-react';

export const dynamic = 'force-dynamic';

export default async function InstructorDashboardPage() {
  const { profile } = await requireInstructor();

  // Fetch departments assigned exclusively to the authenticated instructor
  const assignmentRows = await mysqlDb
    .select({ department: departments })
    .from(instructorDepartments)
    .innerJoin(departments, eq(instructorDepartments.departmentId, departments.id))
    .where(eq(instructorDepartments.instructorId, profile.id))
    .orderBy(asc(departments.name));

  const assignedDepartments: Department[] = assignmentRows.map((row) =>
    mapDepartmentRow(row.department)
  );
  const deptIds = assignedDepartments.map((d) => d.id);

  // Fetch courses, exams, and aggregate integrity alert counts restricted to assigned departments
  let deptCourses: Course[] = [];
  let deptExamsCount = 0;
  let publishedDeptExamsCount = 0;
  let deptTerminatedAttemptsCount = 0;

  if (deptIds.length > 0) {
    const [courseRows, deptExamRows] = await Promise.all([
      mysqlDb
        .select()
        .from(courses)
        .where(inArray(courses.departmentId, deptIds))
        .orderBy(asc(courses.code)),
      mysqlDb
        .select({ id: exams.id, status: exams.status })
        .from(exams)
        .where(inArray(exams.departmentId, deptIds)),
    ]);

    deptCourses = courseRows.map(mapCourseRow);
    deptExamsCount = deptExamRows.length;
    publishedDeptExamsCount = deptExamRows.filter((e) => e.status === 'published').length;

    const examIds = deptExamRows.map((e) => e.id);
    if (examIds.length > 0) {
      const [{ terminatedTotal }] = await mysqlDb
        .select({ terminatedTotal: count() })
        .from(examAttempts)
        .where(inArray(examAttempts.examId, examIds));
      deptTerminatedAttemptsCount = Number(terminatedTotal ?? 0);
    }
  }

  return (
    <div className="space-y-8">
      {/* Banner */}
      <div className="bg-gradient-to-r from-[#0F1F3A] via-[#142B4D] to-[#1E3A8A] rounded-2xl p-6 sm:p-8 text-white shadow-sm border border-[#1E3A63]">
        <div className="max-w-3xl">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-blue-500/20 text-blue-200 text-xs font-semibold mb-3 border border-blue-400/30">
            <GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />
            Instructor Academic Faculty Portal
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">
            Welcome, {profile.full_name}
          </h1>
          <p className="mt-2 text-sm text-slate-300 leading-relaxed">
            Oversee your authorized university departments, curate standardized course and exit examinations, and review departmental integrity telemetry.
          </p>
        </div>
      </div>

      {/* Overview Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Link href="/instructor/departments" className="group">
          <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs hover:border-blue-300 hover:shadow-sm transition-all h-full">
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-medium text-slate-500">Authorized Departments</span>
              <div className="p-2 rounded-lg bg-blue-50 text-[#1D4ED8]">
                <Building2 className="h-4 w-4" aria-hidden="true" />
              </div>
            </div>
            <div className="text-2xl font-bold text-[#142B4D] tabular-nums group-hover:text-[#1D4ED8] transition-colors">
              {assignedDepartments.length}
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Departments in your faculty scope
            </p>
          </div>
        </Link>

        <Link href="/instructor/departments" className="group">
          <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs hover:border-purple-300 hover:shadow-sm transition-all h-full">
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-medium text-slate-500">Department Courses</span>
              <div className="p-2 rounded-lg bg-purple-50 text-purple-700">
                <BookOpen className="h-4 w-4" aria-hidden="true" />
              </div>
            </div>
            <div className="text-2xl font-bold text-slate-900 tabular-nums">
              {deptCourses.length}
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Courses within assigned faculties
            </p>
          </div>
        </Link>

        <Link href="/instructor/exams" className="group">
          <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs hover:border-blue-300 hover:shadow-sm transition-all h-full">
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-medium text-slate-500">Department Exams</span>
              <div className="p-2 rounded-lg bg-blue-50 text-blue-700">
                <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
              </div>
            </div>
            <div className="text-2xl font-bold text-slate-900 tabular-nums">
              {deptExamsCount}
            </div>
            <p className="text-xs text-slate-500 mt-1">
              {publishedDeptExamsCount} published for students
            </p>
          </div>
        </Link>

        <Link href="/instructor/integrity" className="group">
          <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs hover:border-amber-300 hover:shadow-sm transition-all h-full">
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-medium text-slate-500">Student Attempts</span>
              <div className="p-2 rounded-lg bg-amber-50 text-amber-700">
                <ShieldAlert className="h-4 w-4" aria-hidden="true" />
              </div>
            </div>
            <div className="text-2xl font-bold text-slate-900 tabular-nums">
              {deptTerminatedAttemptsCount}
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Review integrity &amp; retake requests
            </p>
          </div>
        </Link>
      </div>

      {/* Quick Actions */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Link
          href="/instructor/exams"
          className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs hover:border-blue-300 transition-all flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-blue-50 text-[#1D4ED8]">
              <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <p className="text-sm font-bold text-slate-900">Manage Examinations</p>
              <p className="text-xs text-slate-500">Create exams &amp; question banks</p>
            </div>
          </div>
          <ArrowRight className="h-4 w-4 text-slate-400 shrink-0" aria-hidden="true" />
        </Link>

        <Link
          href="/instructor/integrity"
          className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs hover:border-rose-300 transition-all flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-rose-50 text-rose-700">
              <ShieldAlert className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <p className="text-sm font-bold text-slate-900">Integrity &amp; Retakes</p>
              <p className="text-xs text-slate-500">Audit strikes &amp; grant retakes</p>
            </div>
          </div>
          <ArrowRight className="h-4 w-4 text-slate-400 shrink-0" aria-hidden="true" />
        </Link>

        <Link
          href="/instructor/profile"
          className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs hover:border-slate-300 transition-all flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-slate-100 text-slate-700">
              <UserCircle className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <p className="text-sm font-bold text-slate-900">Faculty Profile</p>
              <p className="text-xs text-slate-500">Identity, password &amp; assignments</p>
            </div>
          </div>
          <ArrowRight className="h-4 w-4 text-slate-400 shrink-0" aria-hidden="true" />
        </Link>
      </div>

      {/* Assigned Departments Preview */}
      <Card
        title="Your Assigned Departments"
        subtitle="Departments you have been assigned to by university administration"
        action={
          <Link
            href="/instructor/departments"
            className="text-xs font-semibold text-[#1D4ED8] hover:text-[#1E40AF] inline-flex items-center gap-1"
          >
            View all courses <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        }
      >
        {assignedDepartments.length > 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {assignedDepartments.map((dept) => {
              const deptCoursesCount = deptCourses.filter(
                (c) => c.department_id === dept.id
              ).length;
              return (
                <div
                  key={dept.id}
                  className="p-4 rounded-xl border border-slate-200 bg-slate-50/50 hover:bg-white transition-all flex flex-col justify-between"
                >
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-blue-100 text-[#1D4ED8]">
                        {dept.code}
                      </span>
                      <Badge variant={dept.is_active ? 'success' : 'warning'}>
                        {dept.is_active ? 'Active' : 'Inactive'}
                      </Badge>
                    </div>
                    <h4 className="font-semibold text-slate-900 text-sm">{dept.name}</h4>
                    <p className="text-xs text-slate-500 mt-1 line-clamp-2">
                      {dept.description || 'No description provided.'}
                    </p>
                  </div>
                  <div className="mt-4 pt-3 border-t border-slate-200/60 flex items-center justify-between text-xs text-slate-600">
                    <span>{deptCoursesCount} Courses in curriculum</span>
                    <Link
                      href="/instructor/departments"
                      className="font-medium text-[#1D4ED8] hover:underline"
                    >
                      Browse &rarr;
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="text-center py-8">
            <Building2 className="mx-auto h-8 w-8 text-slate-400 mb-2" aria-hidden="true" />
            <p className="text-sm font-semibold text-slate-800">No departments assigned yet</p>
            <p className="text-xs text-slate-500 max-w-sm mx-auto mt-1">
              Please contact your university administrator to be assigned to your academic department(s).
            </p>
          </div>
        )}
      </Card>

      {/* Academic Scope Notice */}
      <div className="p-4 rounded-xl border border-blue-200 bg-blue-50/70 text-xs text-blue-900 flex items-start gap-3">
        <ShieldCheck className="h-4 w-4 text-blue-600 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="leading-relaxed">
          <p className="font-semibold">Departmental Faculty Authorization:</p>
          <p className="mt-0.5">
            You are viewing your authorized departmental scope. Course visibility, exam authoring, and integrity reviews are strictly restricted to departments assigned to your faculty profile.
          </p>
        </div>
      </div>
    </div>
  );
}
