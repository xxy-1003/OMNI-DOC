/**
 * Test-time protection for the real stored documents (<repo>/server/data).
 *
 * installFsGuard() wraps the Node file-system functions so that any attempt to
 * read, list, write, rename or delete a path inside the protected directory
 * throws BEFORE the operation reaches the file system. The check compares
 * paths only; it never touches the protected directory itself.
 */
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** <repo>/server/data, computed from this file's location (no file-system access). */
export const PROTECTED_DATA_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "server",
  "data"
);

export class ProtectedDataAccessError extends Error {
  constructor(operation: string, target: string) {
    super(
      `Test attempted "${operation}" on the protected data directory (${target}). ` +
        "Tests must use temporary directories or fixtures."
    );
    this.name = "ProtectedDataAccessError";
  }
}

const isWindows = process.platform === "win32";
const fold = (p: string) => (isWindows ? p.toLowerCase() : p);

export function isProtectedPath(candidate: string, protectedDir: string = PROTECTED_DATA_DIR): boolean {
  const c = fold(path.resolve(candidate));
  const p = fold(path.resolve(protectedDir));
  return c === p || c.startsWith(p + path.sep);
}

function asPath(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value instanceof URL) return value.protocol === "file:" ? fileURLToPath(value) : null;
  if (Buffer.isBuffer(value)) return value.toString();
  return null; // file descriptors and other values
}

type AnyFn = (...args: unknown[]) => unknown;

// Operations whose first argument is a path.
const ONE_PATH = [
  "readFile", "writeFile", "appendFile", "open", "opendir", "readdir", "mkdir", "mkdtemp",
  "rm", "rmdir", "unlink", "stat", "lstat", "access", "realpath", "readlink", "truncate",
  "chmod", "chown", "utimes", "exists", "createReadStream", "createWriteStream",
] as const;
// Operations whose first two arguments are paths.
const TWO_PATH = ["rename", "copyFile", "cp", "link", "symlink"] as const;

const MARK = Symbol.for("omni.sandbox.fsGuard");

function wrap(
  original: AnyFn,
  operation: string,
  pathArgs: number,
  protectedDir: string,
  returnsPromise: boolean
): AnyFn {
  const guarded = function guarded(this: unknown, ...args: unknown[]) {
    for (let i = 0; i < pathArgs; i++) {
      const target = asPath(args[i]);
      if (target !== null && isProtectedPath(target, protectedDir)) {
        const error = new ProtectedDataAccessError(operation, target);
        // Promise-style functions reject, like the real API; the others throw.
        if (returnsPromise) return Promise.reject(error);
        throw error;
      }
    }
    return original.apply(this, args);
  };
  // Keep properties such as realpathSync.native and promisify.custom.
  Object.assign(guarded, original);
  return guarded;
}

/** Idempotent. Guards sync, callback and promise forms of the functions above. */
export function installFsGuard(protectedDir: string = PROTECTED_DATA_DIR): void {
  const fsRecord = fs as unknown as Record<string | symbol, unknown>;
  if (fsRecord[MARK]) return;

  const promises = fs.promises as unknown as Record<string, unknown>;
  const patch = (
    owner: Record<string, unknown>,
    name: string,
    pathArgs: number,
    label: string,
    returnsPromise: boolean
  ) => {
    const original = owner[name];
    if (typeof original !== "function") return;
    owner[name] = wrap(original as AnyFn, label, pathArgs, protectedDir, returnsPromise);
  };

  for (const [names, count] of [[ONE_PATH, 1], [TWO_PATH, 2]] as const) {
    for (const name of names) {
      // Callback and sync forms throw; only fs.promises.* returns a promise.
      patch(fsRecord as Record<string, unknown>, name, count, `fs.${name}`, false);
      patch(fsRecord as Record<string, unknown>, `${name}Sync`, count, `fs.${name}Sync`, false);
      patch(promises, name, count, `fs.promises.${name}`, true);
    }
  }
  fsRecord[MARK] = true;
  // Make `import { readFile } from "node:fs/promises"` bindings see the guarded functions.
  syncBuiltinESMExports();
}
