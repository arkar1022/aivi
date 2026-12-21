# Task 5: Export options UI
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m7-export.md · Spec: docs/spec/ARCHITECTURE.md §4.7-4.8 (ASSEMBLE_EDL recap, RENDER/ZIP), §5 (data model — `Asset(kind=RENDER|ZIP)`, `Job(type=RENDER|ZIP)`), §9 (render line: "FFmpeg filtergraph built from EDL — concat/xfade for video, adelay+amix for voice, sidechaincompress for ducking, ass filter for subtitles... Always test Burmese subtitle shaping"), §10 (Export: full-video encode settings, raw ZIP layout, large-ZIP streaming+notify), §11 (API surface — `POST /api/projects/:id/export {type, options}`), §15 (M7 scope). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M6 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
An export panel (within `/projects/:id/editor`, alongside M6's existing panels, or its own small section on that same page — this task's own call, disclosed in its decision brief) offering resolution/burn-subtitles/include-music options, "Export MP4" and "Export ZIP" buttons, SSE-driven progress (reusing the project-wide SSE subscription every prior milestone's UI already has, widened to refresh on `RENDER_READY`/`ZIP_READY`/`"RENDER_FAILED"`/`"ZIP_FAILED"`), and a download link for the finished `Asset(kind=RENDER|ZIP)` via the existing `/api/projects/:id/assets/:assetId` signed-URL route (no new download route needed).
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
Task 3 (the `mp4` export path), Task 4 (the `zip` export path)
## Read first
`apps/web/src/app/projects/[id]/editor/MusicPanel.tsx` (the presign-upload-and-POST pattern this task's export buttons mirror in spirit, though export is a plain `POST` with no upload step), `EditorBoard.tsx`'s existing SSE `onmessage` filter (widen it, following the exact precedent set when `"VIDEO_CLIP"` was added in M5).
/Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m7-export/task-03.md
/Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m7-export/task-04.md
## Files allowed
- apps/web/src/app/projects/[id]/editor/ExportPanel.tsx
- apps/web/src/app/projects/[id]/editor/EditorBoard.tsx
- apps/web/src/app/projects/[id]/editor/page.tsx
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m7-export/task-05.md (base checkout only)
## Change
- `ExportPanel.tsx`: a resolution `<select>` (§7's documented export sizes per layout — 1920×1080/1280×720 landscape, 1080×1920/720×1280 portrait, 1080×1080 square), checkboxes for "Burn subtitles" and "Include music" (both default true), two buttons POSTing to `/api/projects/:id/export` with `{type, options}`; while a job is in flight, shows a progress/pending state (driven by the SSE event, not polling); on `RENDER_READY`/`ZIP_READY`, shows a download link (`/api/projects/:id/assets/:assetId` for the new Asset's id, read from the JobEvent's own `data.assetId` or a lightweight refetch of the project, whichever this task's own read of the available JobEvent payload makes simpler); on a `_FAILED` event, shows an inline error.
- `EditorBoard.tsx`: mounts `ExportPanel`; widens the SSE filter to also refresh on `message.type === "RENDER"` / `"ZIP"` (matching whatever `type` field `render.ts`/`zip.ts`'s own `publisher.publishJobProgress` calls actually send — check the exact `type` string convention `videoClip.ts` used for `"VIDEO_CLIP"` and mirror it, don't invent a different casing/shape).
## Test / evidence
UI-only, this project's established E2E exemption applies (Ship-time QA covers it manually). The floor is a clean typecheck.
## Command
`pnpm --filter @storyreel/web exec tsc --noEmit`
## Proof
typecheck clean
`pnpm --filter @storyreel/web exec tsc --noEmit`
## Done when
typecheck is clean; a manual run (Ship-time QA) exports both an MP4 and a ZIP for a project with an assembled timeline, sees SSE-driven progress and a working download link for each, and sees a clear error state if either export is attempted before its own prerequisite (an EDL, for MP4) is met.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m7-export/task-05.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m7-export-task5-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m7-export/task-05.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m7-export-t5
