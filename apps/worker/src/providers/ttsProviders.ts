import type { PrismaClient, ProviderCredential as DbProviderCredential } from "@storyreel/db";
import {
  AzureTTSProvider,
  CredentialScheduler,
  EdgeTTSProvider,
  MockTTSProvider,
  MuseVoiceProvider,
  MyanmarTTSProvider,
  ProviderError,
  decrypt,
  type AcquireOutcome,
  type CandidateCredential,
  type DecryptedCredential,
  type ProviderContext,
  type TTSProvider,
} from "@storyreel/core";

/** The `jobType` ARCHITECTURE.md §8.1's `credentialScheduler.acquire` needs
 * (lease TTL sizing). `TTSProvider#synthesize`'s own signature carries no
 * job-type field, so `getTTSProviders` names it once per call. */
export type TTSJobType = "TTS";

export interface TTSProviderDeps {
  /** Reused across calls in production; ttsProviders.test.ts passes one scoped to the test. */
  scheduler?: CredentialScheduler;
  /** Raw `MASTER_KEY` env value (base64, 32 bytes) used to decrypt `secretEnc`. Defaults to `process.env.MASTER_KEY`. */
  masterKey?: string;
  jobType?: TTSJobType;
  /** Test seam: swap in a fake `TTSProvider` instead of constructing the real
   * `AzureTTSProvider` (and never touching the Azure Speech SDK or the network). */
  createProvider?: (opts: { apiKey: string; region?: string }) => TTSProvider;
  /** Test seam: swap in a fake `TTSProvider` instead of constructing the real
   * `MyanmarTTSProvider` (and never touching `@gradio/client` or the network). */
  createMyanmarProvider?: () => TTSProvider;
  /** Test seam: swap in a fake `TTSProvider` instead of constructing the real
   * `MuseVoiceProvider` (and never touching the Muse Realtime Voice WebSocket or the network). */
  createMuseProvider?: (opts: { apiKey: string }) => TTSProvider;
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
 * Wraps one `azure_tts` `ProviderCredential` row into a `TTSProvider`.
 * `synthesize()`: acquire a lease for this credential only (scheduler's
 * capacity/cooldown/quota filtering and circuit breaker apply), decrypt
 * `secretEnc` for the duration of the call only, run the real call, then
 * release with the outcome the breaker expects.
 *
 * The decrypted secret lives only in this function's local `apiKey`
 * variable: passed to `AzureTTSProvider`'s constructor (which itself never
 * logs or re-exposes it) and nowhere else -- never logged, never put on
 * `DecryptedCredential.secret` in a form this wrapper logs or returns.
 */
function wrapCredential(
  row: DbProviderCredential,
  deps: {
    scheduler: CredentialScheduler;
    masterKey: string;
    jobType: TTSJobType;
    createProvider: NonNullable<TTSProviderDeps["createProvider"]>;
  },
): TTSProvider {
  const candidate = candidateFromRow(row);
  const region = (row.meta as { region?: string } | null)?.region;

  return {
    id: `azure:${row.id}`,
    async synthesize(
      req: Parameters<TTSProvider["synthesize"]>[0],
      ctx: ProviderContext,
    ): ReturnType<TTSProvider["synthesize"]> {
      const lease = await deps.scheduler.acquire("azure_tts", deps.jobType, [candidate]);
      if (!lease) {
        // WAITING_CREDENTIAL: no candidate currently has capacity. Surfaced as
        // PROVIDER_UNAVAILABLE so `runWithProviders` falls back to the next
        // provider in the array (edge-tts, per §8.3's ladder).
        throw new ProviderError("PROVIDER_UNAVAILABLE", "No azure_tts credential currently has capacity");
      }

      let outcome: AcquireOutcome = "FAILURE";
      try {
        const apiKey = decrypt(row.secretEnc, deps.masterKey);
        const provider = deps.createProvider({ apiKey, region });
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
        const result = await provider.synthesize(req, { ...ctx, credential: decryptedCredential });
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
 * Wraps one `meta_muse` `ProviderCredential` row into a `TTSProvider`. Same
 * lease/decrypt/release shape as `wrapCredential` above (one shared
 * `meta_muse` row, per spec §4, also used by the image/video sectors) --
 * the decrypted secret lives only in this function's local `apiKey`
 * variable, passed to `MuseVoiceProvider`'s constructor and nowhere else.
 */
function wrapMuseCredential(
  row: DbProviderCredential,
  deps: {
    scheduler: CredentialScheduler;
    masterKey: string;
    jobType: TTSJobType;
    createMuseProvider: NonNullable<TTSProviderDeps["createMuseProvider"]>;
  },
): TTSProvider {
  const candidate = candidateFromRow(row);

  return {
    id: `muse:${row.id}`,
    async synthesize(
      req: Parameters<TTSProvider["synthesize"]>[0],
      ctx: ProviderContext,
    ): ReturnType<TTSProvider["synthesize"]> {
      const lease = await deps.scheduler.acquire("meta_muse", deps.jobType, [candidate]);
      if (!lease) {
        throw new ProviderError("PROVIDER_UNAVAILABLE", "No meta_muse credential currently has capacity");
      }

      let outcome: AcquireOutcome = "FAILURE";
      try {
        const apiKey = decrypt(row.secretEnc, deps.masterKey);
        const provider = deps.createMuseProvider({ apiKey });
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
        const result = await provider.synthesize(req, { ...ctx, credential: decryptedCredential });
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
 * `MOCK_PROVIDERS=true` -- the gate M1/M2/M3 already use -- returns exactly
 * one fixture `MockTTSProvider` and never queries the database or touches a
 * real credential (no code path below this check runs). Otherwise, queries
 * enabled `azure_tts` credentials (ordered by `priority asc`), wraps each in
 * a credential-scheduler-wrapped `AzureTTSProvider`, then appends one
 * `EdgeTTSProvider` unconditionally at the end -- edge-tts needs no
 * credential row (§1: unofficial/free) -- so the returned array order is
 * Azure-then-edge-tts, §8.3's "Audio" fallback ladder, and
 * `runWithProviders`' own fallback logic tries them in that order.
 */
export async function getTTSProviders(
  prisma: PrismaClient,
  deps: TTSProviderDeps = {},
  ttsEngine?: string | null,
): Promise<TTSProvider[]> {
  if (process.env.MOCK_PROVIDERS === "true") {
    return [new MockTTSProvider()];
  }

  // Project-level choice (Project.ttsEngine, set at setup time): a purpose-
  // built Burmese voice ahead of edge-tts, with edge-tts kept as this
  // provider's own fallback on any real failure (small free ZeroGPU quota,
  // never a replacement for edge-tts's unlimited one). Checked before the
  // env-based short-circuit below so a project's own choice always wins
  // over the dev-convenience TTS_PROVIDER=edge flag.
  if (ttsEngine === "myanmar_tts") {
    const createMyanmarProvider = deps.createMyanmarProvider ?? (() => new MyanmarTTSProvider());
    return [createMyanmarProvider(), new EdgeTTSProvider()];
  }

  // Project-level choice: Muse Realtime Voice (Task 2's spike confirmed
  // text-drivable), ahead of edge-tts, with edge-tts kept as this
  // provider's own fallback on any real failure -- same shape as
  // myanmar_tts above, sharing the one `meta_muse` ProviderCredential row
  // (spec §4) rather than a dedicated credential.
  if (ttsEngine === "muse") {
    const museRows = await prisma.providerCredential.findMany({
      where: { provider: "meta_muse", enabled: true },
      orderBy: { priority: "asc" },
    });
    if (museRows.length === 0) return [new EdgeTTSProvider()];

    const museMasterKey = deps.masterKey ?? process.env.MASTER_KEY;
    if (!museMasterKey) {
      throw new Error("MASTER_KEY is required to decrypt meta_muse provider credentials when MOCK_PROVIDERS is not true");
    }

    const museScheduler = deps.scheduler ?? CredentialScheduler.fromUrl(process.env.REDIS_URL ?? "redis://127.0.0.1:6379");
    const museJobType = deps.jobType ?? "TTS";
    const createMuseProvider = deps.createMuseProvider ?? ((opts) => new MuseVoiceProvider(opts));

    const museProviders = museRows.map((row) =>
      wrapMuseCredential(row, { scheduler: museScheduler, masterKey: museMasterKey, jobType: museJobType, createMuseProvider }),
    );
    return [...museProviders, new EdgeTTSProvider()];
  }

  // Explicit free/local-development mode. Edge TTS needs no credential,
  // so skip Azure credential lookup and MASTER_KEY decryption completely.
  if ((process.env.TTS_PROVIDER ?? "").toLowerCase() === "edge") {
    return [new EdgeTTSProvider()];
  }

  const rows = await prisma.providerCredential.findMany({
    where: { provider: "azure_tts", enabled: true },
    orderBy: { priority: "asc" },
  });

  // Edge TTS is the free, credentialless provider. When no Azure credential
  // exists, it must still work even if MASTER_KEY is unset; only decrypt
  // Azure credentials when there are Azure rows to use.
  if (rows.length === 0) return [new EdgeTTSProvider()];

  const masterKey = deps.masterKey ?? process.env.MASTER_KEY;
  if (!masterKey) {
    throw new Error("MASTER_KEY is required to decrypt azure_tts provider credentials when MOCK_PROVIDERS is not true");
  }

  const scheduler = deps.scheduler ?? CredentialScheduler.fromUrl(process.env.REDIS_URL ?? "redis://127.0.0.1:6379");
  const jobType = deps.jobType ?? "TTS";
  const createProvider = deps.createProvider ?? ((opts) => new AzureTTSProvider(opts));

  const azureProviders = rows.map((row) => wrapCredential(row, { scheduler, masterKey, jobType, createProvider }));
  return [...azureProviders, new EdgeTTSProvider()];
}
