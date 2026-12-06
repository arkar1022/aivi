# StoryReel — Status

Milestone 2 (Story) is complete and has passed its final branch review:
the real STORY_PLAN + SCENE_SCRIPT pipeline (full Zod contracts,
server-side validation, one automatic repair call on failure) now runs
end to end on `MOCK_PROVIDERS=true`, with a setup wizard, review/edit
screens, and a pre-generation cost/time estimate. A 2-reviewer track-end
round (spec + standards lens, per `convening-code-review`) found and a
fix pass closed the one real gap — a missing ARCHITECTURE.md §4.3
aggregate-duration validation — plus two minor hygiene fixes; see Known
gaps below for what's left, and
`docs/rolepod/plans/2026-12-07-m2-story.md`'s "Final branch review"
section for the full review trail. Milestone 1 (Foundation) remains
complete per its own plan and review trail
(`docs/rolepod/plans/2026-12-06-m1-foundation.md`).

## What works

### Milestone 2 (Story)

- **Real STORY_PLAN pipeline** (Task 1-2): `packages/core/src/schemas/storyPlan.ts`
  transcribes AGENT_PROMPTS.md §2's `story_plan` JSON schema verbatim
  (title/logline/synopsis/style_block/characters[]/settings[]/acts[]),
  with server-side checks (`characters.length ≤ 10`, slug format +
  uniqueness, acts contiguous 1..scene_count, no empty prompts) as a Zod
  `.superRefine`. `apps/worker/src/processors/storyPlan.ts` builds the
  real §2 system prompt + user input from `Project` + `ReferenceImage`
  rows, calls a shared one-shot repair helper
  (`packages/core/src/pipeline/llmJsonWithRepair.ts`) on validation
  failure, and on success persists `Project.story` + creates `Character`
  rows in one transaction, setting `status = "STORY_READY"`.
- **Real SCENE_SCRIPT pipeline** (Task 3): `packages/core/src/schemas/sceneBatch.ts`
  transcribes AGENT_PROMPTS.md §3's `scene_batch` schema verbatim.
  `apps/worker/src/processors/sceneScript.ts` generates scenes in chunks
  of 15 (carrying the previous chunk's last 2 scenes for continuity),
  validates per-scene duration bounds, character-slug references, index
  contiguity, and — since the track-end review — the ARCHITECTURE.md
  §4.3 aggregate check that total scene duration stays within ±5% of
  `Project.targetSeconds` (flags a `DURATION_BUDGET_EXCEEDED` JobEvent on
  overrun, same pattern as the VO-budget check). VO-budget overruns
  (Burmese syllable count vs. a documented placeholder default) are
  flagged, not auto-repaired, per spec. Sets `status = "SCENES_READY"`
  once every chunk is persisted. Both LLM job types share the `story`
  BullMQ queue, dispatched by `Job.type`.
- **Cost/time estimate** (Task 4): `packages/core/src/pricing/pricing.ts`
  implements ARCHITECTURE.md §13's formula with a documented pricing
  config table; `GET /api/projects/:id/estimate` returns `{ costUsd,
  timeSeconds }`, falling back to `Math.ceil(targetSeconds/5)` as the
  scene count before SCENE_SCRIPT has run so the estimate is useful from
  setup onward. `GET /api/projects/:id` returns full project state
  (characters/scenes/references included); `PATCH /api/projects/:id`
  updates setup fields with an optimistic lock on `Project.version`
  (stale version → 409 `VERSION_CONFLICT`).
- **Setup wizard** (Task 5): `/projects/new` — a plain controlled form
  for every `createProjectInputSchema` field, posting to the existing
  `POST /api/projects`, then an optional reference-image upload step
  before landing on the story review screen.
- **Story + character review/edit screen** (Task 6): `/projects/:id/story`
  — live SSE progress while STORY_PLAN runs, character cards editable on
  blur (`PATCH /api/projects/:id/characters/:cid`), an "Approve
  characters" action that sets `status = "CHARACTERS_READY"` and
  enqueues SCENE_SCRIPT in one request.
- **Scene review/edit screen** (Task 7): `/projects/:id/scenes` — scene
  cards editable on blur (`PATCH /api/projects/:id/scenes/:sid`), the
  §13 estimate rendered on the page, an "Approve scenes" action that sets
  `status = "SCENES_READY"`.

### Milestone 1 (Foundation)

Monorepo scaffold, Prisma schema + Zod types, Docker infra (Postgres/
Redis/MinIO), provider interfaces + mock providers + a Redis-backed
credential scheduler with an atomic circuit breaker, a BullMQ worker
skeleton, Next.js app (Auth.js, projects API, SSE), admin credentials
CRUD with AES-256-GCM encryption, and a seed + smoke-test script — see
`docs/rolepod/plans/2026-12-06-m1-foundation.md` for the full task list
and its own final branch review (which fixed a real cross-user
project-ownership gap and a path-traversal-prone upload filename).

## How to run locally

Local dev runs `apps/web` and `apps/worker` directly via `pnpm dev` in
separate terminals — **not** containerized. Docker Compose is scoped to
the data stores only (Postgres, Redis, MinIO); the worker's Dockerfile
(ffmpeg + fonts) exists for later prod/CI parity, not local dev.

```bash
# 1. Data stores only (minio-create-bucket is a one-shot job that creates
#    the "storyreel" bucket -- a real S3 upload/putObject fails without it;
#    this was a long-latent gap, only surfaced once M3 started doing real
#    putObject calls against MinIO)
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

# 7. Try the M2 flow manually: sign in, visit /projects/new, create a
#    project, follow the wizard to /projects/:id/story (click "Generate
#    story"), approve characters, review scenes at /projects/:id/scenes,
#    approve scenes.
```

Postgres is mapped to host port **5434** (not 5432 — a native, non-Docker
Postgres on the dev machine already owns 5432, and 5433 is taken by
another project's container). Redis is 6379, MinIO API 9000 / console
9001, credentials `storyreel`/`storyreel123`, bucket `storyreel`.

## What's mocked

All 4 provider types (`LLMProvider`, `ImageProvider`, `VideoProvider`,
`TTSProvider`) still run as fixture implementations under
`MOCK_PROVIDERS=true` — no real OpenAI, Gemini, fal/Replicate/HF Space,
or Azure/edge-tts adapter exists yet (confirmed with the user at the
start of M2: mock-only, no real OpenAI adapter this milestone). Real
adapters are scoped to M3 (Gemini) through M5 (video) per
ARCHITECTURE.md §15; M2's job was to build the real schema/validation/
repair pipeline logic on top of the mock LLM provider, not to wire a
real API.

## Known gaps

Pulled from the M1 and M2 plans' Follow-ups sections, not invented:

- **Uploaded reference images never persist a `ReferenceImage` database
  row** (an M1-era gap, surfaced while building M2's setup wizard).
  `POST /api/projects/:id/references` only presigns an S3 PUT URL and
  returns `{ url, key }` — nothing ever calls
  `prisma.referenceImage.create`. The wizard's upload step calls this
  route exactly as designed, but the net effect is that every reference
  image a user uploads at setup is currently inert: `storyPlan.ts` reads
  `prisma.referenceImage.findMany(...)` to build `reference_image_ids`
  and will always find zero rows. Not blocking M2's own mock-based Done
  criteria, but should be closed before M3 (Gemini image generation,
  which genuinely needs these refs).
- **The two "approve" routes** (`/projects/:id/story/approve`,
  `/projects/:id/scenes/approve`) live outside the `/api` tree
  ARCHITECTURE.md §11 documents, each reimplementing its own auth/
  ownership check — ruled an accepted deviation at the M2 final review
  (harmless today, no `/api`-wide middleware exists to bypass); revisit
  if `/api`-scoped concerns (rate limiting, logging, CSRF) are ever
  added.
- **VO-budget calibration** ("synthesise 50 sample lines... set the
  default", ARCHITECTURE.md §6.1) is explicitly deferred — it needs real
  TTS, which doesn't exist until M4. `VO_MAX_UNITS_PER_SCENE = 14` ships
  as the spec's own documented placeholder.
- **`countBurmeseSyllables`** does a literal Myanmar-block cluster-start
  count; it doesn't merge a kinzi/stacked-final consonant cluster into
  one syllable, overcounting true linguistic syllables in that one
  pattern. Revisit alongside the VO-budget calibration above.
- **No relational `Setting` model** — STORY_PLAN's `settings[]` (scene
  locations) live only inside `Project.story`'s JSON blob;
  `Scene.settingSlug` links back to it but `Scene.setting` (the display
  name) is currently just `settingSlug ?? ""`, not resolved against the
  real name. Needed if M3+ wants a user to rename a setting and have
  every scene referencing it update together.
- **Scene-edit staleness marking** (ARCHITECTURE.md §5's staleness rule)
  is not enforced — no downstream `Asset` rows exist to mark `STALE`
  until M3 builds `SCENE_IMAGE`/`VIDEO_CLIP`; the PATCH route leaves a
  code comment, not an enforcement.
- **No Prisma migration history** (`prisma/migrations`) exists yet — both
  M1 and M2's schema changes used `prisma db push`. Fine for
  pre-production dev; introduce real migrations before any production
  deploy.
- Auth is still a dev/test stub (email-only, no password) — must not
  reach a real deploy.
- Admin credentials page is still read-only (no add/edit/test-now UI).
- SSE still has no reconnect replay (`Last-Event-ID` is acknowledged,
  not replayed).
- Real provider adapters (Gemini, fal/Replicate/HF Space, Azure/
  edge-tts, OpenAI) are parked for M3/M4/M5.
- Rate limiting per user, moderation pipeline, budget cap enforcement are
  scheduled for M8 Hardening.

## Next milestone plan (M3 Images, per ARCHITECTURE.md §15)

M3 adds the first real external provider adapter and the character/scene
image pipeline:

- A real Gemini adapter (`ImageProvider`) behind the existing provider
  interface, replacing `MockImageProvider` for interactive use.
- `CHARACTER_IMAGES` (batch): one Gemini request per character —
  `image_prompt` + global style block + reference images — producing a
  clean character reference sheet; locking a version as the identity
  reference.
- `SCENE_IMAGE`: a Gemini request per scene using the scene's
  `image_prompt` + style block + locked reference images of characters
  in frame (≤14 refs, prioritizing speaking characters) + an optional
  setting reference.
- Post-processing: normalize to PNG, generate thumbnails, resize/crop to
  the eventual video provider's input size.
- Manual upload and "takes" (multiple generated versions, user picks
  one) for both character and scene images.
- Closing the `ReferenceImage` persistence gap above — M3 is the first
  milestone that actually needs uploaded references to do anything.
