import fs from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';

export type EmailProviderType = 'none' | 'smtp' | 'resend' | 'webhook';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface EmailSendResult {
  sent: boolean;
  configured: boolean;
  provider: EmailProviderType;
  messageId?: string;
  error?: string;
}

export interface EmailDeliveryStatus {
  configured: boolean;
  provider: EmailProviderType;
  fromAddress: string | null;
  reason?: string;
}

function normalizeProvider(raw: string | undefined): EmailProviderType | null {
  const val = (raw || '').trim().toLowerCase();
  if (!val) return null;
  if (val === 'none' || val === 'disabled') return 'none';
  if (val === 'smtp' || val === 'resend' || val === 'webhook') return val;
  return 'none';
}

export function isLoopbackSmtpHost(host: string): boolean {
  const h = host.trim().toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
}

function loadOptionalCaBundle(): string | undefined {
  const caPath = (process.env.SMTP_CA_CERT_FILE || '').trim();
  if (!caPath) return undefined;
  return fs.readFileSync(caPath, 'utf8');
}

export function resolveEmailConfig(): {
  provider: EmailProviderType;
  configured: boolean;
  from: string;
  reason?: string;
  resendApiKey?: string;
  webhookUrl?: string;
  webhookApiKey?: string;
  smtp?: {
    host: string;
    port: number;
    secure: boolean;
    requireTls: boolean;
    allowInsecureLocalTest: boolean;
    ca?: string;
    user?: string;
    pass?: string;
  };
} {
  const explicitProvider = normalizeProvider(process.env.EMAIL_PROVIDER);
  const from = (process.env.EMAIL_FROM || '').trim();
  const resendApiKey = (process.env.RESEND_API_KEY || '').trim();
  const webhookUrl = (process.env.EMAIL_API_URL || '').trim();
  const webhookApiKey = (process.env.EMAIL_API_KEY || '').trim();
  const smtpHost = (process.env.SMTP_HOST || '').trim();
  const smtpPortRaw = Number.parseInt(process.env.SMTP_PORT || '587', 10);
  const smtpPort = Number.isFinite(smtpPortRaw) && smtpPortRaw > 0 ? smtpPortRaw : 587;
  const smtpSecure = process.env.SMTP_SECURE === 'true' || smtpPort === 465;
  const smtpRequireTlsExplicitFalse = process.env.SMTP_REQUIRE_TLS === 'false';
  const smtpUser = (process.env.SMTP_USER || '').trim();
  const smtpPass = process.env.SMTP_PASS || '';
  const allowInsecureLocalTestFlag =
    process.env.SMTP_ALLOW_INSECURE_LOCAL_TEST === 'true' &&
    process.env.NODE_ENV !== 'production';

  let provider: EmailProviderType = explicitProvider ?? 'none';
  if (!explicitProvider) {
    if (resendApiKey) provider = 'resend';
    else if (webhookUrl) provider = 'webhook';
    else if (smtpHost) provider = 'smtp';
    else provider = 'none';
  }

  if (provider === 'none') {
    return {
      provider: 'none',
      configured: false,
      from,
      reason:
        'No email delivery provider is configured (set EMAIL_PROVIDER and provider credentials in environment variables).',
    };
  }

  if (!from || !from.includes('@')) {
    return {
      provider,
      configured: false,
      from,
      reason: `A valid EMAIL_FROM sender address is required when EMAIL_PROVIDER="${provider}".`,
    };
  }

  if (provider === 'resend') {
    if (!resendApiKey) {
      return {
        provider,
        configured: false,
        from,
        reason: 'RESEND_API_KEY is required when EMAIL_PROVIDER="resend".',
      };
    }
    return { provider, configured: true, from, resendApiKey };
  }

  if (provider === 'webhook') {
    if (!webhookUrl) {
      return {
        provider,
        configured: false,
        from,
        reason: 'EMAIL_API_URL is required when EMAIL_PROVIDER="webhook".',
      };
    }
    return { provider, configured: true, from, webhookUrl, webhookApiKey };
  }

  // SMTP
  if (!smtpHost) {
    return {
      provider,
      configured: false,
      from,
      reason: 'SMTP_HOST is required when EMAIL_PROVIDER="smtp".',
    };
  }
  if ((smtpUser && !smtpPass) || (!smtpUser && smtpPass)) {
    return {
      provider,
      configured: false,
      from,
      reason: 'SMTP_USER and SMTP_PASS must both be provided together when SMTP authentication is used.',
    };
  }

  const isLoopback = isLoopbackSmtpHost(smtpHost);
  const isAuthConfigured = Boolean(smtpUser || smtpPass);

  // TLS is REQUIRED by default for all SMTP connections.
  // Plaintext SMTP is strictly forbidden for remote hosts, forbidden when credentials are
  // configured, and forbidden in production; only unauthenticated non-production loopback tests
  // with explicit opt-in may run without TLS.
  let requireTls = true;
  let allowInsecureLocalTest = false;

  if (!smtpSecure && (smtpRequireTlsExplicitFalse || allowInsecureLocalTestFlag)) {
    if (!isLoopback) {
      return {
        provider,
        configured: false,
        from,
        reason: 'TLS is mandatory for remote SMTP hosts; insecure remote SMTP is rejected.',
      };
    }
    if (isAuthConfigured) {
      return {
        provider,
        configured: false,
        from,
        reason: 'SMTP authentication credentials cannot be used without active TLS encryption.',
      };
    }
    if (process.env.NODE_ENV === 'production' || !allowInsecureLocalTestFlag) {
      return {
        provider,
        configured: false,
        from,
        reason:
          'SMTP requires TLS by default (use implicit TLS port 465 / SMTP_SECURE=true or STARTTLS).',
      };
    }
    requireTls = false;
    allowInsecureLocalTest = true;
  }

  let ca: string | undefined;
  try {
    ca = loadOptionalCaBundle();
  } catch (err: unknown) {
    return {
      provider,
      configured: false,
      from,
      reason: `Unable to read SMTP_CA_CERT_FILE: ${err instanceof Error ? err.message : 'file error'}`,
    };
  }

  return {
    provider: 'smtp',
    configured: true,
    from,
    smtp: {
      host: smtpHost,
      port: smtpPort,
      secure: smtpSecure,
      requireTls,
      allowInsecureLocalTest,
      ca,
      user: smtpUser || undefined,
      pass: smtpPass || undefined,
    },
  };
}

export function isEmailDeliveryConfigured(): boolean {
  return resolveEmailConfig().configured;
}

export function getEmailDeliveryStatus(): EmailDeliveryStatus {
  const cfg = resolveEmailConfig();
  return {
    configured: cfg.configured,
    provider: cfg.provider,
    fromAddress: cfg.from || null,
    reason: cfg.reason,
  };
}

function extractEmailEnvelopeAddress(addressHeader: string): string {
  const match = addressHeader.match(/<([^>]+)>/);
  const addr = (match ? match[1] : addressHeader).trim();
  if (/[\r\n<>]/.test(addr) || !addr.includes('@')) {
    throw new Error('Invalid email address header.');
  }
  return addr;
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function dotStuffSmtpBody(body: string): string {
  return body
    .replace(/\r?\n/g, '\r\n')
    .split('\r\n')
    .map((line) => (line.startsWith('.') ? `.${line}` : line))
    .join('\r\n');
}

async function sendViaResend(
  cfg: { from: string; apiKey: string },
  message: EmailMessage
): Promise<EmailSendResult> {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: cfg.from,
      to: [message.to],
      subject: message.subject,
      text: message.text,
      html: message.html,
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    return {
      sent: false,
      configured: true,
      provider: 'resend',
      error: `Email API error (${res.status}): ${errText.slice(0, 200) || res.statusText}`,
    };
  }

  const data = (await res.json().catch(() => ({}))) as { id?: string };
  return {
    sent: true,
    configured: true,
    provider: 'resend',
    messageId: data.id,
  };
}

async function sendViaWebhook(
  cfg: { from: string; url: string; apiKey?: string },
  message: EmailMessage
): Promise<EmailSendResult> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }

  const res = await fetch(cfg.url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      from: cfg.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    return {
      sent: false,
      configured: true,
      provider: 'webhook',
      error: `Transactional email endpoint returned ${res.status}: ${errText.slice(0, 200) || res.statusText}`,
    };
  }

  const data = (await res.json().catch(() => ({}))) as { messageId?: string; id?: string };
  return {
    sent: true,
    configured: true,
    provider: 'webhook',
    messageId: data.messageId || data.id,
  };
}

class SmtpClientSocket {
  private socket: net.Socket | tls.TLSSocket;
  private buffer = '';
  private waiters: Array<{
    resolve: (res: { code: number; lines: string[] }) => void;
    reject: (err: Error) => void;
  }> = [];
  private closed = false;

  constructor(socket: net.Socket | tls.TLSSocket) {
    this.socket = socket;
    this.attachListeners(socket);
  }

  private onData = (chunk: Buffer) => {
    this.buffer += chunk.toString('utf8');
    this.drainBuffer();
  };

  private onTimeout = () => {
    this.failAll(new Error('SMTP connection timed out.'));
  };

  private onError = (err: Error) => {
    this.failAll(err);
  };

  private onClose = () => {
    this.closed = true;
    this.failAll(new Error('SMTP connection closed unexpectedly.'));
  };

  private attachListeners(sock: net.Socket | tls.TLSSocket) {
    sock.setTimeout(10_000);
    sock.on('data', this.onData);
    sock.on('timeout', this.onTimeout);
    sock.on('error', this.onError);
    sock.on('close', this.onClose);
  }

  private detachListeners(sock: net.Socket | tls.TLSSocket) {
    sock.setTimeout(0);
    sock.removeListener('data', this.onData);
    sock.removeListener('timeout', this.onTimeout);
    sock.removeListener('error', this.onError);
    sock.removeListener('close', this.onClose);
  }

  private failAll(err: Error) {
    while (this.waiters.length > 0) {
      const w = this.waiters.shift();
      w?.reject(err);
    }
  }

  private drainBuffer() {
    while (this.waiters.length > 0) {
      const lines = this.buffer.split('\r\n');
      if (lines.length < 2) return;

      const completeLines = lines.slice(0, -1);
      const collected: string[] = [];
      let foundFinal = false;

      for (let i = 0; i < completeLines.length; i++) {
        const line = completeLines[i];
        collected.push(line);
        if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) {
          foundFinal = true;
          this.buffer = lines.slice(i + 1).join('\r\n');
          const code = Number.parseInt(line.slice(0, 3), 10);
          const waiter = this.waiters.shift();
          waiter?.resolve({ code, lines: collected });
          break;
        }
      }

      if (!foundFinal) return;
    }
  }

  readResponse(): Promise<{ code: number; lines: string[] }> {
    if (this.closed) {
      return Promise.reject(new Error('SMTP socket is closed.'));
    }
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
      this.drainBuffer();
    });
  }

  async command(cmd: string, expectedCodes: number[]): Promise<{ code: number; lines: string[] }> {
    this.socket.write(`${cmd}\r\n`);
    const res = await this.readResponse();
    if (!expectedCodes.includes(res.code)) {
      throw new Error(`SMTP error (${res.code}): ${res.lines.join(' | ').slice(0, 200)}`);
    }
    return res;
  }

  async upgradeTls(host: string, ca?: string): Promise<void> {
    const rawSock = this.socket as net.Socket;
    this.detachListeners(rawSock);

    const tlsSocket = await new Promise<tls.TLSSocket>((resolve, reject) => {
      const upgraded = tls.connect(
        {
          socket: rawSock,
          servername: host,
          minVersion: 'TLSv1.2',
          rejectUnauthorized: true,
          ...(ca ? { ca } : {}),
        },
        () => {
          upgraded.removeListener('error', reject);
          resolve(upgraded);
        }
      );
      upgraded.once('error', reject);
    });

    this.socket = tlsSocket;
    this.buffer = '';
    this.attachListeners(tlsSocket);
  }

  close() {
    this.closed = true;
    try {
      this.detachListeners(this.socket);
      this.socket.destroy();
    } catch {
      // ignore close errors
    }
  }
}

async function connectSmtpSocket(cfg: {
  host: string;
  port: number;
  secure: boolean;
  ca?: string;
}): Promise<net.Socket | tls.TLSSocket> {
  return await new Promise<net.Socket | tls.TLSSocket>((resolve, reject) => {
    let settled = false;
    let sock: net.Socket | tls.TLSSocket;

    const cleanup = () => {
      sock.setTimeout(0);
      sock.removeListener('timeout', onConnectTimeout);
      sock.removeListener('error', onConnectError);
    };

    const onConnectTimeout = () => {
      if (settled) return;
      settled = true;
      cleanup();
      sock.destroy();
      reject(new Error('SMTP connect timeout.'));
    };

    const onConnectError = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      sock.destroy();
      reject(err);
    };

    const onConnected = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(sock);
    };

    sock = cfg.secure
      ? tls.connect(
          {
            host: cfg.host,
            port: cfg.port,
            servername: cfg.host,
            minVersion: 'TLSv1.2',
            rejectUnauthorized: true,
            ...(cfg.ca ? { ca: cfg.ca } : {}),
          },
          onConnected
        )
      : net.connect({ host: cfg.host, port: cfg.port }, onConnected);

    sock.once('error', onConnectError);
    sock.setTimeout(10_000, onConnectTimeout);
  });
}

async function sendViaSmtp(
  cfg: {
    from: string;
    host: string;
    port: number;
    secure: boolean;
    requireTls: boolean;
    allowInsecureLocalTest: boolean;
    ca?: string;
    user?: string;
    pass?: string;
  },
  message: EmailMessage
): Promise<EmailSendResult> {
  const isLoopback = isLoopbackSmtpHost(cfg.host);
  const mustUseTls = cfg.secure || cfg.requireTls || !isLoopback || Boolean(cfg.user || cfg.pass);

  if (!mustUseTls && (!cfg.allowInsecureLocalTest || process.env.NODE_ENV === 'production')) {
    return {
      sent: false,
      configured: true,
      provider: 'smtp',
      error: 'Insecure SMTP transport is only permitted in non-production loopback tests.',
    };
  }

  const fromAddr = extractEmailEnvelopeAddress(cfg.from);
  const toAddr = extractEmailEnvelopeAddress(message.to);
  const rawSocket = await connectSmtpSocket(cfg);
  const smtp = new SmtpClientSocket(rawSocket);

  let tlsActive = Boolean(cfg.secure);

  try {
    const greeting = await smtp.readResponse();
    if (greeting.code !== 220) {
      throw new Error(`Unexpected SMTP greeting (${greeting.code})`);
    }

    const ehloHost = 'localhost';
    let ehlo = await smtp.command(`EHLO ${ehloHost}`, [250]);

    if (!tlsActive && mustUseTls) {
      const supportsStartTls = ehlo.lines.some((l) => /^250[- ]STARTTLS\b/i.test(l));
      if (!supportsStartTls) {
        throw new Error(
          'SMTP server does not advertise required STARTTLS; terminating without sending credentials or message.'
        );
      }
      await smtp.command('STARTTLS', [220]);
      await smtp.upgradeTls(cfg.host, cfg.ca);
      tlsActive = true;
      ehlo = await smtp.command(`EHLO ${ehloHost}`, [250]);
    }

    if (cfg.user && cfg.pass) {
      if (!tlsActive) {
        throw new Error(
          'Refusing to transmit SMTP AUTH credentials over an unencrypted connection.'
        );
      }
      const authCaps = ehlo.lines.join(' ');
      if (/AUTH[^\r\n]*PLAIN/i.test(authCaps)) {
        const token = Buffer.from(`\0${cfg.user}\0${cfg.pass}`, 'utf8').toString('base64');
        await smtp.command(`AUTH PLAIN ${token}`, [235]);
      } else {
        await smtp.command('AUTH LOGIN', [334]);
        await smtp.command(Buffer.from(cfg.user, 'utf8').toString('base64'), [334]);
        await smtp.command(Buffer.from(cfg.pass, 'utf8').toString('base64'), [235]);
      }
    }

    await smtp.command(`MAIL FROM:<${fromAddr}>`, [250]);
    await smtp.command(`RCPT TO:<${toAddr}>`, [250, 251]);
    await smtp.command('DATA', [354]);

    const boundary = `----=_Part_${crypto.randomUUID().replace(/-/g, '')}`;
    const messageId = `<${crypto.randomUUID()}@exitexam.local>`;
    const rawHeaders = [
      `From: ${sanitizeHeaderValue(cfg.from)}`,
      `To: <${toAddr}>`,
      `Subject: ${sanitizeHeaderValue(message.subject)}`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: ${messageId}`,
      'MIME-Version: 1.0',
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
    ].join('\r\n');

    const mimeBody = [
      `--${boundary}`,
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      message.text,
      `--${boundary}`,
      'Content-Type: text/html; charset=utf-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      message.html,
      `--${boundary}--`,
    ].join('\r\n');

    const dataRes = await smtp.command(
      `${rawHeaders}\r\n\r\n${dotStuffSmtpBody(mimeBody)}\r\n.`,
      [250]
    );
    await smtp.command('QUIT', [221, 250]).catch(() => undefined);

    return {
      sent: true,
      configured: true,
      provider: 'smtp',
      messageId: dataRes.lines[0] || messageId,
    };
  } catch (err: unknown) {
    return {
      sent: false,
      configured: true,
      provider: 'smtp',
      error: err instanceof Error ? err.message : 'SMTP delivery failed.',
    };
  } finally {
    smtp.close();
  }
}

/**
 * Provider-independent transactional email delivery.
 * Enforces TLS by default on SMTP connections and never fabricates delivery when unconfigured.
 */
export async function sendTransactionalEmail(message: EmailMessage): Promise<EmailSendResult> {
  const cfg = resolveEmailConfig();

  if (!cfg.configured) {
    return {
      sent: false,
      configured: false,
      provider: cfg.provider,
      error: cfg.reason || 'Email delivery provider is not configured.',
    };
  }

  try {
    if (cfg.provider === 'resend' && cfg.resendApiKey) {
      return await sendViaResend({ from: cfg.from, apiKey: cfg.resendApiKey }, message);
    }

    if (cfg.provider === 'webhook' && cfg.webhookUrl) {
      return await sendViaWebhook(
        { from: cfg.from, url: cfg.webhookUrl, apiKey: cfg.webhookApiKey },
        message
      );
    }

    if (cfg.provider === 'smtp' && cfg.smtp) {
      return await sendViaSmtp({ from: cfg.from, ...cfg.smtp }, message);
    }
  } catch (err: unknown) {
    return {
      sent: false,
      configured: true,
      provider: cfg.provider,
      error: err instanceof Error ? err.message : 'Transactional email delivery failed.',
    };
  }

  return {
    sent: false,
    configured: false,
    provider: cfg.provider,
    error: 'Email delivery provider configuration is incomplete.',
  };
}
