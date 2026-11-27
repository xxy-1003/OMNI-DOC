/**
 * Email templates (design 16.3.4). Plain text first, minimal HTML. Links are built only from
 * PUBLIC_BASE_URL (https; http only for localhost when explicitly allowed), never from a request.
 * Subjects are fixed strings. Every dynamic value is HTML-escaped in the HTML part. No images,
 * no tracking pixels.
 */
import { EmailError } from "./sender";

export type RenderedEmail = { subject: string; text: string; html: string };

export type TokenEmailInput = {
  publicBaseUrl: string;
  token: string;
  expiryHours: number;
  allowInsecureLocalhost?: boolean;
};

export type NoticeEmailInput = {
  publicBaseUrl: string;
  allowInsecureLocalhost?: boolean;
};

export const SUBJECTS = {
  verification: "Confirm your Omni-Doc email address",
  passwordReset: "Reset your Omni-Doc password",
  passwordChanged: "Your Omni-Doc password was changed",
  accountDeleted: "Your Omni-Doc account was deleted",
} as const;

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function baseUrl(publicBaseUrl: string, allowInsecureLocalhost: boolean | undefined): URL {
  let url: URL;
  try {
    url = new URL(publicBaseUrl);
  } catch {
    throw new EmailError("config");
  }
  const localhost = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const okProtocol = url.protocol === "https:" || (allowInsecureLocalhost === true && url.protocol === "http:" && localhost);
  if (!okProtocol || url.username !== "" || url.password !== "") throw new EmailError("config");
  return url;
}

/** Builds <base>/<path>[?token=...]. Only the base URL is trusted. */
export function buildLink(
  publicBaseUrl: string,
  pathName: string,
  token: string | undefined,
  allowInsecureLocalhost?: boolean
): string {
  const url = baseUrl(publicBaseUrl, allowInsecureLocalhost);
  url.pathname = url.pathname.replace(/\/+$/, "") + pathName;
  url.search = "";
  url.hash = "";
  if (token !== undefined) {
    if (token === "") throw new EmailError("invalid");
    url.searchParams.set("token", token);
  }
  return url.toString();
}

function hoursText(hours: number): string {
  if (!Number.isFinite(hours) || hours <= 0) throw new EmailError("invalid");
  const n = Math.round(hours);
  return n === 1 ? "1 hour" : `${n} hours`;
}

function wrapHtml(paragraphs: string[], link?: string): string {
  const body = paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("");
  const anchor = link ? `<p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>` : "";
  return `<!doctype html><html><body>${body}${anchor}</body></html>`;
}

function tokenEmail(subject: string, intro: string, outro: string, pathName: string, input: TokenEmailInput): RenderedEmail {
  const link = buildLink(input.publicBaseUrl, pathName, input.token, input.allowInsecureLocalhost);
  const expiry = `This link expires in ${hoursText(input.expiryHours)} and works once.`;
  const text = [intro, "", link, "", expiry, outro].join("\n");
  const html = wrapHtml([intro], link).replace("</body>", `${[expiry, outro].map((p) => `<p>${escapeHtml(p)}</p>`).join("")}</body>`);
  return { subject, text, html };
}

export function verificationEmail(input: TokenEmailInput): RenderedEmail {
  return tokenEmail(
    SUBJECTS.verification,
    "Confirm your email address to finish setting up your Omni-Doc account.",
    "If you did not create an account, you can ignore this email.",
    "/verify-email",
    input
  );
}

export function passwordResetEmail(input: TokenEmailInput): RenderedEmail {
  return tokenEmail(
    SUBJECTS.passwordReset,
    "We received a request to reset your Omni-Doc password.",
    "If you did not ask for this, you can ignore this email. Your password stays the same.",
    "/reset-password",
    input
  );
}

export function passwordChangedEmail(input: NoticeEmailInput): RenderedEmail {
  const link = buildLink(input.publicBaseUrl, "/forgot-password", undefined, input.allowInsecureLocalhost);
  const intro = "The password for your Omni-Doc account was just changed, and other devices were signed out.";
  const outro = "If this was not you, reset your password now:";
  return {
    subject: SUBJECTS.passwordChanged,
    text: [intro, "", outro, link].join("\n"),
    html: wrapHtml([intro, outro], link),
  };
}

export function accountDeletedEmail(): RenderedEmail {
  const intro = "Your Omni-Doc account and its documents were deleted, as you asked.";
  const outro = "If you did not do this, contact the service operator.";
  return {
    subject: SUBJECTS.accountDeleted,
    text: [intro, outro].join("\n"),
    html: wrapHtml([intro, outro]),
  };
}
