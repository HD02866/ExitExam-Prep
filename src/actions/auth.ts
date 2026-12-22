'use server';

import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { and, eq, ne } from 'drizzle-orm';
import { APIError } from 'better-auth/api';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import { auth } from '@/lib/auth';
import {
  getCurrentProfile,
  getCurrentSession,
  getCurrentUserAuthFlags,
  requireAuth,
} from '@/lib/auth-helpers';
import {
  EMAIL_REGEX,
  consumeDirectRegistrationRateLimit,
  generatePersonalRecoveryCode,
  hashRecoveryCode,
  isValidUsername,
  issueExistingUserEmailVerificationOtp,
  issuePasswordResetChallenge,
  issueReplacementRecoveryCode,
  issueStudentRegistrationOtp,
  normalizeEmail,
  normalizeUsername,
  resetPasswordWithRecoveryCodeChallenge,
  verifyAndResetPassword,
  verifyExistingUserEmailOtp,
} from '@/lib/auth-challenges';
import {
  checkLoginRateLimit,
  clearFailedLoginAttempts,
  recordFailedLoginAttempt,
} from '@/lib/auth-rate-limit';
import { validatePasswordStrength } from '@/lib/password-policy';
import {
  getTrustedClientIp,
  isConfiguredHttpsOrigin,
} from '@/lib/request-security';
import {
  SESSION_COOKIE_NAMES as SECURITY_COOKIE_NAMES,
} from '@/lib/session-security';
import { isDuplicateKeyError } from '@/lib/db/errors';
import { mysqlDb } from '@/db/mysql';
import { account, recoveryCodes, session, user } from '@/db/schema/mysql/auth';
import { departments, profiles } from '@/db/schema/mysql/academic';

export interface AuthActionResult {
  success?: boolean;
  configured?: boolean;
  message?: string;
  cooldownSeconds?: number;
  expiresMinutes?: number;
  recoveryCode?: string;
  sessionEstablished?: boolean;
  error?: string;
  redirectTo?: string;
}

const SESSION_COOKIE_NAMES = [
  '__Secure-exitexam.session_token',
  'exitexam.session_token',
  '__Secure-exitexam-session_token',
  'exitexam-session_token',
] as const;

async function verifyPropagatedSession(expectedToken: string, userId: string): Promise<boolean> {
  if (!expectedToken || !userId) return false;
  try {
    const [sessionRow] = await mysqlDb
      .select({ id: session.id, userId: session.userId, expiresAt: session.expiresAt })
      .from(session)
      .where(and(eq(session.token, expectedToken), eq(session.userId, userId)))
      .limit(1);

    if (!sessionRow) return false;
    const expiresMs =
      sessionRow.expiresAt instanceof Date
        ? sessionRow.expiresAt.getTime()
        : new Date(sessionRow.expiresAt).getTime();
    if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
      return false;
    }

    const cookieStore = await cookies();
    for (const cookieName of SESSION_COOKIE_NAMES) {
      const rawVal = cookieStore.get(cookieName)?.value;
      if (!rawVal) continue;
      let decoded = rawVal;
      try {
        decoded = decodeURIComponent(rawVal);
      } catch {
        decoded = rawVal;
      }
      if (decoded === expectedToken || decoded.startsWith(`${expectedToken}.`)) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

async function getClientIpFromHeaders(): Promise<string | null> {
  try {
    return getTrustedClientIp(await headers());
  } catch {
    return null;
  }
}

async function getAppBaseUrlFromHeaders(): Promise<string> {
  const configured = process.env.BETTER_AUTH_URL || process.env.NEXT_PUBLIC_APP_URL;
  if (configured) return configured;
  try {
    const hdrs = await headers();
    const origin = hdrs.get('origin');
    if (origin) return origin;
  } catch {
    // ignore outside request context
  }
  return 'http://localhost:3000';
}

export async function requestRegistrationOtp(formData: FormData): Promise<AuthActionResult> {
  const fullName = formData.get('fullName')?.toString().trim() || '';
  const rawEmail = formData.get('email')?.toString() || '';
  const email = normalizeEmail(rawEmail);
  const rawUsername = formData.get('username')?.toString().trim() || '';
  const departmentId = formData.get('departmentId')?.toString().trim() || null;

  if (!fullName || !email) {
    return { error: 'Please provide your full name and email address.' };
  }

  if (!EMAIL_REGEX.test(email)) {
    return { error: 'Please provide a valid email address.' };
  }

  if (rawUsername && !isValidUsername(rawUsername)) {
    return {
      error:
        'Username must be 3–30 characters using only letters, numbers, underscores, or dots.',
    };
  }

  if (departmentId) {
    const [dept] = await mysqlDb
      .select({ id: departments.id, name: departments.name, isActive: departments.isActive })
      .from(departments)
      .where(eq(departments.id, departmentId))
      .limit(1);

    if (!dept) {
      return { error: 'Selected academic department does not exist.' };
    }
    if (!dept.isActive) {
      return { error: `Department "${dept.name}" is currently inactive.` };
    }
  }

  return await issueStudentRegistrationOtp({
    email,
    fullName,
    username: rawUsername || undefined,
    ipAddress: await getClientIpFromHeaders(),
  });
}

export async function registerStudent(
  prevState: AuthActionResult | null,
  formData: FormData
): Promise<AuthActionResult> {
  const fullName = formData.get('fullName')?.toString().trim() || '';
  const email = normalizeEmail(formData.get('email')?.toString() || '');
  const rawUsername = formData.get('username')?.toString().trim() || '';
  const password = formData.get('password')?.toString() || '';
  const departmentId = formData.get('departmentId')?.toString().trim() || null;
  const requestedRole = formData.get('role')?.toString().trim().toLowerCase();

  if (requestedRole && requestedRole !== 'student') {
    return {
      error:
        'Public registration is strictly for students. Instructor and Admin accounts are provisioned directly by university administrators.',
    };
  }

  if (!fullName || !email || !password) {
    return { error: 'Please provide your full name, email address, and password.' };
  }

  if (fullName.length < 2 || fullName.length > 255) {
    return { error: 'Full name must be between 2 and 255 characters.' };
  }

  if (!EMAIL_REGEX.test(email)) {
    return { error: 'Please provide a valid email address.' };
  }

  const passwordCheck = validatePasswordStrength(password, {
    role: 'student',
    email,
    username: rawUsername || null,
    label: 'Password',
  });
  if (!passwordCheck.valid) {
    return { error: passwordCheck.error };
  }

  const normalizedUsername = rawUsername ? normalizeUsername(rawUsername) : null;
  if (rawUsername && !isValidUsername(rawUsername)) {
    return {
      error:
        'Username must be 3–30 characters using only letters, numbers, underscores, or dots.',
    };
  }

  // Durably rate-limit and record every registration attempt independently of account
  // creation and BEFORE department lookups or expensive password hashing.
  const ipAddress = await getClientIpFromHeaders();
  try {
    const rateLimit = await consumeDirectRegistrationRateLimit({
      identifier: email,
      ipAddress,
    });
    if (!rateLimit.allowed) {
      return { error: rateLimit.error || 'Too many registration requests. Please try again shortly.' };
    }
  } catch {
    return { error: 'Unable to process registration right now. Please try again shortly.' };
  }

  // Validate optional department before creating account
  if (departmentId) {
    const [dept] = await mysqlDb
      .select({ id: departments.id, name: departments.name, isActive: departments.isActive })
      .from(departments)
      .where(eq(departments.id, departmentId))
      .limit(1);

    if (!dept) {
      return { error: 'Selected academic department does not exist.' };
    }

    if (!dept.isActive) {
      return { error: `Department "${dept.name}" is currently inactive.` };
    }
  }

  const passwordHash = await hashPassword(password);
  const newUserId = crypto.randomUUID();
  const rawRecoveryCode = generatePersonalRecoveryCode();
  const recoveryCodeHash = hashRecoveryCode(newUserId, rawRecoveryCode);

  try {
    await mysqlDb.transaction(async (tx) => {
      const [existingEmail] = await tx
        .select({ id: user.id })
        .from(user)
        .where(eq(user.email, email))
        .limit(1);
      if (existingEmail) {
        throw new Error('ACCOUNT_EXISTS');
      }

      if (normalizedUsername) {
        const [existingUsername] = await tx
          .select({ id: user.id })
          .from(user)
          .where(eq(user.username, normalizedUsername))
          .limit(1);
        if (existingUsername) {
          throw new Error('USERNAME_TAKEN');
        }
      }

      await tx.insert(user).values({
        id: newUserId,
        name: fullName,
        username: normalizedUsername,
        displayUsername: rawUsername || null,
        email,
        emailVerified: false,
        mustChangePassword: false,
        image: null,
      });

      await tx.insert(account).values({
        id: crypto.randomUUID(),
        userId: newUserId,
        accountId: newUserId,
        providerId: 'credential',
        password: passwordHash,
      });

      // Public registration strictly creates role = 'student' and accountStatus = 'active'.
      await tx.insert(profiles).values({
        id: newUserId,
        fullName,
        email,
        role: 'student',
        departmentId,
        accountStatus: 'active',
      });

      // Store only HMAC hash of the single-use personal recovery code
      await tx.insert(recoveryCodes).values({
        id: crypto.randomUUID(),
        userId: newUserId,
        codeHash: recoveryCodeHash,
        failedAttempts: 0,
        maxAttempts: 5,
      });
    });
  } catch (err: unknown) {
    if (err instanceof Error && err.message === 'ACCOUNT_EXISTS') {
      return { error: 'An account with this email address already exists.' };
    }
    if (err instanceof Error && err.message === 'USERNAME_TAKEN') {
      return { error: 'This username is already taken. Please choose another.' };
    }
    if (isDuplicateKeyError(err)) {
      return { error: 'An account with this email or username already exists.' };
    }
    return { error: err instanceof Error ? err.message : 'Unable to complete registration.' };
  }

  try {
    const signInResult = await auth.api.signInEmail({
      body: { email, password, rememberMe: false },
      headers: await headers(),
    });
    if (
      signInResult?.token &&
      signInResult?.user?.id === newUserId &&
      (await verifyPropagatedSession(signInResult.token, newUserId))
    ) {
      return {
        success: true,
        recoveryCode: rawRecoveryCode,
        sessionEstablished: true,
        redirectTo: '/student',
      };
    }
  } catch {
    // User created & recovery code saved; fall back cleanly to login redirect if auto-session fails
  }

  return {
    success: true,
    recoveryCode: rawRecoveryCode,
    sessionEstablished: false,
    message:
      'Your student account and recovery code were saved, but automatic sign-in could not be verified. Please sign in manually.',
    redirectTo: '/login?message=Registration+complete.+Please+sign+in+with+your+credentials.',
  };
}

export async function loginUser(
  prevState: AuthActionResult | null,
  formData: FormData
): Promise<AuthActionResult> {
  const rawIdentifier =
    formData.get('identifier')?.toString().trim() ||
    formData.get('email')?.toString().trim() ||
    '';
  const password = formData.get('password')?.toString() || '';

  if (!rawIdentifier || !password) {
    return { error: 'Please enter your email or username and password.' };
  }

  const genericInvalidError =
    'Invalid username, email, or password. Please check your credentials.';

  const ipAddress = await getClientIpFromHeaders();
  const rateLimit = checkLoginRateLimit({
    identifier: rawIdentifier,
    ipAddress,
  });
  if (!rateLimit.allowed) {
    return {
      error:
        rateLimit.error ||
        'Too many failed sign-in attempts. Please wait a few minutes before trying again.',
    };
  }

  try {
    let signedInUserId: string | null = null;

    if (rawIdentifier.includes('@')) {
      const email = normalizeEmail(rawIdentifier);
      const signInResult = await auth.api.signInEmail({
        body: { email, password, rememberMe: false },
        headers: await headers(),
      });
      signedInUserId = signInResult?.user?.id ?? null;
    } else {
      if (!isValidUsername(rawIdentifier)) {
        recordFailedLoginAttempt({ identifier: rawIdentifier, ipAddress });
        return { error: genericInvalidError };
      }
      const signInResult = await auth.api.signInUsername({
        body: {
          username: normalizeUsername(rawIdentifier),
          password,
          rememberMe: false,
        },
        headers: await headers(),
      });
      signedInUserId = signInResult?.user?.id ?? null;
    }

    if (!signedInUserId) {
      recordFailedLoginAttempt({ identifier: rawIdentifier, ipAddress });
      return { error: genericInvalidError };
    }

    // Fetch authoritative profile from MySQL for role & status
    const [profile] = await mysqlDb
      .select({
        role: profiles.role,
        accountStatus: profiles.accountStatus,
      })
      .from(profiles)
      .where(eq(profiles.id, signedInUserId))
      .limit(1);

    if (!profile) {
      await auth.api.signOut({ headers: await headers() });
      recordFailedLoginAttempt({ identifier: rawIdentifier, ipAddress });
      return { error: 'User profile not found. Please contact administration.' };
    }

    if (profile.accountStatus !== 'active') {
      await auth.api.signOut({ headers: await headers() });
      recordFailedLoginAttempt({ identifier: rawIdentifier, ipAddress });
      return {
        error: `Your account status is "${profile.accountStatus}". Access denied. Contact support.`,
      };
    }

    clearFailedLoginAttempts({ identifier: rawIdentifier });

    const flags = await getCurrentUserAuthFlags(signedInUserId);
    if (flags?.mustChangePassword) {
      return { success: true, redirectTo: '/change-password?required=1' };
    }

    return { success: true, redirectTo: `/${profile.role}` };
  } catch (err: unknown) {
    if (err instanceof APIError) {
      if (err.statusCode === 429) {
        return {
          error:
            err.message ||
            'Too many failed sign-in attempts. Please wait a few minutes before trying again.',
        };
      }
      recordFailedLoginAttempt({ identifier: rawIdentifier, ipAddress });
      if (err.statusCode === 403) {
        return { error: err.message };
      }
      return { error: genericInvalidError };
    }
    recordFailedLoginAttempt({ identifier: rawIdentifier, ipAddress });
    return { error: genericInvalidError };
  }
}

export async function logoutUser(): Promise<void> {
  let activeSessionId: string | null = null;
  try {
    const current = await getCurrentSession({ touchActivity: false });
    activeSessionId = current?.session?.id ?? null;
  } catch {
    activeSessionId = null;
  }

  try {
    await auth.api.signOut({ headers: await headers() });
  } catch {
    // Proceed cleanly to explicit DB revocation & cookie cleanup
  }

  if (activeSessionId) {
    await mysqlDb
      .delete(session)
      .where(eq(session.id, activeSessionId))
      .catch(() => undefined);
  }

  try {
    const cookieStore = await cookies();
    const isHttps = isConfiguredHttpsOrigin();
    for (const name of SECURITY_COOKIE_NAMES) {
      if (cookieStore.get(name)) {
        cookieStore.set(name, '', {
          path: '/',
          maxAge: 0,
          httpOnly: true,
          sameSite: 'lax',
          secure: isHttps && name.startsWith('__Secure-'),
        });
      }
    }
  } catch {
    // Ignore cookie store errors outside mutable request context
  }

  revalidatePath('/', 'layout');
  redirect('/login');
}

export async function requestPasswordReset(
  prevState: AuthActionResult | null,
  formData: FormData
): Promise<AuthActionResult> {
  const email = normalizeEmail(formData.get('email')?.toString() || '');

  if (!email) {
    return { error: 'Please provide your account email address.' };
  }

  return await issuePasswordResetChallenge({
    email,
    ipAddress: await getClientIpFromHeaders(),
    appBaseUrl: await getAppBaseUrlFromHeaders(),
  });
}

export async function resetPasswordWithToken(
  prevState: AuthActionResult | null,
  formData: FormData
): Promise<AuthActionResult> {
  const email = normalizeEmail(formData.get('email')?.toString() || '');
  const token = formData.get('token')?.toString().trim() || '';
  const password = formData.get('password')?.toString() || '';
  const confirmPassword = formData.get('confirmPassword')?.toString() || '';

  if (!email || !token || !password) {
    return { error: 'Please enter your email, reset token, and new password.' };
  }

  if (confirmPassword && password !== confirmPassword) {
    return { error: 'Password confirmation does not match.' };
  }

  const res = await verifyAndResetPassword({
    email,
    token,
    newPassword: password,
  });

  if (!res.success) {
    return { error: res.error || 'Invalid or expired password reset token.' };
  }

  return {
    success: true,
    message: 'Your password has been updated. Please sign in with your new credentials.',
  };
}

export async function resetPasswordWithRecoveryCode(
  prevState: AuthActionResult | null,
  formData: FormData
): Promise<AuthActionResult> {
  const identifier = formData.get('identifier')?.toString().trim() || '';
  const recoveryCode = formData.get('recoveryCode')?.toString().trim() || '';
  const password = formData.get('password')?.toString() || '';
  const confirmPassword = formData.get('confirmPassword')?.toString() || '';

  if (!identifier || !recoveryCode || !password) {
    return {
      error: 'Please enter your email or username, recovery code, and new password.',
    };
  }

  if (confirmPassword && password !== confirmPassword) {
    return { error: 'Password confirmation does not match.' };
  }

  const res = await resetPasswordWithRecoveryCodeChallenge({
    identifier,
    recoveryCode,
    newPassword: password,
    ipAddress: await getClientIpFromHeaders(),
  });

  if (!res.success) {
    return {
      error:
        res.error ||
        'Invalid account credentials or recovery code. Please check your details.',
    };
  }

  return {
    success: true,
    message:
      'Your password has been reset and existing sessions were signed out. Your used recovery code is now invalid — generate a replacement recovery code in your profile after signing in.',
  };
}

export async function regenerateOwnRecoveryCode(
  prevState: AuthActionResult | null,
  formData: FormData
): Promise<AuthActionResult> {
  try {
    const { profile } = await requireAuth();
    if (profile.role !== 'student') {
      return {
        error:
          'Personal recovery codes are restricted to student accounts. Staff accounts use administrator password recovery.',
      };
    }

    const currentPassword = formData.get('currentPassword')?.toString() || '';
    const res = await issueReplacementRecoveryCode({
      userId: profile.id,
      currentPassword,
    });

    if (!res.success || !res.recoveryCode) {
      return { error: res.error || 'Unable to generate a new recovery code.' };
    }

    revalidatePath('/student/profile', 'page');
    return {
      success: true,
      recoveryCode: res.recoveryCode,
      message:
        'Replacement recovery code generated. Save this code now — any older recovery code is permanently invalidated.',
    };
  } catch (err: unknown) {
    return {
      error:
        err instanceof Error ? err.message : 'Unable to generate a new recovery code.',
    };
  }
}

export async function updateStudentDepartment(departmentId: string): Promise<AuthActionResult> {
  const profile = await getCurrentProfile({ touchActivity: true });

  if (!profile) {
    return { error: 'Unauthorized: Authentication required.' };
  }

  if (profile.account_status !== 'active') {
    return { error: `Account is ${profile.account_status}. Operation denied.` };
  }

  if (profile.role !== 'student' && profile.role !== 'admin') {
    return { error: 'Department selection is only applicable to students.' };
  }

  if (!departmentId) {
    return { error: 'Please select a valid academic department.' };
  }

  const [dept] = await mysqlDb
    .select({ id: departments.id, name: departments.name, isActive: departments.isActive })
    .from(departments)
    .where(eq(departments.id, departmentId))
    .limit(1);

  if (!dept) {
    return { error: 'Selected department does not exist.' };
  }

  if (!dept.isActive) {
    return { error: `Cannot select "${dept.name}": Department is currently inactive.` };
  }

  await mysqlDb
    .update(profiles)
    .set({ departmentId })
    .where(eq(profiles.id, profile.id));

  revalidatePath('/student', 'layout');
  return { success: true };
}

export async function updateOwnProfile(
  prevState: AuthActionResult | null,
  formData: FormData
): Promise<AuthActionResult> {
  const fullName = formData.get('fullName')?.toString().trim();
  const hasDepartmentField = formData.has('departmentId');
  const departmentId = formData.get('departmentId')?.toString().trim() || null;
  const hasUsernameField = formData.has('username');
  const rawUsername = formData.get('username')?.toString().trim() || '';

  if (!fullName) {
    return { error: 'Full name cannot be empty.' };
  }

  if (fullName.length < 2 || fullName.length > 255) {
    return { error: 'Full name must be between 2 and 255 characters.' };
  }

  const profile = await getCurrentProfile({ touchActivity: true });

  if (!profile) {
    return { error: 'Unauthorized: Authentication required.' };
  }

  if (profile.account_status !== 'active') {
    return { error: `Account is ${profile.account_status}. Operation denied.` };
  }

  if (hasUsernameField && rawUsername) {
    if (!isValidUsername(rawUsername)) {
      return {
        error:
          'Username must be 3–30 characters using only letters, numbers, underscores, or dots.',
      };
    }
    const [existingUsername] = await mysqlDb
      .select({ id: user.id })
      .from(user)
      .where(eq(user.username, normalizeUsername(rawUsername)))
      .limit(1);
    if (existingUsername && existingUsername.id !== profile.id) {
      return { error: 'This username is already taken. Please choose another.' };
    }
  }

  const updatePayload: { fullName: string; departmentId?: string | null } = {
    fullName,
  };

  // Only student can set departmentId through own profile
  if (profile.role === 'student' && hasDepartmentField) {
    if (departmentId) {
      const [dept] = await mysqlDb
        .select({ id: departments.id, isActive: departments.isActive })
        .from(departments)
        .where(eq(departments.id, departmentId))
        .limit(1);

      if (!dept || !dept.isActive) {
        return { error: 'Selected academic department is invalid or inactive.' };
      }

      updatePayload.departmentId = departmentId;
    } else {
      updatePayload.departmentId = null;
    }
  }

  try {
    await mysqlDb.transaction(async (tx) => {
      await tx
        .update(profiles)
        .set(updatePayload)
        .where(eq(profiles.id, profile.id));

      const userUpdate: {
        name: string;
        username?: string | null;
        displayUsername?: string | null;
      } = { name: fullName };

      if (hasUsernameField) {
        userUpdate.username = rawUsername ? normalizeUsername(rawUsername) : null;
        userUpdate.displayUsername = rawUsername || null;
      }

      await tx.update(user).set(userUpdate).where(eq(user.id, profile.id));
    });
  } catch (err: unknown) {
    if (isDuplicateKeyError(err)) {
      return { error: 'This username is already taken. Please choose another.' };
    }
    return { error: 'Unable to save profile updates.' };
  }

  revalidatePath(`/${profile.role}`, 'layout');
  revalidatePath(`/${profile.role}/profile`, 'page');
  revalidatePath('/admin/users');
  return { success: true };
}

export async function completeRequiredPasswordChange(
  prevState: AuthActionResult | null,
  formData: FormData
): Promise<AuthActionResult> {
  try {
    const { user: currentUser, profile } = await requireAuth({
      allowPendingPasswordChange: true,
    });
    const sessionData = await getCurrentSession();
    const flags = await getCurrentUserAuthFlags(currentUser.id);
    const wasForcedChange = Boolean(flags?.mustChangePassword);

    const currentPassword = formData.get('currentPassword')?.toString() || '';
    const newPassword = formData.get('newPassword')?.toString() || '';
    const confirmPassword = formData.get('confirmPassword')?.toString() || '';

    if (!currentPassword || !newPassword || !confirmPassword) {
      return { error: 'Please complete all password fields.' };
    }

    const passwordCheck = validatePasswordStrength(newPassword, {
      role: profile.role,
      email: profile.email,
      username: flags?.username,
      label: 'New password',
    });
    if (!passwordCheck.valid) {
      return { error: passwordCheck.error };
    }

    if (newPassword !== confirmPassword) {
      return { error: 'New password and confirmation do not match.' };
    }

    if (newPassword === currentPassword) {
      return {
        error: wasForcedChange
          ? 'Please choose a new password that differs from your temporary password.'
          : 'Please choose a new password that differs from your current password.',
      };
    }

    const [credAccount] = await mysqlDb
      .select({ id: account.id, password: account.password })
      .from(account)
      .where(and(eq(account.userId, currentUser.id), eq(account.providerId, 'credential')))
      .limit(1);

    if (!credAccount?.password) {
      return { error: 'Credential record not found. Please contact an administrator.' };
    }

    const validCurrent = await verifyPassword({
      hash: credAccount.password,
      password: currentPassword,
    });

    if (!validCurrent) {
      return {
        error: wasForcedChange
          ? 'Current temporary password is incorrect.'
          : 'Current password is incorrect.',
      };
    }

    const newHash = await hashPassword(newPassword);

    await mysqlDb.transaction(async (tx) => {
      await tx
        .update(account)
        .set({ password: newHash })
        .where(eq(account.id, credAccount.id));

      await tx
        .update(user)
        .set({ mustChangePassword: false })
        .where(eq(user.id, currentUser.id));

      if (sessionData?.session?.id) {
        await tx
          .delete(session)
          .where(
            and(eq(session.userId, currentUser.id), ne(session.id, sessionData.session.id))
          );
      }
    });

    revalidatePath('/', 'layout');
    return {
      success: true,
      message: 'Your personal password has been updated.',
      redirectTo: `/${profile.role}`,
    };
  } catch (err: unknown) {
    return {
      error: err instanceof Error ? err.message : 'Unable to update password.',
    };
  }
}

export async function requestOwnEmailVerification(): Promise<AuthActionResult> {
  try {
    const { profile } = await requireAuth();
    return await issueExistingUserEmailVerificationOtp({
      userId: profile.id,
      ipAddress: await getClientIpFromHeaders(),
    });
  } catch (err: unknown) {
    return {
      error:
        err instanceof Error ? err.message : 'Unable to send verification code.',
    };
  }
}

export async function confirmOwnEmailVerification(otp: string): Promise<AuthActionResult> {
  try {
    const { profile } = await requireAuth();
    const res = await verifyExistingUserEmailOtp({
      userId: profile.id,
      otp,
    });
    if (!res.valid) {
      return { error: res.error || 'Invalid or expired verification code.' };
    }
    revalidatePath(`/${profile.role}/profile`, 'page');
    revalidatePath('/admin/users');
    return {
      success: true,
      message: 'Your email address is now verified.',
    };
  } catch (err: unknown) {
    return {
      error:
        err instanceof Error ? err.message : 'Unable to verify email code.',
    };
  }
}
