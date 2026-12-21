import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@storyreel/db";
import {
  MockImageProvider,
  MockLLMProvider,
  MockTTSProvider,
  MockVideoProvider,
  HfSpaceVideoProvider,
  DEFAULT_HF_SPACE_ID,
  HF_VIDEO_QUOTA_MINIMUM_SECONDS,
  ProviderError,
  type CredStatus,
  type DecryptedCredential,
  type ProviderContext,
} from "@storyreel/core";
import { decrypt } from "@storyreel/core/src/crypto";
import { requireAdmin } from "../../../../../../lib/requireAdmin";

const noopLog = { debug() {}, info() {}, warn() {}, error() {} };

/**
 * Cheapest ping per provider family (ARCHITECTURE.md §8.1 "Health check
 * cron every 10 min: cheap ping per credential"). "test now" reuses the
 * Task 3 mock providers rather than calling a real paid API — this task's
 * brief says "runs a cheap mock-provider ping", not a live provider call,
 * and a real call is a paid-provider surface this brief does not name.
 */
async function ping(provider: string, ctx: ProviderContext): Promise<"live" | "mock"> {
  const family = provider.toLowerCase();
  if (family === "hf_space") {
    const meta = ctx.credential.meta as { spaceId?: string } | null;
    const spaceId = meta?.spaceId?.trim() || process.env.HF_SPACE_ID?.trim() || DEFAULT_HF_SPACE_ID;
    const video = new HfSpaceVideoProvider({ hfToken: ctx.credential.secret, spaceId });
    await video.checkContract(ctx);
    return "live";
  }
  if (family.includes("gemini") || family.includes("image")) {
    await new MockImageProvider().generate(
      { prompt: "ping", refs: [], aspectRatio: "1:1" },
      ctx,
    );
    return "mock";
  }
  if (family.includes("fal") || family.includes("replicate") || family.includes("hf") || family.includes("video")) {
    await new MockVideoProvider().generate(
      { image: Buffer.alloc(0), prompt: "ping", negativePrompt: "", durationSec: 1 },
      ctx,
    );
    return "mock";
  }
  if (family.includes("tts") || family.includes("speech") || family.includes("azure") || family.includes("edge")) {
    await new MockTTSProvider().synthesize(
      { text: "ping", voice: "default", ratePercent: 0, format: "wav" },
      ctx,
    );
    return "mock";
  }
  // Default (e.g. "openai" and any unrecognized provider string): LLM ping.
  await new MockLLMProvider().json(
    { system: "ping", input: [], schemaName: "ping", schema: {}, zod: z.object({}).passthrough() },
    ctx,
  );
  return "mock";
}

interface CredentialTestResult {
  mode: "live" | "mock";
  status: CredStatus;
  lastError: string | null;
  quotaResetAt?: Date | null;
  meta?: Record<string, unknown>;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ProviderError("PROVIDER_UNAVAILABLE", "Credential test timed out while contacting Hugging Face. The Space may be waking up; try again shortly.")), timeoutMs);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

async function testCredential(provider: string, ctx: ProviderContext, existingMeta: unknown): Promise<CredentialTestResult> {
  if (provider.toLowerCase() !== "hf_space") {
    const mode = await withTimeout(ping(provider, ctx), 20_000);
    return { mode, status: "HEALTHY", lastError: null };
  }

  const meta = existingMeta && typeof existingMeta === "object" && !Array.isArray(existingMeta)
    ? existingMeta as Record<string, unknown>
    : {};
  const hfMeta = ctx.credential.meta as { spaceId?: string } | null;
  const spaceId = hfMeta?.spaceId?.trim() || process.env.HF_SPACE_ID?.trim() || DEFAULT_HF_SPACE_ID;
  const video = new HfSpaceVideoProvider({ hfToken: ctx.credential.secret, spaceId });
  await withTimeout(video.checkContract(ctx), 15_000);

  let quota: Awaited<ReturnType<NonNullable<typeof video.checkQuota>>> | null = null;
  let quotaCheckError: string | null = null;
  try {
    quota = await withTimeout(video.checkQuota(), 8_000);
  } catch (error) {
    const statusCode = error instanceof Error ? error.message.match(/HTTP (\d{3})/)?.[1] : undefined;
    quotaCheckError = statusCode === "401" || statusCode === "403"
      ? "Space access passed, but this token cannot read Hugging Face billing quota. Enable billing usage read permission to show the exact quota and reset time."
      : "Space access passed, but Hugging Face quota details could not be retrieved. Retry the test shortly.";
  }

  const checkedAt = new Date();
  if (!quota) {
    return {
      mode: "live",
      status: "HEALTHY",
      lastError: quotaCheckError,
      quotaResetAt: null,
      meta: { ...meta, hfZeroGpuQuotaCheckError: quotaCheckError },
    };
  }

  const gpuAllowanceLow = quota.current < HF_VIDEO_QUOTA_MINIMUM_SECONDS;
  const runAllowanceEmpty = quota.runs !== undefined && quota.runs.remaining <= 0;
  const resets = [
    gpuAllowanceLow ? quota.resetsAt : null,
    runAllowanceEmpty ? quota.runs?.resetsAt ?? null : null,
  ].filter((value): value is string => typeof value === "string").map((value) => new Date(value));
  const quotaResetAt = resets.length > 0
    ? new Date(Math.max(...resets.map((value) => value.getTime())))
    : null;
  const exhausted = gpuAllowanceLow || runAllowanceEmpty;
  const detail = `Hugging Face ZeroGPU: ${Math.floor(quota.current)} of ${quota.base} GPU-seconds and ${quota.runs?.remaining ?? "unknown"} runs remain.`;
  const lastError = exhausted
    ? `${detail} ${quotaResetAt ? `Retry after ${quotaResetAt.toLocaleString("en-US", { timeZone: "UTC", timeZoneName: "short" })}.` : "Hugging Face did not provide a reset time."}`
    : quotaCheckError;

  return {
    mode: "live",
    status: exhausted ? "QUOTA_EXHAUSTED" : "HEALTHY",
    lastError,
    quotaResetAt,
    meta: {
      ...meta,
      hfZeroGpuQuota: {
        base: quota.base,
        current: quota.current,
        resetsAt: quota.resetsAt,
        runs: quota.runs ?? null,
        checkedAt: checkedAt.toISOString(),
      },
      hfZeroGpuQuotaCheckError: quotaCheckError,
    },
  };
}

function statusForError(err: unknown): { status: CredStatus; message: string } {
  if (err instanceof ProviderError) {
    if (err.code === "AUTH_INVALID" || err.code === "CONTRACT_CHANGED") return { status: "INVALID", message: err.message };
    if (err.code === "QUOTA_EXHAUSTED") return { status: "QUOTA_EXHAUSTED", message: err.message };
    return { status: "COOLDOWN", message: err.message };
  }
  return { status: "COOLDOWN", message: err instanceof Error ? err.message : String(err) };
}

/**
 * POST /api/admin/credentials/:id/test — ARCHITECTURE.md §8.1 admin action
 * "test now". Decrypts the credential server-side (never returned to the
 * client), runs the matching mock provider's cheapest ping, and persists
 * `status` / `lastCheckedAt` / `lastError`.
 */
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdmin();
  if (admin.error) return admin.error;

  const { id } = await params;
  const credential = await prisma.providerCredential.findUnique({ where: { id } });
  if (!credential) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }

  const masterKey = process.env.MASTER_KEY;
  if (!masterKey) {
    return NextResponse.json({ error: "SERVER_MISCONFIGURED" }, { status: 500 });
  }

  const lastCheckedAt = new Date();
  let status: CredStatus = "COOLDOWN";
  let lastError: string | null = null;
  let mode: "live" | "mock" = "mock";
  let testResult: CredentialTestResult | null = null;
  try {
    // decrypt() lives inside this try (not before it) so a corrupted or
    // tampered secretEnc row is recorded as a credential failure the same
    // way a provider-ping failure is, instead of throwing an uncaught
    // Error out of the route handler. Its failure is distinguished from a
    // ping failure and mapped to a safe, generic message — never the raw
    // decrypt error, which could otherwise include partial plaintext in
    // exotic Node error formatting.
    let secret: string;
    try {
      secret = decrypt(credential.secretEnc, masterKey);
    } catch {
      throw new ProviderError("AUTH_INVALID", "Failed to decrypt stored credential");
    }

    const ctx: ProviderContext = {
      credential: {
        id: credential.id,
        provider: credential.provider,
        label: credential.label,
        secret,
        enabled: credential.enabled,
        status: credential.status as CredStatus,
        cooldownUntil: credential.cooldownUntil,
        quotaResetAt: credential.quotaResetAt,
        maxConcurrency: credential.maxConcurrency,
        inFlight: credential.inFlight,
        dailyLimit: credential.dailyLimit,
        usedToday: credential.usedToday,
        priority: credential.priority,
        lastError: credential.lastError,
        lastCheckedAt: credential.lastCheckedAt,
        meta: credential.meta as DecryptedCredential["meta"],
      },
      signal: new AbortController().signal,
      log: noopLog,
    };

    testResult = await testCredential(credential.provider, ctx, credential.meta);
    mode = testResult.mode;
    status = testResult.status;
    lastError = testResult.lastError;
  } catch (err) {
    const mapped = statusForError(err);
    status = mapped.status;
    lastError = mapped.message;
  }

  const updated = await prisma.providerCredential.update({
    where: { id },
    data: {
      status,
      lastCheckedAt,
      lastError,
      ...(credential.provider === "hf_space" ? {
        quotaResetAt: testResult?.quotaResetAt ?? null,
        ...(testResult?.meta ? { meta: testResult.meta as object } : {}),
      } : {}),
    },
    select: {
      id: true,
      provider: true,
      label: true,
      enabled: true,
      status: true,
      cooldownUntil: true,
      quotaResetAt: true,
      maxConcurrency: true,
      inFlight: true,
      dailyLimit: true,
      usedToday: true,
      priority: true,
      lastError: true,
      lastCheckedAt: true,
      meta: true,
    },
  });

  return NextResponse.json({ credential: updated, mode });
}
