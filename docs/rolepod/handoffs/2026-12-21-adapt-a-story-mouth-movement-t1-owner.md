# Task 1: mouth-movement instruction in `sceneScript.ts`'s motion-prompt rule
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-21-adapt-a-story-mouth-movement.md · Spec: (not in plan)
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`buildSystemPrompt()`'s rule 5 (motion_prompt instructions) gains one added sentence, applied whenever a sub-clip's scene has a non-null `speaker_slug`: ask for subtle talking mouth/jaw movement on the speaking character, alongside whatever other motion that sub-clip already calls for. No new field, no new provider branch, no routing change in `videoClip.ts`.
## Tier
R2 (one file + test)
Workflow mode: lite (global)
## Blocked by
Phase 1 Task 3 (`docs/rolepod/plans/2026-12-21-adapt-a-story-core.md` Task 3) — same file, same `speaker_slug`-conditioned rule; this task's sentence is added to that task's already-landed rule text, not written against the pre-Phase-1 version.
## Read first
`apps/worker/src/processors/sceneScript.ts`'s rule 5 and rule 9 text, as landed by Phase 1 Task 3 (re-read at build time — do not assume the pre-Phase-1 text read earlier this session still matches)
## Files allowed
- apps/worker/src/processors/sceneScript.ts
- apps/worker/src/processors/sceneScript.test.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-mouth-movement/task-01.md (base checkout only)
## Change
one added sentence in rule 5's prose, gated on `speaker_slug` being non-null for that sub-clip (reusing the same condition rule 9 already uses to set `speaker_slug` itself).
## Test / evidence
`sceneScript.test.ts` case: a scene with `speaker_slug` set produces a system prompt containing the mouth-movement instruction; a scene without one does not.
## Command
`cd apps/worker && pnpm vitest run src/processors/sceneScript.test.ts`
## Proof
the new case passing, plus the full existing `sceneScript.test.ts` suite (including Phase 1 Task 3's own new cases) green.
## Done when
the new case passes and the existing suite is unchanged in count/outcome; `tsc --noEmit` clean for `apps/worker`.
## On fail
check the sentence is inserted inside the conditional branch rule 9 already uses for `speaker_slug`, not unconditionally — an unconditional mouth-movement instruction would wrongly apply it to narration-only sub-clips too.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-mouth-movement/task-01.md
## Reviewers
`rolepod-reviewer` `lens: spec` + `rolepod-reviewer` `lens: standards`
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-21-adapt-a-story-mouth-movement-task1-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-mouth-movement/task-01.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy

The task's Command fails → fix before marking this phase done; no other task depends on this one.
Agent: owner-2026-12-21-adapt-a-story-mouth-movement-t1
