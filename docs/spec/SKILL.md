---
name: storyreel-builder
description: Build StoryReel, a Next.js platform that turns a story brief and reference images into a narrated, animated video (OpenAI story → Gemini images → Wan 2.2 clips → Burmese TTS → editor → MP4/ZIP export). Use when implementing, extending or debugging any part of this platform.
---

# StoryReel Builder

You are building **StoryReel**: a user describes a story (layout, style, length, genre, brief, characters, reference images). An OpenAI model writes the story and a scene-by-scene plan. Gemini generates character sheets and scene images. Wan 2.2 animates each image into a ~5s clip. Microsoft neural TTS voices each scene in Burmese. The user fixes anything in a timeline editor and exports a full MP4 or a ZIP of raw assets.

## Read these first
- `references/ARCHITECTURE.md`: the system design, data model, pipeline, failure handling, API surface, edge cases and milestones. **It is the source of truth.** If something here conflicts with it, ARCHITECTURE.md wins.
- `references/AGENT_PROMPTS.md`: the runtime prompts, JSON schemas and model call examples the platform uses. Copy them into versioned prompt files and don't paraphrase them.

## Non-negotiables
1. **Official APIs only.** Use the Gemini API for images, OpenAI's Responses API for text, and official SDKs and endpoints for video and TTS. **Never** automate the consumer gemini.google.com web app or other UIs with a headless browser. The only browser-like integration allowed is the Gradio client for Hugging Face Spaces.
2. **Provider adapters.** Every external service implements one interface (below), and the pipeline knows only the interfaces.
3. **Credential pools.** Every provider can hold many credentials, each with health, cooldown, quota and concurrency limits. Leases go through Redis, and secrets are encrypted at rest and never reach the browser.
4. **Workers do the work.** Next.js handlers only validate, write to the DB and enqueue. All generation, FFmpeg and file I/O run in `apps/worker` on BullMQ.
5. **Nothing blocks the project.** Every asset slot (image, clip, audio) can be retried, edited and retried, uploaded manually, or replaced with a fallback. Edits mark downstream assets STALE and never delete them.
6. **Everything configurable.** Model ids, prices, sizes, budgets, chunk sizes and provider order all come from env or config tables, never literals.
7. **Burmese correctness.** Convert Zawgyi to Unicode, normalize numbers, measure VO in syllables, and ship the Noto Sans Myanmar font in the worker image. Test subtitle shaping.
8. **Validate all model output** with Zod after Structured Outputs. Repair once, then surface the error to the user.

## Repository layout
```
apps/web        Next.js App Router (UI, route handlers, SSE, admin)
apps/worker     BullMQ workers, scheduler, FFmpeg, providers runtime
packages/core   types, zod schemas, prompts/, providers/, pipeline/, pricing, edl
packages/db     Prisma schema + client
infra/          docker-compose (postgres, redis, minio), worker Dockerfile (ffmpeg + fonts)
```

## Provider interfaces (packages/core/providers)
```ts
export interface ProviderContext { credential: DecryptedCredential; signal: AbortSignal; log: Logger; }

export interface ImageProvider {
  id: string;                                   // "gemini"
  generate(req: {
    prompt: string; refs: { label: string; mime: string; data: Buffer }[];
    aspectRatio: "16:9" | "9:16" | "1:1"; size?: "1K" | "2K"; seed?: number;
  }, ctx: ProviderContext): Promise<{ image: Buffer; mime: string; meta: Record<string, unknown>; costUsd?: number }>;
}

export interface VideoProvider {
  id: string;                                   // "fal" | "replicate" | "hf_space"
  sizes: Record<"landscape" | "portrait" | "square", { w: number; h: number }>;
  generate(req: {
    image: Buffer; prompt: string; negativePrompt: string;
    durationSec: number; steps?: number; seed?: number;
  }, ctx: ProviderContext): Promise<{ video: Buffer; seed?: number; meta: Record<string, unknown>; costUsd?: number }>;
  checkContract?(ctx: ProviderContext): Promise<void>;   // throws CONTRACT_CHANGED
}

export interface TTSProvider {
  id: string;                                   // "azure" | "edge"
  synthesize(req: { text: string; voice: string; ratePercent: number; format: "wav" | "mp3" },
    ctx: ProviderContext): Promise<{ audio: Buffer; durationSec: number; words: { text: string; start: number; end: number }[] }>;
}

export interface LLMProvider {
  id: string;                                   // "openai"
  json<T>(req: { system: string; input: unknown[]; schemaName: string; schema: object; zod: ZodType<T> },
    ctx: ProviderContext): Promise<T>;
}

export class ProviderError extends Error {
  constructor(public code: "RATE_LIMITED" | "QUOTA_EXHAUSTED" | "PROVIDER_UNAVAILABLE" | "AUTH_INVALID" |
    "SAFETY_BLOCKED" | "BAD_INPUT" | "CONTRACT_CHANGED" | "OUTPUT_INVALID" | "BUDGET_EXCEEDED" | "CANCELLED",
    message: string, public retryAfterSec?: number) { super(message); }
}
```
Every adapter must turn raw provider errors into `ProviderError` codes. The retry, fallback and credential logic lives in one place, `pipeline/runWithProviders.ts`, not in adapters.

## Environment variables
```
DATABASE_URL=            REDIS_URL=            MASTER_KEY=            # 32-byte base64 for AES-GCM
S3_ENDPOINT=  S3_BUCKET=  S3_ACCESS_KEY=  S3_SECRET_KEY=  S3_PUBLIC_BASE=
AUTH_SECRET=  AUTH_URL=
OPENAI_API_KEY=  OPENAI_MODEL=  OPENAI_MODEL_FALLBACK=  OPENAI_QA_MODEL=
GEMINI_API_KEYS=key1,key2           GEMINI_IMAGE_MODEL=gemini-3.1-flash-image   GEMINI_IMAGE_MODEL_PRO=gemini-3-pro-image
VIDEO_PROVIDER_ORDER=fal,replicate,hf_space
FAL_KEYS=  REPLICATE_TOKENS=
HF_TOKENS=tok1,tok2                 HF_SPACE_ID=zerogpu-aoti/wan2-2-fp8da-aoti-faster   # prefer your own duplicate
TTS_PROVIDER_ORDER=azure,edge       AZURE_SPEECH_KEYS=  AZURE_SPEECH_REGION=
DEFAULT_VOICE=my-MM-NilarNeural
SCENE_SECONDS=5  SCENE_CHUNK=15  MAX_CHARACTERS=10  MAX_VIDEO_SECONDS=600
VO_MAX_UNITS=14  VO_PADDING_SEC=0.3  ALLOW_SCENE_EXTEND=true  AUTO_QA_RETRY=false
DEFAULT_BUDGET_CAP_USD=20
SENTRY_DSN=
MOCK_PROVIDERS=false               # true = fixture providers for dev/tests
```
Env credentials are upserted into `ProviderCredential` at boot. Admins can then add or remove credentials in the admin UI.

## Build order (each milestone ends green)
Follow ARCHITECTURE.md §15. For each milestone:
1. Write or extend the Prisma schema and Zod types first.
2. Implement behind interfaces, with a **mock provider** for every real one (`MOCK_PROVIDERS=true` returns fixture images, clips and audio after a delay, and can inject errors). The whole pipeline must run end to end on mocks before any paid API is wired in.
3. Add tests:
   - unit tests (schemas, scheduler, syllable counter, Zawgyi detection, EDL to FFmpeg graph builder)
   - integration tests with mocks (a full project of 12 scenes, injected 429s, safety blocks, an exhausted credential pool, a worker crash during a lease)
   - one manual smoke test per real provider
4. Update `docs/STATUS.md` with what works, what's mocked and any known gaps.

## Definition of done (whole product)
- A 60-second portrait Burmese story goes from setup to MP4 with zero manual steps when providers are healthy.
- With one provider forced down, the project still completes through fallbacks, and the UI shows which provider produced each asset.
- Any single asset can be retried, prompt-edited, uploaded or swapped for an earlier take, and staleness propagates correctly.
- The admin can add, test, disable and remove credentials for every provider and sees live status, in-flight count, usage and quota reset times.
- The cost estimate is shown before generation, and the budget cap stops spending.
- The raw ZIP matches ARCHITECTURE.md §10, and the MP4 has correctly shaped Burmese subtitles.
- Mobile-friendly wizard and generation board.

## Working style
- Small PRs per feature, typed end to end, no `any` in core.
- When a fact about an external API is uncertain (field names, limits, prices), check the provider's current docs and record the version or date in a code comment. Don't guess.
- Ask the product owner before changing anything in "Non-negotiables" or the data model's state machine.
