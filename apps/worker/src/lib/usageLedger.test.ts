import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@storyreel/db";
import { encrypt } from "@storyreel/core";
import { recordUsage, parseProviderId } from "./usageLedger";

const MASTER_KEY = Buffer.alloc(32, 9).toString("base64");

/**
 * Live-Postgres test (brief's Command: `pnpm --filter @storyreel/worker
 * test`): `recordUsage` writes a real `UsageLedger` row, and a null/undefined
 * `costUsd` (the MOCK_PROVIDERS=true case) persists as `0` rather than being
 * skipped.
 */
describe("recordUsage", () => {
  let userId: string;
  let projectId: string;
  let credentialId: string;

  beforeAll(async () => {
    userId = randomUUID();
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test`, role: "USER" } });

    projectId = randomUUID();
    await prisma.project.create({
      data: {
        id: projectId,
        userId,
        title: "usageLedger test project",
        status: "DRAFT",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
      },
    });

    credentialId = randomUUID();
    await prisma.providerCredential.create({
      data: {
        id: credentialId,
        provider: "gemini",
        label: "usageLedger test credential",
        secretEnc: encrypt("fake-secret", MASTER_KEY),
        enabled: true,
        status: "HEALTHY",
        maxConcurrency: 1,
        priority: 10,
      },
    });
  });

  afterAll(async () => {
    await prisma.usageLedger.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.providerCredential.deleteMany({ where: { id: credentialId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("persists a real cost with the given fields", async () => {
    await recordUsage(prisma, {
      projectId,
      credentialId,
      provider: "gemini",
      unitType: "image",
      units: 1,
      costUsd: 0.07,
    });

    const rows = await prisma.usageLedger.findMany({ where: { projectId, provider: "gemini" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.credentialId).toBe(credentialId);
    expect(rows[0]!.provider).toBe("gemini");
    expect(rows[0]!.unitType).toBe("image");
    expect(rows[0]!.units).toBe(1);
    expect(Number(rows[0]!.costUsd)).toBeCloseTo(0.07);
  });

  it("persists costUsd: null as 0 (MOCK_PROVIDERS=true case), not skipped", async () => {
    await recordUsage(prisma, {
      projectId,
      credentialId: null,
      provider: "mock-image",
      unitType: "image",
      units: 1,
      costUsd: null,
    });

    const rows = await prisma.usageLedger.findMany({ where: { projectId, provider: "mock-image" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.credentialId).toBeNull();
    expect(Number(rows[0]!.costUsd)).toBe(0);
  });
});

describe("parseProviderId", () => {
  it("splits a wrapped-credential id into provider + credentialId", () => {
    expect(parseProviderId("gemini:abc123")).toEqual({ provider: "gemini", credentialId: "abc123" });
  });

  it("returns the whole id as provider with a null credentialId when there's no ':'", () => {
    expect(parseProviderId("mock-image")).toEqual({ provider: "mock-image", credentialId: null });
    expect(parseProviderId("ken_burns")).toEqual({ provider: "ken_burns", credentialId: null });
  });
});
