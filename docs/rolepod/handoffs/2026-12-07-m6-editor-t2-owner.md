# Task 2: EDL assemble/save + music upload routes
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m6-editor.md · Spec: docs/spec/ARCHITECTURE.md §4.7 (ASSEMBLE_EDL), §5 (data model — `Project.edl`/`version`, `Asset`, staleness rule), §6.3 (fit strategy, point 3: scene-extend), §7 (media sizes), §9 (Editor & EDL — the EDL JSON shape, editor features, preview), §11 (API surface — `PUT /api/projects/:id/edl`), §15 (M6 scope). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M5 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`POST /api/projects/:id/edl/assemble` (builds the default EDL from Task 1's pure function and persists it), `PUT /api/projects/:id/edl` (saves an edited EDL with the same optimistic-locking pattern `PATCH /api/projects/:id` already established), and `POST /api/projects/:id/music/upload` (presigned manual music upload, `Asset(kind="MUSIC")`, mirroring the existing clip/image/audio upload routes).
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
Task 1 (`assembleEdl`, the `Edl` Zod schema)
## Read first
`apps/web/src/app/api/projects/[id]/route.ts`'s `PATCH` handler (the exact optimistic-locking pattern: `version` in the body, `prisma.project.update({where:{id, version}})`, `P2025` → `409 VERSION_CONFLICT`) and `apps/web/src/app/api/projects/[id]/scenes/[sid]/clip/upload/route.ts` (the presign + eager-`Asset`-create upload pattern, M5 Task 4) — both to be mirrored exactly, not reinvented.
/Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m6-editor/task-01.md
## Files allowed
- apps/web/src/app/api/projects/[id]/edl/route.ts
- route.test.ts
- apps/web/src/app/api/projects/[id]/edl/assemble/route.ts
- apps/web/src/app/api/projects/[id]/music/upload/route.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m6-editor/task-02.md (base checkout only)
## Change
- `edl/assemble/route.ts` (`POST`): `requireProjectOwner`; loads `Project` + `Scene[]` + `Asset[]` scoped to the project; calls `assembleEdl`; persists via `prisma.project.update({where:{id,version: currentVersion}, data:{edl, version:{increment:1}}})` (same conflict mapping as the sibling PATCH route — a concurrent assemble/save from another tab 409s, same semantics); returns `{edl, version, warnings}`.
- `edl/route.ts` (`PUT`): body `{edl, version}`; `edlSchema.safeParse(body.edl)` (400 on a malformed EDL); `requireProjectOwner`; same version-checked `prisma.project.update` as above; returns `{project}` or `409 VERSION_CONFLICT`.
- `music/upload/route.ts` (`POST`): same filename-validation `bodySchema` as the other upload routes; presigns `projects/{id}/music-uploads/{uuid}-{filename}`; creates `Asset(kind="MUSIC", source="MANUAL_UPLOAD", projectId, sceneId: null)` eagerly, same as the clip/audio upload routes.
## Test / evidence
route tests for all three — 200 + persisted-effect assertions (assemble produces a real `Project.edl` matching `assembleEdl`'s output; save with a stale `version` returns 409; music upload persists `Asset(kind="MUSIC")`), 404 cross-user, 404 for a malformed EDL on save.
## Command
`pnpm --filter @storyreel/web test && pnpm --filter @storyreel/web exec tsc --noEmit`
## Proof
web suite + typecheck clean
`pnpm --filter @storyreel/web test && pnpm --filter @storyreel/web exec tsc --noEmit`
## Done when
`POST .../edl/assemble` persists a real EDL built from current selected assets and increments `Project.version`; `PUT .../edl` round-trips an edited EDL and correctly 409s on a stale version; a manually uploaded music file becomes a selectable `MUSIC` asset.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m6-editor/task-02.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m6-editor-task2-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m6-editor/task-02.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m6-editor-t2
