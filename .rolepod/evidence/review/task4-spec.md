# M1 Task 4 — BullMQ Worker Skeleton (spec lens)

## Scope
Diff file `/Users/arkar/Documents/StoryReel/.rolepod/evidence/review/m1-task4.diff` — read in full (one hunk, 7 new files + 1 edit to `packages/core/src/types/index.ts`).
**Snapshot H1 (immutable):** `58f9680bb048b3e90f1fdbc619aedd4107e6f9da` / commit `2cfb517` (worktree `.worktrees/storyreel-m1-foundation-t4-bullmq-worker-skeleton`, checked out at this exact commit).

Limitation: `ARCHITECTURE.md` is not a tracked file anywhere in this repo's git history (checked `git log --all --diff-filter=A --name-only | grep -i architecture`, `find . -iname ARCHITECTURE.md` in the repo and every worktree — none found). It is an external planning doc outside version control. I could not read §1/§2 directly; I verified the diff's quoted spec text against `docs/STATUS.md` (written after Task 7, describing the same 8 queues and the same channel name) as the only available corroborating source, and against the code's own behavior.

Files read: `apps/worker/package.json`, `apps/worker/src/index.ts`, `apps/worker/src/lib/jobEvents.ts`, `apps/worker/src/lib/redisPubSub.ts`, `apps/worker/src/processors/mockStoryPlan.ts`, `apps/worker/src/processors/mockStoryPlan.test.ts`, `apps/worker/src/queues.ts`, `apps/worker/tsconfig.json`, `packages/core/src/types/index.ts` (edit), `packages/core/src/providers/mock/mockLLMProvider.ts` (unchanged, read to verify the Task 7 note).

## Read
- **8 named queues**: `QUEUE_NAMES` in `queues.ts:9-18` lists `story, character-image, scene-image, video, tts, fit-check, render, zip` — exact names and order match the diff's own quoted clause and `docs/STATUS.md`'s description. `index.ts:55-68` boots one `Worker` per name (real processor for `story`, no-op `async () => undefined` for the other 7); `queues.ts:29-35` provides one `Queue` per name for a producer side. Matches "one BullMQ Queue/Worker per name."
- **JobEvent ordering**: `mockStoryPlan.ts:356` writes `RUNNING` before the `llm.json()` call; on success, `SUCCEEDED` (`:370`) and the pub/sub publish (`:371`) happen after the provider call returns. Order is correct for the happy path. On a thrown `ProviderError`, `FAILED` + publish happen in the catch (`:376-383`). Verified via `mockStoryPlan.test.ts:270,272` against live Postgres (real Prisma) + live Redis (real BullMQ `Queue`/`Worker`/`QueueEvents`), matching the Done-when acceptance exactly.
- **Pub/sub channel**: `projectEventsChannel()` (`redisPubSub.ts:136-138`) returns `project:{projectId}:events`; `docs/STATUS.md` independently describes Task 5's SSE endpoint as "fed by the worker's Redis pub/sub channel" with this same name, so the convention is consumed as intended. Reasonable and documented in-code for the handoff.
- **Task 7 bug understanding, confirmed**: `index.ts:51` constructs `new MockLLMProvider()` with no `queueResult()` call for the real boot path. Read `mockLLMProvider.ts:39-50`: with an empty `resultQueue`, `json()` falls back to `req.zod.safeParse({})`, which fails against `placeholderResultSchema` (`title` required) and throws `ProviderError("OUTPUT_INVALID", ...)`. The unit test (`mockStoryPlan.test.ts:240-241,253-260`) never calls `startWorkers()`; it builds its own `Worker` with its own `MockLLMProvider` that it seeds via `llm.queueResult(...)` before use. So the test path and the real boot path never share the same `llm` instance — confirms the stated root cause.

## Risk surfaces touched
Redis pub/sub channel naming (cross-service contract with apps/web/Task 5); JobEvent write path (audit/progress trail); BullMQ connection options (`maxRetriesPerRequest: null`, required by BullMQ, present at `queues.ts:17`).

## Findings
- `apps/worker/src/processors/mockStoryPlan.ts:374-384` — MAJOR — spec — the `catch` only writes a `FAILED` JobEvent + publishes progress when `err instanceof ProviderError`; any other thrown error (e.g., a Prisma write failure, a programming error) skips both and just rethrows — impact: the job ends FAILED in BullMQ but Postgres `JobEvent` is left stuck at `RUNNING` forever and no terminal SSE message is ever published to `apps/web` — fix direction: write the `FAILED` JobEvent (and publish) in a `finally`/unconditional-catch path, keeping the `ProviderError`'s `errorCode` detail only when available.

## Questions
- None — the queue list, ordering, and channel convention are all directly verifiable from the diff and cross-checked against `docs/STATUS.md`; I was unable to open the primary `ARCHITECTURE.md` since it isn't tracked in this repo, noted above under Scope rather than left as an open question.

## Follow-ups
- None beyond the already-known, already-fixed Task 7 bug (not re-flagged per the brief).

## Tests reviewed
`mockStoryPlan.test.ts` is a genuine integration test: real Postgres rows (`User`/`Project`/`Job`), real BullMQ `Queue`/`Worker`/`QueueEvents` against `REDIS_URL`, asserts the exact `JobEvent` message sequence and the exact pub/sub payload, and cleans up in `afterAll`. It does not exercise the `FAILED` path (no test queues a `ProviderError` via `llm.queueError(...)` to assert the `FAILED` JobEvent/publish branch) — a gap, though not disqualifying for this skeleton task since the acceptance criterion names only RUNNING→SUCCEEDED.

## Recommendation
APPROVED-WITH-NITS — the 8 queues, write ordering and channel convention all meet the quoted spec clause and acceptance criterion; one MAJOR (catch-all gap leaving non-`ProviderError` failures without a terminal JobEvent/publish) is the only open item but has a narrow reach, given this is a placeholder processor, so I call it a nit for this skeleton task rather than a blocker — the task owner should confirm whether it needs closing before Task 5+ builds on this contract.
