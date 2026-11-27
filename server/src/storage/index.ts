import { getDataConfig } from "../config";
import { createStorageManager, type StorageManager } from "./documentStorage";

import type { WorkspaceLimits } from "./workspaceLimits";

export * from "./documentStorage";
export * from "./workspaceLimits";

let instance: StorageManager | null = null;

/**
 * The storage manager of the process. Local and sandbox: the configured data root, owner "local".
 * Hosted: call initHostedStorage once at start-up. There is no store without an owner.
 */
export function getStorageManager(): StorageManager {
  if (!instance) {
    const config = getDataConfig();
    instance = createStorageManager({
      mode: "local",
      documentsDir: config.documentsDir,
      historyDir: config.historyDir,
    });
  }
  return instance;
}

/** Hosted: per-account folders under <hostedRoot>/workspaces. */
export function initHostedStorage(
  hostedRoot: string,
  isAccountId: (value: unknown) => boolean,
  limits?: WorkspaceLimits,
): StorageManager {
  instance = createStorageManager({ mode: "hosted", hostedRoot, isAccountId, ...(limits ? { limits } : {}) });
  return instance;
}

/** Test helper. */
export function resetStorageForTests(): void {
  instance = null;
}
