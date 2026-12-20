# Variable Scene Duration Plan (Phase 3 of 3)

**Goal:** Let SCENE_SCRIPT choose variable scene duration and per-sub-clip image/motion decisions, then carry those rows through image/clip generation, editing and export.
**Architecture:** Approach C from `docs/rolepod/specs/variable-scene-duration-2026-12-20.md`: additive `SceneSubClip` table, nullable `Asset.subClipId` / `Job.subClipId`, grouped EDL entries, and an idempotent existing-scene backfill.
**Stack:** Prisma/Postgres, Next.js, BullMQ, zod, vitest, ffmpeg. No new dependencies.

## Status
14/14 done · 0 running
- Task 1 — Additive sub-clip schema and idempotent backfill: done (`93137e8`)
- Task 2 — Shared scene timing module: done (`0c59e94`)
- Task 3 — Validate scene sub-clips in sceneBatch: done (`9a7985d`)
- Task 4 — Variable scene counts and director script contract: done (`1bdd0ef`)
- Task 5 — Fresh sub-clip scene image generation: done (`ec7607b`)
- Task 6 — Generate clips per sub-clip: done (`a5b1b0f`)
- Task 7 — TTS fit and shared padding: done (`0aa008c`)
- Task 8 — Grouped EDL and sentence captions: done (`46d8264`)
- Task 9 — Editor history and scene-group controls: done (`400ae9e`)
- Task 10 — Migrate clip routes and scene state APIs to sub-clips: done (`c5fcfc5`)
- Task 11 — Sub-clip scene board and fallback regeneration: done (`ee5ef14`)
- Task 12 — Export, ZIP and legacy subtitle rebuild: done (`22d9c34`)
- Task 13 — Camera-aware Ken Burns: done (`7078809`)
- Task 14 — Full-path integration and phase review: done (`a8a1800`)

## Source spec
`docs/rolepod/specs/variable-scene-duration-2026-12-20.md` (APPROVED), read in full. Phases 1 and 2 are present on `director-ai-expansion` through `88c372f`. Current scene prompt rules end at 10; Phase 3 adds after that without renumbering.

## Tasks

### Task 1: Additive sub-clip schema and idempotent backfill
- **Delivers:** Prisma `SubClipImageSource`, `SceneSubClip`, `Scene.subClips`, `Asset.subClipId`, `Job.subClipId`, client generation, additive DB push and repeatable backfill.
- **Blocked by:** none
- **Files:** `packages/db/prisma/schema.prisma`, `scripts/backfillSubClips.ts`, `apps/worker/src/processors/backfillSubClips.test.ts`
- **Read first:** current `Scene`, `Asset`, `Job` models and DB push conventions; spec Chosen approach and Success criteria.
- **Change:** Follow the spec's additive Prisma shape exactly. Backfill each existing scene to one order-1 `SCENE_IMAGE` row carrying old duration, motion prompt, camera, clip status and selected clip; tag old CLIP assets. Upsert/idempotency only; delete nothing.
- **Test / evidence:** first and second backfill runs produce exactly one row per scene and retain selected clip/status. Push without `--accept-data-loss`.
- **Command:** `pnpm --filter @storyreel/db exec prisma db push && pnpm --filter @storyreel/worker test -- backfillSubClips`
- **Owner:** rolepod-builder
- **Done when:** additive push and repeat-run test pass.

### Task 2: Shared scene timing module
- **Delivers:** shared timing constants/helpers and focused boundary tests.
- **Blocked by:** none
- **Files:** `packages/core/src/pipeline/sceneTiming.ts`, `packages/core/src/pipeline/sceneTiming.test.ts`, core exports
- **Read first:** core export conventions and spec Desired behavior.
- **Change:** Export `PROVIDER_CLIP_MAX_SEC=5`, `SUB_CLIP_MIN_SEC=1`, `SCENE_MAX_SEC=30`, `TARGET_AVG_SCENE_SEC=8`, `MAX_SUB_CLIPS_PER_SCENE=8`, `VO_PADDING_SEC=0.3`, `VO_SYLLABLES_PER_SEC=14/5`, `sceneCountFor(targetSeconds)=ceil(targetSeconds/8)`, `voMaxUnitsFor(durationSec)=round(durationSec*2.8)`.
- **Test / evidence:** boundary tests for helper values and rounding.
- **Command:** `pnpm --filter @storyreel/core test -- sceneTiming && pnpm --filter @storyreel/core exec tsc --noEmit`
- **Owner:** rolepod-builder
- **Done when:** tests/typecheck pass.

### Task 3: Validate scene sub-clips in sceneBatch
- **Delivers:** required `sub_clips` with duration/source/image/motion/camera validation, preserving Phase 1/2 validation.
- **Blocked by:** Task 2
- **Files:** `packages/core/src/schemas/sceneBatch.ts`, `packages/core/src/schemas/sceneBatch.test.ts`
- **Read first:** current full schema and spec's exact Zod rules.
- **Change:** Add `sceneBatchSubClipSchema`; scene duration [1,30], 1..8 sub-clips, contiguous orders, each duration [1,5], sum tolerance 0.25, first source `scene_image`, nonempty prompt iff fresh. Keep Phase 1/2 checks unchanged.
- **Test / evidence:** accept 12s valid case; reject overlong clip, bad sum, fresh first image, missing fresh prompt, and scene >30 with field paths.
- **Command:** `pnpm --filter @storyreel/core test -- sceneBatch && pnpm --filter @storyreel/core exec tsc --noEmit`
- **Owner:** rolepod-builder
- **Done when:** all cases pass.

### Task 4: Variable scene counts and director script contract
- **Delivers:** STORY_PLAN and SCENE_SCRIPT use shared scene count; SCENE_SCRIPT emits sub-clips, budget context, and duration-scaled VO; persists ordered rows.
- **Blocked by:** Tasks 1–3
- **Files:** `apps/worker/src/processors/storyPlan.ts`, `storyPlan.test.ts`, `sceneScript.ts`, `sceneScript.test.ts`
- **Read first:** current prompt rules 1–10, JSON schema, input builder, transaction, fixtures; spec Desired behavior.
- **Change:** Remove both `SCENE_SECONDS`; use `sceneCountFor`; update 5s wording and plan prompt to varying 1–30s/about 8s average. Add new HARD RULE 11 after existing rule 10. Pass target/used/remaining seconds and remaining scenes. Require and persist sub-clips transactionally, set scene duration to their sum, legacy motion/camera from first sub-clip, legacy clip pointer null/status PENDING or STALE. Scale VO warning with `voMaxUnitsFor`; preserve Phase 1/2 fields/rules.
- **Test / evidence:** queued 12s fixture persists 3 ordered sub-clips including fresh prompt; 60s scene count and VO/duration warnings; no `SCENE_SECONDS` remains.
- **Command:** `pnpm --filter @storyreel/worker test -- storyPlan sceneScript && pnpm --filter @storyreel/worker exec tsc --noEmit`
- **Owner:** rolepod-builder
- **Done when:** tests/typecheck pass and grep finds no `SCENE_SECONDS` in apps/packages TS.

### Task 5: Fresh sub-clip scene image generation
- **Delivers:** SCENE_IMAGE can target fresh sub-clips and tags generated assets with `subClipId`.
- **Blocked by:** Tasks 1, 4
- **Files:** `apps/worker/src/processors/sceneImage.ts`, `sceneImage.test.ts`, image enqueue/chaining wiring in worker index
- **Read first:** current joint character/object refs and image queue flow.
- **Change:** Fresh sub-clip uses its own image prompt plus scene style and references; scene image path remains unchanged. Update sub-clip image status/selection and tag fresh image assets. Scene image success chains only `SCENE_IMAGE` sub-clips; fresh image success chains its own clip.
- **Test / evidence:** fresh image tags and scene image asset filtering; existing zero-subclip behavior remains unchanged.
- **Command:** `pnpm --filter @storyreel/worker test -- sceneImage && pnpm --filter @storyreel/worker exec tsc --noEmit`
- **Owner:** rolepod-builder
- **Done when:** tests/typecheck pass.

### Task 6: Generate clips per sub-clip
- **Delivers:** VIDEO_CLIP uses a sub-clip's image source, duration, take sequence and row-scoped state.
- **Blocked by:** Tasks 1, 4, 5
- **Files:** `apps/worker/src/processors/videoClip.ts`, `videoClip.test.ts`, `apps/worker/src/index.ts`
- **Read first:** current videoClip processor, job payload, quota retry and success chaining.
- **Change:** Require subClipId; duration <=5; scene image or fresh image according to imageSource; dedupe/version by subClipId; write only that row's selectedClipId/clipStatus; fresh missing image skips; retries and chaining target sub-clips. Keep concurrent writes independent.
- **Test / evidence:** source/duration/tag/version/fallback plus concurrent same-scene sub-clip jobs.
- **Command:** `pnpm --filter @storyreel/worker test -- videoClip && pnpm --filter @storyreel/worker exec tsc --noEmit`
- **Owner:** rolepod-builder
- **Done when:** cases pass, no scene-level clip writes remain.

### Task 7: TTS fit and shared padding
- **Delivers:** duration-scaled VO fitter bounds and shared padding.
- **Blocked by:** Task 2
- **Files:** `apps/worker/src/processors/ttsFitCheck.ts`, `ttsFitCheck.test.ts`
- **Read first:** current fitter request and spec TTS criterion.
- **Change:** Use shared `VO_PADDING_SEC` and `voMaxUnitsFor(scene.durationSec)`; retain one audio/SRT per scene.
- **Test / evidence:** 20s targets 19.7s and max_units 56.
- **Command:** `pnpm --filter @storyreel/worker test -- ttsFitCheck && pnpm --filter @storyreel/worker exec tsc --noEmit`
- **Owner:** rolepod-builder
- **Done when:** pass.

### Task 8: Grouped EDL and sentence captions
- **Delivers:** EDL v4 groups and one video per sub-clip, shared voice, sentence captions, multi-clip timing.
- **Blocked by:** Tasks 1, 2, 6
- **Files:** `packages/core/src/schemas/edl.ts`, `edl.test.ts`, `packages/core/src/pipeline/assembleEdl.ts`, `assembleEdl.test.ts`
- **Read first:** current EDL v3 schema/assembly and exact Chosen approach.
- **Change:** Optional `group` on video/voice/subtitle; v3 remains valid. Assemble ordered sub-clips, use common speed decision (1x, else all 0.8x, freeze tail only last), grouped entries, sentence cues proportioned by syllable/word count, version 4.
- **Test / evidence:** 3 clips one voice, grouped starts, overrun behavior, 2 sentence cues, v3 parse.
- **Command:** `pnpm --filter @storyreel/core test -- edl assembleEdl && pnpm --filter @storyreel/core exec tsc --noEmit`
- **Owner:** rolepod-builder
- **Done when:** pass.

### Task 9: Editor history and scene-group controls
- **Delivers:** whole-scene group reorder, group-aware start recompute, group count label, v3 behavior retained.
- **Blocked by:** Task 8
- **Files:** `apps/web/src/app/projects/[id]/editor/useEdlHistory.ts`, `useEdlHistory.test.ts`, `EditorBoard.tsx`
- **Read first:** existing history commands and video.length consumers.
- **Change:** Treat group entries atomically; voice/caption follow group start; label group count as scenes; trimming still targets one entry.
- **Test / evidence:** reorder multi-clip group and v3 ungrouped case.
- **Command:** `pnpm --filter @storyreel/web test -- useEdlHistory && pnpm --filter @storyreel/web exec tsc --noEmit`
- **Owner:** rolepod-builder
- **Done when:** pass.

### Task 10: Migrate clip routes and scene state APIs to sub-clips
- **Delivers:** subclip PATCH, clip retry/select/upload, fresh image retry/select/upload; remove old clip route paths and scope assets by subClipId.
- **Blocked by:** Tasks 1, 6
- **Files:** scene `[sid]` routes, new `subclips/[subId]` routes and tests, scenes page data selection, scenes/run route/test.
- **Read first:** current scene/clip routes and run fanout.
- **Change:** Move old clip routes to `subclips/[subId]`; add image routes for fresh sub-clips; edit motion/camera/imagePrompt and mark correct states stale. Scene prompt edit stales scene-image sub-clip clips. `scenes/run` adds `subClipIds`, per-subclip fanout and server-selected `fallbackOnly` jobs; responses return queued count.
- **Test / evidence:** auth/ownership and route behavior; fallbackOnly queues exactly selected fallback rows.
- **Command:** `pnpm --filter @storyreel/web test -- subclips scenes/run scenes` && `pnpm --filter @storyreel/web exec tsc --noEmit`
- **Owner:** rolepod-builder
- **Done when:** all route tests pass and old clip endpoints have no callers.

### Task 11: Sub-clip scene board and fallback regeneration
- **Delivers:** ordered sub-clip cards, image source/takes controls, clip takes and fallback badge/button.
- **Blocked by:** Task 10
- **Files:** scenes page and `SceneBoard.tsx`
- **Read first:** current scene card and media take components.
- **Change:** Render ordered sub-clips, image source badges, fresh image controls, clip controls; summarize readiness; show `Generate again all fallback clips (N)` only for N>0, confirm then post `{ stages:["clip"], force:true, fallbackOnly:true }`.
- **Test / evidence:** typecheck plus Verify UI observation.
- **Command:** `pnpm --filter @storyreel/web exec tsc --noEmit`
- **Owner:** rolepod-builder
- **Done when:** all requested controls are present and verified once.

### Task 12: Export, ZIP and legacy subtitle rebuild
- **Delivers:** grouped subtitle rebuild and all selected sub-clip media in ZIP.
- **Blocked by:** Tasks 1, 8
- **Files:** `apps/worker/src/processors/render.ts`, `render.test.ts`, `zip.ts`, `zip.test.ts`
- **Read first:** current legacy rebuild and ZIP scene asset selection.
- **Change:** Match scenes by EDL group; ZIP emits `clip-<order>.mp4` and fresh `image-<order>.<ext>`, manifest lists sub-clips. Scene image take listings filter subClipId null.
- **Test / evidence:** group mapping and multi-clip ZIP fixture.
- **Command:** `pnpm --filter @storyreel/worker test -- render zip && pnpm --filter @storyreel/worker exec tsc --noEmit`
- **Owner:** rolepod-builder
- **Done when:** pass.

### Task 13: Camera-aware Ken Burns
- **Delivers:** duration-scaled camera motion for all supported camera moves.
- **Blocked by:** Task 6
- **Files:** `packages/core/src/media/kenBurns.ts`, `kenBurns.test.ts`
- **Read first:** current zoompan expression and cameraMoveSchema.
- **Change:** Implement push/pull zoom and horizontal/vertical pans; static/orbit retain slow zoom; omitted camera preserves old expression.
- **Test / evidence:** pull-out and pan-left pixel/motion tests, duration ±0.1s.
- **Command:** `pnpm --filter @storyreel/core test -- kenBurns && pnpm --filter @storyreel/core exec tsc --noEmit`
- **Owner:** rolepod-builder
- **Done when:** pass.

### Task 14: Full-path integration and phase review
- **Delivers:** end-to-end multi-clip coverage and clean full-phase review.
- **Blocked by:** Tasks 1–13
- **Files:** new `apps/worker/src/processors/multiClipScene.test.ts` and any narrowly required fixtures.
- **Read first:** full spec Success criteria and final diff.
- **Change:** Exercise 12s scene (4+4+4, third fresh), 5s scene, four clip assets, grouped EDL and exported duration. Run full suites and typechecks, then fresh spec and standards reviews. Verify `Scene.selectedClipId`, `clipStatus`, `motionPrompt`, `camera` have no readers.
- **Test / evidence:** full tests and manual scenes-page observation; note ffmpeg environment failure only if encountered.
- **Command:** `pnpm --filter @storyreel/worker test -- multiClipScene && pnpm lint && pnpm test`
- **Owner:** rolepod-builder
- **Done when:** every success criterion is checked and review has no blocker/major.

## Parallel layout
Sequential: one owner, one checkout, task-number order. Shared scene schema/prompt and processor files are deliberately not parallelized.

## Failure policy
Follow the spec's failure policy: reproduce, make the smallest fix, rerun the same command; verify type errors in the commit before the current change before calling them pre-existing. Stop on a destructive schema prompt; never use `--accept-data-loss`. Do not change unrelated uncommitted files.

## Risks
Provider cost can rise with more clip requests and fresh images. Provider requests remain at or below 5 seconds. Schema changes are additive; rollback is code-only. Existing scenes require the idempotent backfill before the new UI/export path.

## Changes during build
- Task 1 — `93137e8` — COMPLETED; additive schema push and idempotent backfill test passed.
- Task 2 — `0c59e94` — COMPLETED; shared timing helpers and tests passed.
- Task 3 — `9a7985d` — COMPLETED; sub-clip schema validation and tests passed.
- Task 1 (`93137e8`): COMPLETED gate: no record -> docs/rolepod/tasks/2026-12-20-variable-scene-duration/task-01.md

- Task 2 (`0c59e94`): COMPLETED gate: no record -> docs/rolepod/tasks/2026-12-20-variable-scene-duration/task-02.md

- Task 3 (`9a7985d`): COMPLETED gate: no record -> docs/rolepod/tasks/2026-12-20-variable-scene-duration/task-03.md

- Task 4 (`1bdd0ef`): COMPLETED — picked up and finished the prior incomplete pass gate: no record -> docs/rolepod/tasks/2026-12-20-variable-scene-duration/task-04.md

- Task 5 (`ec7607b`): COMPLETED gate: soft · tests 46 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-20-variable-scene-duration/task-05.md

- Task 11 (`ee5ef14`): COMPLETED (fixed a typecheck error left from the prior pass) gate: no record -> docs/rolepod/tasks/2026-12-20-variable-scene-duration/task-11.md

- Task 12 (`22d9c34`): COMPLETED; also fixed the pre-existing render.test.ts failure gate: soft · tests 77 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-20-variable-scene-duration/task-12.md

- Task 13 (`7078809`): COMPLETED gate: soft · tests 51 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-20-variable-scene-duration/task-13.md

- Task 14 (`a8a1800`): COMPLETED — all 14 tasks of this plan now built gate: soft · tests 51 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-20-variable-scene-duration/task-14.md

