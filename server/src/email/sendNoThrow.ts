/**
 * sendNoThrow: sends and never throws, so a caller's response cannot reveal whether an address
 * exists or whether delivery failed. Logs one coarse event through the redactor: tag, outcome and
 * error code. Never the address, subject, body or token.
 */
import { logEvent } from "../http/logging";
import { EmailError, type EmailMessage, type EmailSender } from "./sender";

export async function sendNoThrow(sender: EmailSender, message: EmailMessage): Promise<boolean> {
  try {
    await sender.send(message);
    logEvent("email.send", { tag: message.tag, outcome: "sent" });
    return true;
  } catch (error) {
    const code = error instanceof EmailError ? error.code : "transport";
    logEvent("email.send", { tag: message.tag, outcome: "failed", code }, "error");
    return false;
  }
}
