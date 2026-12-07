# M8 Hardening Plan

**Goal:** Close the production-readiness gaps ARCHITECTURE.md §15 names for the final milestone — budget cap enforcement, per-user rate limiting, a moderation pass before generation, basic structured observability, a load test proving 10 concurrent projects work under this pipeline, and a Burmese-quality QA pass — plus three small, previously-surfaced "cheap win" gaps this plan bundles in since they're each too small to be their own milestone but belong squarely in a hardening pass: a credential health-check cron (deferred since M3), the `ALLOW_SCENE_EXTEND` env wire-up (deferred since M4), and a real, previously-undiscovered test-isolation bug (3 retry-route test files delete `Job` before `JobEvent`, surfaced by M6/M7's own track-end reviews).
**A real, previously-undiscovered gap drives this plan's largest single task:** `UsageLedger` — the model §13's own cost-estimate formula and §5's data model both name as the project's usage/cost ledger — is read in `zip.ts`'s manifest (M7) but **never written anywhere in this codebase**. Every processor that sets `Asset.costUsd` (`characterImage.ts`, `sceneImage.ts`, `videoClip.ts`) never also writes a `UsageLedger` row, so budget-cap enforcement has nothing to sum today, and the ZIP manifest's own "costs" section has always been empty in practice. Task 1 fixes this write-through gap as the necessary first step before budget enforcement can mean anything.
**Architecture:** No new pipeline stage — every task here is a cross-cutting addition to code that already exists (processors, routes, the worker's own startup). `ProviderCredential.dailyLimit`/`usedToday` (M1) already model a *per-credential* soft cap; `Project.budgetCapUsd` (M1, captured at project creation but never enforced) is the *per-project* cap this plan finally wires up — these are two different, both-real concepts, not a duplicate. Moderation follows the same dual-path dispatcher pattern (mock-or-real behind `MOCK_PROVIDERS`) every other provider surface in this codebase already uses, via a new `ModerationProvider` interface — even though OpenAI (story) itself still has no LLM adapter, a moderation-only OpenAI client is a materially smaller, separable surface (one REST call, no story-generation logic) and §12 names it explicitly.
**Stack:** `pino` (structured JSON logging, replacing ad hoc `console.error` calls in worker processors) and `openai` (the official SDK, moderation-endpoint-only usage) are new dependencies — both confirmed installable with real exported entry points via a real scratch-directory `npm install` before being named here.

---

## Status
7/7 done · 0 running
- Task 1 — UsageLedger write-through + budget cap enforcement: done (`bfd78cb`)
- Task 2 — Rate limiting per user: done (`2caf090`)
- Task 3 — Moderation pass before generation: done (`e105e7f`)
- Task 4 — Structured observability: done (`4ecf77d`)
- Task 5 — Cheap wins — credential health-check cron, ALLOW_SCENE_EXTEND wiring, real test-flake root cause fix: done (`8f9d8f9`)
- Task 6 — Load test script: done (`7963637`, fixes `f65f39f`)
- Task 7 — Burmese QA pass: done (`adff379`)

## Source spec
docs/spec/ARCHITECTURE.md §5 (data model — `UsageLedger`, `ProviderCredential.dailyLimit`/`usedToday`, `Project.budgetCapUsd`), §8.1 (credential scheduler — health checks), §12 (security, safety & compliance — moderation, rate limiting, secrets), §13 (cost & time estimate — the `pricing`/`estimate` formula this plan's budget check reuses), §14 (edge cases — "All credentials exhausted", "Budget cap reached mid-run", "Duplicate clicks → idempotency keys" already done), §15 (M8 scope). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M7 complete, reviewed, merged to `master`).

## Tasks

### Task 1: UsageLedger write-through + budget cap enforcement
- **Delivers:** Every processor that sets `Asset.costUsd` also writes a matching `UsageLedger` row (closing a real, previously-undiscovered gap — this table has never been written to); a `checkBudget(prisma, projectId): Promise<{ withinBudget: boolean; spentUsd: number; capUsd: number | null }>` helper summing `UsageLedger.costUsd` for a project against `Project.budgetCapUsd`; every job-creation route (`characters:generate`, `scenes:generate`, `scenes:run`, `story:generate`) checks it first and 402s with `{error:"BUDGET_EXCEEDED", spentUsd, capUsd}` instead of enqueueing a job once the cap is hit (a `Project.budgetCapUsd: null` project has no cap, same "optional field, no constraint when unset" convention this codebase already uses elsewhere).
- **Blocked by:** none
- **Files:**
  - `apps/worker/src/lib/usageLedger.ts` (new) — `recordUsage(prisma, {projectId, credentialId, provider, unitType, units, costUsd})`, `usageLedger.test.ts`
  - `apps/worker/src/processors/characterImage.ts`, `sceneImage.ts`, `videoClip.ts` (call `recordUsage` alongside each existing `costUsd` write)
  - `apps/web/src/lib/budget.ts` (new) — `checkBudget(prisma, projectId)`, `budget.test.ts`
  - `apps/web/src/app/api/projects/[id]/characters/generate/route.ts`, `apps/web/src/app/api/projects/[id]/scenes/generate/route.ts`, `apps/web/src/app/api/projects/[id]/scenes/run/route.ts`, `apps/web/src/app/api/projects/[id]/story/generate/route.ts` (each gains the budget-check gate)
- **Read first:** `packages/db/prisma/schema.prisma`'s `UsageLedger` model (exact field names), ARCHITECTURE.md §13's cost table (for `unitType`/typical `units` values per provider — "image output ≈ 1,120 tokens", a video clip counted as one unit, etc. — a reasonable, documented mapping, not an exact billing reconciliation), `apps/web/src/app/api/projects/[id]/scenes/run/route.ts` (the existing pre-job-creation-gate pattern — e.g. this milestone's own M5 "require an EDL first, 400 otherwise" precedent from `export/route.ts` is the same shape applied to a different gate).
- **Change:**
  - `usageLedger.ts`: `recordUsage(prisma, {projectId, credentialId, provider, unitType, units, costUsd})` → `prisma.usageLedger.create(...)`. A `null`/`undefined` `costUsd` (MOCK_PROVIDERS fixtures, which report no real cost) records a `0`-cost row rather than skipping — so a project's usage history is complete even under mocks, just financially inert.
  - `characterImage.ts`/`sceneImage.ts`/`videoClip.ts`: immediately after each existing `costUsd: result.costUsd ?? null` write, call `recordUsage` with the same value, the row's own `credentialId`/`provider`, and a `unitType` naming what was generated ("image", "clip").
  - `budget.ts`: `checkBudget(prisma, projectId)` — `prisma.usageLedger.aggregate({where:{projectId}, _sum:{costUsd:true}})` vs. `prisma.project.findUnique(...).budgetCapUsd`; `capUsd: null` → always `withinBudget: true`.
  - Each job-creation route: call `checkBudget` before creating/enqueueing any `Job` row; 402 `BUDGET_EXCEEDED` with the current spend/cap if exceeded, otherwise proceed exactly as today (no behavior change for a project with room left or no cap set).
- **Test / evidence:** `usageLedger.test.ts`/`recordUsage` — a live-DB test seeding a credential, calling `recordUsage`, asserting the row persists with the right fields, including a `costUsd: null` case persisting as `0`. `budget.test.ts` — a decision table: no cap set → always within budget; spend under cap → within; spend at/over cap → not within, with the correct `spentUsd`. Each updated route gets a test proving a project at/over its cap gets 402 `BUDGET_EXCEEDED` instead of a created `Job`, and a project under cap (or with no cap) still creates one exactly as before (a non-regression check on the existing happy path).
- **Proof:** worker + web suites green :: `pnpm --filter @storyreel/worker test && pnpm --filter @storyreel/web test`
- **Command:** `pnpm --filter @storyreel/worker test && pnpm --filter @storyreel/web test`
- **Owner:** rolepod-builder

- **Done when:** a real `UsageLedger` row exists for every character image / scene image / video clip generated (verified by a live-DB test, not assumed); a project's budget cap is enforced at every job-creation route with a clear 402, never a job that gets created and fails later; the ZIP manifest's "costs" section (M7, `zip.ts`) now has real, non-empty cost data to report for a project with any real spend recorded.

### Task 2: Rate limiting per user
- **Delivers:** Per-user rate limits per §12 ("projects/day, concurrent pipelines") — a Redis-backed sliding-window/fixed-window counter (reusing the existing Redis connection this codebase already depends on for BullMQ, not a new infra dependency) gating `POST /api/projects` (projects/day) and every job-creation route from Task 1 (concurrent pipelines — count of `Job` rows in `QUEUED`/`RUNNING` status for that user's projects).
- **Blocked by:** none (independent of Task 1; both gate the same routes but check different things — order the two checks so budget is checked first, rate limit second, or vice versa, your call, document it)
- **Files:**
  - `apps/web/src/lib/rateLimit.ts` (new), `rateLimit.test.ts`
  - `apps/web/src/app/api/projects/route.ts` (the `POST` handler — projects/day gate)
  - `apps/web/src/app/api/projects/[id]/characters/generate/route.ts`, `scenes/generate/route.ts`, `scenes/run/route.ts`, `story/generate/route.ts` (concurrent-pipelines gate — same routes Task 1 touches; this task adds a second, independent gate to each, not a rewrite of Task 1's)
- **Read first:** `apps/worker/src/queues.ts`'s `createConnection()` (the existing Redis connection factory to reuse, not a new client), `packages/core/src/pipeline/credentialScheduler.ts` (an existing Redis-backed counter/lease pattern in this codebase to mirror the general shape of, even though this task's actual counters are simpler).
- **Change:**
  - `rateLimit.ts`: `checkProjectsPerDay(redis, userId, limit = 10): Promise<boolean>` (a Redis key per user per UTC day, `INCR`+`EXPIRE`, same "store in UTC" discipline §14 names); `checkConcurrentPipelines(prisma, userId, limit = 3): Promise<boolean>` (a live `COUNT` of `Job` rows in `QUEUED`/`RUNNING` status joined through the user's own projects — a real DB query, not a Redis counter, since job status already lives in Postgres and a Redis-mirrored count would risk drifting from it).
  - `projects/route.ts` (`POST`): gate with `checkProjectsPerDay` before creating a project; 429 `RATE_LIMITED` if exceeded.
  - Each of the four job-creation routes: gate with `checkConcurrentPipelines` before creating a job; 429 `RATE_LIMITED` if exceeded.
- **Test / evidence:** `rateLimit.test.ts` — a live-Redis test proving `checkProjectsPerDay` allows up to the limit then blocks, and resets on a new UTC day (fake the day boundary via an injected clock, not a real 24h wait); a live-DB test proving `checkConcurrentPipelines` counts only `QUEUED`/`RUNNING` jobs (not `SUCCEEDED`/`FAILED`) and blocks at the limit. Each gated route gets a 429 test and a non-regression "still works under the limit" test.
- **Proof:** web suite green :: `pnpm --filter @storyreel/web test`
- **Command:** `pnpm --filter @storyreel/web test`
- **Owner:** rolepod-builder

- **Done when:** a user creating more than the daily project limit gets a clear 429, not a silently-accepted project; a user with too many concurrent in-flight pipelines gets a clear 429 on a new job-creation attempt, not a job that queues forever behind the others.

### Task 3: Moderation pass before generation
- **Delivers:** A `ModerationProvider` interface (mock-or-real behind `MOCK_PROVIDERS`, same dual-path dispatcher pattern every other provider surface uses) checking a project's `brief`/`characterNotes` and each generated prompt against OpenAI's moderation endpoint before it's used for generation; a block response surfaces as a clear, actionable error (never a silent drop), per §12's "block sexual content involving minors, real-person sexual/defamatory content, extreme violence... respect provider safety blocks."
- **Blocked by:** none
- **Files:**
  - `packages/core/src/providers/types.ts` (add the `ModerationProvider` interface)
  - `packages/core/src/providers/mock/MockModerationProvider.ts` (new), `.test.ts`
  - `packages/core/src/providers/openai/OpenAIModerationProvider.ts` (new), `.test.ts`
  - `apps/worker/src/providers/moderationProviders.ts` (new, the dual-path dispatcher), `.test.ts`
  - `apps/worker/src/processors/storyPlan.ts` (moderate the brief before the STORY_PLAN LLM call)
  - `packages/core/package.json` (add `openai`), `packages/core/src/types/index.ts`
- **Read first:** `packages/core/src/providers/gemini/GeminiImageProvider.ts` + `apps/worker/src/providers/imageProviders.ts` (the exact constructor-injectable-client-seam + mock-or-real dispatcher pattern to mirror — moderation has no credential scheduler/fallback-ladder need, since it's a single OpenAI call with no documented fallback provider, so the dispatcher here is simpler: just `MOCK_PROVIDERS` ? mock : real, no credential pool), `packages/core/src/providers/ProviderError.ts` (reuse the existing error-code enum — a moderation block is a new, disclosed use of `BAD_INPUT` or a new code if the existing enum has no good fit, your call, document it).
- **Change:**
  - `types.ts`: `ModerationProvider { checkText(text: string, ctx): Promise<{flagged: boolean; categories: string[]}> }`.
  - `MockModerationProvider.ts`: always returns `{flagged: false, categories: []}` — never blocks under `MOCK_PROVIDERS=true`, consistent with every other mock provider's "never actually constrains the pipeline" convention, EXCEPT it also supports an injectable override so a real block path can still be exercised in tests without `MOCK_PROVIDERS=false`.
  - `OpenAIModerationProvider.ts`: constructor `{apiKey: string}`; calls the real `openai` SDK's moderation endpoint; maps its flagged categories to the interface's shape; `apiKey` never logged, same discipline every other real adapter already follows.
  - `moderationProviders.ts`: `getModerationProvider(deps?): ModerationProvider` — `MOCK_PROVIDERS=true` → mock (no credential row needed at all, since this needs only an env-level OpenAI key, not a full `ProviderCredential` row with the scheduler/fallback machinery every other provider surface needs — a materially simpler surface, disclosed as such); else real, reading the API key from an env var (`OPENAI_API_KEY`) or a `ProviderCredential` row if one exists — your call on which, document it, since §12 doesn't specify credential-pool machinery for moderation specifically.
  - `storyPlan.ts`: before the STORY_PLAN LLM call, moderate `project.brief` + `project.characterNotes`; a flagged result sets the job to a clear `FAILED` with a `MODERATION_BLOCKED` JobEvent (never silently proceeds, never silently drops the job).
- **Test / evidence:** unit tests against a hand-built fake OpenAI moderation client (zero network calls) proving request shape and flagged/unflagged classification; `moderationProviders.test.ts` — `MOCK_PROVIDERS=true` returns the mock, never touches the real SDK; `storyPlan.test.ts` (extend the existing file) — a test forcing the injected moderation provider to flag content and asserting the job fails with `MODERATION_BLOCKED`, not a silent success.
- **Proof:** core + worker suites green, no real network call made :: `pnpm --filter @storyreel/core test && pnpm --filter @storyreel/worker test`
- **Command:** `pnpm --filter @storyreel/core test && pnpm --filter @storyreel/worker test`
- **Owner:** rolepod-builder

- **Done when:** `MOCK_PROVIDERS=true` (the default) never blocks generation on moderation; a forced-flagged test proves a real block surfaces as a clear `MODERATION_BLOCKED` failure, not a silent pass-through or an unhandled crash; no real OpenAI network call is ever made under the test suite.

### Task 4: Structured observability
- **Delivers:** Replace ad hoc `console.error`/`console.log` calls across worker processors with structured JSON logging (`pino`), so every log line carries a consistent shape (timestamp, level, `jobId`/`projectId` context, message) instead of today's inconsistent string interpolation — the minimum real step toward "observability" this milestone's scope can responsibly claim without inventing a metrics/tracing backend this codebase has no infrastructure for.
- **Blocked by:** none
- **Files:**
  - `apps/worker/package.json` (add `pino`)
  - `apps/worker/src/lib/logger.ts` (new), `.test.ts`
  - Every `apps/worker/src/processors/*.ts` file with a `console.error`/`console.log` call (grep for the exact list before starting — likely `videoClip.ts`, `render.ts`, `zip.ts`, `sceneImage.ts`, and others; replace each with the shared logger)
- **Read first:** `apps/worker/src/lib/jobEvents.ts` (the existing `JobEvent`-based structured record this codebase already has — this task's logger is a *process-level* log (stdout, for ops tooling), complementary to `JobEvent` (a *domain-level* record, already persisted to Postgres and already shown in the UI) — not a replacement for it; both continue to exist side by side).
- **Change:**
  - `logger.ts`: a thin `pino` wrapper exporting a single configured `logger` instance (JSON output, a sensible default level from `LOG_LEVEL` env, redacting anything that looks like a secret field name as a belt-and-suspenders measure alongside the existing "secrets never leave their closure" discipline).
  - Every processor's `console.error(...)` call → `logger.error({jobId, projectId, err}, "message")` (structured fields, not string interpolation); a successful but noteworthy event that previously had no log line at all is NOT a new scope item for this task — only replace what already logs today, don't add new logging surface area.
- **Test / evidence:** `logger.test.ts` — proves the logger instance is correctly configured (JSON output format, respects `LOG_LEVEL`); a grep-based mechanical check (not a behavior test) that no `console.error`/`console.log` call remains in `apps/worker/src/processors/` after this task — express this as part of the Command below (e.g. `! grep -rn "console\.\(error\|log\)" apps/worker/src/processors` exits non-zero when clean), not a separate test file.
- **Proof:** worker suite green, no console.error/log remaining in processors :: `pnpm --filter @storyreel/worker test && ! grep -rn "console\.\(error\|log\)" apps/worker/src/processors`
- **Command:** `pnpm --filter @storyreel/worker test && ! grep -rn "console\.\(error\|log\)" apps/worker/src/processors`
- **Owner:** rolepod-builder

- **Done when:** every processor's own error path logs via the shared structured logger, not bare `console.error`; the Command's grep check passes (no stray `console.*` call remains); `JobEvent`'s own domain-level record is untouched and still fires exactly as before (this task is additive to logging, never a replacement for the existing JobEvent contract).

### Task 5: Cheap wins — credential health-check cron, ALLOW_SCENE_EXTEND wiring, real test-flake root cause fix
- **Delivers:** Three small, previously-surfaced, previously-deferred gaps, bundled since none is large enough to be its own task: (1) a credential health-check cron (§8.1: "every 10 min", deferred since M3) calling each real provider's `checkContract`/a cheap real ping on a schedule, updating `ProviderCredential.status`/`lastCheckedAt`; (2) `ALLOW_SCENE_EXTEND` env wiring (deferred since M4 — `decideFitAction` already accepts it as a parameter, M6's `assembleEdl` already implements the actual extend logic independent of this flag at EDL-assembly time, so this is now really about whether the FIT_CHECK job's own loop should also honor it, or whether the flag is effectively superseded by M6's approach — this task's own job is to read both code paths and resolve this cleanly, not just flip a `process.env` read); (3) **the real root cause of this project's long-standing "flaky `afterAll`" test failures — CORRECTED HERE from every prior milestone's own track-end review's mistaken diagnosis**. M6 and M7's track-end reviews each confirmed the failure as "pre-existing, same 3 retry-route test files, a `JobEvent`-before-`Job` delete-order FK bug." The Lead has since directly verified (re-running both `@storyreel/worker test` and `@storyreel/web test` with `vitest --pool=forks --poolOptions.forks.singleFork`, forcing every test file to run sequentially in one process instead of vitest's default cross-file parallelism) that **every single test in both suites passes with zero failures** under that constraint, while the SAME diffs show 1, 3, 4, or 5 files intermittently failing (a different, non-fixed set each run, including at least one real mid-test assertion failure once, not just `afterAll` cleanup) under default parallel execution — conclusively proving the real cause is vitest's own parallel worker pool racing multiple test files against the one shared dev Postgres instance, not a fixed, file-specific delete-ordering bug in exactly 3 named files. Fix the REAL cause.
- **Blocked by:** none
- **Files:**
  - `apps/worker/src/lib/credentialHealthCheck.ts` (new), `.test.ts`
  - `apps/worker/src/index.ts` (schedule the cron — `setInterval` or a dedicated BullMQ repeatable job, your call, document it)
  - `apps/worker/src/processors/ttsFitCheck.ts` (resolve the `ALLOW_SCENE_EXTEND` question)
  - `docs/STATUS.md` (document whichever resolution this task reaches for the flag, AND correct the "3 pre-existing retry-route test files" Known Gap entry to describe the real root cause instead)
  - `apps/web/vitest.config.ts` (new) and `apps/worker/vitest.config.ts` (new) — the real fix target (see Change below)
- **Read first:** `packages/core/src/pipeline/credentialScheduler.ts` (the existing circuit-breaker/status-update shape to reuse for the cron's own `ProviderCredential.status` writes), `apps/worker/src/processors/ttsFitCheck.ts`'s existing `ALLOW_SCENE_EXTEND` read + its `"extend_scene"` branch (M4, currently just flags `SCENE_EXTEND_NEEDED` and stops — re-read this alongside `assembleEdl.ts`'s own independent extend-at-assembly-time implementation (M6) before deciding whether the FIT_CHECK-level flag should now be removed as superseded, left as a secondary signal, or actually wired to something — this is a real design call, not a mechanical one, so document the reasoning either way), neither `apps/worker` nor `apps/web` has a `vitest.config.ts` today (both run on vitest's bare defaults via `"test": "vitest run"` in `package.json`) — confirm this yourself before writing one.
- **Change:**
  - `credentialHealthCheck.ts`: `runHealthCheck(prisma, deps?)` — for each enabled `ProviderCredential`, builds the matching real provider via the existing dispatcher's own provider-construction helper (reuse `getImageProviders`/`getTTSProviders`/`getVideoProviders`'s internal construction logic rather than duplicating it — check whether a shared seam already exists or needs a small export added) and calls `checkContract` if the provider implements it, else a minimal real no-op "ping" (document exactly what counts as a ping per provider type, since not every provider interface currently exposes one) — updates `status`/`lastCheckedAt` on success, `status: "INVALID"` + `lastError` on a real failure. Scheduled every 10 minutes per §8.1 (document the exact mechanism chosen).
  - `ttsFitCheck.ts`: resolve the `ALLOW_SCENE_EXTEND` question per this task's own read of M6's `assembleEdl` — the likely correct resolution is that the FIT_CHECK-level flag becomes dead code now that M6 computes the real extend independent of it, in which case this task's job is to REMOVE the now-misleading `ALLOW_SCENE_EXTEND` read from `ttsFitCheck.ts` (not wire it to a new env var that would do nothing useful) and update `docs/STATUS.md`'s Known Gaps to reflect that the gap is actually CLOSED (by M6), not still open — but confirm this reading is correct before acting on it, since the alternative resolution (wiring a real env var that changes `ttsFitCheck.ts`'s own behavior) is also defensible if `assembleEdl`'s approach turns out NOT to fully supersede the FIT_CHECK-level decision.
  - `apps/worker/vitest.config.ts` and `apps/web/vitest.config.ts` (new, both): constrain each package's own test run to avoid cross-file-parallel collisions against the one shared dev Postgres (e.g. `test: { pool: "forks", poolOptions: { forks: { singleFork: true } } }`, or `test: { fileParallelism: false }` — pick whichever vitest's own current version documents as the supported knob for this, verify it by actually reading the installed vitest version's docs/types rather than guessing an API shape that might be stale). This intentionally trades some suite wall-clock time for correctness — a disclosed, deliberate choice, not an accidental slowdown. Verify the fix for real: run the FULL suite for both packages several times in a row (not once) with the new config and confirm zero failures across all runs, where before this same repeated-run check reliably reproduced a failure within 1-2 attempts.
- **Test / evidence:** `credentialHealthCheck.test.ts` — a live-DB test seeding a couple of credentials (including one with a fake provider forced to fail `checkContract`) and asserting `status`/`lastCheckedAt`/`lastError` update correctly after one run. The `ALLOW_SCENE_EXTEND` resolution is proven by whichever existing `ttsFitCheck.test.ts` case already covers the `"extend_scene"` branch, updated to match the new behavior. The real test-flake fix: proven by running EACH of `pnpm --filter @storyreel/worker test` and `pnpm --filter @storyreel/web test` (the real default command a developer/CI would run, not a special flag) at least 3 times in a row and confirming zero failures every time, reported explicitly in the decision brief (not just "ran once, passed").
- **Proof:** worker + web suites green, repeatably across multiple consecutive runs of the real default test command :: `pnpm --filter @storyreel/worker test && pnpm --filter @storyreel/web test`
- **Command:** `pnpm --filter @storyreel/worker test && pnpm --filter @storyreel/web test`
- **Owner:** rolepod-builder

- **Done when:** a credential health-check cron runs on a real schedule and correctly updates credential status from a real (fake-injected) failure; the `ALLOW_SCENE_EXTEND` question has a documented, deliberate resolution (removed-as-superseded or genuinely wired), not a silent no-op left in place; `pnpm --filter @storyreel/worker test` and `pnpm --filter @storyreel/web test` each pass with zero failures across at least 3 consecutive real runs (the default command, no special flags) — not just once, and not just under a manually-added flag a normal `pnpm test` invocation wouldn't use.

### Task 6: Load test script
- **Delivers:** A real, runnable script (`pnpm run loadtest:m8` or similar) that drives 10 concurrent projects through the full pipeline (story → characters → scenes → images → audio → clips → EDL assemble → export) under `MOCK_PROVIDERS=true`, against the real local worker + Postgres + Redis + MinIO stack, proving the system doesn't deadlock, crash, or silently drop a job under this load — §15's own stated bar.
- **Blocked by:** Task 1 (budget/rate-limit gates must not themselves block a legitimate load test run — the script needs to either run as several distinct users, or the gates' default limits need to comfortably exceed 10 concurrent projects for one test user; resolve this directly rather than disabling the gates for the test)
- **Files:**
  - `scripts/loadtest-m8.ts` (new)
  - `package.json` (root) — add the `loadtest:m8` script entry
- **Read first:** `scripts/` (whatever smoke-test script M1 already built — `pnpm run smoke:m1`, check its exact shape: does it spin up its own worker instance, or does it expect one already running? Mirror that same operating assumption rather than inventing a different one), Task 1/2's own rate-limit/budget defaults (to confirm 10 concurrent projects from one test setup doesn't trip them for the wrong reason).
- **Change:**
  - `loadtest-m8.ts`: creates 10 projects (as 10 distinct seeded test users, if Task 2's per-user concurrent-pipeline limit is lower than what one project's own pipeline needs — document this choice), drives each through the full pipeline via the same real HTTP routes a real user would hit (not calling processors directly), polls each project's state until every stage reaches a terminal status or a timeout, and reports a pass/fail summary (every project's pipeline completed within the timeout, no job stuck in `QUEUED`/`RUNNING` past a reasonable bound, no worker crash observed in its own log output).
- **Test / evidence:** this IS the test/evidence — a real run against the real local stack (documented in the receipt: how long it took, whether all 10 projects completed, any failures). Not itself unit-tested (it's an operational script), but its own exit code must be non-zero on any project that didn't complete, so it's usable as a real pass/fail gate, not just a log dump a human has to read.
- **Proof:** a real run completes with all 10 projects reaching a terminal state, reported in the decision brief :: `pnpm run loadtest:m8`
- **Command:** `pnpm run loadtest:m8`
- **Owner:** rolepod-builder

- **Done when:** a real run of `pnpm run loadtest:m8` against the local stack (worker running, Postgres/Redis/MinIO up) completes with all 10 projects reaching a terminal pipeline state, exits 0; the decision brief reports the actual run's timing and any surprises found (a real deadlock, an unexpectedly-tripped rate limit, a crashed worker) as findings, not assumed.

### Task 7: Burmese QA pass
- **Delivers:** A real audit of this codebase's Burmese-text handling against §14's own Burmese-specific edge cases (Zawgyi input, mixed Burmese/English VO, subtitle shaping, syllable counting) — re-running every existing Burmese-content test with additional real-world-shaped fixtures (not just the one or two strings each existing test already uses), finding and fixing any genuine bug this surfaces, and writing a short findings summary into `docs/STATUS.md` (what was checked, what was found, what's confirmed solid).
- **Blocked by:** none
- **Files:**
  - `packages/core/src/text/burmeseNormalize.test.ts` (extend with more real-world fixtures)
  - `packages/core/src/pipeline/fitStrategy.test.ts` / wherever `countBurmeseSyllables` is tested (extend similarly)
  - `packages/core/src/media/subtitleOverlay.test.ts` (extend with more Burmese fixture strings beyond the one already covered)
  - Any file where this audit finds and fixes a real bug (cannot be named in advance — this is an audit task, not a known-fix task; whatever it touches gets an "Also touched" line with the specific bug found)
  - `docs/STATUS.md` (the findings summary — a new subsection, not a rewrite of the whole file; the Lead will fold this into the milestone-close rewrite anyway, so keep this addition small and targeted)
- **Read first:** `packages/core/src/text/burmeseNormalize.ts` (M4), `packages/core/src/media/subtitleOverlay.ts` (M7), ARCHITECTURE.md §14's Burmese-specific checklist items (Zawgyi input, mixed Burmese/English VO lines, character drift — not Burmese-specific, skip).
- **Change:** No predetermined change — read the existing Burmese-handling code with fresh, adversarial eyes, construct additional real-world-shaped test fixtures (longer real sentences with mixed digits/dates/currency, a Zawgyi-encoded sample, a mixed Burmese/English sentence, more complex stacked-conjunct words beyond the one or two already tested), run them against the existing functions, and fix whatever genuine bug surfaces. If nothing new is found, that is itself a valid, reportable outcome — do not invent a fix for a non-bug just to have something to show.
- **Test / evidence:** every new fixture becomes a real, permanent test case (not a throwaway script) in the relevant existing test file; any fix gets its own clear before/after assertion.
- **Proof:** core suite green including every new fixture :: `pnpm --filter @storyreel/core test`
- **Command:** `pnpm --filter @storyreel/core test`
- **Owner:** rolepod-builder

- **Done when:** `pnpm --filter @storyreel/core test` is green including every new real-world Burmese fixture; the decision brief states plainly whether a real bug was found and fixed, or whether the existing handling held up under harder test cases — either is an acceptable, honestly-reported outcome.

## High-risk surfaces touched
- **Credential decryption / real external API construction** (Task 3's `OpenAIModerationProvider`, Task 5's health-check cron calling real provider adapters) → R4. The track-end review's R4 set (spec + standards + a dedicated security lens) applies to this track.
- **Rate limiting / budget enforcement** (Tasks 1-2) are security-adjacent (abuse/cost-control surfaces) but not credential/secret-handling surfaces themselves — R3, not R4, per this project's own high-risk-path definition (the override list names "auth, billing, payments, credits..." — budget caps and rate limits are closer to "credits" than to secret handling, so flagging R3 here but noting the security lens should still spot-check these two tasks' abuse-resistance as part of its R4 pass over the whole track, since a review round covers the whole diff, not just the R4-named files).

## Parallel layout
Sequential — one owner, matching M1-M7's layout; same single-dev-machine constraint. Tasks 1-5 and 7 have no inter-dependencies and could in principle run in parallel, but this plan keeps the established single-owner sequential layout; Task 6 is explicitly blocked by Task 1.

## Done criteria
All 7 tasks done; `pnpm --filter @storyreel/core test`, `pnpm --filter @storyreel/worker test`, `pnpm --filter @storyreel/web test` all green, repeatably (no intermittent failure); all three packages' lint/typecheck clean; `pnpm run loadtest:m8` passes against the real local stack; `docs/STATUS.md` updated for M8's actual built state — at this point all 8 milestones from ARCHITECTURE.md §15 are complete.

## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.

## Risks
- **`UsageLedger` has never been written to in this codebase's history** — Task 1's write-through is this plan's own first real exercise of that table; a schema field this plan assumed matches reality should be double-checked against `schema.prisma` directly before writing code (the task's own Read-first line says so), since no existing code path has ever proven the model's shape is actually correct in practice.
- **Task 3's moderation surface is new scope beyond this codebase's established "every real provider needs a full credential-pool row" convention** — a deliberate, disclosed simplification (env-var API key, no scheduler/fallback-ladder), since §12 doesn't call for moderation to share that machinery and a single-call safety check doesn't need a fallback ladder the way a paid generation call does.
- **Task 5's `ALLOW_SCENE_EXTEND` resolution is a real design call, not mechanical** — flagged explicitly in that task's own Change section as something the owner must actually reason about (re-reading both the FIT_CHECK-level flag and M6's assembleEdl-level implementation) rather than blindly wiring an env var.
- **Task 6's load test is the first time this codebase's full pipeline has been driven end-to-end under concurrent multi-project load** — a real deadlock, race, or resource-exhaustion bug could surface here that no single-project test ever would; this is the point of the task, not a risk to avoid, but it may uncover findings that need their own follow-up fix task if discovered too late in the task's own budget to fix immediately.

## Changes during build
- Plan base: `0e2c003`

- Unplanned Lead fix (`755b62c`), dispatched directly after Task 2 surfaced it: `Job.status` was never updated anywhere in this codebase after creation (always `"QUEUED"`), which would have made Task 2's `checkConcurrentPipelines` block real users forever after their first hit. Added `updateJobStatus` alongside `safeAppendJobEvent`, wired into all 8 worker processors at every RUNNING/SUCCEEDED/FAILED point plus 3 skip-return branches sharing the same bug class. worker 37/37 + web 174/174 green under `--pool=forks --poolOptions.forks.singleFork`, lint/tsc clean.

- Task 1 (`bfd78cb`): UsageLedger write-through + budget enforcement, worker 37/37 + web 166/166 real assertions green (verified clean under --pool=forks --poolOptions.forks.singleFork, confirming the suites' only flake source is test-file parallelism vs shared dev DB, not this diff), lint/tsc clean gate: soft · tests 25 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-07-m8-hardening/task-01.md

- Task 2 (`2caf090`): rate limiting per user, web 174/174 green under singleFork, tsc clean; found Job.status is never updated anywhere (always QUEUED) -- fixing before review gate: soft · tests 31 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-07-m8-hardening/task-02.md

- Task 3 (`e105e7f`): moderation pass, core 198/198 + worker 43/43 green (singleFork confirmed), lint clean gate: soft · tests 19 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-07-m8-hardening/task-03.md

- Task 4 (`4ecf77d`): structured observability (pino), worker 47/47 green, grep confirms zero console.error/log in processors, lint clean gate: soft · tests 7 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-07-m8-hardening/task-04.md

- Task 5 (`8f9d8f9`): health-check cron + ALLOW_SCENE_EXTEND resolution + real test-flake fix, both suites 100% green across 3 Lead-independent default runs each gate: soft · tests 15 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-07-m8-hardening/task-05.md

- Task 6 (`f65f39f`): load test script + 3 real bugs found+fixed (story/generate missing type field, MockImage/VideoProvider undecodable fixtures); Lead re-ran for real: 10/10 projects PASS, 6.6s, all background processes confirmed stopped gate: soft · tests 5 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-07-m8-hardening/task-06.md

- Task 7 (`adff379`): Burmese QA pass, real stacked-conjunct syllable-overcount bug found+fixed, core 206/206 green, lint clean gate: soft · tests 13 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-07-m8-hardening/task-07.md

## Final branch review

Track-end review (one sequential track, 7 tasks + 2 unplanned Lead fixes, R4-holding — Task 3's `OpenAIModerationProvider`, Task 5's health-check cron): diff `0e2c003...c7d44d5` (59 files, 3117 insertions), hash `6b196dc4807a59f74e96e55827a99f2a94bf1c4a`.

Round 1 — `rolepod-reviewer` × 3 (Lite mode's R4 set: spec + standards + security, checklist depth):
- spec: APPROVED-WITH-NITS — 0 blocker / 0 major / 1 minor (a stale `docs/STATUS.md` line, closed by this milestone's own rewrite below). Report: `.rolepod/evidence/review/m8-hardening-task7-spec.md`.
- standards: APPROVED-WITH-NITS — 0 blocker / 3 major / 2 minor. MAJORs: two ad hoc `console.error` call sites outside Task 4's own grep-scoped migration (`updateJobStatus`, the health-check cron); `render.ts`/`zip.ts` dropping `errorCode` on failure, unlike the other 6 processors; `logger.test.ts`'s redact test exercising a throwaway instance instead of the real exported `logger`. Report: `.rolepod/evidence/review/m8-hardening-task7-standards.md`.
- security: APPROVED-WITH-NITS — 0 blocker / 1 major / 1 minor. The two named R4 surfaces (moderation adapter, health-check cron) were clean on every checklist item. MAJOR: the pre-existing `scenes/[sid]/{image,clip,audio}/retry` routes created a real paid Job with no `checkBudget`/`checkConcurrentPipelines` gate at all — a genuine abuse-resistance gap this milestone's own spot-check instruction surfaced, since a retry is exactly as much a job-creation route as the four Task 1/2 explicitly gated. Report: `.rolepod/evidence/review/m8-hardening-task7-security.md`.

Fix round: `ce3d3c1` — all three retry routes now gate on budget then concurrent-pipelines, identical to the four already-gated routes; `updateJobStatus` and the health-check cron now log via the structured logger; `render.ts`/`zip.ts` now compute and persist `errorCode` on failure (which also surfaced and fixed a real unhandled-promise-rejection bug in `zip.ts`'s archive-destroy path); `logger.ts` gained a `createLogger(stream?)` factory so its own redact test exercises the real configuration. worker 51/51 + web 180/180 green, lint/tsc clean.

Round 2 re-check — fresh `rolepod-reviewer`, delta only: APPROVED, all 4 MAJORs ADDRESSED, 0 open, no new break (including a careful trace of the subtle `zip.ts` promise fix). Report: `.rolepod/evidence/review/m8-hardening-task7-r2.md`.

**Ruling:** every self-disclosed MINOR (mockVideoProvider's landscape-only fixture sizing; the small `usedProviderId` capture duplicated across 3 processors; the check-then-act race in `budget.ts`/`rateLimit.ts`; the stale STATUS.md line) — parked as Follow-ups below, real-but-non-blocking. Track closed: 0 BLOCKER / 0 MAJOR open. **This closes M8, the final milestone — all 8 milestones from ARCHITECTURE.md §15 are now complete.**

## Follow-ups
- `mockVideoProvider.ts`'s fixture always sizes to `landscape` regardless of the requested layout (test-fixture-only, no production effect).
- A small 3-line `usedProviderId` capture pattern is duplicated across `characterImage.ts`/`sceneImage.ts`/`videoClip.ts` to recover a provider id for `recordUsage` — `runWithProviders` itself returning the winning provider's id directly would remove it.
- `checkBudget`/`checkConcurrentPipelines` are check-then-act with no transactional lock — a narrow timing race could allow a brief overshoot of a stated cap/limit under concurrent requests from the same user.
- Whether `export/route.ts`'s MP4/ZIP job creation needs the same budget/rate-limit gate was raised but not resolved (archiving/rendering already-paid assets, arguably no new provider spend) — an open product question, not a confirmed finding.
- `streamToBuffer`/`fetchAssetBytes` centralization (carried from M7) still doesn't cover `sceneImage.ts`/`characterImage.ts`.
- Real email notification (carried from M7) — still SSE/JobEvent only.
- A real golden-image CI check for Burmese subtitle shaping (carried from M7) — no CI harness exists yet to host one.
- Real libass-based subtitle burning, frame interpolation/upscaling, real `xfade` transitions (carried from M7).
- A full repo-wide centralization of `streamToBuffer`/`fetchAssetBytes` (carried from M7 — `sceneImage.ts`/`characterImage.ts` still have their own copies; Task 1 of this plan touches both files anyway for the `UsageLedger` write-through, so the owner should fold this cleanup in opportunistically if the diff is already touching those exact functions, but it is not this plan's own named goal).
- Everything else M1-M7's own STATUS.md Known Gaps already list that this plan doesn't explicitly claim to close (e.g. no relational `Setting` model, dev-stub auth, no Prisma migration history, admin credentials UI still read-only, SSE no reconnect replay) — out of scope for the stated M8 bullet list, not silently forgotten.
