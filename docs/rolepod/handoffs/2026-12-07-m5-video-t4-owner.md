# Task 4: Clip retry/upload/select routes
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m5-video.md · Spec: docs/spec/ARCHITECTURE.md §4.5 (VIDEO_CLIP), §5 (data model), §7 (media sizes), §8.1-8.4 (credential scheduler, error codes, fallback ladder, HF Space specifics), §11 (API surface), §15 (M5 scope); docs/spec/AGENT_PROMPTS.md §8 (Wan 2.2 motion defaults, negative prompt, camera-phrase map). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M4 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`POST /api/projects/:id/scenes/:sid/clip/{retry,upload,select}` — same three-route shape M3 Task 7 built for `image` and M4 Task 5 built for `audio`, now for `clip` (retry always forces a fresh non-deduped take; upload presigns a manual video-file fallback; select picks between `CLIP` takes, verifying the posted `assetId` belongs to the scene and is `kind="CLIP"`).
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
Task 3 (`CLIP` Asset rows / `VIDEO_CLIP` jobs to retry/select between)
## Read first
`apps/web/src/app/api/projects/[id]/scenes/[sid]/audio/{retry,upload,select}/route.ts` (M4's directly-analogous three routes — copy this shape exactly, swapping `audio`→`clip`, `AUDIO`→`CLIP`, `editVoiceover`→ no retry-time edit field for clips since there's no clip-equivalent of "edit the text first" — a clip retry is just "try again", no optional body field at all)
Handoff of Task 3 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m5-video/task-03.md):
`processVideoClip(payload, deps)` exported from `apps/worker/src/processors/videoClip.ts`; `videoClipPayloadSchema` = `{jobId, projectId, sceneId, forceRegenerate?}`. `getVideoProviders(prisma)` (Task 1) and `probeVideo`/`renderKenBurns` (Task 2) are its only generation-side dependencies, already built. `Scene.clipStatus`/`selectedClipId` and `Asset(kind=CLIP, source)` are now populated end to end from `POST /scenes/run{stages:["clip"]}` through to a real or Ken-Burns-fallback MP4 in S3 -- downstream EDL/render tasks (M5 Task 4+) can read `Scene.selectedClipId` the same way they'd read `select
(cut - the rest is in the receipt)
## Files allowed
- apps/web/src/app/api/projects/[id]/scenes/[sid]/clip/retry/route.ts
- retry/route.test.ts
- apps/web/src/app/api/projects/[id]/scenes/[sid]/clip/upload/route.ts
- upload/route.test.ts
- apps/web/src/app/api/projects/[id]/scenes/[sid]/clip/select/route.ts
- select/route.test.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m5-video/task-04.md (base checkout only)
## Change
- [ ] `retry/route.ts`: no body (unlike audio's optional `editVoiceover`), sets `clipStatus="QUEUED"`, fresh non-deduped `Job{type:"VIDEO_CLIP"}` with `forceRegenerate: true`, enqueued via `getVideoQueue()` (Task 3's new singleton)
- [ ] `upload/route.ts`: same filename-validation `bodySchema` as the other upload routes, presigns `projects/{id}/scenes/{sid}/clip-uploads/{uuid}-{filename}`, creates `Asset(kind="CLIP", source="MANUAL_UPLOAD", sceneId, ...)` eagerly
- [ ] `select/route.ts`: body `{ assetId }`, verifies the `Asset` belongs to this scene and `kind="CLIP"` (404 if not), `prisma.scene.update({ selectedClipId: assetId })`
## Test / evidence
route tests for all three (200 + persisted effect, 404 cross-user, 404 for a foreign-scene `assetId` on select / a foreign-project `sid` on retry/upload) — same shape as M3 Task 7's / M4 Task 5's slot tests
## Command
`pnpm --filter @storyreel/web test && pnpm --filter @storyreel/web exec tsc --noEmit`
## Proof
web suite + typecheck both clean
`pnpm --filter @storyreel/web test && pnpm --filter @storyreel/web exec tsc --noEmit`
## Done when
retrying a scene's clip enqueues a fresh non-deduped job; selecting a different clip take persists `Scene.selectedClipId`; a manually uploaded clip becomes a selectable take.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m5-video/task-04.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m5-video-task4-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m5-video/task-04.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m5-video-t4
