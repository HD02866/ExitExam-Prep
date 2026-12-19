import Link from 'next/link';
import { and, asc, count, desc, eq, inArray } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import {
  courses,
  departments,
  instructorDepartments,
  profiles,
} from '@/db/schema/mysql/academic';
import { exams } from '@/db/schema/mysql/exams';
import { requireInstructor } from '@/lib/auth-helpers';
import { mapCourseRow, mapDepartmentRow } from '@/lib/db/mappers';
import { Badge } from '@/components/ui/Badge';
import { EmptyState } from '@/components/ui/EmptyState';
import type { Course, Department } from '@/types/database.types';
import { Building2, BookOpen, ClipboardCheck, ShieldAlert, Users } from 'lucide-react';

export const dynamic = 'force-dynamic';

export default async function InstructorDepartmentsPage() {
  const { profile } = await requireInstructor();

  const assignmentRows = await mysqlDb
    .select({ department: departments })
    .from(instructorDepartments)
    .innerJoin(departments, eq(instructorDepartments.departmentId, departments.id))
    .where(eq(instructorDepartments.instructorId, profile.id))
    .orderBy(desc(instructorDepartments.createdAt));

  const assignedDepartments: Department[] = assignmentRows.map((row) =>
    mapDepartmentRow(row.department)
  );
  const deptIds = assignedDepartments.map((d) => d.id);

  let deptCourses: Course[] = [];
  const examCountByDept = new Map<string, number>();
  const studentCountByDept = new Map<string, number>();

  if (deptIds.length > 0) {
    const [courseRows, examCounts, studentCounts] = await Promise.all([
      mysqlDb
        .select()
        .from(courses)
        .where(inArray(courses.departmentId, deptIds))
        .orderBy(asc(courses.code)),
      mysqlDb
        .select({
          departmentId: exams.departmentId,
          total: count(),
        })
        .from(exams)
        .where(inArray(exams.departmentId, deptIds))
        .groupBy(exams.departmentId),
      mysqlDb
        .select({
          departmentId: profiles.departmentId,
          total: count(),
        })
        .from(profiles)
        .where(
          and(
            eq(profiles.role, 'student'),
            eq(profiles.accountStatus, 'active'),
            inArray(profiles.departmentId, deptIds)
          )
        )
        .groupBy(profiles.departmentId),
    ]);

    deptCourses = courseRows.map(mapCourseRow);
    for (const row of examCounts) {
      examCountByDept.set(row.departmentId, Number(row.total ?? 0));
    }
    for (const row of studentCounts) {
      if (row.departmentId) {
        studentCountByDept.set(row.departmentId, Number(row.total ?? 0));
      }
    }
  }

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            Assigned Academic Departments
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Review the university departments, authorized courses, and departmental metrics assigned to your faculty profile
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/instructor/exams"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
          >
            <ClipboardCheck className="h-3.5 w-3.5 text-[#1D4ED8]" />
            Manage Exams
          </Link>
          <Link
            href="/instructor/integrity"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
          >
            <ShieldAlert className="h-3.5 w-3.5 text-[#1D4ED8]" />
            Integrity &amp; Retakes
          </Link>
        </div>
      </div>

      {assignedDepartments.length > 0 ? (
        <div className="space-y-6">
          {assignedDepartments.map((dept) => {
            const coursesInDept = deptCourses.filter((c) => c.department_id === dept.id);
            const totalExams = examCountByDept.get(dept.id) ?? 0;
            const totalActiveStudents = studentCountByDept.get(dept.id) ?? 0;

            return (
              <div
                key={dept.id}
                className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden"
              >
                {/* Department Header */}
                <div className="p-5 border-b border-slate-100 bg-slate-50/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <span className="font-mono text-sm font-bold px-2.5 py-1 rounded-lg bg-blue-100 text-[#1D4ED8] border border-blue-200">
                      {dept.code}
                    </span>
                    <div>
                      <h3 className="text-base font-bold text-slate-900">{dept.name}</h3>
                      {dept.description && (
                        <p className="text-xs text-slate-500 mt-0.5">{dept.description}</p>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1 text-xs px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
                      <Users className="h-3 w-3 text-slate-500" />
                      {totalActiveStudents} Active Students
                    </span>
                    <span className="inline-flex items-center gap-1 text-xs px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
                      <ClipboardCheck className="h-3 w-3 text-slate-500" />
                      {totalExams} Exams
                    </span>
                    <Badge variant={dept.is_active ? 'success' : 'warning'}>
                      {dept.is_active ? 'Active Department' : 'Inactive Department'}
                    </Badge>
                  </div>
                </div>

                {/* Courses in this Department */}
                <div className="p-5">
                  <h4 className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-3 flex items-center gap-1.5">
                    <BookOpen className="h-3.5 w-3.5" /> Department Courses ({coursesInDept.length})
                  </h4>

                  {coursesInDept.length > 0 ? (
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                      {coursesInDept.map((course) => (
                        <div
                          key={course.id}
                          className="p-3.5 rounded-lg border border-slate-200/80 bg-white hover:border-slate-300 transition-all flex flex-col justify-between"
                        >
                          <div>
                            <div className="flex items-center justify-between mb-1.5">
                              <span className="font-mono text-xs font-bold text-slate-800">
                                {course.code}
                              </span>
                              <Badge variant={course.is_active ? 'success' : 'warning'}>
                                {course.is_active ? 'Active' : 'Inactive'}
                              </Badge>
                            </div>
                            <h5 className="font-semibold text-slate-900 text-sm">
                              {course.title}
                            </h5>
                            <p className="text-xs text-slate-500 mt-1 line-clamp-2">
                              {course.description || 'No course syllabus description.'}
                            </p>
                          </div>
                          <div className="mt-3 pt-2 border-t border-slate-100 text-[11px] text-slate-400">
                            Course ID: {course.id.substring(0, 8)}...
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="p-4 rounded-lg border border-dashed border-slate-200 text-center text-xs text-slate-500">
                      No courses have been registered under this department yet.
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <EmptyState
          title="No departments assigned"
          description="You currently have no authorized academic departments. Your university administrator must assign you to a department."
          icon={<Building2 className="h-6 w-6" />}
        />
      )}
    </div>
  );
}
