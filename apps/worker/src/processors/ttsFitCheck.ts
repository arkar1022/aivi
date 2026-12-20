import { randomUUID, createHash } from "node:crypto";
import { z } from "zod";
import type { S3Client } from "@aws-sdk/client-s3";
import type { PrismaClient } from "@storyreel/db";
import type { LLMProvider, ProviderContext } from "@storyreel/core";
import {
  MockLLMProvider,
  ProviderError,
  decideFitAction,
  normalizeBurmeseText,
  voFitSchema,
  buildVoFitterSystemPrompt,
  VO_PADDING_SEC,
  voMaxUnitsFor,
} from "@storyreel/core";
import { vo_unit_name } from "@storyreel/core/src/text/burmeseSyllables";
// Deep subpath import, not the package root -- same precedent as
// sceneImage.ts's own `runWithProviders` import (not yet re-exported from
// `@storyreel/core`'s package root; adding that export is outside this
// task's Files allowed).
import { runWithProviders } from "@storyreel/core/src/pipeline/runWithProviders";
import { safeAppendJobEvent, updateJobStatus } from "../lib/jobEvents";
import { logger } from "../lib/logger";
import { RedisPublisher } from "../lib/redisPubSub";
import { createS3Client, putObject } from "../lib/s3";
import { getTTSProviders } from "../providers/ttsProviders";
import { parseProviderId } from "../lib/usageLedger";

/** Real TTS payload (ARCHITECTURE.md §4.6 / §11 "enqueue TTS"). */
export const ttsFitCheckPayloadSchema = z.object({
  jobId: z.string(),
  projectId: z.string(),
  sceneId: z.string(),
  /** Set by `scenes/run/route.ts` when `force: true` -- skips the inputHash dedupe check below so a retry always produces new audio. */
  forceRegenerate: z.boolean().optional(),
});
export type TtsFitCheckPayload = z.infer<typeof ttsFitCheckPayloadSchema>;

export interface TtsFitCheckDeps {
  prisma: PrismaClient;
  publisher: RedisPublisher;
  /** Injectable for tests; defaults to `createS3Client()` (points at MinIO locally). */
  s3?: S3Client;
  /**
   * Injectable for tests; defaults to a fresh `MockLLMProvider()`. No real
   * OpenAI adapter this milestone (M2's established decision) -- the shorten
   * branch below queues its own schema-valid fixture onto whichever
   * instance is in play, same precedent as `storyPlan.ts`'s
   * `buildFixtureStoryPlan`.
   */
  llm?: LLMProvider;
}

export interface ProcessTtsFitCheckResult {
  assetId?: string;
  subtitleAssetId?: string;
  deduped: boolean;
}

/** ARCHITECTURE.md §6.1 "VO must end by `duration_sec − 0.3s`". */

/**
 * edge-tts never honors a wav request (Task 3's own finding) and Azure's
 * default output is compressed too -- mp3 end to end keeps both real
 * adapters and `MockTTSProvider` (whose fixture bytes are format-agnostic)
 * consistent, so this processor always requests mp3.
 */
const TTS_FORMAT = "mp3" as const;
const TTS_MIME = "audio/mpeg";

function providerContext(): ProviderContext {
  return {
    credential: {
      id: "mock-credential",
      provider: "mock",
      label: "mock",
      enabled: true,
      status: "HEALTHY",
      cooldownUntil: null,
      quotaResetAt: null,
      maxConcurrency: 1,
      inFlight: 0,
      dailyLimit: null,
      usedToday: 0,
      priority: 100,
      lastError: null,
      lastCheckedAt: null,
      meta: null,
      secret: "mock-secret",
    },
    signal: new AbortController().signal,
    log: {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
    },
  };
}

/** `HH:MM:SS,mmm`, the SRT timestamp format. */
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

/**
 * One SRT cue (`001`) spanning the final synthesis's whole utterance (first
 * word's start to last word's end, per the brief's Change line -- not one
 * cue per word), showing the *current* voiceover text (post-shorten, if
 * shortened; the original if not).
 */
function buildSrt(
  voiceover: string,
  words: { text: string; start: number; end: number }[],
  fallbackDurationSec: number,
): string {
  const start = words.length > 0 ? words[0]!.start : 0;
  const end = words.length > 0 ? words[words.length - 1]!.end : fallbackDurationSec;
  return `001\n${formatSrtTimestamp(start)} --> ${formatSrtTimestamp(end)}\n${voiceover}\n`;
}

/**
 * AGENT_PROMPTS.md §4's `vo_fit` schema, transcribed verbatim as the JSON
 * Schema object `LLMProvider#json` expects alongside its zod counterpart
 * (`voFitSchema`, which already validates the parsed result -- this object
 * is schema metadata passed through to the provider/fixture call, same
 * `schema`/`zod` pairing `storyPlan.ts` uses).
 */
const VO_FIT_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["voiceover"],
  properties: { voiceover: { type: "string" } },
};

/**
 * The fixture is used only when this processor is running with MockLLMProvider.
 * Burmese cannot safely be shortened at whitespace boundaries, so production
 * shortening uses the same strong OpenAI model as scene-script generation.
 */
function buildFixtureVoFit(voiceover: string, measuredSec: number, targetMaxSec: number): string {
  const ratio = Math.max(0.3, Math.min(0.95, (targetMaxSec / measuredSec) * 0.9));
  const words = voiceover.split(/\s+/).filter(Boolean);
  const keep = Math.max(1, Math.round(words.length * ratio));
  const shortened = words.slice(0, keep).join(" ");
  return shortened.length > 0 ? shortened : voiceover;
}

/**
 * Processes one `tts` queue TTS job: loads the `Scene` + `Project` (for
 * `language`, `voiceId`, `speechRate`), normalizes the voiceover (Task 1),
 * computes `inputHash` (voice + normalized text + the project's base
 * `speechRate`, same sha256-join-"|" convention as `sceneImage.ts`),
 * dedupe-checks `Asset(kind=AUDIO, sceneId, inputHash)` first (skipped when
 * `forceRegenerate`); else runs the §6.3 fit-strategy loop in-process
 * (`getTTSProviders` + `runWithProviders` to synthesize, `decideFitAction`
 * to choose the next step: re-synthesize at a bumped rate, call the
 * VO-Fitter on a shorten, or stop on `extend_scene`/`accept`/`accept_short`)
 * until the loop settles, then persists `Asset(kind=AUDIO)` +
 * `Asset(kind=SUBTITLE)` and sets `Scene.audioStatus`/`selectedAudioId`.
 */
export async function processTtsFitCheck(
  payload: TtsFitCheckPayload,
  deps: TtsFitCheckDeps,
): Promise<ProcessTtsFitCheckResult> {
  const { jobId, projectId, sceneId, forceRegenerate } = payload;
  const { prisma, publisher } = deps;
  const s3 = deps.s3 ?? createS3Client();
  const llm = deps.llm ?? new MockLLMProvider();

  await safeAppendJobEvent(prisma, { jobId, level: "info", message: "RUNNING" });
  await updateJobStatus(prisma, { jobId, status: "RUNNING" });

  try {
    const scene = await prisma.scene.findUniqueOrThrow({ where: { id: sceneId } });
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });

    const voice = project.voiceId;
    const baseRatePercent = project.speechRate;
    const targetMaxSec = scene.durationSec - VO_PADDING_SEC;

    const initialNormalized = normalizeBurmeseText(scene.voiceover).normalized;
    // Assuming: dedupe keys only on the *initial* voice/text/rate (before any
    // fit-strategy adjustment), same convention as sceneImage.ts computing
    // inputHash from its own initial inputs. Risk: a re-run after a prior
    // run's shorten always redoes the loop instead of hitting the dedupe
    // (the loop is deterministic under MockTTSProvider/fixtures, so the
    // result is stable). Verify by: a later task deciding whether the
    // post-shorten text should fold into a second cache key.
    const inputHash = createHash("sha256")
      .update([voice, initialNormalized, String(baseRatePercent)].join("|"))
      .digest("hex");

    const existingAsset = forceRegenerate
      ? null
      : await prisma.asset.findFirst({
          where: { sceneId, kind: "AUDIO", inputHash },
          orderBy: { version: "desc" },
        });

    if (existingAsset) {
      const existingSubtitle = await prisma.asset.findFirst({
        where: { sceneId, kind: "SUBTITLE", inputHash },
        orderBy: { version: "desc" },
      });

      await safeAppendJobEvent(prisma, {
        jobId,
        level: "info",
        message: "SUCCEEDED",
        data: { deduped: true, assetId: existingAsset.id },
      });
      await prisma.scene.update({
        where: { id: sceneId },
        data: {
          audioStatus: "SUCCEEDED",
          selectedAudioId: scene.selectedAudioId ?? existingAsset.id,
        },
      });
      await updateJobStatus(prisma, { jobId, status: "SUCCEEDED" });
      await publisher.publishJobProgress({ projectId, type: "TTS", status: "SUCCEEDED", sceneId });
      return { assetId: existingAsset.id, subtitleAssetId: existingSubtitle?.id, deduped: true };
    }

    const providers = await getTTSProviders(prisma, {}, project.ttsEngine);

    let currentVoiceover = scene.voiceover;
    let currentNormalized = initialNormalized;
    let loopRatePercent = 0;
    let shortenAttempts = 0;
    // Records which TTS engine actually produced the latest successful
    // synthesis (e.g. "myanmar_tts" or "edge"), so the persisted Asset/Job
    // can be labelled with the real engine instead of assuming whichever
    // one is first in the `providers` ladder -- matters once a project
    // selects `myanmar_tts` and it falls back to edge-tts mid-run.
    let usedTtsProviderId: string | null = null;

    const synthesizeOnce = () =>
      runWithProviders({
        jobKind: "tts",
        providers,
        call: async (provider) => {
          const result = await provider.synthesize(
            {
              text: currentNormalized,
              voice,
              ratePercent: baseRatePercent + loopRatePercent,
              format: TTS_FORMAT,
            },
            providerContext(),
          );
          usedTtsProviderId = provider.id;
          return result;
        },
      });

    let synthesis = await synthesizeOnce();

    // decideFitAction's own ladder (rate-up x2, shorten x2, then
    // extend_scene/accept_short) terminates within 5 iterations; this guard
    // is a defensive bound only, never expected to trip.
    for (let guard = 0; guard < 20; guard += 1) {
      const action = decideFitAction({
        measuredSec: synthesis.durationSec,
        targetMaxSec,
        ratePercent: loopRatePercent,
        shortenAttempts,
        // Always true, not an env read (M8 hardening Task 5 Part 2):
        // `assembleEdl.ts` (M6) already extends a scene whenever its clip is
        // shorter than `audioAsset.durationSec + VO_PADDING`, unconditionally,
        // entirely independent of this flag or of this loop's own decision --
        // and by the time this branch is reached, rate-up (x2) and shorten
        // (x2) are already exhausted either way, so `allowSceneExtend` never
        // changed how many cycles this loop attempts. The only thing the old
        // `ALLOW_SCENE_EXTEND` env gate controlled was which of two warn
        // JobEvents fired (`SCENE_EXTEND_NEEDED` vs `VO_BUDGET_EXCEEDED`) for
        // an outcome assembly handles the same way regardless. Since
        // assembly's real extend always runs, `SCENE_EXTEND_NEEDED` is the
        // honest message every time now, so the env-gated `accept_short`
        // fallback below is dead code, kept only as a defensive branch if
        // `decideFitAction`'s own ladder (packages/core, outside this task's
        // Files allowed) ever changes.
        allowSceneExtend: true,
      });

      if (action.kind === "accept") {
        break;
      }

      if (action.kind === "rate_up") {
        loopRatePercent = action.ratePercent;
        synthesis = await synthesizeOnce();
        continue;
      }

      if (action.kind === "shorten") {
        if (llm instanceof MockLLMProvider) {
          const fixtureVoiceover = buildFixtureVoFit(currentVoiceover, synthesis.durationSec, targetMaxSec);
          llm.queueResult({ voiceover: fixtureVoiceover });
        }

        const fitted = await llm.json(
          {
            system: buildVoFitterSystemPrompt().replace("{language_name}", project.language === "my-MM" ? "Burmese (Myanmar)" : project.language),
            // Bug fix: OpenAI's Responses API requires every `content` array
            // entry to carry a `type` discriminator (e.g. "input_text"); a
            // plain object with arbitrary keys (language_name, voiceover,
            // ...) is rejected outright with HTTP 400 "Missing required
            // parameter: input[0].content[0].type" -- confirmed by replaying
            // this exact shape directly against the API. storyPlan.ts and
            // sceneScript.ts already wrap their input this way; this call
            // never did, so every scene whose voiceover actually needed
            // shortening (over VO_MAX_UNITS_PER_SCENE) failed deterministically,
            // not intermittently -- retrying hit the identical malformed
            // request every time.
            input: [
              {
                type: "input_text",
                text: JSON.stringify({
                  language_name: project.language === "my-MM" ? "Burmese (Myanmar)" : project.language,
                  voiceover: currentVoiceover,
                  measured_seconds: synthesis.durationSec,
                  max_seconds: targetMaxSec,
                  max_units: voMaxUnitsFor(scene.durationSec),
                  unit_name: `Burmese ${vo_unit_name}`,
                  // Assuming: scene_context is the scene's own image_prompt
                  // only, not "+ previous/next voiceover for flow" (AGENT_
                  // PROMPTS.md §4's fuller description) -- gathering sibling
                  // scenes is an extra DB query this task's Goal line doesn't
                  // name. Risk: a shortened line may read slightly less
                  // continuous with neighbors. Verify by: a later continuity
                  // pass over generated subtitles.
                  scene_context: scene.imagePrompt,
                }),
              },
            ],
            schemaName: "vo_fit",
            schema: VO_FIT_JSON_SCHEMA,
            zod: voFitSchema,
          },
          providerContext(),
        );

        const oldVoiceover = currentVoiceover;
        // Never persist a model's clipped Burmese fragment. Assembly can
        // extend the scene to fit the original line, preserving narration.
        const fittedVoiceover = fitted.voiceover.trim();
        const completeBurmeseLine = project.language !== "my-MM" ||
          (/။$/u.test(fittedVoiceover) && !/(?:နဲ့|သလို|တဲ့|သော|သည့်|ပြီး|ပေမယ့်|ပေမဲ့|ကြောင့်|လို့|ဖို့|ရန်|အတွက်|ကို|က|မှ|မှာ|တော့|ထက်|အထိ|အဖြစ်|ထဲမှာ|အောက်မှာ|ပေါ်မှာ)$/u.test(fittedVoiceover.replace(/။$/u, "")));
        if (completeBurmeseLine && fittedVoiceover.length > 0) {
          currentVoiceover = fittedVoiceover;
        } else {
          await safeAppendJobEvent(prisma, {
            jobId,
            level: "warn",
            message: "VO_FIT_REJECTED_INCOMPLETE_BURMESE",
            data: { attempt: action.attempt },
          });
          await safeAppendJobEvent(prisma, {
            jobId,
            level: "warn",
            message: "SCENE_EXTEND_NEEDED",
            data: { measuredSec: synthesis.durationSec, targetMaxSec, reason: "The shortened Burmese line was incomplete; keeping the original narration." },
          });
          break;
        }
        currentNormalized = normalizeBurmeseText(currentVoiceover).normalized;
        shortenAttempts = action.attempt;

        await prisma.scene.update({ where: { id: sceneId }, data: { voiceover: currentVoiceover } });
        await safeAppendJobEvent(prisma, {
          jobId,
          level: "info",
          message: "VO_SHORTENED",
          data: { attempt: action.attempt, oldVoiceover, newVoiceover: currentVoiceover },
        });

        synthesis = await synthesizeOnce();
        continue;
      }

      if (action.kind === "extend_scene") {
        // M6's assembleEdl.ts now implements the real scene-extend (0.8x
        // playback, then hold-last-frame) at EDL-assembly time, always, off
        // its own requiredSec-vs-clipDuration comparison -- this JobEvent is
        // informational only (nothing left for FIT_CHECK itself to do);
        // persist the current (still-overrunning) audio as the take below,
        // same as this file used to do under the old "not implemented" note.
        await safeAppendJobEvent(prisma, {
          jobId,
          level: "warn",
          message: "SCENE_EXTEND_NEEDED",
          data: { measuredSec: synthesis.durationSec, targetMaxSec },
        });
        break;
      }

      // accept_short: give up gracefully, same flag-not-reject convention
      // as the existing VO_BUDGET_EXCEEDED warning (sceneScript.ts).
      await safeAppendJobEvent(prisma, {
        jobId,
        level: "warn",
        message: "VO_BUDGET_EXCEEDED",
        data: { measuredSec: synthesis.durationSec, targetMaxSec },
      });
      break;
    }

    const finalRatePercent = baseRatePercent + loopRatePercent;

    const audioStorageKey = `projects/${projectId}/scenes/${sceneId}/${inputHash}.mp3`;
    await putObject(audioStorageKey, synthesis.audio, TTS_MIME, { client: s3 });

    const lastAudioAsset = await prisma.asset.findFirst({
      where: { sceneId, kind: "AUDIO" },
      orderBy: { version: "desc" },
    });
    const version = (lastAudioAsset?.version ?? 0) + 1;

    const { provider: usedProvider, credentialId: usedCredentialId } = parseProviderId(usedTtsProviderId ?? "unknown");

    const audioAsset = await prisma.asset.create({
      data: {
        id: randomUUID(),
        projectId,
        sceneId,
        kind: "AUDIO",
        source: "GENERATED",
        provider: usedProvider,
        credentialId: usedCredentialId,
        storageKey: audioStorageKey,
        mime: TTS_MIME,
        durationSec: synthesis.durationSec,
        inputHash,
        params: { voiceId: voice, ratePercent: finalRatePercent, language: project.language },
        costUsd: null,
        version,
      },
    });

    const srt = buildSrt(currentVoiceover, synthesis.words, synthesis.durationSec);
    const subtitleStorageKey = `projects/${projectId}/scenes/${sceneId}/${inputHash}.srt`;
    await putObject(subtitleStorageKey, Buffer.from(srt, "utf-8"), "application/x-subrip", { client: s3 });

    const subtitleAsset = await prisma.asset.create({
      data: {
        id: randomUUID(),
        projectId,
        sceneId,
        kind: "SUBTITLE",
        source: "GENERATED",
        storageKey: subtitleStorageKey,
        mime: "application/x-subrip",
        inputHash,
        params: { voiceId: voice, ratePercent: finalRatePercent },
        costUsd: null,
        version,
      },
    });

    await prisma.scene.update({
      where: { id: sceneId },
      data: {
        audioStatus: "SUCCEEDED",
        selectedAudioId: forceRegenerate ? audioAsset.id : scene.selectedAudioId ?? audioAsset.id,
      },
    });

    await safeAppendJobEvent(prisma, {
      jobId,
      level: "info",
      message: "SUCCEEDED",
      data: { assetId: audioAsset.id, subtitleAssetId: subtitleAsset.id, provider: usedProvider },
    });
    await updateJobStatus(prisma, { jobId, status: "SUCCEEDED", provider: usedProvider, credentialId: usedCredentialId });
    await publisher.publishJobProgress({ projectId, type: "TTS", status: "SUCCEEDED", sceneId });

    return { assetId: audioAsset.id, subtitleAssetId: subtitleAsset.id, deduped: false };
  } catch (err) {
    const errorCode = err instanceof ProviderError ? err.code : "UNKNOWN";
    const errorMessage = err instanceof Error ? err.message : String(err);
    const retryAfterSec = err instanceof ProviderError ? err.retryAfterSec : undefined;

    await safeAppendJobEvent(prisma, {
      jobId,
      level: "error",
      message: "FAILED",
      data: { errorCode, errorMessage, retryAfterSec },
    });
    await updateJobStatus(prisma, { jobId, status: "FAILED", errorCode, errorMessage });

    try {
      await prisma.scene.update({ where: { id: sceneId }, data: { audioStatus: "FAILED" } });
    } catch (updateErr) {
      logger.error({ jobId, projectId, sceneId, err: updateErr }, "Scene.audioStatus FAILED update failed");
    }

    try {
      await publisher.publishJobProgress({ projectId, type: "TTS", status: "FAILED", sceneId, errorCode, errorMessage, retryAfterSec });
    } catch (publishErr) {
      logger.error({ jobId, projectId, sceneId, err: publishErr }, "FAILED progress publish failed");
    }

    throw err;
  }
}
