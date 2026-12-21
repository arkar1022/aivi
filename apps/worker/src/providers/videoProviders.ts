import type { PrismaClient, ProviderCredential as DbProviderCredential } from "@storyreel/db";
import {
  CredentialScheduler,
  DEFAULT_HF_SPACE_ID,
  FalVideoProvider,
  HfSpaceVideoProvider,
  HF_VIDEO_QUOTA_MINIMUM_SECONDS,
  MockVideoProvider,
  MuseVideoProvider,
  ProviderError,
  ReplicateVideoProvider,
  VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER,
  decrypt,
  type AcquireOutcome,
  type CandidateCredential,
  type DecryptedCredential,
  type ProviderContext,
  type VideoProvider,
} from "@storyreel/core";

/** The `jobType` ARCHITECTURE.md §8.1's `credentialScheduler.acquire` needs
 * (lease TTL sizing). `VideoProvider#generate`'s own signature carries no
 * job-type field, so `getVideoProviders` names it once per call. */
export type VideoJobType = "VIDEO_CLIP";

export interface VideoProviderDeps {
  /** Reused across calls in production; videoProviders.test.ts passes one scoped to the test. */
  scheduler?: CredentialScheduler;
  /** Raw `MASTER_KEY` env value (base64, 32 bytes) used to decrypt `secretEnc`. Defaults to `process.env.MASTER_KEY`. */
  masterKey?: string;
  jobType?: VideoJobType;
  /** The calling project's own `motionProvider` choice ("auto", the default,
   * uses the existing fal/replicate/hf_space fallback ladder unchanged;
   * "muse" bypasses that ladder entirely and dispatches only to enabled
   * `meta_muse` credentials -- a user choice per the meta-muse-provider
   * spec's Non-goals, not folded into the ladder as a fourth rung). */
  motionProvider?: "auto" | "muse";
  /** Test seam: swap in a fake `VideoProvider` instead of constructing the real
   * `FalVideoProvider` (and never touching `@fal-ai/client` or the network). */
  createFalProvider?: (opts: { apiKey: string }) => VideoProvider;
  /** Test seam: swap in a fake `VideoProvider` instead of constructing the real
   * `ReplicateVideoProvider` (and never touching the `replicate` SDK or the network). */
  createReplicateProvider?: (opts: { apiKey: string }) => VideoProvider;
  /** Test seam: swap in a fake `VideoProvider` instead of constructing the real
   * `HfSpaceVideoProvider` (and never touching `@gradio/client` or the network). */
  createHfSpaceProvider?: (opts: { hfToken: string; spaceId: string }) => VideoProvider;
  /** Test seam: swap in a fake `VideoProvider` instead of constructing the real
   * `MuseVideoProvider` (and never touching the network). */
  createMuseProvider?: (opts: { apiKey: string }) => VideoProvider;
}

const SIZES_BY_PROVIDER = {
  fal: {
    landscape: VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.LANDSCAPE.provider720p,
    portrait: VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.PORTRAIT.provider720p,
    square: VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.SQUARE.provider720p,
  },
  replicate: {
    landscape: VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.LANDSCAPE.provider720p,
    portrait: VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.PORTRAIT.provider720p,
    square: VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.SQUARE.provider720p,
  },
  hf_space: {
    landscape: VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.LANDSCAPE.hfSpace480p,
    portrait: VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.PORTRAIT.hfSpace480p,
    square: VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.SQUARE.hfSpace480p,
  },
  // Assuming: Meta Muse Video 2's own output resolution convention is
  // unconfirmed (same "video endpoint shapes unconfirmed from public docs"
  // gap `MuseVideoProvider.ts` already notes) -- using the same 720p tier as
  // fal/Replicate until the account's own docs/first real call confirm
  // otherwise · Risk: a mismatched declared size vs. Muse's real output ·
  // Verify by: reading the account's Model API reference before the first
  // non-mocked Muse motion call.
  meta_muse: {
    landscape: VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.LANDSCAPE.provider720p,
    portrait: VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.PORTRAIT.provider720p,
    square: VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.SQUARE.provider720p,
  },
} as const satisfies Record<"fal" | "replicate" | "hf_space" | "meta_muse", VideoProvider["sizes"]>;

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

function quotaResetFromRow(row: DbProviderCredential): Date | null {
  const meta = row.meta && typeof row.meta === "object" && !Array.isArray(row.meta)
    ? row.meta as Record<string, unknown>
    : {};
  const quota = meta.hfZeroGpuQuota && typeof meta.hfZeroGpuQuota === "object" && !Array.isArray(meta.hfZeroGpuQuota)
    ? meta.hfZeroGpuQuota as Record<string, unknown>
    : {};
  const runs = quota.runs && typeof quota.runs === "object" && !Array.isArray(quota.runs)
    ? quota.runs as Record<string, unknown>
    : {};
  const gpuReset = typeof quota.resetsAt === "string" ? new Date(quota.resetsAt) : row.quotaResetAt;
  const runReset = typeof runs.resetsAt === "string" ? new Date(runs.resetsAt) : null;
  const gpuLow = typeof quota.current === "number" && quota.current < HF_VIDEO_QUOTA_MINIMUM_SECONDS;
  const runsEmpty = typeof runs.remaining === "number" && runs.remaining <= 0;
  const resets = [gpuLow ? gpuReset : null, runsEmpty ? runReset : null].filter((value): value is Date => value !== null && Number.isFinite(value.getTime()));
  if (resets.length === 0) return row.quotaResetAt;
  return new Date(Math.max(...resets.map((value) => value.getTime())));
}

/**
 * Wraps one `ProviderCredential` row (of the given `providerName`, one of
 * "fal" | "replicate" | "hf_space") into a `VideoProvider`. `generate()`:
 * acquire a lease for this credential only (so the scheduler's
 * capacity/cooldown/quota filtering and circuit breaker apply -- this is
 * also how §8.4's "one in-flight job per HF account" `maxConcurrency` is
 * enforced for `hf_space` rows, read from the row itself, never hardcoded
 * here), decrypt `secretEnc` for the duration of the call only, run the
 * real call, then release with the outcome the breaker expects.
 * `checkContract()` (only meaningful for `hf_space`, a no-op on fal/Replicate
 * which don't implement it) decrypts and delegates the same way, but
 * outside the scheduler lease -- it is a cheap read-only ping (§8.4: "on
 * worker boot and every health check"), not a job that consumes a
 * concurrency slot.
 *
 * The decrypted secret lives only in this function's local `secret`
 * variable: passed to `buildOpts` (which feeds it straight into the real
 * adapter's constructor -- itself never logging or re-exposing it, see
 * FalVideoProvider.ts/ReplicateVideoProvider.ts/HfSpaceVideoProvider.ts)
 * and nowhere else -- never logged, never put on `DecryptedCredential.secret`
 * in a form this wrapper logs or returns.
 */
function wrapCredential<TOpts>(
  row: DbProviderCredential,
  providerName: "fal" | "replicate" | "hf_space" | "meta_muse",
  deps: {
    prisma: PrismaClient;
    scheduler: CredentialScheduler;
    masterKey: string;
    jobType: VideoJobType;
    buildOpts: (secret: string, row: DbProviderCredential) => TOpts;
    createProvider: (opts: TOpts) => VideoProvider;
  },
): VideoProvider {
  const candidate = candidateFromRow(row);

  function buildRealProvider(secret: string): VideoProvider {
    return deps.createProvider(deps.buildOpts(secret, row));
  }

  return {
    id: `${providerName}:${row.id}`,
    sizes: SIZES_BY_PROVIDER[providerName],

    async generate(
      req: Parameters<VideoProvider["generate"]>[0],
      ctx: ProviderContext,
    ): ReturnType<VideoProvider["generate"]> {
      const now = Date.now();
      if (!candidate.enabled || candidate.status === "DISABLED") {
        throw new ProviderError("CREDENTIAL_UNAVAILABLE", `${providerName} credential is disabled`);
      }
      if (candidate.status === "INVALID") {
        throw new ProviderError("AUTH_INVALID", `${providerName} credential is invalid`);
      }
      const quotaResetAt = quotaResetFromRow(row) ?? candidate.quotaResetAt;
      const quotaResetPassed = quotaResetAt !== null && quotaResetAt.getTime() <= now;
      if ((candidate.status === "QUOTA_EXHAUSTED" && !quotaResetPassed) || (candidate.dailyLimit !== null && candidate.usedToday >= candidate.dailyLimit)) {
        const retryAfterSec = quotaResetAt && quotaResetAt.getTime() > now
          ? Math.ceil((quotaResetAt.getTime() - now) / 1000)
          : undefined;
        throw new ProviderError("QUOTA_EXHAUSTED", `${providerName} credential quota is exhausted`, retryAfterSec);
      }
      if (candidate.status === "COOLDOWN" && candidate.cooldownUntil && candidate.cooldownUntil.getTime() > now) {
        throw new ProviderError(
          "RATE_LIMITED",
          `${providerName} credential is cooling down`,
          Math.ceil((candidate.cooldownUntil.getTime() - now) / 1000),
        );
      }

      const lease = await deps.scheduler.acquire(providerName, deps.jobType, [candidate]);
      if (!lease) {
        // WAITING_CREDENTIAL: no candidate currently has capacity. Surfaced
        // as PROVIDER_UNAVAILABLE so `runWithProviders`'s fallback ladder
        // (fal -> replicate -> hf_space, §8.3) falls back to the next
        // provider in the array returned by `getVideoProviders`.
        throw new ProviderError("CREDENTIAL_UNAVAILABLE", `No ${providerName} credential currently has capacity`);
      }

      let outcome: AcquireOutcome = "FAILURE";
      try {
        const secret = decrypt(row.secretEnc, deps.masterKey);
        const provider = buildRealProvider(secret);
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
        const quotaResetAt = outcome === "QUOTA_EXHAUSTED" ? quotaResetFromRow(row) : null;
        const released = await deps.scheduler.release(lease, outcome, quotaResetAt);
        await deps.prisma.providerCredential.update({
          where: { id: row.id },
          data: {
            status: released.status,
            cooldownUntil: released.cooldownUntil,
            ...(outcome === "QUOTA_EXHAUSTED" ? { quotaResetAt } : {}),
            lastError: outcome === "SUCCESS" ? null : outcome,
          },
        }).catch(() => undefined);
      }
    },

    async checkContract(ctx: ProviderContext): Promise<void> {
      const secret = decrypt(row.secretEnc, deps.masterKey);
      const provider = buildRealProvider(secret);
      await provider.checkContract?.(ctx);
    },

    async checkQuota() {
      if (providerName !== "hf_space") return null;
      const secret = decrypt(row.secretEnc, deps.masterKey);
      const provider = buildRealProvider(secret);
      return provider.checkQuota?.() ?? null;
    },
  };
}

/**
 * `MOCK_PROVIDERS=true` -- the gate M1-M4 already use -- returns exactly one
 * fixture `MockVideoProvider` and never queries the database or touches a
 * real credential (no code path below this check runs). Otherwise, queries
 * enabled `fal`/`replicate`/`hf_space` credentials (each provider's own rows
 * ordered by `priority asc`), wraps each in a credential-scheduler-wrapped
 * real adapter, and concatenates `[...fal, ...replicate, ...hfSpace]` so
 * `runWithProviders`'s fallback ladder tries fal first, then Replicate, then
 * the HF Space pool -- §8.3's "Video clip" row
 * (`VIDEO_PROVIDER_ORDER=fal,replicate,hf_space`, §4.5).
 */
export async function getVideoProviders(
  prisma: PrismaClient,
  deps: VideoProviderDeps = {},
): Promise<VideoProvider[]> {
  if (process.env.MOCK_PROVIDERS === "true") return [new MockVideoProvider()];
  // Outside explicit mock mode, a missing credential is a configuration
  // error. Never generate fixture media for a real project.
  const masterKey = deps.masterKey ?? process.env.MASTER_KEY;

  if ((deps.motionProvider ?? "auto") === "muse") {
    // `project.motionProvider === "muse"` is a user choice (spec
    // Non-goals), so it bypasses the fal/replicate/hf_space ladder below
    // entirely rather than joining it as a fourth rung.
    if (!masterKey) {
      throw new ProviderError("CREDENTIAL_UNAVAILABLE", "No real video provider is configured. Add an enabled meta_muse credential.");
    }
    const museRows = await prisma.providerCredential.findMany({
      where: { provider: "meta_muse", enabled: true },
      orderBy: { priority: "asc" },
    });
    if (museRows.length === 0) {
      throw new ProviderError("CREDENTIAL_UNAVAILABLE", "No meta_muse credential is configured for motionProvider=\"muse\".");
    }
    const scheduler = deps.scheduler ?? CredentialScheduler.fromUrl(process.env.REDIS_URL ?? "redis://127.0.0.1:6379");
    const jobType = deps.jobType ?? "VIDEO_CLIP";
    const createMuseProvider = deps.createMuseProvider ?? ((opts) => new MuseVideoProvider(opts));
    return museRows.map((row) =>
      wrapCredential(row, "meta_muse", {
        prisma,
        scheduler,
        masterKey,
        jobType,
        buildOpts: (secret) => ({ apiKey: secret }),
        createProvider: createMuseProvider,
      }),
    );
  }

  async function rowsFor(provider: string): Promise<DbProviderCredential[]> {
    if (!masterKey) return [];
    return prisma.providerCredential.findMany({
      where: { provider, enabled: true },
      orderBy: { priority: "asc" },
    });
  }

  const [falRows, replicateRows, hfSpaceRows] = await Promise.all([
    rowsFor("fal"),
    rowsFor("replicate"),
    rowsFor("hf_space"),
  ]);

  if (falRows.length === 0 && replicateRows.length === 0 && hfSpaceRows.length === 0) {
    throw new ProviderError("CREDENTIAL_UNAVAILABLE", "No real video provider is configured. Add an enabled fal, Replicate, or HF Space credential.");
  }

  // Non-empty rows above only exist when `masterKey` was truthy (`rowsFor`
  // short-circuits to `[]` otherwise), so it's always a real string here.
  const resolvedMasterKey = masterKey as string;
  const scheduler = deps.scheduler ?? CredentialScheduler.fromUrl(process.env.REDIS_URL ?? "redis://127.0.0.1:6379");
  const jobType = deps.jobType ?? "VIDEO_CLIP";
  const createFalProvider = deps.createFalProvider ?? ((opts) => new FalVideoProvider(opts));
  const createReplicateProvider = deps.createReplicateProvider ?? ((opts) => new ReplicateVideoProvider(opts));
  const createHfSpaceProvider = deps.createHfSpaceProvider ?? ((opts) => new HfSpaceVideoProvider(opts));

  const falProviders = falRows.map((row) =>
    wrapCredential(row, "fal", {
      prisma,
      scheduler,
      masterKey: resolvedMasterKey,
      jobType,
      buildOpts: (secret) => ({ apiKey: secret }),
      createProvider: createFalProvider,
    }),
  );

  const replicateProviders = replicateRows.map((row) =>
    wrapCredential(row, "replicate", {
      prisma,
      scheduler,
      masterKey: resolvedMasterKey,
      jobType,
      buildOpts: (secret) => ({ apiKey: secret }),
      createProvider: createReplicateProvider,
    }),
  );

  const hfSpaceProviders = hfSpaceRows.map((row) =>
    wrapCredential(row, "hf_space", {
      prisma,
      scheduler,
      masterKey: resolvedMasterKey,
      jobType,
      buildOpts: (secret, r) => ({
        hfToken: secret,
        spaceId: (r.meta as { spaceId?: string } | null)?.spaceId ?? process.env.HF_SPACE_ID ?? DEFAULT_HF_SPACE_ID,
      }),
      createProvider: createHfSpaceProvider,
    }),
  );

  return [...falProviders, ...replicateProviders, ...hfSpaceProviders];
}
