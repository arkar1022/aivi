# Task 3: Moderation pass before generation
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m8-hardening.md · Spec: docs/spec/ARCHITECTURE.md §5 (data model — `UsageLedger`, `ProviderCredential.dailyLimit`/`usedToday`, `Project.budgetCapUsd`), §8.1 (credential scheduler — health checks), §12 (security, safety & compliance — moderation, rate limiting, secrets), §13 (cost & time estimate — the `pricing`/`estimate` formula this plan's budget check reuses), §14 (edge cases — "All credentials exhausted", "Budget cap reached mid-run", "Duplicate clicks → idempotency keys" already done), §15 (M8 scope). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M7 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
A `ModerationProvider` interface (mock-or-real behind `MOCK_PROVIDERS`, same dual-path dispatcher pattern every other provider surface uses) checking a project's `brief`/`characterNotes` and each generated prompt against OpenAI's moderation endpoint before it's used for generation; a block response surfaces as a clear, actionable error (never a silent drop), per §12's "block sexual content involving minors, real-person sexual/defamatory content, extreme violence... respect provider safety blocks."
## Tier
R4 (high-risk)
Workflow mode: lite (global)
## Blocked by
none
## Read first
`packages/core/src/providers/gemini/GeminiImageProvider.ts` + `apps/worker/src/providers/imageProviders.ts` (the exact constructor-injectable-client-seam + mock-or-real dispatcher pattern to mirror — moderation has no credential scheduler/fallback-ladder need, since it's a single OpenAI call with no documented fallback provider, so the dispatcher here is simpler: just `MOCK_PROVIDERS` ? mock : real, no credential pool), `packages/core/src/providers/ProviderError.ts` (reuse the existing error-code enum — a moderation block is a new, disclosed use of `BAD_INPUT` or a new code if the existing enum has no good fit, your call, document it).
## Files allowed
- packages/core/src/providers/types.ts
- packages/core/src/providers/mock/MockModerationProvider.ts
- .test.ts
- packages/core/src/providers/openai/OpenAIModerationProvider.ts
- apps/worker/src/providers/moderationProviders.ts
- apps/worker/src/processors/storyPlan.ts
- packages/core/package.json
- packages/core/src/types/index.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m8-hardening/task-03.md (base checkout only)
## Change
- `types.ts`: `ModerationProvider { checkText(text: string, ctx): Promise<{flagged: boolean; categories: string[]}> }`.
- `MockModerationProvider.ts`: always returns `{flagged: false, categories: []}` — never blocks under `MOCK_PROVIDERS=true`, consistent with every other mock provider's "never actually constrains the pipeline" convention, EXCEPT it also supports an injectable override so a real block path can still be exercised in tests without `MOCK_PROVIDERS=false`.
- `OpenAIModerationProvider.ts`: constructor `{apiKey: string}`; calls the real `openai` SDK's moderation endpoint; maps its flagged categories to the interface's shape; `apiKey` never logged, same discipline every other real adapter already follows.
- `moderationProviders.ts`: `getModerationProvider(deps?): ModerationProvider` — `MOCK_PROVIDERS=true` → mock (no credential row needed at all, since this needs only an env-level OpenAI key, not a full `ProviderCredential` row with the scheduler/fallback machinery every other provider surface needs — a materially simpler surface, disclosed as such); else real, reading the API key from an env var (`OPENAI_API_KEY`) or a `ProviderCredential` row if one exists — your call on which, document it, since §12 doesn't specify credential-pool machinery for moderation specifically.
- `storyPlan.ts`: before the STORY_PLAN LLM call, moderate `project.brief` + `project.characterNotes`; a flagged result sets the job to a clear `FAILED` with a `MODERATION_BLOCKED` JobEvent (never silently proceeds, never silently drops the job).
## Test / evidence
unit tests against a hand-built fake OpenAI moderation client (zero network calls) proving request shape and flagged/unflagged classification; `moderationProviders.test.ts` — `MOCK_PROVIDERS=true` returns the mock, never touches the real SDK; `storyPlan.test.ts` (extend the existing file) — a test forcing the injected moderation provider to flag content and asserting the job fails with `MODERATION_BLOCKED`, not a silent success.
## Command
`pnpm --filter @storyreel/core test && pnpm --filter @storyreel/worker test`
## Proof
core + worker suites green, no real network call made
`pnpm --filter @storyreel/core test && pnpm --filter @storyreel/worker test`
## Done when
`MOCK_PROVIDERS=true` (the default) never blocks generation on moderation; a forced-flagged test proves a real block surfaces as a clear `MODERATION_BLOCKED` failure, not a silent pass-through or an unhandled crash; no real OpenAI network call is ever made under the test suite.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m8-hardening/task-03.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m8-hardening-task3-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m8-hardening/task-03.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m8-hardening-t3
