# Task 4: Project-creation form UI
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-21-adapt-a-story-core.md · Spec: (not in plan)
## Worktree
`git worktree add -b plan-adapt-story/t4-project-creation-form .worktrees/plan-adapt-story-t4-project-creation-form` — cd there for every command; the name says which task it holds
## Goal
a mode toggle ("Write an original story" / "Adapt a Story") on `/projects/new`; a source-text textarea shown only when "Adapt a Story" is selected (maps to `sourceText`); a style-mode selector (Realistic / Cartoon / Custom) shown in both modes, with a free-text style field shown only for Custom (reusing the existing `style` field) and hidden/disabled for Realistic/Cartoon (seeded server-side per Task 1).
## Tier
R2 (one file + test)
Workflow mode: lite (global)
## Blocked by
Task 1 (needs the three fields on `createProjectInputSchema`)
## Read first
`apps/web/src/app/projects/new/NewProjectForm.tsx` full file (453 lines: `RequiredFields`/`AdvancedFields` interfaces at ~34-55, `initialRequired`/`initialAdvanced` at ~56-80, the `style` field's existing `<textarea>` at ~280-290, the submit body-building block at ~109-120)
Handoff of Task 1 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-core/task-01.md):
- `Project.creationMode: CreationMode` (`AI_GENERATED` default | `ADAPTATION`), `Project.sourceText: string | null`, `Project.styleMode: ProjectStyleMode` (`REALISTIC` default | `CARTOON` | `CUSTOM`) — new Prisma columns, all additive with defaults.
- `projectSchema` (`@storyreel/core`) now has matching `creationMode`/`sourceText`/`styleMode` fields with the same defaults.
- `styleModes.REALISTIC` / `styleModes.CARTOON` (`@storyreel/core`, from `packages/core/src/media/styleModes.ts`) are the two fixed baseline `style` strings; import as `import { styleModes } from "@storyreel/core"`.
(cut - the rest is in the receipt)
## Files allowed
- apps/web/src/app/projects/new/NewProjectForm.tsx
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-core/task-04.md (base checkout only)
## Files forbidden
- packages/db/prisma/schema.prisma
- packages/db/prisma/migrations/
- packages/core/src/schemas/project.ts
- apps/web/src/app/api/projects/route.ts
- packages/core/src/media/styleModes.ts
- apps/worker/src/processors/storyPlan.ts
- apps/worker/src/processors/storyPlan.test.ts
- apps/worker/src/processors/sceneScript.ts
- apps/worker/src/processors/sceneScript.test.ts
- apps/worker/src/processors/
- packages/db/prisma/
- everything else (an unowned path: touch it and add an Also touched line; a path another owner holds: a NEEDS line, never an edit)
## Change
add `creationMode`, `sourceText`, `styleMode` to `RequiredFields`/the submit body; render the mode toggle above the existing brief/style fields; when `creationMode === "ADAPTATION"`, swap the `brief` field's role for a `sourceText` textarea (the spec's Desired behavior: adaptation mode still uses `brief` as a short genre/tone note per `storyPlan.ts`'s existing `user_brief` field, with `sourceText` carrying the full pasted story — keep both fields, label `sourceText`'s textarea "Paste your story text"); add the style-mode `<select>` next to the existing `style` textarea, hiding/disabling `style` unless `styleMode === "CUSTOM"`.
## Test / evidence
this file has no existing test harness (none of `NewProjectForm`'s siblings do either — confirm via `ls apps/web/src/app/projects/new/*.test.*` before writing one); evidence is a manual check: `pnpm --filter web dev`, visit `/projects/new`, toggle to "Adapt a Story", confirm the source-text textarea appears and the POST body includes `creationMode: "ADAPTATION"` and the pasted text as `sourceText` (via the browser network tab).
## Command
`cd apps/web && pnpm exec tsc --noEmit` (type-check only; the manual check above is the behavioral proof since no test harness exists for this file)
## Proof
a screenshot or network-tab capture of the POST body showing the three new fields set correctly in both modes.
## Done when
the manual check passes in both modes and `tsc --noEmit` is clean.
## On fail
check `updateField`/`updateAdvanced`'s existing setter pattern — the new fields must follow it exactly or the controlled-input state will desync.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-core/task-04.md
## Reviewers
`rolepod-reviewer` `lens: spec` + `rolepod-reviewer` `lens: standards`
## Bounds
- Edit only Files allowed under .worktrees/plan-adapt-story-t4-project-creation-form, except update the canonical receipt at /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-core/task-04.md in the base checkout; no other base-checkout path is allowed. No backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it under the worktree and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-21-adapt-a-story-core-task4-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-21-adapt-a-story-core/task-04.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy

A task's own Command fails → fix within the owning track before starting the next task in that track; a cross-track regression (Track B's manual check fails only after a Track A merge) → bisect to the merging task, not Task 4's own diff.
Agent: owner-2026-12-21-adapt-a-story-core-t4
