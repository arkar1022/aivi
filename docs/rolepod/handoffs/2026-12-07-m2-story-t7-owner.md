# Task 7: Scene review/edit screen + estimate display
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m2-story.md · Spec: ARCHITECTURE.md §4.1, §4.3, §5, §6.1, §11, §13, §15 (M2 scope); AGENT_PROMPTS.md §2 (Story Planner), §3 (Scene Writer). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1 Foundation complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`/projects/[id]/scenes` lists generated scenes (voiceover/image_prompt/motion_prompt/duration), lets the user edit each scene's text fields, shows the `GET .../estimate` cost/time before an "Approve scenes" button that sets `status="SCENES_READY"`.
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
Task 3 (`Scene` rows / `SCENES_READY` status), Task 4 (`estimate` route + full-state route)
## Read first
Task 6's `characters/[cid]/route.ts` (the exact PATCH-one-row pattern to copy for scenes), Task 4's `estimate/route.ts` (the response shape this page fetches and renders), ARCHITECTURE.md §5's staleness-rule doc comment on `schema.prisma` (so the PATCH's doc comment can note scene edits marking downstream assets stale is deferred — no downstream assets exist until M3, so this is a comment, not code, for M2)
Handoff of Task 3 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-03.md):
- `sceneScriptPayloadSchema`/`processSceneScript(payload, { prisma, llm: MockLLMProvider, publisher })` in `apps/worker/src/processors/sceneScript.ts` — same `MockLLMProvider`-typed-deps shape as `storyPlan.ts`.
- `index.ts`'s `story` queue Worker now dispatches both `STORY_PLAN` and `SCENE_SCRIPT` by `job.data.type`; any other type is still a no-op.
- `mockStoryPlan.ts`/`.test.ts` are deleted; `apps/web/src/app/api/projects/route.test.ts` now imports `storyPlan.ts`'s real `storyPlanPayloadSchema`/`processStoryPlan` instead.
(cut - the rest is in the receipt)
Handoff of Task 4 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-04.md):
- `estimateProject({ sceneCount, characterCount }): { costUsd: number; timeSeconds: number }` and `PRICING` — exported from `@storyreel/core` root (`packages/core/src/types/index.ts`).
- `GET /api/projects/:id` → `{ project }` with `characters`/`scenes`/`references` arrays included; 404 (not 403) for a non-owner.
(cut - the rest is in the receipt)
## Files allowed
- apps/web/src/app/api/projects/[id]/scenes/[sid]/route.ts
- apps/web/src/app/api/projects/[id]/scenes/[sid]/route.test.ts
- apps/web/src/app/projects/[id]/scenes/page.tsx
- apps/web/src/app/projects/[id]/scenes/SceneBoard.tsx
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-07.md (base checkout only)
## Change
- [ ] `scenes/[sid]/route.ts` PATCH: `requireProjectOwner` via the scene's `projectId`, body `sceneSchema.pick({ voiceover, imagePrompt, motionPrompt, camera, onScreenText }).partial()`, `prisma.scene.update`; a `///`-style code comment notes the §5 staleness rule (marking downstream assets `STALE`) has no downstream assets to mark until M3 and is intentionally not implemented here
- [ ] `scenes/page.tsx` + `SceneBoard.tsx`: renders scenes in index order as editable rows, fetches `/estimate` once on load and whenever `status` changes, "Approve scenes" button → `prisma.project.update({ status: "SCENES_READY" })` via a small route/action (owner's choice, following Task 6's "Approve characters" pattern)
## Test / evidence
route test for `scenes/[sid]` PATCH (200 + persisted change, 404 cross-user); page follows the same E2E exemption as Tasks 5/6
## Command
`pnpm --filter @storyreel/web test && pnpm --filter @storyreel/web exec tsc --noEmit`
## Proof
web suite + typecheck both clean
`pnpm --filter @storyreel/web test && pnpm --filter @storyreel/web exec tsc --noEmit`
## Done when
editing a scene's `voiceover` persists; the estimate's `costUsd`/`timeSeconds` render on the page; "Approve scenes" moves `status` to `SCENES_READY`.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-07.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m2-story-task7-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m2-story/task-07.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation (a fix for one task reopens another).
Agent: owner-2026-12-07-m2-story-t7
