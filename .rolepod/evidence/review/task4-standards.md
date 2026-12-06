# M1 Task 4 — BullMQ Worker Skeleton Review (standards lens)

## Scope
Diff file `/Users/arkar/Documents/StoryReel/.rolepod/evidence/review/m1-task4.diff`, read in full (all hunks, all 8 new/changed files):
- `apps/worker/package.json` — read
- `apps/worker/src/index.ts` — read
- `apps/worker/src/lib/jobEvents.ts` — read
- `apps/worker/src/lib/redisPubSub.ts` — read
- `apps/worker/src/processors/mockStoryPlan.ts` — read
- `apps/worker/src/processors/mockStoryPlan.test.ts` — read
- `apps/worker/src/queues.ts` — read
- `apps/worker/tsconfig.json` — read
- `packages/core/src/types/index.ts` — read

**Snapshot H1 (immutable):** `58f9680bb048b3e90f1fdbc619aedd4107e6f9da`

## Read
Traced: startup (`startWorkers`) → per-queue `Worker` wiring → `story` processor path (`mockStoryPlan.ts`) → `appendJobEvent`/`RedisPublisher` → SIGTERM → `shutdown()`. Traced the one integration test end to end against the processor and connection helpers.

## Risk surfaces touched
Process lifecycle (SIGTERM), Redis connection management, Postgres writes from a queue processor, pub/sub channel contract consumed later by apps/web (Task 5).

## Findings

- `apps/worker/src/index.ts:50,73-77` — MAJOR — standards — `startWorkers` creates `publisher = new RedisPublisher(connection.duplicate())`, a second IORedis connection, but `shutdown()` only closes `workers` and disconnects the original `connection`; the duplicated publisher connection is never tracked or disconnected — impact: SIGTERM leaves an open Redis socket (resource leak, and in containers can keep the event loop alive past `process.exit`, masked only because `process.exit(0)` is called explicitly) — fix direction: have `startWorkers` return the publisher's connection (or the publisher itself) and have `shutdown` close/disconnect it too.
- `apps/worker/src/index.ts:73-77` — MAJOR — standards — `shutdown()` has no timeout around `Promise.all(workers.close())`; BullMQ's `Worker.close()` waits for the in-flight job (and lock renewal) to finish, so a stuck/long-running job processor makes SIGTERM hang indefinitely instead of a bounded graceful shutdown — impact: the task brief's own "could it hang" question is answered yes — fix direction: race `close()` against a deadline (e.g. `Promise.race` with a timer that calls `close(true)` / force-closes and logs).
- `apps/worker/src/processors/mockStoryPlan.ts:356,374-384` — MAJOR — standards/spec (cross-domain, flagging both; routes to whichever gate the Lead assigns) — the `RUNNING` `appendJobEvent` call and the catch-block's `FAILED` `appendJobEvent` call are unguarded: (a) if `prisma.jobEvent.create` throws on the initial `RUNNING` write, the exception propagates unhandled out of the processor with no `FAILED` event or published status at all; (b) if `prisma.jobEvent.create` throws inside the `catch` block (handling a `ProviderError`), that new exception replaces/masks the original `ProviderError`, so BullMQ's failed-job reason no longer reflects the real cause — impact: operators lose the original failure signal exactly in the DB-down case the brief asks about — fix direction: wrap the DB write in its own try/catch that logs-and-swallows (or retries) without losing the original thrown error, and decide explicitly what happens to the job status if `JobEvent` writes are unavailable.
- `apps/worker/src/processors/mockStoryPlan.ts:374-384` — MINOR — standards — only `ProviderError` gets a `FAILED` JobEvent + publish; any other thrown error (e.g., a Zod parse failure on `job.data`, a Prisma constraint error) still rethrows but silently skips the FAILED event/publish — inconsistent with the stated contract in the file's own doc comment ("FAILED JobEvent on a thrown ProviderError" implies other errors are out of scope, but that's an undocumented design choice) — fix direction: either broaden the catch to emit FAILED for any error, or state explicitly in the comment why only ProviderError is special-cased.
- Queue retry/backoff — MINOR — standards — no job is added anywhere in this diff (`queue.add` in the test, `startWorkers`' per-queue construction) with explicit `attempts`/`backoff`; BullMQ's default of 1 attempt means a thrown error from `appendJobEvent` will not retry infinitely today, but there's no written default job options anywhere in `queues.ts`, so the "infinite retry" risk is one config change away from being silently introduced — worth a one-line comment or a shared default in `createQueues`.
- `apps/worker/src/queues.ts` (whole file) + `apps/worker/src/lib/redisPubSub.ts` (whole file) — MAJOR — standards (shotgun-surgery risk / reuse) — `QUEUE_NAMES`, `createConnection`, `createQueues`, and `projectEventsChannel` all live under `apps/worker/src`, and `apps/worker/package.json` has no `exports` map (only `"main": "./src/index.ts"`, which doesn't even point at `queues.ts`). The `redisPubSub.ts` doc comment itself says "apps/web (Task 5) subscribes to this exact channel name... keep both sides in sync if this ever changes" — but there's no package boundary making that safe: apps/web cannot cleanly `import` from `@storyreel/worker` (a service app, not a library) without a deep relative path into another app's `src`, so Task 5 is set up to copy-paste `projectEventsChannel`, `QUEUE_NAMES`, and `createConnection` instead of sharing them — impact: the two copies will drift, which is exactly the failure mode the comment warns against — fix direction: move `queues.ts` and `redisPubSub.ts` (or at least `QUEUE_NAMES`/`projectEventsChannel`) into `packages/core` or a new `packages/queue`, alongside the provider re-exports already added in this diff's `packages/core/src/types/index.ts` hunk.
- `apps/worker/src/processors/mockStoryPlan.test.ts:239-276` — MAJOR — standards (test quality) — the only test covers the success path (`SUCCEEDED`); there is no test exercising the `ProviderError`/`FAILED` branch, and no test (unit or otherwise) for `shutdown()` or the SIGTERM handler at all — given the brief specifically asks about shutdown and error-handling behavior, neither is under test — fix direction: add a unit test that injects a throwing `llm`/`prisma` stub to cover the FAILED branch, and a unit test for `shutdown()` using fake `Worker`/`connection` doubles (it's exported-able if `shutdown` is exported, which it currently is not — see next finding).
- `apps/worker/src/index.ts:73` — MINOR — standards — `shutdown` is not exported, so it cannot be unit-tested or reused without exercising the whole SIGTERM path — fix direction: export it (and the `isEntryPoint` guard already isolates the auto-run block, so exporting `shutdown` costs nothing).
- `apps/worker/src/processors/mockStoryPlan.test.ts:239-276` — MINOR — standards (test quality) — the per-test `subscriber` Redis connection (`connection.duplicate()` at line 243) is only closed at the end of the `it` block (lines 274-275); if an assertion earlier in the same test throws, `subscriber` is never unsubscribed/quit and leaks for the rest of the suite run — fix direction: move the subscriber teardown into a `try/finally` or track it for `afterAll` cleanup.

## Questions
- `apps/worker/src/queues.ts:421` — is `createQueues` (unused by `index.ts`, only referenced from the test's `new Queue(...)` calls directly) dead code for this milestone, or reserved for Task 5/6 wiring? If reserved, worth a comment; if not, it's speculative generality with no current caller.

## Follow-ups
None — all findings are on paths this diff introduces.

## Tests reviewed
One integration test (`mockStoryPlan.test.ts`), run against live Postgres+Redis per the task's Command. Assertions are concrete (exact JobEvent message sequence, exact published payload) and the mock boundary (`MockLLMProvider`) is used correctly via dependency injection (`processMockStoryPlan(payload, { prisma, llm, publisher })`), which is good for determinism. Coverage gap: only the happy path is exercised; no failure-path or shutdown-path test exists (see findings above). No concurrency coverage (single job, single worker) — acceptable for a skeleton task, but note for Task 5/6 reviewers.

## Recommendation
REJECTED — two MAJOR findings land squarely in what this diff's own task brief asked to check (the publisher-connection leak and unbounded shutdown under `apps/worker/src/index.ts:50,73-77`), plus a MAJOR test gap (no FAILED-path or shutdown test) and a MAJOR reuse/duplication risk for apps/web (Task 5) baked into this diff's file layout and lack of `exports`.
