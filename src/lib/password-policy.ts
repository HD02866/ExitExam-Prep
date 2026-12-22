import type { UserRole } from '@/types/database.types';

export const PASSWORD_MAX_LENGTH = 128;
export const STUDENT_MIN_PASSWORD_LENGTH = 8;
export const STAFF_MIN_PASSWORD_LENGTH = 10;

export function getMinPasswordLengthForRole(role?: UserRole): number {
  if (role === 'admin' || role === 'instructor') {
    return STAFF_MIN_PASSWORD_LENGTH;
  }
  return STUDENT_MIN_PASSWORD_LENGTH;
}

export interface PasswordValidationResult {
  valid: boolean;
  error?: string;
}

/**
 * Validates newly created or updated passwords without affecting verification
 * of existing legacy credential hashes during sign-in.
 */
export function validatePasswordStrength(
  password: string,
  options?: {
    role?: UserRole;
    email?: string | null;
    username?: string | null;
    label?: string;
  }
): PasswordValidationResult {
  const label = options?.label || 'Password';
  const minLen = getMinPasswordLengthForRole(options?.role);

  if (!password || password.length < minLen || password.length > PASSWORD_MAX_LENGTH) {
    return {
      valid: false,
      error: `${label} must be between ${minLen} and ${PASSWORD_MAX_LENGTH} characters long.`,
    };
  }

  if (password.trim().length === 0) {
    return {
      valid: false,
      error: `${label} cannot consist only of whitespace.`,
    };
  }

  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/[0-9]/.test(password)) {
    return {
      valid: false,
      error: `${label} must include at least one uppercase letter, one lowercase letter, and one number.`,
    };
  }

  const lowerPassword = password.toLowerCase();
  const emailLocal = options?.email?.split('@')[0]?.trim().toLowerCase();
  if (emailLocal && emailLocal.length >= 3 && lowerPassword.includes(emailLocal)) {
    return {
      valid: false,
      error: `${label} must not contain your email address.`,
    };
  }

  const username = options?.username?.trim().toLowerCase();
  if (username && username.length >= 3 && lowerPassword.includes(username)) {
    return {
      valid: false,
      error: `${label} must not contain your username.`,
    };
  }

  return { valid: true };
}
