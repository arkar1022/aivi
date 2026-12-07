# Task 2: VO-Fitter schema/prompt + §6.3 fit-strategy decision logic
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m4-voice.md · Spec: docs/spec/ARCHITECTURE.md §4.6 (TTS + FIT_CHECK), §5 (data model), §6.1-6.3 (scene budget, text normalization, fit strategy), §8.1-8.3 (credential scheduler, error codes, fallback ladder), §11 (API surface), §15 (M4 scope); docs/spec/AGENT_PROMPTS.md §4 (VO Fitter prompt + schema). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M3 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`packages/core/src/schemas/voFit.ts` (AGENT_PROMPTS §4's `vo_fit` schema + system prompt, transcribed verbatim) and `packages/core/src/pipeline/fitStrategy.ts` — a pure decision function implementing §6.3's ordered strategy (rate up +10%/+20%, never above +25%; shorten via VO-Fitter, max 2 calls; flag for scene-extend if `ALLOW_SCENE_EXTEND`; accept a shorter-than-clip VO as-is) as testable logic separate from the actual TTS/LLM calls.
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
none (independent of Task 1/3's own files)
## Read first
docs/spec/AGENT_PROMPTS.md §4 (VO Fitter system prompt + `vo_fit` schema, quoted in Change below), docs/spec/ARCHITECTURE.md §6.3 (fit strategy, quoted below), `packages/core/src/pipeline/llmJsonWithRepair.ts` (the shared LLM-call helper this task's processor-level consumer, Task 4, will use — not called from here, just the pattern this schema feeds)
## Files allowed
- packages/core/src/schemas/voFit.ts
- voFit.test.ts
- packages/core/src/pipeline/fitStrategy.ts
- fitStrategy.test.ts
- packages/core/src/schemas/index.ts
- packages/core/src/types/index.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m4-voice/task-02.md (base checkout only)
## Change
- [ ] `voFit.ts`: Zod schema for `vo_fit` (`{ voiceover: string }`, `additionalProperties: false`) and a `buildVoFitterSystemPrompt()` returning AGENT_PROMPTS §4's system prompt text verbatim (no placeholders to interpolate — the prompt itself is static; per-call variables live in the input object, not the prompt text)
- [ ] `fitStrategy.ts`: `type FitAction = { kind: "accept" } | { kind: "rate_up"; ratePercent: number } | { kind: "shorten"; attempt: 1 | 2 } | { kind: "extend_scene" } | { kind: "accept_short" }`; `decideFitAction(input: { measuredSec: number; targetMaxSec: number; ratePercent: number; shortenAttempts: number; allowSceneExtend: boolean }): FitAction` implementing §6.3's exact order: if `measuredSec <= targetMaxSec`, `{kind:"accept"}`; else if `ratePercent < 20` (i.e. haven't tried both +10 and +20), `{kind:"rate_up", ratePercent: ratePercent === 0 ? 10 : 20}` (never exceeding +20, since §6.3 says "never above +25%" but only +10/+20 are the two defined steps); else if `shortenAttempts < 2`, `{kind:"shorten", attempt: (shortenAttempts+1) as 1|2}`; else if `allowSceneExtend`, `{kind:"extend_scene"}`; else `{kind:"accept_short"}` (§6.3 point 4: "if VO is much shorter than the clip... do not stretch speech" — the symmetric "give up gracefully" case when extension isn't allowed and VO is still too long is documented as accepting the overrun with a surfaced warning, left to the caller to log, since the spec doesn't define a further fallback)
## Test / evidence
`voFit.test.ts` — schema round-trip + negative test; `fitStrategy.test.ts` — one test per `FitAction` branch (within-budget accepts immediately; first overrun rates up +10; second overrun rates up +20; third overrun (rate maxed) shortens attempt 1; fourth overrun shortens attempt 2; fifth overrun with `allowSceneExtend=true` extends; fifth overrun with `allowSceneExtend=false` accepts-short) — a decision table, not a simulation
## Command
`pnpm --filter @storyreel/core test`
## Proof
core suite green
`pnpm --filter @storyreel/core test`
## Done when
`pnpm --filter @storyreel/core test` is green; `decideFitAction` produces the exact §6.3 ordering for all 7 documented branches, proven by the decision-table test.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m4-voice/task-02.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m4-voice-task2-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m4-voice/task-02.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m4-voice-t2
