<!-- Rolepod plan — Milestone 1 (Foundation) -->

# StoryReel M1 Foundation Plan

**Goal:** Stand up the StoryReel monorepo foundation — schema, auth, uploads, worker skeleton, provider interfaces, credential pool, admin UI, infra — so the whole pipeline can run end to end on mock providers before any real API is wired in.
**Architecture:** pnpm + Turborepo monorepo with `apps/web` (Next.js App Router: UI, auth, route handlers, SSE), `apps/worker` (BullMQ consumer, FFmpeg-ready Docker image), `packages/core` (types, Zod schemas, provider interfaces, mock providers, credential scheduler), `packages/db` (Prisma schema/client). Next.js only validates and enqueues; the worker does all generation work, per ARCHITECTURE.md D6.
**Stack:** Next.js 15 (App Router) + TypeScript, Auth.js, Prisma + PostgreSQL, BullMQ + Redis (ioredis), S3-compatible client (minio for dev), Zod, vitest, Docker Compose.

---

## Source spec
`/Users/arkar/Documents/AIViWork/Instructions/references/ARCHITECTURE.md` (§1 stack, §5 data model, §8.1 scheduler, §15 M1) and `references/AGENT_PROMPTS.md` (provider interface shapes referenced from SKILL.md). ARCHITECTURE.md is the source of truth on any conflict.

## Tasks

### Task 1: Monorepo scaffold, Prisma schema, Zod types
- **Delivers:** `pnpm install` + `pnpm build` succeed across all workspaces; `packages/db` has a validated Prisma schema matching ARCHITECTURE.md §5; `packages/core` has Zod schemas + TS types for Project, Character, Scene, Asset, Job, JobEvent, ProviderCredential, UsageLedger, and the enums (ProjectStatus, Layout, AssetStatus, AssetKind, AssetSource, JobType, JobStatus, CredStatus, RefTag).
- **Blocked by:** none
- [x] **Files:** `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, `.gitignore`, `packages/core/package.json`, `packages/core/tsconfig.json`, `packages/core/src/types/index.ts`, `packages/core/src/schemas/*.ts`, `packages/core/src/schemas/*.test.ts`, `packages/db/package.json`, `packages/db/prisma/schema.prisma`, `packages/db/src/client.ts`
- **Read first:** `/Users/arkar/Documents/AIViWork/Instructions/references/ARCHITECTURE.md` §5 (exact model, including the staleness rule), §1 (tech stack table)
- [x] **Change:**
  - [x] Scaffold pnpm workspace + Turborepo config, shared `tsconfig.base.json` (strict, no implicit any)
  - [x] Write `packages/db/prisma/schema.prisma` transcribing §5 models verbatim (field names, enum values, `@@unique([projectId, index])` on Scene, `idempotencyKey @unique` on Job)
  - [x] Write Zod schemas in `packages/core/src/schemas/` mirroring each Prisma model + the enums, with `z.infer` exported as the TS types
  - [x] Add a round-trip unit test per schema (parse a valid fixture, reject a fixture missing a required field)
- [x] **Test / evidence:** vitest unit tests, schema seam — round-trip parse for Project/Scene/Character/Asset/Job/ProviderCredential schemas; `prisma validate` as a mechanical check on the schema file
- **Proof:** Prisma schema matches §5 field-for-field :: `pnpm --filter @storyreel/db exec prisma validate`
- [x] **Command:** `pnpm --filter @storyreel/db exec prisma validate && pnpm --filter @storyreel/core test`
- **Owner:** rolepod-builder

- **Done when:** `prisma validate` passes and all schema round-trip tests pass.

### Task 2: Infra — docker-compose + worker Dockerfile
- **Delivers:** `docker compose up` brings up postgres, redis, minio; the worker image builds with FFmpeg and Noto Sans Myanmar installed and fonts discoverable.
- **Blocked by:** Task 1 (compose mounts `packages/db/prisma` for migrations)
- [x] **Files:** `infra/docker-compose.yml`, `infra/worker.Dockerfile`, `.env.example`
- **Read first:** ARCHITECTURE.md §1 (storage/queue choices), §15 M1 bullet ("docker compose up, seed command, URL" expectation from KICKOFF_PROMPT.md)
- [x] **Change:**
  - [x] `docker-compose.yml`: postgres, redis, minio (+ a one-shot bucket-create job), with named volumes and healthchecks
  - [x] `worker.Dockerfile`: Node base, install `ffmpeg`, download/install Noto Sans Myanmar (`fc-cache` after), copy `apps/worker` + `packages/*`
  - [x] `.env.example` transcribing every var from SKILL.md's Environment variables block
- [x] **Test / evidence:** container smoke test — build the image and run `ffmpeg -version` and `fc-list` inside it
- **Proof:** Myanmar font is present in the worker image :: `fc-list | grep -qi "Noto Sans Myanmar"`
- [x] **Command:** `docker compose -f infra/docker-compose.yml config -q && docker build -f infra/worker.Dockerfile -t storyreel-worker:test . && docker run --rm storyreel-worker:test sh -c "ffmpeg -version && fc-list | grep -qi 'Noto Sans Myanmar'"`
- **Owner:** rolepod-builder

- **Done when:** the command above exits 0.

### Task 3: Provider interfaces, mock providers, credential scheduler
- **Delivers:** `ImageProvider`/`VideoProvider`/`TTSProvider`/`LLMProvider` interfaces and `ProviderError` exactly per SKILL.md's provider interfaces block; one mock implementation per interface (`MOCK_PROVIDERS=true` fixture behavior, with injectable error codes); `runWithProviders` retry/fallback orchestrator; `credentialScheduler.acquire/release` per ARCHITECTURE.md §8.1 (Redis-backed lease, circuit breaker, priority/inFlight/usedToday ordering).
- **Blocked by:** Task 1 (ProviderCredential type, ProviderError codes consumed here)
- [x] **Files:** `packages/core/src/providers/types.ts`, `packages/core/src/providers/ProviderError.ts`, `packages/core/src/providers/mock/mockImageProvider.ts`, `packages/core/src/providers/mock/mockVideoProvider.ts`, `packages/core/src/providers/mock/mockTTSProvider.ts`, `packages/core/src/providers/mock/mockLLMProvider.ts`, `packages/core/src/pipeline/runWithProviders.ts`, `packages/core/src/pipeline/credentialScheduler.ts`, `packages/core/src/pipeline/credentialScheduler.test.ts`, `packages/core/src/pipeline/runWithProviders.test.ts`
- **Read first:** SKILL.md "Provider interfaces" code block (copy verbatim, do not paraphrase), ARCHITECTURE.md §8.1 (scheduler pseudocode) and §8.2 (error code → action table)
- [x] **Change:**
  - [x] Transcribe the interfaces and `ProviderError` class verbatim from SKILL.md
  - [x] Mock providers: each returns a fixture buffer/JSON after a configurable delay; accept an injected `ProviderError` code via test hook for fault-injection tests
  - [x] `credentialScheduler.acquire`: filters by status/cooldown/concurrency/dailyLimit, orders by priority asc/inFlight asc/usedToday asc, atomic Redis increment (Lua script) with lease TTL
  - [x] `credentialScheduler.release`: decrements inFlight, applies circuit breaker (3 consecutive failures → COOLDOWN with exponential backoff 1m/5m/15m/1h; AUTH_INVALID → INVALID)
  - [x] `runWithProviders`: given a provider list ordered by priority, retries per §8.2's maxAttempts/backoff table, advances to next credential/provider on fallback-eligible codes
- [x] **Test / evidence:** unit tests against a real local Redis (docker-compose) — scheduler ordering, lease expiry on simulated crash (TTL elapses → credential releasable again), circuit breaker transition after 3 failures, `runWithProviders` falls back across 2 mock providers when the first returns `PROVIDER_UNAVAILABLE`
- **Proof:** 3 consecutive mock failures move a credential to COOLDOWN :: `pnpm --filter @storyreel/core test -- credentialScheduler`
- [x] **Command:** `docker compose -f infra/docker-compose.yml up -d redis && pnpm --filter @storyreel/core test`
- **Owner:** rolepod-builder

- **Done when:** all scheduler and runWithProviders tests pass against live Redis.

### Task 4: BullMQ worker skeleton, named queues, SSE publisher
- **Delivers:** `apps/worker` boots, registers the named queues from ARCHITECTURE.md §2 (`story · character-image · scene-image · video · tts · fit-check · render · zip`), processes a placeholder job end to end using a mock `LLMProvider`, writes a `JobEvent` row per state transition, and publishes progress to a Redis pub/sub channel apps/web will read.
- **Blocked by:** Task 1 (Job/JobEvent schema), Task 3 (provider interfaces + scheduler), Task 2 (Redis must be up for the integration test)
- [x] **Files:** `apps/worker/package.json`, `apps/worker/tsconfig.json`, `apps/worker/src/index.ts`, `apps/worker/src/queues.ts`, `apps/worker/src/processors/mockStoryPlan.ts`, `apps/worker/src/lib/redisPubSub.ts`, `apps/worker/src/lib/jobEvents.ts`, `apps/worker/src/processors/mockStoryPlan.test.ts`
- **Read first:** ARCHITECTURE.md §2 (architecture diagram, queue names), §4.1 (STORY_PLAN stage shape, for the placeholder processor's contract)
- [x] **Change:**
  - [x] `queues.ts`: declare one BullMQ `Queue` per stage name above, shared connection from `REDIS_URL`
  - [x] `mockStoryPlan.ts` processor: on job start, write `JobEvent(level=info, message="RUNNING")`, call the mock `LLMProvider.json(...)` from Task 3, on success write `JobEvent(SUCCEEDED)` and publish a pub/sub message `{projectId, type, status}`; on thrown `ProviderError` write `JobEvent(FAILED, errorCode)`
  - [x] `index.ts`: boots one `Worker` per queue, graceful shutdown on SIGTERM
- [x] **Test / evidence:** integration test — enqueue a job on the `story` queue, assert a `JobEvent` row sequence (RUNNING → SUCCEEDED) is written and a pub/sub message is received by a test subscriber, against live Postgres+Redis from docker-compose
- **Proof:** a job's events show RUNNING then SUCCEEDED and a progress message is published :: `pnpm --filter @storyreel/worker test`
- [x] **Command:** `docker compose -f infra/docker-compose.yml up -d postgres redis && pnpm --filter @storyreel/worker test`
- **Owner:** rolepod-builder

- **Done when:** the integration test passes against live Postgres + Redis.

### Task 5: Next.js app — auth, presigned uploads, projects API, SSE
- **Delivers:** Auth.js wired with `user`/`admin` roles; `POST /api/projects` (create, writes to Postgres via Prisma), `POST /api/projects/:id/references` (presigned S3 PUT), `POST /api/projects/:id/story:generate` (enqueues the Task 4 placeholder job — stands in for STORY_PLAN until M2), `GET /api/projects/:id/events` (SSE fed by the Task 4 Redis pub/sub channel).
- **Blocked by:** Task 1 (Prisma client/schemas), Task 4 (queue to enqueue into, pub/sub channel to subscribe)
- [x] **Files:** `apps/web/package.json`, `apps/web/tsconfig.json`, `apps/web/src/auth.ts`, `apps/web/src/app/api/auth/[...nextauth]/route.ts`, `apps/web/src/lib/s3.ts`, `apps/web/src/lib/queueClient.ts`, `apps/web/src/app/api/projects/route.ts`, `apps/web/src/app/api/projects/[id]/references/route.ts`, `apps/web/src/app/api/projects/[id]/story/generate/route.ts`, `apps/web/src/app/api/projects/[id]/events/route.ts`, `apps/web/src/app/api/projects/route.test.ts`
- **Read first:** ARCHITECTURE.md §11 (API surface — exact route list and method), §2 (SSE fed by Redis pub/sub), SKILL.md Environment variables (`AUTH_SECRET`, `AUTH_URL`, `S3_*`)
- [x] **Change:**
  - [x] Auth.js credentials/role setup (`user`, `admin`), session includes role
  - [x] `POST /api/projects`: validate body with Task 1's Zod schema, create `Project` row with `status=DRAFT`
  - [x] `POST /api/projects/:id/references`: presign a scoped S3 PUT URL under `projects/{id}/refs/`
  - [x] `POST /api/projects/:id/story:generate`: enqueue onto the `story` BullMQ queue (idempotencyKey = sha256(type, projectId)) — built at `/story/generate` (two path segments), not the literal `:generate` colon form; see Follow-ups
  - [x] `GET /api/projects/:id/events`: SSE stream subscribing to the project's Redis pub/sub channel, with `Last-Event-ID` support stubbed (full reconnect semantics deferred past M1, note in STATUS.md)
- [x] **Test / evidence:** route-handler integration tests (vitest + a test Postgres/Redis) — unauthenticated request to a protected route → 401; create project → row exists; enqueue → worker (Task 4) processes it and SSE route observes the pub/sub message
- **Proof:** creating a project then calling story:generate produces a JobEvent SUCCEEDED row within the test timeout :: `pnpm --filter @storyreel/web test`
- [x] **Command:** `docker compose -f infra/docker-compose.yml up -d postgres redis minio && pnpm --filter @storyreel/web test`
- **Owner:** rolepod-builder

- **Done when:** the end-to-end route test (create → enqueue → worker processes → event visible) passes.

### Task 6: Admin credentials — CRUD, encryption, env seeding, test-now
- **Delivers:** `ProviderCredential` CRUD API gated to `admin` role, secrets encrypted at rest (AES-256-GCM, `MASTER_KEY`) and never returned in responses; boot-time upsert of credentials from env (`GEMINI_API_KEYS`, `FAL_KEYS`, `HF_TOKENS`, etc.); a "test now" endpoint that runs a cheap mock-provider ping and updates `status`/`lastCheckedAt`; a minimal admin UI table (label, status, in-flight, used today, priority, actions).
- **Blocked by:** Task 3 (ProviderCredential status machine, mock providers for "test now"), Task 5 (admin auth gate, S3/Prisma wiring already in place)
- [x] **Files:** `packages/core/src/crypto.ts`, `packages/core/src/crypto.test.ts`, `apps/web/src/lib/credentialSeed.ts`, `apps/web/src/app/api/admin/credentials/route.ts`, `apps/web/src/app/api/admin/credentials/[id]/route.ts`, `apps/web/src/app/api/admin/credentials/[id]/test/route.ts`, `apps/web/src/app/admin/credentials/page.tsx`
- **Read first:** ARCHITECTURE.md §8.1 (admin UI fields, write-only secrets), §12 (secrets encrypted at rest, decrypted only in workers — note: admin API must decrypt only to pass to a provider's test call, never to the response body)
- [x] **Change:**
  - [x] `crypto.ts`: `encrypt(plaintext, masterKey) -> Bytes`, `decrypt(bytes, masterKey) -> string`, AES-256-GCM with random IV prefixed to ciphertext
  - [x] `credentialSeed.ts`: on boot, split each env credential list and upsert `ProviderCredential` rows (idempotent on `provider`+`label`) — not yet wired into a boot hook, see Follow-ups
  - [x] Admin routes: list/create/update/delete gated by role check returning 403 for non-admin; responses omit `secretEnc`
  - [x] "test now": decrypts the credential, runs the matching mock provider's cheapest call, updates `status`/`lastCheckedAt`/`lastError`
  - [x] Admin page: server component table reading the list route (read-only — no interactive controls yet, see Follow-ups)
- [x] **Test / evidence:** unit test crypto round-trip (encrypt→decrypt equals plaintext, tamper with ciphertext → decrypt throws); integration test — non-admin gets 403 on every admin route; env seeding upserts expected row count/labels; "test now" flips a seeded mock credential to HEALTHY
- **Proof:** a non-admin session is rejected from every `/api/admin/credentials*` route :: `pnpm --filter @storyreel/web test -- admin-credentials`
- [x] **Command:** `pnpm --filter @storyreel/core test -- crypto && pnpm --filter @storyreel/web test -- admin-credentials`
- **Owner:** rolepod-builder

- **Done when:** crypto round-trip test, the 403 test, and the "test now" HEALTHY-transition test all pass.

### Task 7: Seed script, end-to-end M1 smoke, docs/STATUS.md
- **Delivers:** `pnpm run seed` creates a test admin + user and seeds mock credentials; a documented smoke path that proves the whole M1 slice end to end on `MOCK_PROVIDERS=true`; `docs/STATUS.md` and `README.md` updated per KICKOFF_PROMPT.md's end-of-milestone report shape (what works, how to run locally, what's mocked, known gaps, next milestone plan).
- **Blocked by:** Task 2, Task 5, Task 6
- [x] **Files:** `scripts/seed.ts`, `scripts/smoke-m1.ts`, `docs/STATUS.md`, `README.md`, `.env` (local, gitignored, from `.env.example` with `MOCK_PROVIDERS=true`)
- **Read first:** KICKOFF_PROMPT.md (exact milestone-end report shape), ARCHITECTURE.md §15 M1 bullet
- [x] **Change:**
  - [x] `seed.ts`: upsert one admin user, one normal user, call `credentialSeed` from Task 6
  - [x] `smoke-m1.ts`: boots nothing new — calls the running stack's `POST /api/projects`, `POST /api/projects/:id/story:generate` (built at `/story/generate`, see Task 5's note), polls the DB until `JobEvent` shows SUCCEEDED, prints PASS/FAIL
  - [x] `docs/STATUS.md`: what works / mocked / gaps / next milestone, written from the actual state of Tasks 1-6, not aspirationally
  - [x] `README.md`: local dev = `docker compose up` for postgres/redis/minio only + `pnpm dev` for web/worker (per user instruction, not a full-stack `docker compose up`)
- [x] **Test / evidence:** the smoke script itself is the evidence — verified independently by the Lead on master (not just the worktree): `pnpm run seed` + `pnpm dev` (web+worker) + `pnpm run smoke:m1` → PASS
- **Proof:** a fresh clone can go from `docker compose up` (data stores) + `pnpm dev` to a SUCCEEDED JobEvent with zero manual steps :: `pnpm run smoke:m1`
- [x] **Command:** `docker compose -f infra/docker-compose.yml up -d postgres redis minio && pnpm run seed && pnpm dev (web+worker) && pnpm run smoke:m1`
- **Owner:** rolepod-builder

- **Done when:** `smoke:m1` prints PASS on a clean environment, and `docs/STATUS.md` reflects the true current state.

## High-risk surfaces touched
- Provider credential pool / encryption (secrets, tokens) → Task 3, Task 6
- Auth (session roles, admin gate) → Task 5, Task 6

## Spec coverage (both directions)
- ARCHITECTURE.md §5 data model → Task 1
- ARCHITECTURE.md §1 stack / infra (docker-compose, worker image) → Task 2
- SKILL.md provider interfaces + ARCHITECTURE.md §8.1 scheduler → Task 3
- ARCHITECTURE.md §2 worker/queues, §6 SSE → Task 4
- ARCHITECTURE.md §11 API surface (projects, references, story:generate, events) → Task 5
- ARCHITECTURE.md §8.1 admin UI, §12 secrets at rest → Task 6
- ARCHITECTURE.md §15 M1 "runs end to end on mocks" + KICKOFF_PROMPT.md reporting shape → Task 7
- Task 1 → Task 1 (Zod validation per SKILL.md non-negotiable #8) — covered in Task 1's round-trip tests

## Parallel layout
Sequential — one owner (`rolepod-builder`). Every task shares `packages/core`'s types/provider interfaces and the same docker-compose infra; there is no disjoint-file slice at foundation scale, so parallel tracks would just add merge risk for no speed gain.

## Done criteria
All 7 tasks' Done-when conditions hold, `smoke:m1` passes on a clean `docker compose up`, and `docs/STATUS.md` accurately states what works, what's mocked, and the M2 plan. **Met** — see Final branch review below.

## Final branch review
Track-end review (single sequential track, no `## Tracks` split) run per `convening-code-review`, R4 review set (Lite mode: `lens: spec` + `lens: standards`), split by task per the diff-size rule (80 files/~4300 lines total). 14 round-1 reviews dispatched in one batch against frozen per-task diffs in `.rolepod/evidence/review/m1-task{1..7}.diff`.

**Round 1 results:** Task1 REJECTED (2 MAJOR, spec lens) · Task2 APPROVED-WITH-NITS (both lenses) · Task3 REJECTED (2 MAJOR spec + 4 MAJOR standards — the credential scheduler, highest-risk surface) · Task4 APPROVED-WITH-NITS (spec) / REJECTED (5 MAJOR, standards) · Task5 APPROVED-WITH-NITS (spec, 2 known gaps confirmed accurate not worse) / REJECTED (3 MAJOR, standards — incl. a NEW path-traversal finding) · Task6 APPROVED (spec) / REJECTED (1 MAJOR, standards) · Task7 APPROVED (spec) / REJECTED (1 MAJOR, standards).

**Fix-verify round 2:** all BLOCKER/MAJOR findings fixed in 3 parallel dispatches by file ownership (`fix-core`, `fix-worker`, `fix-web`), plus 2 fixes applied directly by the Lead (`.dockerignore` .env exclusion, `smoke-m1.ts` request timeouts). Commits: `ab66685`/`c350d95` (core), `f742e41`/`18abf52` (worker), `4d7f323`/`2190754` (web), `49cc339` (lead fixes). Notably: the web fix closed a real, confirmed cross-user IDOR gap (references/story-generate/events routes now check project ownership, 404 for both "not found" and "not yours") and a path-traversal-prone filename in the S3 presign route — both genuinely fixed, not just documented.

**Round 2 re-check** (one fresh reviewer per fix group, delta-only): fix-core APPROVED (7/7 ADDRESSED, 0 new breaks) · fix-worker APPROVED-WITH-NITS (6/6 ADDRESSED, 1 new MINOR: unawaited promise in the shutdown timeout path) · fix-web APPROVED-WITH-NITS (5/5 ADDRESSED including the IDOR fix verified called before any work in all 3 routes, no bypass found, 2 non-blocking MINORs). **0 BLOCKER / 0 MAJOR open.** Full suite re-verified green on master after every merge (core 43/43, worker 2/2, web 22/22), `pnpm build` clean across all 4 workspaces, and `smoke:m1` PASS end-to-end on a real `pnpm dev` stack — confirmed independently by the Lead multiple times, not just trusted from receipts.

Evidence: `.rolepod/evidence/review/*.md` (14 round-1 reports + 3 round-2 re-check reports), `.rolepod/evidence/phase-log.jsonl`.

## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation (a fix for one task reopens another).

## Risks
- Prisma schema drift from §5 (abridged in the doc) → mitigate by treating §5 as literal and flagging any field we must add (e.g. `createdAt`/`updatedAt` on models that omit them) as a Follow-up, not a silent addition.
- BullMQ + Redis lease/crash-recovery semantics are easy to get subtly wrong → Task 3's lease-expiry test is the gate; don't mark Task 3 done without it green.
- Scope creep into M2 (real STORY_PLAN prompt, real Gemini/Wan/Azure adapters) → explicitly out of scope; Task 4/5's processor is a placeholder mock-LLM echo, not the real Story Planner prompt from AGENT_PROMPTS.md §2.

## Changes during build
- Plan base: `ddc556e6ba1c41c4a7bb262ac71d5f2a33e399e9`
- Task 1 (`cac532f`): VERIFIED -> docs/rolepod/tasks/2026-12-06-m1-foundation/task-01.md
- Task 3 (`6b8b329`): VERIFIED -> docs/rolepod/tasks/2026-12-06-m1-foundation/task-03.md
- Task 2 (`66fe77d`): VERIFIED -> docs/rolepod/tasks/2026-12-06-m1-foundation/task-02.md · deviation: official `minio/minio`/`quay.io/minio/minio` images are pull-access-denied (verified independently 2026-12-06); substituted `cgr.dev/chainguard/minio` + `amazon/aws-cli` for the bucket-create job
- Fix (`8d4644f`): compose postgres remapped host 5432 -> 5434 (5432 shadowed by a native Postgres on this machine, 5433 taken by another project's container); verified via `prisma db push` + Task 4's worker test over plain `localhost`, no LAN-IP workaround needed
- Task 4 (`6251352`): VERIFIED -> docs/rolepod/tasks/2026-12-06-m1-foundation/task-04.md
- Task 5 (`5d2ff18`): VERIFIED -> docs/rolepod/tasks/2026-12-06-m1-foundation/task-05.md · flagged (not fixed, see Follow-ups): auth is a dev-stage stub (email-only, no password), and no cross-user project-ownership check exists yet
- Task 6 (`021966b`): VERIFIED -> docs/rolepod/tasks/2026-12-06-m1-foundation/task-06.md · flagged (not fixed, see Follow-ups): admin page has no interactive controls, `seedProviderCredentialsFromEnv` has no boot hook, new credentials default to HEALTHY instead of an unverified placeholder
- Task 7 (`6579f04`): VERIFIED -> docs/rolepod/tasks/2026-12-06-m1-foundation/task-07.md · cross-task fixes applied during this task (flagged, not scope creep): `apps/web/src/app/layout.tsx` added (Next.js requires a root layout; none existed, `next dev` 500'd on every request); `apps/worker/src/index.ts` one-line fix (live `story` processor never seeded `MockLLMProvider`'s result, so every real job threw `OUTPUT_INVALID` — Task 4's own test built its own seeded instance and never hit this path); `apps/worker/package.json` gained a `"dev"` script (closes Task 7's own `NEEDS:`), applied by the Lead at integration
- `.gitignore` (`6f898df`): added `.next/`, `next-env.d.ts`, `apps/web/AGENTS.md` (Next.js build artifacts were untracked clutter, discovered while spot-checking Task 7)
- **M1 end-to-end verified independently by the Lead on master** (not just in the task worktree): `pnpm build` (4/4 workspaces), full test suite (core 36/36, worker 1/1, web 19/19 — one earlier web-test run flaked right after a fresh install+build, 4 subsequent clean runs confirmed it's not a real regression), and `pnpm run smoke:m1` → PASS against real `pnpm dev` web+worker processes and live Postgres/Redis/MinIO.
- Note: this plan file's working-tree edits were accidentally reverted once mid-build by a stray `git checkout -- docs/rolepod` (fighting the docs-mode precommit gate) and reconstructed from the task receipts + commit log immediately after; no task code or commits were affected, only this tracking file's checkboxes/log between Task 1 and Task 4.

## Follow-ups
- **Round-2 re-check MINORs (non-blocking, carried forward):**
  - `apps/worker/src/index.ts`'s shutdown-timeout path has an unawaited `closeAll()` promise that can unhandled-reject after the timeout already fired — tighten when next touching worker shutdown.
  - `CredentialScheduler`'s direct constructor path doesn't get `maxRetriesPerRequest` the way `.fromUrl()` does — align both paths when next touching the scheduler's Redis client setup.
  - No `shutdown()`/SIGTERM unit test exists yet for `apps/worker` (would need fake Worker/connection doubles; the repo's current test style is live-integration, not mock-boundary units) — add when the worker gets its own unit-test harness.
  - M1's credential-scheduler mock providers still duplicate the same fault-injection scaffold across 4 files — low-value refactor, defer to whichever task next touches all 4 mocks together.
- ~~Task 7 must wire `seedProviderCredentialsFromEnv` into `scripts/seed.ts`~~ — done, Task 7's `seed.ts` calls it.
- Task 6's admin page (`/admin/credentials`) is read-only — no interactive add/edit/test-now/enable-disable/delete controls wired to the API yet. A `NEEDS:` for whoever builds the interactive admin UI (M2+ or a dedicated follow-on task).
- Task 6: new credentials default `status:"HEALTHY"` on create (optimistic — no DB default, no verification run yet). Consider a non-`HEALTHY` placeholder default, or prompt "test now" immediately after create, in a later task.
- Task 6: "test now" is a single-shot ping that sets `status` directly from the outcome, not the §8.1 3-consecutive-failure circuit-breaker counter (that lives in `credentialScheduler.ts`'s live job-scheduling path). Reconcile the two status-update paths if they diverge in practice.
- **Security (surfaced by Task 5, flagged not fixed):** auth is a dev/test stub — the Credentials provider authorizes by email only (no password field exists on `User`, no Session/Account tables). Fine for M1 foundation plumbing (proves role-on-session, 401 enforcement) but must not reach a real deploy. A later task must add real password verification or swap in an OAuth provider.
- ~~Security: cross-user project-ownership gap (IDOR) on references/story-generate/events~~ — **fixed** in the final-review fix pass via `apps/web/src/lib/requireProjectAccess.ts`'s `requireProjectOwner()`, used by all 3 routes, returning 404 for both "not found" and "not yours." Verified by a round-2 re-check reviewer: called before any work in all 3 routes, no bypass found.
- Task 5's `story:generate` route lives at `/api/projects/:id/story/generate` (two path segments, filesystem-portable), not ARCHITECTURE.md §11's literal `story:generate` colon form — any future client caller or doc referencing §11 verbatim should use the real path.
- Task 1 modeled `costUsd`/`budgetCapUsd` as Zod `z.number()` (no native Zod Decimal type) — whichever task first does cost-ledger arithmetic (M8 budget cap, ARCHITECTURE.md §13) should re-check float precision before trusting `number` for money sums.
- Task 2's `minio` service has no in-container healthcheck (the chainguard image ships no shell utilities to probe with); readiness is enforced only by the bucket-create job's own curl poll loop. Any future service that depends on MinIO being ready before it starts should poll `http://minio:9000/minio/health/ready` the same way, not rely on compose's healthcheck graph.
- Per user instruction (2026-12-06): local dev runs `apps/web`/`apps/worker` via `pnpm dev`, not containerized — Docker Compose is scoped to postgres/redis/minio only. The worker Dockerfile (ffmpeg + fonts) is for later prod/CI parity; Task 7's README and docs/STATUS.md must document the `pnpm dev` path as the local workflow, not `docker compose up` for the whole stack.
- Task 3's `credentialScheduler.acquire/release` is Redis-only (no DB access from `packages/core`); it returns status/cooldown/consecutiveFailures for the caller to persist onto `ProviderCredential`. Task 4's worker code must always persist `release()`'s return before the next DB read, or DB status silently drifts from Redis truth.
- Task 3's §8.2 fallback-vs-terminal error-code split is a prose reading (ARCHITECTURE.md has no literal pseudocode there, unlike §8.1) — Task 4/5 should sanity-check `runWithProviders`'s classification once real provider adapters exist.
- Task 3's circuit-breaker backoff level never auto-resets except on a `SUCCESS` release — confirm this matches the admin UI's expectations in Task 6.
- Task 4's 7 non-`story` queues get a no-op placeholder processor (queue exists and is observable, not a finished stage) — don't mistake the no-op for real work when building their owning tasks later.
- Task 4 flagged: ARCHITECTURE.md §5's `JobType` enum has `SCENE_SCRIPT` with no dedicated queue in §2's 8-queue diagram — presumably runs on the `story` queue; whichever task builds `SCENE_SCRIPT` should confirm this.
- Real provider adapters (Gemini, fal/Replicate/HF Space, Azure/edge-tts, OpenAI) — parked for M2/M3/M4/M5 per ARCHITECTURE.md §15.
- Full SSE `Last-Event-ID` reconnect semantics — stubbed in Task 5, full behavior needed by ARCHITECTURE.md §14 edge case "Network drop on client."
- Rate limiting per user, moderation pipeline, budget cap enforcement — ARCHITECTURE.md §12/§8.2, scheduled for M8 Hardening.
