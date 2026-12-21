# Task 4: ZIP job processor + export route (ZIP path)
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m7-export.md · Spec: docs/spec/ARCHITECTURE.md §4.7-4.8 (ASSEMBLE_EDL recap, RENDER/ZIP), §5 (data model — `Asset(kind=RENDER|ZIP)`, `Job(type=RENDER|ZIP)`), §9 (render line: "FFmpeg filtergraph built from EDL — concat/xfade for video, adelay+amix for voice, sidechaincompress for ducking, ass filter for subtitles... Always test Burmese subtitle shaping"), §10 (Export: full-video encode settings, raw ZIP layout, large-ZIP streaming+notify), §11 (API surface — `POST /api/projects/:id/export {type, options}`), §15 (M7 scope). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M6 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`apps/worker/src/processors/zip.ts` — the real `ZIP` job processor (replacing the `zip` queue's no-op), packaging every project asset into §10's documented raw-ZIP layout and streaming it to S3 via multipart upload; extends `POST /api/projects/:id/export` with the `type: "zip"` path.
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
Task 3 (the shared `export/route.ts` this task extends, and its idempotency-key/400-no-EDL conventions)
## Read first
docs/spec/ARCHITECTURE.md §10's exact ZIP layout (`manifest.json`, `story/`, `characters/`, `references/`, `scenes/NNN/{image.png, image_processed.png, clip.mp4, voice.wav, prompts.json}`, `audio/music/`, `subtitles/full.srt`+`full.ass`, `render/final.mp4` if one exists) — transcribe this layout exactly, including zero-padded scene numbers (`001`, `002`, …); `apps/worker/src/processors/videoClip.ts`'s S3-fetch helper (reused here per-asset, in a loop, instead of once).
/Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m7-export/task-03.md
## Files allowed
- apps/worker/package.json
- @aws-sdk/lib-storage
- apps/worker/src/processors/zip.ts
- zip.test.ts
- apps/worker/src/index.ts
- apps/web/src/app/api/projects/[id]/export/route.ts
- apps/web/src/lib/queueClient.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m7-export/task-04.md (base checkout only)
## Change
- `package.json`: add `"archiver": "^8.0.0"`, `"@aws-sdk/lib-storage": "^3.701.0"` (confirmed installable via a real scratch `npm install`, both real exports usable — `archiver`'s own transitive `readdir-glob`→`minimatch` ReDoS advisory accepted as disclosed/low-risk per this plan's own preamble, since no user-controlled glob pattern ever reaches `archiver` in this codebase).
- `export/route.ts`: add the `type: "zip"` branch — same `requireProjectOwner`/idempotency-key shape as the `mp4` branch, no EDL-existence requirement (a ZIP is valid even before any editor work — it just reflects whatever assets exist today), creates+enqueues one `Job{type:"ZIP"}` onto `getZipQueue()`.
- `zip.ts`: payload `{jobId, projectId}`; loads `Project` (full state: `story`, `characters`, `scenes`, every `Asset`, every `ProviderCredential`'s `provider`/non-secret fields for the manifest's "providers" line, every `UsageLedger` row for "costs") + fetches each referenced asset's bytes from S3; builds `manifest.json` (project settings, story, scenes, an asset-id→path map, providers used, seeds — read from each `Asset.params.seed` where present — and costs, summed from `UsageLedger`); writes `story/story.json`, `story/script_my.txt`/`script_en_prompts.txt` (from `Project.story`'s own fields — whatever this project's STORY_PLAN output already names; check M2's actual `story` JSON shape rather than inventing new field names); `characters/c01_{name}.png` per locked character asset; `references/` per `ReferenceImage`; `scenes/NNN/` per scene (zero-padded `index`); `audio/music/` per `Asset(kind=MUSIC)`; `subtitles/full.srt` (concatenating every scene's own SRT, or regenerating from the EDL's subtitle track — whichever is simpler given what M4/M6 already persist) and `subtitles/full.ass` (a plain ASS-format text serialization of the EDL's subtitle track + `subtitleStyles` — text generation only, no FFmpeg/libass involved, see this plan's own Architecture note); `render/final.mp4` only if an `Asset(kind=RENDER)` already exists for this project (never triggers a render itself — §10 says "if rendered", not "always render first"). Streams the whole archive to S3 via `archiver`'s `pipe()` into `@aws-sdk/lib-storage`'s `Upload` (multipart, per §10's "streaming to S3 (multipart)"). Creates `Asset(kind="ZIP", projectId, sceneId: null, ...)` on completion, appends `JobEvent` `"ZIP_READY"` (this task's own "notify"), same RUNNING/SUCCEEDED/FAILED contract as every processor.
- `apps/worker/src/index.ts`: wires the `zip` queue's `Worker` to `processZip`, `concurrency: 2`.
## Test / evidence
integration test (live Postgres/Redis/MinIO) seeding a small project (a couple of scenes, a character, a reference image, some assets, no render yet), running the processor, asserting `Asset(kind=ZIP)` persisted with real fetchable S3 bytes that are a valid ZIP (read back and listed via `archiver`'s own reader or a plain unzip library already available transitively) containing `manifest.json` and the expected scene/character/reference paths; a second test seeds the same project PLUS a `Asset(kind=RENDER)` row and asserts `render/final.mp4` is included only in that case, absent otherwise; a third test asserts `subtitles/full.ass` is well-formed plain-text ASS (starts with the standard `[Script Info]` section header, same minimal-validity bar M4's own SRT-cue test used for its format).
## Command
`pnpm --filter @storyreel/worker test`
## Proof
worker suite green, real ZIP produced and content-verified
`pnpm --filter @storyreel/worker test`
## Done when
`POST /api/projects/:id/export {type:"zip"}` ends with a real, fetchable, valid `Asset(kind=ZIP)` whose contents match §10's documented layout exactly (zero-padded scene folders, correct top-level directories, `render/final.mp4` present only when a prior render exists) and a `ZIP_READY` JobEvent on the SSE stream.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m7-export/task-04.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m7-export-task4-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m7-export/task-04.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m7-export-t4
