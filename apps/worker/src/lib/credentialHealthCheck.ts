import type { PrismaClient } from "@storyreel/db";
import type { DecryptedCredential, ProviderContext } from "@storyreel/core";
import { getVideoProviders, type VideoProviderDeps } from "../providers/videoProviders";
import { HF_VIDEO_QUOTA_MINIMUM_SECONDS } from "@storyreel/core";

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
 * implements it today (M5's own disclosed limitation) -- the OpenAI image provider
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
      const checkedAt = now();
      // Hugging Face exposes a separate account-level ZeroGPU quota endpoint.
      // `view_api()` only checks the Space contract; use the quota endpoint to
      // recover exhausted accounts and provide a real reset time instead of
      // leaving them permanently disabled or falsely marking them healthy.
      let quota: Awaited<ReturnType<NonNullable<typeof provider.checkQuota>>> | null = null;
      let quotaCheckError: string | null = null;
      try {
        quota = await provider.checkQuota?.() ?? null;
      } catch (quotaErr) {
        const status = quotaErr instanceof Error && quotaErr.message.match(/HTTP (\d{3})/)?.[1];
        quotaCheckError = status === "401" || status === "403"
          ? "HF_QUOTA_PERMISSION_REQUIRED"
          : "HF_QUOTA_CHECK_UNAVAILABLE";
      }
      const exhaustedByGpu = quota !== null && quota.current < HF_VIDEO_QUOTA_MINIMUM_SECONDS;
      const exhaustedByRuns = quota?.runs !== undefined && quota.runs.remaining <= 0;
      const quotaExhausted = exhaustedByGpu || exhaustedByRuns;
      const resetCandidates = [
        exhaustedByGpu ? quota?.resetsAt : null,
        exhaustedByRuns ? quota?.runs?.resetsAt : null,
      ].filter((value): value is string => typeof value === "string").map((value) => new Date(value));
      // Both quotas must be available, so if both are empty retry after the
      // later reset. Otherwise use the reset for the exhausted dimension.
      const quotaResetAt = resetCandidates.length > 0
        ? new Date(Math.max(...resetCandidates.map((value) => value.getTime())))
        : null;
      const quotaStillExhausted = quota === null && row.status === "QUOTA_EXHAUSTED" &&
        (row.quotaResetAt === null || row.quotaResetAt > checkedAt);
      const quotaStatus = quotaExhausted || quotaStillExhausted;
      const meta = row.meta && typeof row.meta === "object" && !Array.isArray(row.meta)
        ? row.meta as Record<string, unknown>
        : {};
      await prisma.providerCredential.update({
        where: { id: row.id },
        data: {
          status: quotaStatus ? "QUOTA_EXHAUSTED" : "HEALTHY",
          quotaResetAt,
          lastCheckedAt: checkedAt,
          lastError: quotaStatus ? "QUOTA_EXHAUSTED" : quotaCheckError,
          meta: {
            ...meta,
            hfZeroGpuQuota: quota ? {
              base: quota.base,
              current: quota.current,
              resetsAt: quota.resetsAt,
              runs: quota.runs ?? null,
              checkedAt: checkedAt.toISOString(),
            } : meta.hfZeroGpuQuota ?? null,
            hfZeroGpuQuotaCheckError: quotaCheckError,
          },
        },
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
