# Task 3: Timeline/editor UI shell
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m6-editor.md · Spec: docs/spec/ARCHITECTURE.md §4.7 (ASSEMBLE_EDL), §5 (data model — `Project.edl`/`version`, `Asset`, staleness rule), §6.3 (fit strategy, point 3: scene-extend), §7 (media sizes), §9 (Editor & EDL — the EDL JSON shape, editor features, preview), §11 (API surface — `PUT /api/projects/:id/edl`), §15 (M6 scope). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M5 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`/projects/:id/editor` — a new page rendering the project's EDL as a scene-ordered timeline: drag to reorder scenes, trim handles (adjust a video-track entry's `in`/`out`), an "Assemble" button (calls Task 2's assemble route when no EDL exists yet or the user wants to rebuild it from current selections), autosave with optimistic locking (debounced `PUT .../edl`, a `409 VERSION_CONFLICT` shows a non-destructive "someone else changed this, reload?" notice rather than silently overwriting), and an undo/redo command stack over local edits (reorder/trim are the two command types this task implements; later tasks' edits — media swap, music, subtitles — extend the same stack).
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
Task 2 (the assemble/save routes)
## Read first
`apps/web/src/app/projects/[id]/scenes/page.tsx` + `SceneBoard.tsx` (the established server-page-fetches/client-component-renders split, and the existing project-wide SSE subscription pattern — widen or reuse it so a RENDER/EXPORT job elsewhere doesn't need to touch this page, out of scope for M6), `packages/core/src/schemas/edl.ts` (Task 1's schema — the exact shape this UI reads/writes).
/Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m6-editor/task-02.md
## Files allowed
- apps/web/src/app/projects/[id]/editor/page.tsx
- apps/web/src/app/projects/[id]/editor/EditorBoard.tsx
- apps/web/src/app/projects/[id]/editor/useEdlHistory.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m6-editor/task-03.md (base checkout only)
## Change
- `page.tsx`: server component; loads `Project` (for `edl`, `version`, `layout`) + `Scene[]` + `Asset[]` (same scoped query style as `scenes/page.tsx`); passes to `EditorBoard`.
- `EditorBoard.tsx`: client component. If `project.edl` is null, show an "Assemble timeline" call-to-action calling `POST .../edl/assemble`. Once an EDL exists: render the video track as an ordered list of scene clips (poster frame via the asset-serving route, or a simple colored block with the scene index + duration if no thumbnail is readily available — don't invent a thumbnail-generation pipeline for this task); drag-and-drop reorder (reordering the `video`/`voice`/`subtitle` track arrays together, keeping them scene-aligned); trim handles on each video-track entry adjusting `in`/`out` (clamped to the underlying clip's real duration, read from the `CLIP` asset); every local edit pushes onto `useEdlHistory`'s command stack (undo/redo buttons) and schedules a debounced autosave (`PUT .../edl` with the current in-memory EDL + the last-known `version`); a `409` response shows a dismissible "this project was edited elsewhere" banner and refuses to autosave again until the user reloads.
- `useEdlHistory.ts`: a small command-stack hook — `{ state, dispatch(command), undo(), redo(), canUndo, canRedo }`; each command is a pure `(edl) => edl` transform plus its inverse, so undo/redo never need the server.
## Test / evidence
this is a UI-only page; this project's established E2E exemption applies (Ship-time QA covers it manually, per M5 Task 5's precedent). The floor is a clean typecheck. `useEdlHistory.ts`'s command-stack logic (pure, no DOM) gets a real unit test, since it's exactly the kind of isolable pure logic this project's testing convention already covers outside the UI-exemption (same reasoning M4's `fitStrategy.ts` got a pure-function test despite living inside a UI-adjacent feature).
## Command
`pnpm --filter @storyreel/web exec tsc --noEmit && pnpm --filter @storyreel/web test -- useEdlHistory`
## Proof
typecheck clean, history-hook unit test passes
`pnpm --filter @storyreel/web exec tsc --noEmit && pnpm --filter @storyreel/web test -- useEdlHistory`
## Done when
typecheck is clean; `useEdlHistory`'s undo/redo is unit-tested; a manual run (Ship-time QA) assembles a timeline, reorders two scenes, trims a clip, undoes both, and sees autosave correctly reflect each state with no console error.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m6-editor/task-03.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m6-editor-task3-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m6-editor/task-03.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m6-editor-t3
