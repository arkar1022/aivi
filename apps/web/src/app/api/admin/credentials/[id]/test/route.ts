import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@storyreel/db";
import {
  MockImageProvider,
  MockLLMProvider,
  MockTTSProvider,
  MockVideoProvider,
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
async function ping(provider: string, ctx: ProviderContext): Promise<void> {
  const family = provider.toLowerCase();
  if (family.includes("gemini") || family.includes("image")) {
    await new MockImageProvider().generate(
      { prompt: "ping", refs: [], aspectRatio: "1:1" },
      ctx,
    );
    return;
  }
  if (family.includes("fal") || family.includes("replicate") || family.includes("hf") || family.includes("video")) {
    await new MockVideoProvider().generate(
      { image: Buffer.alloc(0), prompt: "ping", negativePrompt: "", durationSec: 1 },
      ctx,
    );
    return;
  }
  if (family.includes("tts") || family.includes("speech") || family.includes("azure") || family.includes("edge")) {
    await new MockTTSProvider().synthesize(
      { text: "ping", voice: "default", ratePercent: 0, format: "wav" },
      ctx,
    );
    return;
  }
  // Default (e.g. "openai" and any unrecognized provider string): LLM ping.
  await new MockLLMProvider().json(
    { system: "ping", input: [], schemaName: "ping", schema: {}, zod: z.object({}).passthrough() },
    ctx,
  );
}

function statusForError(err: unknown): { status: CredStatus; message: string } {
  if (err instanceof ProviderError) {
    if (err.code === "AUTH_INVALID") return { status: "INVALID", message: err.message };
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
  let status: CredStatus;
  let lastError: string | null;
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

    await ping(credential.provider, ctx);
    status = "HEALTHY";
    lastError = null;
  } catch (err) {
    const mapped = statusForError(err);
    status = mapped.status;
    lastError = mapped.message;
  }

  const updated = await prisma.providerCredential.update({
    where: { id },
    data: { status, lastCheckedAt, lastError },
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

  return NextResponse.json({ credential: updated });
}
