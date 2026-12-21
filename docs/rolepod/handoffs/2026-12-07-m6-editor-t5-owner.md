# Task 5: Preview player
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m6-editor.md · Spec: docs/spec/ARCHITECTURE.md §4.7 (ASSEMBLE_EDL), §5 (data model — `Project.edl`/`version`, `Asset`, staleness rule), §6.3 (fit strategy, point 3: scene-extend), §7 (media sizes), §9 (Editor & EDL — the EDL JSON shape, editor features, preview), §11 (API surface — `PUT /api/projects/:id/edl`), §15 (M6 scope). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M5 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
A client-side HTML5 compositor inside the editor page that plays the assembled EDL back — video track (respecting `speed`/`freezeTailSec`), voice track, music track (ducked under voice when `duckUnderVoice`), and subtitle overlay (burned in as DOM text, not an actual render) — so a user can scrub and preview before export (M7).
## Tier
R2 (one file + test)
Workflow mode: lite (global)
## Blocked by
Task 3 (the editor shell)
## Read first
`packages/core/src/schemas/edl.ts` (Task 1 — the exact track shapes this player reads), the existing `<video controls src="/api/projects/:id/assets/:assetId">` pattern already used in `SceneBoard.tsx` (M5 Task 5) for how a signed asset URL is sourced from this app's own route, not a raw S3 URL.
Handoff of Task 3 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m6-editor/task-03.md):
- `Edl`, `EdlVideoClip`, `edlSchema` types/shape: `packages/core/src/schemas/edl.ts` (Task 1), consumed verbatim — no changes.
- `useEdlHistory`'s exported surface for any future task building on it: `useEdlHistory(initial: Edl): { state: Edl; dispatch(cmd: EdlCommand): void; undo(): void; redo(): void; canUndo: boolean; canRedo: boolean }`, plus `createReorderScenesCommand(fromIndex, toIndex)` and `createTrimClipCommand(clipId, from, to)` — both in `apps/web/src/app/projects/[id]/editor/useEdlHistory.ts`.
(cut - the rest is in the receipt)
## Files allowed
- apps/web/src/app/projects/[id]/editor/PreviewPlayer.tsx
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m6-editor/task-05.md (base checkout only)
## Change
- `PreviewPlayer.tsx`: one `<video>` element cycling through the video track's entries in order (advancing to the next entry on `ended` or at its computed `start + effectiveDuration`, where `effectiveDuration` accounts for `speed` and `freezeTailSec` — a frozen tail is simulated by pausing playback on the last frame for that many extra seconds, not a separate video element), one `<audio>` for the voice track (synced to the video's own timeline via `currentTime`, not its own independent clock), one `<audio>` for the music track with its `gainDb` applied via the Web Audio API's `GainNode` (ducked to a lower gain while the voice track is active when `duckUnderVoice` is set — a simple always-on reduction while any voice entry overlaps the current time, not real sidechain compression; that's FFmpeg's job at render time, M7), and a DOM-overlaid `<div>` showing the active subtitle cue's text styled per `subtitleStyles`. A single play/pause/scrub control drives all three media elements' `currentTime` together.
## Test / evidence
UI-only, E2E exemption, typecheck floor (no DOM media-timing logic is practically unit-testable without a real browser; Ship-time QA's manual pass is the actual verification, consistent with every prior UI-only task this project has shipped).
## Command
`pnpm --filter @storyreel/web exec tsc --noEmit`
## Proof
typecheck clean
`pnpm --filter @storyreel/web exec tsc --noEmit`
## Done when
typecheck is clean; a manual run (Ship-time QA) plays the assembled timeline through at least one scene boundary and one extended (0.8×/freeze) scene, hears music duck under voice, and sees the correct subtitle cue at the right time, with no console error.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m6-editor/task-05.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m6-editor-task5-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m6-editor/task-05.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m6-editor-t5
