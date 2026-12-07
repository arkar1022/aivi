import type { PrismaClient } from "@storyreel/db";
import type { DecryptedCredential, ProviderContext } from "@storyreel/core";
import { getVideoProviders, type VideoProviderDeps } from "../providers/videoProviders";

export interface CredentialHealthCheckDeps {
  /** Forwarded to `getVideoProviders` -- the test seam for injecting a fake
   * `HfSpaceVideoProvider` (`createHfSpaceProvider`) whose `checkContract`
   * can be forced to throw, same precedent as `videoProviders.test.ts`. */
  videoDeps?: VideoProviderDeps;
  /** Test seam for a deterministic `lastCheckedAt`; defaults to `() => new Date()`. */
  now?: () => Date;
}

/**
 * A dummy `ProviderContext` for a `checkContract` call. `HfSpaceVideoProvider
 * #checkContract` ignores its `ctx` argument entirely (it only calls its own
 * already-constructed `@gradio/client`'s `view_api()`) -- this exists only to
 * satisfy every provider method's shared `ProviderContext` shape. Never a
 * real credential, never logged, never persisted.
 */
function dummyContext(): ProviderContext {
  const credential: DecryptedCredential = {
    id: "health-check",
    provider: "health-check",
    label: "health-check",
    enabled: true,
    status: "HEALTHY",
    cooldownUntil: null,
    quotaResetAt: null,
    maxConcurrency: 1,
    inFlight: 0,
    dailyLimit: null,
    usedToday: 0,
    priority: 100,
    lastError: null,
    lastCheckedAt: null,
    meta: null,
    secret: "",
  };
  return {
    credential,
    signal: new AbortController().signal,
    log: { debug() {}, info() {}, warn() {}, error() {} },
  };
}

/** `videoProviders.ts`'s wrapped id convention is `${providerName}:${row.id}`. */
function rowIdFromWrapperId(id: string): string {
  return id.slice(id.indexOf(":") + 1);
}

/**
 * ARCHITECTURE.md §8.1's health-check cron: "cheap ping per credential (list
 * models / `view_api` for Spaces / TTS of one word). Updates `status`,
 * `lastCheckedAt`." Scheduled every 10 min by `apps/worker/src/index.ts`'s
 * `setInterval` (see that file's own comment for why a plain interval, not a
 * BullMQ repeatable job).
 *
 * Per `packages/core/src/providers/types.ts`, only `VideoProvider` declares
 * an optional `checkContract`, and only `HfSpaceVideoProvider` actually
 * implements it today (M5's own disclosed limitation) -- `GeminiImageProvider`
 * and `AzureTTSProvider` have no `checkContract` at all, and `fal`/
 * `replicate`'s own wrapped `checkContract` (`videoProviders.ts`'s
 * `wrapCredential` defines the method unconditionally, delegating to
 * `provider.checkContract?.(ctx)`) would resolve as a structural no-op,
 * since `FalVideoProvider`/`ReplicateVideoProvider` implement no such method
 * -- calling it would trivially "succeed" without checking anything real,
 * falsely marking a credential `HEALTHY`.
 *
 * So this cron only acts on `hf_space` rows: the one case with both a real
 * adapter-side check and a real external round-trip (§8.4's `view_api()`
 * parameter-list comparison), reusing `getVideoProviders` (never duplicating
 * its decrypt/construct logic here) to build the same real,
 * credential-scheduler-wrapped `HfSpaceVideoProvider` each real `VIDEO_CLIP`
 * job uses. `gemini`, `azure_tts`, `fal`, and `replicate` rows are left with
 * their `status`/`lastCheckedAt`/`lastError` entirely unchanged by this
 * cron -- a cheap real "ping" for those would mean spending money on a real
 * image/video/TTS generation call (no cheaper real alternative exists for
 * them), which this is deliberately not faking. This is a disclosed
 * limitation (see docs/STATUS.md's Known gaps), not a gap this cron silently
 * papers over.
 */
export async function runHealthCheck(prisma: PrismaClient, deps: CredentialHealthCheckDeps = {}): Promise<void> {
  const now = deps.now ?? (() => new Date());

  const rows = await prisma.providerCredential.findMany({ where: { enabled: true } });
  const hfSpaceRows = rows.filter((row) => row.provider === "hf_space");
  if (hfSpaceRows.length === 0) return;

  const videoProviders = await getVideoProviders(prisma, deps.videoDeps);
  const byRowId = new Map(videoProviders.map((provider) => [rowIdFromWrapperId(provider.id), provider]));

  for (const row of hfSpaceRows) {
    const provider = byRowId.get(row.id);
    if (!provider || typeof provider.checkContract !== "function") continue;

    try {
      await provider.checkContract(dummyContext());
      await prisma.providerCredential.update({
        where: { id: row.id },
        data: { status: "HEALTHY", lastCheckedAt: now(), lastError: null },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await prisma.providerCredential.update({
        where: { id: row.id },
        data: { status: "INVALID", lastCheckedAt: now(), lastError: message },
      });
    }
  }
}
