/**
 * Vitest setup file (runs before every test file).
 *
 * - Puts the process in sandbox mode with a temporary data root, so server code
 *   resolves its data directory to a throwaway location.
 * - Installs the file-system guard, so no test can read or write <repo>/server/data.
 * - After every test, fails the test if the environment was changed to point
 *   at the protected directory.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach } from "vitest";
import { resolveDataConfig } from "../../../server/src/config";
import { PROTECTED_DATA_DIR, installFsGuard } from "./protectedPaths";

installFsGuard();

const ROOT_KEY = Symbol.for("omni.sandbox.testRoot");
const holder = globalThis as unknown as Record<symbol, string | undefined>;

if (!holder[ROOT_KEY]) {
  const root = mkdtempSync(path.join(tmpdir(), "omni-test-data-"));
  holder[ROOT_KEY] = root;
  process.once("exit", () => {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      // best effort; the directory is a throwaway under the OS temp folder
    }
  });
}

process.env.OMNI_SANDBOX ??= "1";
process.env.OMNI_DATA_DIR ??= holder[ROOT_KEY];

afterEach(() => {
  // Throws (and so fails the test) if a test pointed the data root at real data.
  resolveDataConfig(process.env, { protectedDirs: [PROTECTED_DATA_DIR] });
});
