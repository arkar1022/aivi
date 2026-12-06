# Task 7: Scene-image retry/upload/select + scene generation board UI
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m3-images.md · Spec: ARCHITECTURE.md §4.2 (CHARACTER_IMAGES), §4.4 (SCENE_IMAGE), §5 (data model), §7 (media sizes), §8.1-8.4 (credential scheduler, error codes, fallback ladder, HF Space specifics — §8.4 not used until M5), §11 (API surface), §15 (M3 scope); AGENT_PROMPTS.md §7 (Gemini image prompt templates + example call). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1 Foundation and M2 Story complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`POST /api/projects/:id/scenes/:sid/image/retry` (regenerate, optionally with an edited prompt), `POST /api/projects/:id/scenes/:sid/image/upload` (manual-upload presign, same pattern as Task 5's character upload), `POST /api/projects/:id/scenes/:sid/image/select { assetId }` (pick a take); `/projects/:id/scenes` (M2's scene board) gains an image thumbnail per scene, a "Generate images" button (`scenes/run`), and per-scene retry/upload/select controls.
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
Task 6 (`SCENE_IMAGE` jobs / `Asset` rows to retry/select between)
## Read first
Task 5's `lock/route.ts` and `upload/route.ts` (the exact patterns to copy for scenes instead of characters), `apps/web/src/app/projects/[id]/scenes/SceneBoard.tsx` (M2's existing scene cards, this task extends them)
Handoff of Task 6 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-06.md):
For a later M3 Task 7 (manual `:select` call) or M5 video task:
- `processSceneImage(payload, { prisma, publisher, s3? }): Promise<{ assetId?, processedAssetId?, deduped, skipped }>` from `apps/worker/src/processors/sceneImage.ts`. `skipped=true` (no `assetId`) means an unlocked character blocked this scene -- `Scene.imageStatus` is left untouched (e.g. `PENDING`), not set to `FAILED`.
(cut - the rest is in the receipt)
## Files allowed
- apps/web/src/app/api/projects/[id]/scenes/[sid]/image/retry/route.ts
- retry/route.test.ts
- apps/web/src/app/api/projects/[id]/scenes/[sid]/image/upload/route.ts
- upload/route.test.ts
- apps/web/src/app/api/projects/[id]/scenes/[sid]/image/select/route.ts
- select/route.test.ts
- apps/web/src/app/projects/[id]/scenes/SceneBoard.tsx
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-07.md (base checkout only)
## Change
- [ ] `retry/route.ts` POST: `requireProjectOwner` via the scene's `projectId`, optional body `{ editPrompt?: string }` (if present, `prisma.scene.update({ imagePrompt: editPrompt })` before re-enqueueing — matches §11's `{ editPrompt?, provider? }` shape; `provider` selection is out of scope, always uses the default priority order), creates a fresh `Job{type:"SCENE_IMAGE"}` with a new idempotency key (`sha256("SCENE_IMAGE:${sceneId}:${randomUUID()}")` — a retry is deliberately NOT deduped against the prior job, unlike the first-generation path) and enqueues
- [ ] `upload/route.ts` POST: identical shape to Task 5's character upload, scoped to `sceneId` instead of `characterId`, creating `Asset(kind="SCENE_IMAGE", source="MANUAL_UPLOAD", sceneId, ...)`
- [ ] `select/route.ts` POST: `requireProjectOwner`, body `{ assetId: z.string() }`, verify the `Asset` belongs to this scene (404 if not), `prisma.scene.update({ selectedImageId: assetId })`
- [ ] `SceneBoard.tsx`: each scene card fetches/renders its `Asset(kind IN (SCENE_IMAGE, SCENE_IMAGE_PROCESSED))` rows as thumbnails (the processed one as the "real" preview, per §4.4's "keep the original" — both are shown, the original is the fallback if no processed variant exists yet), retry button (optionally editing the prompt first), upload fallback, select-a-take control when more than one exists
## Test / evidence
route tests for all three new routes (200 + persisted effect, 404 cross-user, 404 for an `assetId` belonging to a different scene on `select`); page follows the established E2E exemption
## Command
`pnpm --filter @storyreel/web test && pnpm --filter @storyreel/web exec tsc --noEmit`
## Proof
web suite + typecheck both clean
`pnpm --filter @storyreel/web test && pnpm --filter @storyreel/web exec tsc --noEmit`
## Done when
retrying a scene's image enqueues a fresh job without being deduped against the original; selecting a different take persists `Scene.selectedImageId`; a manually uploaded scene image becomes a selectable take.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-07.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m3-images-task7-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-07.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — this is the one condition that should actually stop the overnight autonomous run, since the Lead has no one to ask yet. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation (a fix for one task reopens another).
Agent: owner-2026-12-07-m3-images-t7
