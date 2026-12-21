import { ProviderError } from "../providers/ProviderError";

export type RunWithProvidersJobKind = "llm" | "image" | "video" | "tts" | "render";

/** Default maxAttempts per jobKind, ARCHITECTURE.md §8.2. */
const DEFAULT_MAX_ATTEMPTS: Record<RunWithProvidersJobKind, number> = {
  llm: 3,
  image: 4,
  video: 4,
  tts: 4,
  render: 2,
};

/** Backoff base seconds per jobKind: base 5s, video 20s (§8.2). */
const DEFAULT_BASE_BACKOFF_SEC: Record<RunWithProvidersJobKind, number> = {
  llm: 5,
  image: 5,
  video: 20,
  tts: 5,
  render: 5,
};

/** Codes retried on the same provider with backoff, falling back to the next provider after maxAttempts. */
const BACKOFF_RETRY_CODES = new Set<ProviderError["code"]>(["RATE_LIMITED", "PROVIDER_UNAVAILABLE"]);

/** Codes that move to the next provider/credential immediately, no retry on the same one. */
const IMMEDIATE_FALLBACK_CODES = new Set<ProviderError["code"]>([
  "QUOTA_EXHAUSTED",
  "AUTH_INVALID",
  "CONTRACT_CHANGED",
  "CREDENTIAL_UNAVAILABLE",
]);

/** Codes that stop the job outright: no retry, no fallback (§8.2 Retry? = No, and no "other cred" note). */
const TERMINAL_CODES = new Set<ProviderError["code"]>(["SAFETY_BLOCKED", "BAD_INPUT", "CANCELLED", "BUDGET_EXCEEDED"]);

export interface RunWithProvidersOpts<P, R> {
  jobKind: RunWithProvidersJobKind;
  /** Providers in priority order; runWithProviders advances through them on fallback-eligible errors. */
  providers: P[];
  call: (provider: P, attempt: number) => Promise<R>;
  /** Override for tests; defaults to the §8.2 table. */
  maxAttemptsPerProvider?: number;
  /** Override for tests; defaults to the §8.2 table (seconds). */
  baseBackoffSec?: number;
  /** Override for tests so backoff does not really sleep. */
  sleep?: (ms: number) => Promise<void>;
  /** Override for tests so jitter is deterministic. */
  jitter?: () => number;
}

function backoffMs(baseSec: number, attempt: number, jitter: () => number): number {
  return baseSec * 1000 * 2 ** attempt + jitter() * 1000;
}

/**
 * runWithProviders: given a provider list ordered by priority, retries per
 * ARCHITECTURE.md §8.2's maxAttempts/backoff table (base × 2^attempt + jitter;
 * base 5s, video 20s), advancing to the next provider on fallback-eligible
 * error codes (QUOTA_EXHAUSTED, AUTH_INVALID, CONTRACT_CHANGED immediately;
 * RATE_LIMITED, PROVIDER_UNAVAILABLE after exhausting that provider's
 * attempts). OUTPUT_INVALID is repaired once (retried on the same provider),
 * then fails the job. Terminal codes (SAFETY_BLOCKED, BAD_INPUT, CANCELLED,
 * BUDGET_EXCEEDED) stop immediately with no fallback.
 */
export async function runWithProviders<P, R>(opts: RunWithProvidersOpts<P, R>): Promise<R> {
  const maxAttempts = opts.maxAttemptsPerProvider ?? DEFAULT_MAX_ATTEMPTS[opts.jobKind];
  const baseBackoffSec = opts.baseBackoffSec ?? DEFAULT_BASE_BACKOFF_SEC[opts.jobKind];
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const jitter = opts.jitter ?? (() => Math.random());

  if (opts.providers.length === 0) {
    throw new ProviderError("PROVIDER_UNAVAILABLE", "runWithProviders called with an empty provider list");
  }

  let lastError: unknown;
  let outputInvalidRepaired = false;

  for (let providerIndex = 0; providerIndex < opts.providers.length; providerIndex += 1) {
    const provider = opts.providers[providerIndex]!;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        return await opts.call(provider, attempt);
      } catch (err) {
        lastError = err;
        if (!(err instanceof ProviderError)) throw err;

        if (TERMINAL_CODES.has(err.code)) throw err;

        if (err.code === "OUTPUT_INVALID") {
          if (!outputInvalidRepaired) {
            outputInvalidRepaired = true;
            continue; // one repair retry on the same provider, no backoff
          }
          throw err; // repaired once, still invalid: fail the job
        }

        if (IMMEDIATE_FALLBACK_CODES.has(err.code)) {
          break; // move to the next provider now
        }

        if (BACKOFF_RETRY_CODES.has(err.code)) {
          if (attempt + 1 >= maxAttempts) break; // exhausted this provider: fall back
          const scheduledBackoff = backoffMs(baseBackoffSec, attempt, jitter);
          const providerDelay = err.retryAfterSec ? err.retryAfterSec * 1000 : 0;
          await sleep(Math.max(scheduledBackoff, providerDelay));
          continue;
        }

        // Unknown-but-ProviderError code: treat as fallback-eligible rather than silently retry forever.
        break;
      }
    }
  }

  throw lastError;
}
