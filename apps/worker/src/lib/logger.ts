import pino from "pino";

/**
 * Process-level, stdout, JSON logger for worker ops tooling -- distinct from
 * `jobEvents.ts`'s `JobEvent`, a domain-level record persisted to Postgres
 * and shown in the UI. Both continue to exist side by side; this module
 * never touches `safeAppendJobEvent`/`updateJobStatus`.
 *
 * `redact` is belt-and-suspenders defense in depth against a secret
 * accidentally landing in a log call's data object -- the actual discipline
 * of never passing a secret into a log call in the first place is unchanged
 * and more important.
 */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  redact: {
    paths: [
      "apiKey",
      "*.apiKey",
      "secret",
      "*.secret",
      "secretEnc",
      "*.secretEnc",
      "token",
      "*.token",
      "password",
      "*.password",
    ],
    censor: "[Redacted]",
  },
});
