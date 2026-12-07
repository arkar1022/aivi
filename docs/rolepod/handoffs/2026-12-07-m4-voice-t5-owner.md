# Task 5: Audio retry/upload/select routes
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m4-voice.md · Spec: docs/spec/ARCHITECTURE.md §4.6 (TTS + FIT_CHECK), §5 (data model), §6.1-6.3 (scene budget, text normalization, fit strategy), §8.1-8.3 (credential scheduler, error codes, fallback ladder), §11 (API surface), §15 (M4 scope); docs/spec/AGENT_PROMPTS.md §4 (VO Fitter prompt + schema). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M3 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`POST /api/projects/:id/scenes/:sid/audio/{retry,upload,select}` — same three-route shape M3 Task 7 built for the `image` slot, now for `audio` (retry optionally edits `Scene.voiceover` first and always forces a fresh non-deduped take; upload presigns a manual audio-file fallback; select picks between `AUDIO` takes, verifying the posted `assetId` belongs to the scene).
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
Task 4 (`AUDIO` Asset rows / `TTS` jobs to retry/select between)
## Read first
`apps/web/src/app/api/projects/[id]/scenes/[sid]/image/{retry,upload,select}/route.ts` (the exact three patterns to copy, swapping `image`→`audio`, `SCENE_IMAGE`→`AUDIO` asset kind, `imagePrompt`→`voiceover` for retry's optional edit field)
Handoff of Task 4 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m4-voice/task-04.md):
- `processTtsFitCheck(payload: {jobId,projectId,sceneId,forceRegenerate?}, deps: {prisma,publisher,s3?,llm?}): Promise<{assetId?, subtitleAssetId?, deduped: boolean}>` — `apps/worker/src/processors/ttsFitCheck.ts`. `deps.llm` defaults to a fresh `MockLLMProvider()`; inject one to control/observe the shorten branch's fixture.
- `getTtsQueue(connection?: IORedis): Queue` — `apps/web/src/lib/queueClient.ts`, singleton, same shape as the other three queue getters.
(cut - the rest is in the receipt)
## Files allowed
- apps/web/src/app/api/projects/[id]/scenes/[sid]/audio/retry/route.ts
- retry/route.test.ts
- apps/web/src/app/api/projects/[id]/scenes/[sid]/audio/upload/route.ts
- upload/route.test.ts
- apps/web/src/app/api/projects/[id]/scenes/[sid]/audio/select/route.ts
- select/route.test.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m4-voice/task-05.md (base checkout only)
## Change
- [ ] `retry/route.ts`: optional body `{ editVoiceover?: string }` (updates `Scene.voiceover` first when present), sets `audioStatus="QUEUED"`, fresh non-deduped `Job{type:"TTS"}` with `forceRegenerate: true`, enqueued via `getTtsQueue()` (Task 4's new singleton)
- [ ] `upload/route.ts`: same filename-validation `bodySchema` as the image upload routes, presigns `projects/{id}/scenes/{sid}/audio-uploads/{uuid}-{filename}`, creates `Asset(kind="AUDIO", source="MANUAL_UPLOAD", sceneId, ...)` eagerly
- [ ] `select/route.ts`: body `{ assetId }`, verifies the `Asset` belongs to this scene and `kind="AUDIO"` (404 if not), `prisma.scene.update({ selectedAudioId: assetId })`
## Test / evidence
route tests for all three (200 + persisted effect, 404 cross-user, 404 for a foreign-scene `assetId` on select/a foreign-project `sid` on retry/upload) — same shape as M3 Task 7's image-slot tests
## Command
`pnpm --filter @storyreel/web test && pnpm --filter @storyreel/web exec tsc --noEmit`
## Proof
web suite + typecheck both clean
`pnpm --filter @storyreel/web test && pnpm --filter @storyreel/web exec tsc --noEmit`
## Done when
retrying a scene's audio enqueues a fresh non-deduped job; selecting a different audio take persists `Scene.selectedAudioId`; a manually uploaded audio file becomes a selectable take.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m4-voice/task-05.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m4-voice-task5-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m4-voice/task-05.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m4-voice-t5
