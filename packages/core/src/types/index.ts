// Public entry point for @storyreel/core's domain types.
// Each type here is `z.infer` of its matching Zod schema in ../schemas,
// which mirrors the Prisma models in packages/db/prisma/schema.prisma
// (transcribed from ARCHITECTURE.md §5).
export * from "../schemas";
export * from "../pipeline/sceneTiming";

// Provider interfaces + mock implementations (Task 3), re-exported here so
// apps/worker (Task 4) and apps/web can import them from the package root
// instead of reaching into @storyreel/core's internal src paths.
export * from "../providers/types";
export { MockLLMProvider } from "../providers/mock/mockLLMProvider";
export { MockImageProvider } from "../providers/mock/mockImageProvider";
export { MockVideoProvider } from "../providers/mock/mockVideoProvider";
export { MockTTSProvider } from "../providers/mock/mockTTSProvider";

// M3 Images: OpenAI Images API adapter and default model settings, plus the
// credential-scheduler primitives apps/worker's dispatcher uses.
export {
  DEFAULT_OPENAI_IMAGE_MODEL,
  DEFAULT_OPENAI_IMAGE_QUALITY,
  OpenAIImageProvider,
} from "../providers/openai/OpenAIImageProvider";
export type { OpenAIImageClient, OpenAIImageResponse } from "../providers/openai/OpenAIImageProvider";
export { DEFAULT_OPENAI_TEXT_MODEL, OpenAILLMProvider } from "../providers/openai/OpenAILLMProvider";
export type { OpenAILLMClient } from "../providers/openai/OpenAILLMProvider";
export { FallbackLLMProvider, resolveUsedLLMProviderId } from "../providers/FallbackLLMProvider";

// Retained as a standalone adapter for projects that explicitly opt back in;
// StoryReel's image pipeline now selects OpenAI Images API by default.
export { GeminiImageProvider } from "../providers/gemini/GeminiImageProvider";
export type { GeminiContentClient } from "../providers/gemini/GeminiImageProvider";
export { DEFAULT_GEMINI_TEXT_MODEL, GeminiLLMProvider } from "../providers/gemini/GeminiLLMProvider";
export type { GeminiLLMClient } from "../providers/gemini/GeminiLLMProvider";

// Free-tier image alternative to OpenAI Images: Cloudflare Workers AI's
// FLUX.1-schnell, ~10,000 free Neurons/day. No reference-image support
// (text-to-image only) and fixed 1024x1024 output -- `imageProviders.ts`
// still falls back to OpenAI for scenes with reference images, and the
// existing `cropResizeToSize` crop-to-fill step handles the square output.
export { DEFAULT_CLOUDFLARE_IMAGE_MODEL, CloudflareImageProvider } from "../providers/cloudflare/CloudflareImageProvider";
export type { CloudflareImageClient, CloudflareWorkersAIResponse } from "../providers/cloudflare/CloudflareImageProvider";

// Project-selectable Burmese voice alternative to edge-tts: a purpose-built
// Burmese TTS model (CC0) served from its public HF Space. See
// `ttsProviders.ts` for how `Project.ttsEngine` picks between this and
// edge-tts.
export { DEFAULT_MYANMAR_TTS_SPACE_ID, MyanmarTTSProvider } from "../providers/myanmarTts/MyanmarTTSProvider";
export type { MyanmarTTSClient } from "../providers/myanmarTts/MyanmarTTSProvider";

// Task 3 (M4 Voice): real TTSProvider adapters -- Azure Cognitive Services
// Speech (first rung of §8.3's audio fallback ladder) and edge-tts (second/
// last-resort rung) -- plus apps/worker's dispatcher (ttsProviders.ts) reuses
// the same CredentialScheduler/decrypt primitives exported above.
export { AzureTTSProvider, buildAzureSsml } from "../providers/azure/AzureTTSProvider";
export type { AzureSpeechClient } from "../providers/azure/AzureTTSProvider";
export { EdgeTTSProvider } from "../providers/edge/EdgeTTSProvider";
export type { EdgeSpeechClient } from "../providers/edge/EdgeTTSProvider";

// Task 4 (meta-muse-provider plan, track B): Muse Realtime Voice adapter --
// see `ttsProviders.ts` for how `Project.ttsEngine === "muse"` picks this
// over edge-tts/myanmar_tts.
export { MuseVoiceProvider } from "../providers/metaMuse/MuseVoiceProvider";
export type { MuseVoiceClient, MuseVoiceResult } from "../providers/metaMuse/MuseVoiceProvider";

// Task 1 (M5 Video): real VideoProvider adapters -- fal (first rung of
// §8.3's video fallback ladder), Replicate (second rung) and the HF Space
// pool (third rung, via @gradio/client) -- plus apps/worker's dispatcher
// (videoProviders.ts) reuses the same CredentialScheduler/decrypt
// primitives exported above.
export { FalVideoProvider } from "../providers/fal/FalVideoProvider";
export type { FalClient, FalVideoResult } from "../providers/fal/FalVideoProvider";
export { ReplicateVideoProvider } from "../providers/replicate/ReplicateVideoProvider";
export type { ReplicateClient, ReplicateVideoResult } from "../providers/replicate/ReplicateVideoProvider";
export {
  HF_SPACE_EXPECTED_PARAMETERS,
  HF_VIDEO_QUOTA_MINIMUM_SECONDS,
  HfSpaceVideoProvider,
  DEFAULT_HF_SPACE_ID,
} from "../providers/hfSpace/HfSpaceVideoProvider";
export type {
  HfSpaceApiInfo,
  HfSpaceClient,
  HfSpaceVideoResult,
  HfZeroGpuQuota,
} from "../providers/hfSpace/HfSpaceVideoProvider";
// meta-muse-provider plan, task 5: motion adapter, dispatched directly from
// `project.motionProvider === "muse"` (bypasses the fal/replicate/hf_space
// ladder above entirely -- a user choice, not a fourth fallback rung).
export { MuseVideoProvider } from "../providers/metaMuse/MuseVideoProvider";
export type { MuseVideoClient, MuseVideoResult } from "../providers/metaMuse/MuseVideoProvider";
// meta-muse-provider plan, task 3: image adapter, dispatched directly from
// `project.imageProvider === "muse"` (bypasses the cloudflare/openai
// fallback ladder entirely -- a user choice, not a fourth fallback rung).
export { MuseImageProvider } from "../providers/metaMuse/MuseImageProvider";
export type { MuseImageClient, MuseImageResult } from "../providers/metaMuse/MuseImageProvider";
export { CredentialScheduler, CredentialSchedulerRedisError } from "../pipeline/credentialScheduler";
export type {
  AcquireLease,
  AcquireOutcome,
  CandidateCredential,
  ReleaseResult,
} from "../pipeline/credentialScheduler";
export { decrypt, encrypt } from "../crypto";

// `callWithRepair` (Task 1, packages/core/src/pipeline/llmJsonWithRepair.ts)
// wasn't re-exported from the package root yet; Task 2 (M2 story) is its
// first real-processor caller (apps/worker/src/processors/storyPlan.ts).
export { callWithRepair } from "../pipeline/llmJsonWithRepair";
export type { LLMJsonRequest, CallWithRepairOpts } from "../pipeline/llmJsonWithRepair";

// Task 4 (M2 Story): §13's pricing config + estimate formula, re-exported
// so apps/web's estimate route can import from the package root.
export { PRICING, estimateProject } from "../pricing/pricing";
export type { EstimateProjectInput, EstimateProjectResult } from "../pricing/pricing";

// Task 2 (M3 Images): §7's media-size config + sharp-based image
// post-processing helpers, re-exported so Tasks 4 and 6 can import them
// from the package root.
export {
  IMAGE_ASPECT_RATIO_BY_LAYOUT,
  VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER,
} from "../media/sizes";
export type { PixelSize } from "../media/sizes";
export {
  cropResizeToSize,
  generateThumbnail,
  normalizeToPng,
} from "../media/imageProcessing";

// Task 2 (M5 Video): §4.5/§8.2's ffprobe step + §8.3's Ken Burns last-resort
// fallback, re-exported so apps/worker's video processor (a later M5 task)
// can import them from the package root.
export { probeVideo } from "../media/videoProbe";
export type { VideoProbeResult } from "../media/videoProbe";
export { renderKenBurns } from "../media/kenBurns";
export type { KenBurnsOptions } from "../media/kenBurns";

// Task 1 (M4 Voice): §6.2's Burmese text-normalisation pipeline, re-exported
// so apps/worker's TTS processor (a later M4 task) can import it from the
// package root.
// Task 3 (M8 Hardening): ARCHITECTURE.md §12's pre-generation moderation
// gate -- the `ModerationProvider` interface, its mock fixture, and the
// real OpenAI moderation adapter -- re-exported so apps/worker's dispatcher
// (moderationProviders.ts) and storyPlan.ts can import from the package root.
export { MockModerationProvider } from "../providers/mock/MockModerationProvider";
export { OpenAIModerationProvider } from "../providers/openai/OpenAIModerationProvider";
export type { OpenAIModerationClient } from "../providers/openai/OpenAIModerationProvider";

export { normalizeBurmeseText } from "../text/burmeseNormalize";
export type { BurmeseNormalizeResult } from "../text/burmeseNormalize";

// Task 2 (M4 Voice): §6.3's fit-strategy decision function, re-exported so
// apps/worker's FIT_CHECK processor (Task 4) can import it from the
// package root.
export { decideFitAction } from "../pipeline/fitStrategy";
export type { DecideFitActionInput, FitAction } from "../pipeline/fitStrategy";

// Task 1 (M6 Editor): §9's EDL JSON schema + the pure scene/asset ->
// EDL assembly function, re-exported so apps/web's `ASSEMBLE_EDL` step
// (§4.7) and later M6 tasks (timeline UI, render) can import from the
// package root.
export { edlSchema } from "../schemas/edl";
export type {
  Edl,
  EdlTransition,
  EdlVideoClip,
  EdlVoiceClip,
  EdlMusicClip,
  EdlSubtitleCue,
  EdlOverlay,
  EdlSubtitleStyle,
} from "../schemas/edl";
export { assembleEdl } from "../pipeline/assembleEdl";
export type { AssembleEdlResult } from "../pipeline/assembleEdl";

// Task 1 (M7 Export): §9's subtitle cue -> transparent PNG overlay
// renderer (sharp rasterizing an SVG <text> element, since this dev
// machine's FFmpeg has no ass/subtitles/drawtext filter), re-exported so
// a later M7 compositing task can import it from the package root.
export { renderSubtitleOverlayPng } from "../media/subtitleOverlay";

// Task 2 (M7 Export): §9/§10's single-pass FFmpeg `-filter_complex` EDL
// renderer (concat/xfade for video, adelay+amix for voice,
// sidechaincompress for ducking, overlay for Task 1's subtitle PNGs),
// re-exported so a later M7 export-route task can import it from the
// package root.
export { renderEdl } from "../media/renderEdl";
export type { RenderOptions } from "../media/renderEdl";

// Task 1 (Adapt-a-Story core): fixed REALISTIC/CARTOON baseline `style`
// text, seeded server-side at project creation (see
// apps/web/src/app/api/projects/route.ts) when the caller leaves `style`
// empty and `styleMode` isn't `CUSTOM`.
export { styleModes } from "../media/styleModes";
export type { StyleModeBaselineKey } from "../media/styleModes";
