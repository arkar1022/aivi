# Task 4: Media library + music + subtitle style panels
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m6-editor.md · Spec: docs/spec/ARCHITECTURE.md §4.7 (ASSEMBLE_EDL), §5 (data model — `Project.edl`/`version`, `Asset`, staleness rule), §6.3 (fit strategy, point 3: scene-extend), §7 (media sizes), §9 (Editor & EDL — the EDL JSON shape, editor features, preview), §11 (API surface — `PUT /api/projects/:id/edl`), §15 (M6 scope). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M5 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
Within the editor shell (Task 3): a media-library panel listing every project asset by kind (images, clips, audio, uploads) for swapping a track entry's `assetId`; an "add new media" action that turns a selected still image into a Ken Burns clip via a new route (so an image can become editor-usable video without a real provider call); a music-library panel (pick an uploaded `MUSIC` asset, set `gainDb` and `duckUnderVoice` on the music track); a subtitle-style editor (edit `subtitleStyles.default`'s font/size/color/outline/position, per §9's exact fields).
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
Task 3 (the editor shell + command stack), Task 2 (`music/upload`)
## Read first
`packages/core/src/media/kenBurns.ts` (`renderKenBurns`, M5 Task 2 — this task calls it directly, deliberately, not as a provider-ladder fallback) and `apps/web/src/app/api/projects/[id]/scenes/[sid]/clip/upload/route.ts` (the eager-`Asset`-create pattern for the new clip this route produces).
Handoff of Task 3 (full receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m6-editor/task-03.md):
- `Edl`, `EdlVideoClip`, `edlSchema` types/shape: `packages/core/src/schemas/edl.ts` (Task 1), consumed verbatim — no changes.
- `useEdlHistory`'s exported surface for any future task building on it: `useEdlHistory(initial: Edl): { state: Edl; dispatch(cmd: EdlCommand): void; undo(): void; redo(): void; canUndo: boolean; canRedo: boolean }`, plus `createReorderScenesCommand(fromIndex, toIndex)` and `createTrimClipCommand(clipId, from, to)` — both in `apps/web/src/app/projects/[id]/editor/useEdlHistory.ts`.
(cut - the rest is in the receipt)
/Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m6-editor/task-02.md
## Files allowed
- apps/web/src/app/api/projects/[id]/media/ken-burns/route.ts
- route.test.ts
- apps/web/src/app/projects/[id]/editor/MediaLibraryPanel.tsx
- apps/web/src/app/projects/[id]/editor/MusicPanel.tsx
- apps/web/src/app/projects/[id]/editor/SubtitleStylePanel.tsx
- apps/web/src/app/projects/[id]/editor/EditorBoard.tsx
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m6-editor/task-04.md (base checkout only)
## Change
- `media/ken-burns/route.ts` (`POST`): body `{assetId, durationSec}`; `requireProjectOwner`; loads the named `Asset` (must belong to this project, any image-bearing `kind`), fetches its bytes, calls `renderKenBurns(bytes, {durationSec, width, height})` (dimensions from the source image or the project's layout-appropriate size table, same as `videoClip.ts`'s own fallback-size logic), uploads the result and creates `Asset(kind="CLIP", source="FALLBACK", projectId, sceneId: null)` — a project-level media-library clip, not tied to any scene, available for manual drag-in.
- `MediaLibraryPanel.tsx`: lists assets grouped by `kind`; clicking one while a track entry is "armed for replace" sets that entry's `assetId` (a command on `useEdlHistory`'s stack); an "Add from image" button posts to `ken-burns/route.ts` and adds the result to the library list optimistically.
- `MusicPanel.tsx`: lists `MUSIC` assets (including ones just uploaded via Task 2's route — add an upload control here too, calling that same route); selecting one sets/creates the music-track entry; sliders for `gainDb` and a toggle for `duckUnderVoice`.
- `SubtitleStylePanel.tsx`: a form editing `edl.subtitleStyles.default`'s font/size/color/outline/position fields (§9's exact shape) — font choice limited to a short fixed list that includes "Noto Sans Myanmar" (§9/§10's own named font for correct Burmese shaping), not a free-text font field.
## Test / evidence
`media/ken-burns/route.test.ts` — 200 + persisted `Asset(kind="CLIP", source="FALLBACK")` with real fetchable S3 bytes, re-probed duration matches the requested `durationSec` (reuse `probeVideo` the same way M5's own tests do), 404 cross-user, 404 for a non-image asset. Panels are UI-only (E2E exemption, typecheck floor).
## Command
`pnpm --filter @storyreel/web test && pnpm --filter @storyreel/web exec tsc --noEmit`
## Proof
worker-adjacent web route suite + typecheck clean
`pnpm --filter @storyreel/web test && pnpm --filter @storyreel/web exec tsc --noEmit`
## Done when
a still image can become a selectable library clip via the Ken Burns route without touching any real video provider; a music upload is selectable and its ducking/gain settings persist into the EDL; subtitle style edits persist into `edl.subtitleStyles.default`; typecheck clean.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m6-editor/task-04.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m6-editor-task4-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m6-editor/task-04.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m6-editor-t4
