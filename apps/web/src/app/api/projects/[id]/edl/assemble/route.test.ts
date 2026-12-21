import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@storyreel/db";
import { assembleEdl } from "@storyreel/core";

import { POST as assembleRoute } from "./route";

vi.mock("../../../../../../auth", () => ({ auth: vi.fn() }));
import { auth } from "../../../../../../auth";
const mockAuth = vi.mocked(auth);

/**
 * Route-handler integration test against live Postgres (brief's Command:
 * `pnpm --filter @storyreel/web test`).
 *
 * Covers the brief's Test/evidence line for `edl/assemble`: 200 +
 * persisted-effect (assemble produces a real `Project.edl` matching
 * `assembleEdl`'s own output for the same inputs, and increments
 * `Project.version`), 404 cross-user, 404 for a foreign-project id.
 */
describe("POST /api/projects/:id/edl/assemble", () => {
  let userId: string;
  let projectId: string;
  let sceneId: string;
  let clipAssetId: string;
  let audioAssetId: string;

  beforeAll(async () => {
    userId = randomUUID();
    await prisma.user.create({
      data: { id: userId, email: `${userId}@example.test`, role: "USER" },
    });

    projectId = randomUUID();
    await prisma.project.create({
      data: {
        id: projectId,
        userId,
        title: "Task 2 assemble test project",
        status: "EDITING",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
      },
    });

    sceneId = randomUUID();
    await prisma.scene.create({
      data: {
        id: sceneId,
        projectId,
        index: 0,
        act: 1,
        durationSec: 5,
        characterSlugs: [],
        setting: "A forest clearing",
        voiceover: "hello world",
        imagePrompt: "p",
        motionPrompt: "m",
        shotType: "wide",
        mood: "neutral",
        imageStatus: "SUCCEEDED",
        clipStatus: "SUCCEEDED",
        audioStatus: "SUCCEEDED",
      },
    });

    clipAssetId = randomUUID();
    await prisma.asset.create({
      data: {
        id: clipAssetId,
        projectId,
        sceneId,
        kind: "CLIP",
        source: "GENERATED",
        storageKey: "key-clip",
        mime: "video/mp4",
        durationSec: 5,
        inputHash: "hash-clip",
        params: {},
        version: 1,
      },
    });

    audioAssetId = randomUUID();
    await prisma.asset.create({
      data: {
        id: audioAssetId,
        projectId,
        sceneId,
        kind: "AUDIO",
        source: "GENERATED",
        storageKey: "key-audio",
        mime: "audio/mpeg",
        durationSec: 3,
        inputHash: "hash-audio",
        params: {},
        version: 1,
      },
    });

    await prisma.scene.update({
      where: { id: sceneId },
      data: { selectedClipId: clipAssetId, selectedAudioId: audioAssetId },
    });
    await prisma.sceneSubClip.create({
      data: {
        id: randomUUID(),
        sceneId,
        order: 1,
        durationSec: 5,
        motionPrompt: "A gentle pan",
        camera: "pan_left",
        imageSource: "SCENE_IMAGE",
        clipStatus: "SUCCEEDED",
        selectedClipId: clipAssetId,
      },
    });
  });

  afterAll(async () => {
    await prisma.asset.deleteMany({ where: { projectId } });
    await prisma.scene.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("rejects an unauthenticated POST with 401", async () => {
    mockAuth.mockResolvedValueOnce(null as never);
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/edl/assemble`, {
      method: "POST",
    });

    const res = await assembleRoute(req, { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(401);
  });

  it("assembles the EDL from the project's scenes/assets, persists it, and increments version (200)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

    const before = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });

    const req = new NextRequest(`http://localhost/api/projects/${projectId}/edl/assemble`, {
      method: "POST",
    });
    const res = await assembleRoute(req, { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(200);
    const body = await res.json();

    // Expected output computed by calling assembleEdl directly with the
    // same scene/asset shapes the route itself read from Postgres.
    const expected = assembleEdl(
      { layout: "LANDSCAPE" },
      [
        {
          id: sceneId,
          projectId,
          index: 0,
          act: 1,
          durationSec: 5,
          characterSlugs: [],
          objectSlugs: [],
          setting: "A forest clearing",
          settingSlug: null,
          voiceover: "hello world",
          imagePrompt: "p",
          motionPrompt: "m",
          camera: null,
          shotType: "wide",
          mood: "neutral",
          sfxHint: null,
          continuityNote: null,
          onScreenText: null,
          imageStatus: "SUCCEEDED",
          clipStatus: "SUCCEEDED",
          audioStatus: "SUCCEEDED",
          selectedImageId: null,
          selectedClipId: clipAssetId,
          selectedAudioId: audioAssetId,
          subClips: [{ order: 1, selectedClipId: clipAssetId }],
        },
      ],
      [
        {
          id: clipAssetId,
          projectId,
          sceneId,
          characterId: null,
          kind: "CLIP",
          source: "GENERATED",
          provider: null,
          credentialId: null,
          storageKey: "key-clip",
          mime: "video/mp4",
          width: null,
          height: null,
          durationSec: 5,
          inputHash: "hash-clip",
          params: {},
          costUsd: null,
          version: 1,
          createdAt: new Date(),
        },
        {
          id: audioAssetId,
          projectId,
          sceneId,
          characterId: null,
          kind: "AUDIO",
          source: "GENERATED",
          provider: null,
          credentialId: null,
          storageKey: "key-audio",
          mime: "audio/mpeg",
          width: null,
          height: null,
          durationSec: 3,
          inputHash: "hash-audio",
          params: {},
          costUsd: null,
          version: 1,
          createdAt: new Date(),
        },
      ],
    );

    expect(body.edl).toEqual(expected.edl);
    expect(body.edl.tracks.video).toHaveLength(1);
    expect(body.edl.tracks.voice).toHaveLength(1);
    expect(body.warnings).toEqual(expected.warnings);
    expect(body.version).toBe(before.version + 1);

    const row = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    expect(row.edl).toEqual(expected.edl);
    expect(row.version).toBe(before.version + 1);
  });

  it("returns 404 (not 403) when a second user requests another user's project", async () => {
    const otherUserId = randomUUID();
    await prisma.user.create({
      data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" },
    });
    try {
      mockAuth.mockResolvedValueOnce({ user: { id: otherUserId, role: "USER" } } as never);
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/edl/assemble`, {
        method: "POST",
      });

      const res = await assembleRoute(req, { params: Promise.resolve({ id: projectId }) });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("NOT_FOUND");
    } finally {
      await prisma.user.deleteMany({ where: { id: otherUserId } });
    }
  });

  it("returns 404 for a project id that doesn't exist", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const foreignId = randomUUID();
    const req = new NextRequest(`http://localhost/api/projects/${foreignId}/edl/assemble`, {
      method: "POST",
    });

    const res = await assembleRoute(req, { params: Promise.resolve({ id: foreignId }) });
    expect(res.status).toBe(404);
  });
});
