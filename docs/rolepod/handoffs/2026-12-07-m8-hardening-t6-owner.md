# Task 6: Load test script
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m8-hardening.md · Spec: docs/spec/ARCHITECTURE.md §5 (data model — `UsageLedger`, `ProviderCredential.dailyLimit`/`usedToday`, `Project.budgetCapUsd`), §8.1 (credential scheduler — health checks), §12 (security, safety & compliance — moderation, rate limiting, secrets), §13 (cost & time estimate — the `pricing`/`estimate` formula this plan's budget check reuses), §14 (edge cases — "All credentials exhausted", "Budget cap reached mid-run", "Duplicate clicks → idempotency keys" already done), §15 (M8 scope). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M7 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
A real, runnable script (`pnpm run loadtest:m8` or similar) that drives 10 concurrent projects through the full pipeline (story → characters → scenes → images → audio → clips → EDL assemble → export) under `MOCK_PROVIDERS=true`, against the real local worker + Postgres + Redis + MinIO stack, proving the system doesn't deadlock, crash, or silently drop a job under this load — §15's own stated bar.
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
Task 1 (budget/rate-limit gates must not themselves block a legitimate load test run — the script needs to either run as several distinct users, or the gates' default limits need to comfortably exceed 10 concurrent projects for one test user; resolve this directly rather than disabling the gates for the test)
## Read first
`scripts/` (whatever smoke-test script M1 already built — `pnpm run smoke:m1`, check its exact shape: does it spin up its own worker instance, or does it expect one already running? Mirror that same operating assumption rather than inventing a different one), Task 1/2's own rate-limit/budget defaults (to confirm 10 concurrent projects from one test setup doesn't trip them for the wrong reason).
Handoff of Task 1 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m8-hardening/task-01.md):
- `recordUsage(prisma, params)` (`apps/worker/src/lib/usageLedger.ts`) — call after any new paid-asset write with `{ projectId, credentialId, provider, unitType, units: 1, costUsd }`; `costUsd: null` safely persists as `0`.
- `checkBudget(prisma, projectId)` (`apps/web/src/lib/budget.ts`) — returns `{ withinBudget, spentUsd, capUsd }`; `capUsd: null` always `withinBudget: true`; otherwise strictly-under.
- `parseProviderId(id)` splits `"<provider>:<credentialRowId>"`; a bare id (no `:`) has no backing `ProviderCredential` row.
## Files allowed
- scripts/loadtest-m8.ts
- package.json
- loadtest:m8
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m8-hardening/task-06.md (base checkout only)
## Change
- `loadtest-m8.ts`: creates 10 projects (as 10 distinct seeded test users, if Task 2's per-user concurrent-pipeline limit is lower than what one project's own pipeline needs — document this choice), drives each through the full pipeline via the same real HTTP routes a real user would hit (not calling processors directly), polls each project's state until every stage reaches a terminal status or a timeout, and reports a pass/fail summary (every project's pipeline completed within the timeout, no job stuck in `QUEUED`/`RUNNING` past a reasonable bound, no worker crash observed in its own log output).
## Test / evidence
this IS the test/evidence — a real run against the real local stack (documented in the receipt: how long it took, whether all 10 projects completed, any failures). Not itself unit-tested (it's an operational script), but its own exit code must be non-zero on any project that didn't complete, so it's usable as a real pass/fail gate, not just a log dump a human has to read.
## Command
`pnpm run loadtest:m8`
## Proof
a real run completes with all 10 projects reaching a terminal state, reported in the decision brief
`pnpm run loadtest:m8`
## Done when
a real run of `pnpm run loadtest:m8` against the local stack (worker running, Postgres/Redis/MinIO up) completes with all 10 projects reaching a terminal pipeline state, exits 0; the decision brief reports the actual run's timing and any surprises found (a real deadlock, an unexpectedly-tripped rate limit, a crashed worker) as findings, not assumed.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m8-hardening/task-06.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m8-hardening-task6-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m8-hardening/task-06.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m8-hardening-t6
