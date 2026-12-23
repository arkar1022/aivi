# Task 1: Schema, migration, and style-mode seeding
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-21-adapt-a-story-core.md · Spec: (not in plan)
## Worktree
`git worktree add -b plan-adapt-story/t1-schema-migration-style .worktrees/plan-adapt-story-t1-schema-migration-style` — cd there for every command; the name says which task it holds
## Goal
`Project.creationMode` (`AI_GENERATED` default | `ADAPTATION`), `Project.sourceText` (nullable text), `Project.styleMode` (`REALISTIC` default | `CARTOON` | `CUSTOM`) columns + additive migration; `projectSchema` and `createProjectInputSchema` updated to accept them; a `REALISTIC`/`CARTOON` baseline style string seeded into `Project.style` server-side at creation when the caller leaves `style` at its empty default, `CUSTOM` leaves the caller's `style` text untouched.
## Tier
R4 (high-risk)
Workflow mode: lite (global)
## Blocked by
none
## Read first
`packages/db/prisma/schema.prisma` lines 127-173 (`Project` model), `packages/core/src/schemas/project.ts` (full, 43 lines), `apps/web/src/app/api/projects/route.ts` (full, 71 lines)
## Files allowed
- packages/db/prisma/schema.prisma
- packages/db/prisma/migrations/
- packages/core/src/schemas/project.ts
- apps/web/src/app/api/projects/route.ts
- packages/core/src/media/styleModes.ts
- packages/core/src/media/styleModes.test.ts
- apps/web/src/app/api/projects/route.test.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-core/task-01.md (base checkout only)
## Files forbidden
- apps/worker/src/processors/storyPlan.ts
- apps/worker/src/processors/storyPlan.test.ts
- apps/worker/src/processors/sceneScript.ts
- apps/worker/src/processors/sceneScript.test.ts
- apps/web/src/app/projects/new/NewProjectForm.tsx
- apps/worker/src/processors/
- packages/db/prisma/
- everything else (an unowned path: touch it and add an Also touched line; a path another owner holds: a NEEDS line, never an edit)
## Change
add the three columns to the `Project` model (enums `CreationMode`, `ProjectStyleMode`); run `prisma migrate dev` to generate the migration; add the matching fields to `projectSchema` (`creationMode: creationModeSchema.default("AI_GENERATED")`, `sourceText: z.string().nullable().optional()`, `styleMode: projectStyleModeSchema.default("REALISTIC")`); add them to `createProjectInputSchema`'s `.partial()` list in `route.ts`; in the `POST` handler, after parsing, when `parsed.data.styleMode !== "CUSTOM"` and `parsed.data.style` is empty, set `data.style` to `styleModes.REALISTIC` or `styleModes.CARTOON` from the new `styleModes.ts` constants (two fixed baseline strings, English, each 20-40 words, matching the style-block tone `storyPlan.ts`'s own system prompt already produces).
## Test / evidence
unit test on `styleModes.ts` (returns the right baseline per mode); `route.test.ts` cases: creating a project with `styleMode: "CARTOON"` and empty `style` persists the cartoon baseline; `styleMode: "CUSTOM"` with a caller-supplied `style` persists that text unchanged; omitting `creationMode`/`styleMode` defaults to `AI_GENERATED`/`REALISTIC`.
## Command
`cd packages/db && npx prisma migrate dev --name adapt_a_story_core && cd ../core && pnpm vitest run src/media/styleModes.test.ts && pnpm exec tsc --noEmit && cd ../../apps/web && pnpm vitest run src/app/api/projects/route.test.ts`
## Proof
the three new `route.test.ts` cases above, passing.
## Done when
migration applied cleanly to the dev DB, all listed tests pass, `tsc --noEmit` clean.
## On fail
re-check the migration against the running Postgres (`packages/db/.env`'s `DATABASE_URL`) before touching the schema file again.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-core/task-01.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed under .worktrees/plan-adapt-story-t1-schema-migration-style, except update the canonical receipt at /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-core/task-01.md in the base checkout; no other base-checkout path is allowed. No backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it under the worktree and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-21-adapt-a-story-core-task1-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-core/task-01.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy

A task's own Command fails → fix within the owning track before starting the next task in that track; a cross-track regression (Track B's manual check fails only after a Track A merge) → bisect to the merging task, not Task 4's own diff.
Agent: owner-2026-12-21-adapt-a-story-core-t1
