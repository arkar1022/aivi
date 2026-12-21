# StoryReel — Status

**All 8 milestones from ARCHITECTURE.md §15 are complete.** Milestone 8
(Hardening), the final one, has passed its own final branch review:
real `UsageLedger` write-through + per-project budget cap enforcement
(a previously-undiscovered gap — that table had never been written to
anywhere in this codebase despite the ZIP manifest already reading it),
per-user rate limiting (projects/day + concurrent pipelines), a
moderation pass before story generation, structured logging, a
credential health-check cron, a real fix for this project's
long-standing "flaky test" problem (the root cause was misdiagnosed by
two earlier milestones' own reviews — see below), a 10-concurrent-
project load test, and a Burmese-text QA pass that found and fixed a
real syllable-counting bug. A 3-lens track-end round (spec + standards
+ security, since this milestone touches real credential/API surfaces)
found 0 BLOCKER / 4 MAJOR / 4 MINOR — including a genuine
abuse-resistance gap (the per-scene retry routes had no budget/rate-
limit gate at all) — all 4 MAJORs fixed and re-checked ADDRESSED. See
`docs/rolepod/plans/2026-12-07-m8-hardening.md`'s "Final branch
review" section for the full trail. Milestones 1-7 remain complete
per their own plans and review trails.

**Three real, previously-undiscovered bugs were found and fixed during
this milestone**, surfaced only once the system was driven end-to-end
for real (every prior "integration test" in this codebase either
called a processor directly or hand-rolled its own fake worker, never
the real `apps/worker` dispatcher through the real HTTP routes):

1. `POST /api/projects/:id/story/generate` — the enqueued BullMQ
   payload was missing `type: "STORY_PLAN"`. The shared `story` queue's
   dispatcher keys off `job.data.type` and silently no-ops without it:
   BullMQ marked the job "completed", but `Job.status` in Postgres
   never left `QUEUED` since the real processor never ran. **This has
   been broken since M1** — the sibling `scenes/generate` route added
   the correct field in M2 but `story/generate` was never updated to
   match. Found by the M8 load test, fixed directly.
2. `Job.status` was never updated anywhere in production code after
   creation (always stuck at `QUEUED`) — every processor updated the
   `JobEvent` audit trail and published an SSE message, but neither
   touched the `Job` row's own `status` column. This would have made
   M8's own new `checkConcurrentPipelines` rate limit block real users
   forever after their first job. Found while building M8 Task 2,
   fixed immediately with a shared `updateJobStatus` helper wired into
   all 8 processors.
3. `MockImageProvider`/`MockVideoProvider`'s fixtures were plain
   placeholder bytes, not real decodable media — `sharp` (image
   crop/resize) and `ffprobe` (video validation) both correctly
   rejected them the first time a real end-to-end run reached those
   stages. Every prior test used a per-test spy injecting real bytes
   instead (the same workaround class already known for
   `MockTTSProvider`). Both now build a real fixture lazily (a tiny
   `sharp`-generated PNG; a real MP4 via `renderKenBurns` over that
   same image). Found by the M8 load test, fixed directly.

**This project's long-standing intermittent test failures were also
misdiagnosed twice before being fixed for real.** M6 and M7's own
track-end reviews each concluded the cause was "a `JobEvent`-before-
`Job` delete-order bug in exactly 3 retry-route test files." Directly
verifying this during M8 (forcing every test file to run sequentially
via `vitest --pool=forks --poolOptions.forks.singleFork`) proved every
single test in both the worker and web suites passes with zero
failures under that constraint — while the same code, run with
vitest's default cross-file parallelism, showed a *different*,
non-fixed set of 1-5 files failing each run. The real cause is
vitest's own parallel worker pool racing multiple test files against
the one shared dev Postgres instance. Fixed for real with
`fileParallelism: false` in new `apps/worker/vitest.config.ts` and
`apps/web/vitest.config.ts` files (neither package had one before),
verified clean across many repeated runs.

## What works

### Milestone 8 (Hardening)

- **`UsageLedger` write-through + budget cap enforcement** (Task 1):
  every processor that sets `Asset.costUsd` now also writes a matching
  `UsageLedger` row (`apps/worker/src/lib/usageLedger.ts`); `checkBudget`
  (`apps/web/src/lib/budget.ts`) gates every job-creation route
  (including, after the track-end review, the three per-scene retry
  routes) with a clear `402 BUDGET_EXCEEDED`, never a job that gets
  created and fails later.
- **Rate limiting per user** (Task 2): `checkProjectsPerDay` (Redis,
  UTC-keyed) and `checkConcurrentPipelines` (a live Postgres count of
  in-flight `Job` rows) gate the same routes with a clear
  `429 RATE_LIMITED`.
- **Moderation pass before generation** (Task 3): a `ModerationProvider`
  interface, mock-or-real behind `MOCK_PROVIDERS` like every other
  provider surface; `OpenAIModerationProvider` wraps the real `openai`
  SDK's moderation endpoint. `storyPlan.ts` moderates the brief +
  character notes before the STORY_PLAN LLM call; a flagged result
  ends the job `FAILED` with a `MODERATION_BLOCKED` JobEvent, never a
  silent pass-through.
- **Structured observability** (Task 4): a `pino`-based structured
  logger (`apps/worker/src/lib/logger.ts`) replaces every ad hoc
  `console.error` call across all 8 worker processors — `JobEvent`'s
  own domain-level Postgres record is untouched, this is a
  complementary process-level stdout log.
- **Credential health-check cron + `ALLOW_SCENE_EXTEND` resolution**
  (Task 5): a `.unref()`'d 10-minute interval calls `checkContract` on
  every enabled `hf_space` credential (the only provider type that
  implements it); `ALLOW_SCENE_EXTEND` was confirmed fully superseded
  by M6's `assembleEdl` (which extends scenes unconditionally,
  independent of the flag) and removed as dead code rather than wired
  to a no-op.
- **Load test** (Task 6): `pnpm run loadtest:m8` drives 10 concurrent
  projects through the full real pipeline (story → characters →
  scenes → images/audio/clips → EDL assemble → ZIP export) against a
  real local worker + Postgres + Redis + MinIO stack. A real run
  reliably passes 10/10 in ~6.6 seconds under `MOCK_PROVIDERS=true`.
- **Burmese QA pass** (Task 7): found and fixed a real
  `countBurmeseSyllables` overcounting bug for plain virama-stacked
  conjuncts (e.g. "ဗုဒ္ဓ" Buddha, a Pali/Sanskrit loanword pattern
  distinct from the kinzi pattern M4 already fixed). Also found and
  documented (not fixed — needs a product decision) that mixed
  Zawgyi+Unicode text within one line corrupts the Unicode segment,
  and confirmed the "mixed Burmese/English VO lines" edge case (§14)
  remains genuinely unimplemented.

### Milestones 1-7

- **M7 (Export)**: real FFmpeg render pipeline (concat/setpts/tpad,
  adelay+amix+real sidechaincompress ducking, sharp+SVG subtitle
  overlay), ZIP export matching §10's layout, export options UI. See
  `docs/rolepod/plans/2026-12-07-m7-export.md`.
- **M6 (Editor)**: EDL data model + real scene-extend, assemble/save
  API, timeline UI, media library, music+ducking, subtitle styling,
  preview player. See `docs/rolepod/plans/2026-12-07-m6-editor.md`.
- **M5 (Video)**: real fal/Replicate/HF Space adapters, VIDEO_CLIP job
  (provider ladder → ffprobe validation → Ken Burns fallback), clip
  retry/upload/select UI. See `docs/rolepod/plans/2026-12-07-m5-video.md`.
- **M4 (Voice)**: Burmese text normalization, real Azure Speech +
  edge-tts adapters, TTS+FIT_CHECK job, SRT subtitles, audio
  retry/upload/select UI. See `docs/rolepod/plans/2026-12-07-m4-voice.md`.
- **M3 (Images)**: real OpenAI Images API adapter, CHARACTER_IMAGE/SCENE_IMAGE
  pipelines with dedup/idempotency, crop/resize, lock/retry/upload/
  select UI. See `docs/rolepod/plans/2026-12-07-m3-images.md`.
- **M2 (Story)**: real STORY_PLAN + SCENE_SCRIPT pipeline, setup
  wizard, review/edit screens, cost/time estimate. See
  `docs/rolepod/plans/2026-12-07-m2-story.md`.
- **M1 (Foundation)**: monorepo scaffold, Prisma schema, Docker infra,
  provider interfaces + credential scheduler, BullMQ worker skeleton,
  Next.js app (Auth.js, projects API, SSE), admin credentials CRUD. See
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

# 3. Copy env and fill in real values (see .env.example for the full list
#    and the commented-out local defaults matching infra/docker-compose.yml).
#    No .env file exists in this checkout today -- apps/web and apps/worker
#    each load their own .env (Next.js and Node both resolve dotenv files
#    relative to the process's own cwd), so copy/symlink the same values
#    into apps/web/.env and apps/worker/.env.
cp .env.example .env
# edit .env: set MOCK_PROVIDERS=true, DATABASE_URL (port 5434, see below),
# REDIS_URL, MASTER_KEY (32-byte base64), AUTH_SECRET, S3_* etc.

# 4. Seed a test admin + user + mock credentials
pnpm run seed

# 5. In two separate terminals:
pnpm --filter @storyreel/web dev     # http://localhost:3000
pnpm --filter @storyreel/worker dev  # tsx watch src/index.ts

# 6. Prove the M1 slice end to end
pnpm run smoke:m1

# 7. Prove the full pipeline under concurrent load (M8)
pnpm run loadtest:m8

# 8. Try the full flow manually: sign in, visit /projects/new, create a
#    project, follow the wizard to /projects/:id/story ("Generate story"),
#    approve characters, review scenes at /projects/:id/scenes, approve
#    scenes, generate + lock character images, generate scene images,
#    audio, and clips per scene, then visit /projects/:id/editor:
#    "Assemble timeline", reorder/trim scenes, swap in a library asset,
#    add a Ken Burns clip from a still image, pick/upload music with
#    ducking, edit subtitle style, preview playback, then use the Export
#    panel to export an MP4 and a ZIP -- all on MOCK_PROVIDERS=true
#    fixtures.
```

Postgres is mapped to host port **5434** (not 5432 — a native, non-Docker
Postgres on the dev machine already owns 5432, and 5433 is taken by
another project's container). Redis is 6379, MinIO API 9000 / console
9001, credentials `storyreel`/`storyreel123`, bucket `storyreel`.

## What's mocked

`LLMProvider` still runs as a fixture implementation under
`MOCK_PROVIDERS=true` (the active default). `ImageProvider`
(`OpenAIImageProvider`), `TTSProvider` (`AzureTTSProvider`/
`EdgeTTSProvider`), and `VideoProvider` (`FalVideoProvider`/
`ReplicateVideoProvider`/`HfSpaceVideoProvider`) all have real adapters
behind the same flag — fully built and unit-tested against fake
clients, but none has ever made a real network call: no OpenAI image
credential is configured yet, and Azure, fal, Replicate, or HF Space
providers have not been smoke-tested. The
moderation surface (`OpenAIModerationProvider`, M8) is the same way —
built, tested, never called for real. The first time a user adds a
real credential via the admin UI and flips `MOCK_PROVIDERS=false`, a
smoke call against the real API should be the first thing done for
whichever provider that is. OpenAI (story generation itself, as
opposed to moderation) has no adapter and no milestone currently
assigned. M8's "notifications" are scoped to the existing SSE/JobEvent
channel only — no email/SMTP provider exists anywhere in this
codebase.

## Known gaps

Pulled from the M1-M8 plans' Follow-ups sections, not invented:

- **Mixed Zawgyi+Unicode text within one line corrupts the Unicode
  segment** (M8) — `myanmar-tools`-based detection/conversion operates
  on the whole string; needs a chunking-strategy product decision.
- **"Mixed Burmese/English VO lines" (§14) has no implementation** (M8)
  — no abbreviation table, no transliteration rule specified anywhere.
  English words pass through `normalizeBurmeseText` unchanged.
- **`mockVideoProvider.ts`'s fixture always sizes to `landscape`**
  regardless of the requested project layout (M8, test-fixture-only).
- **A small `usedProviderId` capture pattern is duplicated** across
  `characterImage.ts`/`sceneImage.ts`/`videoClip.ts` (M8) —
  `runWithProviders` returning the winning provider's id directly would
  remove it.
- **`checkBudget`/`checkConcurrentPipelines` are check-then-act with no
  transactional lock** (M8) — a narrow timing race could allow a brief
  overshoot of a stated cap/limit under concurrent requests from the
  same user.
- **Whether `export/route.ts`'s MP4/ZIP job creation needs the same
  budget/rate-limit gate** (M8) was raised but not resolved — an open
  product question (archiving/rendering already-paid assets, arguably
  no new provider spend), not a confirmed bug.
- **`streamToBuffer`/`fetchAssetBytes` centralization** (carried from
  M7) still doesn't cover `sceneImage.ts`/`characterImage.ts`.
- **Real email notification** (carried from M7) — SSE/JobEvent only.
- **No real libass-based subtitle burning, frame interpolation/
  upscaling, or real `xfade` transitions** (carried from M7) — the
  current PNG-overlay/hard-cut-concat approach works and is tested.
- **No golden-image CI check for Burmese subtitle shaping** (carried
  from M7, §9's own explicit instruction) — no CI harness exists yet.
- **`createSwapAssetCommand` (editor asset-replace) doesn't recompute
  `start`** (carried from M6) — shares the bug class
  `createReorderScenesCommand`/`createTrimClipCommand` had fixed, but
  wasn't itself touched by that fix.
- **The EDL `transition` field is schema-only** (carried from M6) —
  `assembleEdl` never sets one.
- **No per-clip voice-track volume UI** (carried from M6).
- **Subtitle cue `text`/`start`/`end` aren't editable** (carried from
  M6) — only `subtitleStyles.default` is.
- **Chain-a-second-clip** (carried from M6, §6.3 point 3's third
  scene-extend strategy) is not implemented.
- **No real thumbnail-generation pass** (carried from M6) — the
  timeline shows a colored block + label per clip.
- **Automated face/limb-warp detection + seed-retry** (carried from
  M5, §14) — no vision QA pass exists.
- **No real smoke-test against fal/Replicate/HF Space's actual APIs**
  (carried from M5) — recommended the first time any gets a real
  credential and `MOCK_PROVIDERS=false`.
- **`VIDEO_PROVIDER_ORDER` has no env override** (carried from M5).
- **Clip/audio `inputHash` cache-key completeness** (carried from
  M4/M5) — clip is keyed on raw `motionPrompt` only; audio is keyed on
  the initial voiceover only, not the post-shorten text.
- **OpenAI image batch generation** (carried from M3) is not built.
- **Consistency QA vision check** and **prompt auto-rewrite after a
  safety block** (carried from M3) are not built.
- **No 720p-tier processed scene-image variant** (carried from M3).
- **Worker concurrency is a fixed `4`** (most queues) or **`2`**
  (`render`/`zip`, CPU-bound local compute) — not dynamically derived
  from enabled-credential count.
- **The two "approve" routes** (carried from M2) still live outside
  the `/api` tree.
- **No relational `Setting` model** (carried from M2).
- **Scene-edit staleness marking** (§5) is still only a code comment.
- **No Prisma migration history** — all schema changes used
  `prisma db push`. Introduce real migrations before any production
  deploy.
- **Auth is still a dev/test stub** (email-only, no password) — must
  not reach a real deploy.
- **Admin credentials page is still read-only** (no add/edit/test-now
  UI) — adding real credentials currently requires a direct DB write
  (encrypted via the same AES-256-GCM scheme the app itself uses).
- **SSE still has no reconnect replay.**

## This is the end of the planned build

All 8 milestones ARCHITECTURE.md §15 names are complete, reviewed, and
merged. The Known Gaps above are every carried-forward and newly-found
limitation this project has accumulated across the whole build — not
silently dropped, all real and traceable to the plan/review that found
them. The natural next steps, in rough priority order for anyone
picking this up:

1. Supply a real credential (OpenAI Images, Azure Speech, fal/Replicate/HF
   Space, OpenAI for moderation) and flip `MOCK_PROVIDERS=false` for
   that one provider — smoke-test it for real before trusting it in
   production, per every milestone's own disclosed caveat that no real
   adapter has ever made a live call.
2. Introduce real Prisma migrations before any production deploy —
   every schema change so far used `prisma db push`.
3. Replace the dev-stub auth (email-only, no password) with real
   authentication before any real deploy.
4. Close the mixed-Zawgyi/mixed-English-Burmese text gaps (M8) if
   real-world Burmese input turns out to need them — both are
   documented, open product decisions, not silent gaps.
5. Everything else in Known Gaps, roughly in the order a real
   production rollout would surface it.
