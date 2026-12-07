# StoryReel — Status

Milestone 3 (Images) is complete and has passed its final branch review:
a real Gemini image adapter is wired to the credential scheduler (still
`MOCK_PROVIDERS=true` by default — no real API key supplied yet), with
full CHARACTER_IMAGE and SCENE_IMAGE pipelines (dedup/idempotency, crop/
resize to video-input size, lock/retry/upload/select UI). A 3-lens
track-end round (spec + standards + a dedicated security lens for the
first real credential-decrypt/external-API surface) found 5 MAJOR + 1
MINOR (security was clean); two fix rounds closed all of them, including
one case where the first fix attempt moved a resource leak rather than
closing it — caught by the re-check, fixed for real on the second pass.
See `docs/rolepod/plans/2026-12-07-m3-images.md`'s "Final branch review"
section for the full trail. Milestones 1 (Foundation) and 2 (Story)
remain complete per their own plans and review trails.

## What works

### Milestone 3 (Images)

- **ReferenceImage persistence gap closed** (Task 1): `POST
  /api/projects/:id/references` now persists a real `ReferenceImage` row
  (storageKey/tag/width/height), not just a presigned URL — the setup
  wizard measures each upload's pixel dimensions client-side and lets
  the user tag CHARACTER/STYLE before upload.
- **Media-size config + image post-processing** (Task 2):
  `packages/core/src/media/sizes.ts` transcribes ARCHITECTURE.md §7's
  Layout→aspectRatio/video-input-size table exactly; `imageProcessing.ts`
  (built on `sharp`) normalizes to PNG, generates thumbnails, and
  crop/resizes to a target size with center-weighted cropping.
- **Real Gemini image adapter + credential-scheduler wiring** (Task 3):
  `packages/core/src/providers/gemini/GeminiImageProvider.ts` implements
  `ImageProvider` using `@google/genai` per AGENT_PROMPTS.md §7.1-7.3's
  exact prompt templates and part ordering, classifying SDK errors per
  §8.2. `apps/worker/src/providers/imageProviders.ts` is the dual-path
  dispatcher: `MOCK_PROVIDERS=true` (the active default) returns only
  `MockImageProvider` with zero DB/network code reachable; otherwise it
  wraps each enabled `gemini` credential in a real
  acquire/decrypt/call/release cycle through `credentialScheduler` — the
  first real use of M1's credential-pool infrastructure. The decrypted
  secret lives only in that call's closure; confirmed clean by a
  dedicated security-lens review (0 findings).
- **CHARACTER_IMAGE pipeline** (Task 4): `POST
  /api/projects/:id/characters/generate` enqueues one job per character;
  the processor builds the real character reference-sheet prompt, runs
  it through `runWithProviders`, uploads a content-addressed S3 object,
  and persists a versioned `Asset`. Dedupes via `inputHash` so a rerun
  with identical inputs skips generation — except when the caller
  explicitly requests a fresh take (see Regenerate below).
- **Character lock + generation board** (Task 5): `POST
  /api/projects/:id/characters/:cid/lock` sets `Character.lockedAssetId`
  (verifying the posted asset actually belongs to that character first);
  a manual-upload fallback; `/projects/:id/characters` shows every take
  as a real thumbnail (not a placeholder) with lock/generate/regenerate
  controls.
- **SCENE_IMAGE pipeline** (Task 6): `POST /api/projects/:id/scenes/run
  {stages:["image"]}` enqueues one job per scene; the processor builds
  the scene-image prompt using each scene's **locked** character
  reference images (a scene referencing an unlocked character is
  skipped with a warning, never a hard failure, per ARCHITECTURE.md
  §8.4 D7), crops/resizes the result to the video-input size, and
  auto-selects the first generated take.
- **Scene retry/upload/select + board** (Task 7): `POST
  /api/projects/:id/scenes/:sid/image/{retry,upload,select}`;
  `/projects/:id/scenes` shows real thumbnails with retry (optionally
  editing the prompt), manual upload, and take-selection controls.
- **Asset-serving route** (added during Task 5's review, not a
  numbered task): `GET /api/projects/:id/assets/:assetId` 307-redirects
  to a short-lived presigned GET URL — without this, no generated or
  uploaded image was viewable anywhere in the app. Both character and
  scene boards render real pixels through it.
- **Review-round fixes**: a Redis connection leak across 3 new routes
  (closed properly after a first attempt only moved it — see the plan's
  Final branch review for the JS default-parameter gotcha that caused
  this); `Scene.imageStatus` now reaches `FAILED` on a real processing
  error and `PENDING` (not stuck `QUEUED`) on a `CHARACTER_NOT_LOCKED`
  skip; "Retry"/"Regenerate" now always produces a genuinely new take
  (an explicit `force`/`forceRegenerate` flag bypasses the dedup
  guarantee only on that deliberate path); `GeminiImageProvider` no
  longer sends a per-reference "Reference for X" line for character-sheet
  refs (AGENT_PROMPTS §7.1 specifies no such line — only §7.2 scene
  images need it); all three BullMQ Workers (`story`/`character-image`/
  `scene-image`) now run with `concurrency: 4` instead of defaulting to
  1, so the credential pool's parallelism is actually used.

### Milestone 2 (Story)

Real STORY_PLAN + SCENE_SCRIPT pipeline (full Zod contracts, server-side
validation, one automatic repair call on failure), setup wizard,
review/edit screens, and a cost/time estimate — see
`docs/rolepod/plans/2026-12-07-m2-story.md` for the full task list and
review trail.

### Milestone 1 (Foundation)

Monorepo scaffold, Prisma schema + Zod types, Docker infra (Postgres/
Redis/MinIO), provider interfaces + mock providers + a Redis-backed
credential scheduler with an atomic circuit breaker, a BullMQ worker
skeleton, Next.js app (Auth.js, projects API, SSE), admin credentials
CRUD with AES-256-GCM encryption, and a seed + smoke-test script — see
`docs/rolepod/plans/2026-12-06-m1-foundation.md`.

## How to run locally

Local dev runs `apps/web` and `apps/worker` directly via `pnpm dev` in
separate terminals — **not** containerized. Docker Compose is scoped to
the data stores only (Postgres, Redis, MinIO); the worker's Dockerfile
(ffmpeg + fonts) exists for later prod/CI parity, not local dev.

```bash
# 1. Data stores only (minio-create-bucket is a one-shot job that creates
#    the "storyreel" bucket -- a real S3 upload/putObject fails without it)
docker compose -f infra/docker-compose.yml up -d postgres redis minio minio-create-bucket

# 2. Install deps
pnpm install

# 3. Copy env and fill in local values (see .env.example for the full list
#    and the commented-out local defaults matching infra/docker-compose.yml)
cp .env.example .env
# edit .env: set MOCK_PROVIDERS=true, DATABASE_URL (port 5434, see below),
# REDIS_URL, MASTER_KEY (32-byte base64), AUTH_SECRET, S3_* etc.
# apps/web and apps/worker each load their own .env (Next.js and Node both
# resolve dotenv files relative to the process's own cwd), so copy/symlink
# the same values into apps/web/.env and apps/worker/.env as well.

# 4. Seed a test admin + user + mock credentials
pnpm run seed

# 5. In two separate terminals:
pnpm --filter @storyreel/web dev     # http://localhost:3000
pnpm --filter @storyreel/worker dev  # tsx watch src/index.ts

# 6. Prove the M1 slice end to end
pnpm run smoke:m1

# 7. Try the full M2+M3 flow manually: sign in, visit /projects/new,
#    create a project, follow the wizard to /projects/:id/story
#    ("Generate story"), approve characters, review scenes at
#    /projects/:id/scenes, approve scenes, then /projects/:id/characters
#    to generate + lock character images, and back to /projects/:id/scenes
#    to generate scene images (all on MOCK_PROVIDERS=true fixtures).
```

Postgres is mapped to host port **5434** (not 5432 — a native, non-Docker
Postgres on the dev machine already owns 5432, and 5433 is taken by
another project's container). Redis is 6379, MinIO API 9000 / console
9001, credentials `storyreel`/`storyreel123`, bucket `storyreel`.

## What's mocked

`LLMProvider`, `VideoProvider`, and `TTSProvider` still run as fixture
implementations under `MOCK_PROVIDERS=true` (the active default).
`ImageProvider` now has a real adapter (`GeminiImageProvider`) behind the
same flag — it is fully built and unit-tested against a fake client, but
has never made a real network call: no Gemini API key has been supplied
yet. The first time a user adds a real `gemini` credential via the admin
UI and flips `MOCK_PROVIDERS=false`, a smoke call against the real API
should be the first thing done (AGENT_PROMPTS.md §7.3's own note: "verify
field names against the current SDK version"). Real adapters for Azure/
edge-tts (voice) and fal/Replicate/HF Space (video) are parked for
M4/M5; OpenAI (story) has no adapter and no milestone currently assigned.

## Known gaps

Pulled from the M1/M2/M3 plans' Follow-ups sections, not invented:

- **Gemini chat-mode and Batch API** (ARCHITECTURE.md §4.2/§4.4's
  optional modes) are not built — M3 always uses the normal, stateless,
  parallel-calls API.
- **Consistency QA vision check** (AGENT_PROMPTS.md §6, an optional
  post-generation character-drift check) is not built.
- **Prompt auto-rewrite after a safety block** (AGENT_PROMPTS.md §5) is
  not built — a `SAFETY_BLOCKED` result just surfaces the block today.
- **Credential health-check cron** (ARCHITECTURE.md §8.1, "every 10 min:
  cheap ping per credential") is not built — health only updates via the
  admin "test now" button or the scheduler's own circuit breaker during
  real traffic.
- **No 720p-tier processed scene-image variant** — only the
  `hfSpace480p` tier is produced; a 720p variant is a cheap addition once
  M5 picks a real video provider tier.
- **Worker concurrency is a fixed `4`**, not dynamically derived from how
  many credentials are actually enabled for a given provider — simplest
  viable for now; revisit if a real deployment's credential count varies
  a lot.
- **The two "approve" routes** (`/projects/:id/story/approve`,
  `/projects/:id/scenes/approve`, from M2) still live outside the `/api`
  tree ARCHITECTURE.md §11 documents — accepted deviation, harmless
  today, revisit if `/api`-scoped middleware (rate limiting, logging,
  CSRF) is ever added.
- **VO-budget calibration** and **`countBurmeseSyllables`'s kinzi/
  stacked-final-conjunct simplification** (both from M2) are deferred
  until M4 builds real TTS.
- **No relational `Setting` model** (from M2) — scene locations live only
  inside `Project.story`'s JSON blob.
- **Scene-edit staleness marking** (ARCHITECTURE.md §5) is still only a
  code comment, not an enforcement, even though `Asset` rows now exist —
  M3's own PATCH routes don't mark downstream assets `STALE` on an
  upstream edit yet.
- **No Prisma migration history** (`prisma/migrations`) — all schema
  changes so far used `prisma db push`. Fine for pre-production dev;
  introduce real migrations before any production deploy.
- Auth is still a dev/test stub (email-only, no password) — must not
  reach a real deploy.
- Admin credentials page is still read-only (no add/edit/test-now UI).
- SSE still has no reconnect replay (`Last-Event-ID` is acknowledged,
  not replayed).
- Rate limiting per user, moderation pipeline, budget cap enforcement are
  scheduled for M8 Hardening.

## Next milestone plan (M4 Voice, per ARCHITECTURE.md §15)

M4 adds text normalization and the real TTS pipeline:

- Burmese text normalization: Zawgyi → Unicode detection/conversion,
  digit/date/currency-to-words, emoji stripping, `။`/`၊` pause mapping
  (ARCHITECTURE.md §6.2) — needed before any real TTS call.
- Real Azure Speech adapter (primary) and an edge-tts adapter (fallback)
  behind the existing `TTSProvider` interface, following M3's pattern:
  build the real adapter, keep `MOCK_PROVIDERS=true` as the active
  default, no real credential/network call until the user supplies one.
- TTS + FIT_CHECK job: synthesize each scene's voiceover, measure
  duration, and run the §6.3 fit strategy in order (rate up to +25%,
  shorten via the VO-Fitter LLM agent, extend the scene/chain a clip,
  or accept a shorter-than-clip voiceover as-is).
- Per-scene SRT subtitle cues from TTS word-boundary data.
- This is also the natural point to revisit the VO-budget calibration
  and `countBurmeseSyllables` Known gaps above, now that real TTS exists
  to calibrate against.
