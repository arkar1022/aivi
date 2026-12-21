import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "@storyreel/db";
import { findReusableImageAsset } from "./crossProjectReuse";

describe("findReusableImageAsset", () => {
  const userId = randomUUID();
  const projectIdA = randomUUID();
  const projectIdB = randomUUID();
  const otherUserId = randomUUID();
  const otherUserProjectId = randomUUID();
  const createdAssetIds: string[] = [];

  afterAll(async () => {
    await prisma.asset.deleteMany({ where: { id: { in: createdAssetIds } } });
    await prisma.project.deleteMany({ where: { id: { in: [projectIdA, projectIdB, otherUserProjectId] } } });
    await prisma.user.deleteMany({ where: { id: { in: [userId, otherUserId] } } });
  });

  const seededUserIds = new Set<string>();
  async function makeProject(id: string, ownerUserId: string) {
    if (!seededUserIds.has(ownerUserId)) {
      await prisma.user.create({ data: { id: ownerUserId, email: `${ownerUserId}@example.test` } });
      seededUserIds.add(ownerUserId);
    }
    await prisma.project.create({
      data: {
        id,
        userId: ownerUserId,
        title: "cross-project reuse test",
        status: "DRAFT",
        layout: "SQUARE",
        style: "test",
        targetSeconds: 10,
        genre: "test",
        audience: "test",
        brief: "test",
      },
    });
  }

  async function makeAsset(projectId: string, prompt: string, aspectRatio: string) {
    const id = randomUUID();
    createdAssetIds.push(id);
    await prisma.asset.create({
      data: {
        id,
        projectId,
        kind: "CHARACTER_IMAGE",
        source: "GENERATED",
        provider: "openai",
        storageKey: `projects/${projectId}/characters/fake.png`,
        mime: "image/png",
        inputHash: "irrelevant-for-this-test",
        params: { prompt, aspectRatio },
        version: 1,
      },
    });
    return id;
  }

  it("finds a matching asset from the same user's OTHER project, by exact prompt + aspectRatio match", async () => {
    await makeProject(projectIdA, userId);
    await makeProject(projectIdB, userId);
    const sourceAssetId = await makeAsset(projectIdA, "a recurring narrator in a study", "1:1");

    const match = await findReusableImageAsset(prisma, {
      userId,
      kind: "CHARACTER_IMAGE",
      prompt: "a recurring narrator in a study",
      aspectRatio: "1:1",
    });

    expect(match?.sourceAssetId).toBe(sourceAssetId);
    expect(match?.storageKey).toBe(`projects/${projectIdA}/characters/fake.png`);
  });

  it("does not match a different user's asset, even with an identical prompt", async () => {
    await makeProject(otherUserProjectId, otherUserId);
    await makeAsset(otherUserProjectId, "a prompt only the other user has", "1:1");

    const match = await findReusableImageAsset(prisma, {
      userId,
      kind: "CHARACTER_IMAGE",
      prompt: "a prompt only the other user has",
      aspectRatio: "1:1",
    });

    expect(match).toBeNull();
  });

  it("does not match when the aspect ratio differs", async () => {
    await makeAsset(projectIdA, "a prompt with a mismatched aspect ratio", "1:1");

    const match = await findReusableImageAsset(prisma, {
      userId,
      kind: "CHARACTER_IMAGE",
      prompt: "a prompt with a mismatched aspect ratio",
      aspectRatio: "9:16",
    });

    expect(match).toBeNull();
  });

  it("returns null when the user has no projects at all", async () => {
    const match = await findReusableImageAsset(prisma, {
      userId: randomUUID(),
      kind: "CHARACTER_IMAGE",
      prompt: "anything",
      aspectRatio: "1:1",
    });
    expect(match).toBeNull();
  });
});
