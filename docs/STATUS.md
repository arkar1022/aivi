# StoryReel — Status

Milestone 6 (Editor) is complete and has passed its final branch
review: the EDL (edit decision list) data model + pure assembly logic
(implementing real scene-extend — 0.8× playback and hold-last-frame —
closing M4's deferred `SCENE_EXTEND_NEEDED` gap), an assemble/save API
surface reusing the project's existing optimistic-locking pattern, a
timeline/editor UI (reorder, trim, undo/redo, autosave), a media
library + Ken Burns "image to clip" action, a music library with
ducking, subtitle styling, and a client-side HTML5 preview player. A
2-lens track-end round (spec + standards — no R4/high-risk surface in
this milestone) found 0 BLOCKER / 4 MAJOR / 4 MINOR: a real bug where
reorder/trim never recomputed scene `start` times (so a reorder had no
effect on playback order), a stale-closure bug in the preview player's
clock loop, a triplicated type, and `docs/STATUS.md` itself not being
updated for M6 — the first three fixed and re-checked ADDRESSED in
code, the fourth closed by this rewrite. See
`docs/rolepod/plans/2026-12-07-m6-editor.md`'s "Final branch review"
section for the full trail. Milestones 1-5 remain complete per their
own plans and review trails.

## What works

### Milestone 6 (Editor)

- **EDL schema + pure assembly/scene-extend logic** (Task 1):
  `packages/core/src/schemas/edl.ts` transcribes ARCHITECTURE.md §9's
  EDL JSON shape field-for-field, plus one disclosed extension
  (`freezeTailSec`, for the hold-last-frame strategy). `assembleEdl`
  builds a default EDL from each scene's selected assets and
  implements §6.3 point 3's first two real scene-extend strategies
  (0.8× speed, then hold-last-frame) — chaining a second clip is not
  implemented (see Known gaps).
- **EDL assemble/save + music upload routes** (Task 2): `POST
  .../edl/assemble` and `PUT .../edl` reuse `PATCH /api/projects/:id`'s
  exact optimistic-locking pattern (`version` check, `P2025` → 409
  `VERSION_CONFLICT`). `POST .../music/upload` mirrors the existing
  clip/audio upload routes for a manual `Asset(kind=MUSIC)`.
- **Timeline/editor UI shell** (Task 3): `/projects/:id/editor` renders
  the assembled EDL as a reorderable, trimmable scene list with
  undo/redo (`useEdlHistory`, a pure `past`/`present`/`future` command
  stack) and debounced autosave with non-destructive conflict handling.
- **Media library + music + subtitle style panels** (Task 4): a Ken
  Burns route (`POST .../media/ken-burns`) turns a still image into a
  project-level library clip without touching any real video provider;
  panels for swapping track assets, picking/uploading music with
  gain/ducking controls, and editing subtitle style.
- **Preview player** (Task 5): a client-side HTML5 compositor —
  video track cycling (respecting `speed`/`freezeTailSec`), voice +
  music audio tracks (music ducked under voice via a disclosed
  flat-gain approximation, not real sidechain compression — that's
  FFmpeg's job at render time, M7), and a DOM-overlaid subtitle cue.

### Milestones 1-5

- **M5 (Video)**: real fal/Replicate/HF Space adapters, VIDEO_CLIP job
  (provider ladder → ffprobe validation → Ken Burns fallback), clip
  retry/upload/select UI. See `docs/rolepod/plans/2026-12-07-m5-video.md`.
- **M4 (Voice)**: Burmese text normalization, real Azure Speech +
  edge-tts adapters, TTS+FIT_CHECK job, SRT subtitles, audio
  retry/upload/select UI. See `docs/rolepod/plans/2026-12-07-m4-voice.md`.
- **M3 (Images)**: real Gemini adapter, CHARACTER_IMAGE/SCENE_IMAGE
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

# 7. Try the full M2-M6 flow manually: sign in, visit /projects/new,
#    create a project, follow the wizard to /projects/:id/story
#    ("Generate story"), approve characters, review scenes at
#    /projects/:id/scenes, approve scenes, then /projects/:id/characters
#    to generate + lock character images, back to /projects/:id/scenes
#    to generate scene images, generate audio per scene, generate a clip
#    per scene, then visit /projects/:id/editor: "Assemble timeline",
#    reorder/trim scenes, swap in a library asset, add a Ken Burns clip
#    from a still image, pick/upload music with ducking, edit subtitle
#    style, and preview playback — all on MOCK_PROVIDERS=true fixtures.
```

Postgres is mapped to host port **5434** (not 5432 — a native, non-Docker
Postgres on the dev machine already owns 5432, and 5433 is taken by
another project's container). Redis is 6379, MinIO API 9000 / console
9001, credentials `storyreel`/`storyreel123`, bucket `storyreel`.

## What's mocked

`LLMProvider` still runs as a fixture implementation under
`MOCK_PROVIDERS=true` (the active default). `ImageProvider`
(`GeminiImageProvider`), `TTSProvider` (`AzureTTSProvider`/
`EdgeTTSProvider`), and `VideoProvider` (`FalVideoProvider`/
`ReplicateVideoProvider`/`HfSpaceVideoProvider`) all now have real
adapters behind the same flag — fully built and unit-tested against
fake clients, but none has ever made a real network call: no Gemini,
Azure, fal, Replicate, or HF Space credential has been supplied yet.
The first time a user adds a real credential via the admin UI and
flips `MOCK_PROVIDERS=false`, a smoke call against the real API should
be the first thing done for whichever provider that is. OpenAI (story)
has no adapter and no milestone currently assigned. M6's editor has no
provider surface at all — it is pure data-model/UI work.

## Known gaps

Pulled from the M1-M6 plans' Follow-ups sections, not invented:

- **`createSwapAssetCommand` (editor asset-replace) doesn't recompute
  `start`** (M6, surfaced by the fix-verify re-check) — shares the same
  bug class `createReorderScenesCommand`/`createTrimClipCommand` just
  had fixed, but wasn't itself touched by that fix.
- **The EDL `transition` field is schema-only** (M6, §9) —
  `assembleEdl` never sets one and no UI edits it.
- **No per-clip voice-track volume UI** (M6, §9's "per-clip volume") —
  only the music track exposes `gainDb` today.
- **Subtitle cue `text`/`start`/`end` aren't editable** (M6, §9's
  "text/subtitle editing") — only `subtitleStyles.default` is.
- **3 pre-existing retry-route test files** (`audio/retry`,
  `image/retry`, `clip/retry`) delete `Job` rows without deleting
  dependent `JobEvent` rows first in `afterAll`, causing a
  `JobEvent_jobId_fkey` violation only under full-suite parallelism
  (pass in isolation) — a real, fixable test-isolation gap, not
  introduced by M6.
- **Chain-a-second-clip** (M6, §6.3 point 3's third scene-extend
  strategy) is not implemented — needs a second real generation call
  per extended scene.
- **`freezeTailSec` isn't honored by any real renderer yet** (M6) — the
  EDL field exists and is previewed client-side, but M7's FFmpeg
  render task will need to hold the last frame for real.
- **No real thumbnail-generation pass** (M6) — the timeline shows a
  colored block + label per clip instead of an extracted frame.
- **Preview ducking is a flat gain reduction, not real sidechain
  compression** (M6) — acceptable for a preview; FFmpeg's
  `sidechaincompress` is the real mix at render time (M7).
- **Automated face/limb-warp detection + seed-retry** (M5, §14) — no
  vision QA pass exists; `probeVideo` only checks duration/fps/
  resolution, not visual content.
- **HF Space health-check cron** (M5, §8.4) — `checkContract` exists
  as a callable method but nothing calls it on a schedule yet.
- **No real smoke-test against fal/Replicate/HF Space's actual APIs**
  (M5) — recommended the first time any of the three gets a real
  credential and `MOCK_PROVIDERS=false`.
- **`MockVideoProvider`'s fixture isn't decodable video** (M5).
- **`VIDEO_PROVIDER_ORDER` has no env override** (M5, §4.5).
- **Clip `inputHash` is keyed on the raw `motionPrompt` only** (M5) —
  a camera-only or style-only edit won't bust the clip cache.
- **`videoProviders.test.ts`'s lease-release-on-throw path is
  untested** (M5) — code correct by inspection, coverage gap only.
- **Real VO-budget calibration** is still blocked on a real Azure
  credential; `VO_MAX_UNITS_PER_SCENE = 14` remains a placeholder.
- **`ALLOW_SCENE_EXTEND` has no config/env wiring** — `decideFitAction`
  accepts it as a parameter but nothing sets it true yet (M6's
  `assembleEdl` implements the extend logic independent of this flag,
  at EDL-assembly time rather than inside the FIT_CHECK job).
- **`EdgeTTSProvider` never honors a WAV format request** — always
  emits MP3.
- **`MockTTSProvider`'s fixture isn't decodable audio**.
- **`inputHash` for audio is keyed on the initial voiceover only**, not
  the post-shorten text.
- **Gemini chat-mode and Batch API** (M3) are not built.
- **Consistency QA vision check** and **prompt auto-rewrite after a
  safety block** (M3) are not built.
- **Credential health-check cron** (§8.1) is not built.
- **No 720p-tier processed scene-image variant** (M3).
- **Worker concurrency is a fixed `4`** (M3), not dynamically derived
  from enabled-credential count.
- **The two "approve" routes** (M2) still live outside the `/api` tree.
- **No relational `Setting` model** (M2).
- **Scene-edit staleness marking** (§5) is still only a code comment.
- **No Prisma migration history** — all schema changes used
  `prisma db push`. Introduce real migrations before any production
  deploy.
- Auth is still a dev/test stub (email-only, no password) — must not
  reach a real deploy.
- Admin credentials page is still read-only.
- SSE still has no reconnect replay.
- Rate limiting per user, moderation pipeline, budget cap enforcement
  are scheduled for M8 Hardening.

## Next milestone plan (M7 Export, per ARCHITECTURE.md §15)

M7 renders the assembled EDL into real deliverables:

- **FFmpeg render**: build a real filtergraph from the EDL
  (`concat`/`xfade` for video, `adelay`+`amix` for voice, real
  `sidechaincompress` for music ducking — replacing M6 preview's flat
  approximation, `ass` filter for subtitles with Noto Sans Myanmar via
  libass/HarfBuzz for correct Myanmar shaping) — a `RENDER` job
  producing `Asset(kind=RENDER)`, honoring `freezeTailSec` for real
  this time.
- **ZIP export**: package raw assets per §10's documented layout
  (manifest, story, characters, scenes, audio, subtitles, render),
  streamed to S3 via multipart upload for large projects.
- **Notifications**: email/notify when a long-running render or ZIP
  job finishes.
- **Export options UI**: resolution, burned subtitles on/off, music
  on/off, per §10.
