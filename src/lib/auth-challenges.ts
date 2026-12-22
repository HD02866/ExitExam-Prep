import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { and, count, desc, eq, gte, isNull, ne } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/mysql2';
import { hashPassword, verifyPassword } from 'better-auth/crypto';
import { mysqlDb, mysqlPool } from '@/db/mysql';
import * as mysqlSchema from '@/db/schema/mysql/index';
import { account, authChallenges, recoveryCodes, session, user } from '@/db/schema/mysql/auth';
import { profiles } from '@/db/schema/mysql/academic';
import { isEmailDeliveryConfigured, sendTransactionalEmail } from '@/lib/email/mailer';
import { validatePasswordStrength } from '@/lib/password-policy';
import {
  buildEmailVerificationOtpEmail,
  buildPasswordResetEmail,
  buildRegistrationOtpEmail,
} from '@/lib/email/templates';

export type ChallengePurpose =
  | 'registration_otp'
  | 'password_reset'
  | 'email_verification'
  | 'recovery_reset'
  | 'student_register';

export const RECOVERY_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const USERNAME_REGEX = /^[a-zA-Z0-9_.]{3,30}$/;

function parsePositiveIntEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function getAuthChallengeConfig() {
  return {
    otpExpiresSeconds: parsePositiveIntEnv('AUTH_OTP_EXPIRES_SECONDS', 600, 1, 3600),
    resetTokenExpiresSeconds: parsePositiveIntEnv('AUTH_RESET_TOKEN_EXPIRES_SECONDS', 1800, 1, 7200),
    resendCooldownSeconds: parsePositiveIntEnv('AUTH_RESEND_COOLDOWN_SECONDS', 60, 0, 600),
    rateWindowSeconds: parsePositiveIntEnv('AUTH_CHALLENGE_RATE_WINDOW_SECONDS', 900, 60, 7200),
    maxPerIdentifierWindow: parsePositiveIntEnv('AUTH_CHALLENGE_MAX_PER_EMAIL', 5, 1, 50),
    maxPerIpWindow: parsePositiveIntEnv('AUTH_CHALLENGE_MAX_PER_IP', 15, 1, 200),
    maxDirectBurstWindow: parsePositiveIntEnv('AUTH_CHALLENGE_MAX_DIRECT_BURST', 60, 10, 500),
    maxOtpAttempts: parsePositiveIntEnv('AUTH_OTP_MAX_ATTEMPTS', 5, 1, 20),
    maxResetAttempts: parsePositiveIntEnv('AUTH_RESET_MAX_ATTEMPTS', 5, 1, 20),
  };
}

function nowServerSecond(): Date {
  return new Date(Math.floor(Date.now() / 1000) * 1000);
}

function getChallengeHmacSecret(): string {
  const secret = process.env.BETTER_AUTH_SECRET?.trim();
  if (!secret || secret.length < 16) {
    throw new Error(
      'BETTER_AUTH_SECRET is missing or too short; cannot sign or verify authentication challenges.'
    );
  }
  return secret;
}

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidUsername(raw: string): boolean {
  return USERNAME_REGEX.test(raw.trim());
}

export function hashChallengeSecret(
  purpose: ChallengePurpose,
  identifier: string,
  rawSecret: string
): string {
  return createHmac('sha256', getChallengeHmacSecret())
    .update(`${purpose}:${normalizeEmail(identifier)}:${rawSecret}`)
    .digest('hex');
}

export function verifyChallengeSecretHash(
  purpose: ChallengePurpose,
  identifier: string,
  rawSecret: string,
  expectedHashHex: string
): boolean {
  const candidateHex = hashChallengeSecret(purpose, identifier, rawSecret);
  const a = Buffer.from(candidateHex, 'hex');
  const b = Buffer.from(expectedHashHex, 'hex');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function generateNumericOtp(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export function generateSecureResetToken(): string {
  return randomBytes(32).toString('base64url');
}

export function generatePersonalRecoveryCode(): string {
  let raw = '';
  for (let i = 0; i < 16; i++) {
    raw += RECOVERY_CODE_ALPHABET[randomInt(0, RECOVERY_CODE_ALPHABET.length)];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
}

export function normalizeRecoveryCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function hashRecoveryCode(userId: string, rawCode: string): string {
  return createHmac('sha256', getChallengeHmacSecret())
    .update(`recovery_code:${userId}:${normalizeRecoveryCode(rawCode)}`)
    .digest('hex');
}

export function verifyRecoveryCodeHash(
  userId: string,
  rawCode: string,
  expectedHashHex: string
): boolean {
  const normalized = normalizeRecoveryCode(rawCode);
  if (normalized.length !== 16) return false;
  const candidateHex = hashRecoveryCode(userId, normalized);
  const a = Buffer.from(candidateHex, 'hex');
  const b = Buffer.from(expectedHashHex, 'hex');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function checkChallengeRateLimits(params: {
  tx: Parameters<Parameters<typeof mysqlDb.transaction>[0]>[0];
  purpose: ChallengePurpose;
  identifier: string;
  ipAddress: string | null;
  serverNow: Date;
  cooldownSecondsOverride?: number;
  maxPerIdentifierOverride?: number;
  maxPerIpOverride?: number;
  maxDirectBurstOverride?: number;
}): Promise<{ allowed: boolean; error?: string; retryAfterSeconds?: number; nextResendCount: number }> {
  const cfg = getAuthChallengeConfig();
  const windowStart = new Date(params.serverNow.getTime() - cfg.rateWindowSeconds * 1000);

  const [recentIdentifierRows, latestRowArr] = await Promise.all([
    params.tx
      .select({ total: count() })
      .from(authChallenges)
      .where(
        and(
          eq(authChallenges.purpose, params.purpose),
          eq(authChallenges.identifier, params.identifier),
          gte(authChallenges.createdAt, windowStart)
        )
      ),
    params.tx
      .select({
        lastSentAt: authChallenges.lastSentAt,
        resendCount: authChallenges.resendCount,
        createdAt: authChallenges.createdAt,
      })
      .from(authChallenges)
      .where(
        and(
          eq(authChallenges.purpose, params.purpose),
          eq(authChallenges.identifier, params.identifier)
        )
      )
      .orderBy(desc(authChallenges.createdAt))
      .limit(1)
      .for('update'),
  ]);

  const latestRow = latestRowArr[0];
  const effectiveCooldown =
    params.cooldownSecondsOverride !== undefined
      ? params.cooldownSecondsOverride
      : cfg.resendCooldownSeconds;
  const maxPerId = params.maxPerIdentifierOverride ?? cfg.maxPerIdentifierWindow;
  const maxPerIp = params.maxPerIpOverride ?? cfg.maxPerIpWindow;

  if (latestRow && effectiveCooldown > 0) {
    const lastSentMs =
      latestRow.lastSentAt instanceof Date
        ? latestRow.lastSentAt.getTime()
        : new Date(latestRow.lastSentAt).getTime();
    const elapsedSeconds = Math.floor((params.serverNow.getTime() - lastSentMs) / 1000);
    if (elapsedSeconds < effectiveCooldown) {
      const waitSeconds = Math.max(1, effectiveCooldown - elapsedSeconds);
      return {
        allowed: false,
        retryAfterSeconds: waitSeconds,
        error: `Please wait ${waitSeconds} second(s) before requesting another verification code.`,
        nextResendCount: Number(latestRow.resendCount ?? 1),
      };
    }
  }

  const emailRequestsInWindow = Number(recentIdentifierRows[0]?.total ?? 0);
  if (emailRequestsInWindow >= maxPerId) {
    return {
      allowed: false,
      error: 'Too many requests for this account identifier. Please wait before trying again.',
      nextResendCount: emailRequestsInWindow + 1,
    };
  }

  if (params.ipAddress) {
    const [ipCountRow] = await params.tx
      .select({ total: count() })
      .from(authChallenges)
      .where(
        and(
          eq(authChallenges.purpose, params.purpose),
          eq(authChallenges.requestedIp, params.ipAddress),
          gte(authChallenges.createdAt, windowStart)
        )
      );
    if (Number(ipCountRow?.total ?? 0) >= maxPerIp) {
      return {
        allowed: false,
        error: 'Too many authentication requests from this network address. Please try again later.',
        nextResendCount: emailRequestsInWindow + 1,
      };
    }
  } else {
    // Untrusted/direct mode fallback: cap aggregate unattributed requests within window
    const [directCountRow] = await params.tx
      .select({ total: count() })
      .from(authChallenges)
      .where(
        and(
          eq(authChallenges.purpose, params.purpose),
          isNull(authChallenges.requestedIp),
          gte(authChallenges.createdAt, windowStart)
        )
      );
    if (Number(directCountRow?.total ?? 0) >= (params.maxDirectBurstOverride ?? cfg.maxDirectBurstWindow)) {
      return {
        allowed: false,
        error: 'Authentication verification service is temporarily busy. Please try again later.',
        nextResendCount: emailRequestsInWindow + 1,
      };
    }
  }

  return {
    allowed: true,
    nextResendCount: emailRequestsInWindow + 1,
  };
}

/**
 * Durably and atomically checks + records a direct student registration attempt
 * in its own committed transaction, BEFORE expensive password hashing or account
 * creation. Uses a MySQL advisory lock so concurrent requests across identifiers,
 * IPs, or direct (non-proxy) mode cannot race past rate-limit thresholds, and
 * ensures failed registration attempts remain recorded.
 */
export async function consumeDirectRegistrationRateLimit(params: {
  identifier: string;
  ipAddress: string | null;
  maxPerIdentifier?: number;
  maxPerIp?: number;
  maxDirectBurst?: number;
}): Promise<{ allowed: boolean; error?: string }> {
  const normalizedId = normalizeEmail(params.identifier);
  const lockDigest = createHash('sha256')
    .update('exitexam:rate-limit:student_register')
    .digest('hex')
    .slice(0, 40);
  const lockKey = `ee_rl_${lockDigest}`;

  // Hold the advisory lock on the SAME dedicated MySQL connection across the
  // entire transaction (BEGIN -> count check -> INSERT -> COMMIT) so concurrent
  // callers cannot observe pre-commit counts after RELEASE_LOCK.
  const connection = await mysqlPool.getConnection();
  let lockAcquired = false;
  let inTx = false;
  try {
    const [lockExecResult] = await connection.query('SELECT GET_LOCK(?, 5) AS acquired', [
      lockKey,
    ]);
    const lockRows = Array.isArray(lockExecResult)
      ? (lockExecResult as Array<{ acquired?: number | bigint | null }>)
      : [];
    lockAcquired = Number(lockRows[0]?.acquired ?? 0) === 1;
    if (!lockAcquired) {
      return {
        allowed: false,
        error: 'Too many concurrent registration requests. Please try again shortly.',
      };
    }

    await connection.beginTransaction();
    inTx = true;
    const tx = drizzle(connection, { schema: mysqlSchema, mode: 'default' });
    const serverNow = nowServerSecond();

    const rate = await checkChallengeRateLimits({
      tx: tx as unknown as Parameters<Parameters<typeof mysqlDb.transaction>[0]>[0],
      purpose: 'student_register',
      identifier: normalizedId,
      ipAddress: params.ipAddress,
      serverNow,
      cooldownSecondsOverride: 0,
      maxPerIdentifierOverride: params.maxPerIdentifier ?? 10,
      maxPerIpOverride: params.maxPerIp ?? 30,
      maxDirectBurstOverride: params.maxDirectBurst,
    });

    if (!rate.allowed) {
      await connection.rollback();
      inTx = false;
      return {
        allowed: false,
        error: 'Too many registration requests. Please try again shortly.',
      };
    }

    await tx.insert(authChallenges).values({
      id: crypto.randomUUID(),
      purpose: 'student_register',
      identifier: normalizedId,
      userId: null,
      secretHash: randomBytes(32).toString('hex'),
      attemptCount: 0,
      maxAttempts: 5,
      resendCount: rate.nextResendCount,
      lastSentAt: serverNow,
      expiresAt: serverNow,
      usedAt: serverNow,
      requestedIp: params.ipAddress,
      createdAt: serverNow,
    });

    await connection.commit();
    inTx = false;
    return { allowed: true };
  } catch (err) {
    if (inTx) {
      await connection.rollback().catch(() => undefined);
    }
    throw err;
  } finally {
    if (lockAcquired) {
      await connection.query('SELECT RELEASE_LOCK(?)', [lockKey]).catch(() => undefined);
    }
    connection.release();
  }
}

export interface IssueOtpResult {
  success?: boolean;
  configured?: boolean;
  message?: string;
  cooldownSeconds?: number;
  expiresMinutes?: number;
  error?: string;
}

/**
 * Issue and deliver a single-use 6-digit registration OTP to an unverified student email.
 * Prevents account enumeration by recording uniform cooldown/rate limits and returning an identical
 * confirmation message even if the email address is already registered.
 */
export async function issueStudentRegistrationOtp(params: {
  email: string;
  fullName: string;
  username?: string;
  ipAddress: string | null;
}): Promise<IssueOtpResult> {
  if (!isEmailDeliveryConfigured()) {
    return {
      configured: false,
      error:
        'Email delivery is not configured in this environment. Configure an SMTP or Email API provider to enable student OTP verification.',
    };
  }

  const identifier = normalizeEmail(params.email);
  if (!EMAIL_REGEX.test(identifier)) {
    return { configured: true, error: 'Please provide a valid email address.' };
  }

  const rawUsername = (params.username || '').trim();
  if (rawUsername && !isValidUsername(rawUsername)) {
    return {
      configured: true,
      error: 'Username must be 3–30 characters using only letters, numbers, underscores, or dots.',
    };
  }

  const cfg = getAuthChallengeConfig();
  const serverNow = nowServerSecond();
  const rawOtp = generateNumericOtp();

  let shouldSendRealOtp = false;
  let challengeIdToInvalidateOnSendFailure: string | null = null;
  let rateLimitError: string | undefined;
  let usernameTakenError: string | undefined;

  await mysqlDb.transaction(async (tx) => {
    const rate = await checkChallengeRateLimits({
      tx,
      purpose: 'registration_otp',
      identifier,
      ipAddress: params.ipAddress,
      serverNow,
    });

    if (!rate.allowed) {
      rateLimitError = rate.error;
      return;
    }

    // Check username availability ONLY AFTER rate limits pass, and record a consumed
    // challenge marker so repeated username probing cannot bypass per-email/IP cooldowns.
    if (rawUsername) {
      const [takenUsername] = await tx
        .select({ id: user.id })
        .from(user)
        .where(eq(user.username, normalizeUsername(rawUsername)))
        .limit(1);

      if (takenUsername) {
        await tx.insert(authChallenges).values({
          id: crypto.randomUUID(),
          purpose: 'registration_otp',
          identifier,
          userId: null,
          secretHash: randomBytes(32).toString('hex'),
          attemptCount: 0,
          maxAttempts: cfg.maxOtpAttempts,
          resendCount: rate.nextResendCount,
          lastSentAt: serverNow,
          expiresAt: serverNow,
          usedAt: serverNow,
          requestedIp: params.ipAddress,
        });
        usernameTakenError = 'This username is already taken. Please choose another.';
        return;
      }
    }

    const [existingUser] = await tx
      .select({ id: user.id })
      .from(user)
      .where(eq(user.email, identifier))
      .limit(1);

    // Invalidate any prior unconsumed registration OTP for this identifier
    await tx
      .update(authChallenges)
      .set({ usedAt: serverNow })
      .where(
        and(
          eq(authChallenges.purpose, 'registration_otp'),
          eq(authChallenges.identifier, identifier),
          isNull(authChallenges.usedAt)
        )
      );

    if (existingUser) {
      // Anti-enumeration: record rate-limit marker as immediately consumed so timing & cooldown stay identical,
      // but NEVER issue a usable OTP for an already-registered email.
      await tx.insert(authChallenges).values({
        id: crypto.randomUUID(),
        purpose: 'registration_otp',
        identifier,
        userId: null,
        secretHash: randomBytes(32).toString('hex'),
        attemptCount: 0,
        maxAttempts: cfg.maxOtpAttempts,
        resendCount: rate.nextResendCount,
        lastSentAt: serverNow,
        expiresAt: serverNow,
        usedAt: serverNow,
        requestedIp: params.ipAddress,
      });
      shouldSendRealOtp = false;
      return;
    }

    const challengeId = crypto.randomUUID();
    const expiresAt = new Date(serverNow.getTime() + cfg.otpExpiresSeconds * 1000);
    await tx.insert(authChallenges).values({
      id: challengeId,
      purpose: 'registration_otp',
      identifier,
      userId: null,
      secretHash: hashChallengeSecret('registration_otp', identifier, rawOtp),
      attemptCount: 0,
      maxAttempts: cfg.maxOtpAttempts,
      resendCount: rate.nextResendCount,
      lastSentAt: serverNow,
      expiresAt,
      usedAt: null,
      requestedIp: params.ipAddress,
    });
    shouldSendRealOtp = true;
    challengeIdToInvalidateOnSendFailure = challengeId;
  });

  if (rateLimitError) {
    return { configured: true, error: rateLimitError };
  }
  if (usernameTakenError) {
    return { configured: true, error: usernameTakenError };
  }

  const expiresMinutes = Math.max(1, Math.round(cfg.otpExpiresSeconds / 60));

  if (shouldSendRealOtp) {
    const emailPayload = buildRegistrationOtpEmail({
      fullName: params.fullName,
      email: identifier,
      otp: rawOtp,
      expiresMinutes,
    });

    const delivery = await sendTransactionalEmail({
      to: identifier,
      subject: emailPayload.subject,
      text: emailPayload.text,
      html: emailPayload.html,
    });

    if (!delivery.sent) {
      if (challengeIdToInvalidateOnSendFailure) {
        await mysqlDb
          .update(authChallenges)
          .set({ usedAt: nowServerSecond() })
          .where(eq(authChallenges.id, challengeIdToInvalidateOnSendFailure))
          .catch(() => undefined);
      }
      return {
        configured: delivery.configured,
        error:
          delivery.error ||
          'Unable to send the verification email at this time. Please verify email provider settings.',
      };
    }
  }

  return {
    success: true,
    configured: true,
    cooldownSeconds: cfg.resendCooldownSeconds,
    expiresMinutes,
    message:
      'If this email address is eligible for student registration, a 6-digit verification code has been sent.',
  };
}

export interface ConsumeChallengeResult {
  valid: boolean;
  userId?: string | null;
  error?: string;
}

/**
 * Atomically verify & consume a registration OTP under InnoDB row locking (`FOR UPDATE`).
 * Failed attempts increment `attempt_count` cleanly in the committed transaction;
 * exceeding `max_attempts` permanently locks the challenge.
 */
export async function verifyAndConsumeRegistrationOtp(params: {
  email: string;
  otp: string;
}): Promise<ConsumeChallengeResult> {
  const identifier = normalizeEmail(params.email);
  const rawOtp = params.otp.trim();

  if (!EMAIL_REGEX.test(identifier) || !/^\d{6}$/.test(rawOtp)) {
    return { valid: false, error: 'Please enter a valid 6-digit verification code.' };
  }

  return await mysqlDb.transaction(async (tx) => {
    const serverNow = nowServerSecond();

    const [challenge] = await tx
      .select()
      .from(authChallenges)
      .where(
        and(
          eq(authChallenges.purpose, 'registration_otp'),
          eq(authChallenges.identifier, identifier),
          isNull(authChallenges.usedAt)
        )
      )
      .orderBy(desc(authChallenges.createdAt))
      .limit(1)
      .for('update');

    if (!challenge) {
      return {
        valid: false,
        error: 'Invalid or already used verification code. Please request a new code.',
      };
    }

    const expiresMs =
      challenge.expiresAt instanceof Date
        ? challenge.expiresAt.getTime()
        : new Date(challenge.expiresAt).getTime();

    if (serverNow.getTime() > expiresMs) {
      await tx
        .update(authChallenges)
        .set({ usedAt: serverNow })
        .where(eq(authChallenges.id, challenge.id));
      return {
        valid: false,
        error: 'Verification code has expired. Please request a new code.',
      };
    }

    const attempts = Number(challenge.attemptCount ?? 0);
    const maxAttempts = Number(challenge.maxAttempts ?? 5);
    if (attempts >= maxAttempts) {
      await tx
        .update(authChallenges)
        .set({ usedAt: serverNow })
        .where(eq(authChallenges.id, challenge.id));
      return {
        valid: false,
        error: 'Too many invalid verification attempts. Please request a new code.',
      };
    }

    const matched = verifyChallengeSecretHash(
      'registration_otp',
      identifier,
      rawOtp,
      challenge.secretHash
    );

    if (!matched) {
      const nextAttempts = attempts + 1;
      await tx
        .update(authChallenges)
        .set({
          attemptCount: nextAttempts,
          ...(nextAttempts >= maxAttempts ? { usedAt: serverNow } : {}),
        })
        .where(eq(authChallenges.id, challenge.id));

      if (nextAttempts >= maxAttempts) {
        return {
          valid: false,
          error: 'Too many invalid verification attempts. This code has been locked; please request a new one.',
        };
      }
      return { valid: false, error: 'Invalid verification code. Please check the 6-digit code and try again.' };
    }

    await tx
      .update(authChallenges)
      .set({ usedAt: serverNow })
      .where(eq(authChallenges.id, challenge.id));

    return { valid: true };
  });
}

/**
 * Issue a cryptographically random, single-use password reset token delivered via configured email.
 * Protects against account enumeration by keeping behavior & response uniform regardless of whether
 * the submitted email exists or is active.
 */
export async function issuePasswordResetChallenge(params: {
  email: string;
  ipAddress: string | null;
  appBaseUrl: string;
}): Promise<IssueOtpResult> {
  if (!isEmailDeliveryConfigured()) {
    return {
      configured: false,
      error:
        'Automated password-reset email delivery is not configured in this environment. Please contact a system administrator or configure SMTP/Email API credentials.',
    };
  }

  const identifier = normalizeEmail(params.email);
  if (!EMAIL_REGEX.test(identifier)) {
    return { configured: true, error: 'Please provide a valid account email address.' };
  }

  const cfg = getAuthChallengeConfig();
  const serverNow = nowServerSecond();
  const rawToken = generateSecureResetToken();

  let recipientInfo: { userId: string; fullName: string } | null = null;
  let challengeIdToInvalidateOnSendFailure: string | null = null;
  let rateLimitError: string | undefined;

  await mysqlDb.transaction(async (tx) => {
    const rate = await checkChallengeRateLimits({
      tx,
      purpose: 'password_reset',
      identifier,
      ipAddress: params.ipAddress,
      serverNow,
    });

    if (!rate.allowed) {
      rateLimitError = rate.error;
      return;
    }

    // Invalidate any prior unconsumed password reset tokens for this identifier
    await tx
      .update(authChallenges)
      .set({ usedAt: serverNow })
      .where(
        and(
          eq(authChallenges.purpose, 'password_reset'),
          eq(authChallenges.identifier, identifier),
          isNull(authChallenges.usedAt)
        )
      );

    const [foundUser] = await tx
      .select({
        id: user.id,
        name: user.name,
        accountStatus: profiles.accountStatus,
      })
      .from(user)
      .leftJoin(profiles, eq(profiles.id, user.id))
      .where(eq(user.email, identifier))
      .limit(1);

    if (!foundUser || foundUser.accountStatus !== 'active') {
      // Anti-enumeration & suspended/inactive guard: record consumed dummy marker for rate limits without emailing
      await tx.insert(authChallenges).values({
        id: crypto.randomUUID(),
        purpose: 'password_reset',
        identifier,
        userId: foundUser?.id ?? null,
        secretHash: randomBytes(32).toString('hex'),
        attemptCount: 0,
        maxAttempts: cfg.maxResetAttempts,
        resendCount: rate.nextResendCount,
        lastSentAt: serverNow,
        expiresAt: serverNow,
        usedAt: serverNow,
        requestedIp: params.ipAddress,
      });
      recipientInfo = null;
      return;
    }

    const challengeId = crypto.randomUUID();
    const expiresAt = new Date(serverNow.getTime() + cfg.resetTokenExpiresSeconds * 1000);

    await tx.insert(authChallenges).values({
      id: challengeId,
      purpose: 'password_reset',
      identifier,
      userId: foundUser.id,
      secretHash: hashChallengeSecret('password_reset', identifier, rawToken),
      attemptCount: 0,
      maxAttempts: cfg.maxResetAttempts,
      resendCount: rate.nextResendCount,
      lastSentAt: serverNow,
      expiresAt,
      usedAt: null,
      requestedIp: params.ipAddress,
    });

    recipientInfo = { userId: foundUser.id, fullName: foundUser.name };
    challengeIdToInvalidateOnSendFailure = challengeId;
  });

  if (rateLimitError) {
    return { configured: true, error: rateLimitError };
  }

  const expiresMinutes = Math.max(1, Math.round(cfg.resetTokenExpiresSeconds / 60));

  if (recipientInfo) {
    const cleanBase = params.appBaseUrl.replace(/\/+$/, '');
    const resetUrl = `${cleanBase}/reset-password?email=${encodeURIComponent(
      identifier
    )}&token=${encodeURIComponent(rawToken)}`;

    const emailPayload = buildPasswordResetEmail({
      fullName: (recipientInfo as { fullName: string }).fullName,
      email: identifier,
      resetUrl,
      resetToken: rawToken,
      expiresMinutes,
    });

    const delivery = await sendTransactionalEmail({
      to: identifier,
      subject: emailPayload.subject,
      text: emailPayload.text,
      html: emailPayload.html,
    });

    if (!delivery.sent) {
      if (challengeIdToInvalidateOnSendFailure) {
        await mysqlDb
          .update(authChallenges)
          .set({ usedAt: nowServerSecond() })
          .where(eq(authChallenges.id, challengeIdToInvalidateOnSendFailure))
          .catch(() => undefined);
      }
      return {
        configured: delivery.configured,
        error:
          delivery.error ||
          'Unable to send password reset instructions right now. Please try again later.',
      };
    }
  }

  return {
    success: true,
    configured: true,
    cooldownSeconds: cfg.resendCooldownSeconds,
    expiresMinutes,
    message:
      'If an active account exists with that email address, password reset instructions have been sent.',
  };
}

/**
 * Verify a single-use password reset token, update the Better Auth credential password hash,
 * burn the token atomically, and revoke all existing user sessions.
 */
export async function verifyAndResetPassword(params: {
  email: string;
  token: string;
  newPassword: string;
}): Promise<{ success?: boolean; error?: string }> {
  const identifier = normalizeEmail(params.email);
  const rawToken = params.token.trim();
  const newPassword = params.newPassword;

  if (!EMAIL_REGEX.test(identifier) || rawToken.length < 16) {
    return { error: 'Invalid or expired password reset token.' };
  }

  const basePwCheck = validatePasswordStrength(newPassword, {
    email: identifier,
    label: 'New password',
  });
  if (!basePwCheck.valid) {
    return { error: basePwCheck.error };
  }

  const newPasswordHash = await hashPassword(newPassword);

  return await mysqlDb.transaction(async (tx) => {
    const serverNow = nowServerSecond();

    const [challenge] = await tx
      .select()
      .from(authChallenges)
      .where(
        and(
          eq(authChallenges.purpose, 'password_reset'),
          eq(authChallenges.identifier, identifier),
          isNull(authChallenges.usedAt)
        )
      )
      .orderBy(desc(authChallenges.createdAt))
      .limit(1)
      .for('update');

    if (!challenge || !challenge.userId) {
      return { error: 'Invalid or expired password reset token.' };
    }

    const expiresMs =
      challenge.expiresAt instanceof Date
        ? challenge.expiresAt.getTime()
        : new Date(challenge.expiresAt).getTime();

    if (serverNow.getTime() > expiresMs) {
      await tx
        .update(authChallenges)
        .set({ usedAt: serverNow })
        .where(eq(authChallenges.id, challenge.id));
      return { error: 'Password reset token has expired. Please request a new reset link.' };
    }

    const attempts = Number(challenge.attemptCount ?? 0);
    const maxAttempts = Number(challenge.maxAttempts ?? 5);
    if (attempts >= maxAttempts) {
      await tx
        .update(authChallenges)
        .set({ usedAt: serverNow })
        .where(eq(authChallenges.id, challenge.id));
      return { error: 'Too many invalid attempts. Please request a new password reset link.' };
    }

    const matched = verifyChallengeSecretHash(
      'password_reset',
      identifier,
      rawToken,
      challenge.secretHash
    );

    if (!matched) {
      const nextAttempts = attempts + 1;
      await tx
        .update(authChallenges)
        .set({
          attemptCount: nextAttempts,
          ...(nextAttempts >= maxAttempts ? { usedAt: serverNow } : {}),
        })
        .where(eq(authChallenges.id, challenge.id));
      return { error: 'Invalid or expired password reset token.' };
    }

    const [targetProfile] = await tx
      .select({
        id: profiles.id,
        role: profiles.role,
        accountStatus: profiles.accountStatus,
      })
      .from(profiles)
      .where(eq(profiles.id, challenge.userId))
      .limit(1);

    if (!targetProfile || targetProfile.accountStatus !== 'active') {
      await tx
        .update(authChallenges)
        .set({ usedAt: serverNow })
        .where(eq(authChallenges.id, challenge.id));
      return { error: 'This account is not eligible for password reset.' };
    }

    const rolePwCheck = validatePasswordStrength(newPassword, {
      role: targetProfile.role,
      email: identifier,
      label: 'New password',
    });
    if (!rolePwCheck.valid) {
      return { error: rolePwCheck.error };
    }

    const [credAccount] = await tx
      .select({ id: account.id })
      .from(account)
      .where(and(eq(account.userId, challenge.userId), eq(account.providerId, 'credential')))
      .limit(1);

    if (credAccount) {
      await tx
        .update(account)
        .set({ password: newPasswordHash })
        .where(eq(account.id, credAccount.id));
    } else {
      await tx.insert(account).values({
        id: crypto.randomUUID(),
        userId: challenge.userId,
        accountId: challenge.userId,
        providerId: 'credential',
        password: newPasswordHash,
      });
    }

    await tx
      .update(user)
      .set({ emailVerified: true, mustChangePassword: false })
      .where(eq(user.id, challenge.userId));

    // Single-use burn
    await tx
      .update(authChallenges)
      .set({ usedAt: serverNow })
      .where(eq(authChallenges.id, challenge.id));

    // Revoke all active sessions so any compromised tokens are immediately invalidated
    await tx.delete(session).where(eq(session.userId, challenge.userId));

    return { success: true };
  });
}

/**
 * Issue a single-use 6-digit OTP to verify an existing unverified user's email address.
 * Does NOT mark the email as verified until `verifyExistingUserEmailOtp` succeeds.
 */
export async function issueExistingUserEmailVerificationOtp(params: {
  userId: string;
  ipAddress: string | null;
}): Promise<IssueOtpResult> {
  if (!isEmailDeliveryConfigured()) {
    return {
      configured: false,
      error:
        'Email delivery is not configured in this environment. Configure an SMTP or Email API provider before sending email verification codes.',
    };
  }

  const cfg = getAuthChallengeConfig();
  const serverNow = nowServerSecond();
  const rawOtp = generateNumericOtp();

  let targetEmail = '';
  let targetFullName = '';
  let challengeIdToInvalidateOnSendFailure: string | null = null;
  let earlyError: string | undefined;

  await mysqlDb.transaction(async (tx) => {
    const [target] = await tx
      .select({
        id: user.id,
        email: user.email,
        name: user.name,
        emailVerified: user.emailVerified,
        accountStatus: profiles.accountStatus,
      })
      .from(user)
      .leftJoin(profiles, eq(profiles.id, user.id))
      .where(eq(user.id, params.userId))
      .limit(1)
      .for('update');

    if (!target) {
      earlyError = 'User account not found.';
      return;
    }

    if (target.accountStatus !== 'active') {
      earlyError = `Account status is "${target.accountStatus}". Only active accounts can verify an email address.`;
      return;
    }

    if (target.emailVerified) {
      earlyError = 'This email address is already verified.';
      return;
    }

    const identifier = normalizeEmail(target.email);
    const rate = await checkChallengeRateLimits({
      tx,
      purpose: 'email_verification',
      identifier,
      ipAddress: params.ipAddress,
      serverNow,
    });

    if (!rate.allowed) {
      earlyError = rate.error;
      return;
    }

    await tx
      .update(authChallenges)
      .set({ usedAt: serverNow })
      .where(
        and(
          eq(authChallenges.purpose, 'email_verification'),
          eq(authChallenges.identifier, identifier),
          isNull(authChallenges.usedAt)
        )
      );

    const challengeId = crypto.randomUUID();
    const expiresAt = new Date(serverNow.getTime() + cfg.otpExpiresSeconds * 1000);

    await tx.insert(authChallenges).values({
      id: challengeId,
      purpose: 'email_verification',
      identifier,
      userId: target.id,
      secretHash: hashChallengeSecret('email_verification', identifier, rawOtp),
      attemptCount: 0,
      maxAttempts: cfg.maxOtpAttempts,
      resendCount: rate.nextResendCount,
      lastSentAt: serverNow,
      expiresAt,
      usedAt: null,
      requestedIp: params.ipAddress,
    });

    targetEmail = identifier;
    targetFullName = target.name;
    challengeIdToInvalidateOnSendFailure = challengeId;
  });

  if (earlyError) {
    return { configured: true, error: earlyError };
  }

  const expiresMinutes = Math.max(1, Math.round(cfg.otpExpiresSeconds / 60));
  const payload = buildEmailVerificationOtpEmail({
    fullName: targetFullName,
    email: targetEmail,
    otp: rawOtp,
    expiresMinutes,
  });

  const delivery = await sendTransactionalEmail({
    to: targetEmail,
    subject: payload.subject,
    text: payload.text,
    html: payload.html,
  });

  if (!delivery.sent) {
    if (challengeIdToInvalidateOnSendFailure) {
      await mysqlDb
        .update(authChallenges)
        .set({ usedAt: nowServerSecond() })
        .where(eq(authChallenges.id, challengeIdToInvalidateOnSendFailure))
        .catch(() => undefined);
    }
    return {
      configured: delivery.configured,
      error:
        delivery.error ||
        'Unable to send the verification email. Please verify email provider settings.',
    };
  }

  return {
    success: true,
    configured: true,
    cooldownSeconds: cfg.resendCooldownSeconds,
    expiresMinutes,
    message: `A 6-digit verification code has been sent to ${targetEmail}.`,
  };
}

/**
 * Verify a single-use email verification OTP for an existing unverified account
 * and mark `user.emailVerified = true` strictly inside the atomic verification transaction.
 */
export async function verifyExistingUserEmailOtp(params: {
  userId: string;
  otp: string;
}): Promise<ConsumeChallengeResult> {
  const rawOtp = params.otp.trim();
  if (!/^\d{6}$/.test(rawOtp)) {
    return { valid: false, error: 'Please enter a valid 6-digit verification code.' };
  }

  return await mysqlDb.transaction(async (tx) => {
    const serverNow = nowServerSecond();

    const [target] = await tx
      .select({
        id: user.id,
        email: user.email,
        emailVerified: user.emailVerified,
        accountStatus: profiles.accountStatus,
      })
      .from(user)
      .leftJoin(profiles, eq(profiles.id, user.id))
      .where(eq(user.id, params.userId))
      .limit(1)
      .for('update');

    if (!target || target.accountStatus !== 'active') {
      return { valid: false, error: 'Account is ineligible for email verification.' };
    }

    if (target.emailVerified) {
      return { valid: true, userId: target.id };
    }

    const identifier = normalizeEmail(target.email);

    const [challenge] = await tx
      .select()
      .from(authChallenges)
      .where(
        and(
          eq(authChallenges.purpose, 'email_verification'),
          eq(authChallenges.identifier, identifier),
          eq(authChallenges.userId, target.id),
          isNull(authChallenges.usedAt)
        )
      )
      .orderBy(desc(authChallenges.createdAt))
      .limit(1)
      .for('update');

    if (!challenge) {
      return {
        valid: false,
        error: 'Invalid or already used verification code. Please request a new code.',
      };
    }

    const expiresMs =
      challenge.expiresAt instanceof Date
        ? challenge.expiresAt.getTime()
        : new Date(challenge.expiresAt).getTime();

    if (serverNow.getTime() > expiresMs) {
      await tx
        .update(authChallenges)
        .set({ usedAt: serverNow })
        .where(eq(authChallenges.id, challenge.id));
      return {
        valid: false,
        error: 'Verification code has expired. Please request a new code.',
      };
    }

    const attempts = Number(challenge.attemptCount ?? 0);
    const maxAttempts = Number(challenge.maxAttempts ?? 5);
    if (attempts >= maxAttempts) {
      await tx
        .update(authChallenges)
        .set({ usedAt: serverNow })
        .where(eq(authChallenges.id, challenge.id));
      return {
        valid: false,
        error: 'Too many invalid verification attempts. Please request a new code.',
      };
    }

    const matched = verifyChallengeSecretHash(
      'email_verification',
      identifier,
      rawOtp,
      challenge.secretHash
    );

    if (!matched) {
      const nextAttempts = attempts + 1;
      await tx
        .update(authChallenges)
        .set({
          attemptCount: nextAttempts,
          ...(nextAttempts >= maxAttempts ? { usedAt: serverNow } : {}),
        })
        .where(eq(authChallenges.id, challenge.id));

      return {
        valid: false,
        error:
          nextAttempts >= maxAttempts
            ? 'Too many invalid verification attempts. This code has been locked; please request a new one.'
            : 'Invalid verification code. Please check the 6-digit code and try again.',
      };
    }

    await tx
      .update(authChallenges)
      .set({ usedAt: serverNow })
      .where(eq(authChallenges.id, challenge.id));

    await tx
      .update(user)
      .set({ emailVerified: true })
      .where(eq(user.id, target.id));

    return { valid: true, userId: target.id };
  });
}

/**
 * Reset a student's password independently using their single-use personal recovery code.
 * Supports email or username login identifier, enforces windowed IP/identifier rate limits,
 * enforces per-code brute-force attempt locking, invalidates the consumed recovery code,
 * revokes all active sessions, and never exposes passwords or stored hashes.
 */
export async function resetPasswordWithRecoveryCodeChallenge(params: {
  identifier: string;
  recoveryCode: string;
  newPassword: string;
  ipAddress: string | null;
}): Promise<{ success?: boolean; error?: string }> {
  const rawIdentifier = params.identifier.trim();
  const normalizedCode = normalizeRecoveryCode(params.recoveryCode);
  const newPassword = params.newPassword || '';

  if (!rawIdentifier || !normalizedCode || !newPassword) {
    return { error: 'Please enter your email or username, recovery code, and new password.' };
  }

  const basePwCheck = validatePasswordStrength(newPassword, {
    label: 'New password',
  });
  if (!basePwCheck.valid) {
    return { error: basePwCheck.error };
  }

  const isEmailInput = rawIdentifier.includes('@');
  if (isEmailInput && !EMAIL_REGEX.test(normalizeEmail(rawIdentifier))) {
    return { error: 'Please enter a valid registered email address or username.' };
  }
  if (!isEmailInput && !isValidUsername(rawIdentifier)) {
    return { error: 'Invalid account credentials or recovery code.' };
  }

  const lookupIdentifier = isEmailInput
    ? normalizeEmail(rawIdentifier)
    : normalizeUsername(rawIdentifier);
  const genericFailure =
    'Invalid account credentials or recovery code, or the recovery code has already been used or locked.';

  const newPasswordHash = await hashPassword(newPassword);

  return await mysqlDb.transaction(async (tx) => {
    const serverNow = nowServerSecond();

    const rate = await checkChallengeRateLimits({
      tx,
      purpose: 'recovery_reset',
      identifier: lookupIdentifier,
      ipAddress: params.ipAddress,
      serverNow,
      cooldownSecondsOverride: 0,
      maxPerIdentifierOverride: 10,
      maxPerIpOverride: 25,
    });

    if (!rate.allowed) {
      return {
        error:
          'Too many password recovery attempts. Please wait a few minutes before trying again.',
      };
    }

    await tx.insert(authChallenges).values({
      id: crypto.randomUUID(),
      purpose: 'recovery_reset',
      identifier: lookupIdentifier,
      userId: null,
      secretHash: randomBytes(32).toString('hex'),
      attemptCount: 0,
      maxAttempts: 5,
      resendCount: rate.nextResendCount,
      lastSentAt: serverNow,
      expiresAt: serverNow,
      usedAt: serverNow,
      requestedIp: params.ipAddress,
    });

    if (normalizedCode.length !== 16) {
      return { error: genericFailure };
    }

    const [foundUser] = await tx
      .select({
        id: user.id,
        accountStatus: profiles.accountStatus,
        role: profiles.role,
      })
      .from(user)
      .leftJoin(profiles, eq(profiles.id, user.id))
      .where(
        isEmailInput
          ? eq(user.email, lookupIdentifier)
          : eq(user.username, lookupIdentifier)
      )
      .limit(1);

    if (!foundUser || foundUser.accountStatus !== 'active') {
      return { error: genericFailure };
    }

    const rolePwCheck = validatePasswordStrength(newPassword, {
      role: foundUser.role ?? undefined,
      label: 'New password',
    });
    if (!rolePwCheck.valid) {
      return { error: rolePwCheck.error };
    }

    const [activeCode] = await tx
      .select()
      .from(recoveryCodes)
      .where(
        and(
          eq(recoveryCodes.userId, foundUser.id),
          isNull(recoveryCodes.usedAt),
          isNull(recoveryCodes.revokedAt)
        )
      )
      .orderBy(desc(recoveryCodes.createdAt))
      .limit(1)
      .for('update');

    if (!activeCode) {
      return { error: genericFailure };
    }

    const attempts = Number(activeCode.failedAttempts ?? 0);
    const maxAttempts = Number(activeCode.maxAttempts ?? 5);

    if (attempts >= maxAttempts) {
      await tx
        .update(recoveryCodes)
        .set({ revokedAt: serverNow })
        .where(eq(recoveryCodes.id, activeCode.id));
      return { error: genericFailure };
    }

    const matched = verifyRecoveryCodeHash(
      foundUser.id,
      normalizedCode,
      activeCode.codeHash
    );

    if (!matched) {
      const nextAttempts = attempts + 1;
      await tx
        .update(recoveryCodes)
        .set({
          failedAttempts: nextAttempts,
          ...(nextAttempts >= maxAttempts ? { revokedAt: serverNow } : {}),
        })
        .where(eq(recoveryCodes.id, activeCode.id));

      return { error: genericFailure };
    }

    const [credAccount] = await tx
      .select({ id: account.id })
      .from(account)
      .where(and(eq(account.userId, foundUser.id), eq(account.providerId, 'credential')))
      .limit(1);

    if (credAccount) {
      await tx
        .update(account)
        .set({ password: newPasswordHash })
        .where(eq(account.id, credAccount.id));
    } else {
      await tx.insert(account).values({
        id: crypto.randomUUID(),
        userId: foundUser.id,
        accountId: foundUser.id,
        providerId: 'credential',
        password: newPasswordHash,
      });
    }

    await tx
      .update(user)
      .set({ mustChangePassword: false })
      .where(eq(user.id, foundUser.id));

    // Invalidate the consumed single-use recovery code and any other active codes
    await tx
      .update(recoveryCodes)
      .set({ usedAt: serverNow })
      .where(eq(recoveryCodes.id, activeCode.id));

    await tx
      .update(recoveryCodes)
      .set({ revokedAt: serverNow })
      .where(
        and(
          eq(recoveryCodes.userId, foundUser.id),
          ne(recoveryCodes.id, activeCode.id),
          isNull(recoveryCodes.usedAt),
          isNull(recoveryCodes.revokedAt)
        )
      );

    // Immediately revoke all existing active sessions
    await tx.delete(session).where(eq(session.userId, foundUser.id));

    return { success: true };
  });
}

/**
 * Generate a replacement single-use personal recovery code for an authenticated active user,
 * requiring verification of their current password and invalidating any previous unused code.
 */
export async function issueReplacementRecoveryCode(params: {
  userId: string;
  currentPassword: string;
}): Promise<{ success?: boolean; recoveryCode?: string; error?: string }> {
  const password = params.currentPassword || '';
  if (!password) {
    return { error: 'Please enter your current password to generate a new recovery code.' };
  }

  const [credAccount] = await mysqlDb
    .select({ password: account.password })
    .from(account)
    .where(and(eq(account.userId, params.userId), eq(account.providerId, 'credential')))
    .limit(1);

  if (!credAccount?.password) {
    return { error: 'Credential record not found.' };
  }

  const valid = await verifyPassword({
    hash: credAccount.password,
    password,
  });

  if (!valid) {
    return { error: 'Current password is incorrect.' };
  }

  const rawRecoveryCode = generatePersonalRecoveryCode();
  const codeHash = hashRecoveryCode(params.userId, rawRecoveryCode);
  const serverNow = nowServerSecond();

  await mysqlDb.transaction(async (tx) => {
    await tx
      .select({ id: recoveryCodes.id })
      .from(recoveryCodes)
      .where(eq(recoveryCodes.userId, params.userId))
      .for('update');

    await tx
      .update(recoveryCodes)
      .set({ revokedAt: serverNow })
      .where(
        and(
          eq(recoveryCodes.userId, params.userId),
          isNull(recoveryCodes.usedAt),
          isNull(recoveryCodes.revokedAt)
        )
      );

    await tx.insert(recoveryCodes).values({
      id: crypto.randomUUID(),
      userId: params.userId,
      codeHash,
      failedAttempts: 0,
      maxAttempts: 5,
    });
  });

  return {
    success: true,
    recoveryCode: rawRecoveryCode,
  };
}

/**
 * Retrieve non-sensitive status metadata for an authenticated student's recovery code.
 */
export async function getOwnRecoveryCodeStatus(userId: string): Promise<{
  hasActiveCode: boolean;
  lastCreatedAt: string | null;
  lastUsedAt: string | null;
}> {
  const rows = await mysqlDb
    .select({
      createdAt: recoveryCodes.createdAt,
      usedAt: recoveryCodes.usedAt,
      revokedAt: recoveryCodes.revokedAt,
    })
    .from(recoveryCodes)
    .where(eq(recoveryCodes.userId, userId))
    .orderBy(desc(recoveryCodes.createdAt))
    .limit(5);

  const active = rows.find((r) => !r.usedAt && !r.revokedAt);
  const latestUsed = rows.find((r) => Boolean(r.usedAt));
  const toIso = (v: Date | string | null | undefined) =>
    v ? (v instanceof Date ? v.toISOString() : String(v)) : null;

  return {
    hasActiveCode: Boolean(active),
    lastCreatedAt: toIso(active?.createdAt ?? rows[0]?.createdAt ?? null),
    lastUsedAt: toIso(latestUsed?.usedAt ?? null),
  };
}
