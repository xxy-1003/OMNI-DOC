/**
 * SmtpEmailSender (nodemailer). TLS is required: port 465 uses implicit TLS, any other port
 * requires STARTTLS (requireTLS) with TLS 1.2 or later. Connection, greeting, socket and overall
 * send timeouts are set. Credentials are read from the environment by variable name inside
 * createSmtpTransportOptions and are never logged or placed in an error.
 */
import nodemailer from "nodemailer";
import type { HostedConfig } from "../hostedConfig";
import { assertMessage, EmailError, type EmailMessage, type EmailSender } from "./sender";

export const SMTP_TIMEOUTS = {
  connectionMs: 10_000,
  greetingMs: 10_000,
  socketMs: 20_000,
  sendMs: 30_000,
} as const;

/** The part of a nodemailer transport that this sender uses. Injectable in tests. */
export type MailTransport = {
  sendMail(mail: {
    from: string;
    to: string;
    subject: string;
    text: string;
    html?: string;
  }): Promise<{ messageId?: string }>;
};

export type SmtpTransportOptions = {
  host: string;
  port: number;
  secure: boolean;
  requireTLS: boolean;
  tls: { minVersion: "TLSv1.2"; rejectUnauthorized: true };
  auth: { user: string; pass: string };
  connectionTimeout: number;
  greetingTimeout: number;
  socketTimeout: number;
};

const text = (value: string | undefined): string => (value ?? "").trim();

/** Builds the transport options from the environment. Throws a generic config error. */
export function createSmtpTransportOptions(env: NodeJS.ProcessEnv): SmtpTransportOptions {
  const host = text(env.OMNI_SMTP_HOST);
  const user = text(env.OMNI_SMTP_USER);
  const pass = env.OMNI_SMTP_PASSWORD ?? "";
  const portText = text(env.OMNI_SMTP_PORT);
  const port = portText === "" ? 587 : /^\d+$/.test(portText) ? Number(portText) : NaN;
  if (host === "" || user === "" || pass === "" || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new EmailError("config");
  }
  const secure = port === 465;
  return {
    host,
    port,
    secure,
    requireTLS: !secure,
    tls: { minVersion: "TLSv1.2", rejectUnauthorized: true },
    auth: { user, pass },
    connectionTimeout: SMTP_TIMEOUTS.connectionMs,
    greetingTimeout: SMTP_TIMEOUTS.greetingMs,
    socketTimeout: SMTP_TIMEOUTS.socketMs,
  };
}

export function createNodemailerTransport(env: NodeJS.ProcessEnv): MailTransport {
  return nodemailer.createTransport(createSmtpTransportOptions(env)) as unknown as MailTransport;
}

export type SmtpSenderOptions = {
  from: string;
  transport: MailTransport;
  sendTimeoutMs?: number;
};

export class SmtpEmailSender implements EmailSender {
  private readonly from: string;
  private readonly transport: MailTransport;
  private readonly sendTimeoutMs: number;

  constructor(options: SmtpSenderOptions) {
    this.from = options.from;
    this.transport = options.transport;
    this.sendTimeoutMs = options.sendTimeoutMs ?? SMTP_TIMEOUTS.sendMs;
    if (this.from.trim() === "" || /[\r\n\0]/.test(this.from)) throw new EmailError("config");
  }

  async send(message: EmailMessage): Promise<{ id?: string }> {
    assertMessage(message);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new EmailError("timeout")), this.sendTimeoutMs);
    });
    try {
      const info = await Promise.race([
        this.transport.sendMail({
          from: this.from,
          to: message.to,
          subject: message.subject,
          text: message.text,
          ...(message.html !== undefined ? { html: message.html } : {}),
        }),
        timeout,
      ]);
      return info.messageId ? { id: info.messageId } : {};
    } catch (error) {
      if (error instanceof EmailError) throw error;
      // The original error can carry the recipient or server text. It is dropped on purpose.
      throw new EmailError("transport");
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

export function createSmtpSender(config: HostedConfig, env: NodeJS.ProcessEnv): SmtpEmailSender {
  return new SmtpEmailSender({ from: config.emailFrom, transport: createNodemailerTransport(env) });
}
