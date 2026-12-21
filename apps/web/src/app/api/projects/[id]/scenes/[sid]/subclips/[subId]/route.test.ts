import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@storyreel/db";
import { PATCH } from "./route";
import { PATCH as patchScene } from "../../route";
import { POST as selectClip } from "./clip/select/route";
import { POST as retryClip } from "./clip/retry/route";
import { POST as selectImage } from "./image/select/route";
import { POST as retryImage } from "./image/retry/route";
import { POST as uploadClip } from "./clip/upload/route";
import { POST as uploadImage } from "./image/upload/route";
import { getSceneImageQueue, getVideoQueue } from "../../../../../../../../lib/queueClient";

vi.mock("../../../../../../../../auth", () => ({ auth: vi.fn() }));
vi.mock("../../../../../../../../lib/s3", () => ({ presignPutUrl: vi.fn(async () => "http://localhost/upload") }));
import { auth } from "../../../../../../../../auth";
const mockAuth = vi.mocked(auth);

describe("scene subclip routes", () => {
  const userId = randomUUID();
  const otherUserId = randomUUID();
  const projectId = randomUUID();
  const otherProjectId = randomUUID();
  const sceneId = randomUUID();
  const sharedId = randomUUID();
  const freshId = randomUUID();
  const otherSceneId = randomUUID();
  const otherSubId = randomUUID();

  function params(subId = sharedId, id = projectId, sid = sceneId) {
    return { params: Promise.resolve({ id, sid, subId }) };
  }
  function request(path: string, body?: unknown, method = "POST") {
    return new NextRequest(`http://localhost${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  }
  function asset(scene: string, subClip: string, kind: "CLIP" | "SCENE_IMAGE", source: "GENERATED" | "FALLBACK" = "GENERATED") {
    return prisma.asset.create({ data: { id: randomUUID(), projectId, sceneId: scene, subClipId: subClip, kind, source, storageKey: randomUUID(), mime: kind === "CLIP" ? "video/mp4" : "image/png", inputHash: randomUUID(), params: {}, version: 1 } });
  }

  beforeAll(async () => {
    await prisma.user.createMany({ data: [userId, otherUserId].map((id) => ({ id, email: `${id}@example.test`, role: "USER" })) });
    for (const [id, owner] of [[projectId, userId], [otherProjectId, otherUserId]] as const) {
      await prisma.project.create({ data: { id, userId: owner, title: "Subclip route test", status: "SCENES_READY", layout: "LANDSCAPE", style: "2D cartoon", targetSeconds: 20, genre: "folk tale", audience: "kids", brief: "Test" } });
    }
    await prisma.scene.createMany({ data: [
      { id: sceneId, projectId, index: 0, durationSec: 10, characterSlugs: [], setting: "forest", voiceover: "Hello", imagePrompt: "forest", motionPrompt: "pan", imageStatus: "SUCCEEDED", clipStatus: "PENDING", audioStatus: "PENDING" },
      { id: otherSceneId, projectId: otherProjectId, index: 0, durationSec: 5, characterSlugs: [], setting: "hill", voiceover: "Hi", imagePrompt: "hill", motionPrompt: "tilt", imageStatus: "PENDING", clipStatus: "PENDING", audioStatus: "PENDING" },
    ] });
    await prisma.sceneSubClip.createMany({ data: [
      { id: sharedId, sceneId, order: 0, durationSec: 5, motionPrompt: "pan", camera: "wide", imageSource: "SCENE_IMAGE", clipStatus: "PENDING" },
      { id: freshId, sceneId, order: 1, durationSec: 5, motionPrompt: "tilt", camera: "close", imageSource: "FRESH", imagePrompt: "river", imageStatus: "PENDING", clipStatus: "PENDING" },
      { id: otherSubId, sceneId: otherSceneId, order: 0, durationSec: 5, motionPrompt: "tilt", camera: "wide", imageSource: "SCENE_IMAGE", clipStatus: "PENDING" },
    ] });
    mockAuth.mockResolvedValue({ user: { id: userId, role: "USER" } } as never);
  });

  afterAll(async () => {
    await prisma.jobEvent.deleteMany({ where: { job: { projectId: { in: [projectId, otherProjectId] } } } });
    await prisma.job.deleteMany({ where: { projectId: { in: [projectId, otherProjectId] } } });
    await prisma.asset.deleteMany({ where: { projectId } });
    await prisma.sceneSubClip.deleteMany({ where: { sceneId: { in: [sceneId, otherSceneId] } } });
    await prisma.scene.deleteMany({ where: { id: { in: [sceneId, otherSceneId] } } });
    await prisma.project.deleteMany({ where: { id: { in: [projectId, otherProjectId] } } });
    await prisma.user.deleteMany({ where: { id: { in: [userId, otherUserId] } } });
    await prisma.$disconnect();
    await getSceneImageQueue().close();
    await getVideoQueue().close();
  });

  it("requires ownership and the scene/subclip pair", async () => {
    mockAuth.mockResolvedValueOnce(null as never);
    expect((await PATCH(request("/", { camera: "pan_left" }, "PATCH"), params())).status).toBe(401);
    expect((await PATCH(request("/", { camera: "pan_left" }, "PATCH"), params(otherSubId))).status).toBe(404);
    expect((await selectClip(request("/", { assetId: "x" }), params(sharedId, otherProjectId))).status).toBe(404);
  });

  it("rejects a camera outside the camera-move enum", async () => {
    const res = await PATCH(request("/", { camera: "wide" }, "PATCH"), params());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("VALIDATION_ERROR");
  });

  it("stales only the edited subclip and clears the EDL", async () => {
    const clip = await asset(sceneId, sharedId, "CLIP");
    await prisma.sceneSubClip.update({ where: { id: sharedId }, data: { selectedClipId: clip.id, clipStatus: "SUCCEEDED" } });
    const res = await PATCH(request("/", { motionPrompt: "zoom" }, "PATCH"), params());
    expect(res.status).toBe(200);
    const [shared, fresh] = await Promise.all([prisma.sceneSubClip.findUniqueOrThrow({ where: { id: sharedId } }), prisma.sceneSubClip.findUniqueOrThrow({ where: { id: freshId } })]);
    expect(shared.selectedClipId).toBeNull();
    expect(shared.clipStatus).toBe("STALE");
    expect(fresh.clipStatus).toBe("PENDING");
    expect((await PATCH(request("/", { imagePrompt: "bad" }, "PATCH"), params())).status).toBe(400);
  });

  it("selects only a take from the addressed subclip", async () => {
    const own = await asset(sceneId, sharedId, "CLIP");
    const wrong = await asset(sceneId, freshId, "CLIP");
    expect((await selectClip(request("/", { assetId: wrong.id }), params())).status).toBe(404);
    const res = await selectClip(request("/", { assetId: own.id }), params());
    expect(res.status).toBe(200);
    expect((await prisma.sceneSubClip.findUniqueOrThrow({ where: { id: sharedId } })).selectedClipId).toBe(own.id);
  });

  it("edits and selects fresh images without changing the shared image", async () => {
    const image = await asset(sceneId, freshId, "SCENE_IMAGE");
    expect((await selectImage(request("/", { assetId: image.id }), params(sharedId))).status).toBe(404);
    expect((await selectImage(request("/", { assetId: image.id }), params(freshId))).status).toBe(200);
    expect((await PATCH(request("/", { imagePrompt: "new river" }, "PATCH"), params(freshId))).status).toBe(200);
    const fresh = await prisma.sceneSubClip.findUniqueOrThrow({ where: { id: freshId } });
    expect(fresh.imageStatus).toBe("STALE");
    expect(fresh.selectedImageId).toBeNull();
    expect((await prisma.scene.findUniqueOrThrow({ where: { id: sceneId } })).imageStatus).toBe("SUCCEEDED");
  });

  it("stales shared-image clips after a scene image prompt edit", async () => {
    const sharedClip = await asset(sceneId, sharedId, "CLIP");
    const freshClip = await asset(sceneId, freshId, "CLIP");
    await prisma.sceneSubClip.update({ where: { id: sharedId }, data: { selectedClipId: sharedClip.id, clipStatus: "SUCCEEDED" } });
    await prisma.sceneSubClip.update({ where: { id: freshId }, data: { selectedClipId: freshClip.id, clipStatus: "SUCCEEDED" } });
    const res = await patchScene(request("/", { imagePrompt: "new forest" }, "PATCH"), { params: Promise.resolve({ id: projectId, sid: sceneId }) });
    expect(res.status).toBe(200);
    const [shared, fresh] = await Promise.all([prisma.sceneSubClip.findUniqueOrThrow({ where: { id: sharedId } }), prisma.sceneSubClip.findUniqueOrThrow({ where: { id: freshId } })]);
    expect([shared.clipStatus, shared.selectedClipId]).toEqual(["STALE", null]);
    expect([fresh.clipStatus, fresh.selectedClipId]).toEqual(["SUCCEEDED", freshClip.id]);
  });

  it("queues forced jobs for one subclip", async () => {
    const clipRes = await retryClip(request("/"), params());
    const imageRes = await retryImage(request("/", {}), params(freshId));
    expect(clipRes.status).toBe(202);
    expect(imageRes.status).toBe(202);
    const jobs = await prisma.job.findMany({ where: { projectId, subClipId: { in: [sharedId, freshId] } } });
    expect(jobs.map((job) => [job.type, job.subClipId])).toEqual(expect.arrayContaining([["VIDEO_CLIP", sharedId], ["SCENE_IMAGE", freshId]]));
  });

  it("applies the budget gate to retries", async () => {
    await prisma.project.update({ where: { id: projectId }, data: { budgetCapUsd: 0 } });
    expect((await retryClip(request("/"), params())).status).toBe(402);
    await prisma.project.update({ where: { id: projectId }, data: { budgetCapUsd: null } });
  });

  it("presigns uploads with the correct subclip scope", async () => {
    expect((await uploadClip(request("/", { filename: "../bad.mp4", mime: "video/mp4" }), params())).status).toBe(400);
    const clipRes = await uploadClip(request("/", { filename: "take.mp4", mime: "video/mp4" }), params());
    expect(clipRes.status).toBe(200);
    const clip = await prisma.asset.findUniqueOrThrow({ where: { id: (await clipRes.json()).assetId } });
    expect([clip.kind, clip.subClipId, clip.source]).toEqual(["CLIP", sharedId, "MANUAL_UPLOAD"]);
    expect((await uploadImage(request("/", { filename: "still.png", mime: "image/png", width: 1280, height: 720 }), params(sharedId))).status).toBe(404);
    const imageRes = await uploadImage(request("/", { filename: "still.png", mime: "image/png", width: 1280, height: 720 }), params(freshId));
    expect(imageRes.status).toBe(200);
    const image = await prisma.asset.findUniqueOrThrow({ where: { id: (await imageRes.json()).assetId } });
    expect([image.kind, image.subClipId, image.source]).toEqual(["SCENE_IMAGE", freshId, "MANUAL_UPLOAD"]);
  });
});
