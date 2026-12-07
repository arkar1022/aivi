import { defineConfig } from "vitest/config";

/**
 * M8 hardening Task 5 Part 3. Same root cause and same fix as
 * apps/worker/vitest.config.ts (see that file's own comment for the full
 * reasoning and the confirmed-correct-for-this-installed-version API
 * shape): this package's test files also share the one dev Postgres
 * instance, so cross-file parallelism races them against each other.
 */
export default defineConfig({
  test: {
    fileParallelism: false,
  },
});
