# Task 3: RENDER job processor + export route (MP4 path)
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m7-export.md · Spec: docs/spec/ARCHITECTURE.md §4.7-4.8 (ASSEMBLE_EDL recap, RENDER/ZIP), §5 (data model — `Asset(kind=RENDER|ZIP)`, `Job(type=RENDER|ZIP)`), §9 (render line: "FFmpeg filtergraph built from EDL — concat/xfade for video, adelay+amix for voice, sidechaincompress for ducking, ass filter for subtitles... Always test Burmese subtitle shaping"), §10 (Export: full-video encode settings, raw ZIP layout, large-ZIP streaming+notify), §11 (API surface — `POST /api/projects/:id/export {type, options}`), §15 (M7 scope). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M6 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`apps/worker/src/processors/render.ts` — the real `RENDER` job processor (replacing the `render` queue's no-op), loading the project's `Project.edl`, resolving each referenced `Asset`'s bytes from S3, calling `renderEdl` (Task 2), uploading the result as `Asset(kind=RENDER)`, and `POST /api/projects/:id/export` (the `type: "mp4"` path; the `type: "zip"` path is Task 4's addition to the same route) enqueuing one `RENDER` job.
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
Task 2 (`renderEdl`)
## Read first
`apps/worker/src/processors/videoClip.ts` (the exact RUNNING/SUCCEEDED/FAILED JobEvent + SSE-publish + S3-upload pattern to repeat, including the `Scene.clipStatus="FAILED"`-on-error discipline generalized here to `Job.status`/a `RENDER_FAILED` JobEvent since this job is project-scoped, not scene-scoped), `apps/web/src/app/api/projects/[id]/scenes/run/route.ts` (the enqueue-with-idempotency-key pattern to mirror for a project-scoped job instead of a per-scene one).
/Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m7-export/task-02.md
## Files allowed
- apps/worker/src/processors/render.ts
- render.test.ts
- apps/worker/src/index.ts
- apps/web/src/app/api/projects/[id]/export/route.ts
- route.test.ts
- apps/web/src/lib/queueClient.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m7-export/task-03.md (base checkout only)
## Change
- `queueClient.ts`: `getRenderQueue()`, same `connection?: IORedis`/`if (!queue)` singleton shape every prior queue getter uses.
- `export/route.ts` (`POST`): body `{type: "mp4"|"zip", options?: {resolution?, burnSubtitles?, includeMusic?}}` (zod-validated); `requireProjectOwner`; for `type: "mp4"`: requires `Project.edl` to already exist (400 if not — "assemble a timeline first", same user-facing-error-before-job-creation discipline every other route uses), creates+enqueues one `Job{type:"RENDER"}` (idempotency key includes a hash of `edl`+`options` so an identical re-export dedupes, same `inputHash`-style convention every generation job already uses) onto `getRenderQueue()`, returns `{jobId}`.
- `render.ts`: payload `{jobId, projectId, options}`; loads `Project` (for `edl`, already-validated via `edlSchema`) + every `Asset` the EDL references; resolves each one's bytes via S3 `GetObjectCommand` (same helper shape `videoClip.ts` already has); calls `renderEdl(edl, resolveAsset, options)`; uploads the result as `Asset(kind="RENDER", projectId, sceneId: null, ...)`; appends a `JobEvent` `"RENDER_READY"` on success (this milestone's "notify" mechanism, surfaced over the existing SSE stream) and `"RENDER_FAILED"` in the catch block (never letting a render failure crash the worker process); RUNNING/SUCCEEDED/FAILED `JobEvent` + SSE-publish contract matching every other processor.
- `apps/worker/src/index.ts`: wires the `render` queue's `Worker` to `processRender`, `concurrency: 2`.
## Test / evidence
integration test (live Postgres/Redis/MinIO, `MOCK_PROVIDERS` irrelevant — no provider call in this task) seeding a project with a real assembled EDL (reusing M6's `assembleEdl` against seeded Scene/Asset rows, same shape M6's own route tests already set up) and real small media-fixture Assets (tiny MP4/MP3/PNG bytes, same fixture-generation approach M5's `videoClip.test.ts` and this plan's own Task 2 test use), running the processor, asserting `Asset(kind=RENDER)` persisted with real fetchable S3 bytes (re-probed via `probeVideo`) and a `RENDER_READY` JobEvent; a second test proves `POST .../export {type:"mp4"}` 400s when no EDL exists yet; a third proves re-exporting with identical `options` dedupes via the idempotency key (same regression-test shape M3/M4/M5 each added for their own dedupe path).
## Command
`pnpm --filter @storyreel/worker test && pnpm --filter @storyreel/web test`
## Proof
worker + web suites green
`pnpm --filter @storyreel/worker test && pnpm --filter @storyreel/web test`
## Done when
`POST /api/projects/:id/export {type:"mp4"}` for a project with an assembled EDL ends with a real, fetchable `Asset(kind=RENDER)` and a `RENDER_READY` JobEvent on the SSE stream; a project with no EDL yet is rejected with a clear 400, not a job that fails later; a re-export with identical options dedupes.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m7-export/task-03.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m7-export-task3-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m7-export/task-03.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m7-export-t3
