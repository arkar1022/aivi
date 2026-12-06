import type { PrismaClient, ProviderCredential as DbProviderCredential } from "@storyreel/db";
import {
  CredentialScheduler,
  GeminiImageProvider,
  MockImageProvider,
  ProviderError,
  decrypt,
  type AcquireOutcome,
  type CandidateCredential,
  type DecryptedCredential,
  type ImageProvider,
  type ProviderContext,
} from "@storyreel/core";

/** The `jobType` ARCHITECTURE.md §8.1's `credentialScheduler.acquire` needs
 * (lease TTL sizing, future fallback ladder) -- `ImageProvider#generate`'s
 * own signature carries no job-type field, so a caller names it once per
 * `getImageProviders` call instead. Defaults to `SCENE_IMAGE`. */
export type ImageJobType = "SCENE_IMAGE" | "CHARACTER_IMAGE";

export interface ImageProviderDeps {
  /** Reused across calls in production; imageProviders.test.ts passes one scoped to the test. */
  scheduler?: CredentialScheduler;
  /** Raw `MASTER_KEY` env value (base64, 32 bytes) used to decrypt `secretEnc`. Defaults to `process.env.MASTER_KEY`. */
  masterKey?: string;
  jobType?: ImageJobType;
  /** Test seam: swap in a fake `ImageProvider` instead of constructing the real
   * `GeminiImageProvider` (and never touching `@google/genai` or the network). */
  createProvider?: (opts: { apiKey: string; model?: string }) => ImageProvider;
}

function candidateFromRow(row: DbProviderCredential): CandidateCredential {
  return {
    id: row.id,
    provider: row.provider,
    enabled: row.enabled,
    status: row.status,
    cooldownUntil: row.cooldownUntil,
    quotaResetAt: row.quotaResetAt,
    maxConcurrency: row.maxConcurrency,
    dailyLimit: row.dailyLimit,
    usedToday: row.usedToday,
    priority: row.priority,
  };
}

/**
 * Wraps one `gemini` `ProviderCredential` row into an `ImageProvider`.
 * `generate()`: acquire a lease for this credential only (so the scheduler's
 * capacity/cooldown/quota filtering and circuit breaker apply, even though
 * there is exactly one candidate here -- ordering across credentials is
 * already expressed by `getImageProviders`' returned array order), decrypt
 * `secretEnc` for the duration of the call only, run the real call, then
 * release with the outcome the breaker expects.
 *
 * The decrypted secret lives only in this function's local `apiKey`
 * variable: it is passed to `GeminiImageProvider`'s constructor (which
 * itself never logs or re-exposes it, see GeminiImageProvider.ts) and nowhere
 * else -- never logged, never put on `DecryptedCredential.secret` in a form
 * a caller could serialize (that field is required by `ProviderContext`'s
 * shape but this wrapper never logs or returns the context it builds).
 */
function wrapCredential(
  row: DbProviderCredential,
  deps: { scheduler: CredentialScheduler; masterKey: string; jobType: ImageJobType; createProvider: NonNullable<ImageProviderDeps["createProvider"]> },
): ImageProvider {
  const candidate = candidateFromRow(row);

  return {
    id: `gemini:${row.id}`,
    async generate(
      req: Parameters<ImageProvider["generate"]>[0],
      ctx: ProviderContext,
    ): ReturnType<ImageProvider["generate"]> {
      const lease = await deps.scheduler.acquire("gemini", deps.jobType, [candidate]);
      if (!lease) {
        // WAITING_CREDENTIAL: no candidate currently has capacity. Surfaced as
        // PROVIDER_UNAVAILABLE so a future `runWithProviders` (Task 4/6) can
        // fall back to the next provider in the array / retry per its ladder.
        throw new ProviderError("PROVIDER_UNAVAILABLE", "No gemini credential currently has capacity");
      }

      let outcome: AcquireOutcome = "FAILURE";
      try {
        const apiKey = decrypt(row.secretEnc, deps.masterKey);
        const provider = deps.createProvider({ apiKey });
        const decryptedCredential: DecryptedCredential = {
          id: row.id,
          provider: row.provider,
          label: row.label,
          enabled: row.enabled,
          status: row.status,
          maxConcurrency: row.maxConcurrency,
          inFlight: row.inFlight,
          usedToday: row.usedToday,
          priority: row.priority,
          secret: apiKey,
        };
        const result = await provider.generate(req, { ...ctx, credential: decryptedCredential });
        outcome = "SUCCESS";
        return result;
      } catch (err) {
        if (err instanceof ProviderError && err.code === "AUTH_INVALID") outcome = "AUTH_INVALID";
        else if (err instanceof ProviderError && err.code === "QUOTA_EXHAUSTED") outcome = "QUOTA_EXHAUSTED";
        else outcome = "FAILURE";
        throw err;
      } finally {
        await deps.scheduler.release(lease, outcome);
      }
    },
  };
}

/**
 * `MOCK_PROVIDERS=true` -- the gate M1/M2 already use -- returns exactly one
 * fixture `MockImageProvider` and never queries the database or touches a
 * real credential. Otherwise, queries enabled `gemini` credentials (ordered
 * by `priority asc`) and returns one real, credential-scheduler-wrapped
 * `GeminiImageProvider` per row.
 */
export async function getImageProviders(
  prisma: PrismaClient,
  deps: ImageProviderDeps = {},
): Promise<ImageProvider[]> {
  if (process.env.MOCK_PROVIDERS === "true") {
    return [new MockImageProvider()];
  }

  const masterKey = deps.masterKey ?? process.env.MASTER_KEY;
  if (!masterKey) {
    throw new Error("MASTER_KEY is required to decrypt gemini provider credentials when MOCK_PROVIDERS is not true");
  }

  const scheduler = deps.scheduler ?? CredentialScheduler.fromUrl(process.env.REDIS_URL ?? "redis://127.0.0.1:6379");
  const jobType = deps.jobType ?? "SCENE_IMAGE";
  const createProvider = deps.createProvider ?? ((opts) => new GeminiImageProvider(opts));

  const rows = await prisma.providerCredential.findMany({
    where: { provider: "gemini", enabled: true },
    orderBy: { priority: "asc" },
  });

  return rows.map((row) => wrapCredential(row, { scheduler, masterKey, jobType, createProvider }));
}
