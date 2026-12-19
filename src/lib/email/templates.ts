function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildRegistrationOtpEmail(params: {
  fullName: string;
  email: string;
  otp: string;
  expiresMinutes: number;
}) {
  const safeName = escapeHtml(params.fullName || 'Student');
  const safeOtp = escapeHtml(params.otp);
  const subject = 'Exam Prep — Student Registration Verification Code';

  const text = [
    `Hello ${params.fullName || 'Student'},`,
    '',
    'Use the following 6-digit verification code to complete your Exam Prep student registration:',
    '',
    `Verification Code: ${params.otp}`,
    '',
    `This code expires in ${params.expiresMinutes} minutes and can only be used once.`,
    'If you did not request student registration, you may safely ignore this email.',
  ].join('\n');

  const html = `
    <div style="font-family: system-ui, -apple-system, sans-serif; max-width: 520px; margin: 0 auto; color: #0f172a;">
      <h2 style="margin-bottom: 8px;">Exam Prep Registration Verification</h2>
      <p style="font-size: 14px; color: #475569;">Hello ${safeName},</p>
      <p style="font-size: 14px; color: #334155;">
        Enter the verification code below to verify your email address and activate your student account:
      </p>
      <div style="margin: 20px 0; padding: 16px; background: #f1f5f9; border-radius: 10px; text-align: center;">
        <span style="font-size: 28px; font-weight: 700; letter-spacing: 6px; font-family: monospace; color: #047857;">
          ${safeOtp}
        </span>
      </div>
      <p style="font-size: 12px; color: #64748b;">
        This code expires in ${params.expiresMinutes} minutes, allows a single use, and should never be shared with anyone.
      </p>
    </div>
  `.trim();

  return { subject, text, html };
}

export function buildPasswordResetEmail(params: {
  fullName: string;
  email: string;
  resetUrl: string;
  resetToken: string;
  expiresMinutes: number;
}) {
  const safeName = escapeHtml(params.fullName || 'User');
  const safeUrl = escapeHtml(params.resetUrl);
  const safeToken = escapeHtml(params.resetToken);
  const subject = 'Exam Prep — Password Reset Request';

  const text = [
    `Hello ${params.fullName || 'User'},`,
    '',
    'We received a request to reset your Exam Prep password.',
    '',
    `Reset Link: ${params.resetUrl}`,
    `Reset Token: ${params.resetToken}`,
    '',
    `This reset link and token expire in ${params.expiresMinutes} minutes and can only be used once.`,
    'Existing sessions will be signed out when the password is changed.',
    'If you did not request a password reset, no action is needed and your password remains unchanged.',
  ].join('\n');

  const html = `
    <div style="font-family: system-ui, -apple-system, sans-serif; max-width: 520px; margin: 0 auto; color: #0f172a;">
      <h2 style="margin-bottom: 8px;">Exam Prep Password Reset</h2>
      <p style="font-size: 14px; color: #475569;">Hello ${safeName},</p>
      <p style="font-size: 14px; color: #334155;">
        A password reset was requested for your Exam Prep account. Click the link below or paste the single-use reset token on the reset page:
      </p>
      <p style="margin: 20px 0;">
        <a href="${safeUrl}" style="display: inline-block; background: #059669; color: #ffffff; text-decoration: none; font-weight: 600; padding: 10px 18px; border-radius: 8px;">
          Reset Password
        </a>
      </p>
      <div style="margin: 16px 0; padding: 12px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; font-family: monospace; font-size: 12px; word-break: break-all;">
        Token: ${safeToken}
      </div>
      <p style="font-size: 12px; color: #64748b;">
        This token expires in ${params.expiresMinutes} minutes and can only be used once. If you did not request this reset, you can ignore this message.
      </p>
    </div>
  `.trim();

  return { subject, text, html };
}

export function buildEmailVerificationOtpEmail(params: {
  fullName: string;
  email: string;
  otp: string;
  expiresMinutes: number;
}) {
  const safeName = escapeHtml(params.fullName || 'Student');
  const safeOtp = escapeHtml(params.otp);
  const subject = 'Exam Prep — Verify Your Email Address';

  const text = [
    `Hello ${params.fullName || 'Student'},`,
    '',
    'Use the following 6-digit verification code to verify your email address on Exam Prep:',
    '',
    `Verification Code: ${params.otp}`,
    '',
    `This code expires in ${params.expiresMinutes} minutes and can only be used once.`,
    'If you did not request email verification, you can safely ignore this message.',
  ].join('\n');

  const html = `
    <div style="font-family: system-ui, -apple-system, sans-serif; max-width: 520px; margin: 0 auto; color: #0f172a;">
      <h2 style="margin-bottom: 8px;">Exam Prep Email Verification</h2>
      <p style="font-size: 14px; color: #475569;">Hello ${safeName},</p>
      <p style="font-size: 14px; color: #334155;">
        Enter the verification code below in your Exam Prep profile to verify your email address:
      </p>
      <div style="margin: 20px 0; padding: 16px; background: #f1f5f9; border-radius: 10px; text-align: center;">
        <span style="font-size: 28px; font-weight: 700; letter-spacing: 6px; font-family: monospace; color: #047857;">
          ${safeOtp}
        </span>
      </div>
      <p style="font-size: 12px; color: #64748b;">
        This code expires in ${params.expiresMinutes} minutes, allows a single use, and should never be shared with anyone.
      </p>
    </div>
  `.trim();

  return { subject, text, html };
}
