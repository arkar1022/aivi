# Task 7: Burmese QA pass
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m8-hardening.md · Spec: docs/spec/ARCHITECTURE.md §5 (data model — `UsageLedger`, `ProviderCredential.dailyLimit`/`usedToday`, `Project.budgetCapUsd`), §8.1 (credential scheduler — health checks), §12 (security, safety & compliance — moderation, rate limiting, secrets), §13 (cost & time estimate — the `pricing`/`estimate` formula this plan's budget check reuses), §14 (edge cases — "All credentials exhausted", "Budget cap reached mid-run", "Duplicate clicks → idempotency keys" already done), §15 (M8 scope). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M7 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
A real audit of this codebase's Burmese-text handling against §14's own Burmese-specific edge cases (Zawgyi input, mixed Burmese/English VO, subtitle shaping, syllable counting) — re-running every existing Burmese-content test with additional real-world-shaped fixtures (not just the one or two strings each existing test already uses), finding and fixing any genuine bug this surfaces, and writing a short findings summary into `docs/STATUS.md` (what was checked, what was found, what's confirmed solid).
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
none
## Read first
`packages/core/src/text/burmeseNormalize.ts` (M4), `packages/core/src/media/subtitleOverlay.ts` (M7), ARCHITECTURE.md §14's Burmese-specific checklist items (Zawgyi input, mixed Burmese/English VO lines, character drift — not Burmese-specific, skip).
## Files allowed
- packages/core/src/text/burmeseNormalize.test.ts
- packages/core/src/pipeline/fitStrategy.test.ts
- countBurmeseSyllables
- packages/core/src/media/subtitleOverlay.test.ts
- docs/STATUS.md
- /
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m8-hardening/task-07.md (base checkout only)
## Change
No predetermined change — read the existing Burmese-handling code with fresh, adversarial eyes, construct additional real-world-shaped test fixtures (longer real sentences with mixed digits/dates/currency, a Zawgyi-encoded sample, a mixed Burmese/English sentence, more complex stacked-conjunct words beyond the one or two already tested), run them against the existing functions, and fix whatever genuine bug surfaces. If nothing new is found, that is itself a valid, reportable outcome — do not invent a fix for a non-bug just to have something to show.
## Test / evidence
every new fixture becomes a real, permanent test case (not a throwaway script) in the relevant existing test file; any fix gets its own clear before/after assertion.
## Command
`pnpm --filter @storyreel/core test`
## Proof
core suite green including every new fixture
`pnpm --filter @storyreel/core test`
## Done when
`pnpm --filter @storyreel/core test` is green including every new real-world Burmese fixture; the decision brief states plainly whether a real bug was found and fixed, or whether the existing handling held up under harder test cases — either is an acceptable, honestly-reported outcome.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m8-hardening/task-07.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m8-hardening-task7-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m8-hardening/task-07.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m8-hardening-t7
