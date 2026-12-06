# StoryReel — Status

Milestone 1 (Foundation) is complete: `pnpm run smoke:m1` runs the whole
project-create -> enqueue -> worker -> `JobEvent` pipeline end to end on
mock providers (`MOCK_PROVIDERS=true`) and prints `PASS`.

## What works (Tasks 1-6)

- **Monorepo scaffold** (Task 1): pnpm + Turborepo workspace builds across
  `apps/web`, `apps/worker`, `packages/core`, `packages/db`. Prisma schema
  (`packages/db/prisma/schema.prisma`) transcribes ARCHITECTURE.md §5
  field-for-field; `packages/core` has matching Zod schemas + TS types for
  every model and enum, each with round-trip tests.
- **Infra** (Task 2): `infra/docker-compose.yml` brings up Postgres, Redis,
  and MinIO (+ a one-shot bucket-create job) with healthchecks.
  `infra/worker.Dockerfile` builds a worker image with ffmpeg and Noto Sans
  Myanmar installed — this image is for later prod/CI parity only; local
  dev does not run through it (see "How to run locally" below).
- **Provider interfaces + mock providers + credential scheduler** (Task
  3): `ImageProvider`/`VideoProvider`/`TTSProvider`/`LLMProvider`
  interfaces and `ProviderError` per SKILL.md, one mock implementation
  each (fixture output, injectable errors), `runWithProviders` (retry /
  fallback orchestrator), and `credentialScheduler.acquire/release`
  (Redis-backed lease, circuit breaker, priority/inFlight/usedToday
  ordering) per ARCHITECTURE.md §8.1.
- **BullMQ worker skeleton** (Task 4): `apps/worker` boots one `Worker` per
  named queue (`story`, `character-image`, `scene-image`, `video`, `tts`,
  `fit-check`, `render`, `zip`). Only `story` has a real processor for M1
  (a placeholder STORY_PLAN job): it writes a `JobEvent` per state
  transition (`RUNNING` -> `SUCCEEDED`/`FAILED`) and publishes progress to
  a Redis pub/sub channel (`project:{projectId}:events`). The other 7
  queues get a no-op processor — they exist and are observable, not yet
  doing real work.
- **Next.js app — auth, uploads, projects API, SSE** (Task 5): Auth.js
  (v5, JWT sessions) with `user`/`admin` roles on the session;
  `POST /api/projects` (create, persists to Postgres);
  `POST /api/projects/:id/references` (presigned S3 PUT under
  `projects/{id}/refs/`); `POST /api/projects/:id/story/generate`
  (idempotent enqueue onto the `story` queue — note the real path is two
  segments, `/story/generate`, not ARCHITECTURE.md §11's literal
  `story:generate`, which is not filesystem-portable);
  `GET /api/projects/:id/events` (SSE fed by the worker's Redis pub/sub
  channel).
- **Admin credentials — CRUD, encryption, env seeding, test-now** (Task
  6): `ProviderCredential` CRUD gated to the `ADMIN` role, secrets
  encrypted at rest (AES-256-GCM, `MASTER_KEY`) and never returned in API
  responses; `seedProviderCredentialsFromEnv` upserts credentials from env
  var lists (`GEMINI_API_KEYS`, `FAL_KEYS`, `REPLICATE_TOKENS`,
  `HF_TOKENS`, `AZURE_SPEECH_KEYS`); a "test now" endpoint that runs a
  cheap mock-provider ping and updates `status`/`lastCheckedAt`; a
  read-only admin table at `/admin/credentials`.
- **Seed + end-to-end smoke** (Task 7, this task): `pnpm run seed` upserts
  a fixed test admin (`admin@storyreel.dev`) and normal user
  (`user@storyreel.dev`) and calls `seedProviderCredentialsFromEnv`.
  `pnpm run smoke:m1` signs in as the seeded user through the real Auth.js
  credentials flow (CSRF token + session cookie, exactly as a browser
  would), calls the real `POST /api/projects` and
  `POST /api/projects/:id/story/generate` over HTTP, then polls `JobEvent`
  rows directly (simplest — there is no authenticated JobEvent read API,
  only the SSE stream) until `SUCCEEDED` or a 20s timeout, and prints
  `PASS`/`FAIL`.

## How to run locally

Local dev runs `apps/web` and `apps/worker` directly via `pnpm dev` in
separate terminals — **not** containerized. Docker Compose is scoped to
the data stores only (Postgres, Redis, MinIO); the worker's Dockerfile
(ffmpeg + fonts) exists for later prod/CI parity, not local dev.

```bash
# 1. Data stores only
docker compose -f infra/docker-compose.yml up -d postgres redis minio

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
pnpm --filter @storyreel/worker dev  # apps/worker has no "dev" script yet — see Known gaps; `npx tsx src/index.ts` works meanwhile

# 6. Prove the whole M1 slice end to end
pnpm run smoke:m1
```

Postgres is mapped to host port **5434** (not 5432 — a native, non-Docker
Postgres on the dev machine already owns 5432, and 5433 is taken by
another project's container). Redis is 6379, MinIO API 9000 / console
9001, credentials `storyreel`/`storyreel123`, bucket `storyreel`.

## What's mocked

All 4 provider types (`LLMProvider`, `ImageProvider`, `VideoProvider`,
`TTSProvider`) run as fixture implementations under `MOCK_PROVIDERS=true`
— no real Gemini, fal/Replicate/HF Space, or Azure/edge-tts adapter exists
yet. Real adapters are scoped to M2 (story) through M5 (video) per
ARCHITECTURE.md §15; M1's job is only to prove the pipeline plumbing
(auth -> API -> queue -> worker -> JobEvent -> SSE) runs end to end on
mocks.

## Known gaps

Pulled from the plan's Follow-ups section (`docs/rolepod/plans/2026-12-06-m1-foundation.md`), not invented:

- **Auth is a dev/test stub.** The Credentials provider in
  `apps/web/src/auth.ts` authorizes by email only — no password field
  exists on `User`, no Session/Account tables. Fine for M1 plumbing (roles
  on the session, 401 on missing session) but must not reach a real
  deploy; a later task must add real password verification or an OAuth
  provider.
- **No cross-user project-ownership check (IDOR).** Routes for
  `references`/`story/generate`/`events` check only that a session exists,
  not that `session.user.id === project.userId` — any authenticated user
  can currently act on any other user's project by id. Must be closed
  (e.g. a shared `requireProjectOwner(session, projectId)` helper) before
  M1 is considered done beyond local foundation testing.
- **Admin page has no interactive controls.** `/admin/credentials` is a
  read-only server-component table — no add/edit/test-now/enable-disable/
  delete UI wired to the API routes yet.
- **SSE has no reconnect replay.** `GET /api/projects/:id/events` reads
  `Last-Event-ID` and echoes a comment acknowledging it, but does not
  replay missed `JobEvent` rows — full reconnect semantics (ARCHITECTURE.md
  §14 "Network drop on client") are deferred past M1.
- **New credentials default to `status: "HEALTHY"` on create** (optimistic
  — no DB default, no verification run yet) instead of an unverified
  placeholder status.
- **"Test now" is a single-shot ping**, not the §8.1 3-consecutive-failure
  circuit-breaker counter (that counter lives in
  `packages/core/src/pipeline/credentialScheduler.ts`'s live
  job-scheduling path) — the two status-update paths may diverge in
  practice and need reconciling.
- **`seedProviderCredentialsFromEnv` has no boot hook** in `apps/web` —
  it only runs when `scripts/seed.ts` calls it explicitly.
- **`apps/worker` has no `dev` script** — `pnpm --filter @storyreel/worker
  dev` does not exist yet; run `npx tsx src/index.ts` from `apps/worker`
  meanwhile. `apps/worker/package.json` is outside this task's Files
  allowed (NEEDS, not fixed here).
- **The real `story/generate` path is `/api/projects/:id/story/generate`**
  (two path segments, filesystem-portable), not ARCHITECTURE.md §11's
  literal `story:generate` colon form — any future client or doc
  referencing §11 verbatim should use the real path.
- **`costUsd`/`budgetCapUsd` are modeled as Zod `z.number()`** (no native
  Zod Decimal type) — whichever task first does cost-ledger arithmetic (M8
  budget cap, ARCHITECTURE.md §13) should re-check float precision before
  trusting `number` for money sums.
- **MinIO has no in-container healthcheck** (the chainguard image ships no
  shell utilities to probe with) — readiness is enforced only by the
  bucket-create job's own curl poll loop. Any future service that depends
  on MinIO being ready should poll `http://minio:9000/minio/health/ready`
  the same way.
- **`credentialScheduler.acquire/release` is Redis-only** (no DB access
  from `packages/core`) — the caller must always persist `release()`'s
  return before the next DB read, or DB status silently drifts from Redis
  truth.
- Real provider adapters (Gemini, fal/Replicate/HF Space, Azure/edge-tts)
  are parked for M2/M3/M4/M5.
- Rate limiting per user, moderation pipeline, budget cap enforcement are
  scheduled for M8 Hardening.

## Next milestone plan (M2 Story, per ARCHITECTURE.md §15)

M2 replaces M1's placeholder STORY_PLAN job with the real story pipeline:

- A setup wizard collecting the project's brief, style, layout, genre,
  audience, target length, and character notes (the fields
  `POST /api/projects` already persists).
- Real `STORY_PLAN` and `SCENE_SCRIPT` LLM jobs with full Zod schemas
  (ARCHITECTURE.md §4.1's full contract, not M1's `{ title: string }`
  placeholder), including output validation and an automatic repair pass
  when the LLM's output fails schema validation.
- Review/edit screens so a user can see and adjust the generated story,
  scene breakdown, and character list before moving to image/video
  generation.
- A cost/time estimate shown to the user before committing to full
  generation, informed by `UsageLedger` and the per-provider cost model.
