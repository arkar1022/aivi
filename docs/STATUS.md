# StoryReel — Status

Milestone 7 (Export) is complete and has passed its final branch
review: a real FFmpeg render pipeline (concat/setpts/tpad for video,
adelay+amix+real sidechaincompress ducking for audio, sharp+SVG
subtitle-overlay PNGs composited via FFmpeg's `overlay` filter — the
local FFmpeg build has no `ass`/`subtitles`/`drawtext` filter, confirmed
via `ffmpeg -filters`), a ZIP export matching ARCHITECTURE.md §10's
documented layout exactly, and an export options UI with SSE-driven
progress. A 2-lens track-end round (spec + standards — no R4/
high-risk surface in this milestone) found 1 BLOCKER / 4 MAJOR / 2
MINOR: a triplicated S3-fetch helper, an orphaned-
multipart-upload leak on a mid-build ZIP error, a stale "latest render"
pick, a genuinely stale ZIP dedupe cache (regenerate an asset, re-export,
silently got the old archive back), and a missing `{project-slug}/`
top-level ZIP directory — all 5 fixed and re-checked ADDRESSED. See
`docs/rolepod/plans/2026-12-07-m7-export.md`'s "Final branch review"
section for the full trail. Milestones 1-6 remain complete per their
own plans and review trails.

## What works

### Milestone 7 (Export)

- **Subtitle overlay PNG renderer** (Task 1):
  `packages/core/src/media/subtitleOverlay.ts`'s `renderSubtitleOverlayPng`
  rasterizes a subtitle cue as a transparent PNG via `sharp`+SVG,
  confirmed to shape Myanmar stacked conjuncts correctly against the
  system's Noto Sans Myanmar font — the workaround for this dev
  machine's FFmpeg build having no text-rendering filter at all.
- **EDL-to-MP4 render filtergraph + executor** (Task 2):
  `packages/core/src/media/renderEdl.ts`'s `renderEdl` builds one
  single `-filter_complex` FFmpeg invocation: per-clip `trim`+`setpts`
  (speed) + `tpad` (`freezeTailSec`) hard-cut `concat` for video;
  `volume`+`adelay`+`amix` for voice; the same shape for music with
  real `sidechaincompress` ducking against the voice track (not a flat
  gain approximation); subtitle PNGs composited via time-gated
  `overlay` filters. All transitions render as a hard-cut `concat`
  (disclosed scope floor — real `xfade` crossfades are a follow-up).
- **RENDER job processor + export route (MP4 path)** (Task 3):
  `POST /api/projects/:id/export {type:"mp4"}` requires an assembled
  EDL (400 `NO_EDL` otherwise), dedupes by a hash of the EDL + options,
  and ends with a real `Asset(kind=RENDER)` + a `RENDER_READY`
  JobEvent — this milestone's "notify" mechanism (see What's mocked).
- **ZIP job processor + export route (ZIP path)** (Task 4):
  `POST .../export {type:"zip"}` packages every project asset into
  §10's documented layout (`manifest.json`, `story/`, `characters/`,
  `references/`, `scenes/NNN/`, `audio/music/`, `subtitles/full.srt`+
  `full.ass`, `render/final.mp4` only if a prior render exists), all
  nested under one derived `{slugified-title}-{short-id}/` top-level
  directory, streamed to S3 via `archiver` → `@aws-sdk/lib-storage`'s
  multipart `Upload`. `archiver@8.0.0` turned out to have rewritten its
  API (an ESM `ZipArchive` class, no classic factory function) —
  discovered by reading the installed package's source directly, since
  neither it nor `@types/archiver` documents this; typed via a local
  ambient `.d.ts`.
- **Export options UI** (Task 5): a resolution select (per-layout
  sizes from §7), burn-subtitles/include-music toggles, and Export
  MP4/ZIP buttons with SSE-driven progress and a download link via the
  existing signed-URL asset route.

### Milestones 1-6

- **M6 (Editor)**: EDL data model + real scene-extend, assemble/save
  API, timeline UI, media library, music+ducking, subtitle styling,
  preview player. See `docs/rolepod/plans/2026-12-07-m6-editor.md`.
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

# 7. Try the full M2-M7 flow manually: sign in, visit /projects/new,
#    create a project, follow the wizard to /projects/:id/story
#    ("Generate story"), approve characters, review scenes at
#    /projects/:id/scenes, approve scenes, then /projects/:id/characters
#    to generate + lock character images, back to /projects/:id/scenes
#    to generate scene images, generate audio per scene, generate a clip
#    per scene, then visit /projects/:id/editor: "Assemble timeline",
#    reorder/trim scenes, swap in a library asset, add a Ken Burns clip
#    from a still image, pick/upload music with ducking, edit subtitle
#    style, preview playback, then use the Export panel to export an
#    MP4 (verify burned subtitles, ducked music, a sped-up/frozen-tail
#    scene) and a ZIP (verify the documented layout) — all on
#    MOCK_PROVIDERS=true fixtures.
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
has no adapter and no milestone currently assigned. M7's render/ZIP
pipeline has no provider surface at all — it is pure local compute
(FFmpeg, `sharp`, S3) with no credential involved. M7's "notifications"
are scoped to the existing SSE/JobEvent channel only — no email/SMTP
provider exists anywhere in this codebase.

## Known gaps

Pulled from the M1-M7 plans' Follow-ups sections, not invented:

- ~~**`countBurmeseSyllables` overcounted plain-virama stacked conjuncts**
  (M4, surfaced by M8 Hardening Task 7's adversarial audit)~~ —
  **Fixed (M8 Hardening Task 7)**: the M4 kinzi fix only handled the
  consonant+asat+virama pattern; a bare consonant+virama+consonant
  conjunct (no asat — e.g. "ဒ္ဓ" in "ဗုဒ္ဓ", Pali/Sanskrit loanword
  stacking) fell through uncaught, overcounting by 1 per occurrence
  (3 instead of 2 for "ဗုဒ္ဓ"). `packages/core/src/text/burmeseSyllables.ts`
  now folds the upper (virama-prefixed) consonant into the preceding
  syllable as its coda, per the Unicode Myanmar block description and a
  dictionary IPA for ဗုဒ္ဓ (/boʊʔda̰/, 2 syllables).
- **Mixed Zawgyi+Unicode text in one line corrupts the Unicode part**
  (M4, found by M8 Hardening Task 7's adversarial audit, not fixed) —
  `myanmar-tools`' detector/converter operate on the whole string with
  no per-segment concept; a line combining an already-Unicode segment
  with a genuinely Zawgyi one gets the WHOLE string converted once the
  Zawgyi segment pushes the probability over threshold, garbling the
  Unicode segment. Fixing this needs a segment-aware (e.g. per-sentence
  or per-chunk) detection/conversion pass — a product/design decision
  (chunking granularity, confidence on short chunks) out of scope for a
  narrow bug fix; pinned as a regression test documenting the current
  behaviour in `burmeseNormalize.test.ts`.
- **Mixed Burmese/English VO lines are not normalised or transliterated**
  (M4, ARCHITECTURE.md §14's own named edge case; confirmed still open
  by M8 Hardening Task 7's audit) — `normalizeBurmeseText` passes
  embedded English words/abbreviations through completely unchanged for
  TTS; §6.2's "spell out common English abbreviations" has no
  implementation anywhere in the file either (no abbreviation table
  exists). Needs a product decision on which abbreviations and what
  transliteration rule before this can be built.
- **`streamToBuffer`/`fetchAssetBytes` is still duplicated in
  `sceneImage.ts`/`characterImage.ts`** (M7, surfaced by the
  fix-verify re-check) — the M7 fix round only centralized the 3 files
  its own BLOCKER named (`render.ts`/`zip.ts`/`videoClip.ts`); these
  two were untouched.
- **All transitions render as a hard-cut `concat`, never `xfade`**
  (M7) — a disclosed scope floor; the EDL's `transition` field is
  parsed but never read by the renderer.
- **No real libass-based subtitle burning** (M7) — the PNG-overlay
  approach works and is tested, but a specially-compiled FFmpeg (or
  `infra/worker.Dockerfile`'s own image) could add real `ass`/
  `subtitles` filter support later for fewer overlay passes.
- **No golden-image CI check for Burmese subtitle shaping** (M7, §9's
  own explicit instruction) — no CI harness exists yet to host one.
- **Real email notification** (M7, §10/§15) — SSE/JobEvent only.
- **No frame interpolation or upscaling** (M7, §7's "optional quality
  steps") — the render encodes at the EDL's own fps/resolution only.
- **`createSwapAssetCommand` (editor asset-replace) doesn't recompute
  `start`** (M6, surfaced by its own fix-verify re-check) — shares the
  bug class `createReorderScenesCommand`/`createTrimClipCommand` had
  fixed, but wasn't itself touched by that fix.
- **The EDL `transition` field is schema-only** (M6, §9) —
  `assembleEdl` never sets one.
- **No per-clip voice-track volume UI** (M6, §9's "per-clip volume").
- **Subtitle cue `text`/`start`/`end` aren't editable** (M6, §9) — only
  `subtitleStyles.default` is.
- **3 pre-existing retry-route test files** (`audio/retry`,
  `image/retry`, `clip/retry`) delete `Job` rows without deleting
  dependent `JobEvent` rows first in `afterAll`, causing a
  `JobEvent_jobId_fkey` violation only under full-suite parallelism
  (pass in isolation) — a real, fixable test-isolation gap, not
  introduced by any single milestone, confirmed to predate M6 and M7.
- **Chain-a-second-clip** (M6, §6.3 point 3's third scene-extend
  strategy) is not implemented.
- **No real thumbnail-generation pass** (M6) — the timeline shows a
  colored block + label per clip instead of an extracted frame.
- **Automated face/limb-warp detection + seed-retry** (M5, §14) — no
  vision QA pass exists.
- ~~**HF Space health-check cron** (M5, §8.4)~~ — **Closed (M8
  hardening Task 5 Part 1)**: `apps/worker/src/lib/credentialHealthCheck.ts`'s
  `runHealthCheck` now calls every enabled `hf_space` row's
  `checkContract` every 10 min (`apps/worker/src/index.ts`'s
  `setInterval`), updating `status`/`lastCheckedAt`/`lastError`. Still
  disclosed as partial: `gemini`/`azure_tts`/`fal`/`replicate` rows have
  no `checkContract` (or, for fal/replicate, only a structural no-op
  one) and no cheap real ping without a real paid generation call, so
  this cron leaves their `status` untouched — see the Known gap below.
- **No real smoke-test against fal/Replicate/HF Space's actual APIs**
  (M5) — recommended the first time any of the three gets a real
  credential and `MOCK_PROVIDERS=false`.
- **`MockVideoProvider`'s fixture isn't decodable video** (M5).
- **`VIDEO_PROVIDER_ORDER` has no env override** (M5, §4.5).
- **Clip `inputHash` is keyed on the raw `motionPrompt` only** (M5).
- **`videoProviders.test.ts`'s lease-release-on-throw path is
  untested** (M5) — code correct by inspection, coverage gap only.
- **Real VO-budget calibration** is still blocked on a real Azure
  credential; `VO_MAX_UNITS_PER_SCENE = 14` remains a placeholder.
- ~~**`ALLOW_SCENE_EXTEND` has no config/env wiring**~~ — **Closed (M8
  hardening Task 5 Part 2)**: the env read was removed from
  `ttsFitCheck.ts` rather than wired up. M6's `assembleEdl.ts` already
  extends a scene unconditionally whenever `audioAsset.durationSec +
  VO_PADDING` exceeds the clip's own duration, independent of any flag
  or of `ttsFitCheck.ts`'s own loop decision; by the time
  `decideFitAction`'s `extend_scene`/`accept_short` fork is reached,
  rate-up (x2) and shorten (x2) are already exhausted either way, so
  the flag never changed how many cycles the loop attempts — only
  which of two JobEvents fired for an outcome assembly handles the
  same way regardless. `ttsFitCheck.ts` now always passes
  `allowSceneExtend: true` to `decideFitAction` (not read from env),
  since `SCENE_EXTEND_NEEDED` is the honest message every time now.
  `decideFitAction`'s own `accept_short` branch (`packages/core`) is
  unreachable from this call site but left in place, undisturbed.
- **`EdgeTTSProvider` never honors a WAV format request** — always
  emits MP3.
- **`MockTTSProvider`'s fixture isn't decodable audio**.
- **`inputHash` for audio is keyed on the initial voiceover only**, not
  the post-shorten text.
- **Gemini chat-mode and Batch API** (M3) are not built.
- **Consistency QA vision check** and **prompt auto-rewrite after a
  safety block** (M3) are not built.
- **Credential health-check cron** (§8.1) only meaningfully exercises
  `hf_space` rows today (M8 hardening Task 5 Part 1) — `gemini`
  (image), `azure_tts` (TTS), `fal`, and `replicate` have no real
  `checkContract` to call, and a cheap real ping for them would mean
  a real paid generation call; their `status`/`lastCheckedAt` are left
  unchanged by this cron, a disclosed limitation, not a gap filled
  with a fake check.
- **No 720p-tier processed scene-image variant** (M3).
- **Worker concurrency is a fixed `4`** (M3, M4, M5) or **`2`** (M7's
  `render`/`zip` queues — CPU-bound local compute, not an external API
  call), not dynamically derived from enabled-credential count.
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

## Next milestone plan (M8 Hardening, per ARCHITECTURE.md §15)

M8 is the final milestone — production-readiness work across the whole
system rather than a new pipeline stage:

- **Budgets**: enforce `Project.budgetCapUsd` against `UsageLedger`
  spend, pausing/blocking further generation once exceeded.
- **Moderation**: a content-safety check on generated text/images
  before they reach the user (§12).
- **Rate limits**: per-user request throttling (§12) — currently
  unenforced anywhere in this codebase.
- **Observability**: real structured logging/metrics/tracing beyond
  today's `JobEvent` rows and ad hoc `console.error` calls.
- **Load test**: 10 concurrent projects end-to-end, per §15's own
  stated bar.
- **Burmese QA pass**: a real human/automated review of Burmese text
  quality across the whole pipeline (normalization, subtitles, TTS
  pronunciation) — the first milestone where this is the explicit
  focus rather than a side effect of another feature.
- Closed several long-standing Known Gaps above as part of this
  hardening work (M8 Task 5): the credential health-check cron
  (`hf_space` rows only, disclosed limitation above), `ALLOW_SCENE_EXTEND`
  wiring (removed as superseded by M6's `assembleEdl.ts`, not wired), and
  the real root cause of the intermittent test-flake previously
  misdiagnosed as a 3-file `JobEvent`-before-`Job` delete-order bug —
  directly verified (see below) to be vitest's own cross-file parallel
  worker pool racing multiple test files against the one shared dev
  Postgres instance, not a delete-order bug at all; fixed via
  `apps/worker/vitest.config.ts` / `apps/web/vitest.config.ts`
  (`fileParallelism: false`), not a delete-order fix.
