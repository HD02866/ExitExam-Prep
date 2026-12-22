'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Badge } from '@/components/ui/Badge';
import { Modal } from '@/components/ui/Modal';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Alert } from '@/components/ui/Alert';
import { EmptyState } from '@/components/ui/EmptyState';
import {
  adminInitiatePasswordReset,
  adminSendEmailVerification,
  adminSetTemporaryPassword,
  createStaffAccount,
  deleteUserAccount,
  getAdminStudentExamHistory,
  updateUserAccount,
  updateUserRole,
  updateUserStatus,
  type AdminUserExamHistoryData,
} from '@/actions/users';
import type {
  AccountStatus,
  AdminManagedUser,
  Department,
  UserRole,
} from '@/types/database.types';
import {
  AlertTriangle,
  CheckCircle2,
  Filter,
  History,
  KeyRound,
  MailCheck,
  Pencil,
  Search,
  Shield,
  ShieldAlert,
  Trash2,
  User,
  UserCheck,
  UserPlus,
} from 'lucide-react';

interface UsersClientProps {
  initialProfiles: AdminManagedUser[];
  departments: Department[];
  currentAdminId: string;
}

export function UsersClient({ initialProfiles, departments, currentAdminId }: UsersClientProps) {
  const router = useRouter();

  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [departmentFilter, setDepartmentFilter] = useState<string>('all');
  const [verifiedFilter, setVerifiedFilter] = useState<string>('all');

  // Modals state
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [isRoleModalOpen, setIsRoleModalOpen] = useState(false);
  const [isStatusModalOpen, setIsStatusModalOpen] = useState(false);
  const [isRecoveryModalOpen, setIsRecoveryModalOpen] = useState(false);
  const [isHistoryModalOpen, setIsHistoryModalOpen] = useState(false);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);

  const [selectedUser, setSelectedUser] = useState<AdminManagedUser | null>(null);
  const [newRole, setNewRole] = useState<UserRole>('instructor');
  const [newStatus, setNewStatus] = useState<AccountStatus>('active');
  const [tempPassword, setTempPassword] = useState('');
  const [historyData, setHistoryData] = useState<AdminUserExamHistoryData | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);

  const [isLoading, setIsLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const filteredUsers = initialProfiles.filter((u) => {
    const q = searchQuery.toLowerCase();
    const assignedDepts = u.assigned_departments ?? [];
    const matchesSearch =
      !q ||
      u.full_name.toLowerCase().includes(q) ||
      u.email.toLowerCase().includes(q) ||
      (u.username && u.username.toLowerCase().includes(q)) ||
      (u.department?.code && u.department.code.toLowerCase().includes(q)) ||
      (u.department?.name && u.department.name.toLowerCase().includes(q)) ||
      assignedDepts.some(
        (d) => d.code.toLowerCase().includes(q) || d.name.toLowerCase().includes(q)
      );
    const matchesRole = roleFilter === 'all' || u.role === roleFilter;
    const matchesStatus = statusFilter === 'all' || u.account_status === statusFilter;
    const matchesDepartment =
      departmentFilter === 'all'
        ? true
        : departmentFilter === 'none'
          ? !u.department_id && assignedDepts.length === 0
          : u.department_id === departmentFilter ||
            assignedDepts.some((d) => d.id === departmentFilter);
    const matchesVerified =
      verifiedFilter === 'all'
        ? true
        : verifiedFilter === 'verified'
          ? u.email_verified
          : !u.email_verified;
    return matchesSearch && matchesRole && matchesStatus && matchesDepartment && matchesVerified;
  });

  const hasActiveFilters =
    Boolean(searchQuery) ||
    roleFilter !== 'all' ||
    statusFilter !== 'all' ||
    departmentFilter !== 'all' ||
    verifiedFilter !== 'all';

  function resetFilters() {
    setSearchQuery('');
    setRoleFilter('all');
    setStatusFilter('all');
    setDepartmentFilter('all');
    setVerifiedFilter('all');
  }

  async function handleCreateUser(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setIsLoading(true);
    setActionError(null);
    setActionSuccess(null);

    const formData = new FormData(e.currentTarget);
    const result = await createStaffAccount(null, formData);

    setIsLoading(false);
    if (result.error) {
      setActionError(result.error);
    } else {
      setIsCreateModalOpen(false);
      setActionSuccess('Account successfully provisioned.');
      router.refresh();
    }
  }

  async function handleEditUser(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selectedUser) return;

    setIsLoading(true);
    setActionError(null);
    setActionSuccess(null);

    const formData = new FormData(e.currentTarget);
    const result = await updateUserAccount(selectedUser.id, formData);

    setIsLoading(false);
    if (result.error) {
      setActionError(result.error);
    } else {
      setIsEditModalOpen(false);
      setActionSuccess(
        result.message || `User "${selectedUser.full_name}" updated successfully.`
      );
      router.refresh();
    }
  }

  async function handleUpdateRole() {
    if (!selectedUser) return;
    setIsLoading(true);
    setActionError(null);
    setActionSuccess(null);

    const result = await updateUserRole(selectedUser.id, newRole);
    setIsLoading(false);

    if (result.error) {
      setActionError(result.error);
    } else {
      setIsRoleModalOpen(false);
      setActionSuccess(`Role for ${selectedUser.full_name} updated to ${newRole}.`);
      router.refresh();
    }
  }

  async function handleUpdateStatus() {
    if (!selectedUser) return;
    setIsLoading(true);
    setActionError(null);
    setActionSuccess(null);

    const result = await updateUserStatus(selectedUser.id, newStatus);
    setIsLoading(false);

    if (result.error) {
      setActionError(result.error);
    } else {
      setIsStatusModalOpen(false);
      setActionSuccess(`Status for ${selectedUser.full_name} updated to ${newStatus}.`);
      router.refresh();
    }
  }

  async function handleSendVerificationEmail() {
    if (!selectedUser) return;
    setIsLoading(true);
    setActionError(null);
    setActionSuccess(null);

    const res = await adminSendEmailVerification(selectedUser.id);
    setIsLoading(false);

    if (res.error) {
      setActionError(res.error);
    } else {
      setIsRecoveryModalOpen(false);
      setActionSuccess(res.message || `Verification email sent to ${selectedUser.email}.`);
      router.refresh();
    }
  }

  async function handleSendResetEmail() {
    if (!selectedUser) return;
    setIsLoading(true);
    setActionError(null);
    setActionSuccess(null);

    const res = await adminInitiatePasswordReset(selectedUser.id);
    setIsLoading(false);

    if (res.error) {
      setActionError(res.error);
    } else {
      setIsRecoveryModalOpen(false);
      setActionSuccess(res.message || `Password reset link sent to ${selectedUser.email}.`);
      router.refresh();
    }
  }

  async function handleSetTemporaryPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedUser) return;
    setIsLoading(true);
    setActionError(null);
    setActionSuccess(null);

    const res = await adminSetTemporaryPassword(selectedUser.id, tempPassword);
    setIsLoading(false);

    if (res.error) {
      setActionError(res.error);
    } else {
      setTempPassword('');
      setIsRecoveryModalOpen(false);
      setActionSuccess(
        res.message ||
          `Temporary password set for ${selectedUser.full_name}. Password change will be required on next login.`
      );
      router.refresh();
    }
  }

  async function openHistoryModal(u: AdminManagedUser) {
    setSelectedUser(u);
    setHistoryData(null);
    setActionError(null);
    setIsHistoryModalOpen(true);
    setHistoryLoading(true);

    const res = await getAdminStudentExamHistory(u.id);
    setHistoryLoading(false);

    if (res.error) {
      setActionError(res.error);
    } else if (res.data) {
      setHistoryData(res.data);
    }
  }

  async function handleDeleteUser() {
    if (!selectedUser) return;
    setIsLoading(true);
    setActionError(null);
    setActionSuccess(null);

    const result = await deleteUserAccount(selectedUser.id);
    setIsLoading(false);

    if (result.error) {
      setActionError(result.error);
    } else {
      setIsDeleteModalOpen(false);
      setActionSuccess(`Account for ${selectedUser.full_name} permanently removed.`);
      router.refresh();
    }
  }

  const deptOptions = departments.map((d) => ({
    value: d.id,
    label: `${d.code} — ${d.name}`,
  }));

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">User Account Governance</h1>
          <p className="text-sm text-slate-500 mt-1">
            Manage student &amp; faculty accounts, edit identities/usernames/emails, verify accounts, initiate resets, and review exam history
          </p>
        </div>
        <Button onClick={() => setIsCreateModalOpen(true)} className="shrink-0 whitespace-nowrap">
          <UserPlus className="h-4 w-4 mr-2" />
          Provision Account
        </Button>
      </div>

      {actionSuccess && <Alert type="success" message={actionSuccess} className="mb-4" />}
      {actionError && !isRecoveryModalOpen && !isEditModalOpen && (
        <Alert type="error" message={actionError} className="mb-4" />
      )}

      {/* Filters bar */}
      <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs space-y-3">
        <div className="flex flex-col lg:flex-row gap-3 items-stretch lg:items-center justify-between">
          <div className="w-full lg:w-80 relative">
            <Search className="h-4 w-4 absolute left-3 top-2.5 text-slate-400" />
            <input
              type="text"
              placeholder="Search by name, email, username, or dept..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-9 pr-3 py-1.5 text-sm rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-200 focus:border-[#1D4ED8]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-1.5 text-xs text-slate-500">
              <Filter className="h-3.5 w-3.5" /> Filter:
            </div>
            <select
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
              aria-label="Filter by role"
              className="text-xs rounded-lg border border-slate-300 py-1.5 px-2.5 bg-white text-slate-700 focus:outline-none focus:border-[#1D4ED8]"
            >
              <option value="all">All Roles</option>
              <option value="admin">Admins</option>
              <option value="instructor">Instructors</option>
              <option value="student">Students</option>
            </select>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Filter by status"
              className="text-xs rounded-lg border border-slate-300 py-1.5 px-2.5 bg-white text-slate-700 focus:outline-none focus:border-[#1D4ED8]"
            >
              <option value="all">All Statuses</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
              <option value="suspended">Suspended</option>
            </select>

            <select
              value={departmentFilter}
              onChange={(e) => setDepartmentFilter(e.target.value)}
              aria-label="Filter by department"
              className="text-xs rounded-lg border border-slate-300 py-1.5 px-2.5 bg-white text-slate-700 focus:outline-none focus:border-[#1D4ED8]"
            >
              <option value="all">All Departments</option>
              <option value="none">No Department</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.code} — {d.name}
                </option>
              ))}
            </select>

            <select
              value={verifiedFilter}
              onChange={(e) => setVerifiedFilter(e.target.value)}
              aria-label="Filter by email verification"
              className="text-xs rounded-lg border border-slate-300 py-1.5 px-2.5 bg-white text-slate-700 focus:outline-none focus:border-[#1D4ED8]"
            >
              <option value="all">All Verification</option>
              <option value="verified">Email Verified</option>
              <option value="unverified">Email Unverified</option>
            </select>
          </div>
        </div>

        <div className="flex items-center justify-between text-xs text-slate-500 pt-1 border-t border-slate-100">
          <span>
            Showing <strong>{filteredUsers.length}</strong> of{' '}
            <strong>{initialProfiles.length}</strong> accounts
          </span>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={resetFilters}
              className="font-semibold text-[#1D4ED8] hover:underline"
            >
              Clear filters
            </button>
          )}
        </div>
      </div>

      {/* Users Table */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/75 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="py-3 px-4">User Identity</th>
                <th className="py-3 px-4">Role</th>
                <th className="py-3 px-4">Department</th>
                <th className="py-3 px-4">Verification &amp; Status</th>
                <th className="py-3 px-4">Registered Date</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filteredUsers.length > 0 ? (
                filteredUsers.map((u) => {
                  const isCurrentAdmin = u.id === currentAdminId;
                  return (
                    <tr key={u.id} className="hover:bg-slate-50/50 transition-colors">
                      <td className="py-3.5 px-4">
                        <div className="font-semibold text-slate-900">{u.full_name}</div>
                        <div className="text-xs text-slate-500">{u.email}</div>
                        {u.username && (
                          <div className="text-[11px] font-mono text-[#1D4ED8] mt-0.5">
                            @{u.username}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        <Badge role={u.role} />
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="space-y-1">
                          {u.department ? (
                            <span className="text-xs font-medium text-slate-700 block">
                              {u.department.code} — {u.department.name}
                            </span>
                          ) : u.assigned_departments && u.assigned_departments.length > 0 ? null : (
                            <span className="text-xs text-slate-400 italic">None</span>
                          )}
                          {u.assigned_departments && u.assigned_departments.length > 0 && (
                            <div className="flex flex-wrap gap-1">
                              {u.assigned_departments.map((d) => (
                                <span
                                  key={d.id}
                                  className="inline-flex items-center px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 font-mono text-[10px] font-semibold"
                                  title={d.name}
                                >
                                  {d.code}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge status={u.account_status} />
                          {u.email_verified ? (
                            <Badge variant="success">
                              <CheckCircle2 className="h-3 w-3 mr-1" />
                              Verified
                            </Badge>
                          ) : (
                            <Badge variant="warning">
                              <ShieldAlert className="h-3 w-3 mr-1" />
                              Unverified
                            </Badge>
                          )}
                          {u.must_change_password && (
                            <Badge variant="info">Temp PW Pending</Badge>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-500">
                        {new Date(u.created_at).toLocaleDateString()}
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        {isCurrentAdmin ? (
                          <Link
                            href="/admin/profile"
                            className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full bg-slate-100 text-slate-700 font-medium border border-slate-200 hover:border-blue-300 hover:text-[#1D4ED8] transition-colors"
                          >
                            <User className="h-3 w-3 text-slate-500" />
                            You (Manage Profile)
                          </Link>
                        ) : (
                          <div className="flex items-center justify-end gap-1.5">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                setSelectedUser(u);
                                setActionError(null);
                                setIsEditModalOpen(true);
                              }}
                              title="Edit profile, username, and email"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              <span className="hidden xl:inline text-xs">Edit</span>
                            </Button>

                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => openHistoryModal(u)}
                              title="View examination & integrity history"
                            >
                              <History className="h-3.5 w-3.5" />
                              <span className="hidden xl:inline text-xs">History</span>
                            </Button>

                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                setSelectedUser(u);
                                setTempPassword('');
                                setActionError(null);
                                setIsRecoveryModalOpen(true);
                              }}
                              title="Email verification & password recovery"
                            >
                              <KeyRound className="h-3.5 w-3.5" />
                              <span className="hidden xl:inline text-xs">Recovery</span>
                            </Button>

                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                setSelectedUser(u);
                                setNewRole(u.role);
                                setIsRoleModalOpen(true);
                              }}
                              title="Change Role"
                            >
                              <Shield className="h-3.5 w-3.5" />
                              <span className="hidden xl:inline text-xs">Role</span>
                            </Button>

                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                setSelectedUser(u);
                                setNewStatus(u.account_status);
                                setIsStatusModalOpen(true);
                              }}
                              title="Update Status"
                            >
                              <UserCheck className="h-3.5 w-3.5" />
                              <span className="hidden xl:inline text-xs">Status</span>
                            </Button>

                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                setSelectedUser(u);
                                setIsDeleteModalOpen(true);
                              }}
                              className="text-rose-600 hover:bg-rose-50 hover:text-rose-700"
                              title="Delete Account"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={6} className="py-8">
                    <EmptyState
                      title="No accounts found"
                      description="No user accounts match the current filter criteria."
                    />
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* MODAL: Provision Account */}
      <Modal
        isOpen={isCreateModalOpen}
        onClose={() => setIsCreateModalOpen(false)}
        title="Provision University Account"
        description="Create an authorized instructor or administrative user profile"
      >
        <form onSubmit={handleCreateUser} className="space-y-4">
          <Input
            label="Full Legal Name"
            name="fullName"
            placeholder="e.g. Prof. Dawit Haile"
            required
          />

          <Input
            label="Email Address"
            name="email"
            type="email"
            placeholder="instructor@university.edu"
            required
          />

          <Input
            label="Username (Optional Login ID)"
            name="username"
            placeholder="e.g. dawit.haile"
            helperText="3–30 characters using letters, numbers, underscores, or dots"
          />

          <Input
            label="Temporary Password"
            name="password"
            type="password"
            placeholder="Min 8+ student / 10+ staff (A-Z, a-z, 0-9)"
            required
          />

          <Select
            label="Assigned System Role"
            name="role"
            defaultValue="instructor"
            options={[
              { value: 'instructor', label: 'Instructor (Academic Faculty)' },
              { value: 'student', label: 'Student' },
              { value: 'admin', label: 'Admin (Platform Governance)' },
            ]}
            required
          />

          <Select
            label="Primary Department"
            name="departmentId"
            options={deptOptions}
            placeholder="Assign primary academic department"
          />

          <div className="flex justify-end gap-2 pt-4">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsCreateModalOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" isLoading={isLoading}>
              Provision Account
            </Button>
          </div>
        </form>
      </Modal>

      {/* MODAL: Edit User Details (Full Name, Email, Username, Department) */}
      <Modal
        isOpen={isEditModalOpen}
        onClose={() => setIsEditModalOpen(false)}
        title="Edit Account Details"
        description={`Modify identity and department details for ${selectedUser?.email}`}
        maxWidth="md"
      >
        {selectedUser && (
          <form key={selectedUser.id} onSubmit={handleEditUser} className="space-y-4">
            {actionError && <Alert type="error" message={actionError} />}

            <Input
              label="Full Legal Name"
              name="fullName"
              defaultValue={selectedUser.full_name}
              required
            />

            <Input
              label="Email Address"
              name="email"
              type="email"
              defaultValue={selectedUser.email}
              helperText="Changing the email resets verification to Unverified and signs out active sessions."
              required
            />

            <Input
              label="Username (Optional Login ID)"
              name="username"
              defaultValue={selectedUser.username || ''}
              placeholder="e.g. samuel.bekele"
              helperText="3–30 characters: letters, numbers, underscores, dots (leave blank to clear)"
            />

            <Select
              label="Assigned Academic Department"
              name="departmentId"
              defaultValue={selectedUser.department_id || ''}
              options={deptOptions}
              placeholder="Select department (optional)"
            />

            <div className="flex justify-end gap-2 pt-4">
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsEditModalOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" isLoading={isLoading}>
                Save Changes
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* MODAL: Email Verification & Password Recovery */}
      <Modal
        isOpen={isRecoveryModalOpen}
        onClose={() => setIsRecoveryModalOpen(false)}
        title="Email Verification & Password Recovery"
        description={
          selectedUser ? `Security recovery actions for ${selectedUser.full_name} (${selectedUser.email})` : ''
        }
        maxWidth="md"
      >
        {selectedUser && (
          <div className="space-y-5">
            {actionError && <Alert type="error" message={actionError} />}

            <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between text-xs">
              <div>
                <span className="text-slate-500 block">Email Verification Status</span>
                <strong className="text-slate-900">{selectedUser.email}</strong>
              </div>
              {selectedUser.email_verified ? (
                <Badge variant="success">Verified</Badge>
              ) : (
                <div className="flex items-center gap-2">
                  <Badge variant="warning">Unverified</Badge>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    isLoading={isLoading}
                    onClick={handleSendVerificationEmail}
                  >
                    <MailCheck className="h-3.5 w-3.5 mr-1" />
                    Send Verification Code
                  </Button>
                </div>
              )}
            </div>

            <div className="p-4 rounded-xl border border-slate-200 space-y-2.5">
              <div className="text-xs font-bold text-slate-900">
                Option 1 (Preferred): Send Password Reset Email Link
              </div>
              <p className="text-xs text-slate-500">
                Delivers a secure, single-use reset link to the user&apos;s verified email address without exposing any credentials to staff.
              </p>
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={!selectedUser.email_verified || selectedUser.account_status !== 'active'}
                isLoading={isLoading}
                onClick={handleSendResetEmail}
              >
                <MailCheck className="h-3.5 w-3.5 mr-1.5" />
                Send Password Reset Email
              </Button>
              {!selectedUser.email_verified && (
                <p className="text-[11px] text-amber-700">
                  Unavailable until the user&apos;s email address is verified.
                </p>
              )}
            </div>

            <form
              onSubmit={handleSetTemporaryPassword}
              className="p-4 rounded-xl border border-slate-200 space-y-3"
            >
              <div className="text-xs font-bold text-slate-900">
                Option 2 (In-Person Recovery): Set Temporary Password
              </div>
              <p className="text-xs text-slate-500">
                Hashes a temporary password, immediately signs out active sessions, and forces a personal password change at next login. Existing passwords are never visible or retrievable.
              </p>
              <Input
                label="New Temporary Password"
                name="temporaryPassword"
                type="password"
                value={tempPassword}
                onChange={(e) => setTempPassword(e.target.value)}
                placeholder="Min 8+ student / 10+ staff (A-Z, a-z, 0-9)"
                required
              />
              <Button type="submit" variant="outline" size="sm" isLoading={isLoading}>
                <KeyRound className="h-3.5 w-3.5 mr-1.5" />
                Set Temporary Password &amp; Force Change
              </Button>
            </form>
          </div>
        )}
      </Modal>

      {/* MODAL: Student Exam & Integrity History */}
      <Modal
        isOpen={isHistoryModalOpen}
        onClose={() => setIsHistoryModalOpen(false)}
        title="User Examination & Integrity History"
        description={selectedUser ? `${selectedUser.full_name} (${selectedUser.email})` : ''}
        maxWidth="lg"
      >
        {historyLoading ? (
          <div className="py-8 text-center text-xs text-slate-500">
            Loading examination and integrity records...
          </div>
        ) : historyData ? (
          <div className="space-y-5 max-h-[70vh] overflow-y-auto pr-1">
            <div className="flex flex-wrap gap-2 text-xs">
              <Badge role={historyData.student.role} />
              <Badge status={historyData.student.accountStatus} />
              <Badge variant={historyData.student.emailVerified ? 'success' : 'warning'}>
                {historyData.student.emailVerified ? 'Email Verified' : 'Email Unverified'}
              </Badge>
              {historyData.student.username && (
                <Badge variant="info">@{historyData.student.username}</Badge>
              )}
              {historyData.student.departmentLabel && (
                <Badge variant="default">{historyData.student.departmentLabel}</Badge>
              )}
              {historyData.student.mustChangePassword && (
                <Badge variant="warning">Temp Password Reset Pending</Badge>
              )}
            </div>

            {(historyData.assignedDepartments.length > 0 ||
              historyData.authoredExamsCount > 0 ||
              historyData.recentAuditActions.length > 0 ||
              historyData.student.role !== 'student') && (
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold uppercase tracking-wider text-slate-500 text-[11px]">
                    Academic &amp; Governance Summary
                  </span>
                  <span className="text-slate-600">
                    Authored Exams: <strong>{historyData.authoredExamsCount}</strong>
                  </span>
                </div>
                {historyData.assignedDepartments.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {historyData.assignedDepartments.map((d) => (
                      <Badge key={d.id} variant="info">
                        {d.code} — {d.name}
                      </Badge>
                    ))}
                  </div>
                )}
                {historyData.recentAuditActions.length > 0 && (
                  <div className="space-y-1 pt-1 border-t border-slate-200">
                    <span className="text-[11px] font-semibold text-slate-500 block">
                      Recent Administrative Actions ({historyData.recentAuditActions.length})
                    </span>
                    <div className="space-y-1">
                      {historyData.recentAuditActions.slice(0, 4).map((log) => (
                        <div
                          key={log.id}
                          className="flex items-center justify-between text-[11px] text-slate-600"
                        >
                          <span className="capitalize">
                            {log.actionType.replace(/_/g, ' ')} ({log.entityType.replace(/_/g, ' ')})
                          </span>
                          <span className="text-slate-400">
                            {new Date(log.createdAt).toLocaleDateString()}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Examination Attempts ({historyData.attempts.length})
              </h3>
              {historyData.attempts.length === 0 ? (
                <p className="text-xs text-slate-500">No examination attempts recorded.</p>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden text-xs">
                  {historyData.attempts.map((att) => (
                    <div key={att.id} className="p-3 bg-white space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">
                          {att.departmentCode ? `[${att.departmentCode}] ` : ''}
                          {att.examTitle} — Attempt #{att.attemptNumber}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <Badge
                            variant={
                              att.status === 'submitted'
                                ? 'success'
                                : att.status === 'terminated'
                                  ? 'danger'
                                  : att.status === 'expired'
                                    ? 'warning'
                                    : 'info'
                            }
                          >
                            {att.status.replace('_', ' ')}
                          </Badge>
                          <Badge
                            variant={
                              att.integrityStatus === 'clean'
                                ? 'success'
                                : att.integrityStatus === 'warned'
                                  ? 'warning'
                                  : 'danger'
                            }
                          >
                            Violations: {att.violationCount}
                          </Badge>
                        </div>
                      </div>
                      <div className="text-[11px] text-slate-500 flex flex-wrap gap-3">
                        <span>Started: {new Date(att.startedAt).toLocaleString()}</span>
                        {att.percentage !== null && (
                          <span>
                            Score: <strong>{att.percentage.toFixed(2)}%</strong>
                          </span>
                        )}
                      </div>
                      {att.terminationReason && (
                        <div className="text-[11px] text-rose-800 bg-rose-50 px-2.5 py-1.5 rounded border border-rose-200">
                          {att.terminationReason}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Additional-Attempt Authorizations ({historyData.retakeAuthorizations.length})
              </h3>
              {historyData.retakeAuthorizations.length === 0 ? (
                <p className="text-xs text-slate-500">
                  No additional retake authorizations granted.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden text-xs">
                  {historyData.retakeAuthorizations.map((r) => (
                    <div key={r.id} className="p-3 bg-slate-50/50 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-900">
                          {r.examTitle} (+{r.additionalAttempts})
                        </span>
                        <span className="text-[11px] text-slate-500">
                          by {r.authorizedByName} ({r.authorizedByRole})
                        </span>
                      </div>
                      <div className="text-slate-600">{r.reason}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          <Alert type="error" message={actionError || 'Unable to load history.'} />
        )}
      </Modal>

      {/* MODAL: Change Role with Confirmation */}
      <Modal
        isOpen={isRoleModalOpen}
        onClose={() => setIsRoleModalOpen(false)}
        title="Modify User Role"
        description={`Alter authority level for ${selectedUser?.full_name}`}
        maxWidth="sm"
      >
        <div className="space-y-4">
          <Select
            label="Select Role"
            value={newRole}
            onChange={(e) => setNewRole(e.target.value as UserRole)}
            options={[
              { value: 'student', label: 'Student (Undergraduate prep)' },
              { value: 'instructor', label: 'Instructor (Academic Faculty)' },
              { value: 'admin', label: 'Admin (Platform Governance)' },
            ]}
          />

          {newRole === 'admin' && (
            <div className="p-3 rounded-lg bg-purple-50 border border-purple-200 text-xs text-purple-800 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 text-purple-600 shrink-0 mt-0.5" />
              <span>
                <strong>Elevated Privilege Notice:</strong> Granting Admin role gives this user full platform-wide governance permissions.
              </span>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setIsRoleModalOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" onClick={handleUpdateRole} isLoading={isLoading}>
              Confirm Role Change
            </Button>
          </div>
        </div>
      </Modal>

      {/* MODAL: Change Status with Confirmation */}
      <Modal
        isOpen={isStatusModalOpen}
        onClose={() => setIsStatusModalOpen(false)}
        title="Update Account Status"
        description={`Set access state for ${selectedUser?.full_name}`}
        maxWidth="sm"
      >
        <div className="space-y-4">
          <Select
            label="Account Status"
            value={newStatus}
            onChange={(e) => setNewStatus(e.target.value as AccountStatus)}
            options={[
              { value: 'active', label: 'Active (Allowed access)' },
              { value: 'inactive', label: 'Inactive (Login disabled)' },
              { value: 'suspended', label: 'Suspended (Access blocked)' },
            ]}
          />

          {newStatus !== 'active' && (
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
              <span>
                This user will be immediately logged out and blocked from signing in until an administrator reactivates the account.
              </span>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setIsStatusModalOpen(false)}>
              Cancel
            </Button>
            <Button
              variant={newStatus === 'active' ? 'primary' : 'danger'}
              onClick={handleUpdateStatus}
              isLoading={isLoading}
            >
              Confirm Status Change
            </Button>
          </div>
        </div>
      </Modal>

      {/* CONFIRM: Delete Account */}
      <ConfirmDialog
        isOpen={isDeleteModalOpen}
        onClose={() => setIsDeleteModalOpen(false)}
        onConfirm={handleDeleteUser}
        title="Delete User Account"
        message={`Are you sure you want to permanently remove "${selectedUser?.full_name}" (${selectedUser?.email})? All associated records will be deleted from Better Auth and database tables.`}
        confirmText="Delete Account"
        isDestructive
        isLoading={isLoading}
      />
    </div>
  );
}
