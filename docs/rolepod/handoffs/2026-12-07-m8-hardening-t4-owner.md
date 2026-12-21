# Task 4: Structured observability
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m8-hardening.md · Spec: docs/spec/ARCHITECTURE.md §5 (data model — `UsageLedger`, `ProviderCredential.dailyLimit`/`usedToday`, `Project.budgetCapUsd`), §8.1 (credential scheduler — health checks), §12 (security, safety & compliance — moderation, rate limiting, secrets), §13 (cost & time estimate — the `pricing`/`estimate` formula this plan's budget check reuses), §14 (edge cases — "All credentials exhausted", "Budget cap reached mid-run", "Duplicate clicks → idempotency keys" already done), §15 (M8 scope). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M7 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
Replace ad hoc `console.error`/`console.log` calls across worker processors with structured JSON logging (`pino`), so every log line carries a consistent shape (timestamp, level, `jobId`/`projectId` context, message) instead of today's inconsistent string interpolation — the minimum real step toward "observability" this milestone's scope can responsibly claim without inventing a metrics/tracing backend this codebase has no infrastructure for.
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
none
## Read first
`apps/worker/src/lib/jobEvents.ts` (the existing `JobEvent`-based structured record this codebase already has — this task's logger is a *process-level* log (stdout, for ops tooling), complementary to `JobEvent` (a *domain-level* record, already persisted to Postgres and already shown in the UI) — not a replacement for it; both continue to exist side by side).
## Files allowed
- apps/worker/package.json
- apps/worker/src/lib/logger.ts
- .test.ts
- apps/worker/src/processors/*.ts
- console.error
- console.log
- /
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m8-hardening/task-04.md (base checkout only)
## Change
- `logger.ts`: a thin `pino` wrapper exporting a single configured `logger` instance (JSON output, a sensible default level from `LOG_LEVEL` env, redacting anything that looks like a secret field name as a belt-and-suspenders measure alongside the existing "secrets never leave their closure" discipline).
- Every processor's `console.error(...)` call → `logger.error({jobId, projectId, err}, "message")` (structured fields, not string interpolation); a successful but noteworthy event that previously had no log line at all is NOT a new scope item for this task — only replace what already logs today, don't add new logging surface area.
## Test / evidence
`logger.test.ts` — proves the logger instance is correctly configured (JSON output format, respects `LOG_LEVEL`); a grep-based mechanical check (not a behavior test) that no `console.error`/`console.log` call remains in `apps/worker/src/processors/` after this task — express this as part of the Command below (e.g. `! grep -rn "console\.\(error\|log\)" apps/worker/src/processors` exits non-zero when clean), not a separate test file.
## Command
`pnpm --filter @storyreel/worker test && ! grep -rn "console\.\(error\|log\)" apps/worker/src/processors`
## Proof
worker suite green, no console.error/log remaining in processors
`pnpm --filter @storyreel/worker test && ! grep -rn "console\.\(error\|log\)" apps/worker/src/processors`
## Done when
every processor's own error path logs via the shared structured logger, not bare `console.error`; the Command's grep check passes (no stray `console.*` call remains); `JobEvent`'s own domain-level record is untouched and still fires exactly as before (this task is additive to logging, never a replacement for the existing JobEvent contract).
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m8-hardening/task-04.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m8-hardening-task4-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m8-hardening/task-04.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m8-hardening-t4
