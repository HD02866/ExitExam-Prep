import Link from 'next/link';
import { count, desc, eq } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import {
  courses,
  departments,
  instructorDepartments,
  profiles,
} from '@/db/schema/mysql/academic';
import { adminActivityLogs } from '@/db/schema/mysql/audit';
import { examAttempts } from '@/db/schema/mysql/attempts';
import { exams } from '@/db/schema/mysql/exams';
import { requireAdmin } from '@/lib/auth-helpers';
import { mapAdminActivityLogRow } from '@/lib/db/mappers';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import type { AdminActivityLog } from '@/types/database.types';
import {
  Users,
  Building2,
  BookOpen,
  UserCheck,
  ArrowRight,
  ShieldCheck,
  ShieldAlert,
  CheckCircle2,
  ClipboardCheck,
  ClipboardList,
  Clock,
  History,
  UserCircle,
} from 'lucide-react';

export const dynamic = 'force-dynamic';

export default async function AdminDashboardPage() {
  await requireAdmin();

  const [
    [{ total: totalUsers }],
    [{ total: totalStudents }],
    [{ total: totalInstructors }],
    [{ total: totalDepartments }],
    [{ total: activeDepartments }],
    [{ total: totalCourses }],
    [{ total: totalAssignments }],
    [{ total: totalExams }],
    [{ total: publishedExams }],
    [{ total: integrityAlertCount }],
    [{ total: totalActivityLogs }],
    recentLogRows,
  ] = await Promise.all([
    mysqlDb.select({ total: count() }).from(profiles),
    mysqlDb
      .select({ total: count() })
      .from(profiles)
      .where(eq(profiles.role, 'student')),
    mysqlDb
      .select({ total: count() })
      .from(profiles)
      .where(eq(profiles.role, 'instructor')),
    mysqlDb.select({ total: count() }).from(departments),
    mysqlDb
      .select({ total: count() })
      .from(departments)
      .where(eq(departments.isActive, true)),
    mysqlDb.select({ total: count() }).from(courses),
    mysqlDb.select({ total: count() }).from(instructorDepartments),
    mysqlDb.select({ total: count() }).from(exams),
    mysqlDb
      .select({ total: count() })
      .from(exams)
      .where(eq(exams.status, 'published')),
    mysqlDb
      .select({ total: count() })
      .from(examAttempts)
      .where(eq(examAttempts.status, 'terminated')),
    mysqlDb.select({ total: count() }).from(adminActivityLogs),
    mysqlDb
      .select()
      .from(adminActivityLogs)
      .orderBy(desc(adminActivityLogs.createdAt), desc(adminActivityLogs.id))
      .limit(5),
  ]);

  const recentLogs: AdminActivityLog[] = recentLogRows.map(mapAdminActivityLogRow);

  const stats = [
    {
      title: 'Total Users',
      value: Number(totalUsers ?? 0),
      subtext: `${Number(totalStudents ?? 0)} students, ${Number(totalInstructors ?? 0)} instructors`,
      icon: Users,
      color: 'bg-blue-50 text-blue-700',
      href: '/admin/users',
    },
    {
      title: 'Departments',
      value: Number(totalDepartments ?? 0),
      subtext: `${Number(activeDepartments ?? 0)} active departments`,
      icon: Building2,
      color: 'bg-indigo-50 text-[#142B4D]',
      href: '/admin/departments',
    },
    {
      title: 'Academic Courses',
      value: Number(totalCourses ?? 0),
      subtext: 'Across all departments',
      icon: BookOpen,
      color: 'bg-purple-50 text-purple-700',
      href: '/admin/courses',
    },
    {
      title: 'Instructor Pairings',
      value: Number(totalAssignments ?? 0),
      subtext: 'Department-faculty assignments',
      icon: UserCheck,
      color: 'bg-amber-50 text-amber-700',
      href: '/admin/instructors',
    },
  ];

  const getActionBadge = (actionType: string) => {
    if (
      actionType.includes('delete') ||
      actionType.includes('remove') ||
      actionType.includes('suspend')
    ) {
      return <Badge variant="danger">{actionType.replace('_', ' ')}</Badge>;
    }
    if (
      actionType.includes('create') ||
      actionType.includes('assign') ||
      actionType.includes('activate')
    ) {
      return <Badge variant="success">{actionType.replace('_', ' ')}</Badge>;
    }
    if (actionType.includes('deactivate')) {
      return <Badge variant="warning">{actionType.replace('_', ' ')}</Badge>;
    }
    return <Badge variant="info">{actionType.replace('_', ' ')}</Badge>;
  };

  return (
    <div className="space-y-8">
      {/* Welcome Banner */}
      <div className="bg-gradient-to-r from-[#0F1F3A] via-[#142B4D] to-[#1E3A8A] rounded-2xl p-6 sm:p-8 text-white shadow-sm border border-[#1E3A63]">
        <div className="max-w-3xl">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-blue-500/20 text-blue-200 text-xs font-semibold mb-3 border border-blue-400/30">
            <ShieldCheck className="h-3.5 w-3.5" />
            Admin Governance & Verification Console
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">
            Academic Administration & Institutional Control
          </h1>
          <p className="mt-2 text-sm text-slate-300 leading-relaxed">
            Manage faculties, academic curricula, staff authorizations, and examine audit logs. All administrative operations are monitored and recorded.
          </p>
        </div>
      </div>

      {/* Stats Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {stats.map((s) => {
          const Icon = s.icon;
          return (
            <Link key={s.title} href={s.href} className="group">
              <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs hover:border-slate-300 hover:shadow-sm transition-all h-full flex flex-col justify-between">
                <div className="flex items-center justify-between mb-3">
                  <span className="text-xs font-medium text-slate-500">{s.title}</span>
                  <div className={`p-2 rounded-lg ${s.color}`}>
                    <Icon className="h-4 w-4" />
                  </div>
                </div>
                <div>
                  <div className="text-2xl font-bold text-[#142B4D] group-hover:text-[#1D4ED8] transition-colors">
                    {s.value}
                  </div>
                  <p className="text-xs text-slate-500 mt-1">{s.subtext}</p>
                </div>
              </div>
            </Link>
          );
        })}
      </div>

      {/* Quick Operations Section */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card
          title="Curricular Operations"
          subtitle="Establish academic structure and degree requirements"
        >
          <div className="space-y-3">
            <Link
              href="/admin/departments"
              className="flex items-center justify-between p-3.5 rounded-xl border border-slate-100 bg-slate-50/50 hover:bg-slate-100 hover:border-slate-200 transition-all text-sm font-medium text-slate-800"
            >
              <div className="flex items-center gap-3">
                <div className="p-2 bg-indigo-100 text-[#142B4D] rounded-lg">
                  <Building2 className="h-4 w-4" />
                </div>
                <div>
                  <p className="font-semibold text-slate-900">Manage Departments</p>
                  <p className="text-xs text-slate-500">
                    Create, edit, or deactivate university faculties
                  </p>
                </div>
              </div>
              <ArrowRight className="h-4 w-4 text-slate-400" />
            </Link>

            <Link
              href="/admin/courses"
              className="flex items-center justify-between p-3.5 rounded-xl border border-slate-100 bg-slate-50/50 hover:bg-slate-100 hover:border-slate-200 transition-all text-sm font-medium text-slate-800"
            >
              <div className="flex items-center gap-3">
                <div className="p-2 bg-purple-100 text-purple-800 rounded-lg">
                  <BookOpen className="h-4 w-4" />
                </div>
                <div>
                  <p className="font-semibold text-slate-900">Manage Courses</p>
                  <p className="text-xs text-slate-500">
                    Assign curriculum courses and exit modules
                  </p>
                </div>
              </div>
              <ArrowRight className="h-4 w-4 text-slate-400" />
            </Link>

            <Link
              href="/admin/exams"
              className="flex items-center justify-between p-3.5 rounded-xl border border-slate-100 bg-slate-50/50 hover:bg-slate-100 hover:border-slate-200 transition-all text-sm font-medium text-slate-800"
            >
              <div className="flex items-center gap-3">
                <div className="p-2 bg-blue-100 text-[#1D4ED8] rounded-lg">
                  <ClipboardCheck className="h-4 w-4" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <p className="font-semibold text-slate-900">Examinations &amp; Question Banks</p>
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-blue-100 text-[#1D4ED8]">
                      {Number(publishedExams ?? 0)}/{Number(totalExams ?? 0)}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500">
                    Manage published exams, drafts, and question sets
                  </p>
                </div>
              </div>
              <ArrowRight className="h-4 w-4 text-slate-400" />
            </Link>
          </div>
        </Card>

        <Card
          title="Staffing & Governance"
          subtitle="User accounts, instructor assignments, and audit trails"
        >
          <div className="space-y-3">
            <Link
              href="/admin/users"
              className="flex items-center justify-between p-3.5 rounded-xl border border-slate-100 bg-slate-50/50 hover:bg-slate-100 hover:border-slate-200 transition-all text-sm font-medium text-slate-800"
            >
              <div className="flex items-center gap-3">
                <div className="p-2 bg-blue-100 text-blue-800 rounded-lg">
                  <Users className="h-4 w-4" />
                </div>
                <div>
                  <p className="font-semibold text-slate-900">User Account Management</p>
                  <p className="text-xs text-slate-500">
                    Provision instructors, suspend accounts, and assign roles
                  </p>
                </div>
              </div>
              <ArrowRight className="h-4 w-4 text-slate-400" />
            </Link>

            <Link
              href="/admin/instructors"
              className="flex items-center justify-between p-3.5 rounded-xl border border-slate-100 bg-slate-50/50 hover:bg-slate-100 hover:border-slate-200 transition-all text-sm font-medium text-slate-800"
            >
              <div className="flex items-center gap-3">
                <div className="p-2 bg-amber-100 text-amber-800 rounded-lg">
                  <UserCheck className="h-4 w-4" />
                </div>
                <div>
                  <p className="font-semibold text-slate-900">
                    Instructor Department Assignments
                  </p>
                  <p className="text-xs text-slate-500">
                    Pair faculty instructors to multiple university departments
                  </p>
                </div>
              </div>
              <ArrowRight className="h-4 w-4 text-slate-400" />
            </Link>

            <Link
              href="/admin/activity"
              className="flex items-center justify-between p-3.5 rounded-xl border border-slate-100 bg-slate-50/50 hover:bg-slate-100 hover:border-slate-200 transition-all text-sm font-medium text-slate-800"
            >
              <div className="flex items-center gap-3">
                <div className="p-2 bg-sky-100 text-sky-800 rounded-lg">
                  <ClipboardList className="h-4 w-4" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <p className="font-semibold text-slate-900">
                      Administrative Activity Logs
                    </p>
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-sky-100 text-sky-800">
                      {Number(totalActivityLogs ?? 0)}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500">
                    Review complete audit trail of administrative modifications
                  </p>
                </div>
              </div>
              <ArrowRight className="h-4 w-4 text-slate-400" />
            </Link>

            <Link
              href="/admin/integrity"
              className="flex items-center justify-between p-3.5 rounded-xl border border-slate-100 bg-slate-50/50 hover:bg-slate-100 hover:border-slate-200 transition-all text-sm font-medium text-slate-800"
            >
              <div className="flex items-center gap-3">
                <div className="p-2 bg-rose-100 text-rose-800 rounded-lg">
                  <ShieldAlert className="h-4 w-4" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <p className="font-semibold text-slate-900">
                      Integrity Review &amp; Retakes
                    </p>
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-rose-100 text-rose-800">
                      {Number(integrityAlertCount ?? 0)} terminated
                    </span>
                  </div>
                  <p className="text-xs text-slate-500">
                    Inspect violation logs and authorize additional attempts
                  </p>
                </div>
              </div>
              <ArrowRight className="h-4 w-4 text-slate-400" />
            </Link>

            <Link
              href="/admin/profile"
              className="flex items-center justify-between p-3.5 rounded-xl border border-slate-100 bg-slate-50/50 hover:bg-slate-100 hover:border-slate-200 transition-all text-sm font-medium text-slate-800"
            >
              <div className="flex items-center gap-3">
                <div className="p-2 bg-slate-200 text-slate-700 rounded-lg">
                  <UserCircle className="h-4 w-4" />
                </div>
                <div>
                  <p className="font-semibold text-slate-900">My Admin Profile &amp; Security</p>
                  <p className="text-xs text-slate-500">
                    Manage personal credentials and password security
                  </p>
                </div>
              </div>
              <ArrowRight className="h-4 w-4 text-slate-400" />
            </Link>
          </div>
        </Card>
      </div>

      {/* Recent Activity Log Stream */}
      <Card
        title="Recent Administrative Operations"
        subtitle="Live audit trail of the latest actions executed by administrators"
        action={
          <Link
            href="/admin/activity"
            className="text-xs font-semibold text-[#1D4ED8] hover:text-[#1E40AF] inline-flex items-center gap-1"
          >
            View all activity logs ({Number(totalActivityLogs ?? 0)}){' '}
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        }
      >
        {recentLogs.length > 0 ? (
          <div className="divide-y divide-slate-100 text-xs">
            {recentLogs.map((log) => {
              const detailsObj = (log.details as Record<string, unknown>) || {};
              return (
                <div
                  key={log.id}
                  className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                >
                  <div className="flex items-center gap-3">
                    <div className="p-1.5 rounded-lg bg-slate-100 text-slate-600 shrink-0">
                      <History className="h-4 w-4" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-800">{log.admin_name}</span>
                        {getActionBadge(log.action_type)}
                      </div>
                      <p className="text-slate-500 text-[11px] mt-0.5">
                        {detailsObj.targetUserEmail ? (
                          <span>Target user: {String(detailsObj.targetUserEmail)}</span>
                        ) : detailsObj.name ? (
                          <span>
                            Department: {String(detailsObj.name)} (
                            {String(detailsObj.code || '')})
                          </span>
                        ) : detailsObj.title ? (
                          <span>
                            Course: {String(detailsObj.code)} — {String(detailsObj.title)}
                          </span>
                        ) : detailsObj.instructorName ? (
                          <span>Instructor: {String(detailsObj.instructorName)}</span>
                        ) : (
                          <span>Entity: {log.entity_type}</span>
                        )}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 text-slate-400 text-[11px] shrink-0">
                    <Clock className="h-3 w-3" />
                    {new Date(log.created_at).toLocaleString()}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="text-center py-6 text-slate-500 text-xs">
            No administrative actions recorded yet. All future operations will appear in this audit log.
          </div>
        )}
      </Card>

      {/* Security notice */}
      <div className="p-4 rounded-xl border border-blue-200 bg-blue-50/70 flex items-start gap-3 text-xs text-[#142B4D] shadow-xs">
        <CheckCircle2 className="h-4 w-4 text-[#1D4ED8] shrink-0 mt-0.5" />
        <div className="leading-relaxed">
          <span className="font-semibold">Security & Verification Active:</span> Server-side session validation and role checks strictly enforce access boundaries. Admin deletion or suspension of self is prevented. Departments with active courses, instructors, students, or examinations are protected against deletion.
        </div>
      </div>
    </div>
  );
}
