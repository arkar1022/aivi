import { defineConfig } from "vitest/config";

/**
 * M8 hardening Task 5 Part 3. Same root cause and same fix as
 * apps/worker/vitest.config.ts (see that file's own comment for the full
 * reasoning and the confirmed-correct-for-this-installed-version API
 * shape): this package's test files also share the one dev Postgres
 * instance, so cross-file parallelism races them against each other.
 */
export default defineConfig({
  // esbuild.jsx: this package's tsconfig.json sets "jsx": "preserve" (Next's
  // own compiler normally owns the JSX transform). Vitest's underlying
  // esbuild has no concept of "preserve" and falls back to the classic
  // transform, which needs a `React` identifier in scope -- failing with
  // "React is not defined" on every .tsx, including ones that never import
  // React themselves (NewProjectForm.tsx). `NewProjectForm.test.tsx` is this
  // package's first component test, so this is the first test run to ever
  // render a .tsx file under vitest; forcing the automatic runtime here
  // matches how Next.js itself compiles these files.
  esbuild: {
    jsx: "automatic",
  },
  test: {
    fileParallelism: false,
  },
});
