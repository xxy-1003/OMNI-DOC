/**
 * Email delivery contract (design 16.3.4).
 *
 * Errors carry a fixed message and a coarse code. They never include the message body, a token,
 * a recipient, a credential or a path, so they are safe to log and to show in a report.
 */

export type EmailMessage = {
  to: string;
  /** Generic subject line. Never user-supplied text. */
  subject: string;
  text: string;
  html?: string;
  /** Coarse message kind, for example "verification". Safe to log. */
  tag: string;
};

export interface EmailSender {
  send(message: EmailMessage): Promise<{ id?: string }>;
}

export type EmailErrorCode = "config" | "refused" | "invalid" | "timeout" | "transport";

const MESSAGES: Record<EmailErrorCode, string> = {
  config: "Email delivery is not configured correctly.",
  refused: "This email sender is not allowed in this mode or location.",
  invalid: "The email message was rejected before sending.",
  timeout: "Sending the email timed out.",
  transport: "Sending the email failed.",
};

export class EmailError extends Error {
  readonly code: EmailErrorCode;
  constructor(code: EmailErrorCode, message?: string) {
    super(message ?? MESSAGES[code]);
    this.name = "EmailError";
    this.code = code;
  }
}

/** Header-injection guard: no line breaks or NUL in address or subject. */
export function assertSingleLine(value: string): void {
  if (/[\r\n\0]/.test(value)) throw new EmailError("invalid");
}

export function assertMessage(message: EmailMessage): void {
  if (!message.to || !message.subject || !message.text || !message.tag) throw new EmailError("invalid");
  assertSingleLine(message.to);
  assertSingleLine(message.subject);
  assertSingleLine(message.tag);
}
