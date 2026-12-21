import { randomUUID } from "node:crypto";
import { PassThrough } from "node:stream";
import { z } from "zod";
import { ZipArchive } from "archiver";
import { S3Client } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import type { PrismaClient } from "@storyreel/db";
import { ProviderError, edlSchema } from "@storyreel/core";
import type { Edl, EdlSubtitleStyle } from "@storyreel/core";
import { safeAppendJobEvent, updateJobStatus } from "../lib/jobEvents";
import { logger } from "../lib/logger";
import { RedisPublisher } from "../lib/redisPubSub";
import { createS3Client, fetchAssetBytes, s3Bucket } from "../lib/s3";

/** Real ZIP payload (ARCHITECTURE.md §11 "enqueue ZIP" / §10 raw-ZIP export layout). */
export const zipPayloadSchema = z.object({
  jobId: z.string(),
  projectId: z.string(),
});
export type ZipPayload = z.infer<typeof zipPayloadSchema>;

export interface ZipDeps {
  prisma: PrismaClient;
  publisher: RedisPublisher;
  /** Injectable for tests; defaults to `createS3Client()` (points at MinIO locally). */
  s3?: S3Client;
}

export interface ProcessZipResult {
  assetId: string;
}

/** Zero-pads a scene's `index` to 3 digits per ARCHITECTURE.md §10's literal `scenes/001/` layout. */
function sceneDirName(index: number): string {
  return String(index + 1).padStart(3, "0");
}

/** Filesystem-safe slug for a character's `name` (ASCII letters/digits only, everything else -> `-`), used in `characters/c{NN}_{slug}.png`. */
function slugifyName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "character";
}

/** Extension inferred from an asset's `mime`, falling back to the kind's usual extension when the mime is unrecognized (never forces `.wav` onto non-WAV bytes, per the brief). */
function extensionForMime(mime: string, fallback: string): string {
  const map: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "video/mp4": "mp4",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
  };
  return map[mime] ?? fallback;
}

/** `HH:MM:SS,mmm` SRT timestamp. */
function formatSrtTimestamp(seconds: number): string {
  const totalMs = Math.max(0, Math.round(seconds * 1000));
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms, 3)}`;
}

/** `H:MM:SS.CC` ASS timestamp (centiseconds, single-digit hour -- libass's own convention). */
function formatAssTimestamp(seconds: number): string {
  const totalCs = Math.max(0, Math.round(seconds * 100));
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const s = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const m = totalMin % 60;
  const h = Math.floor(totalMin / 60);
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  return `${h}:${pad(m)}:${pad(s)}.${pad(cs)}`;
}

/** `#RRGGBB` -> ASS's `&HAABBGGRR` (alpha 00 = opaque), the format `PrimaryColour`/etc. expect. */
function hexToAssColor(hex: string): string {
  const match = /^#?([0-9a-fA-F]{6})$/.exec(hex);
  if (!match) return "&H00FFFFFF"; // opaque white fallback for an unrecognized color string
  const rr = match[1]!.slice(0, 2);
  const gg = match[1]!.slice(2, 4);
  const bb = match[1]!.slice(4, 6);
  return `&H00${bb}${gg}${rr}`.toUpperCase();
}

/** One `manifest.json` `scenes[].subClips[]` entry; file paths are archive paths (relative to the project-slug dir), `null` when no asset existed. `imageFile` only for a FRESH sub-clip. */
interface ManifestSubClip {
  order: number;
  durationSec: number;
  camera: string;
  imageSource: string;
  clipFile: string | null;
  imageFile?: string | null;
}

interface SubtitleCueLike {
  start: number;
  end: number;
  text: string;
  style: string;
}

/**
 * Same default style `renderEdl.ts` falls back to (duplicated here since
 * `DEFAULT_SUBTITLE_STYLE` isn't exported from `@storyreel/core`'s package
 * root -- adding that export is outside this task's Files allowed).
 */
const DEFAULT_SUBTITLE_STYLE: EdlSubtitleStyle = {
  font: "Noto Sans Myanmar",
  size: 42,
  color: "#FFFFFF",
  outline: 3,
  outlineColor: "#000000",
  position: "bottom",
};

function buildSrt(cues: SubtitleCueLike[]): string {
  return cues
    .map((cue, i) => `${i + 1}\n${formatSrtTimestamp(cue.start)} --> ${formatSrtTimestamp(cue.end)}\n${cue.text}\n`)
    .join("\n");
}

function buildAss(cues: SubtitleCueLike[], subtitleStyles: Record<string, EdlSubtitleStyle>): string {
  const styleNames = new Set<string>(["default", ...Object.keys(subtitleStyles), ...cues.map((c) => c.style)]);

  const styleLines = Array.from(styleNames).map((name) => {
    const style = subtitleStyles[name] ?? DEFAULT_SUBTITLE_STYLE;
    return `Style: ${name},${style.font},${style.size},${hexToAssColor(style.color)},&H000000FF,${hexToAssColor(style.outlineColor ?? "#000000")},&H64000000,0,0,0,0,100,100,0,0,1,${style.outline},0,2,10,10,10,1`;
  });

  const eventLines = cues.map(
    (cue) =>
      `Dialogue: 0,${formatAssTimestamp(cue.start)},${formatAssTimestamp(cue.end)},${cue.style || "default"},,0,0,0,,${cue.text.replace(/\n/g, "\\N")}`,
  );

  return [
    "[Script Info]",
    "Title: StoryReel export",
    "ScriptType: v4.00+",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    ...styleLines,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...eventLines,
    "",
  ].join("\n");
}

/** Parses one M4-persisted per-scene SRT buffer (`ttsFitCheck.ts`'s `buildSrt`: a single `001\nHH:MM:SS,mmm --> HH:MM:SS,mmm\ntext\n` cue) back into start/end seconds + text. */
function parseSceneSrt(content: string): { start: number; end: number; text: string } | null {
  const lines = content.trim().split("\n");
  if (lines.length < 2) return null;
  const timing = /(\d+):(\d+):(\d+),(\d+)\s*-->\s*(\d+):(\d+):(\d+),(\d+)/.exec(lines[1]!);
  if (!timing) return null;
  const toSec = (h: string, m: string, s: string, ms: string) =>
    Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000;
  const start = toSec(timing[1]!, timing[2]!, timing[3]!, timing[4]!);
  const end = toSec(timing[5]!, timing[6]!, timing[7]!, timing[8]!);
  const text = lines.slice(2).join("\n");
  return { start, end, text };
}

/**
 * Processes one `zip` queue ZIP job (ARCHITECTURE.md §10's raw-ZIP export
 * layout): loads `Project` + every `Character`/`Scene`/`Asset`/
 * `ReferenceImage` row for the project, plus `ProviderCredential` (non-secret
 * fields only, never `secretEnc`) and `UsageLedger` for the manifest's
 * `providers`/`costs` sections. Streams a real ZIP (archiver -> PassThrough
 * -> `@aws-sdk/lib-storage`'s `Upload`) built per §10's layout, persists
 * `Asset(kind="ZIP")` on completion, and appends the same RUNNING/SUCCEEDED/
 * FAILED JobEvent + SSE-publish contract as `render.ts` (Task 3), with
 * `"ZIP_READY"`/`"ZIP_FAILED"` standing in for render's own
 * `"RENDER_READY"`/`"RENDER_FAILED"`.
 *
 * `story/script_my.txt`/`story/script_en_prompts.txt` are DERIVED text files
 * (no such field exists on `Project.story`, see `storyPlan.ts`): the former
 * is every `Scene.voiceover` concatenated in `index` order, one
 * scene-numbered block per scene; the latter is every scene's
 * `imagePrompt` plus one line per sub-clip's `motionPrompt`/`camera`,
 * concatenated the same way (both written in
 * English per this project's established seeded-scene convention).
 *
 * `subtitles/full.srt`/`full.ass` prefer `Project.edl`'s `subtitle` track
 * (more complete/edited cue data) when an EDL exists; otherwise they're
 * built from each scene's own persisted `Asset(kind=SUBTITLE)` SRT content
 * (M4's `ttsFitCheck.ts`), in scene `index` order, re-numbered sequentially
 * -- each scene's own cue keeps its own self-relative timestamp (no EDL
 * timeline to reflow it onto).
 * Assuming: the no-EDL subtitle path doesn't shift per-scene cue timestamps
 * onto a running project timeline. Risk: with no EDL, `full.srt`'s cue times
 * read "duration of its own scene's VO", not "position in the final video".
 * Verify by: a later task deciding whether a no-EDL ZIP should instead
 * compute each scene's cumulative start offset from `Scene.durationSec`.
 */
export async function processZip(payload: ZipPayload, deps: ZipDeps): Promise<ProcessZipResult> {
  const { jobId, projectId } = payload;
  const { prisma, publisher } = deps;
  const s3 = deps.s3 ?? createS3Client();

  await safeAppendJobEvent(prisma, { jobId, level: "info", message: "RUNNING" });
  await updateJobStatus(prisma, { jobId, status: "RUNNING" });

  try {
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    const characters = await prisma.character.findMany({ where: { projectId }, orderBy: { order: "asc" } });
    const scenes = await prisma.scene.findMany({
      where: { projectId },
      orderBy: { index: "asc" },
      include: { subClips: { orderBy: { order: "asc" } } },
    });
    const assets = await prisma.asset.findMany({ where: { projectId } });
    const referenceImages = await prisma.referenceImage.findMany({ where: { projectId } });
    const usageLedger = await prisma.usageLedger.findMany({ where: { projectId } });
    const assetById = new Map(assets.map((a) => [a.id, a]));

    const providerIds = new Set<string>();
    for (const a of assets) if (a.provider) providerIds.add(a.provider);
    const credentials = providerIds.size
      ? await prisma.providerCredential.findMany({
          where: { provider: { in: Array.from(providerIds) } },
          select: { provider: true, label: true },
        })
      : [];

    // `archiver@8.0.0` rewrote its API: no `archiver("zip", opts)` factory
    // any more (the shape the brief's own "Confirmed dependencies" note
    // described) -- `new ZipArchive(opts)` is the real, verified-from-source
    // replacement (see `src/types/archiver.d.ts`'s own doc comment).
    const archive = new ZipArchive({ zlib: { level: 9 } });
    const passthrough = new PassThrough();
    archive.pipe(passthrough);

    const zipStorageKey = `projects/${projectId}/exports/${randomUUID()}.zip`;
    const upload = new Upload({
      client: s3,
      params: { Bucket: s3Bucket(), Key: zipStorageKey, Body: passthrough, ContentType: "application/zip" },
    });

    const archiveErrorPromise = new Promise<never>((_, reject) => archive.on("error", reject));
    // M8 Hardening fix-track-end finding 3 (test-rigor side effect): the
    // `buildAndUploadArchive()` failure path below calls `archive.destroy(buildErr)`,
    // which re-emits that same error on `archive`'s own `"error"` event --
    // rejecting `archiveErrorPromise` a second time, via a path that never
    // reaches the `Promise.race` near the end of this function that is its
    // only other consumer. Without a handler attached here, that becomes an
    // unhandled rejection (surfaced by this task's own new zip.ts failure
    // test). A no-op `.catch` on a second reference does not change
    // `archiveErrorPromise`'s behavior in the success-path `Promise.race`
    // below -- promises support multiple independent consumers.
    archiveErrorPromise.catch(() => {});

    // ARCHITECTURE.md §10's documented layout nests every entry under one
    // top-level `{project-slug}/` directory (not at the archive root).
    // `Project` has no `slug` field (only `Character.slug` does) -- derive
    // one from `title` (reusing `slugifyName`, already used for character
    // filenames below) plus the id's first 8 characters for uniqueness.
    const projectSlug = `${slugifyName(project.title)}-${project.id.slice(0, 8)}`;

    const manifestAssetMap: Record<string, string> = {};

    function append(name: string, content: Buffer | string) {
      archive.append(content, { name: `${projectSlug}/${name}` });
    }

    try {
      await buildAndUploadArchive();
    } catch (buildErr) {
      archive.destroy(buildErr instanceof Error ? buildErr : new Error(String(buildErr)));
      await upload.abort().catch(() => {});
      throw buildErr;
    }

    async function buildAndUploadArchive(): Promise<void> {
    // story/ ---------------------------------------------------------------
    append("story/story.json", JSON.stringify(project.story ?? {}, null, 2));

    const scriptMy = scenes
      .map((s) => `--- Scene ${sceneDirName(s.index)} ---\n${s.voiceover}\n`)
      .join("\n");
    append("story/script_my.txt", scriptMy);

    const scriptEnPrompts = scenes
      .map(
        (s) =>
          `--- Scene ${sceneDirName(s.index)} ---\nImage: ${s.imagePrompt}\n` +
          s.subClips
            .map((subClip) => `Sub-clip ${subClip.order}: ${subClip.motionPrompt} (${subClip.camera})\n`)
            .join(""),
      )
      .join("\n");
    append("story/script_en_prompts.txt", scriptEnPrompts);

    // characters/ ------------------------------------------------------------
    for (const [i, character] of characters.entries()) {
      if (!character.lockedAssetId) continue;
      const asset = assetById.get(character.lockedAssetId);
      if (!asset) continue;
      const bytes = await fetchAssetBytes(s3, asset.storageKey);
      const ext = extensionForMime(asset.mime, "png");
      const name = `characters/c${String(i + 1).padStart(2, "0")}_${slugifyName(character.name)}.${ext}`;
      append(name, bytes);
      manifestAssetMap[asset.id] = name;
    }

    // references/ --------------------------------------------------------
    for (const ref of referenceImages) {
      const bytes = await fetchAssetBytes(s3, ref.storageKey);
      const name = `references/${ref.id}.png`;
      append(name, bytes);
    }

    // scenes/ ----------------------------------------------------------
    const assetsBySceneId = new Map<string, typeof assets>();
    for (const a of assets) {
      if (!a.sceneId) continue;
      const list = assetsBySceneId.get(a.sceneId) ?? [];
      list.push(a);
      assetsBySceneId.set(a.sceneId, list);
    }

    function latestByKind(sceneAssets: typeof assets, kind: string) {
      return sceneAssets
        .filter((a) => a.kind === kind)
        .sort((a, b) => b.version - a.version)[0];
    }

    const subtitleCues: SubtitleCueLike[] = [];
    const manifestSubClipsBySceneId = new Map<string, ManifestSubClip[]>();

    for (const scene of scenes) {
      const dir = `scenes/${sceneDirName(scene.index)}`;
      const sceneAssets = assetsBySceneId.get(scene.id) ?? [];

      // A scene's own shared image takes never include a FRESH sub-clip's image.
      const selectedImage = scene.selectedImageId ? assetById.get(scene.selectedImageId) : undefined;
      const rawImage =
        (selectedImage?.kind === "SCENE_IMAGE" && selectedImage.subClipId === null ? selectedImage : undefined) ??
        latestByKind(
          sceneAssets.filter((a) => a.subClipId === null),
          "SCENE_IMAGE",
        );
      if (rawImage) {
        const bytes = await fetchAssetBytes(s3, rawImage.storageKey);
        const name = `${dir}/image.${extensionForMime(rawImage.mime, "png")}`;
        append(name, bytes);
        manifestAssetMap[rawImage.id] = name;
      }

      const processedImage = latestByKind(sceneAssets, "SCENE_IMAGE_PROCESSED");
      if (processedImage) {
        const bytes = await fetchAssetBytes(s3, processedImage.storageKey);
        const name = `${dir}/image_processed.${extensionForMime(processedImage.mime, "png")}`;
        append(name, bytes);
        manifestAssetMap[processedImage.id] = name;
      }

      const manifestSubClips: ManifestSubClip[] = [];
      for (const subClip of scene.subClips) {
        const subClipAssets = sceneAssets.filter((a) => a.subClipId === subClip.id);

        let clipFile: string | null = null;
        const clip =
          (subClip.selectedClipId ? assetById.get(subClip.selectedClipId) : undefined) ??
          latestByKind(subClipAssets, "CLIP");
        if (clip) {
          const bytes = await fetchAssetBytes(s3, clip.storageKey);
          clipFile = `${dir}/clip-${subClip.order}.${extensionForMime(clip.mime, "mp4")}`;
          append(clipFile, bytes);
          manifestAssetMap[clip.id] = clipFile;
        }

        let imageFile: string | null = null;
        if (subClip.imageSource === "FRESH") {
          const image =
            (subClip.selectedImageId ? assetById.get(subClip.selectedImageId) : undefined) ??
            latestByKind(subClipAssets, "SCENE_IMAGE");
          if (image) {
            const bytes = await fetchAssetBytes(s3, image.storageKey);
            imageFile = `${dir}/image-${subClip.order}.${extensionForMime(image.mime, "png")}`;
            append(imageFile, bytes);
            manifestAssetMap[image.id] = imageFile;
          }
        }

        manifestSubClips.push({
          order: subClip.order,
          durationSec: subClip.durationSec,
          camera: subClip.camera,
          imageSource: subClip.imageSource,
          clipFile,
          ...(subClip.imageSource === "FRESH" ? { imageFile } : {}),
        });
      }
      manifestSubClipsBySceneId.set(scene.id, manifestSubClips);

      const audio =
        (scene.selectedAudioId ? assetById.get(scene.selectedAudioId) : undefined) ?? latestByKind(sceneAssets, "AUDIO");
      if (audio) {
        const bytes = await fetchAssetBytes(s3, audio.storageKey);
        const name = `${dir}/voice.${extensionForMime(audio.mime, "wav")}`;
        append(name, bytes);
        manifestAssetMap[audio.id] = name;
      }

      append(
        `${dir}/prompts.json`,
        JSON.stringify(
          {
            imagePrompt: scene.imagePrompt,
            voiceover: scene.voiceover,
            subClips: scene.subClips.map((subClip) => ({
              order: subClip.order,
              motionPrompt: subClip.motionPrompt,
              camera: subClip.camera,
              imageSource: subClip.imageSource,
            })),
          },
          null,
          2,
        ),
      );

      // No-EDL subtitle fallback: this scene's own persisted SUBTITLE asset.
      const subtitleAsset = latestByKind(sceneAssets, "SUBTITLE");
      if (subtitleAsset) {
        const content = (await fetchAssetBytes(s3, subtitleAsset.storageKey)).toString("utf-8");
        const parsed = parseSceneSrt(content);
        if (parsed) subtitleCues.push({ ...parsed, style: "default" });
      }
    }

    // audio/music/ -----------------------------------------------------
    for (const asset of assets) {
      if (asset.kind !== "MUSIC") continue;
      const bytes = await fetchAssetBytes(s3, asset.storageKey);
      const name = `audio/music/${asset.id}.${extensionForMime(asset.mime, "mp3")}`;
      append(name, bytes);
      manifestAssetMap[asset.id] = name;
    }

    // subtitles/ -------------------------------------------------------
    let edl: Edl | null = null;
    if (project.edl != null) {
      const parsed = edlSchema.safeParse(project.edl);
      if (parsed.success) edl = parsed.data;
    }

    const cues: SubtitleCueLike[] = edl
      ? edl.tracks.subtitle.map((c) => ({ start: c.start, end: c.end, text: c.text, style: c.style }))
      : subtitleCues;
    const subtitleStyles = edl?.subtitleStyles ?? {};

    append("subtitles/full.srt", buildSrt(cues));
    append("subtitles/full.ass", buildAss(cues, subtitleStyles));

    // render/final.mp4 (only if an Asset(kind=RENDER) exists) -- latest
    // `version` first, same "latest take" convention `latestByKind` already
    // uses for scene-level assets, so a re-render after an edit doesn't
    // embed a stale prior RENDER row.
    const renderAsset = latestByKind(assets, "RENDER");
    if (renderAsset) {
      const bytes = await fetchAssetBytes(s3, renderAsset.storageKey);
      append("render/final.mp4", bytes);
      manifestAssetMap[renderAsset.id] = "render/final.mp4";
    }

    // manifest.json ------------------------------------------------------
    const seeds: Record<string, unknown> = {};
    for (const a of assets) {
      const seed = (a.params as Record<string, unknown> | null)?.["seed"];
      if (seed !== undefined && seed !== null) seeds[a.id] = seed;
    }

    const costsByProvider: Record<string, number> = {};
    for (const row of usageLedger) {
      const key = row.provider;
      costsByProvider[key] = (costsByProvider[key] ?? 0) + Number(row.costUsd);
    }

    const providerLabelsByProvider = new Map<string, Set<string>>();
    for (const cred of credentials) {
      const set = providerLabelsByProvider.get(cred.provider) ?? new Set<string>();
      set.add(cred.label);
      providerLabelsByProvider.set(cred.provider, set);
    }

    const manifest = {
      project: {
        id: project.id,
        title: project.title,
        layout: project.layout,
        style: project.style,
        stylePreset: project.stylePreset,
        targetSeconds: project.targetSeconds,
        genre: project.genre,
        audience: project.audience,
        tone: project.tone,
        language: project.language,
        voiceId: project.voiceId,
        speechRate: project.speechRate,
      },
      story: project.story ?? null,
      scenes: scenes.map((s) => ({
        index: s.index,
        durationSec: s.durationSec,
        setting: s.setting,
        subClips: manifestSubClipsBySceneId.get(s.id) ?? [],
      })),
      assets: manifestAssetMap,
      providers: Array.from(providerIds).map((provider) => ({
        provider,
        labels: Array.from(providerLabelsByProvider.get(provider) ?? []),
      })),
      seeds,
      costs: costsByProvider,
    };
    append("manifest.json", JSON.stringify(manifest, null, 2));

    await Promise.race([Promise.all([archive.finalize(), upload.done()]), archiveErrorPromise]);
    }

    const zipAsset = await prisma.asset.create({
      data: {
        id: randomUUID(),
        projectId,
        sceneId: null,
        kind: "ZIP",
        source: "GENERATED",
        storageKey: zipStorageKey,
        mime: "application/zip",
        inputHash: jobId,
        params: {},
        version: 1,
      },
    });

    await safeAppendJobEvent(prisma, { jobId, level: "info", message: "SUCCEEDED", data: { assetId: zipAsset.id } });
    await safeAppendJobEvent(prisma, { jobId, level: "info", message: "ZIP_READY", data: { assetId: zipAsset.id } });
    await updateJobStatus(prisma, { jobId, status: "SUCCEEDED" });
    await publisher.publishJobProgress({ projectId, type: "ZIP", status: "SUCCEEDED", assetId: zipAsset.id });

    return { assetId: zipAsset.id };
  } catch (err) {
    const errorCode = err instanceof ProviderError ? err.code : "UNKNOWN";
    const errorMessage = err instanceof Error ? err.message : String(err);

    await safeAppendJobEvent(prisma, { jobId, level: "error", message: "FAILED", data: { errorCode, errorMessage } });
    await safeAppendJobEvent(prisma, { jobId, level: "error", message: "ZIP_FAILED", data: { errorCode, errorMessage } });
    await updateJobStatus(prisma, { jobId, status: "FAILED", errorCode, errorMessage });

    try {
      await publisher.publishJobProgress({ projectId, type: "ZIP", status: "FAILED" });
    } catch (publishErr) {
      logger.error({ jobId, projectId, err: publishErr }, "FAILED progress publish failed");
    }

    throw err;
  }
}
