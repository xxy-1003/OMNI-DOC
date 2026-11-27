/**
 * FileOutboxSender: sandbox and tests only. Writes one JSON file per email and never sends.
 * Refused when the runtime config is hosted, and refused for any directory inside the protected
 * data directories (default <repo>/server/data).
 */
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { assertNotProtected, defaultProtectedDirs } from "../config";
import type { OmniRuntimeConfig } from "../hostedConfig";
import { assertMessage, EmailError, type EmailMessage, type EmailSender } from "./sender";

export type OutboxRecord = EmailMessage & { id: string; createdAt: string };

export type FileOutboxOptions = {
  /** Directory for the JSON files. Default: <os.tmpdir()>/omni-email-outbox. */
  dir?: string;
  /** Runtime config. Hosted mode refuses construction. */
  config: OmniRuntimeConfig;
  /** Directories that must never be used. Defaults to the sandbox guard's list. */
  protectedDirs?: string[];
};

export const DEFAULT_OUTBOX_DIR = (): string => path.join(os.tmpdir(), "omni-email-outbox");

let counter = 0;

export class FileOutboxSender implements EmailSender {
  readonly dir: string;

  constructor(options: FileOutboxOptions) {
    if (options.config.mode === "hosted") throw new EmailError("refused");
    const dir = path.resolve(options.dir ?? DEFAULT_OUTBOX_DIR());
    try {
      assertNotProtected([dir], options.protectedDirs ?? defaultProtectedDirs());
    } catch {
      // The guard's message contains the path. Report only the fixed text.
      throw new EmailError("refused");
    }
    this.dir = dir;
  }

  async send(message: EmailMessage): Promise<{ id?: string }> {
    assertMessage(message);
    const id = randomUUID();
    const record: OutboxRecord = { ...message, id, createdAt: new Date().toISOString() };
    try {
      mkdirSync(this.dir, { recursive: true });
      counter += 1;
      const name = `${String(Date.now()).padStart(15, "0")}-${String(counter).padStart(6, "0")}-${id}.json`;
      await writeFile(path.join(this.dir, name), JSON.stringify(record, null, 2), { encoding: "utf8", flag: "wx" });
    } catch {
      throw new EmailError("transport");
    }
    return { id };
  }
}

/** Test helper: reads every outbox message in the order it was written. */
export async function readOutbox(dir: string): Promise<OutboxRecord[]> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith(".json")).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const out: OutboxRecord[] = [];
  for (const name of names) out.push(JSON.parse(await readFile(path.join(dir, name), "utf8")) as OutboxRecord);
  return out;
}
