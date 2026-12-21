# Task 1: UsageLedger write-through + budget cap enforcement
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m8-hardening.md · Spec: docs/spec/ARCHITECTURE.md §5 (data model — `UsageLedger`, `ProviderCredential.dailyLimit`/`usedToday`, `Project.budgetCapUsd`), §8.1 (credential scheduler — health checks), §12 (security, safety & compliance — moderation, rate limiting, secrets), §13 (cost & time estimate — the `pricing`/`estimate` formula this plan's budget check reuses), §14 (edge cases — "All credentials exhausted", "Budget cap reached mid-run", "Duplicate clicks → idempotency keys" already done), §15 (M8 scope). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M7 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
Every processor that sets `Asset.costUsd` also writes a matching `UsageLedger` row (closing a real, previously-undiscovered gap — this table has never been written to); a `checkBudget(prisma, projectId): Promise<{ withinBudget: boolean; spentUsd: number; capUsd: number | null }>` helper summing `UsageLedger.costUsd` for a project against `Project.budgetCapUsd`; every job-creation route (`characters:generate`, `scenes:generate`, `scenes:run`, `story:generate`) checks it first and 402s with `{error:"BUDGET_EXCEEDED", spentUsd, capUsd}` instead of enqueueing a job once the cap is hit (a `Project.budgetCapUsd: null` project has no cap, same "optional field, no constraint when unset" convention this codebase already uses elsewhere).
## Tier
R4 (high-risk)
Workflow mode: lite (global)
## Blocked by
none
## Read first
`packages/db/prisma/schema.prisma`'s `UsageLedger` model (exact field names), ARCHITECTURE.md §13's cost table (for `unitType`/typical `units` values per provider — "image output ≈ 1,120 tokens", a video clip counted as one unit, etc. — a reasonable, documented mapping, not an exact billing reconciliation), `apps/web/src/app/api/projects/[id]/scenes/run/route.ts` (the existing pre-job-creation-gate pattern — e.g. this milestone's own M5 "require an EDL first, 400 otherwise" precedent from `export/route.ts` is the same shape applied to a different gate).
## Files allowed
- apps/worker/src/lib/usageLedger.ts
- recordUsage(prisma, {projectId, credentialId, provider, unitType, units, costUsd})
- usageLedger.test.ts
- apps/worker/src/processors/characterImage.ts
- sceneImage.ts
- videoClip.ts
- apps/web/src/lib/budget.ts
- checkBudget(prisma, projectId)
- budget.test.ts
- apps/web/src/app/api/projects/[id]/characters/generate/route.ts
- apps/web/src/app/api/projects/[id]/scenes/generate/route.ts
- apps/web/src/app/api/projects/[id]/scenes/run/route.ts
- apps/web/src/app/api/projects/[id]/story/generate/route.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m8-hardening/task-01.md (base checkout only)
## Change
- `usageLedger.ts`: `recordUsage(prisma, {projectId, credentialId, provider, unitType, units, costUsd})` → `prisma.usageLedger.create(...)`. A `null`/`undefined` `costUsd` (MOCK_PROVIDERS fixtures, which report no real cost) records a `0`-cost row rather than skipping — so a project's usage history is complete even under mocks, just financially inert.
- `characterImage.ts`/`sceneImage.ts`/`videoClip.ts`: immediately after each existing `costUsd: result.costUsd ?? null` write, call `recordUsage` with the same value, the row's own `credentialId`/`provider`, and a `unitType` naming what was generated ("image", "clip").
- `budget.ts`: `checkBudget(prisma, projectId)` — `prisma.usageLedger.aggregate({where:{projectId}, _sum:{costUsd:true}})` vs. `prisma.project.findUnique(...).budgetCapUsd`; `capUsd: null` → always `withinBudget: true`.
- Each job-creation route: call `checkBudget` before creating/enqueueing any `Job` row; 402 `BUDGET_EXCEEDED` with the current spend/cap if exceeded, otherwise proceed exactly as today (no behavior change for a project with room left or no cap set).
## Test / evidence
`usageLedger.test.ts`/`recordUsage` — a live-DB test seeding a credential, calling `recordUsage`, asserting the row persists with the right fields, including a `costUsd: null` case persisting as `0`. `budget.test.ts` — a decision table: no cap set → always within budget; spend under cap → within; spend at/over cap → not within, with the correct `spentUsd`. Each updated route gets a test proving a project at/over its cap gets 402 `BUDGET_EXCEEDED` instead of a created `Job`, and a project under cap (or with no cap) still creates one exactly as before (a non-regression check on the existing happy path).
## Command
`pnpm --filter @storyreel/worker test && pnpm --filter @storyreel/web test`
## Proof
worker + web suites green
`pnpm --filter @storyreel/worker test && pnpm --filter @storyreel/web test`
## Done when
a real `UsageLedger` row exists for every character image / scene image / video clip generated (verified by a live-DB test, not assumed); a project's budget cap is enforced at every job-creation route with a clear 402, never a job that gets created and fails later; the ZIP manifest's "costs" section (M7, `zip.ts`) now has real, non-empty cost data to report for a project with any real spend recorded.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m8-hardening/task-01.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m8-hardening-task1-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m8-hardening/task-01.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m8-hardening-t1
