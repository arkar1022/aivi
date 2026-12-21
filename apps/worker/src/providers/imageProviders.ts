import type { PrismaClient, ProviderCredential as DbProviderCredential } from "@storyreel/db";
import {
  CloudflareImageProvider,
  CredentialScheduler,
  MockImageProvider,
  MuseImageProvider,
  OpenAIImageProvider,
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
export type ImageJobType = "SCENE_IMAGE" | "CHARACTER_IMAGE" | "OBJECT_IMAGE";

export interface ImageProviderDeps {
  /** Reused across calls in production; imageProviders.test.ts passes one scoped to the test. */
  scheduler?: CredentialScheduler;
  /** Raw `MASTER_KEY` env value (base64, 32 bytes) used to decrypt `secretEnc`. Defaults to `process.env.MASTER_KEY`. */
  masterKey?: string;
  jobType?: ImageJobType;
  /** Test seam: swap in a fake `ImageProvider` instead of constructing the real
   * OpenAI adapter (and never touching the SDK or network). */
  createProvider?: (opts: { apiKey: string; model?: string; quality?: string }) => ImageProvider;
  /** Test seam: swap in a fake `ImageProvider` instead of constructing the real
   * Cloudflare Workers AI adapter (and never touching the network). */
  createCloudflareProvider?: (opts: { apiToken: string; accountId: string }) => ImageProvider;
  /** Test seam: swap in a fake `ImageProvider` instead of constructing the real
   * `MuseImageProvider` (and never touching the network). */
  createMuseProvider?: (opts: { apiKey: string }) => ImageProvider;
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

const IMAGE_CREDENTIAL_WAIT_MS = 10 * 60_000;

async function acquireImageLease(
  scheduler: CredentialScheduler,
  providerName: string,
  jobType: ImageJobType,
  candidate: CandidateCredential,
): ReturnType<CredentialScheduler["acquire"]> {
  const attempt = () => scheduler.acquire(providerName, jobType, [candidate]);
  const lease = await attempt();
  if (lease || candidate.status !== "HEALTHY" ||
      (candidate.dailyLimit != null && candidate.usedToday >= candidate.dailyLimit)) return lease;

  // OpenAI image credentials commonly allow a single in-flight generation.
  // Keep additional scene jobs waiting for the lease instead of failing them
  // immediately when a batch starts several images at once.
  const deadline = Date.now() + IMAGE_CREDENTIAL_WAIT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const nextLease = await attempt();
    if (nextLease) return nextLease;
  }
  return null;
}

/**
 * Wraps one `openai` `ProviderCredential` row into an `ImageProvider`.
 * `generate()`: acquire a lease for this credential only (so the scheduler's
 * capacity/cooldown/quota filtering and circuit breaker apply, even though
 * there is exactly one candidate here -- ordering across credentials is
 * already expressed by `getImageProviders`' returned array order), decrypt
 * `secretEnc` for the duration of the call only, run the real call, then
 * release with the outcome the breaker expects.
 *
 * The decrypted secret lives only in this function's local `apiKey`
 * variable: it is passed to `OpenAIImageProvider`'s constructor (which
 * itself never logs or re-exposes it) and nowhere
 * else -- never logged, never put on `DecryptedCredential.secret` in a form
 * a caller could serialize (that field is required by `ProviderContext`'s
 * shape but this wrapper never logs or returns the context it builds).
 */
function wrapCredential(
  row: DbProviderCredential,
  providerName: string,
  deps: { scheduler: CredentialScheduler; masterKey: string; jobType: ImageJobType; buildProvider: (secret: string, row: DbProviderCredential) => ImageProvider },
): ImageProvider {
  const candidate = candidateFromRow(row);

  return {
    id: `${providerName}:${row.id}`,
    async generate(
      req: Parameters<ImageProvider["generate"]>[0],
      ctx: ProviderContext,
    ): ReturnType<ImageProvider["generate"]> {
      const lease = await acquireImageLease(deps.scheduler, providerName, deps.jobType, candidate);
      if (!lease) {
        // WAITING_CREDENTIAL: no candidate currently has capacity. Surfaced as
        // PROVIDER_UNAVAILABLE so a future `runWithProviders` (Task 4/6) can
        // fall back to the next provider in the array / retry per its ladder.
        throw new ProviderError("PROVIDER_UNAVAILABLE", `No ${providerName} image credential currently has capacity`);
      }

      let outcome: AcquireOutcome = "FAILURE";
      try {
        const secret = decrypt(row.secretEnc, deps.masterKey);
        const provider = deps.buildProvider(secret, row);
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
          secret,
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
 * real credential. Otherwise, queries enabled `cloudflare_images` and
 * `openai` credentials (each ordered by `priority asc`) and returns one
 * credential-scheduler-wrapped provider per row, Cloudflare rows first:
 * Cloudflare's FLUX.1-schnell is free (small daily Neuron allowance) but
 * text-to-image only (no reference-image support -- see
 * `CloudflareImageProvider`'s own `CREDENTIAL_UNAVAILABLE` guard for
 * ref-bearing requests), so it only ever serves requests OpenAI would
 * otherwise have been paid for; OpenAI remains the real fallback for
 * everything else (ref-bearing scenes, Cloudflare's quota exhausted, etc).
 */
export async function getImageProviders(
  prisma: PrismaClient,
  deps: ImageProviderDeps = {},
  imageProvider?: string | null,
): Promise<ImageProvider[]> {
  if (process.env.MOCK_PROVIDERS === "true") return [new MockImageProvider()];
  const masterKey = deps.masterKey ?? process.env.MASTER_KEY;

  if (imageProvider === "muse") {
    // `project.imageProvider === "muse"` is a user choice (spec Non-goals),
    // so it bypasses the cloudflare/openai ladder below entirely rather
    // than joining it as a third rung -- same shape as
    // `videoProviders.ts`'s `motionProvider === "muse"` branch.
    if (!masterKey) {
      throw new ProviderError("CREDENTIAL_UNAVAILABLE", "No real image provider is configured. Add an enabled meta_muse credential.");
    }
    const museRows = await prisma.providerCredential.findMany({
      where: { provider: "meta_muse", enabled: true },
      orderBy: { priority: "asc" },
    });
    if (museRows.length === 0) {
      throw new ProviderError("CREDENTIAL_UNAVAILABLE", "No meta_muse credential is configured for imageProvider=\"muse\".");
    }
    const scheduler = deps.scheduler ?? CredentialScheduler.fromUrl(process.env.REDIS_URL ?? "redis://127.0.0.1:6379");
    const jobType = deps.jobType ?? "SCENE_IMAGE";
    const createMuseProvider = deps.createMuseProvider ?? ((opts) => new MuseImageProvider(opts));
    return museRows.map((row) =>
      wrapCredential(row, "meta_muse", {
        scheduler,
        masterKey,
        jobType,
        buildProvider: (secret) => createMuseProvider({ apiKey: secret }),
      }),
    );
  }

  // Outside explicit mock mode, a missing credential is a configuration
  // error. Never generate fixture media for a real project.
  //
  // Project-level choice (Project.imageProvider): "openai" skips Cloudflare
  // entirely so every image in the project shares one model's look, rather
  // than silently mixing Cloudflare's free model (text-to-image only) with
  // OpenAI (used whenever reference images are needed) within one project.
  const forceOpenaiOnly = imageProvider === "openai";
  const [cloudflareRows, openaiRows] = masterKey
    ? await Promise.all([
        forceOpenaiOnly
          ? Promise.resolve([])
          : prisma.providerCredential.findMany({ where: { provider: "cloudflare_images", enabled: true }, orderBy: { priority: "asc" } }),
        prisma.providerCredential.findMany({ where: { provider: "openai", enabled: true }, orderBy: { priority: "asc" } }),
      ])
    : [[], []];

  if (cloudflareRows.length === 0 && openaiRows.length === 0) {
    throw new ProviderError("CREDENTIAL_UNAVAILABLE", "No real image provider is configured. Add an enabled OpenAI or Cloudflare Images credential.");
  }

  const scheduler = deps.scheduler ?? CredentialScheduler.fromUrl(process.env.REDIS_URL ?? "redis://127.0.0.1:6379");
  const jobType = deps.jobType ?? "SCENE_IMAGE";
  const createProvider = deps.createProvider ?? ((opts) => new OpenAIImageProvider(opts));
  const createCloudflareProvider = deps.createCloudflareProvider ?? ((opts) => new CloudflareImageProvider(opts));

  const cloudflareProviders = cloudflareRows.map((row) =>
    wrapCredential(row, "cloudflare", {
      scheduler,
      masterKey: masterKey as string,
      jobType,
      buildProvider: (secret, r) => {
        const accountId = (r.meta as { accountId?: string } | null)?.accountId ?? "";
        return createCloudflareProvider({ apiToken: secret, accountId });
      },
    }),
  );
  const openaiProviders = openaiRows.map((row) =>
    wrapCredential(row, "openai", {
      scheduler,
      masterKey: masterKey as string,
      jobType,
      buildProvider: (secret) => createProvider({ apiKey: secret }),
    }),
  );

  return [...cloudflareProviders, ...openaiProviders];
}
