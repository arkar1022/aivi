# Task 3: SCENE_SCRIPT verbatim-quote mode + dialogue speaker_slug extension
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-21-adapt-a-story-core.md · Spec: (not in plan)
## Worktree
`git worktree add -b plan-adapt-story/t3-scene-script-verbatim .worktrees/plan-adapt-story-t3-scene-script-verbatim` — cd there for every command; the name says which task it holds
## Goal
`buildSystemPrompt()` in `sceneScript.ts` branches on `creationMode`: `ADAPTATION` requires each scene's `voiceover` to be an exact contiguous span of the next unconsumed portion of `sourceText`, covering the whole text in order with no gaps or omissions of narrative content (replacing rule 3's invented-narration instructions for this mode); rule 2's "sum over the whole video must stay within ±5% of `targetSeconds`" is relaxed to a pacing guide only in `ADAPTATION` mode — total runtime follows the verbatim text's own length, `targetSeconds`/`sceneSeconds` only shape average scene pacing (Assuming: the spec is silent on this; reversible, low-risk, and required by "nothing must not miss"). Rule 9 (`speaker_slug`) is extended so `ADAPTATION` mode also sets `speaker_slug` when the source text's own span attributes a line to a known character (today this only fires under the `mixed` script-style preset).
## Tier
R2 (one file + test)
Workflow mode: lite (global)
## Blocked by
Task 2 (needs `ADAPTATION`-mode `Character`/`StoryObject` rows to exist before SCENE_SCRIPT can reference `known_character_slugs`/`known_object_slugs`, same dependency the real pipeline already has)
## Read first
`apps/worker/src/processors/sceneScript.ts` lines 1-230 (already read this session: payload schema, `buildSystemPrompt` rules 1-11, `SCENE_CHUNK`/`CONTINUITY_SCENES` chunking constants), the chunk-dispatch loop further down the file that tracks `secondsUsedSoFar`/`remainingSeconds` across chunks (need the equivalent "how much of `sourceText` is already consumed" tracking for the verbatim-span rule)
Handoff of Task 2 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-core/task-02.md):
- `buildSystemPrompt(params)` now requires `creationMode: CreationMode` (exported from `storyPlan.ts`); any caller building a system prompt directly (not through `processStoryPlan`) must pass it.
- `buildUserInput(params)` optionally takes `creationMode`/`sourceText`; omitting both keeps the exact `AI_GENERATED` payload shape (`source_text` key absent).
- The ethnicity/region `visual_anchor` sentence is verbatim in the system prompt for every `languageCode`/mode combination, not just `my-MM` — it's a generic instruction, not branched per language.
## Files allowed
- apps/worker/src/processors/sceneScript.ts
- apps/worker/src/processors/sceneScript.test.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-core/task-03.md (base checkout only)
## Files forbidden
- packages/db/prisma/schema.prisma
- packages/db/prisma/migrations/
- packages/core/src/schemas/project.ts
- apps/web/src/app/api/projects/route.ts
- packages/core/src/media/styleModes.ts
- apps/worker/src/processors/storyPlan.ts
- apps/worker/src/processors/storyPlan.test.ts
- apps/web/src/app/projects/new/NewProjectForm.tsx
- apps/worker/src/processors/
- packages/db/prisma/
- everything else (an unowned path: touch it and add an Also touched line; a path another owner holds: a NEEDS line, never an edit)
## Change
thread a `sourceTextRemaining` (or equivalent cursor) alongside the existing `secondsUsedSoFar` chunk-state so each chunk's prompt can state exactly which unconsumed span of `sourceText` it must draw from; add the `ADAPTATION`-mode system-prompt branch; extend rule 9's text to cover `ADAPTATION` mode's dialogue attribution, not only `mixed`.
## Test / evidence
`sceneScript.test.ts` cases: (1) `ADAPTATION` mode's system prompt instructs verbatim-span coverage and omits the ±5%-of-`targetSeconds` hard constraint language; (2) a scene whose source span is attributed to a known character gets `speaker_slug` set under `ADAPTATION` mode (not just `mixed`).
## Command
`cd apps/worker && pnpm vitest run src/processors/sceneScript.test.ts`
## Proof
the two new cases above, passing, plus the full existing `sceneScript.test.ts` suite green.
## Done when
both new cases pass and the existing suite is unchanged in count/outcome; `tsc --noEmit` clean for `apps/worker`.
## On fail
check the chunk-state cursor math first — an off-by-one there silently duplicates or drops a span of source text across chunk boundaries.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-core/task-03.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed under .worktrees/plan-adapt-story-t3-scene-script-verbatim, except update the canonical receipt at /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-core/task-03.md in the base checkout; no other base-checkout path is allowed. No backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it under the worktree and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-21-adapt-a-story-core-task3-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-core/task-03.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy

A task's own Command fails → fix within the owning track before starting the next task in that track; a cross-track regression (Track B's manual check fails only after a Track A merge) → bisect to the merging task, not Task 4's own diff.
Agent: owner-2026-12-21-adapt-a-story-core-t3
