# StoryReel — System Overview

> This is the current, code-verified picture of the system. `docs/spec/ARCHITECTURE.md` is the
> original design spec from early development and is kept for historical context, but several of
> its decisions have since evolved — each is called out below where it does. `docs/STATUS.md` is a
> separate build/milestone log, not an architecture doc. Diagrams are [Mermaid](https://mermaid.js.org/);
> GitHub, VS Code's built-in Markdown preview, and most Markdown viewers render them inline.

## What it does

StoryReel turns a story brief and a handful of reference photos into a narrated, animated short
video — Burmese voice-over first, but language-configurable. A user describes a story, locks in
AI-generated character (and recurring prop/vehicle/location) reference images, reviews an
AI-written scene-by-scene script, and the system generates a scene image, an animated video clip,
and narrated voice-over for every scene, assembles them into an editable timeline, and exports a
finished MP4 or a ZIP of every raw asset. Every external AI call (LLM, image, video, voice) goes
through a swappable provider adapter with its own credential pool, health tracking, and fallback
ladder, so a quota limit or outage degrades gracefully instead of blocking the whole project.

## What has changed since the original spec

| Area | Original spec (`ARCHITECTURE.md`) | Current reality |
|---|---|---|
| Scene duration | Fixed `SCENE_SECONDS = 5` per scene; `scene_count = ceil(target/5)` | AI-directed, variable duration (`TARGET_AVG_SCENE_SEC = 8`, up to `SCENE_MAX_SEC = 30`); a scene longer than one provider clip (`PROVIDER_CLIP_MAX_SEC = 5`) is split into up to `MAX_SUB_CLIPS_PER_SCENE = 8` ordered sub-clips, each backed by one continuous voiceover track |
| Recurring visuals | Only `Character` has a locked-reference pipeline | A second entity, `StoryObject` (props/vehicles/buildings/locations), mirrors the Character pipeline — auto-detected by the director LLM, locked, and passed as additional image-generation refs |
| Narration style | One narration voice, no per-scene mode | `Scene.speakerSlug` lets a "mixed" script style alternate third-person narration and first-person character dialogue scene-by-scene, still on one narrator voice |
| Image provider | OpenAI Images API only | Per-project choice (`Project.imageProvider`): `auto` (Cloudflare FLUX.1-schnell first, OpenAI fallback when reference images are needed), `openai`, or `muse` (Meta Muse, no fallback ladder) |
| Video provider | `fal` → `replicate` → `hf_space` fallback ladder only | Adds `Project.motionProvider: "muse"` — bypasses the ladder entirely and can skip the scene-image step completely (see below) |
| Voice provider | Azure primary, edge-tts fallback | Adds `Project.ttsEngine: "muse"` (Meta Muse Realtime Voice, driven text-only, no live turn) alongside `edge` (now the actual default) and `myanmar_tts` |
| Image-skip motion path | Not conceived of — every clip always starts from a generated image | When `motionProvider === "muse"`, every sub-clip is created with `SceneSubClip.imageSource = MUSE_DIRECT`: no scene image is ever generated for it: Meta Muse Video 2 is called directly from the prompt text plus locked character/object reference images |

---

## 1. High-level architecture

```mermaid
flowchart TB
    subgraph Browser["Browser"]
        UI["Wizard → Story review → Character/Object review\n→ Scene review → Generation board → Editor → Export"]
    end

    subgraph Web["apps/web — Next.js (App Router)"]
        API["REST route handlers\nauth · projects CRUD · presigned uploads\nenqueue jobs · admin credentials"]
        SSE["SSE progress stream\n(Redis pub/sub)"]
    end

    subgraph Infra["Shared infrastructure"]
        PG[("PostgreSQL\n(Prisma)")]
        REDIS[("Redis\n(BullMQ queues + credential leases)")]
        S3[("S3 / R2 compatible storage\nprojects/{id}/refs,characters,objects,\nscenes,clips,audio,renders,exports")]
    end

    subgraph Worker["apps/worker — Node.js service"]
        QUEUES["Queues: story · character-image · object-image\nscene-script · scene-image · video-clip · tts\nfit-check · render · zip"]
        SCHED["CredentialScheduler\n(packages/core/src/pipeline)\npicks a healthy credential, enforces concurrency"]
        PROV["Provider adapters\nLLM · Image · Video · TTS · Moderation"]
    end

    subgraph External["External AI providers"]
        LLM["OpenAI / Gemini (LLM)"]
        IMG["OpenAI · Cloudflare FLUX · Meta Muse Image"]
        VID["fal · Replicate · HF Space · Meta Muse Video 2"]
        TTS["Azure · edge-tts · Myanmar TTS (HF) · Meta Muse Realtime Voice"]
    end

    UI <-- "SSE (live progress)" --> SSE
    UI -- "REST / server actions" --> API
    API -- Prisma --> PG
    API -- "BullMQ add()" --> REDIS
    REDIS -- consume --> QUEUES
    QUEUES --> SCHED --> PROV
    PROV --> LLM
    PROV --> IMG
    PROV --> VID
    PROV --> TTS
    QUEUES -- "read/write state" --> PG
    QUEUES -- "put/get objects" --> S3
    QUEUES -- "publish progress" --> REDIS
```

**Monorepo layout** (pnpm workspaces):

- `apps/web` — Next.js UI, auth (Auth.js), REST API routes, presigned S3 uploads, SSE progress, admin credentials UI.
- `apps/worker` — the long-running BullMQ consumer: one processor per job type (`src/processors/*`), provider dispatch (`src/providers/*`), FFmpeg render/zip.
- `packages/core` — shared types/schemas (zod), the provider adapter interfaces and every concrete adapter (`src/providers/*`), the credential scheduler, EDL assembly, scene-timing constants, LLM JSON repair.
- `packages/db` — the Prisma schema and generated client, shared by both apps.

Nothing generation-heavy runs inside a Next.js request handler — `apps/web` only enqueues and reads state; every call to an LLM, image, video, or voice provider, and every FFmpeg invocation, happens in `apps/worker`.

---

## 2. User-facing flow

```mermaid
flowchart LR
    A["1. Setup\nlayout · style · length · genre\nbrief · language/voice · references"] --> B["2. Story review\noutline, characters, objects\n(edit / regenerate)"]
    B --> C["3. Character & object review\nlock a reference image per\ncharacter/prop/vehicle/location"]
    C --> D["4. Scene review\nper-scene voiceover, image/motion\nprompt, speaker, duration — editable"]
    D --> E["5. Generation board\nper-scene & per-sub-clip\nimage · clip · audio status, retries"]
    E --> F["6. Editor\ntimeline: video/voice/music/subtitle/\noverlay tracks, EDL-backed"]
    F --> G["7. Export\nfull MP4 or raw ZIP (assets+SRT+manifest)"]
```

Each stage gates the next: characters/objects must be approved and locked before scene images can use them as identity references; scenes must be approved before the generation board runs; the EDL is only opened once enough assets exist to assemble it.

---

## 3. Backend pipeline (stage by stage)

```mermaid
sequenceDiagram
    participant U as User (web)
    participant Q as BullMQ queues
    participant W as Worker processors
    participant S3 as S3 storage
    participant AI as External providers

    U->>Q: story:generate
    Q->>W: STORY_PLAN
    W->>AI: LLM call (brief + reference images)
    W-->>U: title, logline, characters, objects, outline

    U->>Q: characters:generate / objects:generate
    Q->>W: CHARACTER_IMAGE / OBJECT_IMAGE (batch, parallel)
    W->>AI: Image provider (+ user reference images)
    W->>S3: store Asset, user locks the chosen take

    U->>Q: scenes:generate
    Q->>W: SCENE_SCRIPT (chunked)
    W->>AI: LLM call (outline + locked characters/objects + prior chunk tail)
    Note over W: normalizeSceneBatch splits any sub-clip > 5s into<br/>up to 8 ordered sub-clips (PROVIDER_CLIP_MAX_SEC)

    U->>Q: scenes:run {stages:[image,clip,audio]}
    par per scene / per sub-clip
        Q->>W: SCENE_IMAGE (skipped entirely if motionProvider="muse")
        W->>AI: Image provider + locked character/object refs
        W->>S3: Asset(SCENE_IMAGE / SCENE_IMAGE_PROCESSED)
    and
        Q->>W: VIDEO_CLIP
        alt imageSource = MUSE_DIRECT
            W->>AI: Meta Muse Video 2 — prompt + locked refs, no image
        else
            W->>AI: fal / replicate / hf_space — animate the scene image
        end
        W->>S3: Asset(CLIP)
    and
        Q->>W: TTS then FIT_CHECK
        W->>AI: TTS provider (Azure / edge-tts / Myanmar TTS / Meta Muse)
        Note over W: rate-up -> shorten (VO-fitter) -> extend scene, in that order
        W->>S3: Asset(AUDIO) + SRT cue
    end

    U->>Q: edl:assemble
    Q->>W: ASSEMBLE_EDL (builds video/voice/music/subtitle/overlay tracks)
    U->>U: Editor (edits the EDL directly, autosaves)

    U->>Q: export {type: mp4 | zip}
    Q->>W: RENDER (FFmpeg) or ZIP
    W->>S3: final MP4 / ZIP, signed URL back to the user
```

Key current behaviors worth calling out:

- **STORY_PLAN** now also detects and writes recurring `StoryObject`s (props/vehicles/buildings/locations), not just characters.
- **SCENE_SCRIPT** writes `duration_sec` freely per scene (not fixed at 5s); the director LLM also decides, per sub-clip, whether it reuses the scene's one image (`scene_image`) or needs its own distinct image (`fresh`) — captured as `SceneSubClip.imageSource`. `normalizeSceneBatch.ts` then mechanically splits any scene/sub-clip whose duration exceeds the universal provider ceiling (`PROVIDER_CLIP_MAX_SEC = 5`, the same value used for every provider including Muse) into multiple ordered sub-clips, so the LLM never has to pre-compute the split itself.
- **The Muse motion path** is a third `SubClipImageSource` value, `MUSE_DIRECT`, set on every sub-clip of a scene whenever `Project.motionProvider === "muse"` — regardless of what the director LLM chose. It is forced in `sceneScript.ts`, and the existing job-enqueue filters in `scenes/run/route.ts` already skip `SCENE_IMAGE` jobs for it correctly (they only match `SCENE_IMAGE`/`FRESH`). `videoClip.ts` then calls `MuseVideoProvider.generate()` directly with the sub-clip's prompt, the project's locked character/object reference images, and no image field at all.
- **FIT_CHECK**'s voiceover-fitting strategy, in order: re-synthesize faster (up to +25%) → call an LLM to write a shorter line → extend the scene (slow-motion / hold frame / chain a clip) — never stretch audio.

---

## 4. Data model

```mermaid
erDiagram
    USER ||--o{ PROJECT : owns
    PROJECT ||--o{ REFERENCE_IMAGE : has
    PROJECT ||--o{ CHARACTER : has
    PROJECT ||--o{ STORY_OBJECT : has
    PROJECT ||--o{ SCENE : has
    PROJECT ||--o{ JOB : has
    SCENE ||--o{ SCENE_SUB_CLIP : "splits into"
    SCENE ||--o{ ASSET : produces
    CHARACTER ||--o{ ASSET : "reference image"
    STORY_OBJECT ||--o{ ASSET : "reference image"
    SCENE_SUB_CLIP ||--o{ ASSET : produces
    JOB ||--o{ JOB_EVENT : logs

    PROJECT {
        string imageProvider "auto | openai | muse"
        string ttsEngine "edge | myanmar_tts | muse"
        string motionProvider "auto | muse"
        string language
        json story
        json edl
    }
    CHARACTER {
        string slug "c1..c10"
        string lockedAssetId
        string[] referenceImageIds
    }
    STORY_OBJECT {
        string slug "o1..o8"
        string kind "prop|vehicle|building|location|other"
        string lockedAssetId
    }
    SCENE {
        float durationSec "variable, up to 30s"
        string[] characterSlugs
        string[] objectSlugs
        string speakerSlug "nullable, mixed narration"
        string imagePrompt
        string motionPrompt
    }
    SCENE_SUB_CLIP {
        int order
        float durationSec "capped at 5s per provider"
        string imageSource "SCENE_IMAGE | FRESH | MUSE_DIRECT"
        string imagePrompt "nullable"
    }
    ASSET {
        string kind "REFERENCE|CHARACTER_IMAGE|OBJECT_IMAGE|SCENE_IMAGE|SCENE_IMAGE_PROCESSED|CLIP|AUDIO|SUBTITLE|MUSIC|UPLOAD|RENDER|ZIP"
        string source "GENERATED|MANUAL_UPLOAD|FALLBACK"
        string inputHash "dedupe/idempotency key"
    }
    JOB {
        string type "STORY_PLAN|CHARACTER_IMAGE|OBJECT_IMAGE|SCENE_SCRIPT|SCENE_IMAGE|VIDEO_CLIP|TTS|FIT_CHECK|RENDER|ZIP"
        string status
        string idempotencyKey
    }
    PROVIDER_CREDENTIAL {
        string provider "openai|gemini|cloudflare_images|hf_space|fal|replicate|azure_tts|edge_tts|meta_muse"
        string status "HEALTHY|COOLDOWN|QUOTA_EXHAUSTED|INVALID|DISABLED"
        int priority
        int maxConcurrency
    }
```

The field/model names above are transcribed directly from the current `packages/db/prisma/schema.prisma` — `StoryObject` and `SceneSubClip` are both real, current models (not in the original spec).

---

## 5. Provider & credential reliability model

```mermaid
flowchart TB
    JOB["A queued job needs provider X"] --> DISPATCH{"Project field pins\na specific provider?\n(imageProvider/ttsEngine/\nmotionProvider = 'openai'/'muse'/...)"}
    DISPATCH -- "yes — explicit choice" --> DIRECT["Dispatch straight to that provider.\nNo fallback ladder\n(a user choice is final, e.g. Muse)"]
    DISPATCH -- "no — 'auto'" --> LADDER["Fallback ladder\n(e.g. image: Cloudflare -> OpenAI;\nvideo: fal -> replicate -> hf_space)"]
    DIRECT --> SCHED
    LADDER --> SCHED["CredentialScheduler.acquire(provider, jobType)"]
    SCHED --> POOL[("ProviderCredential pool\nHEALTHY / COOLDOWN / QUOTA_EXHAUSTED /\nINVALID / DISABLED, priority-ordered")]
    POOL --> LEASE["Atomically lease one credential\n(Redis, TTL = job timeout + margin)"]
    LEASE --> CALL["Call the provider adapter\n(ImageProvider / VideoProvider / TTSProvider / LLMProvider)"]
    CALL -- success --> RELEASE["Release lease, record Asset + UsageLedger"]
    CALL -- failure --> CLASSIFY["Normalize error code\n(RATE_LIMITED, QUOTA_EXHAUSTED, AUTH_INVALID,\nSAFETY_BLOCKED, PROVIDER_UNAVAILABLE, ...)"]
    CLASSIFY --> ACT{"Retryable?"}
    ACT -- "yes, same/other credential" --> SCHED
    ACT -- "yes, next provider in ladder" --> LADDER
    ACT -- no --> FAIL["Job FAILED / BLOCKED,\nsurfaced to the user with a reason"]
```

- Every external call goes through a provider adapter implementing one of four interfaces (`LLMProvider`, `ImageProvider`, `VideoProvider`, `TTSProvider`), defined once in `packages/core/src/providers/types.ts`. Concrete adapters live under `packages/core/src/providers/<name>/`, including a `mock` set used in tests and dev (`MOCK_PROVIDERS=true`), and `metaMuse/` for `MuseImageProvider`/`MuseVoiceProvider`/`MuseVideoProvider`.
- `CredentialScheduler` (`packages/core/src/pipeline/credentialScheduler.ts`) is the single chokepoint: it leases a healthy `ProviderCredential` row, enforces per-credential concurrency, and releases/reclassifies it based on the call's outcome. A per-credential circuit breaker trips to `COOLDOWN` after repeated failures.
- A pinned provider choice (`imageProvider`, `ttsEngine`, or `motionProvider` set to something other than `"auto"`) is still leased through the same scheduler and credential pool — it just skips the cross-provider fallback ladder, since that's an explicit user decision.
- `Asset.inputHash` (a hash of provider, model, prompt, refs, and params) is the idempotency key: an identical request reuses the existing asset instead of spending money twice.
