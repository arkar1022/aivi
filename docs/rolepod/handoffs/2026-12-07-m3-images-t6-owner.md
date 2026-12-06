# Task 6: SCENE_IMAGE processor + enqueue route
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m3-images.md · Spec: ARCHITECTURE.md §4.2 (CHARACTER_IMAGES), §4.4 (SCENE_IMAGE), §5 (data model), §7 (media sizes), §8.1-8.4 (credential scheduler, error codes, fallback ladder, HF Space specifics — §8.4 not used until M5), §11 (API surface), §15 (M3 scope); AGENT_PROMPTS.md §7 (Gemini image prompt templates + example call). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1 Foundation and M2 Story complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`POST /api/projects/:id/scenes/run { stages: ["image"] , ids?: string[] }` enqueues one `SCENE_IMAGE` job per selected scene onto the `scene-image` queue (no-op since M1); the processor builds AGENT_PROMPTS §7.2's scene-image prompt using each scene's **locked** character reference images (≤14, prioritizing characters marked speaking — approximated here as "first 14 by the scene's own `characterSlugs` order", since no explicit speaking-order field exists in the schema), runs it through the same `runWithProviders` ladder, post-processes (normalize PNG, crop/resize to the video-input size per Task 2's `sizes.ts`), and persists `Asset(kind=SCENE_IMAGE)` + `Asset(kind=SCENE_IMAGE_PROCESSED)` rows.
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
Task 2 (`cropResizeToSize`, `VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER`), Task 3 (`getImageProviders`), Task 5 (locked character assets to reference — a scene can't get a meaningful image before its characters are locked)
## Read first
Task 4's `characterImage.ts` (the exact prompt-build / `inputHash` / dedupe / JobEvent pattern to copy for scenes), AGENT_PROMPTS.md §7.2 (prompt template, quoted below), ARCHITECTURE.md §7's table (Task 2's `sizes.ts`, consumed here)
Handoff of Task 2 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-02.md):
For Tasks 4 and 6 (both consume these):
- Import from package root `@storyreel/core`: `GEMINI_ASPECT_RATIO_BY_LAYOUT: Record<Layout, "16:9"|"9:16"|"1:1">`, `VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER: Record<Layout, { hfSpace480p: PixelSize; provider720p: PixelSize }>`, `PixelSize = { w: number; h: number }`.
(cut - the rest is in the receipt)
Handoff of Task 3 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-03.md):
- `getImageProviders(prisma, deps?): Promise<ImageProvider[]>` from `apps/worker/src/providers/imageProviders.ts`. `deps: { scheduler?, masterKey?, jobType?: "SCENE_IMAGE"|"CHARACTER_IMAGE" (default "SCENE_IMAGE"), createProvider? }` — Task 4/6 should pass `jobType` explicitly per job kind and must not reuse one call's result across both job types (see Concerns).
- `MOCK_PROVIDERS=true` → `[MockImageProvider]`, no DB/Redis/credential touched. Otherwise → one real, scheduler-wrapped `GeminiImageProvider` per enabled `gemini` `ProviderCredential` row, ordered by `priority asc`.
(cut - the rest is in the receipt)
Handoff of Task 5 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-05.md):
For the track-end review:
- `POST /api/projects/:id/characters/:cid/lock` body `{ assetId }` → 200 `{ character }` with `lockedAssetId` set; 404 if `assetId` isn't a `CHARACTER_IMAGE` Asset belonging to `cid`.
- `POST /api/projects/:id/characters/:cid/upload` body `{ filename, mime, width, height }` → 200 `{ url, key, assetId }`; creates `Asset(kind="CHARACTER_IMAGE", source="MANUAL_UPLOAD")` at `projects/{id}/characters/{cid}/uploads/{uuid}-{filename}` eagerly, before the PUT.
(cut - the rest is in the receipt)
## Files allowed
- apps/worker/src/processors/sceneImage.ts
- sceneImage.test.ts
- apps/worker/src/index.ts
- apps/web/src/app/api/projects/[id]/scenes/run/route.ts
- apps/web/src/app/api/projects/route.test.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-06.md (base checkout only)
## Change
- [ ] `sceneImage.ts`: payload `{ jobId, projectId, sceneId }`; loads `Scene` + its `characterSlugs`-matched `Character` rows (only those with `lockedAssetId` set — a scene referencing an unlocked character is skipped with a `JobEvent` warning `"CHARACTER_NOT_LOCKED"`, not a hard failure, so other scenes/characters aren't blocked, per §8.4's "pipeline never blocks on one failed asset" (D7)) + the locked `Asset`'s bytes from S3; builds the §7.2 prompt (`scene.imagePrompt` + style_block + per-character "Reference for {name_en}: keep this exact appearance." parts); computes `inputHash` the same way as Task 4; dedupe-checks `Asset(kind="SCENE_IMAGE", sceneId, inputHash)` first; else `runWithProviders` → normalize PNG → upload as `Asset(kind="SCENE_IMAGE")`, then `cropResizeToSize` to `VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER[project.layout].hfSpace480p` (the smaller/default tier — a later M5 task can add a 720p-tier processed variant when a real video provider is chosen) → upload as a second `Asset(kind="SCENE_IMAGE_PROCESSED")`; on success, `Scene.selectedImageId` is set to the `SCENE_IMAGE` asset's id if nothing is already selected (first generation auto-selects; a later manual `:select` call, M3 Task 7, can override) and `Scene.imageStatus = "SUCCEEDED"`
- [ ] `scenes/run/route.ts` POST: `requireProjectOwner`, body `{ stages: z.array(z.literal("image")) , ids: z.array(z.string()).optional() }` (`stages` is an array per §11's literal spec even though only `"image"` is implemented until M4/M5 add `"clip"`/`"audio"` — an unsupported stage value is a 400, not silently ignored), resolves to all-or-selected `Scene` rows, creates one `Job{type:"SCENE_IMAGE"}` + enqueue per scene (idempotency key `sha256("SCENE_IMAGE:${sceneId}")`), sets each selected scene's `imageStatus = "QUEUED"` first
- [ ] `index.ts`: `scene-image` queue's Worker callback now calls `processSceneImage`
## Test / evidence
integration test seeding a `Scene` + a locked `Character` (with a real S3 asset from a Task-4-style fixture), running the processor, asserting both `Asset` rows persisted (raw + processed, the processed one's dimensions matching `sizes.ts`'s table via a `sharp(...).metadata()` check), `Scene.imageStatus === "SUCCEEDED"`, `Scene.selectedImageId` auto-set; a second scene test with an **unlocked** character asserts the `"CHARACTER_NOT_LOCKED"` warning JobEvent and `Scene.imageStatus` left `"PENDING"` (not failed)
## Command
`pnpm --filter @storyreel/worker test && pnpm --filter @storyreel/web test`
## Proof
worker + web suites green
`pnpm --filter @storyreel/worker test && pnpm --filter @storyreel/web test`
## Done when
running `scenes/run {stages:["image"]}` for a project whose characters are all locked ends with a processed, correctly-sized `Asset` per scene and `Scene.imageStatus="SUCCEEDED"`; a scene with an unlocked character is skipped with a warning, not a failure.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-06.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m3-images-task6-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-06.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — this is the one condition that should actually stop the overnight autonomous run, since the Lead has no one to ask yet. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation (a fix for one task reopens another).
Agent: owner-2026-12-07-m3-images-t6
