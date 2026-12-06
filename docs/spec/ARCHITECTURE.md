# StoryReel — System Architecture & Pipeline Spec

> Working name: **StoryReel**. An AI platform that turns a story brief + reference images into a narrated, animated short video (Burmese voice-over first), with an editor and raw-asset export.
> Researched December 2026. Model names, prices and limits change — every one of them lives in config, never hard-coded.

---

## 0. Key decisions (read first)

| # | Decision | Why |
|---|---|---|
| D1 | **Images via the official Gemini API**, not a bot that logs into gemini.google.com | Driving the consumer Gemini web app with a headless browser breaks on every UI change, hits CAPTCHAs, and gets Google accounts flagged or banned (it is not an allowed way to use that service). The API does everything the "same chat" trick did: it takes up to 14 reference images per request (Gemini 3.1 Flash Image), supports multi-turn chat, and returns image bytes directly — nothing to "download". |
| D2 | **Every external service sits behind a provider adapter** (`ImageProvider`, `VideoProvider`, `TTSProvider`, `LLMProvider`) | Lets you swap Gemini ↔ another image model, HF Space ↔ fal/Replicate, Edge TTS ↔ Azure without touching the pipeline. Also how fallback works. |
| D3 | **Credential pools with health tracking** for every provider | Multiple keys/accounts per provider, each with status, quota, cooldown, concurrency limit. The scheduler picks a healthy credential; failures move work to the next one. |
| D4 | **Video: HF ZeroGPU Space for dev/low volume, paid Wan 2.2 API for production** | The free/PRO Space is someone else's demo: daily GPU quota, queues, can change or go down. fal / Replicate / WaveSpeed host the same Wan 2.2 i2v model for roughly $0.05 (480p) – $0.10 (720p) per 5-second clip, with no daily cap. Rotating many HF accounts to stretch free quota is against the spirit of HF's quota system and can get accounts restricted — supported technically (D3), but don't build the business on it. |
| D5 | **TTS: Azure Speech (official) primary, edge-tts fallback** | Same Burmese voices (`my-MM-NilarNeural`, `my-MM-ThihaNeural`). Azure is the licensed route with a free tier of 0.5M characters/month and returns word-timing data for subtitles. edge-tts uses Microsoft's service unofficially and gets blocked/rate-limited from server IPs. Meta MMS-TTS (`facebook/mms-tts-mya`) is CC-BY-NC — non-commercial only. |
| D6 | **Long-running work runs in a separate worker service**, never in Next.js request handlers | Generation takes minutes per scene; serverless functions time out. Next.js = UI + API + enqueue. Workers = all generation, FFmpeg, uploads. |
| D7 | **Pipeline never blocks on one failed asset** | Each scene asset has its own state + retry. Manual upload is always available. Video has a last-resort "Ken Burns" fallback (FFmpeg zoom/pan on the still) so a project can always be exported. |
| D8 | **Story in Burmese, generation prompts in English** | Image/video models follow English prompts far better. The LLM writes `voiceover` in the user's language and `image_prompt` / `motion_prompt` in English. |
| D9 | **Edit Decision List (EDL) JSON is the source of truth for the final video** | Editor edits the EDL; preview renders from it; export renders from it with FFmpeg. Raw assets are never modified in place. |

---

## 1. Tech stack

| Layer | Choice | Notes |
|---|---|---|
| Web app | **Next.js (App Router) + TypeScript**, Tailwind, shadcn/ui | UI, auth, REST/route handlers, server actions for light mutations |
| Auth | Auth.js (or Clerk) | Roles: `user`, `admin` |
| DB | **PostgreSQL** + Prisma (or Drizzle) | All project/scene/asset/job state |
| Queue | **BullMQ + Redis** | Named queues per stage; per-provider concurrency; delayed retries; job events for progress |
| Workers | Node.js service (same monorepo), Docker image **with FFmpeg + Noto Sans Myanmar font** | Runs on a VPS / Railway / Fly / ECS — not serverless |
| Storage | **S3-compatible** (Cloudflare R2 / S3) | Signed URLs; content-addressed keys |
| Realtime | Server-Sent Events from Next.js, fed by Redis pub/sub | Live progress per scene |
| LLM | OpenAI **Responses API** with Structured Outputs (`text.format: json_schema`) and `input_image` | Model id in env `OPENAI_MODEL` (use a current vision-capable model) |
| Images | Gemini API, `@google/genai` SDK | Default model env `GEMINI_IMAGE_MODEL=gemini-3.1-flash-image`; Pro tier `gemini-3-pro-image` |
| Video | `@gradio/client` (HF Space) · `@fal-ai/client` · Replicate SDK | Adapter per provider |
| TTS | `microsoft-cognitiveservices-speech-sdk` (Azure) · an edge-tts Node port (e.g. `msedge-tts`) | |
| Editor preview | Remotion Player **or** a custom canvas/HTML5 timeline | Remotion is free for individuals/companies ≤3 people; 4+ people need a Company License (renders billed $0.01 each, $100/month minimum). Export uses FFmpeg either way, so no render license is needed if you only use FFmpeg. |
| Export | FFmpeg in worker | MP4 (H.264 + AAC), SRT, ZIP |
| Observability | Sentry + structured logs (pino) + a `JobEvent` table | |
| Monorepo | pnpm workspaces / Turborepo: `apps/web`, `apps/worker`, `packages/core` (types, schemas, providers, pipeline), `packages/db` | |

---

## 2. High-level architecture

```
┌────────────────────────── Browser ──────────────────────────┐
│  Wizard → Story review → Character review → Generation board │
│  → Editor (timeline) → Export                                │
└──────────────▲───────────────────────────┬───────────────────┘
               │ SSE progress               │ REST / server actions
┌──────────────┴───────────────────────────▼───────────────────┐
│ Next.js app (apps/web)                                        │
│  • Auth, projects CRUD, uploads (presigned PUT to S3)         │
│  • Enqueue jobs, read state, admin (credential pools)         │
└──────────────┬───────────────────────────┬───────────────────┘
               │ Prisma                     │ BullMQ add()
        ┌──────▼──────┐              ┌──────▼──────┐
        │ PostgreSQL  │◄─────────────┤   Redis     │
        └──────▲──────┘              └──────┬──────┘
               │                             │ consume
┌──────────────┴─────────────────────────────▼─────────────────┐
│ Worker service (apps/worker)                                  │
│  Queues: story · character-image · scene-image · video · tts  │
│          · fit-check · render · zip                           │
│  Scheduler: picks healthy credential, enforces concurrency    │
│  Providers: OpenAI · Gemini · HF Space/fal/Replicate ·        │
│             Azure/edge-tts · FFmpeg                           │
└──────────────┬────────────────────────────────────────────────┘
               │ put/get objects
        ┌──────▼──────┐
        │ S3 / R2     │  projects/{id}/refs, characters, scenes,
        └─────────────┘  clips, audio, renders, exports
```

---

## 3. User flow (UX)

1. **Create project — Setup step**
   - Layout: `landscape` (16:9) · `portrait` (9:16) · `square` (1:1)
   - Visual style: preset chips (2D cartoon, anime, watercolor, 3D Pixar-like, realistic, comic, etc.) + free text
   - Target length: 30s / 1m / 2m / 3m / 5m / custom (max `MAX_VIDEO_SECONDS`, default 600)
   - Story type/genre: folk tale, fable, drama, comedy, horror (mild), romance, educational, kids' bedtime, motivational, history…
   - Audience (kids / teens / adults) and tone
   - Story brief / storyline (free text, Burmese or English)
   - Character & theme description (free text)
   - Narration language (default Burmese `my-MM`) + voice (Nilar ♀ / Thiha ♂) + default speech rate
   - Reference images: up to 10 (characters, style, setting). For each, user tags: `character: <name>` / `style` / `setting` / `other`. Consent checkbox for photos of real people.
   - Shows **cost & time estimate** (§13) before continuing.
2. **Story generation** → shows outline, logline, character list. User can edit any text, regenerate the whole story, or regenerate one character.
3. **Character review** — for each main character (max 10): name, role, description, **English image prompt (editable)**. "Approve all" gate. Then character images generate as a batch; user can regenerate per character, edit prompt and regenerate, upload their own image, or **lock** an approved image (locked images become the identity reference for every scene).
4. **Scene review** — table of scenes (≈ length/5): voice-over (Burmese), image prompt, motion prompt, characters in scene, camera, duration. All editable. User clicks **Generate all**.
5. **Generation board** — grid of scene cards, each with three asset slots (image · clip · audio) and a live status chip. Per slot: retry, edit prompt & retry, upload manually, pick from previous takes, use fallback. Global: pause / resume / cancel / "retry all failed".
6. **Editor** — timeline per scene (video track, voice track, music track, subtitle track, overlays). Reorder, trim, replace media, add uploads (image/video/audio), change subtitle text/style, transitions, background music with auto-ducking, volume per clip.
7. **Export** — full MP4 (choose 480p/720p/1080p upscale) with/without burned subtitles; **raw ZIP** (all assets + SRT + manifest + prompts); project JSON.

---

## 4. Pipeline (backend stages)

```
SETUP ─► STORY_PLAN ─► [user edits/approves characters]
      ─► CHARACTER_IMAGES (batch) ─► [user approves / locks]
      ─► SCENE_SCRIPT (chunked) ─► [user edits/approves scenes]
      ─► per scene, in parallel:
            SCENE_IMAGE ─► VIDEO_CLIP
            TTS ─► FIT_CHECK (adjust rate / shorten / extend)
      ─► ASSEMBLE_EDL ─► EDITOR ─► RENDER / ZIP
```

### 4.1 STORY_PLAN (LLM call 1)
- Input: setup fields + reference images (sent as `input_image`, detail `high` for character refs, `low` for style refs) + computed `scene_count = ceil(target_seconds / SCENE_SECONDS)` (`SCENE_SECONDS = 5`).
- Output (structured JSON, schema in AGENT_PROMPTS.md): title, logline, synopsis, act outline with scene ranges, **characters (≤10)** each with English `image_prompt`, `visual_anchor` (short consistency descriptor), `voice` hint, linked reference image ids.
- Validation: Zod parse; `characters.length ≤ 10`; outline scene ranges cover exactly 1..scene_count. On failure → one automatic "repair" call with the validation errors, then surface error to user.

### 4.2 CHARACTER_IMAGES (batch)
- One Gemini request per character: character `image_prompt` + global style block + user reference images tagged to that character. Ask for a **clean character reference sheet** (full body, neutral pose, plain background) at the project aspect ratio or 1:1.
- Run in parallel up to the credential pool's concurrency. Results stored as `Asset(kind=character_image)` with versions. Locked version = identity reference.
- Optionally use the Gemini **Batch API** (50% cheaper, but asynchronous — minutes to hours) for non-interactive bulk jobs; default to the normal API for interactive flows.

### 4.3 SCENE_SCRIPT (LLM call 2, chunked)
- Generate scenes in chunks of `SCENE_CHUNK = 15` with the full outline + characters + previous chunk's last 2 scenes as context (keeps continuity, avoids huge outputs).
- Each scene: `index`, `act`, `duration_sec` (≤5), `characters[]`, `setting`, `voiceover` (narration language), `image_prompt` (EN), `motion_prompt` (EN), `camera`, `sfx_hint`, `on_screen_text` (optional).
- Validation: count matches; durations sum ≈ target (±5%); every `characters[]` id exists; voice-over length within the budget (§6). Auto-repair once, else flag scenes.

### 4.4 SCENE_IMAGE
- Gemini request = scene `image_prompt` + style block + **locked reference images of characters in the scene** (≤ model limit, 14 for 3.1 Flash Image; prioritise speaking characters) + optional setting reference + `aspectRatio` (16:9 / 9:16 / 1:1).
- Optional "chat mode": a Gemini multi-turn chat per act that already contains the character sheets, then one turn per scene. Keeps style tight but is sequential; default is stateless parallel calls with refs attached.
- Post-process: normalise to PNG, generate thumbnails, then **resize/crop to the video provider's input size** (§7) with smart center crop; keep the original.
- for the Gemini you may need to write a bot as i gonna give the account credentials so that it can generate multi image at once or mulit chat at once...

### 4.5 VIDEO_CLIP
- Input: processed scene image + `motion_prompt` + negative prompt + provider params (duration 5s, steps, seed).
- Adapter chooses provider by priority list (`VIDEO_PROVIDER_ORDER=fal,replicate,hf_space`) and credential health.
- Output: MP4 stored as `Asset(kind=clip)`. Probe with ffprobe (duration, fps, resolution) and store metadata.

### 4.6 TTS + FIT_CHECK
- Text normalisation first (§6.2), then TTS → audio (WAV/MP3) + word boundaries.
- Measure duration. If `> scene.duration_sec - VO_PADDING (0.3s)`, apply fit strategy (§6.3).
- Produce per-scene SRT cue from word boundaries.

### 4.7 ASSEMBLE_EDL
- Build EDL JSON (§9) from approved assets; open editor.

### 4.8 RENDER / ZIP
- Render worker turns EDL into MP4 with FFmpeg (concat clips, align audio, mix music with sidechain ducking, burn ASS subtitles with Myanmar font, optional upscale/interpolation).
- ZIP worker packages raw assets (§10).

---

## 5. Data model (Prisma-style, abridged)

```prisma
model User { id String @id; email String @unique; role Role @default(USER); projects Project[]; createdAt DateTime @default(now()) }

model Project {
  id String @id
  userId String
  title String
  status ProjectStatus      // DRAFT, STORY_READY, CHARACTERS_READY, SCENES_READY, GENERATING, EDITING, EXPORTED, FAILED
  layout Layout             // LANDSCAPE, PORTRAIT, SQUARE
  style String
  stylePreset String?
  targetSeconds Int
  genre String
  audience String
  tone String?
  brief String
  characterNotes String?
  language String @default("my-MM")
  voiceId String @default("my-MM-NilarNeural")
  speechRate Int @default(0)   // percent
  budgetCapUsd Decimal?
  story Json?                  // validated STORY_PLAN output
  edl Json?                    // current editor state
  version Int @default(1)      // optimistic locking
  references ReferenceImage[]
  characters Character[]
  scenes Scene[]
  jobs Job[]
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
}

model ReferenceImage { id String @id; projectId String; storageKey String; tag RefTag /* CHARACTER, STYLE, SETTING, OTHER */; characterId String?; width Int; height Int; consentRealPerson Boolean @default(false) }

model Character {
  id String @id
  projectId String
  slug String               // c1..c10, stable id used in scenes
  name String
  role String
  description String
  imagePrompt String         // editable
  visualAnchor String
  lockedAssetId String?
  order Int
}

model Scene {
  id String @id
  projectId String
  index Int
  durationSec Float
  characterSlugs String[]
  setting String
  voiceover String
  imagePrompt String
  motionPrompt String
  camera String?
  onScreenText String?
  imageStatus AssetStatus   // PENDING, QUEUED, RUNNING, SUCCEEDED, FAILED, BLOCKED, STALE, MANUAL
  clipStatus AssetStatus
  audioStatus AssetStatus
  selectedImageId String?
  selectedClipId String?
  selectedAudioId String?
  @@unique([projectId, index])
}

model Asset {
  id String @id
  projectId String
  sceneId String?
  characterId String?
  kind AssetKind            // REFERENCE, CHARACTER_IMAGE, SCENE_IMAGE, SCENE_IMAGE_PROCESSED, CLIP, AUDIO, SUBTITLE, MUSIC, UPLOAD, RENDER, ZIP
  source AssetSource        // GENERATED, MANUAL_UPLOAD, FALLBACK
  provider String?
  credentialId String?
  storageKey String
  mime String
  width Int?; height Int?; durationSec Float?
  inputHash String          // sha256 of (provider, model, prompt, refs, params) → cache & dedupe
  params Json
  costUsd Decimal?
  version Int
  createdAt DateTime @default(now())
}

model Job {
  id String @id
  projectId String
  sceneId String?
  type JobType              // STORY_PLAN, CHARACTER_IMAGE, SCENE_SCRIPT, SCENE_IMAGE, VIDEO_CLIP, TTS, FIT_CHECK, RENDER, ZIP
  status JobStatus          // QUEUED, RUNNING, SUCCEEDED, FAILED, CANCELLED, WAITING_CREDENTIAL
  attempt Int @default(0)
  maxAttempts Int
  provider String?
  credentialId String?
  idempotencyKey String @unique
  errorCode String?         // normalized (§8.2)
  errorMessage String?
  startedAt DateTime?; finishedAt DateTime?
  events JobEvent[]
}

model JobEvent { id String @id; jobId String; at DateTime @default(now()); level String; message String; data Json? }

model ProviderCredential {
  id String @id
  provider String           // openai, gemini, hf_space, fal, replicate, azure_tts, edge_tts
  label String              // "HF account 3", "Gemini project B"
  secretEnc Bytes           // AES-256-GCM, key from env MASTER_KEY / KMS
  enabled Boolean @default(true)
  status CredStatus         // HEALTHY, COOLDOWN, QUOTA_EXHAUSTED, INVALID, DISABLED
  cooldownUntil DateTime?
  quotaResetAt DateTime?
  maxConcurrency Int @default(1)
  inFlight Int @default(0)  // mirrored in Redis for atomic counters
  dailyLimit Int?           // optional soft cap (calls or seconds)
  usedToday Int @default(0)
  priority Int @default(100)
  lastError String?
  lastCheckedAt DateTime?
  meta Json?                // e.g. { spaceId, model, tier: "pro" }
}

model UsageLedger { id String @id; projectId String; credentialId String?; provider String; units Float; unitType String; costUsd Decimal; at DateTime @default(now()) }
```

**Staleness rule:** editing an upstream input marks downstream assets `STALE` (never auto-regenerates or deletes):
character prompt/locked image → that character's scene images → their clips; scene `image_prompt` → image → clip; `motion_prompt` → clip; `voiceover` → audio → subtitles. UI shows "Out of date — regenerate?".

---

## 6. Timing & voice-over fitting

### 6.1 Scene budget
- `SCENE_SECONDS = 5` (Wan 2.2 produces ~5s: 81 frames at 16 fps on the HF Space; 5s at 24 fps on fal 5B).
- `scene_count = ceil(target_seconds / 5)`; last scene may be shorter.
- VO must end by `duration_sec − 0.3s`.
- The LLM gets a per-scene budget: `VO_MAX_UNITS` (config). For Burmese, measure in syllables (count syllable clusters with a Myanmar syllable-break regex); for English, words (~11 words per 5s). **Calibrate in week 1**: synthesise 50 sample lines with the chosen voice, fit seconds-per-syllable, set the default (start at ~14 syllables per 5s and adjust).

### 6.2 Text normalisation (Burmese)
- **Detect and convert Zawgyi → Unicode** before anything (many Myanmar users still type Zawgyi; TTS and fonts expect Unicode). Use a Zawgyi detector (e.g. Google's `myanmar-tools`) + converter (`rabbit` converter port).
- Convert digits/dates/currency to Burmese words; spell out common English abbreviations; strip emojis; map `။`→ sentence pause, `၊` → short pause.
- Keep the original text for subtitles; send the normalised text to TTS.

### 6.3 Fit strategy (FIT_CHECK job), in order
1. **Rate up**: re-synthesise at `+10%`, then `+20%` (never above `+25%`).
2. **Shorten**: call the VO-Fitter agent (AGENT_PROMPTS.md §4) with the measured overrun → new shorter line → TTS again. Mark the scene so the user sees the text changed.
3. **Extend scene**: if still too long and `ALLOW_SCENE_EXTEND=true`, extend the scene to fit: play the clip at 0.8× speed, or hold the last frame, or chain a second clip (use the clip's last frame as the next image). Shift the timeline; total length grows — show a warning.
4. If VO is much shorter than the clip, keep the clip length (silence is fine) — do not stretch speech.

---

## 7. Media sizes & formats

| Layout | Gemini aspectRatio | Wan input (HF Space 480p) | Wan input (720p providers) | Export |
|---|---|---|---|---|
| Landscape | 16:9 | 832×480 | 1280×720 | 1920×1080 (upscaled) / 1280×720 |
| Portrait | 9:16 | 480×832 | 720×1280 | 1080×1920 / 720×1280 |
| Square | 1:1 | 640×640 | 960×960 (or provider max) | 1080×1080 |

- All sizes are multiples of 16. Store per-provider size tables in config.
- Pre-crop images yourself (center-weighted) so providers don't crop faces unpredictably; offer a manual crop tool in the editor.
- Normalise every clip in render to one fps (24 or 30), resolution and pixel format (`yuv420p`).
- Optional quality steps in render: frame interpolation 16→32 fps (RIFE / `minterpolate`) and upscaling.
- Uploads: accept JPG/PNG/WebP/HEIC (convert HEIC → PNG), strip EXIF, max 20 MB; video uploads MP4/MOV/WebM; audio MP3/WAV/M4A.

---

## 8. Reliability: retries, fallbacks, credential pools

### 8.1 Credential scheduler
```
acquire(provider, jobType):
  candidates = enabled creds where status in (HEALTHY) or (COOLDOWN and cooldownUntil < now)
               and inFlight < maxConcurrency and (dailyLimit null or usedToday < dailyLimit)
  order by priority asc, inFlight asc, usedToday asc
  atomically increment inFlight in Redis (Lua script) → lease with TTL (job timeout + margin)
  if none: job → WAITING_CREDENTIAL, retry after min(cooldownUntil, quotaResetAt, 60s)
release(cred, outcome): decrement inFlight; update status from outcome
```
- Leases expire automatically if a worker crashes.
- **Per-credential circuit breaker**: 3 consecutive failures → `COOLDOWN` (exponential: 1m, 5m, 15m, 1h). Auth errors → `INVALID` (admin alert). Quota errors → `QUOTA_EXHAUSTED` until `quotaResetAt` (HF ZeroGPU: 24h after first use that day; Gemini: per-minute/per-day RPM/RPD from response headers or error).
- **Health check** cron every 10 min: cheap ping per credential (list models / `view_api` for Spaces / TTS of one word). Updates `status`, `lastCheckedAt`.
- **Admin UI**: table of credentials per provider — label, status chip, in-flight, used today, quota resets in, last error, priority, max concurrency; actions: add, edit, test now, enable/disable, delete. Secrets are write-only (never shown back).
- Credentials can also be seeded from env at boot (`HF_TOKENS=tok1,tok2`, `GEMINI_API_KEYS=…`, `FAL_KEYS=…`) and are upserted into the table.

### 8.2 Normalised error codes → action

| Code | Examples | Retry? | Action |
|---|---|---|---|
| `RATE_LIMITED` | HTTP 429, "Too many requests" | Yes | Backoff with jitter; same or next credential |
| `QUOTA_EXHAUSTED` | ZeroGPU "You have exceeded your GPU quota", Gemini RPD | Yes, other cred | Mark cred; move job to next credential/provider |
| `PROVIDER_UNAVAILABLE` | 5xx, Space "sleeping/paused/runtime error", timeouts, queue full | Yes | Backoff; after N, fall back to next provider |
| `AUTH_INVALID` | 401/403, invalid token | No (for that cred) | Mark `INVALID`, alert admin, retry on other cred |
| `SAFETY_BLOCKED` | Gemini finishReason SAFETY / no image returned, moderation | No | Scene → `BLOCKED`; show reason; offer "edit prompt" or "auto-rewrite (compliant)" (AGENT_PROMPTS §5) |
| `BAD_INPUT` | image too large, unsupported format, schema mismatch | No | Fix input automatically if possible (resize/convert), else surface |
| `CONTRACT_CHANGED` | Space API signature changed | No | Disable that provider, alert admin; fall back |
| `OUTPUT_INVALID` | LLM JSON invalid, empty video, 0-byte file, wrong duration | Yes ×1 | Repair/regenerate once, then fail |
| `CANCELLED` | user cancel | No | Stop, release lease |

- Default `maxAttempts`: LLM 3, image 4, video 4, TTS 4, render 2. Backoff `base × 2^attempt + jitter` (base 5s; video 20s).
- **Idempotency**: `idempotencyKey = sha256(type, sceneId, inputHash)`; if an asset with the same `inputHash` already exists → reuse (no double spend).
- **Per-project budget cap**: worker checks `UsageLedger` sum before each paid call; stops with `BUDGET_EXCEEDED` and asks the user.

### 8.3 Fallback ladder per asset

| Asset | 1st | 2nd | 3rd | Last resort |
|---|---|---|---|---|
| Character image | Gemini Flash Image | Gemini Pro Image (or other cred) | User uploads | Placeholder card (blocks scenes using that character until resolved) |
| Scene image | Gemini (with refs) | Gemini retry w/ new seed / fewer refs | Auto-rewrite prompt (if blocked) | Manual upload |
| Video clip | Primary paid provider | Secondary provider | HF Space pool | **Ken Burns** (FFmpeg zoompan + subtle parallax) or manual upload |
| Audio | Azure TTS | edge-tts | Other voice | User uploads recorded audio |
| Story/Scenes | OpenAI primary model | OpenAI fallback model (`OPENAI_MODEL_FALLBACK`) | — | User edits text manually |

### 8.4 HF Space adapter specifics
- Use `@gradio/client`: `Client.connect(spaceId, { hf_token })`, then `client.predict("/generate_video", {...})` (named args), or positional args in the Space's documented order.
- On worker boot and every health check, call `view_api()` and compare against the expected parameter list; mismatch → `CONTRACT_CHANGED`.
- Prefer **a duplicated Space under your own account** (Settings → Duplicate) so the contract never changes underneath you (hosting on ZeroGPU needs PRO).
- ZeroGPU charges quota per reservation (default 60s) even when a call fails — treat each attempt as consuming quota.
- One in-flight job per HF account (`maxConcurrency=1`) — parallelism comes from multiple credentials/providers.
- Reference parameters (zerogpu-aoti/wan2-2-fp8da-aoti-faster, verified Dec 2026): `input_image`, `prompt`, `steps` (4), `negative_prompt`, `duration_seconds` (0.5–5.0), `guidance_scale` (1), `guidance_scale_2` (1), `seed` (42), `randomize_seed`. Output: `[video, seed]`. 16 fps, 8–80 frames, auto-resize to 832×480 / 480×832 / 640×640.

---

## 9. Editor & EDL

```jsonc
{
  "version": 3,
  "fps": 30,
  "width": 1280, "height": 720,
  "tracks": {
    "video":    [{ "id": "v1", "assetId": "clip_01", "start": 0.0, "in": 0.0, "out": 5.0, "speed": 1.0, "transition": { "type": "crossfade", "dur": 0.3 } }],
    "voice":    [{ "id": "a1", "assetId": "aud_01", "start": 0.1, "gainDb": 0 }],
    "music":    [{ "id": "m1", "assetId": "music_01", "start": 0, "end": 60, "gainDb": -18, "duckUnderVoice": true }],
    "subtitle": [{ "id": "s1", "start": 0.1, "end": 4.6, "text": "…", "style": "default" }],
    "overlay":  [{ "id": "o1", "assetId": "logo", "start": 0, "end": 60, "x": 0.9, "y": 0.1, "scale": 0.15 }]
  },
  "subtitleStyles": { "default": { "font": "Noto Sans Myanmar", "size": 42, "color": "#FFFFFF", "outline": 3, "position": "bottom" } }
}
```

- Editor features: scene list + timeline, drag to reorder, trim handles, replace media from asset library (all takes + uploads), add new media (image becomes Ken Burns clip), text/subtitle editing, transitions (cut/crossfade/fade-to-black), per-clip volume, background music library + upload, undo/redo (command stack), autosave with optimistic locking (`Project.version`).
- Preview: Remotion Player or custom HTML5 compositor reading the EDL and signed asset URLs.
- Render: FFmpeg filtergraph built from EDL — `concat`/`xfade` for video, `adelay`+`amix` for voice, `sidechaincompress` for ducking, `ass` filter for subtitles (fontsdir with Noto Sans Myanmar; libass with HarfBuzz shapes Myanmar correctly). Always test Burmese subtitle shaping in CI with a golden-image check.

---

## 10. Export

- **Full video**: MP4 H.264 High, `yuv420p`, AAC 192k, `+faststart`. Options: resolution, burned subtitles on/off, include music on/off.
- **Raw ZIP** layout:
```
{project-slug}/
  manifest.json            # project settings, story, scenes, asset map, providers, seeds, costs
  story/story.json  story/script_my.txt  story/script_en_prompts.txt
  characters/c01_{name}.png ...
  references/...
  scenes/001/image.png  scenes/001/image_processed.png  scenes/001/clip.mp4  scenes/001/voice.wav  scenes/001/prompts.json
  ...
  audio/music/...
  subtitles/full.srt  subtitles/full.ass
  render/final.mp4         # if rendered
```
- Large ZIPs are built by the worker streaming to S3 (multipart) and delivered by signed URL; email/notify when ready.

---

## 11. API surface (Next.js route handlers)

```
POST   /api/projects                         create (setup)
GET    /api/projects/:id                     full state
PATCH  /api/projects/:id                     update setup (version check)
POST   /api/projects/:id/references          presign upload → returns PUT URL
POST   /api/projects/:id/story:generate      enqueue STORY_PLAN
PATCH  /api/projects/:id/characters/:cid     edit prompt/fields
POST   /api/projects/:id/characters:generate enqueue CHARACTER_IMAGE (all or ids[])
POST   /api/projects/:id/characters/:cid:lock  { assetId }
POST   /api/projects/:id/scenes:generate     enqueue SCENE_SCRIPT
PATCH  /api/projects/:id/scenes/:sid         edit fields (marks stale)
POST   /api/projects/:id/scenes:run          enqueue image/clip/audio for all or ids[]; { stages: ["image","clip","audio"] }
POST   /api/projects/:id/scenes/:sid/:slot:retry      slot = image|clip|audio; { editPrompt? , provider? }
POST   /api/projects/:id/scenes/:sid/:slot:upload     presign manual upload
POST   /api/projects/:id/scenes/:sid/:slot:select     { assetId }  (pick a take)
POST   /api/projects/:id/pipeline:pause|resume|cancel
GET    /api/projects/:id/events               SSE stream
PUT    /api/projects/:id/edl                  save editor state
POST   /api/projects/:id/export               { type: "mp4"|"zip", options }
GET    /api/projects/:id/estimate             cost/time estimate
Admin:
GET/POST/PATCH/DELETE /api/admin/credentials[/:id]   ; POST /api/admin/credentials/:id:test
GET    /api/admin/jobs?status=FAILED          ; POST /api/admin/jobs/:id:retry
GET    /api/admin/usage
```

---

## 12. Security, safety & compliance

- Secrets: provider credentials encrypted at rest (AES-256-GCM, key from KMS or `MASTER_KEY`); decrypted only inside workers; never sent to the browser; redact from logs.
- Uploads go directly to S3 with presigned URLs scoped to `projects/{id}/uploads/`; virus/MIME sniff; size limits.
- Moderation: run user brief + prompts through OpenAI moderation before generation; block sexual content involving minors, real-person sexual/defamatory content, extreme violence; consent checkbox for real-person photos; respect provider safety blocks — the auto-rewrite agent must make prompts genuinely compliant, never try to trick filters.
- Rate limiting per user (projects/day, concurrent pipelines).
- Licensing notes surfaced in admin docs: Wan 2.2 weights Apache-2.0 (commercial OK); HF community Spaces are third-party; edge-tts is unofficial (use Azure for commercial); MMS-TTS is non-commercial; Remotion license if team > 3; check each provider's terms for commercial output use.
- Data retention: delete project assets after N days of inactivity (configurable); user can delete project → hard delete from S3.

---

## 13. Cost & time estimate (shown before generation)

Per scene (5s), Dec 2026 list prices — keep in a `pricing` config table:
- Scene image, Gemini 3.1 Flash Image at 1K: image output ≈ 1,120 tokens × $60/1M ≈ **$0.07** (+ small input cost for reference images). Batch API halves it.
- Video clip, Wan 2.2 i2v: **$0.05** (480p, fal turbo / Replicate fast) to **$0.10** (720p). HF Space: $0 marginal but quota-limited.
- TTS: Azure free tier 0.5M chars/month, then pay-as-you-go (negligible per scene).
- LLM: a few cents per project.

Rough total: **≈ $1.5–2.5 per finished minute** (12 scenes) on paid APIs at 480p–720p, plus character images (≈ $0.07 each). Time: images ~10–30s each, clips ~30–90s each; with 4–6 parallel video slots a 1-minute video finishes in roughly 5–10 minutes.

`estimate = Σ(scene_count × unit prices) + characters × image price`, and `time = ceil(scenes / available_video_slots) × avg_clip_time + image phase`.

---

## 14. Edge cases checklist

- [ ] Zawgyi input → converted to Unicode (story fields, VO edits, subtitles)
- [ ] Mixed Burmese/English VO lines (TTS reads English words badly → normalise or transliterate)
- [ ] Story shorter/longer than target after edits → re-balance warning; "add scene" / "delete scene" / "split scene" tools
- [ ] User deletes or adds a character after scenes exist → scenes referencing it flagged
- [ ] >14 characters in one scene image request (cap refs, prioritise speakers)
- [ ] Gemini returns text but no image / multiple images → pick first image, log text
- [ ] Character drift across scenes → "regenerate with stronger reference", optional vision QA check (AGENT_PROMPTS §6)
- [ ] Wan output warps faces/limbs → retry with new seed and calmer motion prompt; "subtle motion" preset
- [ ] Clip has wrong duration/fps/0 bytes → OUTPUT_INVALID → regenerate
- [ ] Space sleeping → first call wakes it (long cold start) → longer timeout on first attempt
- [ ] All credentials exhausted → jobs wait (`WAITING_CREDENTIAL`) with ETA shown; admin notified; user can switch provider or upload
- [ ] Worker crash mid-job → lease expiry → job re-queued; partial files cleaned
- [ ] Duplicate clicks → idempotency keys
- [ ] User edits while jobs run → stale marking; running job finishes but result attached as a non-selected take if inputs changed
- [ ] Pause/resume/cancel at any stage
- [ ] Budget cap reached mid-run
- [ ] Very long video (10 min = 120 scenes) → chunked LLM, paginated board, streaming ZIP
- [ ] Mobile users (most Burmese users are mobile) → responsive wizard and board; editor usable on tablet, full on desktop
- [ ] Network drop on client → SSE reconnect with `Last-Event-ID`
- [ ] Timezone of quota resets (store UTC)
- [ ] Export fonts missing in container → CI check
- [ ] Music copyright → only bundled royalty-free library or user uploads (user attests rights)
- [ ] Deleting a project with running jobs → cancel first

---

## 15. Build milestones

1. **M1 Foundation** — monorepo, DB schema, auth, S3 uploads, BullMQ worker skeleton, SSE, provider interface + credential pool + admin credentials UI.
2. **M2 Story** — setup wizard, STORY_PLAN + SCENE_SCRIPT with schemas, validation/repair, review/edit screens, estimate.
3. **M3 Images** — Gemini adapter, character batch + lock, scene images with refs, crop/resize, manual upload, takes.
4. **M4 Voice** — normalisation (Zawgyi, numbers), Azure + edge-tts adapters, FIT_CHECK loop, SRT.
5. **M5 Video** — fal/Replicate + HF Space adapters, contract check, scheduler, Ken Burns fallback, generation board with retry/upload.
6. **M6 Editor** — EDL, timeline UI, preview, media library, music + ducking, subtitles.
7. **M7 Export** — FFmpeg render, ZIP, notifications.
8. **M8 Hardening** — budgets, moderation, rate limits, observability, load test (10 concurrent projects), Burmese QA pass.
