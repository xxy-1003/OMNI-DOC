/**
 * createEmailSender: FileOutbox for local, sandbox and test; SMTP for hosted.
 * The "api" provider is not implemented until the operator picks a vendor.
 */
import type { OmniRuntimeConfig } from "../hostedConfig";
import { FileOutboxSender } from "./fileOutbox";
import { EmailError, type EmailSender } from "./sender";
import { createSmtpSender } from "./smtpSender";

export type CreateEmailSenderOptions = {
  /** Outbox directory for non-hosted mode. Falls back to OMNI_EMAIL_OUTBOX_DIR, then os.tmpdir(). */
  outboxDir?: string;
  protectedDirs?: string[];
};

export function createEmailSender(
  config: OmniRuntimeConfig,
  env: NodeJS.ProcessEnv = process.env,
  options: CreateEmailSenderOptions = {}
): EmailSender {
  if (config.mode !== "hosted") {
    const dir = options.outboxDir ?? ((env.OMNI_EMAIL_OUTBOX_DIR ?? "").trim() || undefined);
    return new FileOutboxSender({ config, dir, protectedDirs: options.protectedDirs });
  }
  if (config.emailProvider === "smtp") return createSmtpSender(config, env);
  throw new EmailError("config", "Email provider 'api' is not implemented yet. Choose smtp.");
}
