# Task 1: Close the ReferenceImage persistence gap
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m3-images.md · Spec: ARCHITECTURE.md §4.2 (CHARACTER_IMAGES), §4.4 (SCENE_IMAGE), §5 (data model), §7 (media sizes), §8.1-8.4 (credential scheduler, error codes, fallback ladder, HF Space specifics — §8.4 not used until M5), §11 (API surface), §15 (M3 scope); AGENT_PROMPTS.md §7 (Gemini image prompt templates + example call). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1 Foundation and M2 Story complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`POST /api/projects/:id/references` now creates a real `ReferenceImage` row (not just a presigned URL); the setup wizard measures the image's pixel dimensions client-side before presigning and lets the user tag each upload (`CHARACTER` / `STYLE` / `SETTING` / `OTHER`).
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
none
## Read first
`apps/web/src/app/api/projects/[id]/references/route.ts` (current presign-only body), `packages/core/src/schemas/referenceImage.ts` (the row shape to create), `apps/web/src/app/api/projects/route.test.ts` (existing references-route assertions to keep passing)
## Files allowed
- apps/web/src/app/api/projects/[id]/references/route.ts
- apps/web/src/app/api/projects/[id]/references/route.test.ts
- projects/route.test.ts
- apps/web/src/app/projects/new/NewProjectForm.tsx
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-01.md (base checkout only)
## Change
- [ ] `references/route.ts`: body schema gains `tag: refTagSchema` (default `"OTHER"` if omitted, matching the Prisma default), `width: z.number().int().positive()`, `height: z.number().int().positive()`; after presigning, `prisma.referenceImage.create({ id, projectId, storageKey: key, tag, width, height })`; response becomes `{ url, key, referenceImageId }`
- [ ] `NewProjectForm.tsx`: before calling the presign route, read each selected file's pixel dimensions via `createImageBitmap(file)` (or an `<img>` `onload`, owner's choice — no new dependency), pass `width`/`height` in the POST body; add a simple per-file tag selector (`CHARACTER` / `STYLE`, defaulting to `CHARACTER` — `SETTING`/`OTHER` are out of this task's UI scope, the API still accepts them)
## Test / evidence
route test — 200 + a real `ReferenceImage` row persisted with the posted `tag`/`width`/`height`, 404 cross-user (matching the established pattern), 400 on a missing/invalid `width`/`height`; existing `projects/route.test.ts` references assertions still pass
## Command
`pnpm --filter @storyreel/web test && pnpm --filter @storyreel/web exec tsc --noEmit`
## Proof
web suite green
`pnpm --filter @storyreel/web test`
## Done when
a `POST /api/projects/:id/references` call with `tag`/`width`/`height` in the body creates a queryable `ReferenceImage` row; `storyPlan.ts`'s existing `prisma.referenceImage.findMany(...)` (unchanged) now returns real rows for a project with uploads.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-01.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m3-images-task1-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-01.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — this is the one condition that should actually stop the overnight autonomous run, since the Lead has no one to ask yet. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation (a fix for one task reopens another).
Agent: owner-2026-12-07-m3-images-t1
