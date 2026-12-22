'use server';

import { revalidatePath } from 'next/cache';
import { and, count, desc, eq, inArray } from 'drizzle-orm';
import { hashPassword } from 'better-auth/crypto';
import { mysqlDb } from '@/db/mysql';
import { user, account, session } from '@/db/schema/mysql/auth';
import { courses, departments, instructorDepartments, profiles } from '@/db/schema/mysql/academic';
import { adminActivityLogs } from '@/db/schema/mysql/audit';
import { examAttempts, examRetakeAuthorizations } from '@/db/schema/mysql/attempts';
import { exams } from '@/db/schema/mysql/exams';
import { requireAdmin } from '@/lib/auth-helpers';
import { logAdminActivity } from '@/lib/activity-logger';
import { validatePasswordStrength } from '@/lib/password-policy';
import {
  isValidUsername,
  issueExistingUserEmailVerificationOtp,
  issuePasswordResetChallenge,
  normalizeEmail,
  normalizeUsername,
} from '@/lib/auth-challenges';
import {
  getDatabaseErrorMessage,
  isDuplicateKeyError,
  isForeignKeyConstraintError,
  isForeignKeyDeleteRestrictedError,
} from '@/lib/db/errors';
import type {
  AttemptStatus,
  IntegrityStatus,
  UserRole,
  AccountStatus,
} from '@/types/database.types';

export interface UserActionResult {
  success?: boolean;
  configured?: boolean;
  message?: string;
  error?: string;
}

export interface AdminUserExamHistoryData {
  student: {
    id: string;
    fullName: string;
    email: string;
    username: string | null;
    role: UserRole;
    emailVerified: boolean;
    accountStatus: AccountStatus;
    mustChangePassword: boolean;
    departmentLabel: string | null;
  };
  assignedDepartments: Array<{
    id: string;
    code: string;
    name: string;
  }>;
  authoredExamsCount: number;
  recentAuditActions: Array<{
    id: string;
    actionType: string;
    entityType: string;
    createdAt: string;
  }>;
  attempts: Array<{
    id: string;
    examId: string;
    examTitle: string;
    departmentCode: string | null;
    courseCode: string | null;
    attemptNumber: number;
    status: AttemptStatus;
    integrityStatus: IntegrityStatus;
    violationCount: number;
    percentage: number | null;
    passed: boolean | null;
    terminationReason: string | null;
    startedAt: string;
    submittedAt: string | null;
  }>;
  retakeAuthorizations: Array<{
    id: string;
    examId: string;
    examTitle: string;
    additionalAttempts: number;
    authorizedByName: string;
    authorizedByRole: 'admin' | 'instructor';
    reason: string;
    createdAt: string;
  }>;
}

const VALID_ROLES: readonly UserRole[] = ['admin', 'instructor', 'student'];
const VALID_STATUSES: readonly AccountStatus[] = ['active', 'inactive', 'suspended'];
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function createStaffAccount(
  prevState: UserActionResult | null,
  formData: FormData
): Promise<UserActionResult> {
  try {
    const { user: adminUser, profile: adminProfile } = await requireAdmin();

    const fullName = formData.get('fullName')?.toString().trim();
    const email = formData.get('email')?.toString().trim().toLowerCase();
    const rawUsername = formData.get('username')?.toString().trim() || '';
    const password = formData.get('password')?.toString();
    const rawRole = (formData.get('role')?.toString().trim() || 'instructor') as UserRole;
    const departmentId = formData.get('departmentId')?.toString().trim() || null;

    if (!fullName || !email || !password) {
      return { error: 'Full name, email, and temporary password are required.' };
    }

    if (fullName.length < 2 || fullName.length > 255) {
      return { error: 'Full name must be between 2 and 255 characters.' };
    }

    if (!EMAIL_PATTERN.test(email)) {
      return { error: 'Please provide a valid email address.' };
    }

    let normalizedU: string | null = null;
    let displayU: string | null = null;
    if (rawUsername) {
      if (!isValidUsername(rawUsername)) {
        return {
          error:
            'Username must be 3–30 characters using only letters, numbers, underscores, or dots.',
        };
      }
      normalizedU = normalizeUsername(rawUsername);
      displayU = rawUsername;
      const [existingUsername] = await mysqlDb
        .select({ id: user.id })
        .from(user)
        .where(eq(user.username, normalizedU))
        .limit(1);
      if (existingUsername) {
        return { error: 'This username is already taken. Please choose another.' };
      }
    }

    if (!VALID_ROLES.includes(rawRole)) {
      return { error: 'Invalid role specified.' };
    }

    const pwCheck = validatePasswordStrength(password, {
      role: rawRole,
      email,
      username: normalizedU,
      label: 'Temporary password',
    });
    if (!pwCheck.valid) {
      return { error: pwCheck.error };
    }

    if (departmentId) {
      const [dept] = await mysqlDb
        .select({ id: departments.id })
        .from(departments)
        .where(eq(departments.id, departmentId))
        .limit(1);

      if (!dept) {
        return { error: 'Selected academic department does not exist.' };
      }
    }

    const [existingUser] = await mysqlDb
      .select({ id: user.id })
      .from(user)
      .where(eq(user.email, email))
      .limit(1);

    if (existingUser) {
      return { error: 'An account with this email address already exists.' };
    }

    const passwordHash = await hashPassword(password);
    const newUserId = crypto.randomUUID();

    await mysqlDb.transaction(async (tx) => {
      await tx.insert(user).values({
        id: newUserId,
        name: fullName,
        username: normalizedU,
        displayUsername: displayU,
        email,
        emailVerified: true,
        image: null,
      });

      await tx.insert(account).values({
        id: crypto.randomUUID(),
        userId: newUserId,
        accountId: newUserId,
        providerId: 'credential',
        password: passwordHash,
      });

      await tx.insert(profiles).values({
        id: newUserId,
        fullName,
        email,
        role: rawRole,
        departmentId,
        accountStatus: 'active',
      });

      if (rawRole === 'instructor' && departmentId) {
        await tx.insert(instructorDepartments).values({
          id: crypto.randomUUID(),
          instructorId: newUserId,
          departmentId,
        });
      }
    });

    await logAdminActivity({
      adminId: adminUser.id,
      adminEmail: adminProfile.email,
      adminName: adminProfile.full_name,
      actionType: 'user_create',
      entityType: 'user',
      entityId: newUserId,
      details: {
        createdUserEmail: email,
        createdUserName: fullName,
        assignedRole: rawRole,
        departmentId,
      },
    });

    revalidatePath('/admin/users');
    revalidatePath('/admin/instructors');
    revalidatePath('/admin');
    return { success: true };
  } catch (err: unknown) {
    if (isDuplicateKeyError(err)) {
      return { error: 'An account with this email address already exists.' };
    }
    if (isForeignKeyConstraintError(err)) {
      return { error: 'Selected academic department does not exist.' };
    }
    return { error: getDatabaseErrorMessage(err, 'Failed to provision staff account.') };
  }
}

export async function updateUserAccount(
  userId: string,
  formData: FormData
): Promise<UserActionResult> {
  try {
    const { user: adminUser, profile: adminProfile } = await requireAdmin();

    const fullName = formData.get('fullName')?.toString().trim();
    const departmentId = formData.get('departmentId')?.toString().trim() || null;
    const hasEmailField = formData.has('email');
    const rawEmail = formData.get('email')?.toString().trim() || '';
    const hasUsernameField = formData.has('username');
    const rawUsername = formData.get('username')?.toString().trim() || '';

    if (!fullName) {
      return { error: 'User full name cannot be empty.' };
    }

    if (fullName.length < 2 || fullName.length > 255) {
      return { error: 'User full name must be between 2 and 255 characters.' };
    }

    const [previousUser] = await mysqlDb
      .select({
        fullName: profiles.fullName,
        email: profiles.email,
        departmentId: profiles.departmentId,
        role: profiles.role,
        username: user.username,
        emailVerified: user.emailVerified,
      })
      .from(profiles)
      .leftJoin(user, eq(user.id, profiles.id))
      .where(eq(profiles.id, userId))
      .limit(1);

    if (!previousUser) {
      return { error: 'Target user not found.' };
    }

    const nextEmail = hasEmailField ? normalizeEmail(rawEmail) : normalizeEmail(previousUser.email);
    const emailChanged = nextEmail !== normalizeEmail(previousUser.email);

    if (hasEmailField && !EMAIL_PATTERN.test(nextEmail)) {
      return { error: 'Please provide a valid email address.' };
    }

    if (emailChanged) {
      const [existingEmailUser] = await mysqlDb
        .select({ id: user.id })
        .from(user)
        .where(eq(user.email, nextEmail))
        .limit(1);

      if (existingEmailUser && existingEmailUser.id !== userId) {
        return { error: 'Another account is already registered with this email address.' };
      }
    }

    let nextUsername: string | null | undefined = undefined;
    let nextDisplayUsername: string | null | undefined = undefined;
    if (hasUsernameField) {
      if (rawUsername) {
        if (!isValidUsername(rawUsername)) {
          return {
            error:
              'Username must be 3–30 characters using only letters, numbers, underscores, or dots.',
          };
        }
        const normalizedU = normalizeUsername(rawUsername);
        const [existingUsername] = await mysqlDb
          .select({ id: user.id })
          .from(user)
          .where(eq(user.username, normalizedU))
          .limit(1);
        if (existingUsername && existingUsername.id !== userId) {
          return { error: 'This username is already taken. Please choose another.' };
        }
        nextUsername = normalizedU;
        nextDisplayUsername = rawUsername;
      } else {
        nextUsername = null;
        nextDisplayUsername = null;
      }
    }

    if (departmentId) {
      const [dept] = await mysqlDb
        .select({ id: departments.id })
        .from(departments)
        .where(eq(departments.id, departmentId))
        .limit(1);

      if (!dept) {
        return { error: 'Selected academic department does not exist.' };
      }
    }

    let revokedSessions = 0;

    await mysqlDb.transaction(async (tx) => {
      await tx
        .update(profiles)
        .set({
          fullName,
          departmentId,
          ...(emailChanged ? { email: nextEmail } : {}),
        })
        .where(eq(profiles.id, userId));

      const userSet: {
        name: string;
        email?: string;
        emailVerified?: boolean;
        username?: string | null;
        displayUsername?: string | null;
      } = { name: fullName };

      if (emailChanged) {
        userSet.email = nextEmail;
        // Require fresh verification before treating an updated email address as verified
        userSet.emailVerified = false;
      }
      if (hasUsernameField) {
        userSet.username = nextUsername ?? null;
        userSet.displayUsername = nextDisplayUsername ?? null;
      }

      await tx.update(user).set(userSet).where(eq(user.id, userId));

      if (emailChanged) {
        const [{ sessionCount }] = await tx
          .select({ sessionCount: count() })
          .from(session)
          .where(eq(session.userId, userId));
        if (sessionCount > 0) {
          await tx.delete(session).where(eq(session.userId, userId));
          revokedSessions = sessionCount;
        }
      }
    });

    await logAdminActivity({
      adminId: adminUser.id,
      adminEmail: adminProfile.email,
      adminName: adminProfile.full_name,
      actionType: 'user_update',
      entityType: 'user',
      entityId: userId,
      details: {
        targetUserEmail: nextEmail,
        previousEmail: previousUser.email,
        emailChanged,
        emailVerifiedResetToFalse: emailChanged,
        revokedSessions,
        previousFullName: previousUser.fullName,
        newFullName: fullName,
        ...(hasUsernameField
          ? { previousUsername: previousUser.username, newUsername: nextUsername ?? null }
          : {}),
        previousDepartmentId: previousUser.departmentId,
        newDepartmentId: departmentId,
      },
    });

    revalidatePath('/admin/users');
    revalidatePath('/admin/instructors');
    revalidatePath(`/${previousUser.role}`, 'layout');
    revalidatePath(`/${previousUser.role}/profile`, 'page');
    return {
      success: true,
      message: emailChanged
        ? 'Account updated. Email changed so verification was reset to unverified and existing sessions were signed out.'
        : 'User details updated successfully.',
    };
  } catch (err: unknown) {
    if (isDuplicateKeyError(err)) {
      return { error: 'Email or username is already in use by another account.' };
    }
    if (isForeignKeyConstraintError(err)) {
      return { error: 'Selected academic department does not exist.' };
    }
    return { error: getDatabaseErrorMessage(err, 'Failed to update user account.') };
  }
}

export async function updateUserRole(userId: string, newRole: UserRole): Promise<UserActionResult> {
  try {
    const { user: currentAdmin, profile: adminProfile } = await requireAdmin();

    if (userId === currentAdmin.id) {
      return { error: 'Operation rejected: You cannot alter your own admin role.' };
    }

    if (!VALID_ROLES.includes(newRole)) {
      return { error: 'Invalid role.' };
    }

    const [targetUser] = await mysqlDb
      .select({
        role: profiles.role,
        fullName: profiles.fullName,
        email: profiles.email,
      })
      .from(profiles)
      .where(eq(profiles.id, userId))
      .limit(1);

    if (!targetUser) {
      return { error: 'User not found.' };
    }

    // Safety guard: Prevent demoting the last active administrator
    if (targetUser.role === 'admin' && newRole !== 'admin') {
      const [{ activeAdminCount }] = await mysqlDb
        .select({ activeAdminCount: count() })
        .from(profiles)
        .where(and(eq(profiles.role, 'admin'), eq(profiles.accountStatus, 'active')));

      if (activeAdminCount <= 1) {
        return {
          error: 'Security guard triggered: Cannot demote the last remaining active platform administrator.',
        };
      }
    }

    let removedAssignments = 0;
    let revokedSessions = 0;

    await mysqlDb.transaction(async (tx) => {
      await tx
        .update(profiles)
        .set({ role: newRole })
        .where(eq(profiles.id, userId));

      // Remove stale instructor-department authorizations when demoting from instructor/admin to student
      if (newRole === 'student') {
        const [{ existingCount }] = await tx
          .select({ existingCount: count() })
          .from(instructorDepartments)
          .where(eq(instructorDepartments.instructorId, userId));

        if (existingCount > 0) {
          await tx
            .delete(instructorDepartments)
            .where(eq(instructorDepartments.instructorId, userId));
          removedAssignments = existingCount;
        }
      }

      // Immediately revoke active sessions whenever role changes so old privileges cannot persist
      const [{ sessionCount }] = await tx
        .select({ sessionCount: count() })
        .from(session)
        .where(eq(session.userId, userId));

      if (sessionCount > 0) {
        await tx.delete(session).where(eq(session.userId, userId));
        revokedSessions = sessionCount;
      }
    });

    await logAdminActivity({
      adminId: currentAdmin.id,
      adminEmail: adminProfile.email,
      adminName: adminProfile.full_name,
      actionType: 'user_role_change',
      entityType: 'user',
      entityId: userId,
      details: {
        targetUserEmail: targetUser.email,
        targetUserName: targetUser.fullName,
        previousRole: targetUser.role,
        newRole,
        removedInstructorAssignments: removedAssignments,
        revokedSessions,
      },
    });

    revalidatePath('/admin/users');
    revalidatePath('/admin/instructors');
    revalidatePath('/admin');
    return { success: true };
  } catch (err: unknown) {
    return { error: getDatabaseErrorMessage(err, 'Failed to update user role.') };
  }
}

export async function updateUserStatus(
  userId: string,
  newStatus: AccountStatus
): Promise<UserActionResult> {
  try {
    const { user: currentAdmin, profile: adminProfile } = await requireAdmin();

    if (userId === currentAdmin.id) {
      return { error: 'Operation rejected: You cannot change or suspend your own account status.' };
    }

    if (!VALID_STATUSES.includes(newStatus)) {
      return { error: 'Invalid account status.' };
    }

    const [targetUser] = await mysqlDb
      .select({
        role: profiles.role,
        accountStatus: profiles.accountStatus,
        fullName: profiles.fullName,
        email: profiles.email,
      })
      .from(profiles)
      .where(eq(profiles.id, userId))
      .limit(1);

    if (!targetUser) {
      return { error: 'User not found.' };
    }

    // Safety guard: Prevent deactivating or suspending the last active administrator
    if (targetUser.role === 'admin' && newStatus !== 'active') {
      const [{ activeAdminCount }] = await mysqlDb
        .select({ activeAdminCount: count() })
        .from(profiles)
        .where(and(eq(profiles.role, 'admin'), eq(profiles.accountStatus, 'active')));

      if (activeAdminCount <= 1) {
        return {
          error:
            'Security guard triggered: Cannot deactivate or suspend the last active platform administrator.',
        };
      }
    }

    let revokedSessions = 0;

    await mysqlDb.transaction(async (tx) => {
      await tx
        .update(profiles)
        .set({ accountStatus: newStatus })
        .where(eq(profiles.id, userId));

      // Immediately revoke active sessions when account becomes inactive or suspended
      if (newStatus !== 'active') {
        const [{ sessionCount }] = await tx
          .select({ sessionCount: count() })
          .from(session)
          .where(eq(session.userId, userId));

        if (sessionCount > 0) {
          await tx.delete(session).where(eq(session.userId, userId));
          revokedSessions = sessionCount;
        }
      }
    });

    await logAdminActivity({
      adminId: currentAdmin.id,
      adminEmail: adminProfile.email,
      adminName: adminProfile.full_name,
      actionType: 'user_status_change',
      entityType: 'user',
      entityId: userId,
      details: {
        targetUserEmail: targetUser.email,
        targetUserName: targetUser.fullName,
        previousStatus: targetUser.accountStatus,
        newStatus,
        revokedSessions,
      },
    });

    revalidatePath('/admin/users');
    revalidatePath('/admin');
    return { success: true };
  } catch (err: unknown) {
    return { error: getDatabaseErrorMessage(err, 'Failed to update account status.') };
  }
}

export async function deleteUserAccount(userId: string): Promise<UserActionResult> {
  try {
    const { user: currentAdmin, profile: adminProfile } = await requireAdmin();

    if (userId === currentAdmin.id) {
      return { error: 'Operation rejected: You cannot delete your own admin account.' };
    }

    const [targetUser] = await mysqlDb
      .select({
        role: profiles.role,
        fullName: profiles.fullName,
        email: profiles.email,
      })
      .from(profiles)
      .where(eq(profiles.id, userId))
      .limit(1);

    if (!targetUser) {
      return { error: 'User not found.' };
    }

    // Safety guard: Prevent deleting the last administrator
    if (targetUser.role === 'admin') {
      const [{ adminCount }] = await mysqlDb
        .select({ adminCount: count() })
        .from(profiles)
        .where(eq(profiles.role, 'admin'));

      if (adminCount <= 1) {
        return {
          error: 'Security guard triggered: Cannot delete the last remaining platform administrator.',
        };
      }
    }

    // Referential guard: exams.created_by has ON DELETE RESTRICT in MySQL
    const [{ authoredExamCount }] = await mysqlDb
      .select({ authoredExamCount: count() })
      .from(exams)
      .where(eq(exams.createdBy, userId));

    if (authoredExamCount > 0) {
      return {
        error: `Cannot delete user: ${authoredExamCount} examination(s) were created by "${targetUser.fullName}". Please delete or reassign those examinations before deleting this account.`,
      };
    }

    await mysqlDb.transaction(async (tx) => {
      await tx.delete(session).where(eq(session.userId, userId));
      // Deleting from `user` cascades to `account`, `profiles`, and `instructor_departments`,
      // and sets `admin_activity_logs.admin_id` to NULL (ON DELETE SET NULL).
      await tx.delete(user).where(eq(user.id, userId));
    });

    await logAdminActivity({
      adminId: currentAdmin.id,
      adminEmail: adminProfile.email,
      adminName: adminProfile.full_name,
      actionType: 'user_delete',
      entityType: 'user',
      entityId: userId,
      details: {
        deletedUserEmail: targetUser.email,
        deletedUserName: targetUser.fullName,
        deletedUserRole: targetUser.role,
      },
    });

    revalidatePath('/admin/users');
    revalidatePath('/admin/instructors');
    revalidatePath('/admin');
    return { success: true };
  } catch (err: unknown) {
    if (isForeignKeyDeleteRestrictedError(err)) {
      return {
        error:
          'Cannot delete user because they have authored examinations or referenced academic records. Please delete or reassign those records first.',
      };
    }
    return { error: getDatabaseErrorMessage(err, 'Failed to delete user account.') };
  }
}

/**
 * Send a verification OTP to an existing unverified account without prematurely
 * marking `emailVerified = true`.
 */
export async function adminSendEmailVerification(userId: string): Promise<UserActionResult> {
  try {
    const { user: currentAdmin, profile: adminProfile } = await requireAdmin();

    const [target] = await mysqlDb
      .select({
        id: user.id,
        email: user.email,
        name: user.name,
        emailVerified: user.emailVerified,
        accountStatus: profiles.accountStatus,
      })
      .from(user)
      .leftJoin(profiles, eq(profiles.id, user.id))
      .where(eq(user.id, userId))
      .limit(1);

    if (!target) {
      return { error: 'Target user not found.' };
    }

    if (target.emailVerified) {
      return { error: 'This user email address is already verified.' };
    }

    const res = await issueExistingUserEmailVerificationOtp({
      userId,
      ipAddress: null,
    });

    if (!res.success) {
      return {
        configured: res.configured,
        error: res.error || 'Unable to deliver verification email.',
      };
    }

    await logAdminActivity({
      adminId: currentAdmin.id,
      adminEmail: adminProfile.email,
      adminName: adminProfile.full_name,
      actionType: 'admin_email_verification_sent',
      entityType: 'user',
      entityId: userId,
      details: {
        targetUserEmail: target.email,
        targetUserName: target.name,
      },
    });

    revalidatePath('/admin/activity');
    return {
      success: true,
      configured: true,
      message: res.message || `Verification code sent to ${target.email}.`,
    };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(err, 'Failed to send verification email.'),
    };
  }
}

/**
 * Admin-assisted recovery (Preferred): Send a secure, single-use password reset link
 * directly to a user's verified email address. Fails safely if email is unverified
 * or email delivery is unconfigured.
 */
export async function adminInitiatePasswordReset(userId: string): Promise<UserActionResult> {
  try {
    const { user: currentAdmin, profile: adminProfile } = await requireAdmin();

    const [target] = await mysqlDb
      .select({
        id: user.id,
        email: user.email,
        name: user.name,
        emailVerified: user.emailVerified,
        accountStatus: profiles.accountStatus,
        role: profiles.role,
      })
      .from(user)
      .leftJoin(profiles, eq(profiles.id, user.id))
      .where(eq(user.id, userId))
      .limit(1);

    if (!target) {
      return { error: 'Target user not found.' };
    }

    if (target.accountStatus !== 'active') {
      return {
        error: `Cannot send reset email: account status is "${target.accountStatus}". Reactivate the account first.`,
      };
    }

    if (!target.emailVerified) {
      return {
        error:
          'Cannot send password reset link to an unverified email address. Verify the student email first or set a controlled temporary password with forced change.',
      };
    }

    const appBaseUrl =
      process.env.BETTER_AUTH_URL || process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';

    const res = await issuePasswordResetChallenge({
      email: target.email,
      ipAddress: null,
      appBaseUrl,
    });

    if (!res.success) {
      return {
        configured: res.configured,
        error:
          res.error ||
          'Unable to deliver password reset email because email delivery failed or is unconfigured.',
      };
    }

    await logAdminActivity({
      adminId: currentAdmin.id,
      adminEmail: adminProfile.email,
      adminName: adminProfile.full_name,
      actionType: 'admin_password_reset_email',
      entityType: 'user',
      entityId: userId,
      details: {
        targetUserEmail: target.email,
        targetUserName: target.name,
        targetUserRole: target.role,
      },
    });

    revalidatePath('/admin/activity');
    return {
      success: true,
      configured: true,
      message: `Password reset instructions sent to ${target.email}.`,
    };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(err, 'Failed to initiate password reset email.'),
    };
  }
}

/**
 * Admin-assisted recovery (Temporary credential fallback):
 * Sets a hashed temporary password using Better Auth `hashPassword`, marks
 * `must_change_password = true` so the user must choose a new password on next login,
 * revokes all active sessions, and logs the administrative action without secrets.
 */
export async function adminSetTemporaryPassword(
  userId: string,
  temporaryPassword: string
): Promise<UserActionResult> {
  try {
    const { user: currentAdmin, profile: adminProfile } = await requireAdmin();

    if (userId === currentAdmin.id) {
      return {
        error: 'Operation rejected: You cannot issue a temporary password for your own active admin account.',
      };
    }

    const rawTemp = temporaryPassword || '';
    const [target] = await mysqlDb
      .select({
        id: profiles.id,
        email: profiles.email,
        fullName: profiles.fullName,
        role: profiles.role,
      })
      .from(profiles)
      .where(eq(profiles.id, userId))
      .limit(1);

    if (!target) {
      return { error: 'Target user not found.' };
    }

    const pwCheck = validatePasswordStrength(rawTemp, {
      role: target.role,
      email: target.email,
      label: 'Temporary password',
    });
    if (!pwCheck.valid) {
      return { error: pwCheck.error };
    }

    const passwordHash = await hashPassword(rawTemp);
    let revokedSessions = 0;

    await mysqlDb.transaction(async (tx) => {
      const [credAccount] = await tx
        .select({ id: account.id })
        .from(account)
        .where(and(eq(account.userId, userId), eq(account.providerId, 'credential')))
        .limit(1);

      if (credAccount) {
        await tx
          .update(account)
          .set({ password: passwordHash })
          .where(eq(account.id, credAccount.id));
      } else {
        await tx.insert(account).values({
          id: crypto.randomUUID(),
          userId,
          accountId: userId,
          providerId: 'credential',
          password: passwordHash,
        });
      }

      await tx
        .update(user)
        .set({ mustChangePassword: true })
        .where(eq(user.id, userId));

      const [{ sessionCount }] = await tx
        .select({ sessionCount: count() })
        .from(session)
        .where(eq(session.userId, userId));
      if (sessionCount > 0) {
        await tx.delete(session).where(eq(session.userId, userId));
        revokedSessions = sessionCount;
      }
    });

    await logAdminActivity({
      adminId: currentAdmin.id,
      adminEmail: adminProfile.email,
      adminName: adminProfile.full_name,
      actionType: 'admin_temporary_password_set',
      entityType: 'user',
      entityId: userId,
      details: {
        targetUserEmail: target.email,
        targetUserName: target.fullName,
        targetUserRole: target.role,
        mustChangePasswordEnforced: true,
        revokedSessions,
      },
    });

    revalidatePath('/admin/users');
    revalidatePath('/admin/activity');
    return {
      success: true,
      message: `Temporary password set for "${target.fullName}". Existing sessions were revoked and a password change will be required on next login.`,
    };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(err, 'Failed to set temporary password.'),
    };
  }
}

/**
 * Retrieve a user's examination attempt & retake authorization history for Admin review.
 */
export async function getAdminStudentExamHistory(userId: string): Promise<{
  data?: AdminUserExamHistoryData;
  error?: string;
}> {
  try {
    await requireAdmin();

    const [studentRow] = await mysqlDb
      .select({
        id: profiles.id,
        fullName: profiles.fullName,
        email: profiles.email,
        role: profiles.role,
        accountStatus: profiles.accountStatus,
        departmentId: profiles.departmentId,
        departmentCode: departments.code,
        departmentName: departments.name,
        username: user.username,
        emailVerified: user.emailVerified,
        mustChangePassword: user.mustChangePassword,
      })
      .from(profiles)
      .leftJoin(user, eq(user.id, profiles.id))
      .leftJoin(departments, eq(departments.id, profiles.departmentId))
      .where(eq(profiles.id, userId))
      .limit(1);

    if (!studentRow) {
      return { error: 'User account not found.' };
    }

    const [
      attemptRows,
      retakeRows,
      assignedDeptRows,
      [{ authoredExamsCount }],
      recentAuditRows,
    ] = await Promise.all([
      mysqlDb
        .select()
        .from(examAttempts)
        .where(eq(examAttempts.studentId, userId))
        .orderBy(desc(examAttempts.startedAt), desc(examAttempts.attemptNumber)),
      mysqlDb
        .select()
        .from(examRetakeAuthorizations)
        .where(eq(examRetakeAuthorizations.studentId, userId))
        .orderBy(desc(examRetakeAuthorizations.createdAt)),
      mysqlDb
        .select({
          id: departments.id,
          code: departments.code,
          name: departments.name,
        })
        .from(instructorDepartments)
        .innerJoin(departments, eq(instructorDepartments.departmentId, departments.id))
        .where(eq(instructorDepartments.instructorId, userId)),
      mysqlDb
        .select({ authoredExamsCount: count() })
        .from(exams)
        .where(eq(exams.createdBy, userId)),
      mysqlDb
        .select({
          id: adminActivityLogs.id,
          actionType: adminActivityLogs.actionType,
          entityType: adminActivityLogs.entityType,
          createdAt: adminActivityLogs.createdAt,
        })
        .from(adminActivityLogs)
        .where(eq(adminActivityLogs.adminId, userId))
        .orderBy(desc(adminActivityLogs.createdAt), desc(adminActivityLogs.id))
        .limit(8),
    ]);

    const examIds = Array.from(
      new Set([
        ...attemptRows.map((a) => a.examId),
        ...retakeRows.map((r) => r.examId),
      ])
    );

    const examRows =
      examIds.length > 0
        ? await mysqlDb
            .select({
              id: exams.id,
              title: exams.title,
              departmentId: exams.departmentId,
              courseId: exams.courseId,
            })
            .from(exams)
            .where(inArray(exams.id, examIds))
        : [];

    const deptIds = Array.from(new Set(examRows.map((e) => e.departmentId)));
    const courseIds = Array.from(
      new Set(examRows.map((e) => e.courseId).filter((id): id is string => Boolean(id)))
    );

    const [deptRows, courseRows] = await Promise.all([
      deptIds.length > 0
        ? mysqlDb
            .select({ id: departments.id, code: departments.code })
            .from(departments)
            .where(inArray(departments.id, deptIds))
        : Promise.resolve([]),
      courseIds.length > 0
        ? mysqlDb
            .select({ id: courses.id, code: courses.code })
            .from(courses)
            .where(inArray(courses.id, courseIds))
        : Promise.resolve([]),
    ]);

    const examMap = new Map(examRows.map((e) => [e.id, e]));
    const deptCodeMap = new Map(deptRows.map((d) => [d.id, d.code]));
    const courseCodeMap = new Map(courseRows.map((c) => [c.id, c.code]));

    const toIso = (d: Date | string) => (d instanceof Date ? d.toISOString() : String(d));

    return {
      data: {
        student: {
          id: studentRow.id,
          fullName: studentRow.fullName,
          email: studentRow.email,
          username: studentRow.username ?? null,
          role: studentRow.role,
          emailVerified: Boolean(studentRow.emailVerified),
          accountStatus: studentRow.accountStatus,
          mustChangePassword: Boolean(studentRow.mustChangePassword),
          departmentLabel:
            studentRow.departmentCode && studentRow.departmentName
              ? `${studentRow.departmentCode} — ${studentRow.departmentName}`
              : null,
        },
        assignedDepartments: assignedDeptRows.map((d) => ({
          id: d.id,
          code: d.code,
          name: d.name,
        })),
        authoredExamsCount: Number(authoredExamsCount ?? 0),
        recentAuditActions: recentAuditRows.map((log) => ({
          id: log.id,
          actionType: log.actionType,
          entityType: log.entityType,
          createdAt: toIso(log.createdAt),
        })),
        attempts: attemptRows.map((att) => {
          const ex = examMap.get(att.examId);
          return {
            id: att.id,
            examId: att.examId,
            examTitle: ex?.title || 'Examination',
            departmentCode: ex ? deptCodeMap.get(ex.departmentId) ?? null : null,
            courseCode: ex?.courseId ? courseCodeMap.get(ex.courseId) ?? null : null,
            attemptNumber: Number(att.attemptNumber),
            status: att.status,
            integrityStatus: att.integrityStatus,
            violationCount: Number(att.violationCount ?? 0),
            percentage:
              att.percentage !== null && att.percentage !== undefined
                ? Number(att.percentage)
                : null,
            passed: att.passed !== null && att.passed !== undefined ? Boolean(att.passed) : null,
            terminationReason: att.terminationReason ?? null,
            startedAt: toIso(att.startedAt),
            submittedAt: att.submittedAt ? toIso(att.submittedAt) : null,
          };
        }),
        retakeAuthorizations: retakeRows.map((r) => ({
          id: r.id,
          examId: r.examId,
          examTitle: examMap.get(r.examId)?.title || 'Examination',
          additionalAttempts: Number(r.additionalAttempts),
          authorizedByName: r.authorizedByName,
          authorizedByRole: r.authorizedByRole,
          reason: r.reason,
          createdAt: toIso(r.createdAt),
        })),
      },
    };
  } catch (err: unknown) {
    return {
      error: getDatabaseErrorMessage(err, 'Failed to retrieve student examination history.'),
    };
  }
}
