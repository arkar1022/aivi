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
- [ ] **Files:** `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, `.gitignore`, `packages/core/package.json`, `packages/core/tsconfig.json`, `packages/core/src/types/index.ts`, `packages/core/src/schemas/*.ts`, `packages/core/src/schemas/*.test.ts`, `packages/db/package.json`, `packages/db/prisma/schema.prisma`, `packages/db/src/client.ts`
- **Read first:** `/Users/arkar/Documents/AIViWork/Instructions/references/ARCHITECTURE.md` §5 (exact model, including the staleness rule), §1 (tech stack table)
- [ ] **Change:**
  - [ ] Scaffold pnpm workspace + Turborepo config, shared `tsconfig.base.json` (strict, no implicit any)
  - [ ] Write `packages/db/prisma/schema.prisma` transcribing §5 models verbatim (field names, enum values, `@@unique([projectId, index])` on Scene, `idempotencyKey @unique` on Job)
  - [ ] Write Zod schemas in `packages/core/src/schemas/` mirroring each Prisma model + the enums, with `z.infer` exported as the TS types
  - [ ] Add a round-trip unit test per schema (parse a valid fixture, reject a fixture missing a required field)
- [ ] **Test / evidence:** vitest unit tests, schema seam — round-trip parse for Project/Scene/Character/Asset/Job/ProviderCredential schemas; `prisma validate` as a mechanical check on the schema file
- **Proof:** Prisma schema matches §5 field-for-field :: `pnpm --filter @storyreel/db exec prisma validate`
- [ ] **Command:** `pnpm --filter @storyreel/db exec prisma validate && pnpm --filter @storyreel/core test`
- **Owner:** rolepod-builder

- **Done when:** `prisma validate` passes and all schema round-trip tests pass.

### Task 2: Infra — docker-compose + worker Dockerfile
- **Delivers:** `docker compose up` brings up postgres, redis, minio; the worker image builds with FFmpeg and Noto Sans Myanmar installed and fonts discoverable.
- **Blocked by:** Task 1 (compose mounts `packages/db/prisma` for migrations)
- [ ] **Files:** `infra/docker-compose.yml`, `infra/worker.Dockerfile`, `.env.example`
- **Read first:** ARCHITECTURE.md §1 (storage/queue choices), §15 M1 bullet ("docker compose up, seed command, URL" expectation from KICKOFF_PROMPT.md)
- [ ] **Change:**
  - [ ] `docker-compose.yml`: postgres, redis, minio (+ a one-shot bucket-create job), with named volumes and healthchecks
  - [ ] `worker.Dockerfile`: Node base, install `ffmpeg`, download/install Noto Sans Myanmar (`fc-cache` after), copy `apps/worker` + `packages/*`
  - [ ] `.env.example` transcribing every var from SKILL.md's Environment variables block
- [ ] **Test / evidence:** container smoke test — build the image and run `ffmpeg -version` and `fc-list` inside it
- **Proof:** Myanmar font is present in the worker image :: `fc-list | grep -qi "Noto Sans Myanmar"`
- [ ] **Command:** `docker compose -f infra/docker-compose.yml config -q && docker build -f infra/worker.Dockerfile -t storyreel-worker:test . && docker run --rm storyreel-worker:test sh -c "ffmpeg -version && fc-list | grep -qi 'Noto Sans Myanmar'"`
- **Owner:** rolepod-builder

- **Done when:** the command above exits 0.

### Task 3: Provider interfaces, mock providers, credential scheduler
- **Delivers:** `ImageProvider`/`VideoProvider`/`TTSProvider`/`LLMProvider` interfaces and `ProviderError` exactly per SKILL.md's provider interfaces block; one mock implementation per interface (`MOCK_PROVIDERS=true` fixture behavior, with injectable error codes); `runWithProviders` retry/fallback orchestrator; `credentialScheduler.acquire/release` per ARCHITECTURE.md §8.1 (Redis-backed lease, circuit breaker, priority/inFlight/usedToday ordering).
- **Blocked by:** Task 1 (ProviderCredential type, ProviderError codes consumed here)
- [ ] **Files:** `packages/core/src/providers/types.ts`, `packages/core/src/providers/ProviderError.ts`, `packages/core/src/providers/mock/mockImageProvider.ts`, `packages/core/src/providers/mock/mockVideoProvider.ts`, `packages/core/src/providers/mock/mockTTSProvider.ts`, `packages/core/src/providers/mock/mockLLMProvider.ts`, `packages/core/src/pipeline/runWithProviders.ts`, `packages/core/src/pipeline/credentialScheduler.ts`, `packages/core/src/pipeline/credentialScheduler.test.ts`, `packages/core/src/pipeline/runWithProviders.test.ts`
- **Read first:** SKILL.md "Provider interfaces" code block (copy verbatim, do not paraphrase), ARCHITECTURE.md §8.1 (scheduler pseudocode) and §8.2 (error code → action table)
- [ ] **Change:**
  - [ ] Transcribe the interfaces and `ProviderError` class verbatim from SKILL.md
  - [ ] Mock providers: each returns a fixture buffer/JSON after a configurable delay; accept an injected `ProviderError` code via test hook for fault-injection tests
  - [ ] `credentialScheduler.acquire`: filters by status/cooldown/concurrency/dailyLimit, orders by priority asc/inFlight asc/usedToday asc, atomic Redis increment (Lua script) with lease TTL
  - [ ] `credentialScheduler.release`: decrements inFlight, applies circuit breaker (3 consecutive failures → COOLDOWN with exponential backoff 1m/5m/15m/1h; AUTH_INVALID → INVALID)
  - [ ] `runWithProviders`: given a provider list ordered by priority, retries per §8.2's maxAttempts/backoff table, advances to next credential/provider on fallback-eligible codes
- [ ] **Test / evidence:** unit tests against a real local Redis (docker-compose) — scheduler ordering, lease expiry on simulated crash (TTL elapses → credential releasable again), circuit breaker transition after 3 failures, `runWithProviders` falls back across 2 mock providers when the first returns `PROVIDER_UNAVAILABLE`
- **Proof:** 3 consecutive mock failures move a credential to COOLDOWN :: `pnpm --filter @storyreel/core test -- credentialScheduler`
- [ ] **Command:** `docker compose -f infra/docker-compose.yml up -d redis && pnpm --filter @storyreel/core test`
- **Owner:** rolepod-builder

- **Done when:** all scheduler and runWithProviders tests pass against live Redis.

### Task 4: BullMQ worker skeleton, named queues, SSE publisher
- **Delivers:** `apps/worker` boots, registers the named queues from ARCHITECTURE.md §2 (`story · character-image · scene-image · video · tts · fit-check · render · zip`), processes a placeholder job end to end using a mock `LLMProvider`, writes a `JobEvent` row per state transition, and publishes progress to a Redis pub/sub channel apps/web will read.
- **Blocked by:** Task 1 (Job/JobEvent schema), Task 3 (provider interfaces + scheduler), Task 2 (Redis must be up for the integration test)
- [ ] **Files:** `apps/worker/package.json`, `apps/worker/tsconfig.json`, `apps/worker/src/index.ts`, `apps/worker/src/queues.ts`, `apps/worker/src/processors/mockStoryPlan.ts`, `apps/worker/src/lib/redisPubSub.ts`, `apps/worker/src/lib/jobEvents.ts`, `apps/worker/src/processors/mockStoryPlan.test.ts`
- **Read first:** ARCHITECTURE.md §2 (architecture diagram, queue names), §4.1 (STORY_PLAN stage shape, for the placeholder processor's contract)
- [ ] **Change:**
  - [ ] `queues.ts`: declare one BullMQ `Queue` per stage name above, shared connection from `REDIS_URL`
  - [ ] `mockStoryPlan.ts` processor: on job start, write `JobEvent(level=info, message="RUNNING")`, call the mock `LLMProvider.json(...)` from Task 3, on success write `JobEvent(SUCCEEDED)` and publish a pub/sub message `{projectId, type, status}`; on thrown `ProviderError` write `JobEvent(FAILED, errorCode)`
  - [ ] `index.ts`: boots one `Worker` per queue, graceful shutdown on SIGTERM
- [ ] **Test / evidence:** integration test — enqueue a job on the `story` queue, assert a `JobEvent` row sequence (RUNNING → SUCCEEDED) is written and a pub/sub message is received by a test subscriber, against live Postgres+Redis from docker-compose
- **Proof:** a job's events show RUNNING then SUCCEEDED and a progress message is published :: `pnpm --filter @storyreel/worker test`
- [ ] **Command:** `docker compose -f infra/docker-compose.yml up -d postgres redis && pnpm --filter @storyreel/worker test`
- **Owner:** rolepod-builder

- **Done when:** the integration test passes against live Postgres + Redis.

### Task 5: Next.js app — auth, presigned uploads, projects API, SSE
- **Delivers:** Auth.js wired with `user`/`admin` roles; `POST /api/projects` (create, writes to Postgres via Prisma), `POST /api/projects/:id/references` (presigned S3 PUT), `POST /api/projects/:id/story:generate` (enqueues the Task 4 placeholder job — stands in for STORY_PLAN until M2), `GET /api/projects/:id/events` (SSE fed by the Task 4 Redis pub/sub channel).
- **Blocked by:** Task 1 (Prisma client/schemas), Task 4 (queue to enqueue into, pub/sub channel to subscribe)
- [ ] **Files:** `apps/web/package.json`, `apps/web/tsconfig.json`, `apps/web/src/auth.ts`, `apps/web/src/app/api/auth/[...nextauth]/route.ts`, `apps/web/src/lib/s3.ts`, `apps/web/src/lib/queueClient.ts`, `apps/web/src/app/api/projects/route.ts`, `apps/web/src/app/api/projects/[id]/references/route.ts`, `apps/web/src/app/api/projects/[id]/story/generate/route.ts`, `apps/web/src/app/api/projects/[id]/events/route.ts`, `apps/web/src/app/api/projects/route.test.ts`
- **Read first:** ARCHITECTURE.md §11 (API surface — exact route list and method), §2 (SSE fed by Redis pub/sub), SKILL.md Environment variables (`AUTH_SECRET`, `AUTH_URL`, `S3_*`)
- [ ] **Change:**
  - [ ] Auth.js credentials/role setup (`user`, `admin`), session includes role
  - [ ] `POST /api/projects`: validate body with Task 1's Zod schema, create `Project` row with `status=DRAFT`
  - [ ] `POST /api/projects/:id/references`: presign a scoped S3 PUT URL under `projects/{id}/refs/`
  - [ ] `POST /api/projects/:id/story:generate`: enqueue onto the `story` BullMQ queue (idempotencyKey = sha256(type, projectId))
  - [ ] `GET /api/projects/:id/events`: SSE stream subscribing to the project's Redis pub/sub channel, with `Last-Event-ID` support stubbed (full reconnect semantics deferred past M1, note in STATUS.md)
- [ ] **Test / evidence:** route-handler integration tests (vitest + a test Postgres/Redis) — unauthenticated request to a protected route → 401; create project → row exists; enqueue → worker (Task 4) processes it and SSE route observes the pub/sub message
- **Proof:** creating a project then calling story:generate produces a JobEvent SUCCEEDED row within the test timeout :: `pnpm --filter @storyreel/web test`
- [ ] **Command:** `docker compose -f infra/docker-compose.yml up -d postgres redis minio && pnpm --filter @storyreel/web test`
- **Owner:** rolepod-builder

- **Done when:** the end-to-end route test (create → enqueue → worker processes → event visible) passes.

### Task 6: Admin credentials — CRUD, encryption, env seeding, test-now
- **Delivers:** `ProviderCredential` CRUD API gated to `admin` role, secrets encrypted at rest (AES-256-GCM, `MASTER_KEY`) and never returned in responses; boot-time upsert of credentials from env (`GEMINI_API_KEYS`, `FAL_KEYS`, `HF_TOKENS`, etc.); a "test now" endpoint that runs a cheap mock-provider ping and updates `status`/`lastCheckedAt`; a minimal admin UI table (label, status, in-flight, used today, priority, actions).
- **Blocked by:** Task 3 (ProviderCredential status machine, mock providers for "test now"), Task 5 (admin auth gate, S3/Prisma wiring already in place)
- [ ] **Files:** `packages/core/src/crypto.ts`, `packages/core/src/crypto.test.ts`, `apps/web/src/lib/credentialSeed.ts`, `apps/web/src/app/api/admin/credentials/route.ts`, `apps/web/src/app/api/admin/credentials/[id]/route.ts`, `apps/web/src/app/api/admin/credentials/[id]/test/route.ts`, `apps/web/src/app/admin/credentials/page.tsx`
- **Read first:** ARCHITECTURE.md §8.1 (admin UI fields, write-only secrets), §12 (secrets encrypted at rest, decrypted only in workers — note: admin API must decrypt only to pass to a provider's test call, never to the response body)
- [ ] **Change:**
  - [ ] `crypto.ts`: `encrypt(plaintext, masterKey) -> Bytes`, `decrypt(bytes, masterKey) -> string`, AES-256-GCM with random IV prefixed to ciphertext
  - [ ] `credentialSeed.ts`: on boot, split each env credential list and upsert `ProviderCredential` rows (idempotent on `provider`+`label`)
  - [ ] Admin routes: list/create/update/delete gated by role check returning 403 for non-admin; responses omit `secretEnc`
  - [ ] "test now": decrypts the credential, runs the matching mock provider's cheapest call, updates `status`/`lastCheckedAt`/`lastError`
  - [ ] Admin page: server component table reading the list route
- [ ] **Test / evidence:** unit test crypto round-trip (encrypt→decrypt equals plaintext, tamper with ciphertext → decrypt throws); integration test — non-admin gets 403 on every admin route; env seeding upserts expected row count/labels; "test now" flips a seeded mock credential to HEALTHY
- **Proof:** a non-admin session is rejected from every `/api/admin/credentials*` route :: `pnpm --filter @storyreel/web test -- admin-credentials`
- [ ] **Command:** `pnpm --filter @storyreel/core test -- crypto && pnpm --filter @storyreel/web test -- admin-credentials`
- **Owner:** rolepod-builder

- **Done when:** crypto round-trip test, the 403 test, and the "test now" HEALTHY-transition test all pass.

### Task 7: Seed script, end-to-end M1 smoke, docs/STATUS.md
- **Delivers:** `pnpm run seed` creates a test admin + user and seeds mock credentials; a documented smoke path that proves the whole M1 slice end to end on `MOCK_PROVIDERS=true`; `docs/STATUS.md` and `README.md` updated per KICKOFF_PROMPT.md's end-of-milestone report shape (what works, how to run locally, what's mocked, known gaps, next milestone plan).
- **Blocked by:** Task 2, Task 5, Task 6
- [ ] **Files:** `scripts/seed.ts`, `scripts/smoke-m1.ts`, `docs/STATUS.md`, `README.md`, `.env` (local, gitignored, from `.env.example` with `MOCK_PROVIDERS=true`)
- **Read first:** KICKOFF_PROMPT.md (exact milestone-end report shape), ARCHITECTURE.md §15 M1 bullet
- [ ] **Change:**
  - [ ] `seed.ts`: upsert one admin user, one normal user, call `credentialSeed` from Task 6
  - [ ] `smoke-m1.ts`: boots nothing new — calls the running stack's `POST /api/projects`, `POST /api/projects/:id/story:generate`, polls `/events` (or the DB) until `JobEvent` shows SUCCEEDED, prints PASS/FAIL
  - [ ] `docs/STATUS.md`: what works / mocked / gaps / next milestone, written from the actual state of Tasks 1-6, not aspirationally
  - [ ] `README.md`: `docker compose up`, `pnpm install`, `pnpm run seed`, `pnpm run smoke:m1`, URLs for web (3000) and minio console
- [ ] **Test / evidence:** the smoke script itself is the evidence — a clean `docker compose up` + seed + smoke run with no manual steps
- **Proof:** a fresh clone can go from `docker compose up` to a SUCCEEDED JobEvent with zero manual steps :: `pnpm run smoke:m1`
- [ ] **Command:** `docker compose -f infra/docker-compose.yml up -d && pnpm run seed && pnpm run smoke:m1`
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
All 7 tasks' Done-when conditions hold, `smoke:m1` passes on a clean `docker compose up`, and `docs/STATUS.md` accurately states what works, what's mocked, and the M2 plan.

## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation (a fix for one task reopens another).

## Risks
- Prisma schema drift from §5 (abridged in the doc) → mitigate by treating §5 as literal and flagging any field we must add (e.g. `createdAt`/`updatedAt` on models that omit them) as a Follow-up, not a silent addition.
- BullMQ + Redis lease/crash-recovery semantics are easy to get subtly wrong → Task 3's lease-expiry test is the gate; don't mark Task 3 done without it green.
- Scope creep into M2 (real STORY_PLAN prompt, real Gemini/Wan/Azure adapters) → explicitly out of scope; Task 4/5's processor is a placeholder mock-LLM echo, not the real Story Planner prompt from AGENT_PROMPTS.md §2.

## Changes during build
(empty until build starts)

## Follow-ups
- Real provider adapters (Gemini, fal/Replicate/HF Space, Azure/edge-tts, OpenAI) — parked for M2/M3/M4/M5 per ARCHITECTURE.md §15.
- Full SSE `Last-Event-ID` reconnect semantics — stubbed in Task 5, full behavior needed by ARCHITECTURE.md §14 edge case "Network drop on client."
- Rate limiting per user, moderation pipeline, budget cap enforcement — ARCHITECTURE.md §12/§8.2, scheduled for M8 Hardening.
