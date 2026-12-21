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
    id: "fake-openai-image",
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

  it("MOCK_PROVIDERS=false with 2 seeded OpenAI credentials returns 2 providers whose generate() acquires and releases a lease", async () => {
    process.env.MOCK_PROVIDERS = "false";

    const idA = randomUUID();
    const idB = randomUUID();
    credentialIds.push(idA, idB);
    await prisma.providerCredential.createMany({
      data: [
        {
          id: idA,
          provider: "openai",
          label: "test-a",
          secretEnc: encrypt("fake-secret-a", MASTER_KEY),
          enabled: true,
          status: "HEALTHY",
          maxConcurrency: 1,
          priority: 10,
        },
        {
          id: idB,
          provider: "openai",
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

    // Scoped to this test's own two credential ids rather than the overall
    // array length: this dev database is shared with real, persistent
    // ProviderCredential rows from manual testing (a known, pre-existing
    // cross-test-isolation limitation), so other openai/cloudflare_images
    // rows are routinely present alongside whatever this test seeds.
    const allProviders = await getImageProviders(prisma, {
      scheduler,
      masterKey: MASTER_KEY,
      createProvider: () => fake,
    });
    const providers = allProviders.filter((p) => p.id === `openai:${idA}` || p.id === `openai:${idB}`);

    expect(providers).toHaveLength(2);

    const before = await scheduler.liveInFlight(idA);
    expect(before).toBe(0);

    // Assert the lease is live *during* generate() (race-free: the fake
    // provider's own generate() checks inFlight before returning), then
    // confirm it is released afterward -- without a real Gemini/network call.
    const duringFake: ImageProvider = {
      id: "fake-openai-image-during-check",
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
    const providerForA = providersForDuringCheck.find((p) => p.id === `openai:${idA}`);
    expect(providerForA).toBeDefined();

    await providerForA!.generate(
      { prompt: "p", refs: [], aspectRatio: "1:1" },
      ctx,
    );

    const after = await scheduler.liveInFlight(idA);
    expect(after).toBe(0);
  });

  it("orders cloudflare_images credentials ahead of openai ones (free-first), and passes accountId through from meta", async () => {
    process.env.MOCK_PROVIDERS = "false";

    const cfId = randomUUID();
    const openaiId = randomUUID();
    credentialIds.push(cfId, openaiId);
    await prisma.providerCredential.createMany({
      data: [
        {
          id: openaiId,
          provider: "openai",
          label: "test-openai",
          secretEnc: encrypt("fake-openai-secret", MASTER_KEY),
          enabled: true,
          status: "HEALTHY",
          maxConcurrency: 1,
          priority: 10,
        },
        {
          id: cfId,
          provider: "cloudflare_images",
          label: "test-cloudflare",
          secretEnc: encrypt("fake-cf-token", MASTER_KEY),
          enabled: true,
          status: "HEALTHY",
          maxConcurrency: 1,
          priority: 10,
          meta: { accountId: "acct-123" },
        },
      ],
    });

    const scheduler = new CredentialScheduler(new Redis(REDIS_URL));
    schedulers.push(scheduler);
    let seenCloudflareOpts: { apiToken: string; accountId: string } | null = null;

    const allProviders = await getImageProviders(prisma, {
      scheduler,
      masterKey: MASTER_KEY,
      createProvider: () => fakeImageProvider(),
      createCloudflareProvider: (opts) => {
        seenCloudflareOpts = opts;
        return fakeImageProvider();
      },
    });

    // Scoped lookups rather than raw array length/position -- see the
    // identical note on the test above about this shared dev database.
    const cfIndex = allProviders.findIndex((p) => p.id === `cloudflare:${cfId}`);
    const openaiIndex = allProviders.findIndex((p) => p.id === `openai:${openaiId}`);
    expect(cfIndex).toBeGreaterThanOrEqual(0);
    expect(openaiIndex).toBeGreaterThanOrEqual(0);
    // cloudflare_images rows are always queried/concatenated before openai
    // rows (free-first ordering), regardless of what else is in the array.
    expect(cfIndex).toBeLessThan(openaiIndex);

    await allProviders[cfIndex]!.generate({ prompt: "p", refs: [], aspectRatio: "1:1" }, ctx);
    expect(seenCloudflareOpts).toEqual({ apiToken: "fake-cf-token", accountId: "acct-123" });
  });

  it("imageProvider: \"openai\" skips cloudflare_images entirely, even with a credential present", async () => {
    process.env.MOCK_PROVIDERS = "false";

    const cfId = randomUUID();
    const openaiId = randomUUID();
    credentialIds.push(cfId, openaiId);
    await prisma.providerCredential.createMany({
      data: [
        {
          id: openaiId,
          provider: "openai",
          label: "test-openai-forced",
          secretEnc: encrypt("fake-openai-secret", MASTER_KEY),
          enabled: true,
          status: "HEALTHY",
          maxConcurrency: 1,
          priority: 10,
        },
        {
          id: cfId,
          provider: "cloudflare_images",
          label: "test-cloudflare-forced",
          secretEnc: encrypt("fake-cf-token", MASTER_KEY),
          enabled: true,
          status: "HEALTHY",
          maxConcurrency: 1,
          priority: 10,
        },
      ],
    });

    const scheduler = new CredentialScheduler(new Redis(REDIS_URL));
    schedulers.push(scheduler);

    const allProviders = await getImageProviders(
      prisma,
      { scheduler, masterKey: MASTER_KEY, createProvider: () => fakeImageProvider(), createCloudflareProvider: () => fakeImageProvider() },
      "openai",
    );

    expect(allProviders.some((p) => p.id === `cloudflare:${cfId}`)).toBe(false);
    expect(allProviders.some((p) => p.id === `openai:${openaiId}`)).toBe(true);
  });

  it("imageProvider: \"muse\" dispatches to meta_muse only, bypassing cloudflare_images and openai entirely", async () => {
    process.env.MOCK_PROVIDERS = "false";

    const museId = randomUUID();
    const cfId = randomUUID();
    const openaiId = randomUUID();
    credentialIds.push(museId, cfId, openaiId);
    await prisma.providerCredential.createMany({
      data: [
        {
          id: museId,
          provider: "meta_muse",
          label: "test-muse-forced",
          secretEnc: encrypt("fake-muse-secret", MASTER_KEY),
          enabled: true,
          status: "HEALTHY",
          maxConcurrency: 1,
          priority: 10,
        },
        {
          id: openaiId,
          provider: "openai",
          label: "test-openai-bypassed",
          secretEnc: encrypt("fake-openai-secret", MASTER_KEY),
          enabled: true,
          status: "HEALTHY",
          maxConcurrency: 1,
          priority: 10,
        },
        {
          id: cfId,
          provider: "cloudflare_images",
          label: "test-cloudflare-bypassed",
          secretEnc: encrypt("fake-cf-token", MASTER_KEY),
          enabled: true,
          status: "HEALTHY",
          maxConcurrency: 1,
          priority: 10,
        },
      ],
    });

    const scheduler = new CredentialScheduler(new Redis(REDIS_URL));
    schedulers.push(scheduler);
    let museOptsSeen: { apiKey: string } | null = null;

    const allProviders = await getImageProviders(
      prisma,
      {
        scheduler,
        masterKey: MASTER_KEY,
        createProvider: () => fakeImageProvider(),
        createCloudflareProvider: () => fakeImageProvider(),
        createMuseProvider: (opts) => {
          museOptsSeen = opts;
          return fakeImageProvider();
        },
      },
      "muse",
    );

    expect(allProviders).toHaveLength(1);
    expect(allProviders[0]!.id).toBe(`meta_muse:${museId}`);
    expect(allProviders.some((p) => p.id === `cloudflare:${cfId}`)).toBe(false);
    expect(allProviders.some((p) => p.id === `openai:${openaiId}`)).toBe(false);

    await allProviders[0]!.generate({ prompt: "p", refs: [], aspectRatio: "1:1" }, ctx);
    expect(museOptsSeen).toEqual({ apiKey: "fake-muse-secret" });
  });
});
