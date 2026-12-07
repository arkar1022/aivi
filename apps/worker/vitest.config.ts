import { defineConfig } from "vitest/config";

/**
 * M8 hardening Task 5 Part 3. Confirmed root cause (not the earlier M6/M7
 * "JobEvent-before-Job delete-order in exactly 3 files" theory, which the
 * Lead directly disproved by forcing sequential file execution and seeing
 * every test in both `@storyreel/worker` and `@storyreel/web` pass, every
 * time): this suite's many test files share one dev Postgres instance with
 * no per-file isolation (seeded rows, `afterAll` cleanup by id), so
 * vitest's default cross-file parallelism races multiple files' setup/
 * cleanup against each other on the same tables.
 *
 * `fileParallelism: false` (confirmed against the installed vitest@2.1.9's
 * own type definitions, node_modules/.pnpm/vitest@2.1.9.../dist/chunks/
 * reporters.*.d.ts -- "Should all test files run in parallel ... Setting
 * this to false will override maxWorkers and minWorkers options to 1") is
 * the current, documented option for this exact need in this installed
 * version: every file in this package's suite now runs sequentially against
 * the shared DB, eliminating the cross-file race, while each file's own
 * tests still run in whatever order vitest normally uses within that file.
 * (Older vitest's `threads`/`singleThread` and some versions' `pool: "forks"`
 * + `poolOptions.forks.singleFork` are alternate spellings of the same idea
 * in other vitest versions -- not used here since `fileParallelism` is this
 * version's own supported, documented option and needs no `pool` override.)
 */
export default defineConfig({
  test: {
    fileParallelism: false,
  },
});
