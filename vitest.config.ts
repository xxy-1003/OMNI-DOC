import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  test: {
    environment: "node",
    // Keeps every test away from the real stored documents (see the file).
    setupFiles: ["src/__tests__/setup/sandboxGuard.ts"],
    include: ["src/**/*.test.ts"],
    // Sequential file execution: the writeJsonAtomic race test does 200
    // real file I/O operations.  Under parallel execution the workers
    // contend for the same disk (Windows + OneDrive), causing the 5 s
    // test timeout to fire.  Running files one at a time in a single fork
    // avoids the contention and is faster overall (8 s vs 30+ s) because
    // vitest's collection phase no longer starves the tests.
    fileParallelism: false,
    pool: "forks",
    poolOptions: {
      forks: { singleFork: true },
    },
  },
  resolve: {
    alias: {
      "@shared": path.resolve(__dirname, "./shared"),
    },
  },
});
