import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { prisma } from "@storyreel/db";
import { encrypt, ProviderError, type VideoProvider } from "@storyreel/core";
import { runHealthCheck } from "./credentialHealthCheck";

const MASTER_KEY = Buffer.alloc(32, 9).toString("base64");

function fakeHfSpaceProvider(opts: { shouldFail: boolean }): VideoProvider {
  return {
    id: "fake-hf-space",
    sizes: { landscape: { w: 1, h: 1 }, portrait: { w: 1, h: 1 }, square: { w: 1, h: 1 } },
    async generate(req) {
      return { video: Buffer.from("fake"), seed: req.seed, meta: {} };
    },
    async checkContract() {
      if (opts.shouldFail) {
        throw new ProviderError("CONTRACT_CHANGED", "simulated contract mismatch");
      }
    },
  };
}

/**
 * Live-DB test (brief's Test / evidence line): seeds a healthy-today and a
 * forced-failing `hf_space` `ProviderCredential` row (plus a `gemini` row,
 * proving a non-checkContract-capable provider's status is left untouched),
 * runs `runHealthCheck` once with a `createHfSpaceProvider` override picking
 * success/failure per row (via `meta.spaceId`, same convention
 * `videoProviders.ts`'s `buildOpts` already threads through), and asserts
 * `status`/`lastCheckedAt`/`lastError` update correctly for both outcomes.
 */
describe("runHealthCheck", () => {
  const previousMock = process.env.MOCK_PROVIDERS;
  const credentialIds: string[] = [];

  afterEach(() => {
    process.env.MOCK_PROVIDERS = previousMock;
  });

  afterAll(async () => {
    await prisma.providerCredential.deleteMany({ where: { id: { in: credentialIds } } });
  });

  it("updates HEALTHY on a successful checkContract, INVALID (with lastError) on a failing one, and leaves a non-hf_space row untouched", async () => {
    process.env.MOCK_PROVIDERS = "false";

    const healthyId = randomUUID();
    const failingId = randomUUID();
    const geminiId = randomUUID();
    credentialIds.push(healthyId, failingId, geminiId);

    const fixedNow = new Date("2026-01-01T00:00:00.000Z");

    await prisma.providerCredential.createMany({
      data: [
        {
          id: healthyId,
          provider: "hf_space",
          label: "test-hf-space-healthy",
          secretEnc: encrypt("fake-hf-token", MASTER_KEY),
          enabled: true,
          status: "COOLDOWN",
          maxConcurrency: 1,
          priority: 10,
          lastError: "stale error from a prior failure",
          meta: { spaceId: "ok-space" },
        },
        {
          id: failingId,
          provider: "hf_space",
          label: "test-hf-space-failing",
          secretEnc: encrypt("fake-hf-token", MASTER_KEY),
          enabled: true,
          status: "HEALTHY",
          maxConcurrency: 1,
          priority: 10,
          meta: { spaceId: "fail-space" },
        },
        {
          id: geminiId,
          provider: "gemini",
          label: "test-gemini-untouched",
          secretEnc: encrypt("fake-gemini-key", MASTER_KEY),
          enabled: true,
          status: "HEALTHY",
          maxConcurrency: 1,
          priority: 10,
          lastCheckedAt: null,
        },
      ],
    });

    await runHealthCheck(prisma, {
      videoDeps: {
        masterKey: MASTER_KEY,
        createHfSpaceProvider: (opts) => fakeHfSpaceProvider({ shouldFail: opts.spaceId === "fail-space" }),
      },
      now: () => fixedNow,
    });

    const healthyRow = await prisma.providerCredential.findUniqueOrThrow({ where: { id: healthyId } });
    expect(healthyRow.status).toBe("HEALTHY");
    expect(healthyRow.lastCheckedAt).toEqual(fixedNow);
    expect(healthyRow.lastError).toBeNull();

    const failingRow = await prisma.providerCredential.findUniqueOrThrow({ where: { id: failingId } });
    expect(failingRow.status).toBe("INVALID");
    expect(failingRow.lastCheckedAt).toEqual(fixedNow);
    expect(failingRow.lastError).toContain("simulated contract mismatch");

    const geminiRow = await prisma.providerCredential.findUniqueOrThrow({ where: { id: geminiId } });
    expect(geminiRow.status).toBe("HEALTHY");
    expect(geminiRow.lastCheckedAt).toBeNull();
  });
});
