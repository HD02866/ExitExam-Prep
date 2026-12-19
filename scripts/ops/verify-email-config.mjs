#!/usr/bin/env node
/**
 * Safe Email Provider Validation & Diagnostic Probe
 *
 * Reads configuration from environment / `.env.local` without printing any
 * API keys, SMTP passwords, or tokens.
 *
 * Usage:
 *   npm run email:verify
 *   npm run email:verify -- --send-to operator@example.com
 */
import fs from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import { config } from 'dotenv';

config({ path: '.env.local' });

function parseArgs(argv) {
  let sendTo = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--send-to' && argv[i + 1]) {
      sendTo = argv[i + 1].trim();
      i++;
    }
  }
  return { sendTo };
}

function normalizeProvider(raw) {
  const val = (raw || '').trim().toLowerCase();
  if (!val) return null;
  if (val === 'none' || val === 'disabled') return 'none';
  if (val === 'smtp' || val === 'resend' || val === 'webhook') return val;
  return 'none';
}

function isLoopbackHost(host) {
  const h = host.trim().toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
}

function resolveSafeConfig() {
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
  const caFile = (process.env.SMTP_CA_CERT_FILE || '').trim();

  let provider = explicitProvider ?? 'none';
  if (!explicitProvider) {
    if (resendApiKey) provider = 'resend';
    else if (webhookUrl) provider = 'webhook';
    else if (smtpHost) provider = 'smtp';
    else provider = 'none';
  }

  if (provider === 'none') {
    return {
      configured: false,
      provider: 'none',
      reason: 'EMAIL_PROVIDER is unset or "none". No transactional email provider is configured.',
    };
  }

  if (!from || !from.includes('@')) {
    return {
      configured: false,
      provider,
      reason: `A valid EMAIL_FROM sender address is required when EMAIL_PROVIDER="${provider}".`,
    };
  }

  if (provider === 'resend') {
    if (!resendApiKey) {
      return { configured: false, provider, reason: 'RESEND_API_KEY is missing.' };
    }
    return { configured: true, provider, from, resendApiKey };
  }

  if (provider === 'webhook') {
    if (!webhookUrl) {
      return { configured: false, provider, reason: 'EMAIL_API_URL is missing.' };
    }
    return { configured: true, provider, from, webhookUrl, webhookApiKey };
  }

  if (!smtpHost) {
    return { configured: false, provider: 'smtp', reason: 'SMTP_HOST is missing.' };
  }
  if ((smtpUser && !smtpPass) || (!smtpUser && smtpPass)) {
    return {
      configured: false,
      provider: 'smtp',
      reason: 'SMTP_USER and SMTP_PASS must both be provided together.',
    };
  }

  const loopback = isLoopbackHost(smtpHost);
  if (!smtpSecure && smtpRequireTlsExplicitFalse && (!loopback || smtpUser || smtpPass || process.env.NODE_ENV === 'production')) {
    return {
      configured: false,
      provider: 'smtp',
      reason: 'TLS is mandatory for remote, authenticated, and production SMTP connections.',
    };
  }

  let ca;
  if (caFile) {
    ca = fs.readFileSync(caFile, 'utf8');
  }

  return {
    configured: true,
    provider: 'smtp',
    from,
    smtp: {
      host: smtpHost,
      port: smtpPort,
      secure: smtpSecure,
      requireTls: true,
      ca,
      user: smtpUser || undefined,
      pass: smtpPass || undefined,
    },
  };
}

class SmtpProbe {
  constructor(socket) {
    this.socket = socket;
    this.buffer = '';
    this.waiters = [];
    this.attach(socket);
  }
  onData = (c) => {
    this.buffer += c.toString('utf8');
    this.drain();
  };
  onErr = (e) => this.failAll(e);
  onTimeout = () => this.failAll(new Error('SMTP connection timed out.'));
  attach(s) {
    s.setTimeout(10_000);
    s.on('data', this.onData);
    s.on('error', this.onErr);
    s.on('timeout', this.onTimeout);
  }
  detach(s) {
    s.setTimeout(0);
    s.removeListener('data', this.onData);
    s.removeListener('error', this.onErr);
    s.removeListener('timeout', this.onTimeout);
  }
  failAll(err) {
    while (this.waiters.length) this.waiters.shift().reject(err);
  }
  drain() {
    while (this.waiters.length) {
      const lines = this.buffer.split('\r\n');
      if (lines.length < 2) return;
      const done = lines.slice(0, -1);
      const collected = [];
      let found = false;
      for (let i = 0; i < done.length; i++) {
        const l = done[i];
        collected.push(l);
        if (/^\d{3} /.test(l) || /^\d{3}$/.test(l)) {
          found = true;
          this.buffer = lines.slice(i + 1).join('\r\n');
          this.waiters.shift().resolve({ code: Number.parseInt(l.slice(0, 3), 10), lines: collected });
          break;
        }
      }
      if (!found) return;
    }
  }
  read() {
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
      this.drain();
    });
  }
  async cmd(line, expected) {
    this.socket.write(`${line}\r\n`);
    const res = await this.read();
    if (!expected.includes(res.code)) {
      throw new Error(`SMTP ${res.code}: ${res.lines.join(' | ').slice(0, 180)}`);
    }
    return res;
  }
  async startTls(host, ca) {
    const raw = this.socket;
    this.detach(raw);
    const tlsSock = await new Promise((resolve, reject) => {
      const u = tls.connect(
        {
          socket: raw,
          servername: host,
          minVersion: 'TLSv1.2',
          rejectUnauthorized: true,
          ...(ca ? { ca } : {}),
        },
        () => {
          u.removeListener('error', reject);
          resolve(u);
        }
      );
      u.once('error', reject);
    });
    this.socket = tlsSock;
    this.buffer = '';
    this.attach(tlsSock);
  }
  close() {
    try {
      this.detach(this.socket);
      this.socket.destroy();
    } catch {
      // ignore
    }
  }
}

async function probeSmtp(cfg, sendTo) {
  const { smtp, from } = cfg;
  const rawSock = await new Promise((resolve, reject) => {
    const s = smtp.secure
      ? tls.connect(
          {
            host: smtp.host,
            port: smtp.port,
            servername: smtp.host,
            minVersion: 'TLSv1.2',
            rejectUnauthorized: true,
            ...(smtp.ca ? { ca: smtp.ca } : {}),
          },
          () => resolve(s)
        )
      : net.connect({ host: smtp.host, port: smtp.port }, () => resolve(s));
    s.once('error', reject);
    s.setTimeout(10_000, () => {
      s.destroy();
      reject(new Error('SMTP connect timeout.'));
    });
  });

  const probe = new SmtpProbe(rawSock);
  let tlsActive = Boolean(smtp.secure);
  try {
    const greeting = await probe.read();
    if (greeting.code !== 220) throw new Error(`Unexpected SMTP greeting ${greeting.code}`);
    let ehlo = await probe.cmd('EHLO localhost', [250]);
    if (!tlsActive) {
      if (!ehlo.lines.some((l) => /^250[- ]STARTTLS\b/i.test(l))) {
        throw new Error('SMTP server does not advertise STARTTLS; insecure relay rejected.');
      }
      await probe.cmd('STARTTLS', [220]);
      await probe.startTls(smtp.host, smtp.ca);
      tlsActive = true;
      ehlo = await probe.cmd('EHLO localhost', [250]);
    }
    if (smtp.user && smtp.pass) {
      if (!tlsActive) throw new Error('TLS not active before SMTP AUTH.');
      const token = Buffer.from(`\0${smtp.user}\0${smtp.pass}`, 'utf8').toString('base64');
      await probe.cmd(`AUTH PLAIN ${token}`, [235]);
    }
    console.log(`✅ SMTP TLS + handshake verified (${smtp.host}:${smtp.port}, secure=${smtp.secure}, authenticated=${Boolean(smtp.user)})`);

    if (sendTo) {
      const fromMatch = from.match(/<([^>]+)>/);
      const fromAddr = (fromMatch ? fromMatch[1] : from).trim();
      await probe.cmd(`MAIL FROM:<${fromAddr}>`, [250]);
      await probe.cmd(`RCPT TO:<${sendTo}>`, [250, 251]);
      await probe.cmd('DATA', [354]);
      const msg = [
        `From: ${from}`,
        `To: <${sendTo}>`,
        'Subject: ExitExam Prep — Email Delivery Configuration Test',
        `Message-ID: <${crypto.randomUUID()}@exitexam.local>`,
        'Content-Type: text/plain; charset=utf-8',
        '',
        'This confirms that ExitExam Prep SMTP TLS delivery is configured and operational.',
        '.',
      ].join('\r\n');
      await probe.cmd(msg, [250]);
      console.log(`✅ Diagnostic email accepted by SMTP server for ${sendTo}`);
    }
    await probe.cmd('QUIT', [221, 250]).catch(() => undefined);
  } finally {
    probe.close();
  }
}

async function probeResend(cfg, sendTo) {
  const res = await fetch('https://api.resend.com/domains', {
    method: 'GET',
    headers: { Authorization: `Bearer ${cfg.resendApiKey}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 200) {
    console.log('✅ Resend API reachable and full API key authenticated (HTTP 200).');
  } else if (res.status === 401) {
    const body = await res.text().catch(() => '');
    if (body.toLowerCase().includes('restricted')) {
      console.log('✅ Resend API reachable; send-only restricted API key recognized.');
    } else {
      throw new Error(`Resend API authentication rejected (HTTP 401): ${body.slice(0, 120)}`);
    }
  } else {
    throw new Error(`Unexpected Resend API status (${res.status}).`);
  }

  if (sendTo) {
    const sendRes = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: cfg.from,
        to: [sendTo],
        subject: 'ExitExam Prep — Email Delivery Configuration Test',
        text: 'This confirms that ExitExam Prep transactional email delivery via Resend is configured and operational.',
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!sendRes.ok) {
      const errBody = await sendRes.text().catch(() => '');
      throw new Error(`Resend send failed (${sendRes.status}): ${errBody.slice(0, 180)}`);
    }
    const payload = await sendRes.json().catch(() => ({}));
    console.log(`✅ Diagnostic email sent via Resend to ${sendTo} (id=${payload.id || 'ok'})`);
  }
}

const { sendTo } = parseArgs(process.argv.slice(2));
const cfg = resolveSafeConfig();

console.log('=== ExitExam Prep Email Provider Verification ===');
console.log(`Provider   : ${cfg.provider}`);
console.log(`Configured : ${cfg.configured}`);
if (cfg.from) {
  console.log(`Sender     : ${cfg.from}`);
}

if (!cfg.configured) {
  console.log(`Status     : NOT CONFIGURED — ${cfg.reason}`);
  process.exit(2);
}

try {
  if (cfg.provider === 'smtp') {
    await probeSmtp(cfg, sendTo);
  } else if (cfg.provider === 'resend') {
    await probeResend(cfg, sendTo);
  } else if (cfg.provider === 'webhook') {
    const parsed = new URL(cfg.webhookUrl);
    console.log(`✅ Webhook provider configured (${parsed.protocol}//${parsed.host}${parsed.pathname})`);
    if (sendTo) {
      const r = await fetch(cfg.webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(cfg.webhookApiKey ? { Authorization: `Bearer ${cfg.webhookApiKey}` } : {}),
        },
        body: JSON.stringify({
          from: cfg.from,
          to: sendTo,
          subject: 'ExitExam Prep — Email Delivery Configuration Test',
          text: 'Diagnostic webhook email delivery verification.',
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!r.ok) throw new Error(`Webhook returned HTTP ${r.status}`);
      console.log(`✅ Diagnostic email posted to webhook for ${sendTo}`);
    }
  }
  process.exit(0);
} catch (err) {
  console.error(`❌ Provider connection/delivery failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
