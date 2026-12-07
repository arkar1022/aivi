import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { probeVideo } from "@storyreel/core";
import { prisma } from "@storyreel/db";

import { POST as kenBurns } from "./route";

vi.mock("../../../../../../auth", () => ({ auth: vi.fn() }));
import { auth } from "../../../../../../auth";
const mockAuth = vi.mocked(auth);

// Local dev values matching infra/docker-compose.yml's `minio` service --
// same precedent as videoClip.test.ts/sceneImage.test.ts.
process.env.S3_ENDPOINT ??= "http://localhost:9000";
process.env.S3_BUCKET ??= "storyreel";
process.env.S3_ACCESS_KEY ??= "storyreel";
process.env.S3_SECRET_KEY ??= "storyreel123";

// An 8x8 solid-color PNG, base64-encoded -- same fixture bytes
// videoClip.test.ts/sceneImage.test.ts use.
const FIXTURE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWPgEpHDihiGlgQA2BMPAd5/wNEAAAAASUVORK5CYII=",
  "base64",
);

/**
 * Route-handler integration test against live Postgres + MinIO (brief's
 * Command: `pnpm --filter @storyreel/web test`), same shape as
 * `scenes/[sid]/clip/upload/route.test.ts`.
 *
 * Covers the brief's Test/evidence line: 200 + persisted
 * Asset(kind="CLIP", source="FALLBACK") with real fetchable S3 bytes,
 * re-probed with `probeVideo` to assert duration matches `durationSec`;
 * 404 cross-user; 404 for a non-image-kind asset.
 */
describe("POST /api/projects/:id/media/ken-burns", () => {
  let userId: string;
  let projectId: string;
  let imageAssetId: string;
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
        title: "Task 4 ken-burns test project",
        status: "EDITING",
        layout: "LANDSCAPE",
        style: "2D cartoon",
        targetSeconds: 30,
        genre: "folk tale",
        audience: "kids",
        brief: "A test brief",
      },
    });

    const { createS3Client, s3Bucket } = await import("../../../../../../lib/s3");
    const { PutObjectCommand } = await import("@aws-sdk/client-s3");
    const s3 = createS3Client();
    const imageKey = `projects/${projectId}/media/fixture-reference.png`;
    await s3.send(
      new PutObjectCommand({ Bucket: s3Bucket(), Key: imageKey, Body: FIXTURE_PNG, ContentType: "image/png" }),
    );

    imageAssetId = randomUUID();
    await prisma.asset.create({
      data: {
        id: imageAssetId,
        projectId,
        sceneId: null,
        kind: "REFERENCE",
        source: "MANUAL_UPLOAD",
        storageKey: imageKey,
        mime: "image/png",
        width: 64,
        height: 64,
        inputHash: "fixture-reference-hash",
        params: {},
        version: 1,
      },
    });

    audioAssetId = randomUUID();
    await prisma.asset.create({
      data: {
        id: audioAssetId,
        projectId,
        sceneId: null,
        kind: "AUDIO",
        source: "MANUAL_UPLOAD",
        storageKey: `projects/${projectId}/media/fixture-audio.wav`,
        mime: "audio/wav",
        inputHash: "fixture-audio-hash",
        params: {},
        version: 1,
      },
    });
  });

  afterAll(async () => {
    await prisma.asset.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { id: projectId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("rejects an unauthenticated POST with 401", async () => {
    mockAuth.mockResolvedValueOnce(null as never);
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/media/ken-burns`, {
      method: "POST",
      body: JSON.stringify({ assetId: imageAssetId, durationSec: 3 }),
      headers: { "content-type": "application/json" },
    });

    const res = await kenBurns(req, { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(401);
  });

  it(
    "renders a real Ken Burns clip, persists a CLIP/FALLBACK Asset with fetchable S3 bytes whose probed duration matches durationSec (200)",
    async () => {
      mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);

      const durationSec = 3;
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/media/ken-burns`, {
        method: "POST",
        body: JSON.stringify({ assetId: imageAssetId, durationSec }),
        headers: { "content-type": "application/json" },
      });

      const res = await kenBurns(req, { params: Promise.resolve({ id: projectId }) });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(typeof body.assetId).toBe("string");

      const row = await prisma.asset.findUnique({ where: { id: body.assetId } });
      expect(row).not.toBeNull();
      expect(row?.kind).toBe("CLIP");
      expect(row?.source).toBe("FALLBACK");
      expect(row?.sceneId).toBeNull();
      expect(row?.projectId).toBe(projectId);

      const { createS3Client, s3Bucket } = await import("../../../../../../lib/s3");
      const s3 = createS3Client();
      const getRes = await s3.send(new GetObjectCommand({ Bucket: s3Bucket(), Key: row!.storageKey }));
      const chunks: Buffer[] = [];
      for await (const chunk of getRes.Body as AsyncIterable<Buffer | Uint8Array>) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const videoBytes = Buffer.concat(chunks);
      expect(videoBytes.length).toBeGreaterThan(0);

      const probe = await probeVideo(videoBytes);
      expect(Math.abs(probe.durationSec - durationSec)).toBeLessThanOrEqual(1);
    },
    30000,
  );

  it("returns 404 (not 403) when a second user requests another user's project", async () => {
    const otherUserId = randomUUID();
    await prisma.user.create({
      data: { id: otherUserId, email: `${otherUserId}@example.test`, role: "USER" },
    });
    try {
      mockAuth.mockResolvedValueOnce({ user: { id: otherUserId, role: "USER" } } as never);
      const req = new NextRequest(`http://localhost/api/projects/${projectId}/media/ken-burns`, {
        method: "POST",
        body: JSON.stringify({ assetId: imageAssetId, durationSec: 3 }),
        headers: { "content-type": "application/json" },
      });

      const res = await kenBurns(req, { params: Promise.resolve({ id: projectId }) });
      expect(res.status).toBe(404);
      const body = await res.json();
      expect(body.error).toBe("NOT_FOUND");
    } finally {
      await prisma.user.deleteMany({ where: { id: otherUserId } });
    }
  });

  it("returns 404 for a non-image-kind asset (AUDIO)", async () => {
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
    const req = new NextRequest(`http://localhost/api/projects/${projectId}/media/ken-burns`, {
      method: "POST",
      body: JSON.stringify({ assetId: audioAssetId, durationSec: 3 }),
      headers: { "content-type": "application/json" },
    });

    const res = await kenBurns(req, { params: Promise.resolve({ id: projectId }) });
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe("NOT_FOUND");
  });
});
