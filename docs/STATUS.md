# StoryReel — Status

Milestone 5 (Video) is complete and has passed its final branch review:
real fal + Replicate + HF Space video adapters wired to the credential
scheduler (still `MOCK_PROVIDERS=true` — no real credential supplied
yet), the full VIDEO_CLIP job (motion-prompt build → provider fallback
ladder → ffprobe validation → Ken Burns last resort), and clip
retry/upload/select UI. A 3-lens track-end round (spec + standards + a
dedicated security lens for the third real credential-decrypt/
external-API surface) found 0 BLOCKER / 1 MAJOR / 2 MINOR: the one
MAJOR was a Ken Burns fallback gap (it triggered only on
`PROVIDER_UNAVAILABLE`/`QUOTA_EXHAUSTED`, not on `AUTH_INVALID`/
`CONTRACT_CHANGED`, both of which can also be the terminal post-
exhaustion error), fixed and re-checked ADDRESSED. See
`docs/rolepod/plans/2026-12-07-m5-video.md`'s "Final branch review"
section for the full trail. Milestones 1-4 remain complete per their
own plans and review trails.

## What works

### Milestone 5 (Video)

- **Real fal/Replicate/HF Space adapters + scheduler wiring** (Task 1,
  R4): `FalVideoProvider`, `ReplicateVideoProvider`, `HfSpaceVideoProvider`
  implement `VideoProvider`; `apps/worker/src/providers/videoProviders.ts`
  dispatches mock-or-real the same way M3/M4's pipelines do, fal →
  Replicate → HF Space per §8.3. `HfSpaceVideoProvider.checkContract`
  implements §8.4's `view_api()` parameter-list check (not yet called on
  a schedule — see Known gaps).
- **ffprobe prober + Ken Burns fallback** (Task 2):
  `packages/core/src/media/videoProbe.ts`'s `probeVideo` and
  `kenBurns.ts`'s `renderKenBurns` — both exercised against the real
  local ffmpeg/ffprobe binary in tests, no subprocess mocking.
- **VIDEO_CLIP job** (Task 3): `scenes/run` now accepts
  `{stages:["clip"]}`. The processor builds the §8 motion + negative
  prompt, dedupes via `inputHash`, runs the fal→Replicate→HF-Space
  ladder through `runWithProviders`, falls back to Ken Burns once the
  ladder is fully exhausted (any of `PROVIDER_UNAVAILABLE`/
  `QUOTA_EXHAUSTED`/`AUTH_INVALID`/`CONTRACT_CHANGED` — not a job
  failure), probes the result and retries once on `OUTPUT_INVALID`,
  then persists `Asset(kind=CLIP, source="GENERATED"|"FALLBACK")` and
  auto-selects the first take. A scene with no scene-image yet is
  skipped, not failed.
- **Clip retry/upload/select** (Task 4) and **scene board video UI**
  (Task 5): the same lock/retry/upload/select shape M3/M4 built for
  images/audio, now for clips — a real `<video>` player, retry (always
  forces a fresh non-deduped take), manual upload, and a take-selector.
  The "Regenerate" button sends `force` from the start, applying M4's
  track-end-review lesson proactively this time.

### Milestones 1-4

- **M4 (Voice)**: Burmese text normalization, real Azure Speech +
  edge-tts adapters, TTS+FIT_CHECK job (§6.3 rate-up/shorten/extend-flag
  loop), SRT subtitles, audio retry/upload/select UI. See
  `docs/rolepod/plans/2026-12-07-m4-voice.md`.
- **M3 (Images)**: real Gemini adapter wired to the credential
  scheduler, CHARACTER_IMAGE/SCENE_IMAGE pipelines with dedup/
  idempotency, crop/resize to video-input size, lock/retry/upload/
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

# 7. Try the full M2+M3+M4+M5 flow manually: sign in, visit /projects/new,
#    create a project, follow the wizard to /projects/:id/story
#    ("Generate story"), approve characters, review scenes at
#    /projects/:id/scenes, approve scenes, then /projects/:id/characters
#    to generate + lock character images, back to /projects/:id/scenes
#    to generate scene images, generate audio per scene (play it, see
#    the SRT text, try retry/select), then generate a clip per scene
#    (play it, try retry/select — exercises the Ken Burns fallback path
#    when every mock provider is forced to fail) — all on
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
be the first thing done for whichever provider that is (every adapter's
field-name choices are unverified against a live service). OpenAI
(story) has no adapter and no milestone currently assigned.

## Known gaps

Pulled from the M1/M2/M3/M4/M5 plans' Follow-ups sections, not invented:

- **Automated face/limb-warp detection + seed-retry** (M5, §14) — no
  vision QA pass exists; `probeVideo` only checks duration/fps/
  resolution, not visual content. Same class of deferral as M3's
  Consistency QA.
- **HF Space health-check cron** (M5, §8.4: "on worker boot and every
  health check") — `checkContract` exists as a callable method but
  nothing calls it on a schedule yet. Same deferral as M3/M4's
  credential health-check cron gap.
- **No real smoke-test against fal/Replicate/HF Space's actual APIs**
  (M5) — recommended the first time any of the three gets a real
  credential and `MOCK_PROVIDERS=false`.
- **`MockVideoProvider`'s fixture isn't decodable video** (M5), same
  class of issue M3/M4 hit with their own mock fixtures.
- **`VIDEO_PROVIDER_ORDER` has no env override** (M5, §4.5 names the
  env var) — Task 1 hardcodes the fal→replicate→hf_space order.
- **Clip `inputHash` is keyed on the raw `motionPrompt` only** (M5), not
  the fully composed prompt with camera/style folded in — a camera-only
  or style-only edit won't bust the clip cache.
- **`videoProviders.test.ts`'s lease-release-on-throw path is untested**
  (M5, security-lens finding) — code correct by inspection, coverage
  gap only.
- **Real scene-extend** (ARCHITECTURE.md §6.3 point 3: 0.8× playback,
  hold-last-frame, or chain a second clip) is not implemented — M4 only
  flags `SCENE_EXTEND_NEEDED` via JobEvent. Needs M6's EDL/timeline work.
- **Real VO-budget calibration** ("synthesise 50 sample lines... set the
  default") is still blocked on a real Azure credential;
  `VO_MAX_UNITS_PER_SCENE = 14` remains a documented placeholder.
- **`ALLOW_SCENE_EXTEND` has no config/env wiring** — `decideFitAction`
  accepts it as a parameter but nothing sets it true yet.
- **`EdgeTTSProvider` never honors a WAV format request** (the
  `msedge-tts` package has no WAV output) — always emits MP3 regardless
  of the caller's requested `format`.
- **`MockTTSProvider`'s fixture isn't decodable audio** (same class of
  issue M3 hit with `MockImageProvider`) — every test needing real audio
  bytes works around it with a per-test spy.
- **`inputHash` for audio is keyed on the initial voiceover only**, not
  the post-shorten text — a re-run after a prior fit-loop shorten always
  redoes the whole loop instead of hitting dedupe (deterministic under
  mocks, so no observed instability, but worth revisiting).
- **Gemini chat-mode and Batch API** (M3, ARCHITECTURE.md §4.2/§4.4's
  optional modes) are not built.
- **Consistency QA vision check** and **prompt auto-rewrite after a
  safety block** (M3, AGENT_PROMPTS.md §5/§6) are not built.
- **Credential health-check cron** (§8.1, "every 10 min") is not built —
  health only updates via the admin "test now" button or the scheduler's
  own circuit breaker during real traffic.
- **No 720p-tier processed scene-image variant** (M3) — only the
  `hfSpace480p` tier is produced.
- **Worker concurrency is a fixed `4`** (M3), not dynamically derived
  from enabled-credential count.
- **The two "approve" routes** (M2) still live outside the `/api` tree
  §11 documents — accepted deviation, revisit if `/api`-scoped
  middleware is ever added.
- **No relational `Setting` model** (M2) — scene locations live only
  inside `Project.story`'s JSON blob.
- **Scene-edit staleness marking** (§5) is still only a code comment,
  not an enforcement, even though `Asset` rows now exist.
- **No Prisma migration history** — all schema changes so far used
  `prisma db push`. Introduce real migrations before any production
  deploy.
- Auth is still a dev/test stub (email-only, no password) — must not
  reach a real deploy.
- Admin credentials page is still read-only (no add/edit/test-now UI).
- SSE still has no reconnect replay.
- Rate limiting per user, moderation pipeline, budget cap enforcement are
  scheduled for M8 Hardening.

## Next milestone plan (M6 Editor, per ARCHITECTURE.md §15)

M6 adds the timeline/EDL editing layer that turns per-scene assets into
an assembled draft:

- An EDL (edit decision list) data model tying each scene's selected
  clip/audio/subtitle assets into one ordered sequence, with per-scene
  trim/offset.
- A timeline UI: scrub, reorder scenes, preview the assembled sequence
  (likely client-side composition, not yet a rendered file — that's
  M7's job).
- A media library view across all of a project's assets (images, clips,
  audio) for manual swap-in.
- Background music track + ducking under voiceover.
- Subtitle burn-in options / styling, building on M4's SRT generation.
- Real scene-extend (§6.3 point 3) — 0.8× playback, hold-last-frame, or
  chain a second clip — finally implemented here, closing M4's deferred
  `SCENE_EXTEND_NEEDED` flag.
