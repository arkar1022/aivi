# Task 2: STORY_PLAN extraction-mode + ethnicity-consistency fix
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-21-adapt-a-story-core.md · Spec: (not in plan)
## Worktree
`git worktree add -b plan-adapt-story/t2-story-plan-extraction .worktrees/plan-adapt-story-t2-story-plan-extraction` — cd there for every command; the name says which task it holds
## Goal
`buildSystemPrompt()` in `storyPlan.ts` branches on `creationMode`: `ADAPTATION` gets an extract-only variant (comprehensive character/object extraction from `sourceText` — no "2+ scenes" filter, no character invention, "nothing must not miss" per the spec) in place of today's invent-a-story rules; both modes' `visual_anchor` instruction is strengthened to require an explicit ethnicity/region appearance whenever the story's `language`/setting implies one (generalized by language code, not hardcoded to Myanmar — replacing the current Myanmar-only clothing/food/festival line in the QUALITY BAR section, which already exists but never reaches the character's physical appearance).
## Tier
R2 (one file + test)
Workflow mode: lite (global)
## Blocked by
Task 1 (needs `Project.creationMode`/`sourceText` columns to read)
## Read first
`apps/worker/src/processors/storyPlan.ts` (full, already read this session: system prompt rules 1-12 at lines ~53-108, `storyPlanJsonSchema` at ~127-230, `buildUserInput`/`processStoryPlan` at ~260-end), `storyPlan.test.ts`'s existing fixture-building pattern (for the two new test cases below)
Handoff of Task 1 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-core/task-01.md):
- `Project.creationMode: CreationMode` (`AI_GENERATED` default | `ADAPTATION`), `Project.sourceText: string | null`, `Project.styleMode: ProjectStyleMode` (`REALISTIC` default | `CARTOON` | `CUSTOM`) — new Prisma columns, all additive with defaults.
- `projectSchema` (`@storyreel/core`) now has matching `creationMode`/`sourceText`/`styleMode` fields with the same defaults.
- `styleModes.REALISTIC` / `styleModes.CARTOON` (`@storyreel/core`, from `packages/core/src/media/styleModes.ts`) are the two fixed baseline `style` strings; import as `import { styleModes } from "@storyreel/core"`.
(cut - the rest is in the receipt)
## Files allowed
- apps/worker/src/processors/storyPlan.ts
- apps/worker/src/processors/storyPlan.test.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-core/task-02.md (base checkout only)
## Files forbidden
- packages/db/prisma/schema.prisma
- packages/db/prisma/migrations/
- packages/core/src/schemas/project.ts
- apps/web/src/app/api/projects/route.ts
- packages/core/src/media/styleModes.ts
- apps/worker/src/processors/sceneScript.ts
- apps/worker/src/processors/sceneScript.test.ts
- apps/web/src/app/projects/new/NewProjectForm.tsx
- apps/worker/src/processors/
- packages/db/prisma/
- everything else (an unowned path: touch it and add an Also touched line; a path another owner holds: a NEEDS line, never an edit)
## Change
`buildSystemPrompt()` takes a new `creationMode` param; when `"ADAPTATION"`, rules 3 and 12 drop their "2+ scenes"/count-limit framing in favor of "extract every character/object mentioned in `<source_text>`, missing none, inventing none"; `buildUserInput()` passes `sourceText` as a new `source_text` field (wrapped the same way `user_brief` is) when `creationMode === "ADAPTATION"`, else omits it; rule 5/7 (`visual_anchor`) gets one added sentence: "When the narration language or setting implies a specific ethnicity or region, visual_anchor must state the character's visible ethnicity/region appearance explicitly (for example, Burmese/Southeast Asian appearance for a `my-MM` story) — this applies in both modes." `storyPlanJsonSchema` stays unchanged (same shape, per the spec's Chosen approach).
## Test / evidence
`storyPlan.test.ts` cases: (1) `creationMode: "ADAPTATION"` builds a system prompt containing the extraction instruction and no character-count ceiling language; (2) the ethnicity instruction string appears in the system prompt for a `my-MM` project regardless of `creationMode`.
## Command
`cd apps/worker && pnpm vitest run src/processors/storyPlan.test.ts`
## Proof
the two new test cases above, passing, plus the full existing `storyPlan.test.ts` suite green (no regression to the `AI_GENERATED` path).
## Done when
both new cases pass and the existing suite is unchanged in count/outcome.
## On fail
diff the exact system-prompt string the test captures against what changed; this file's prompt is transcribed verbatim elsewhere, so a stray paraphrase is the usual cause.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-core/task-02.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed under .worktrees/plan-adapt-story-t2-story-plan-extraction, except update the canonical receipt at /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-core/task-02.md in the base checkout; no other base-checkout path is allowed. No backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it under the worktree and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-21-adapt-a-story-core-task2-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-core/task-02.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy

A task's own Command fails → fix within the owning track before starting the next task in that track; a cross-track regression (Track B's manual check fails only after a Track A merge) → bisect to the merging task, not Task 4's own diff.
Agent: owner-2026-12-21-adapt-a-story-core-t2
