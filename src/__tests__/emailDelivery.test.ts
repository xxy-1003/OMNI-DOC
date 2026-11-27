/**
 * T13.18: email delivery. Mock transports and temporary directories only. No network, no real SMTP.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { resolveHostedConfig, type HostedConfig } from "../../server/src/hostedConfig";
import { EmailError, type EmailMessage } from "../../server/src/email/sender";
import { FileOutboxSender, readOutbox } from "../../server/src/email/fileOutbox";
import {
  createSmtpTransportOptions,
  SmtpEmailSender,
  type MailTransport,
} from "../../server/src/email/smtpSender";
import { createEmailSender } from "../../server/src/email/factory";
import { sendNoThrow } from "../../server/src/email/sendNoThrow";
import {
  accountDeletedEmail,
  escapeHtml,
  passwordChangedEmail,
  passwordResetEmail,
  SUBJECTS,
  verificationEmail,
} from "../../server/src/email/templates";
import { PROTECTED_DATA_DIR } from "./setup/protectedPaths";

let tmp: string;
let fakeProtected: string;

const SMTP_PASSWORD = "smtp-password-VALUE-xyz";
const TOKEN = "tok_ABC123-def456";
const RECIPIENT = "alice.private@example.org";

beforeAll(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "omni-email-test-"));
  fakeProtected = path.join(tmp, "repo", "server", "data");
  mkdirSync(fakeProtected, { recursive: true });
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

const hostedEnv = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  OMNI_MODE: "hosted",
  OMNI_DATA_DIR: path.join(tmp, "hosted-root"),
  OMNI_AUTH_SECRET: "s3cr3t-value-0123456789-abcdefghijklmnop",
  PUBLIC_BASE_URL: "https://notes.example.org",
  OMNI_ALLOWED_ORIGINS: "https://notes.example.org",
  OMNI_EMAIL_PROVIDER: "smtp",
  OMNI_EMAIL_FROM: "no-reply@example.org",
  OMNI_SMTP_HOST: "smtp.example.org",
  OMNI_SMTP_USER: "mailer-user",
  OMNI_SMTP_PASSWORD: SMTP_PASSWORD,
  AI_DAILY_BUDGET_USD: "5",
  ...extra,
});
const hosted = (extra: NodeJS.ProcessEnv = {}) =>
  resolveHostedConfig(hostedEnv(extra), { cwd: tmp, protectedDirs: [fakeProtected] }) as HostedConfig;

const message = (over: Partial<EmailMessage> = {}): EmailMessage => ({
  to: RECIPIENT,
  subject: SUBJECTS.verification,
  text: `link with ${TOKEN}`,
  html: "<p>x</p>",
  tag: "verification",
  ...over,
});

describe("FileOutboxSender", () => {
  it("writes one JSON file per email and reads them back in order", async () => {
    const dir = path.join(tmp, "outbox-a");
    const sender = new FileOutboxSender({ dir, config: { mode: "local" }, protectedDirs: [fakeProtected] });
    const a = await sender.send(message({ tag: "one" }));
    const b = await sender.send(message({ tag: "two" }));
    expect(a.id).not.toBe(b.id);
    expect(readdirSync(dir)).toHaveLength(2);
    const box = await readOutbox(dir);
    expect(box.map((m) => m.tag)).toEqual(["one", "two"]);
    expect(box[0].to).toBe(RECIPIENT);
    expect(box[0].text).toContain(TOKEN);
  });

  it("returns an empty list for a missing directory", async () => {
    expect(await readOutbox(path.join(tmp, "nope"))).toEqual([]);
  });

  it("uses a directory under os.tmpdir() by default", () => {
    const sender = new FileOutboxSender({ config: { mode: "local" }, protectedDirs: [fakeProtected] });
    expect(sender.dir.startsWith(path.resolve(tmpdir()))).toBe(true);
  });

  it("refuses a directory inside the protected data directory", () => {
    for (const dir of [fakeProtected, path.join(fakeProtected, "outbox")]) {
      expect(() => new FileOutboxSender({ dir, config: { mode: "local" }, protectedDirs: [fakeProtected] })).toThrow(
        EmailError
      );
    }
    expect(readdirSync(fakeProtected)).toEqual([]);
  });

  it("refuses the real <repo>/server/data by default, without touching it", () => {
    const dir = path.join(PROTECTED_DATA_DIR, "outbox");
    let caught: unknown;
    try {
      new FileOutboxSender({ dir, config: { mode: "local" } });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(EmailError);
    expect((caught as Error).message).not.toContain("server");
  });

  it("refuses to be constructed in hosted mode", () => {
    expect(() => new FileOutboxSender({ dir: path.join(tmp, "o"), config: hosted() })).toThrow(EmailError);
  });

  it("rejects header injection in recipient and subject", async () => {
    const sender = new FileOutboxSender({ dir: path.join(tmp, "outbox-b"), config: { mode: "local" }, protectedDirs: [fakeProtected] });
    await expect(sender.send(message({ to: "a@b.org\r\nBcc: x@y.org" }))).rejects.toMatchObject({ code: "invalid" });
    await expect(sender.send(message({ subject: "hi\nBcc: x" }))).rejects.toMatchObject({ code: "invalid" });
  });
});

describe("SmtpEmailSender", () => {
  it("sends through the injected transport", async () => {
    const sendMail = vi.fn().mockResolvedValue({ messageId: "<m1@example.org>" });
    const sender = new SmtpEmailSender({ from: "no-reply@example.org", transport: { sendMail } });
    expect(await sender.send(message())).toEqual({ id: "<m1@example.org>" });
    expect(sendMail).toHaveBeenCalledWith({
      from: "no-reply@example.org",
      to: RECIPIENT,
      subject: SUBJECTS.verification,
      text: `link with ${TOKEN}`,
      html: "<p>x</p>",
    });
  });

  it("requires TLS with timeouts and reads credentials by name", () => {
    const o = createSmtpTransportOptions(hostedEnv());
    expect(o).toMatchObject({ host: "smtp.example.org", port: 587, secure: false, requireTLS: true });
    expect(o.tls).toEqual({ minVersion: "TLSv1.2", rejectUnauthorized: true });
    expect(o.auth).toEqual({ user: "mailer-user", pass: SMTP_PASSWORD });
    expect(o.connectionTimeout).toBeGreaterThan(0);
    expect(o.greetingTimeout).toBeGreaterThan(0);
    expect(o.socketTimeout).toBeGreaterThan(0);
    expect(createSmtpTransportOptions(hostedEnv({ OMNI_SMTP_PORT: "465" }))).toMatchObject({ secure: true, requireTLS: false });
  });

  it("gives a generic config error without leaking values", () => {
    try {
      createSmtpTransportOptions(hostedEnv({ OMNI_SMTP_HOST: "" }));
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(EmailError);
      expect((error as Error).message).not.toContain(SMTP_PASSWORD);
      expect((error as Error).message).not.toContain("mailer-user");
    }
  });

  it("hides recipient, token and credentials when the transport fails", async () => {
    const leaky = `550 rejected ${RECIPIENT} body ${TOKEN} password=${SMTP_PASSWORD}`;
    const transport: MailTransport = { sendMail: vi.fn().mockRejectedValue(new Error(leaky)) };
    const sender = new SmtpEmailSender({ from: "no-reply@example.org", transport });
    const error = await sender.send(message()).catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(EmailError);
    expect((error as EmailError).code).toBe("transport");
    const shown = `${(error as Error).name} ${(error as Error).message} ${JSON.stringify(error)} ${(error as Error).cause ?? ""}`;
    for (const secret of [RECIPIENT, TOKEN, SMTP_PASSWORD, "550"]) expect(shown).not.toContain(secret);
  });

  it("times out", async () => {
    const transport: MailTransport = { sendMail: () => new Promise(() => undefined) };
    const sender = new SmtpEmailSender({ from: "no-reply@example.org", transport, sendTimeoutMs: 20 });
    await expect(sender.send(message())).rejects.toMatchObject({ code: "timeout" });
  });
});

describe("createEmailSender", () => {
  it("picks the file outbox for local mode", () => {
    const sender = createEmailSender({ mode: "local" }, {}, { outboxDir: path.join(tmp, "f1"), protectedDirs: [fakeProtected] });
    expect(sender).toBeInstanceOf(FileOutboxSender);
  });

  it("honours OMNI_EMAIL_OUTBOX_DIR in local mode", () => {
    const dir = path.join(tmp, "f2");
    const sender = createEmailSender({ mode: "local" }, { OMNI_EMAIL_OUTBOX_DIR: dir }, { protectedDirs: [fakeProtected] });
    expect((sender as FileOutboxSender).dir).toBe(path.resolve(dir));
  });

  it("picks SMTP for hosted mode with no network at construction", () => {
    const sender = createEmailSender(hosted(), hostedEnv());
    expect(sender).toBeInstanceOf(SmtpEmailSender);
    expect(sender).not.toBeInstanceOf(FileOutboxSender);
  });

  it("refuses the api provider until a vendor is chosen", () => {
    const cfg = hosted({ OMNI_EMAIL_PROVIDER: "api", OMNI_EMAIL_API_KEY: "api-key-VALUE-abc" });
    let caught: Error | undefined;
    try {
      createEmailSender(cfg, hostedEnv({ OMNI_EMAIL_PROVIDER: "api", OMNI_EMAIL_API_KEY: "api-key-VALUE-abc" }));
    } catch (error) {
      caught = error as Error;
    }
    expect(caught).toBeInstanceOf(EmailError);
    expect(caught?.message).toMatch(/not implemented yet.*smtp/i);
    expect(caught?.message).not.toContain("api-key-VALUE-abc");
  });

  it("refuses the file outbox in hosted mode (also directly)", () => {
    expect(() => new FileOutboxSender({ config: hosted() })).toThrow(EmailError);
  });
});

describe("sendNoThrow", () => {
  it("returns true on success and logs only tag and outcome", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const ok = await sendNoThrow({ send: async () => ({}) }, message());
    expect(ok).toBe(true);
    const line = String(log.mock.calls[0][0]);
    expect(line).toContain("verification");
    for (const secret of [RECIPIENT, TOKEN]) expect(line).not.toContain(secret);
  });

  it("returns false on failure, never throws, and logs no address, token or credential", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const sender = {
      send: async () => {
        throw new Error(`boom ${RECIPIENT} ${TOKEN} ${SMTP_PASSWORD}`);
      },
    };
    expect(await sendNoThrow(sender, message())).toBe(false);
    const line = String(err.mock.calls[0][0]);
    for (const secret of [RECIPIENT, TOKEN, SMTP_PASSWORD, "boom"]) expect(line).not.toContain(secret);
  });
});

describe("templates", () => {
  const input = { publicBaseUrl: "https://notes.example.org", token: TOKEN, expiryHours: 24 };

  it("verification and reset contain the link and the expiry", () => {
    const v = verificationEmail(input);
    expect(v.text).toContain(`https://notes.example.org/verify-email?token=${TOKEN}`);
    expect(v.text).toContain("24 hours");
    expect(v.html).toContain(`https://notes.example.org/verify-email?token=${TOKEN}`);
    const r = passwordResetEmail({ ...input, expiryHours: 1 });
    expect(r.text).toContain("https://notes.example.org/reset-password?token=");
    expect(r.text).toContain("1 hour ");
  });

  it("keeps a base path, encodes the token and escapes HTML in dynamic values", () => {
    const evil = `a"><script>alert(1)</script>&b`;
    const v = verificationEmail({ publicBaseUrl: "https://notes.example.org/app/", token: evil, expiryHours: 2 });
    expect(v.text).toContain("https://notes.example.org/app/verify-email?token=");
    expect(v.text).not.toContain("<script>");
    expect(v.html).not.toContain("<script>");
    expect(v.html).not.toContain(`"><`);
    expect(v.html).toContain("%3Cscript%3E");
    expect(escapeHtml(`<a href="x">&'`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&#39;");
  });

  it("escapes a hostile base URL attribute value", () => {
    const v = passwordChangedEmail({ publicBaseUrl: "https://notes.example.org/a'b" });
    expect(v.html).not.toContain("a'b");
  });

  it("uses fixed subjects with no user input and no tracking pixels", () => {
    const all = [
      verificationEmail({ ...input, token: "USERTEXT" }),
      passwordResetEmail({ ...input, token: "USERTEXT" }),
      passwordChangedEmail({ publicBaseUrl: input.publicBaseUrl }),
      accountDeletedEmail(),
    ];
    expect(all.map((e) => e.subject)).toEqual(Object.values(SUBJECTS));
    for (const e of all) {
      expect(e.subject).not.toContain("USERTEXT");
      expect(e.html).not.toMatch(/<img|<iframe|<script|url\(/i);
    }
  });

  it("refuses non-https base URLs unless localhost is explicitly allowed", () => {
    expect(() => verificationEmail({ ...input, publicBaseUrl: "http://notes.example.org" })).toThrow(EmailError);
    expect(() => verificationEmail({ ...input, publicBaseUrl: "http://localhost:5173" })).toThrow(EmailError);
    expect(verificationEmail({ ...input, publicBaseUrl: "http://localhost:5173", allowInsecureLocalhost: true }).text).toContain(
      "http://localhost:5173/verify-email?token="
    );
  });
});
