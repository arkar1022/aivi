# Task 3: VIDEO_CLIP processor + scenes/run "clip" stage
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m5-video.md · Spec: docs/spec/ARCHITECTURE.md §4.5 (VIDEO_CLIP), §5 (data model), §7 (media sizes), §8.1-8.4 (credential scheduler, error codes, fallback ladder, HF Space specifics), §11 (API surface), §15 (M5 scope); docs/spec/AGENT_PROMPTS.md §8 (Wan 2.2 motion defaults, negative prompt, camera-phrase map). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M4 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`scenes/run`'s `stages` array accepts `"clip"`; the processor (`videoClip.ts`) builds the AGENT_PROMPTS §8 motion prompt (scene's own `motionPrompt` + camera-phrase map + style) and §8's default negative prompt, fetches the scene's **processed** scene-image Asset (M3's `SCENE_IMAGE_PROCESSED`, already crop/resized to the video provider's input size), runs it through `runWithProviders` + `getVideoProviders` (Task 1), probes the result with `probeVideo` (Task 2) and rejects/retries a wrong-duration-or-0-byte clip as `OUTPUT_INVALID` (ARCHITECTURE's own edge-case checklist), falls back to `renderKenBurns` (Task 2) when every real provider in the ladder is exhausted, and persists `Asset(kind=CLIP)` + sets `Scene.clipStatus`/`selectedClipId`.
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
Task 1 (`getVideoProviders`), Task 2 (`probeVideo`, `renderKenBurns`)
## Read first
`apps/worker/src/processors/sceneImage.ts` (the exact RUNNING/SUCCEEDED/FAILED JobEvent + SSE-publish + S3-upload + dedupe/forceRegenerate pattern to repeat for clips, and its own `Scene.imageStatus="FAILED"`-on-error discipline M3/M4 both now follow proactively), AGENT_PROMPTS.md §8 (motion-prompt template + camera-phrase map + negative prompt, quoted in Change below), ARCHITECTURE.md §14's edge-case checklist line on 0-byte/wrong-duration clips
Handoff of Task 1 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m5-video/task-01.md):
- `getVideoProviders(prisma, deps?): Promise<VideoProvider[]>` (`apps/worker/src/providers/videoProviders.ts`) — `MOCK_PROVIDERS=true` → `[MockVideoProvider]` only, no DB/scheduler/decrypt touched; else `[...fal, ...replicate, ...hfSpace]`, each entry `id = "<provider>:<credentialRowId>"`.
- `VideoProvider.checkContract?(ctx): Promise<void>` — implemented only by `HfSpaceVideoProvider`; the `videoProviders.ts` wrapper forwards it (decrypt + delegate, no scheduler lease) for every wrapped provider, a safe no-op for fal/Replicate.
(cut - the rest is in the receipt)
/Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m5-video/task-02.md
## Files allowed
- apps/worker/src/processors/videoClip.ts
- videoClip.test.ts
- apps/worker/src/index.ts
- apps/web/src/app/api/projects/[id]/scenes/run/route.ts
- apps/web/src/app/api/projects/route.test.ts
- apps/web/src/lib/queueClient.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m5-video/task-03.md (base checkout only)
## Change
- [ ] `queueClient.ts`: add `getVideoQueue()`, same singleton shape as `getTtsQueue()` (optional `connection?: IORedis`, `createConnection()` only inside the `if (!queue)` branch — never a default-parameter expression, M3's own hard-won lesson)
- [ ] `scenes/run/route.ts`: widen `bodySchema.stages` to include `z.literal("clip")`; for scenes selected with `"clip"`, set `Scene.clipStatus="QUEUED"`, create+enqueue one `Job{type:"VIDEO_CLIP"}` per scene (idempotency key `sha256("VIDEO_CLIP:${sceneId}")`, or the `force`-suffixed variant + `forceRegenerate:true` payload when `force:true`, mirroring the `"audio"` stage's M4 Task 4 precedent exactly) onto `getVideoQueue()`
- [ ] `videoClip.ts`: payload `{jobId, projectId, sceneId, forceRegenerate?}`; loads `Scene` (needs `motionPrompt`, `camera`, `durationSec`, `selectedImageId`) + `Project` (for `layout`, `story.style_block`); requires the scene's `selectedImageId` to point at a `SCENE_IMAGE_PROCESSED` (or falls back to `SCENE_IMAGE` if no processed variant exists yet, same "keep the original" fallback M3's Task 6/7 already established) — a scene with no scene-image at all yet is skipped with a `JobEvent` warning `"SCENE_IMAGE_NOT_READY"` (same skip-not-fail shape as `sceneImage.ts`'s `CHARACTER_NOT_LOCKED`, per D7); builds `motionPrompt = \`${scene.motionPrompt} Camera: ${cameraPhrase(scene.camera)}. Smooth, subtle, natural motion, consistent character appearance, ${styleShort} animation.\`` (verbatim §8 template) and the verbatim §8 default negative prompt; computes `inputHash` (motionPrompt+negativePrompt+durationSec+selectedImageId, same sha256-join convention as Tasks 4/6 of M3) and dedupes against `Asset(kind=CLIP, sceneId, inputHash)` first (skipped when `forceRegenerate`); else `runWithProviders({jobKind:"video", ...})` against `getVideoProviders` — on every real provider exhausted (the ladder's own terminal `PROVIDER_UNAVAILABLE`/`QUOTA_EXHAUSTED` after all attempts), catches that specific exhaustion and calls `renderKenBurns` instead of rethrowing (§8.3's documented last resort, not a job failure); probes the chosen result (real or Ken-Burns) with `probeVideo`, rejecting/once-retrying a 0-byte or grossly-wrong-duration result as `OUTPUT_INVALID` (no third attempt, consistent with `runWithProviders`'s own single-repair convention); uploads `Asset(kind=CLIP, source="GENERATED"` or `"FALLBACK"` for the Ken-Burns path, matching `AssetSource`'s own enum value, `)`, sets `Scene.clipStatus="SUCCEEDED"` + `selectedClipId` auto-set if unset
- [ ] same RUNNING/SUCCEEDED/FAILED JobEvent + SSE-publish contract as `sceneImage.ts`/`ttsFitCheck.ts`, including `Scene.clipStatus="FAILED"` on a real (non-Ken-Burns-recoverable) error in the catch block, proactively — this milestone's processors have now twice built this correctly from the start; keep that streak
- [ ] `apps/worker/src/index.ts`: `video` queue's Worker now parses the payload and calls `processVideoClip`, with `concurrency: 4`
## Test / evidence
integration test (live Postgres/Redis/MinIO) seeding a `Scene` with a `SCENE_IMAGE_PROCESSED` asset, running the processor with `MOCK_PROVIDERS=true`, asserting `Asset(kind=CLIP, source="GENERATED")` persisted with real, fetchable S3 bytes and a non-empty `inputHash`, `Scene.clipStatus="SUCCEEDED"`; a second test forcing every mock provider to fail (via `queueError`) asserts the Ken-Burns fallback actually runs (`Asset(kind=CLIP, source="FALLBACK")`, probed duration matches `scene.durationSec`); a third proving `forceRegenerate` bypasses dedupe (mirroring M3/M4's own regression test for this); a fourth proving a scene with no scene-image yet is skipped with `"SCENE_IMAGE_NOT_READY"`, `clipStatus` left `"PENDING"`, not failed
## Command
`pnpm --filter @storyreel/worker test && pnpm --filter @storyreel/web test`
## Proof
worker + web suites green
`pnpm --filter @storyreel/worker test && pnpm --filter @storyreel/web test`
## Done when
running `scenes/run {stages:["clip"]}` for a project whose scenes have processed images ends with an `Asset(kind=CLIP)` per scene (real or Ken-Burns fallback) and `Scene.clipStatus="SUCCEEDED"`; a total-provider-failure scenario proves the Ken Burns fallback actually renders and uploads a valid clip rather than failing the job; `Scene.clipStatus` reaches `"FAILED"` only for a genuinely unrecoverable error, never for an exhausted-but-Ken-Burns-recovered one.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m5-video/task-03.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m5-video-task3-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m5-video/task-03.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m5-video-t3
