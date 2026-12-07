# Task 6: Scene board audio UI
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m4-voice.md · Spec: docs/spec/ARCHITECTURE.md §4.6 (TTS + FIT_CHECK), §5 (data model), §6.1-6.3 (scene budget, text normalization, fit strategy), §8.1-8.3 (credential scheduler, error codes, fallback ladder), §11 (API surface), §15 (M4 scope); docs/spec/AGENT_PROMPTS.md §4 (VO Fitter prompt + schema). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M3 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`/projects/:id/scenes` gains, per scene: a "Generate audio"/"Regenerate" control, an `<audio>` player sourced from the asset-serving route, the SRT subtitle text shown alongside (not just the raw voiceover), retry (optionally editing the voiceover text first), manual-upload fallback, and a take-selector when more than one `AUDIO` asset exists.
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
Task 5 (the three audio routes)
## Read first
`SceneBoard.tsx`'s existing image-take rendering (the `<img src="/api/projects/:id/assets/:assetId">` pattern this task mirrors with an `<audio>` element instead), `page.tsx`'s existing scoped `Asset` query grouped by `sceneId` (widen the `kind` filter to include `AUDIO`/`SUBTITLE`, not just `SCENE_IMAGE`/`SCENE_IMAGE_PROCESSED`)
Handoff of Task 5 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m4-voice/task-05.md):
- Three routes added at `apps/web/src/app/api/projects/[id]/scenes/[sid]/audio/{retry,upload,select}/route.ts`, same shape/signature contract as the `image` slot's M3 Task 7 routes.
- `retry` body `{ editVoiceover?: string }`; always enqueues a fresh non-deduped `Job{type:"TTS"}` via `getTtsQueue()` with `forceRegenerate:true`.
- `upload` body `{ filename, mime }` (no `width`/`height`); presigns `projects/{id}/scenes/{sid}/audio-uploads/{uuid}-{filename}`; creates `Asset(kind="AUDIO", source="MANUAL_UPLOAD")` eagerly, versioned.
(cut - the rest is in the receipt)
## Files allowed
- apps/web/src/app/projects/[id]/scenes/SceneBoard.tsx
- apps/web/src/app/projects/[id]/scenes/page.tsx
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m4-voice/task-06.md (base checkout only)
## Change
- [ ] `page.tsx`: widen the existing per-scene `Asset` query's `kind` filter to also fetch `AUDIO` and `SUBTITLE` rows, pass through to `SceneBoard`
- [ ] `SceneBoard.tsx`: per scene, a "Generate audio"/"Regenerate" button (`POST .../scenes/run {stages:["audio"]}` for first-generation, same board-wide button Task 4 extends — or a per-scene call if simpler for this owner to wire; owner's choice, matching the existing per-character vs per-scene button granularity already in this file), an `<audio controls src="/api/projects/:id/assets/:assetId">` for the selected/latest `AUDIO` take, the `SUBTITLE` asset's text rendered as a caption line (fetched once via the asset-serving route, since SRT is small plain text — not re-presigned per keystroke), retry button (optional voiceover-edit field), upload fallback, take-selector among `AUDIO` assets when more than one exists
## Test / evidence
page follows the established E2E exemption (no dedicated test, `tsc --noEmit` floor)
## Command
`pnpm --filter @storyreel/web exec tsc --noEmit`
## Proof
typecheck clean
`pnpm --filter @storyreel/web exec tsc --noEmit`
## Done when
typecheck is clean; a manual run (Ship-time QA) generates audio for a scene, plays it, sees the SRT text, retries with an edited voiceover, and selects a different take with no console error.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m4-voice/task-06.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m4-voice-task6-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m4-voice/task-06.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m4-voice-t6
