# Task 2: Rate limiting per user
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m8-hardening.md · Spec: docs/spec/ARCHITECTURE.md §5 (data model — `UsageLedger`, `ProviderCredential.dailyLimit`/`usedToday`, `Project.budgetCapUsd`), §8.1 (credential scheduler — health checks), §12 (security, safety & compliance — moderation, rate limiting, secrets), §13 (cost & time estimate — the `pricing`/`estimate` formula this plan's budget check reuses), §14 (edge cases — "All credentials exhausted", "Budget cap reached mid-run", "Duplicate clicks → idempotency keys" already done), §15 (M8 scope). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M7 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
Per-user rate limits per §12 ("projects/day, concurrent pipelines") — a Redis-backed sliding-window/fixed-window counter (reusing the existing Redis connection this codebase already depends on for BullMQ, not a new infra dependency) gating `POST /api/projects` (projects/day) and every job-creation route from Task 1 (concurrent pipelines — count of `Job` rows in `QUEUED`/`RUNNING` status for that user's projects).
## Tier
R4 (high-risk)
Workflow mode: lite (global)
## Blocked by
none (independent of Task 1; both gate the same routes but check different things — order the two checks so budget is checked first, rate limit second, or vice versa, your call, document it)
## Read first
`apps/worker/src/queues.ts`'s `createConnection()` (the existing Redis connection factory to reuse, not a new client), `packages/core/src/pipeline/credentialScheduler.ts` (an existing Redis-backed counter/lease pattern in this codebase to mirror the general shape of, even though this task's actual counters are simpler).
## Files allowed
- apps/web/src/lib/rateLimit.ts
- rateLimit.test.ts
- apps/web/src/app/api/projects/route.ts
- apps/web/src/app/api/projects/[id]/characters/generate/route.ts
- scenes/generate/route.ts
- scenes/run/route.ts
- story/generate/route.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m8-hardening/task-02.md (base checkout only)
## Change
- `rateLimit.ts`: `checkProjectsPerDay(redis, userId, limit = 10): Promise<boolean>` (a Redis key per user per UTC day, `INCR`+`EXPIRE`, same "store in UTC" discipline §14 names); `checkConcurrentPipelines(prisma, userId, limit = 3): Promise<boolean>` (a live `COUNT` of `Job` rows in `QUEUED`/`RUNNING` status joined through the user's own projects — a real DB query, not a Redis counter, since job status already lives in Postgres and a Redis-mirrored count would risk drifting from it).
- `projects/route.ts` (`POST`): gate with `checkProjectsPerDay` before creating a project; 429 `RATE_LIMITED` if exceeded.
- Each of the four job-creation routes: gate with `checkConcurrentPipelines` before creating a job; 429 `RATE_LIMITED` if exceeded.
## Test / evidence
`rateLimit.test.ts` — a live-Redis test proving `checkProjectsPerDay` allows up to the limit then blocks, and resets on a new UTC day (fake the day boundary via an injected clock, not a real 24h wait); a live-DB test proving `checkConcurrentPipelines` counts only `QUEUED`/`RUNNING` jobs (not `SUCCEEDED`/`FAILED`) and blocks at the limit. Each gated route gets a 429 test and a non-regression "still works under the limit" test.
## Command
`pnpm --filter @storyreel/web test`
## Proof
web suite green
`pnpm --filter @storyreel/web test`
## Done when
a user creating more than the daily project limit gets a clear 429, not a silently-accepted project; a user with too many concurrent in-flight pipelines gets a clear 429 on a new job-creation attempt, not a job that queues forever behind the others.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m8-hardening/task-02.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m8-hardening-task2-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m8-hardening/task-02.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m8-hardening-t2
