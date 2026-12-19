import Link from 'next/link';
import { and, count, desc, eq } from 'drizzle-orm';
import { mysqlDb } from '@/db/mysql';
import { departments, instructorDepartments, profiles } from '@/db/schema/mysql/academic';
import { adminActivityLogs } from '@/db/schema/mysql/audit';
import { exams } from '@/db/schema/mysql/exams';
import { requireAdmin, getCurrentUserAuthFlags } from '@/lib/auth-helpers';
import { isEmailDeliveryConfigured } from '@/lib/email/mailer';
import { mapAdminActivityLogRow, mapDepartmentRow } from '@/lib/db/mappers';
import { ProfileForm } from '@/components/profile/ProfileForm';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import {
  ArrowRight,
  Building2,
  ClipboardList,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  Users,
} from 'lucide-react';

export const dynamic = 'force-dynamic';

export default async function AdminProfilePage() {
  const { user, profile } = await requireAdmin();

  const [
    authFlags,
    [{ activeAdminCount }],
    [{ totalAccountsCount }],
    [{ authoredExamsCount }],
    [{ adminAuditCount }],
    recentAuditRows,
    assignedDeptRows,
  ] = await Promise.all([
    getCurrentUserAuthFlags(user.id),
    mysqlDb
      .select({ activeAdminCount: count() })
      .from(profiles)
      .where(and(eq(profiles.role, 'admin'), eq(profiles.accountStatus, 'active'))),
    mysqlDb.select({ totalAccountsCount: count() }).from(profiles),
    mysqlDb
      .select({ authoredExamsCount: count() })
      .from(exams)
      .where(eq(exams.createdBy, profile.id)),
    mysqlDb
      .select({ adminAuditCount: count() })
      .from(adminActivityLogs)
      .where(eq(adminActivityLogs.adminId, profile.id)),
    mysqlDb
      .select()
      .from(adminActivityLogs)
      .where(eq(adminActivityLogs.adminId, profile.id))
      .orderBy(desc(adminActivityLogs.createdAt), desc(adminActivityLogs.id))
      .limit(5),
    mysqlDb
      .select({ department: departments })
      .from(instructorDepartments)
      .innerJoin(departments, eq(instructorDepartments.departmentId, departments.id))
      .where(eq(instructorDepartments.instructorId, profile.id)),
  ]);

  const currentUsername = authFlags?.username ?? null;
  const emailVerified = authFlags?.emailVerified ?? true;
  const emailDeliveryConfigured = isEmailDeliveryConfigured();
  const recentLogs = recentAuditRows.map(mapAdminActivityLogRow);
  const assignedDepartments = assignedDeptRows.map((row) => mapDepartmentRow(row.department));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Administrator Profile</h1>
        <p className="text-sm text-slate-500 mt-1">
          Manage your administrative credentials, password security, and institutional governance overview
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
            title="Governance & Security Summary"
            subtitle="Platform oversight scope and recent audit trail for your admin identity"
          >
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-100">
                  <span className="text-[11px] font-medium text-slate-500 block">
                    Active Admins
                  </span>
                  <span className="text-xl font-bold text-slate-900 mt-0.5 block">
                    {Number(activeAdminCount ?? 0)}
                  </span>
                </div>
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-100">
                  <span className="text-[11px] font-medium text-slate-500 block">
                    Managed Accounts
                  </span>
                  <span className="text-xl font-bold text-slate-900 mt-0.5 block">
                    {Number(totalAccountsCount ?? 0)}
                  </span>
                </div>
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-100">
                  <span className="text-[11px] font-medium text-slate-500 block">
                    Authored Exams
                  </span>
                  <span className="text-xl font-bold text-slate-900 mt-0.5 block">
                    {Number(authoredExamsCount ?? 0)}
                  </span>
                </div>
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-100">
                  <span className="text-[11px] font-medium text-slate-500 block">
                    Actions Logged
                  </span>
                  <span className="text-xl font-bold text-slate-900 mt-0.5 block">
                    {Number(adminAuditCount ?? 0)}
                  </span>
                </div>
              </div>

              {assignedDepartments.length > 0 && (
                <div className="space-y-2 pt-1">
                  <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                    <Building2 className="h-3.5 w-3.5" />
                    Faculty Department Pairings
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {assignedDepartments.map((dept) => (
                      <Badge key={dept.id} variant="info">
                        {dept.code} — {dept.name}
                      </Badge>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Your Recent Audit Actions
                  </span>
                  <Link
                    href="/admin/activity"
                    className="text-xs font-semibold text-[#1D4ED8] hover:text-[#1E40AF] inline-flex items-center gap-1"
                  >
                    Full Log <ArrowRight className="h-3 w-3" />
                  </Link>
                </div>

                {recentLogs.length > 0 ? (
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden text-xs">
                    {recentLogs.map((log) => (
                      <div key={log.id} className="p-3 bg-white flex items-center justify-between gap-2">
                        <div>
                          <span className="font-semibold text-slate-900 capitalize">
                            {log.action_type.replace(/_/g, ' ')}
                          </span>
                          <span className="text-slate-500 block text-[11px]">
                            Entity: {log.entity_type.replace(/_/g, ' ')}
                          </span>
                        </div>
                        <span className="text-[11px] text-slate-400 whitespace-nowrap">
                          {new Date(log.created_at).toLocaleDateString()}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-slate-500 bg-slate-50 p-3 rounded-xl border border-slate-100">
                    No administrative actions recorded for this account yet.
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                <Link
                  href="/admin/users"
                  className="flex items-center justify-between p-2.5 rounded-xl border border-slate-200 hover:border-blue-300 text-xs font-semibold text-slate-700 transition-colors"
                >
                  <span className="flex items-center gap-1.5">
                    <Users className="h-3.5 w-3.5 text-[#1D4ED8]" />
                    User Accounts
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
                </Link>
                <Link
                  href="/admin/instructors"
                  className="flex items-center justify-between p-2.5 rounded-xl border border-slate-200 hover:border-blue-300 text-xs font-semibold text-slate-700 transition-colors"
                >
                  <span className="flex items-center gap-1.5">
                    <UserCheck className="h-3.5 w-3.5 text-[#1D4ED8]" />
                    Assignments
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
                </Link>
                <Link
                  href="/admin/integrity"
                  className="flex items-center justify-between p-2.5 rounded-xl border border-slate-200 hover:border-blue-300 text-xs font-semibold text-slate-700 transition-colors"
                >
                  <span className="flex items-center gap-1.5">
                    <ShieldAlert className="h-3.5 w-3.5 text-[#1D4ED8]" />
                    Integrity Center
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
                </Link>
                <Link
                  href="/admin/activity"
                  className="flex items-center justify-between p-2.5 rounded-xl border border-slate-200 hover:border-blue-300 text-xs font-semibold text-slate-700 transition-colors"
                >
                  <span className="flex items-center gap-1.5">
                    <ClipboardList className="h-3.5 w-3.5 text-[#1D4ED8]" />
                    Activity Logs
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
                </Link>
              </div>
            </div>
          </Card>

          <div className="p-4 rounded-xl border border-purple-200 bg-purple-50/70 text-xs text-purple-900 flex items-start gap-3">
            <ShieldCheck className="h-4 w-4 text-purple-600 shrink-0 mt-0.5" />
            <div className="leading-relaxed">
              <p className="font-semibold">Credential &amp; Privacy Guardrail:</p>
              <p className="mt-0.5">
                Plaintext passwords and student recovery codes are never stored or viewable by any administrator. Use controlled temporary passwords or email reset links for assisted recovery.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
