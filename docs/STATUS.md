# StoryReel — Status

Milestone 4 (Voice) is complete and has passed its final branch review:
Burmese text normalization, real Azure Speech + edge-tts adapters wired
to the credential scheduler (still `MOCK_PROVIDERS=true` — no real
credential supplied yet), the full TTS+FIT_CHECK job (synthesize →
measure → the §6.3 rate-up/shorten/extend-flag loop), SRT subtitle
generation, and audio retry/upload/select UI. A 3-lens track-end round
(spec + standards + a dedicated security lens for the second real
credential-decrypt/external-API surface) found 0 raw BLOCKER / 1
duplication-threshold BLOCKER / 2 MAJOR / 2 MINOR, including a genuine
SSML-injection vulnerability (an unescaped, user-controlled voice-ID
field) and a UI bug where "Regenerate audio" silently did nothing — the
same bug class M3 had already fixed once for characters, reintroduced
here in a new spot. One fix round + one re-check closed everything. See
`docs/rolepod/plans/2026-12-07-m4-voice.md`'s "Final branch review"
section for the full trail. Milestones 1-3 remain complete per their own
plans and review trails.

## What works

### Milestone 4 (Voice)

- **Burmese text normalization** (Task 1): `packages/core/src/text/burmeseNormalize.ts`
  implements ARCHITECTURE.md §6.2 — Zawgyi detection + conversion
  (`myanmar-tools`), digit-to-Burmese-word conversion (digit-by-digit,
  a documented simplification), emoji stripping, and explicit pause
  markers for `။`/`၊`. Also fixed `countBurmeseSyllables`'s known kinzi/
  stacked-final-conjunct overcounting bug from M2.
- **VO-Fitter + fit-strategy decision logic** (Task 2):
  `packages/core/src/pipeline/fitStrategy.ts`'s `decideFitAction` is a
  pure function implementing §6.3's exact ordered strategy (accept /
  rate up +10 then +20 / shorten, max 2 attempts / extend-scene if
  allowed / accept-short as the last resort), tested as a 7-branch
  decision table.
- **Real Azure + edge-tts adapters** (Task 3): `AzureTTSProvider` and
  `EdgeTTSProvider` implement `TTSProvider`; `apps/worker/src/providers/ttsProviders.ts`
  dispatches mock-or-real the same way M3's image pipeline does, Azure
  first then edge-tts as the free fallback, per §8.3.
- **TTS+FIT_CHECK job** (Task 4): `scenes/run` now accepts
  `{stages:["audio"]}`. The processor normalizes the voiceover,
  synthesizes, and runs the whole §6.3 loop in one job — rate-up
  re-synthesizes, shorten calls the VO-Fitter LLM and persists the
  edited voiceover with a `VO_SHORTENED` JobEvent, extend-scene is
  flagged (not implemented — needs M6's EDL work) — then persists an
  `Asset(AUDIO)` + `Asset(SUBTITLE)` (one SRT cue from word-boundary
  data) and auto-selects the first take. Dedupes via `inputHash` unless
  `forceRegenerate` bypasses it.
- **Audio retry/upload/select** (Task 5) and **scene board audio UI**
  (Task 6): the same lock/retry/upload/select shape M3 built for images,
  now for audio — a real `<audio>` player, SRT text shown alongside,
  retry with an optional voiceover edit, manual upload, and a
  take-selector.

### Milestones 1-3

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

# 7. Try the full M2+M3+M4 flow manually: sign in, visit /projects/new,
#    create a project, follow the wizard to /projects/:id/story
#    ("Generate story"), approve characters, review scenes at
#    /projects/:id/scenes, approve scenes, then /projects/:id/characters
#    to generate + lock character images, back to /projects/:id/scenes
#    to generate scene images, and generate audio per scene (play it,
#    see the SRT text, try retry/select) — all on MOCK_PROVIDERS=true
#    fixtures.
```

Postgres is mapped to host port **5434** (not 5432 — a native, non-Docker
Postgres on the dev machine already owns 5432, and 5433 is taken by
another project's container). Redis is 6379, MinIO API 9000 / console
9001, credentials `storyreel`/`storyreel123`, bucket `storyreel`.

## What's mocked

`LLMProvider` and `VideoProvider` still run as fixture implementations
under `MOCK_PROVIDERS=true` (the active default). `ImageProvider`
(`GeminiImageProvider`) and `TTSProvider` (`AzureTTSProvider`/
`EdgeTTSProvider`) both now have real adapters behind the same flag —
fully built and unit-tested against fake clients, but neither has ever
made a real network call: no Gemini or Azure credential has been
supplied yet. The first time a user adds a real credential via the admin
UI and flips `MOCK_PROVIDERS=false`, a smoke call against the real API
should be the first thing done for whichever provider that is (both
adapters' own field-name choices are unverified against a live service).
A real fal/Replicate/HF Space video adapter is parked for M5; OpenAI
(story) has no adapter and no milestone currently assigned.

## Known gaps

Pulled from the M1/M2/M3/M4 plans' Follow-ups sections, not invented:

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

## Next milestone plan (M5 Video, per ARCHITECTURE.md §15)

M5 adds the real video-clip pipeline, closing the loop from still images
to animated scenes:

- Real fal/Replicate adapters (primary paid video providers) and an HF
  Space adapter (free, quota-limited fallback) behind the existing
  `VideoProvider` interface — following the now-established pattern:
  build the real adapters, keep `MOCK_PROVIDERS=true` as the active
  default, no real credential/network call until the user supplies one.
- §8.4's HF Space contract check (`view_api()` compared against the
  expected parameter list on boot/health-check; mismatch →
  `CONTRACT_CHANGED`).
- The `VIDEO_CLIP` job: scene image + motion prompt + negative prompt →
  a ~5-second clip, probed with ffprobe (duration/fps/resolution) per
  §4.5, with the AGENT_PROMPTS §8 motion-prompt defaults and camera-move
  phrase mapping.
- The credential scheduler's real multi-provider fallback ladder
  exercised for the first time across three different video providers
  (fal → Replicate → HF Space), per §8.3.
- Ken Burns fallback (FFmpeg zoompan + subtle parallax) as the video
  pipeline's last resort when every real provider fails — ARCHITECTURE's
  own D7 ("pipeline never blocks on one failed asset").
- A generation board with per-scene retry/upload, mirroring the
  image/audio slot UI this milestone and M3 already established.
