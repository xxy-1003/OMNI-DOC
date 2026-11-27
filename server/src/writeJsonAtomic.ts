import { randomUUID } from "node:crypto";
import { open, rename, unlink } from "node:fs/promises";
import path from "node:path";

/**
 * Write JSON so that readers never see a partially written file.
 *
 * The data is written to a temporary file in the same directory, flushed to
 * disk, and then renamed over the target. A rename within one directory
 * replaces the target in a single step, so a concurrent reader sees either the
 * previous complete file or the new complete file — never an empty or
 * truncated one (the cause of "Unexpected end of JSON input" when the
 * document list was read during a save).
 *
 * - If writing or renaming fails, the previous file is left untouched and the
 *   temporary file is removed; the error is re-thrown.
 * - Temporary files are named `.<name>.<uuid>.tmp`, so they never end in
 *   `.json` and are ignored by the document list.
 * - Windows: Node implements rename with MoveFileExW(MOVEFILE_REPLACE_EXISTING),
 *   which replaces an existing file. Antivirus or indexing tools can hold a
 *   file briefly, causing EPERM / EACCES / EBUSY, so the rename is retried for
 *   up to about a second on Windows (the approach used by graceful-fs).
 *
 * This only prevents partial-file reads. It does not resolve concurrent
 * writers: if two saves race, the last rename wins.
 */

export type AtomicWriteDeps = {
  open: typeof open;
  rename: typeof rename;
  unlink: typeof unlink;
  platform: NodeJS.Platform;
  sleep: (ms: number) => Promise<void>;
};

const defaultDeps: AtomicWriteDeps = {
  open,
  rename,
  unlink,
  platform: process.platform,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

const RETRYABLE_RENAME_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const RENAME_RETRY_DELAYS_MS = [10, 20, 40, 80, 160, 320, 400]; // ≈ 1 s total

export function temporaryPathFor(filePath: string): string {
  return path.join(path.dirname(filePath), `.${path.basename(filePath)}.${randomUUID()}.tmp`);
}

async function renameWithRetry(from: string, to: string, deps: AtomicWriteDeps): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await deps.rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const retryable = deps.platform === "win32" && code !== undefined && RETRYABLE_RENAME_CODES.has(code);
      if (!retryable || attempt >= RENAME_RETRY_DELAYS_MS.length) throw error;
      await deps.sleep(RENAME_RETRY_DELAYS_MS[attempt]);
    }
  }
}

/**
 * Same guarantees as writeJsonAtomic, for content that is already serialised.
 * A string is written as UTF-8; bytes are written exactly as given (used to
 * restore a snapshot byte for byte).
 */
export async function writeFileAtomic(
  filePath: string,
  content: string | Uint8Array,
  deps: AtomicWriteDeps = defaultDeps
): Promise<void> {
  const tempPath = temporaryPathFor(filePath);
  let handle: Awaited<ReturnType<typeof open>> | undefined;

  try {
    handle = await deps.open(tempPath, "wx"); // fail rather than reuse an existing file
    if (typeof content === "string") await handle.writeFile(content, "utf-8");
    else await handle.writeFile(content);
    await handle.sync(); // data on disk before it becomes visible under the real name
    await handle.close();
    handle = undefined;
    await renameWithRetry(tempPath, filePath, deps);
  } catch (error) {
    if (handle) await handle.close().catch(() => {});
    await deps.unlink(tempPath).catch(() => {}); // may not exist if open failed
    throw error;
  }
}

export async function writeJsonAtomic(
  filePath: string,
  data: unknown,
  deps: AtomicWriteDeps = defaultDeps
): Promise<void> {
  // Serialise first: if this throws, nothing has been touched.
  const json = JSON.stringify(data, null, 2);
  await writeFileAtomic(filePath, json, deps);
}
