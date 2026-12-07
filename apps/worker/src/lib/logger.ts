import pino, { type DestinationStream, type Logger } from "pino";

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
 *
 * `createLogger` is a minimal test-only seam (M8 Hardening fix-track-end
 * finding 4): the module-level `logger` export below calls it with pino's
 * real default destination (`stream` omitted), while `logger.test.ts` calls
 * it directly with a captured stream so its redact test exercises this same
 * factory/config -- not a hand-copied duplicate -- rather than the actual
 * exported `logger` instance (which always writes to stdout and can't be
 * redirected after construction). This does not change `logger`'s own
 * runtime behavior or any of its call sites elsewhere.
 */
export function createLogger(stream?: DestinationStream): Logger {
  return pino(
    {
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
    },
    stream,
  );
}

export const logger = createLogger();
