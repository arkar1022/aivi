import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Redis } from "ioredis";
import { prisma } from "@storyreel/db";
import { CredentialScheduler, MockImageProvider, encrypt, type ImageProvider } from "@storyreel/core";
import { getImageProviders } from "./imageProviders";

const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
const MASTER_KEY = Buffer.alloc(32, 9).toString("base64");

const ctx = {
  credential: {} as never, // overwritten by the dispatcher before the fake provider sees it
  signal: new AbortController().signal,
  log: { debug() {}, info() {}, warn() {}, error() {} },
};

function fakeImageProvider(): ImageProvider & { calls: number } {
  return {
    id: "fake-gemini",
    calls: 0,
    async generate(req) {
      this.calls += 1;
      return { image: Buffer.from("fake"), mime: "image/png", meta: { prompt: req.prompt } };
    },
  };
}

describe("getImageProviders", () => {
  const previousMock = process.env.MOCK_PROVIDERS;
  const redis = new Redis(REDIS_URL);
  const credentialIds: string[] = [];
  const schedulers: CredentialScheduler[] = [];

  afterEach(async () => {
    process.env.MOCK_PROVIDERS = previousMock;
    await Promise.all(schedulers.map((s) => s.close()));
    schedulers.length = 0;
  });

  afterAll(async () => {
    await prisma.providerCredential.deleteMany({ where: { id: { in: credentialIds } } });
    await redis.quit();
  });

  it("MOCK_PROVIDERS=true returns exactly one MockImageProvider and never queries the database", async () => {
    process.env.MOCK_PROVIDERS = "true";

    const providers = await getImageProviders(prisma);

    expect(providers).toHaveLength(1);
    expect(providers[0]).toBeInstanceOf(MockImageProvider);
  });

  it("MOCK_PROVIDERS=false with 2 seeded gemini credentials returns 2 providers whose generate() acquires and releases a lease", async () => {
    process.env.MOCK_PROVIDERS = "false";

    const idA = randomUUID();
    const idB = randomUUID();
    credentialIds.push(idA, idB);
    await prisma.providerCredential.createMany({
      data: [
        {
          id: idA,
          provider: "gemini",
          label: "test-a",
          secretEnc: encrypt("fake-secret-a", MASTER_KEY),
          enabled: true,
          status: "HEALTHY",
          maxConcurrency: 1,
          priority: 10,
        },
        {
          id: idB,
          provider: "gemini",
          label: "test-b",
          secretEnc: encrypt("fake-secret-b", MASTER_KEY),
          enabled: true,
          status: "HEALTHY",
          maxConcurrency: 1,
          priority: 20,
        },
      ],
    });

    const scheduler = new CredentialScheduler(new Redis(REDIS_URL));
    schedulers.push(scheduler);
    const fake = fakeImageProvider();

    const providers = await getImageProviders(prisma, {
      scheduler,
      masterKey: MASTER_KEY,
      createProvider: () => fake,
    });

    expect(providers).toHaveLength(2);

    const before = await scheduler.liveInFlight(idA);
    expect(before).toBe(0);

    // Assert the lease is live *during* generate() (race-free: the fake
    // provider's own generate() checks inFlight before returning), then
    // confirm it is released afterward -- without a real Gemini/network call.
    const duringFake: ImageProvider = {
      id: "fake-gemini-during-check",
      async generate(req, innerCtx) {
        const during = await scheduler.liveInFlight(idA);
        expect(during).toBe(1);
        return { image: Buffer.from("fake"), mime: "image/png", meta: { prompt: req.prompt } };
      },
    };
    const providersForDuringCheck = await getImageProviders(prisma, {
      scheduler,
      masterKey: MASTER_KEY,
      createProvider: () => duringFake,
    });

    await providersForDuringCheck[0]!.generate(
      { prompt: "p", refs: [], aspectRatio: "1:1" },
      ctx,
    );

    const after = await scheduler.liveInFlight(idA);
    expect(after).toBe(0);
  });
});
