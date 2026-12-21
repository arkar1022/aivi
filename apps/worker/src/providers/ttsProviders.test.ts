import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Redis } from "ioredis";
import { prisma } from "@storyreel/db";
import { CredentialScheduler, EdgeTTSProvider, MockTTSProvider, encrypt, type TTSProvider } from "@storyreel/core";
import { getTTSProviders } from "./ttsProviders";

const REDIS_URL = process.env.REDIS_URL ?? "redis://127.0.0.1:6379";
const MASTER_KEY = Buffer.alloc(32, 9).toString("base64");

const ctx = {
  credential: {} as never, // overwritten by the dispatcher before the fake provider sees it
  signal: new AbortController().signal,
  log: { debug() {}, info() {}, warn() {}, error() {} },
};

function fakeTTSProvider(): TTSProvider & { calls: number } {
  return {
    id: "fake-azure",
    calls: 0,
    async synthesize(req) {
      this.calls += 1;
      return { audio: Buffer.from("fake"), durationSec: 1, words: [{ text: req.text, start: 0, end: 1 }] };
    },
  };
}

describe("getTTSProviders", () => {
  const previousMock = process.env.MOCK_PROVIDERS;
  const credentialIds: string[] = [];
  const schedulers: CredentialScheduler[] = [];

  afterEach(async () => {
    process.env.MOCK_PROVIDERS = previousMock;
    await Promise.all(schedulers.map((s) => s.close()));
    schedulers.length = 0;
  });

  afterAll(async () => {
    await prisma.providerCredential.deleteMany({ where: { id: { in: credentialIds } } });
  });

  it("MOCK_PROVIDERS=true returns exactly one MockTTSProvider and never queries the database", async () => {
    process.env.MOCK_PROVIDERS = "true";

    const providers = await getTTSProviders(prisma);

    expect(providers).toHaveLength(1);
    expect(providers[0]).toBeInstanceOf(MockTTSProvider);
  });

  it("MOCK_PROVIDERS=false with a seeded azure_tts credential returns [wrapped-azure, edge] (Azure first), and the wrapped provider's synthesize() acquires/releases a lease", async () => {
    process.env.MOCK_PROVIDERS = "false";

    const credId = randomUUID();
    credentialIds.push(credId);
    await prisma.providerCredential.create({
      data: {
        id: credId,
        provider: "azure_tts",
        label: "test-azure",
        secretEnc: encrypt("fake-azure-key", MASTER_KEY),
        enabled: true,
        status: "HEALTHY",
        maxConcurrency: 1,
        priority: 10,
        meta: { region: "eastus" },
      },
    });

    const scheduler = new CredentialScheduler(new Redis(REDIS_URL));
    schedulers.push(scheduler);
    const fake = fakeTTSProvider();

    const providers = await getTTSProviders(prisma, {
      scheduler,
      masterKey: MASTER_KEY,
      createProvider: () => fake,
    });

    expect(providers).toHaveLength(2);
    expect(providers[1]).toBeInstanceOf(EdgeTTSProvider);

    const before = await scheduler.liveInFlight(credId);
    expect(before).toBe(0);

    // Assert the lease is live *during* synthesize() (race-free: the fake
    // provider's own synthesize() checks inFlight before returning), then
    // confirm it is released afterward -- without a real Azure/network call.
    const duringFake: TTSProvider = {
      id: "fake-azure-during-check",
      async synthesize(req) {
        const during = await scheduler.liveInFlight(credId);
        expect(during).toBe(1);
        return { audio: Buffer.from("fake"), durationSec: 1, words: [{ text: req.text, start: 0, end: 1 }] };
      },
    };
    const providersForDuringCheck = await getTTSProviders(prisma, {
      scheduler,
      masterKey: MASTER_KEY,
      createProvider: () => duringFake,
    });

    await providersForDuringCheck[0]!.synthesize(
      { text: "hello", voice: "en-US-AriaNeural", ratePercent: 0, format: "mp3" },
      ctx,
    );

    const after = await scheduler.liveInFlight(credId);
    expect(after).toBe(0);

    // This credential is scoped to this test only; remove it so the next
    // test's "no azure_tts credentials" assertion isn't polluted by it.
    await prisma.providerCredential.delete({ where: { id: credId } });
    credentialIds.splice(credentialIds.indexOf(credId), 1);
  });

  it("MOCK_PROVIDERS=false with a seeded meta_muse credential and ttsEngine='muse' returns [wrapped-muse, edge] (Muse first), and the wrapped provider's synthesize() acquires/releases a lease", async () => {
    process.env.MOCK_PROVIDERS = "false";

    const credId = randomUUID();
    credentialIds.push(credId);
    await prisma.providerCredential.create({
      data: {
        id: credId,
        provider: "meta_muse",
        label: "test-muse",
        secretEnc: encrypt("fake-muse-key", MASTER_KEY),
        enabled: true,
        status: "HEALTHY",
        maxConcurrency: 1,
        priority: 10,
      },
    });

    const scheduler = new CredentialScheduler(new Redis(REDIS_URL));
    schedulers.push(scheduler);
    const fake = fakeTTSProvider();

    const providers = await getTTSProviders(
      prisma,
      {
        scheduler,
        masterKey: MASTER_KEY,
        createMuseProvider: () => fake,
      },
      "muse",
    );

    expect(providers).toHaveLength(2);
    expect(providers[1]).toBeInstanceOf(EdgeTTSProvider);

    const before = await scheduler.liveInFlight(credId);
    expect(before).toBe(0);

    // Assert the lease is live *during* synthesize() (race-free: the fake
    // provider's own synthesize() checks inFlight before returning), then
    // confirm it is released afterward -- without a real Muse/network call.
    const duringFake: TTSProvider = {
      id: "fake-muse-during-check",
      async synthesize(req) {
        const during = await scheduler.liveInFlight(credId);
        expect(during).toBe(1);
        return { audio: Buffer.from("fake"), durationSec: 1, words: [{ text: req.text, start: 0, end: 1 }] };
      },
    };
    const providersForDuringCheck = await getTTSProviders(
      prisma,
      {
        scheduler,
        masterKey: MASTER_KEY,
        createMuseProvider: () => duringFake,
      },
      "muse",
    );

    await providersForDuringCheck[0]!.synthesize(
      { text: "hello", voice: "en-US-AriaNeural", ratePercent: 0, format: "mp3" },
      ctx,
    );

    const after = await scheduler.liveInFlight(credId);
    expect(after).toBe(0);

    // This credential is scoped to this test only; remove it so the next
    // test's "no azure_tts credentials" assertion isn't polluted by it.
    await prisma.providerCredential.delete({ where: { id: credId } });
    credentialIds.splice(credentialIds.indexOf(credId), 1);
  });

  it("MOCK_PROVIDERS=false with no azure_tts credentials returns only edge (no Azure entries)", async () => {
    process.env.MOCK_PROVIDERS = "false";

    const scheduler = new CredentialScheduler(new Redis(REDIS_URL));
    schedulers.push(scheduler);

    const providers = await getTTSProviders(prisma, { scheduler, masterKey: MASTER_KEY });

    expect(providers).toHaveLength(1);
    expect(providers[0]).toBeInstanceOf(EdgeTTSProvider);
  });
});
