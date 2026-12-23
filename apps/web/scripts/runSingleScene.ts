// One-off orchestration script (not part of the product) to run a single,
// hand-authored 30s scene through the real pipeline: no STORY_PLAN, no
// characters/objects, no SCENE_SCRIPT -- just one Project + one Scene +
// six 5s SceneSubClips, enqueued on the real BullMQ queues the real worker
// consumes, assembled into a real EDL (plus one licensed music track),
// and rendered to a real MP4 through the real RENDER job.
//
// Motion + voice are pinned to Meta Muse first; this script manually
// falls back to the existing auto ladder (scene image + fal/replicate/
// hf_space/Ken Burns, or edge-tts) per sub-clip / for audio if the Muse
// call fails, since the system itself doesn't chain a pinned provider
// into the auto ladder on its own.
import { randomUUID, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Queue } from "bullmq";
import IORedis from "ioredis";
import { prisma } from "@storyreel/db";
import { assembleEdl } from "@storyreel/core";
import type { Scene, Asset } from "@storyreel/core";
import type { EdlSceneInput } from "@storyreel/core/src/pipeline/assembleEdl";
import { createS3Client, s3Bucket } from "../src/lib/s3";
import { PutObjectCommand } from "@aws-sdk/client-s3";

const redis = new IORedis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: null });
const s3 = createS3Client();

const MUSIC_FILE =
  "/private/tmp/claude-501/-Users-arkar-Documents-AIViWork/61dcbe88-fe4e-4dec-8a4d-0aa2cbf4c500/scratchpad/scene30s/music.mp3";

const SCENE_VOICEOVER =
  "ပုဇွန်တောင်ဘက်က လမ်းကြားကျဉ်းကျဉ်းလေးထဲမှာ \u201cအရိပ်စင်\u201d ဆိုတဲ့ ဆိုင်းဘုတ်သံပြားဟောင်းလေး ချိတ်ဆွဲထားတာ နှစ်ပေါင်းသုံးဆယ်ကျော် ကြာခဲ့ပြီ။\n" +
  "ဆေးသားတွေ ဖောင်းကြွပြီး ကွာကျနေတဲ့ အပြာရောင်နောက်ခံပေါ်မှာ ရေးထားတဲ့ အဖြူရောင် စာလုံးတွေက နေဒဏ်မိုးဒဏ်ကြောင့် ခပ်မှိန်မှိန် ဖြစ်နေပြီဖြစ်ပေမဲ့ မိုးသားအုံ့တဲ့ ညနေခင်းတိုင်း လမ်းထဲဖြတ်သွားတဲ့ လူတွေကတော့ အဲဒီဆိုင်းဘုတ်ဟောင်းလေးကို မျက်စိကျနေကြဆဲပဲ။ သံချေးအနံ့နဲ့ မြောင်းဘေးက အင်္ဂတေစိုစွတ်နံ့ ရောထွေးနေတတ်တဲ့ ဒီလမ်းကြားလေးထဲမှာ အဘိုး ဦးဘသော် လက်ထက်ကတည်းက ဓာတ်ပုံဆိုင်လေးအဖြစ် ရပ်တည်ခဲ့တာ အခုဆိုရင် ဒီတစ်ပတ် သောကြာနေ့က နောက်ဆုံးရက်လို ဖြစ်နေခဲ့ပြီ။";

const STYLE = "cinematic documentary realism, muted teal and amber grade, soft overcast light, 35mm film grain, no on-screen text";

const SUBCLIPS: { camera: string; motionPrompt: string; imagePrompt: string }[] = [
  {
    camera: "wide establishing, static",
    motionPrompt: "Wide static shot down a narrow, damp back alley in a Yangon-style township at dusk, looking toward a faded blue signboard reading an old photo-studio name hanging crookedly on a wall, humid overcast light, very subtle drizzle haze drifting through frame",
    imagePrompt: `Wide establishing view down a narrow, damp back alley in a Yangon-style township at dusk, a faded blue photo-studio signboard hanging crookedly on the far wall, humid overcast light, tangled wires overhead, ${STYLE}`,
  },
  {
    camera: "slow push-in",
    motionPrompt: "Slow continuous push-in toward the weathered old signboard on the alley wall, camera gliding past a tangle of hanging electric wires and a rusted drainpipe, faint flicker of a distant streetlamp",
    imagePrompt: `Closer view of the weathered old blue signboard on the alley wall, framed past a tangle of hanging electric wires and a rusted drainpipe, a distant streetlamp glowing faintly, ${STYLE}`,
  },
  {
    camera: "extreme close-up, slight handheld sway",
    motionPrompt: "Extreme close-up on the signboard's peeling white lettering over bubbling, cracked blue paint, subtle handheld sway, dim reflected light catching the rust streaks",
    imagePrompt: `Extreme close-up on the old signboard's peeling white lettering over bubbling, cracked blue paint, rust streaks catching dim reflected light, ${STYLE}`,
  },
  {
    camera: "slow pan left to right",
    motionPrompt: "Slow pan across a damp concrete alley wall, rust-colored stains trailing down from a pipe joint, a shallow puddle on the ground faintly reflecting dim evening light",
    imagePrompt: `A damp concrete alley wall beside the signboard, rust-colored stains trailing down from a pipe joint, a shallow puddle on the ground faintly reflecting dim evening light, ${STYLE}`,
  },
  {
    camera: "medium shot, static",
    motionPrompt: "Static medium shot of an old shopfront beneath the signboard, wooden shutters half-closed, a single bare bulb glowing weakly inside, humid still air",
    imagePrompt: `Medium shot of an old shopfront beneath the signboard, wooden shutters half-closed, a single bare bulb glowing weakly inside, humid still air, ${STYLE}`,
  },
  {
    camera: "slow pull-back",
    motionPrompt: "Slow pull-back revealing the whole narrow alley again in fading evening light, faint mist in the air, the old signboard swaying almost imperceptibly on its hooks",
    imagePrompt: `Wide view of the whole narrow alley in fading evening light, faint mist in the air, the old signboard visible swaying on its hooks at the far end, ${STYLE}`,
  },
];

function getQueue(name: string) {
  return new Queue(name, { connection: redis });
}

async function waitForJob(jobId: string, label: string, timeoutMs = 20 * 60_000): Promise<"SUCCEEDED" | "FAILED"> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const job = await prisma.job.findUnique({ where: { id: jobId } });
    if (!job) throw new Error(`job ${jobId} (${label}) vanished`);
    if (job.status === "SUCCEEDED" || job.status === "FAILED") {
      console.log(`[job] ${label} -> ${job.status}${job.errorMessage ? ` (${job.errorCode}: ${job.errorMessage})` : ""}`);
      return job.status;
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error(`job ${jobId} (${label}) timed out`);
}

async function main() {
  const user = await prisma.user.findUnique({ where: { email: "user@storyreel.dev" } });
  if (!user) throw new Error("seeded user@storyreel.dev not found -- run `pnpm seed` first");

  const projectId = randomUUID();
  await prisma.project.create({
    data: {
      id: projectId,
      userId: user.id,
      title: "Ayeik Sin Alley -- single scene test",
      status: "SCENES_READY",
      layout: "PORTRAIT",
      style: STYLE,
      targetSeconds: 30,
      genre: "slice-of-life documentary",
      audience: "general",
      tone: "nostalgic, melancholic",
      brief: "A single atmospheric establishing scene of a faded old photo-studio signboard in a narrow back alley near Pazundaung, no characters.",
      language: "my-MM",
      voiceId: "my-MM-ThihaNeural",
      ttsEngine: "edge",
      imageProvider: "auto",
      motionProvider: "muse",
    },
  });
  console.log(`[setup] project ${projectId}`);

  const sceneId = randomUUID();
  await prisma.scene.create({
    data: {
      id: sceneId,
      projectId,
      index: 0,
      durationSec: 30,
      characterSlugs: [],
      objectSlugs: [],
      setting: "A narrow, humid back alley near Pazundaung, Yangon, overcast evening",
      settingSlug: "pazundaung_alley",
      voiceover: SCENE_VOICEOVER,
      imagePrompt: `${SUBCLIPS[0]!.motionPrompt}, ${STYLE}`,
      motionPrompt: SUBCLIPS[0]!.motionPrompt,
      shotType: "establishing",
      mood: "nostalgic, melancholic, quietly fading",
      sfxHint: "distant traffic hum, faint drizzle, occasional creak of tin roofing",
      imageStatus: "PENDING",
      clipStatus: "PENDING",
      audioStatus: "PENDING",
    },
  });

  const subClipIds: string[] = [];
  for (let i = 0; i < SUBCLIPS.length; i++) {
    const id = randomUUID();
    subClipIds.push(id);
    await prisma.sceneSubClip.create({
      data: {
        id,
        sceneId,
        order: i,
        durationSec: 5,
        motionPrompt: SUBCLIPS[i]!.motionPrompt,
        camera: SUBCLIPS[i]!.camera,
        imagePrompt: SUBCLIPS[i]!.imagePrompt,
        imageSource: "MUSE_DIRECT",
        clipStatus: "PENDING",
      },
    });
  }
  console.log(`[setup] scene ${sceneId} with ${subClipIds.length} sub-clips`);

  // --- TTS (edge-tts directly, Thiha voice -- user asked to drop Muse voice) ---
  const ttsQueue = getQueue("tts");
  const ttsJobId = randomUUID();
  await prisma.job.create({ data: { id: ttsJobId, projectId, sceneId, type: "TTS", status: "QUEUED", maxAttempts: 4, idempotencyKey: `TTS:${sceneId}` } });
  await ttsQueue.add("tts-job", { jobId: ttsJobId, projectId, sceneId });
  const ttsStatus = await waitForJob(ttsJobId, "TTS (edge-tts, Thiha)");
  if (ttsStatus === "FAILED") throw new Error("TTS failed on edge-tts");

  // --- Video clips (Muse first per sub-clip; scene-image + auto ladder fallback) ---
  const videoQueue = getQueue("video");
  const sceneImageQueue = getQueue("scene-image");

  const clipJobIdBySubClip = new Map<string, string>();
  for (const subClipId of subClipIds) {
    const jobId = randomUUID();
    clipJobIdBySubClip.set(subClipId, jobId);
    await prisma.job.create({ data: { id: jobId, projectId, sceneId, subClipId, type: "VIDEO_CLIP", status: "QUEUED", maxAttempts: 4, idempotencyKey: `VIDEO_CLIP:${subClipId}` } });
    await videoQueue.add("video-job", { jobId, projectId, sceneId, subClipId });
  }

  const clipStatuses = await Promise.all(
    subClipIds.map((subClipId, i) => waitForJob(clipJobIdBySubClip.get(subClipId)!, `clip ${i} (muse)`)),
  );
  const failedSubClipIds = subClipIds.filter((_, i) => clipStatuses[i] === "FAILED");

  if (failedSubClipIds.length > 0) {
    console.log(`[fallback] ${failedSubClipIds.length} Muse clip(s) failed -- generating one distinct image per sub-clip (FRESH) and retrying via the auto ladder`);

    // A distinct image per falling-back sub-clip (FRESH), not one shared
    // scene image -- a shared image is what produced "one image looping"
    // last run, since every Ken Burns clip panned/zoomed the same photo.
    await prisma.sceneSubClip.updateMany({ where: { id: { in: failedSubClipIds } }, data: { imageSource: "FRESH" } });
    for (const subClipId of failedSubClipIds) {
      const imgJobId = randomUUID();
      await prisma.sceneSubClip.update({ where: { id: subClipId }, data: { imageStatus: "QUEUED" } });
      await prisma.job.create({ data: { id: imgJobId, projectId, sceneId, subClipId, type: "SCENE_IMAGE", status: "QUEUED", maxAttempts: 4, idempotencyKey: `SCENE_IMAGE:${subClipId}` } });
      await sceneImageQueue.add("scene-image-job", { jobId: imgJobId, projectId, sceneId, subClipId });
      const imgStatus = await waitForJob(imgJobId, `sub-clip image (fallback) ${subClipId}`);
      if (imgStatus === "FAILED") throw new Error(`Fallback per-sub-clip image generation failed for ${subClipId}`);
    }

    await prisma.project.update({ where: { id: projectId }, data: { motionProvider: "auto" } });

    const retryJobIdBySubClip = new Map<string, string>();
    for (const subClipId of failedSubClipIds) {
      const jobId = randomUUID();
      retryJobIdBySubClip.set(subClipId, jobId);
      await prisma.job.create({ data: { id: jobId, projectId, sceneId, subClipId, type: "VIDEO_CLIP", status: "QUEUED", maxAttempts: 4, idempotencyKey: `VIDEO_CLIP:${subClipId}:${randomUUID()}` } });
      await videoQueue.add("video-job", { jobId, projectId, sceneId, subClipId, forceRegenerate: true });
    }
    const retryStatuses = await Promise.all(
      failedSubClipIds.map((subClipId, i) => waitForJob(retryJobIdBySubClip.get(subClipId)!, `clip retry ${i} (auto ladder)`)),
    );
    if (retryStatuses.some((s) => s === "FAILED")) {
      throw new Error("One or more clips failed on both Muse and the auto-ladder fallback (Ken Burns included)");
    }
  }

  // --- Upload the licensed music track as a project MUSIC asset ---
  const musicKey = `projects/${projectId}/music-uploads/${randomUUID()}-nostalgic-piano.mp3`;
  const musicBytes = readFileSync(MUSIC_FILE);
  await s3.send(new PutObjectCommand({ Bucket: s3Bucket(), Key: musicKey, Body: musicBytes, ContentType: "audio/mpeg" }));
  const musicAsset = await prisma.asset.create({
    data: {
      id: randomUUID(),
      projectId,
      sceneId: null,
      kind: "MUSIC",
      source: "MANUAL_UPLOAD",
      storageKey: musicKey,
      mime: "audio/mpeg",
      inputHash: createHash("sha256").update(musicKey).digest("hex"),
      params: { title: "Nostalgic Piano", artist: "AtlasAudio", source: "pixabay.com", license: "Pixabay Content License" },
      version: 1,
    },
  });
  console.log(`[music] uploaded as Asset ${musicAsset.id}`);

  // --- Assemble the EDL, then attach the music track ---
  const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
  const [sceneRows, assetRows] = await Promise.all([
    prisma.scene.findMany({ where: { projectId }, include: { subClips: { select: { order: true, selectedClipId: true }, orderBy: { order: "asc" } } } }),
    prisma.asset.findMany({ where: { projectId } }),
  ]);
  const scenes: EdlSceneInput[] = sceneRows.map((s) => ({ ...s, act: s.act ?? 0, shotType: (s.shotType ?? "medium") as Scene["shotType"], mood: s.mood ?? "" }));
  const assets: Asset[] = assetRows.map((a) => ({ ...a, params: a.params as Asset["params"], costUsd: a.costUsd == null ? null : Number(a.costUsd) }));
  const { edl, warnings } = assembleEdl({ layout: project.layout }, scenes, assets);
  if (warnings.length > 0) console.log("[edl] warnings:", warnings);

  edl.tracks.music.push({ id: randomUUID(), assetId: musicAsset.id, start: 0, end: 30, gainDb: -18, duckUnderVoice: true });

  await prisma.project.update({ where: { id: projectId, version: project.version }, data: { edl, version: { increment: 1 } } });
  console.log("[edl] assembled with music track attached");

  // --- Render ---
  const renderQueue = getQueue("render");
  const renderJobId = randomUUID();
  await prisma.job.create({ data: { id: renderJobId, projectId, type: "RENDER", status: "QUEUED", maxAttempts: 4, idempotencyKey: `RENDER:${projectId}` } });
  await renderQueue.add("render-job", { jobId: renderJobId, projectId, options: { includeMusic: true } });
  const renderStatus = await waitForJob(renderJobId, "RENDER", 30 * 60_000);
  if (renderStatus === "FAILED") throw new Error("Render job failed");

  const renderAsset = await prisma.asset.findFirstOrThrow({ where: { projectId, kind: "RENDER", inputHash: renderJobId } });
  console.log(`[done] projectId=${projectId} renderAssetId=${renderAsset.id} storageKey=${renderAsset.storageKey}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    redis.disconnect();
  });
