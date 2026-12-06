# M1 Task 4 — fix-worker Round-2 Re-check (standards + spec)

## Scope
Delta diff `/Users/arkar/Documents/StoryReel/.rolepod/evidence/review/fix-worker-delta.diff` (H1→H2 fix delta, 3 files) — read in full: `apps/worker/src/index.ts`, `apps/worker/src/processors/mockStoryPlan.test.ts`, `apps/worker/src/processors/mockStoryPlan.ts`. Cross-checked against `task4-standards.md`, `task4-spec.md` (H1 reports) and the author's own `fix-worker.md` receipt. Verified `MockLLMProvider.queueError` exists and is a genuine fault-injection API (`packages/core/src/providers/mock/mockLLMProvider.ts:23`).

## Read
Walked each H1 MAJOR/MINOR finding against the delta's hunks (`index.ts:16-77`, `mockStoryPlan.ts:217-296`, `mockStoryPlan.test.ts:102-200`).

## Findings — per-finding verdict

1. **Publisher connection leak** (standards MAJOR) — **ADDRESSED** — `apps/worker/src/index.ts:18-26,57-77`. `WorkerHandle` carries `publisherConnection`; `shutdown` calls `publisherConnection.disconnect()` at line 77.

2. **Unbounded shutdown** (standards MAJOR) — **ADDRESSED** — `apps/worker/src/index.ts:57-73`. `Promise.race` against a 10s `SHUTDOWN_TIMEOUT_MS` timer (`.unref()`'d, so it does not itself hang the process), force-close via `w.close(true)` on timeout.
   - **New issue (MINOR, in-delta)**: on the timeout branch, `closeAll` (the original, un-forced `Promise.all(...).close())`) is left running unawaited in the background after the race resolves. If it later rejects (e.g., a worker's `close()` throws after the timeout already fired), that rejection is unhandled — Node will emit an `unhandledRejection` warning (and can crash the process on strict Node configs with `--unhandled-rejections=strict`). Fix direction: attach a `.catch(() => {})` to `closeAll` to neutralize it once the race has already moved on.

3. **Error-handling gaps around JobEvent writes / masking original error** (standards MAJOR, spec MAJOR) — **ADDRESSED** — `apps/worker/src/processors/mockStoryPlan.ts:223-232` (`safeAppendJobEvent`, logs-and-swallows via `console.error`, never rethrows), applied to all three call sites (lines 252, 267, 281-286). The FAILED-publish call is independently wrapped (lines 288-292) so a publish failure also can't mask the original error. The original `err` is unconditionally rethrown at line 294 — confirmed no path replaces it with a write/publish failure.

4. **Only ProviderError gets a FAILED event** (standards MINOR / spec MAJOR) — **ADDRESSED** — `apps/worker/src/processors/mockStoryPlan.ts:279-292`. Catch block now runs for any thrown error; `errorCode` falls back to the literal `"UNKNOWN"` when `err` is not a `ProviderError`; FAILED JobEvent and FAILED publish both run unconditionally before rethrow. This also closes the spec-lens MAJOR (JobEvent no longer stuck at RUNNING forever on a non-`ProviderError` failure, and a terminal SSE message is now always published).

5. **No FAILED-path test** (standards MAJOR) — **PARTIALLY ADDRESSED** — `apps/worker/src/processors/mockStoryPlan.test.ts:141-199`. Read closely:
   - It does genuinely inject a failure: `llm.queueError("OUTPUT_INVALID", "mock provider failure")` on a real `MockLLMProvider`, not a stub that always throws regardless of code path — confirmed `queueError` is a real one-shot fault-injection method on the shared mock provider, not test-only scaffolding.
   - It builds a dedicated `failJobId` job/row, its own worker, and asserts `job.waitUntilFinished(...).rejects.toThrow()` (job actually fails in BullMQ, not just an in-process exception).
   - It asserts the exact JobEvent sequence `["RUNNING", "FAILED"]` from Postgres and the exact published pub/sub payload `{projectId, type: "STORY_PLAN", status: "FAILED"}` — concrete, not superficial.
   - Cleans up its own rows in `finally` (lines 193-198), and the first test's worker-close was moved into a `try/finally` too (line 137) to avoid a cross-test race on the shared `"story"` queue — correct reasoning, verified against the diff.
   - Gap acknowledged by the author and still open: **no shutdown()/SIGTERM test exists.** The original H1 finding named both the FAILED-path gap and the shutdown-test gap in one MAJOR; only the FAILED-path half is closed. This is a reasonable partial close for a skeleton task (shutdown's current test harness is live-integration style, and a `shutdown()` test needs fake `Worker`/connection doubles not yet present), but it should be named explicitly, not absorbed into "FIXED."

6. **shutdown not exported** (standards MINOR) — **ADDRESSED** — `apps/worker/src/index.ts:57` (`export async function shutdown(...)`).

## Pushback re-check

- **Queue/channel package-boundary gap** (`queues.ts`/`redisPubSub.ts` living under `apps/worker/src` with no `exports` map, so apps/web/Task 5 can't cleanly import `projectEventsChannel`/`QUEUE_NAMES`) — **HELD**. This is an architectural/reuse concern (shotgun-surgery risk for a *future* consumer), not a correctness bug in the current diff; it requires a cross-package move touching both `apps/worker` and (eventually) `apps/web`, which is out of this fix's allowed scope (`apps/worker` only, 3 named files). Reasonable to leave for a dedicated follow-up task rather than force into this fix-verify round. Not re-opening it would need action before Task 5 starts importing from the worker app; flag it to the Lead as a tracked follow-up, not a gate on this round.

## New bugs introduced by the delta
- One MINOR (see finding 2 above): unawaited `closeAll` promise on the shutdown timeout path can produce an unhandled rejection. No BLOCKER or other MAJOR new breaks found.

## Tests reviewed
Two integration tests now, both against live Postgres + Redis. The new FAILED-path test is a genuine, non-superficial fault-injection test (real `queueError`, real BullMQ failure, exact JobEvent/pub-sub assertions, proper cleanup). Shutdown/SIGTERM path remains untested — a residual gap, not a fabricated "fixed" claim (the author's own receipt discloses this honestly).

## Recommendation
APPROVED-WITH-NITS — all four MAJOR/MINOR findings naming the publisher leak, unbounded shutdown, error-masking, and ProviderError-only handling are closed with verifiable fixes; the FAILED-path test gap is closed with a real test. Remaining open items are MINOR/nits: (a) the newly-introduced unawaited-promise edge case in `shutdown`'s timeout branch, (b) the still-missing shutdown/SIGTERM test (explicitly disclosed, not hidden), and (c) the package-boundary pushback held as a legitimate follow-up rather than a blocking gap.
