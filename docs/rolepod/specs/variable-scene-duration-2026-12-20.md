# Variable Scene Duration and Multi-Clip Scenes Spec

Phase 3 of 3 in `docs/rolepod/maps/director-ai-expansion.md`. Built last, after Phase 1 (`form-simplification-2026-12-20.md`) and Phase 2 (`object-references-2026-12-20.md`) have landed.

## Goal
The director AI picks how long each scene runs, with no 5-second ceiling, so narration can read as one flowing script. Any scene longer than one provider clip plays as an ordered run of motion sub-clips under one continuous voiceover.

## User / actor
A Burmese-language video creator who generates a project's script, media and export. The director AI (the SCENE_SCRIPT LLM call) makes the duration and sub-clip decisions. The creator reviews and regenerates media per sub-clip on the scenes page.

## Non-goals
- **Phase 1 and Phase 2 work.** This phase depends on both. When the code was read on 2026-12-20, neither had merged and neither spec file existed. This spec assumes that by build time `Scene` and the SCENE_SCRIPT schema already carry Phase 1's per-scene narration/speaker field and Phase 2's `objectSlugs` / object list. Its own new names (`SceneSubClip`, `subClips`, `sub_clips`, `subClipId`, `imageSource`, `image_source`) must not collide with Phase 1 or Phase 2 names. Before `write-plan` runs, the plan reads the merged versions of `sceneScript.ts`, `sceneBatch.ts`, `storyPlan.ts` and `schema.prisma`.
- **Chaining clips from the last frame.** ARCHITECTURE.md §6.3's "chain a second clip, using the clip's last frame as the next image" is not built. A sub-clip's image is either the scene image or a fresh image, as already decided.
- **Per-sub-clip voiceover, multiple voices, or audio mixing.** Each scene keeps exactly one voiceover and one AUDIO take. The map has already decided on one narrator voice.
- **User-authored timing.** Users cannot add, remove, reorder or re-time sub-clips, and cannot type a scene duration on the scenes page. The director decides timing. Regenerating the script is the way to change it.
- **Crossfade transitions between sub-clips.** Sub-clips use hard cuts, matching renderEdl's current behavior.
- **Dropping deprecated columns** (`Scene.selectedClipId`, `Scene.clipStatus`, `Scene.motionPrompt`, `Scene.camera`). That is a later cleanup, after the project adopts real Prisma migrations.
- **Credential-rotation changes for the HF Space.** The map marks this as already working.
- **Live testing of fal / Replicate.** There are no live fal or Replicate credential rows, so their clip ceiling is assumed, not tested.

## Current behavior
Product: change.

Code read on 2026-12-20. Phases 1-2 are not merged yet.

- **Scene timing is fixed in code before any LLM runs.**
  - `apps/worker/src/processors/sceneScript.ts` and `apps/worker/src/processors/storyPlan.ts` each define their own `SCENE_SECONDS = 5`. This is a duplicated constant.
  - Both compute `sceneCount = Math.ceil(targetSeconds / SCENE_SECONDS)`.
  - The story plan's act outline must cover scenes `1..sceneCount`.
  - SCENE_SCRIPT writes scenes in chunks of 15 indices, with fixed `from..to` ranges.
- **The prompts state the 5-second limit.**
  - The SCENE_SCRIPT prompt says each scene becomes "~5 second clip (Wan 2.2)" and "`duration_sec ≤ 5`".
  - It asks for "one clear, complete sentence per scene", capped at `VO_MAX_UNITS_PER_SCENE` = 14 syllables. That constant is a per-5-second budget.
  - The story-plan prompt says "scenes of up to 5 seconds".
- **Duration and voiceover come from one call.** Each chunk makes a single `callWithRepair` call, with JSON schema `scene_batch`. That call returns `duration_sec`, `voiceover`, `image_prompt`, `motion_prompt` and `camera` for each scene. Duration and narration are written together, not by two separate calls.
- **Validation.**
  - `packages/core/src/schemas/sceneBatch.ts` rejects a `duration_sec` outside (0, 5], and the result goes to repair.
  - `sceneScript.ts` logs a `VO_BUDGET_EXCEEDED` warning when a scene's syllable count is above 14.
  - It logs a `DURATION_BUDGET_EXCEEDED` warning when the total duration falls outside ±5% of `targetSeconds`. Both are warnings, never rejections.
- **Data model** (`packages/db/prisma/schema.prisma`).
  - One `Scene` row holds one image, one motion clip and one audio: `selectedImageId` / `selectedClipId` / `selectedAudioId`, and `imageStatus` / `clipStatus` / `audioStatus`.
  - The scene also holds `motionPrompt` and `camera`.
  - `Asset` has `sceneId` as a plain string with no relation. Take versions are `Asset` rows of `kind` `SCENE_IMAGE`, `SCENE_IMAGE_PROCESSED`, `CLIP` or `AUDIO`, numbered by `version` per scene and kind.
  - Clips with `source = FALLBACK` are Ken Burns renders.
  - Schema changes have always gone through `prisma db push`. There is no migration history, as noted in `docs/STATUS.md` Known gaps.
- **Clip generation** (`apps/worker/src/processors/videoClip.ts`).
  - Makes one VIDEO_CLIP job per scene from `scene.selectedImageId`.
  - Asks the provider for `scene.durationSec`.
  - Rejects a probed duration more than 1.0 s away from that request (`OUTPUT_INVALID`, one retry).
  - Falls back to `renderKenBurns` once the provider ladder is exhausted.
  - Dedupes on `(sceneId, CLIP, inputHash)`.
  - Sets `Scene.selectedClipId` and `Scene.clipStatus`.
- **Clip chaining and retries.**
  - `apps/worker/src/index.ts` chains a VIDEO_CLIP job when a SCENE_IMAGE succeeds on a `STALE` scene.
  - It schedules one quota-reset retry per scene.
  - `SceneBoard.tsx` also chains on the client side.
- **Provider clip-length ceiling (an external constraint).**
  - The live HF Space `zerogpu-aoti/wan2-2-fp8da-aoti-faster` is the default in `HfSpaceVideoProvider.ts` and the only provider pool with live rows. Its `app.py`, fetched 2026-12-20, sets `MIN_FRAMES_MODEL = 8`, `MAX_FRAMES_MODEL = 80` and `FIXED_FPS = 16`. Its `duration_seconds` slider runs from 0.5 to 5.0, and the frame count is clamped to 9-81.
  - A request for more than 5.0 s is silently clamped to about 5 s. `videoClip.ts`'s ±1 s probe check would then reject it as `OUTPUT_INVALID`.
  - ARCHITECTURE.md §6.1 and §8.4 say the same: 81 frames at 16 fps, `duration_seconds` 0.5-5.0.
  - fal (`fal-ai/wan-i2v`) and Replicate (`wavespeedai/wan-2.2-i2v-fast`) host the same Wan model at "per 5-second clip" pricing (ARCHITECTURE.md D4). They were not tested live.
- **Ken Burns** (`packages/core/src/media/kenBurns.ts`).
  - Renders any `durationSec` correctly.
  - Its zoom is fixed: `zoom+0.0005` per frame, capped at 1.1. It reaches the cap after about 8.3 s at 24 fps and then holds still.
  - It always zooms in and ignores `camera`.
  - `MockVideoProvider` reuses it, so mock clips have real durations.
- **EDL assembly** (`packages/core/src/pipeline/assembleEdl.ts`).
  - Pure function that emits exactly one video, one voice and one subtitle entry per scene, from `selectedClipId` and `selectedAudioId`.
  - When `audio + 0.3 s` is longer than the clip, it sets 0.8x speed, then adds `freezeTailSec` so the clip covers the audio exactly.
  - Writes EDL `version: 3`.
  - `EdlVideoClip` (`packages/core/src/schemas/edl.ts`) already has `start`, `in`, `out`, `speed` and `freezeTailSec` per entry. `renderEdl.ts` hard-cut-concats every video entry in array order. So N entries per scene already fit the schema and the renderer.
  - `VO_PADDING_SEC = 0.3` is duplicated in `assembleEdl.ts` and `ttsFitCheck.ts`.
- **Consumers that break with N video entries per scene.**
  - The editor's `useEdlHistory.ts` (`recomputeStarts`, `createReorderScenesCommand`) assumes the video, voice and subtitle arrays line up one-to-one by index.
  - `EditorBoard.tsx` labels `video.length` as "scenes".
  - The subtitle rebuild for older EDLs in `apps/worker/src/processors/render.ts` maps `video[i]` to `scenes[i]`.
- **TTS fit** (`apps/worker/src/processors/ttsFitCheck.ts`).
  - Targets `scene.durationSec - 0.3`.
  - Sends `max_units: 14` to the VO-Fitter.
  - Writes a single SRT cue.
- **Other consumers of the one-clip-per-scene pointer.**
  - `zip.ts` exports one `clip.mp4` per scene.
  - `scenes/run/route.ts` fans out clip jobs per scene.
  - The `scenes/[sid]/clip/{retry,select,upload}` routes.
  - The PATCH in `scenes/[sid]/route.ts`, which marks things stale on image or motion edits.
  - The scenes-page `page.tsx`, which loads assets.
  - `SceneBoard.tsx`: one "Motion clip" section per card, with takes v1..vn. A "Regenerate all media by type" `<details>` that posts `{ stages: [stage], force: true }` to `scenes/run`. A banner reading "N motion clips are pan/zoom fallbacks", counted per scene, with no action button.

## Desired behavior
**Added**
- **Shared timing module.** One module in `@storyreel/core` replaces both `SCENE_SECONDS` constants and both `VO_PADDING_SEC` constants. It holds:
  - `PROVIDER_CLIP_MAX_SEC = 5`
  - `SUB_CLIP_MIN_SEC = 1`
  - `SCENE_MAX_SEC = 30`
  - `TARGET_AVG_SCENE_SEC = 8`
  - `MAX_SUB_CLIPS_PER_SCENE = 8`
  - `VO_PADDING_SEC = 0.3`
  - `VO_SYLLABLES_PER_SEC = 14 / 5`
  - `sceneCountFor(targetSeconds) = ceil(targetSeconds / TARGET_AVG_SCENE_SEC)`
  - `voMaxUnitsFor(durationSec) = round(durationSec × VO_SYLLABLES_PER_SEC)`
- **Sub-clips in the SCENE_SCRIPT output.** Each scene now carries an ordered `sub_clips` array (schema under Chosen approach). Each sub-clip has its own `duration_sec` (1-5 s), `motion_prompt` and `camera`. It also has `image_source`, either `"scene_image"` (reuse the scene's image with this sub-clip's camera move) or `"fresh"` (generate its own image). A fresh sub-clip carries its own English `image_prompt`. The director makes the choice per sub-clip. Sub-clip 1 is always `"scene_image"`.
- **A `SceneSubClip` row per sub-clip.** Each row has its own clip status, clip takes v1..vn and selected clip. A `"fresh"` sub-clip also has its own image status, image takes and selected image.
- **Scenes-page cards list sub-clips in order.** Each row shows:
  - order, duration and camera move;
  - an image-source badge ("Scene image" or "Own image"), plus the image takes and retry / upload controls for an "Own image" sub-clip;
  - clip takes with select, retry and upload;
  - a "Fallback zoom" badge when the selected clip is a Ken Burns fallback.

  The card's clip status summarizes all of its sub-clips, for example "2/3 clips ready".
- **"Generate again all fallback clips (N)" button.**
  - Appears in the existing fallback banner only when N > 0.
  - N is the number of sub-clips across the project whose selected clip has `source = FALLBACK`.
  - One click confirms, then queues a forced VIDEO_CLIP job for exactly those sub-clips.
  - The server finds the fallback sub-clips itself and does not trust a client-sent list.
  - Other clips are left alone.
- **Caption splitting.** When a scene's voiceover has more than one sentence (split on `။` for `my-MM` and on `. ! ?` otherwise), EDL assembly emits one subtitle cue per sentence. The cues split the voiced span in proportion to each sentence's syllable or word count. The last cue runs to the end of the scene. A one-sentence scene keeps one cue covering the whole scene, as today. Splitting is included because multi-sentence scenes would otherwise burn several lines of caption on screen at once (assumed).
- **Ken Burns follows the camera move.** When a sub-clip falls back to Ken Burns, the render follows that sub-clip's `camera`: `slow_push_in` zooms in, `slow_pull_out` zooms out, `pan_left` / `pan_right` drift on x, `tilt_up` / `tilt_down` drift on y, and `static` / `orbit_slight` zoom in slowly, as today. Consecutive fallback sub-clips that reuse the scene image therefore don't all repeat the same zoom-in (assumed).
- **Backfill for existing projects.** An idempotent backfill gives every existing scene exactly one sub-clip, built from its current motion prompt, camera, duration, selected clip and clip status, with image source "scene image". It also tags the scene's existing CLIP assets with that sub-clip. Existing projects keep working unchanged.

**Changed**
- **Scene count.** `ceil(targetSeconds / 5)` → `sceneCountFor(targetSeconds)`, an average of 8 s per scene. It applies to both STORY_PLAN (act coverage) and SCENE_SCRIPT (chunk indices).
- **Duration limits.** `duration_sec ∈ (0, 5]` per scene → scene `duration_sec ∈ [1, 30]`, with each sub-clip `duration_sec ∈ [1, 5]`. The sub-clip durations must add up to the scene `duration_sec` within ±0.25 s. The persisted `Scene.durationSec` is the sub-clip sum (assumed).
- **SCENE_SCRIPT prompt.**
  - The 5-second wording, "one sentence per scene" and the fixed 14-syllable cap are replaced.
  - Scenes vary in length to fit their idea, 1-30 s.
  - The voiceover may be several complete sentences forming one continuous passage, sized at about `VO_SYLLABLES_PER_SEC` syllables per second of `duration_sec`.
  - Every scene longer than 5 s must be split into sub-clips of at most 5 s.
  - The director chooses `scene_image` or `fresh` for each sub-clip.
  - Each chunk's input carries `target_seconds`, `seconds_used_so_far`, `remaining_seconds` and `remaining_scenes`, so the director can keep the total within ±5%.
  - All existing Burmese-quality rules stay.
- **STORY_PLAN prompt.** "~5-second clips" / "up to 5 seconds" → "scenes of varying length, about 8 s on average, 1-30 s each".
- **`VO_BUDGET_EXCEEDED`.** Compares against `voMaxUnitsFor(scene.duration_sec)` instead of 14.
- **TTS fit.** Still targets `scene.durationSec - VO_PADDING_SEC`, now with the scene's real, possibly long, duration. It sends `max_units: voMaxUnitsFor(scene.durationSec)`.
- **VIDEO_CLIP jobs.** One per sub-clip, not one per scene.
  - The job requests the sub-clip's `durationSec` (at most 5 s), so the ±1 s probe check keeps working.
  - The image comes from the scene's selected image for `SCENE_IMAGE` sub-clips, or from the sub-clip's own selected image for `FRESH` ones.
  - The dedupe key and the take versions are scoped to the sub-clip.
  - Quota-reset retries and image→clip chaining are scoped to the sub-clip.
  - A scene image success chains that scene's `SCENE_IMAGE` sub-clips. A fresh image success chains only its own sub-clip.
- **SCENE_IMAGE jobs.** These also run for `FRESH` sub-clips. They use the sub-clip's `image_prompt` with the scene's style block and the scene's character (and Phase 2 object) references. There is no per-sub-clip character list (assumed).
- **EDL assembly.**
  - Emits one video entry per sub-clip, in order, back to back, all sharing one voice entry. Each entry has `group: "scene-<index>"`.
  - The EDL becomes `version: 4`.
  - When the scene's total clip coverage is short of `audio + 0.3 s`, every sub-clip plays at 0.8x. If that is still short, the last sub-clip gets the remaining `freezeTailSec`.
- **Editor.** Reorder moves whole scene groups. Start times are recomputed per group, and each group's voice and subtitle cues follow its first video entry. The "N scenes" label counts groups. Trimming still applies to one entry. A v3 EDL with no `group` values works as before.
- **Older-EDL subtitle rebuild** (`render.ts`). Matches scenes by group instead of array index.
- **ZIP export.** Writes `clip-<order>.mp4` for each sub-clip's selected clip, plus `image-<order>.<ext>` for each fresh sub-clip image. The manifest lists the sub-clips (assumed).
- **Asset-list readers filter by sub-clip.** Any reader that lists a scene's SCENE_IMAGE takes filters on `subClipId = null`, so fresh sub-clip images never show up as scene-image takes. CLIP takes are listed by `subClipId`.
- **Clip routes.** `scenes/[sid]/clip/{retry,select,upload}` → `scenes/[sid]/subclips/[subId]/{retry,select,upload}`, plus `subclips/[subId]/image/{retry,select,upload}` for fresh images. A new `PATCH scenes/[sid]/subclips/[subId]` edits `motionPrompt` / `camera` / `imagePrompt` and marks that sub-clip's clip (and fresh image) stale. A scene-level image-prompt edit marks every `SCENE_IMAGE` sub-clip's clip stale.
- **`scenes/run`.** `stages: ["clip"]` fans out per sub-clip. The body adds an optional `subClipIds` and a `fallbackOnly: true` flag; the flag drives the new button.

**Removed**
- Both `SCENE_SECONDS` constants and the duplicate `VO_PADDING_SEC`, replaced by the shared module.
- The scene-level `motion_prompt` and `camera` fields from the SCENE_SCRIPT output. They move into each sub-clip.
- The old `scenes/[sid]/clip/*` routes. SceneBoard is their only caller.

## Success criteria
- A script for a 60-second `my-MM` project can include scenes longer than 5 s. Every persisted scene has 1..8 sub-clips with durations in [1, 5] that add up to `Scene.durationSec`, and sub-clip 1 has `imageSource = SCENE_IMAGE` — proven by: `pnpm --filter @storyreel/worker test -- sceneScript` (new case: a queued fixture with a 12 s scene split into 3 sub-clips persists 3 ordered `SceneSubClip` rows, and the fresh one has its `imagePrompt`).
- The scene-batch validation accepts a 12 s scene with valid sub-clips. It rejects, with a field-pathed message: a sub-clip longer than 5 s, a sub-clip sum more than 0.25 s off `duration_sec`, a first sub-clip with `image_source: "fresh"`, a `"fresh"` sub-clip with no `image_prompt`, and a scene longer than 30 s — proven by: `pnpm --filter @storyreel/core test -- sceneBatch`
- The scene count is `ceil(targetSeconds / 8)` in both STORY_PLAN and SCENE_SCRIPT, and the codebase has no `SCENE_SECONDS` symbol left — proven by: `pnpm --filter @storyreel/worker test -- storyPlan sceneScript` and `grep -rn "SCENE_SECONDS" apps packages --include='*.ts'` printing nothing.
- `VO_BUDGET_EXCEEDED` fires for a 10 s scene only above `round(10 × 2.8) = 28` syllables, and `DURATION_BUDGET_EXCEEDED` still fires outside ±5% — proven by: `pnpm --filter @storyreel/worker test -- sceneScript`
- TTS fit for a 20 s scene targets 19.7 s and sends `max_units: 56` to the VO-Fitter — proven by: `pnpm --filter @storyreel/worker test -- ttsFitCheck`
- Each sub-clip gets its own VIDEO_CLIP job. The job requests that sub-clip's duration, uses the scene image or its own image according to `imageSource`, and writes `Asset(kind=CLIP, subClipId)` with its own versioning. It sets only that sub-clip's `selectedClipId` / `clipStatus`. A Ken Burns fallback is stored with `source = FALLBACK` — proven by: `pnpm --filter @storyreel/worker test -- videoClip`
- A fresh sub-clip's image never appears among the scene's scene-image takes on the scenes page, and the scene's image never appears among the sub-clip's takes — proven by: `pnpm --filter @storyreel/worker test -- sceneImage` (asset `subClipId` tagging) and an observation in the Verify pass on the scenes page.
- Assembly of a 3-sub-clip scene produces 3 back-to-back video entries sharing `group: "scene-1"` and one voice entry at the scene start. When audio overruns, every sub-clip plays at 0.8x and only the last gets `freezeTailSec`. Scene start times accumulate correctly across scenes with different sub-clip counts. A 2-sentence voiceover produces 2 subtitle cues — proven by: `pnpm --filter @storyreel/core test -- assembleEdl`
- Reordering in the editor moves a whole multi-sub-clip scene and keeps its voice and captions aligned. A v3 EDL with no groups reorders as before — proven by: `pnpm --filter @storyreel/web test -- useEdlHistory`
- **End to end:** a mock-provider project whose script has one 12 s scene (sub-clips of 4 + 4 + 4 s, the third `fresh`) and one 5 s scene ends with 4 CLIP assets, each with its own `subClipId`. Its EDL has 4 ordered video entries. The exported MP4's probed duration equals the sum of the EDL's per-group effective durations within ±0.2 s — proven by: new `pnpm --filter @storyreel/worker test -- multiClipScene` (DB- and MinIO-backed, mock LLM/image/video/TTS, real ffmpeg render, then `probeVideo` on the RENDER asset).
- The "Generate again all fallback clips (N)" button appears only when N > 0. It queues forced VIDEO_CLIP jobs for exactly the N fallback sub-clips and leaves other sub-clips alone — proven by: `pnpm --filter @storyreel/web test -- scenes/run` (the `fallbackOnly` case), plus a scenes-page observation in the Verify pass.
- Ken Burns renders `slow_pull_out` as a zoom-out and `pan_left` as a horizontal drift, at the requested duration ±0.1 s — proven by: `pnpm --filter @storyreel/core test -- kenBurns`
- After the backfill, every existing scene has exactly one sub-clip that carries over its old selected clip and status. Its EDL assembles and exports with the same total duration as before. Running the backfill twice creates nothing new — proven by: a new backfill test under `pnpm --filter @storyreel/worker test -- backfillSubClips`
- The whole repo builds clean — proven by: `pnpm lint && pnpm test`

## Testing decisions
- **Seams to extend.**
  - Core, pure: `sceneBatch.test.ts` (sub-clip refinements), `assembleEdl.test.ts` (cases 1-5 rewritten over sub-clips, plus multi-sub-clip extend, groups and caption split), `edl.test.ts` (optional `group` field, v3 still parses), `kenBurns.test.ts` (camera variants and duration).
  - Worker, DB-backed: `sceneScript.test.ts`, `storyPlan.test.ts`, `ttsFitCheck.test.ts`, `videoClip.test.ts`, `sceneImage.test.ts`, `render.test.ts` (group-based subtitle rebuild), `zip.test.ts`.
  - Web: `useEdlHistory.test.ts`, `scenes/run/route.test.ts`, `edl/assemble/route.test.ts`, `scenes/[sid]/route.test.ts`.
  - Prior art is each file's existing cases. Keep their fixture and mock style: `MockLLMProvider.queueResult`, `MockVideoProvider`, and real Postgres and MinIO from docker.
- **New seams.**
  - `sceneTiming.test.ts` in core, for `sceneCountFor` / `voMaxUnitsFor` boundaries.
  - Route tests for the new `subclips/[subId]/*` routes, copied from the current `clip/*` route tests, which move over with them.
  - The backfill test.
  - The `multiClipScene` integration test, the only end-to-end seam. It covers the critical path: script → sub-clips → clips → assembly → export duration.
- **Edge cases with a criterion.** Sub-clip sum outside tolerance; a first sub-clip that is fresh; a fresh image missing when a clip runs (skip, not fail, as with today's `SCENE_IMAGE_NOT_READY`); a v3 EDL with no groups; re-running the backfill.
- **Race case (R4).** Two sub-clip VIDEO_CLIP jobs for the same scene finish at the same time. `videoClip.test.ts` runs two sub-clips of one scene concurrently and asserts that both `selectedClipId`s are set and the versions don't collide. Each job writes only its own `SceneSubClip` row, and versions are counted per `subClipId`.
- **UI.** The SceneBoard sub-clip list, image-source badges and the fallback button are observed once in the Verify / QA pass on a mock-provider project. There is no new permanent UI E2E.
- **Phase-end review:** the spec lens checks every Success criterion against the diff. It confirms `Scene.selectedClipId`, `Scene.clipStatus`, `Scene.motionPrompt` and `Scene.camera` have no remaining readers (grep) and that Phase 1 / Phase 2 fields compose without name collisions.

## Constraints
- **Build order.** Phases 1-2 must land first; this phase follows them in sequence and does not run as a parallel track, per the map's Ground rules. The plan reads their merged shapes of the shared files.
- **Stack.** Next.js web app, BullMQ worker, Prisma 5 / Postgres, vitest, ffmpeg. No new dependencies.
- **Schema changes stay additive.**
  - Apply them through `prisma db push`, as the project has always done. No migration history exists, and introducing it is out of scope (assumed).
  - No column is dropped and none needs `--accept-data-loss`.
  - The deprecated `Scene` columns stay physically, are written only as stated under Chosen approach, and are never read.
- **Rollback.** The schema change only adds things, so rolling back means reverting the code. The old code ignores the new table and the nullable columns. Scenes made after the change would show no selected clip under the old code until their clips are regenerated. This is acceptable because the app is local / dev only with no production deploy (`docs/STATUS.md`).
- **Provider ceiling.** No single VIDEO_CLIP request may ask for more than `PROVIDER_CLIP_MAX_SEC = 5` s. This is the verified HF Space limit, and the assumed fal/Replicate limit.
- **Shared file.** `sceneScript.ts` keeps all existing Burmese-quality prompt rules and `sceneBatch.ts` superRefine checks unchanged.

## High-risk surfaces
- **Database schema plus data backfill.** One new table, nullable columns on `Asset` and `Job`, and a backfill script. The script is idempotent, only inserts or updates the new fields, and deletes nothing. Rollback is described under Constraints.
- **Provider spend and quota.** The number of VIDEO_CLIP calls becomes Σ⌈scene duration / 5⌉ or more, versus ⌈target / 5⌉ today. Total generated seconds stay about equal to `targetSeconds`. Paid fal/Replicate charge per clip, so the clip count, and the cost, can rise by up to about 1.6x when scenes average 8 s and are split into shorter sub-clips. HF ZeroGPU quota is charged by GPU time, so it stays about the same. Fresh sub-clip images add image-generation calls. Accepting this cost increase is assumed, since it follows from the requested feature (assumed).
- **Bulk fallback regeneration.** It goes through the existing budget and concurrent-pipeline gates in `scenes/run`, with no new bypass.
- **Prompt injection.** No new LLM input surface. The story plan and user text stay data, and the existing rule 8 is kept.
- Not touched: auth, sessions, permissions, public external APIs, secrets.

## Chosen approach
**Approach C (pragmatic): a `SceneSubClip` table with additive-only schema changes, plus a group tag on EDL entries.** The lens comparison is under Rejected approaches.

**Prisma (additive):**
```prisma
enum SubClipImageSource {
  SCENE_IMAGE   // reuse the scene's selected image, different camera move
  FRESH         // own generated image
}

model SceneSubClip {
  id              String             @id
  sceneId         String
  scene           Scene              @relation(fields: [sceneId], references: [id], onDelete: Cascade)
  order           Int                // 1-based, contiguous per scene
  durationSec     Float              // [SUB_CLIP_MIN_SEC, PROVIDER_CLIP_MAX_SEC]
  motionPrompt    String
  camera          String             // cameraMoveSchema value
  imageSource     SubClipImageSource
  imagePrompt     String?            // non-null iff FRESH
  imageStatus     AssetStatus?       // non-null iff FRESH
  selectedImageId String?            // only for FRESH
  clipStatus      AssetStatus
  selectedClipId  String?
  @@unique([sceneId, order])
}
// Scene:  + subClips SceneSubClip[]
// Asset:  + subClipId String?   (plain string, same no-FK convention as Asset.sceneId)
// Job:    + subClipId String?
```

**Invariants**
- Every scene has 1..`MAX_SUB_CLIPS_PER_SCENE` sub-clips with orders 1..n.
- `Scene.durationSec` equals the sum of its sub-clips' `durationSec`.
- Sub-clip 1 is `SCENE_IMAGE`.
- Each VIDEO_CLIP job writes only its own `SceneSubClip` row. Writes are row-scoped, so concurrent sub-clip jobs never race on a shared field.
- Every CLIP asset has a `subClipId`. A SCENE_IMAGE or SCENE_IMAGE_PROCESSED asset has a `subClipId` only when it belongs to a FRESH sub-clip.
- When SCENE_SCRIPT runs again with `forceRegenerate`, each scene's sub-clip rows are deleted and recreated inside the existing persist transaction. Old assets keep their now-orphaned `subClipId` as history, the same way old assets are kept today.
- **Deprecated `Scene` columns.** `selectedClipId`, `clipStatus`, `motionPrompt` and `camera` are never read. SCENE_SCRIPT writes `motionPrompt`/`camera` = sub-clip 1's values, only because `motionPrompt` is non-null. `selectedClipId` is left null. `clipStatus` is set to `PENDING` or `STALE` only at script time.
- **Scene clip status is computed on read.** It comes from a pure core helper, `rollupClipStatus(subClips)`: FAILED if any failed, else RUNNING/QUEUED if any are, else SUCCEEDED if all succeeded or are MANUAL, else STALE/PENDING. It is never stored.

**LLM output (`scene_batch` scene item), strict JSON-schema mode.** Phase 1 and Phase 2 fields stay where they are. `motion_prompt` and `camera` leave the scene level.
```json
{ "index", "act", "duration_sec", "characters", "setting_slug", "voiceover",
  "image_prompt", "shot_type", "mood", "sfx_hint", "on_screen_text", "continuity_note",
  "sub_clips": [ { "order": 1, "duration_sec": 4.0,
                   "image_source": "scene_image" | "fresh",
                   "image_prompt": "string | null",
                   "motion_prompt": "string", "camera": "<cameraMoveSchema>" } ] }
```

**Zod (`sceneBatch.ts`)**
- `sceneBatchSubClipSchema = { order: int, duration_sec: number, image_source: enum["scene_image","fresh"], image_prompt: string|null, motion_prompt: string, camera: cameraMoveSchema }`.
- The `superRefine` replaces the `(0, 5]` check with:
  - scene `duration_sec ∈ [1, 30]`;
  - `sub_clips.length ∈ [1, 8]`;
  - orders exactly 1..n;
  - each sub-clip `duration_sec ∈ [1, 5]`;
  - `|Σ sub-clip duration_sec − duration_sec| ≤ 0.25`;
  - `sub_clips[0].image_source === "scene_image"`;
  - `image_prompt` non-empty exactly when `"fresh"`.
- Failures go to `callWithRepair`'s existing repair round.
- The persisted `Scene.durationSec` is the sub-clip sum.

**Scene count and budget**
- The scene count is still fixed in code before the LLM runs, as `sceneCountFor(targetSeconds)`. This keeps STORY_PLAN act coverage, the 15-scene chunking and index validation the same.
- The director spreads `targetSeconds` across that fixed number of scenes, guided per chunk by `remaining_seconds` / `remaining_scenes`.
- The ±5% `DURATION_BUDGET_EXCEEDED` check stays a warning, as today (assumed).
- `TARGET_AVG_SCENE_SEC = 8` (assumed): about 22 syllables of Burmese narration per scene, two to three short sentences, which answers the "bullet points" complaint without overly long scenes.
- `SCENE_MAX_SEC = 30` (assumed): about 84 syllables, as much narration as one still image plus camera moves can carry.
- `MAX_SUB_CLIPS_PER_SCENE = 8` (assumed): stops the director from over-cutting.
- `SUB_CLIP_MIN_SEC = 1` (assumed): shorter cuts flicker, and the HF Space minimum is 0.5 s.

**Provider ceiling**
- `PROVIDER_CLIP_MAX_SEC = 5`, verified against the live HF Space `app.py` (8-80 frames at 16 fps, `duration_seconds` 0.5-5.0, fetched 2026-12-20). Splitting a scene into sub-clips is therefore required whenever it runs longer than 5 s, whatever the director's stylistic preference.
- fal and Replicate are assumed to share the same ~5 s ceiling, because they host the same Wan 2.2 i2v model and ARCHITECTURE.md D4 prices them "per 5-second clip". Neither has a live credential to test (assumed).

**assembleEdl (still pure)**
- Takes `scenes` with nested `subClips` plus `assets`.
- For each scene: sort the sub-clips by `order` and resolve each one's selected clip. If any clip or the audio is missing, or has no duration, skip the scene with a warning, as today.
- Compute `C = Σ clip durations` and `R = audio + VO_PADDING_SEC`, then pick the speed:
  - `R ≤ C`: all at 1.0x.
  - `R ≤ C / 0.8`: all at 0.8x.
  - Otherwise: all at 0.8x, and the last entry gets `freezeTailSec = R − C / 0.8`.
- Video entries `v-scene-<i>-<order>` start back to back from the scene start. One voice entry `a-scene-<i>` sits at the scene start.
- Subtitle cues `s-scene-<i>-<k>` come from the caption split. Every entry carries `group: "scene-<i>"`.
- The cursor advances by the scene's effective duration. `version: 4`.

**EDL schema**
- Optional `group: z.string()` on the video, voice and subtitle entry schemas. This is a disclosed extension, documented the same way `freezeTailSec` is.
- An entry with no group is its own group, so v3 EDLs stay valid with no conversion.

**Captions.** A sentence split inside `assembleEdl`. Cue times are proportional to each sentence's share of `countBurmeseSyllables` (or of the words, for non-Burmese text) over `[sceneStart, sceneStart + audioDurationSec]`. The last cue extends to the scene end. No new data is stored.

**Ken Burns.** `renderKenBurns(image, { durationSec, width, height, camera? })` maps the camera move to a zoompan expression whose zoom or offset increment scales with the frame count, so the motion covers the whole clip. An omitted `camera` keeps today's expression.

**Fallback button.** `scenes/run` body `{ stages: ["clip"], force: true, fallbackOnly: true }`. The server selects the sub-clips whose `selectedClipId` asset has `source = FALLBACK` and enqueues forced jobs for them. The response returns the queued count. Planning hint: this part can be its own early task. It could even be built first against today's one-clip-per-scene model and then generalized once the sub-clips land. That is a planning choice, not a split of this spec.

## Rejected approaches
- **A (minimal): a `Scene.subClips Json` column plus `Asset.subClipIndex Int?`, with `Scene.selectedClipId` / `clipStatus` kept as stored rollups.**
  - Smallest diff, no new table.
  - Rejected for three reasons:
    1. Concurrent VIDEO_CLIP jobs for sub-clips of one scene would read, modify and write the same JSON, losing updates. The HF pool really does run several clips in parallel, across seven accounts.
    2. Without row identity, a script regeneration that changes the sub-clip count turns `subClipIndex` asset tags into wrong links.
    3. There is no typed Prisma access for per-sub-clip status and takes.
- **B (clean): the C model plus dropping `Scene.selectedClipId` / `clipStatus` / `motionPrompt` / `camera` after the backfill, and real Prisma relations from `Asset` to `Scene` / `SceneSubClip`.**
  - This is the boundary a maintainer would want.
  - Rejected for this phase because the drops are destructive under `prisma db push` (`--accept-data-loss`), and there is no migration history to roll back with.
  - Adding FK relations to `Asset` would also be a wider change touching every asset write.
  - The cost of choosing C: four dead `Scene` columns until a cleanup runs after real migrations are adopted. The cleanup is listed in the plan's follow-ups, not built here.
- **Pre-concatenating sub-clips into one scene-level composite CLIP asset, so EDL and editor stay one-entry-per-scene.** Rejected: it needs an extra ffmpeg pass and extra storage for every take change. It also hides sub-clips from the editor's trim tool and adds a third clip kind to keep in sync. The `group` tag gets the same alignment with a smaller change.
- **Letting the director choose the scene count freely.** Rejected: STORY_PLAN act coverage, 15-scene chunking and index validation all depend on a count fixed before the call. A count that floats per chunk would mean changing all three plus continuity handling. A fixed count with a varying length per scene gives the director enough room to pace.
- **Asking the provider for one long clip per scene.** Rejected: the HF Space caps at 5.0 s and silently clamps longer requests, and the Wan 2.2 hosts share the same model limit.

## Open questions
None. Every default above that the user has not confirmed is marked `(assumed)`. The fal/Replicate ceiling cannot be tested live and is not needed for approval, because the HF Space ceiling is verified. If a fal or Replicate credential is added later, the build or Verify pass runs one real 5 s request against it.
