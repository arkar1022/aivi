# Task 5: Scene board video UI
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m5-video.md · Spec: docs/spec/ARCHITECTURE.md §4.5 (VIDEO_CLIP), §5 (data model), §7 (media sizes), §8.1-8.4 (credential scheduler, error codes, fallback ladder, HF Space specifics), §11 (API surface), §15 (M5 scope); docs/spec/AGENT_PROMPTS.md §8 (Wan 2.2 motion defaults, negative prompt, camera-phrase map). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M4 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`/projects/:id/scenes` gains, per scene: a "Generate clip"/"Regenerate" control (sending `force` once a take already exists, learning M4's own track-end-review finding directly this time), a `<video controls>` player sourced from the asset-serving route, retry, manual-upload fallback, and a take-selector when more than one `CLIP` asset exists.
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
Task 4 (the three clip routes)
## Read first
`SceneBoard.tsx`'s existing audio-take UI (M4 Task 6 — the `<audio controls src="/api/projects/:id/assets/:assetId">` pattern this task mirrors with a `<video>` element instead, and critically, the `force: audioTakes.length > 0` fix the M4 track-end review had to add after the fact — build the clip button with `force` from the start, not after a review catches it), `page.tsx`'s existing scoped `Asset` query (widen the `kind` filter to include `CLIP`)
Handoff of Task 4 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m5-video/task-04.md):
`Scene.selectedClipId` is now settable via `clip/select`; `clip/retry` always produces a fresh `VIDEO_CLIP` Job (never deduped) with `forceRegenerate: true`; `clip/upload` creates `Asset(kind="CLIP", source="MANUAL_UPLOAD")` rows eagerly at presign time, before the object exists in storage — any downstream consumer must tolerate an `Asset` row whose `storageKey` object may not yet exist.
## Files allowed
- apps/web/src/app/projects/[id]/scenes/SceneBoard.tsx
- apps/web/src/app/projects/[id]/scenes/page.tsx
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m5-video/task-05.md (base checkout only)
## Change
- [ ] `page.tsx`: widen the per-scene `Asset` query's `kind` filter to also fetch `CLIP` rows, pass through to `SceneBoard`
- [ ] `SceneBoard.tsx`: per scene, a "Generate clip"/"Regenerate" button sending `{stages:["clip"], ids:[scene.id], force: clipTakes.length > 0}` (the M4 lesson, applied proactively), a `<video controls src="/api/projects/:id/assets/:assetId">` for the selected/latest `CLIP` take, retry button (`POST .../clip/retry`, no edit field), upload fallback, take-selector among `CLIP` assets when more than one exists; widen the project-wide SSE filter to also refresh on `type === "VIDEO_CLIP"`
## Test / evidence
page follows the established E2E exemption (no dedicated test, `tsc --noEmit` floor)
## Command
`pnpm --filter @storyreel/web exec tsc --noEmit`
## Proof
typecheck clean
`pnpm --filter @storyreel/web exec tsc --noEmit`
## Done when
typecheck is clean; a manual run (Ship-time QA) generates a clip for a scene, plays it, retries, and selects a different take with no console error; clicking "Regenerate" (not just "Generate") actually produces a new take, not a silent no-op.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m5-video/task-05.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m5-video-task5-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m5-video/task-05.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m5-video-t5
