# Task 2: ffprobe clip-metadata prober + Ken Burns FFmpeg fallback
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m5-video.md · Spec: docs/spec/ARCHITECTURE.md §4.5 (VIDEO_CLIP), §5 (data model), §7 (media sizes), §8.1-8.4 (credential scheduler, error codes, fallback ladder, HF Space specifics), §11 (API surface), §15 (M5 scope); docs/spec/AGENT_PROMPTS.md §8 (Wan 2.2 motion defaults, negative prompt, camera-phrase map). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M4 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`packages/core/src/media/videoProbe.ts` (probes a video buffer's duration/fps/resolution via `ffprobe`, §4.5's "probe with ffprobe... and store metadata") and `packages/core/src/media/kenBurns.ts` (renders a Ken Burns clip — FFmpeg `zoompan` + subtle parallax — from a still image, §8.3's documented video last-resort).
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
none
## Read first
docs/spec/ARCHITECTURE.md §4.5 ("Probe with ffprobe (duration, fps, resolution) and store metadata") and §8.3 ("Ken Burns (FFmpeg zoompan + subtle parallax)"), `packages/core/src/media/imageProcessing.ts` (M3's sibling media-helpers file, for export/doc-comment convention) — this task's own ffmpeg/ffprobe binary is confirmed present on this dev machine (`which ffprobe ffmpeg` → Homebrew) and already installed in `infra/worker.Dockerfile` for prod/CI, so both functions run against the real binary in tests, not a mock
## Files allowed
- packages/core/package.json
- @types/fluent-ffmpeg
- packages/core/src/media/videoProbe.ts
- videoProbe.test.ts
- packages/core/src/media/kenBurns.ts
- kenBurns.test.ts
- packages/core/src/types/index.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m5-video/task-02.md (base checkout only)
## Change
- [ ] `package.json`: add `"fluent-ffmpeg": "^2.1.3"`, `"@types/fluent-ffmpeg": "^2.1.28"` (confirmed installable)
- [ ] `videoProbe.ts`: `probeVideo(buffer: Buffer): Promise<{ durationSec: number; fps: number; width: number; height: number }>` — writes `buffer` to a temp file (ffprobe needs a real file path, not a stream, for reliable format detection), runs `fluent-ffmpeg`'s `ffprobe` wrapper, extracts duration/fps (parsed from the stream's `r_frame_rate`, e.g. `"24/1"`)/width/height from the first video stream, cleans up the temp file in a `finally`; throws `ProviderError("OUTPUT_INVALID", ...)` if no video stream is found or the probe itself fails (a 0-byte or corrupt file, per ARCHITECTURE's own edge-case checklist: "Clip has wrong duration/fps/0 bytes → OUTPUT_INVALID → regenerate")
- [ ] `kenBurns.ts`: `renderKenBurns(image: Buffer, opts: { durationSec: number; width: number; height: number }): Promise<Buffer>` — writes `image` to a temp file, runs FFmpeg's `zoompan` filter (a slow, subtle zoom-in over `durationSec`, e.g. `z='min(zoom+0.0005,1.1)'`) sized to `opts.width`×`opts.height`, encodes H.264 MP4, reads the result buffer, cleans up temp files in a `finally`
## Test / evidence
`videoProbe.test.ts` — generates a real tiny MP4 fixture with FFmpeg itself in a `beforeAll` (known duration/fps/resolution, e.g. 1s @ 24fps 64×64) and asserts `probeVideo` reports those exact values back; a corrupt/empty-buffer case asserts `OUTPUT_INVALID`. `kenBurns.test.ts` — renders a Ken Burns clip from a small fixture PNG and asserts the *output*, re-probed with this same task's `probeVideo`, has the requested duration (±0.1s) and exact requested width/height
## Command
`pnpm --filter @storyreel/core test`
## Proof
core suite green, real ffprobe/ffmpeg binary exercised
`pnpm --filter @storyreel/core test`
## Done when
`pnpm --filter @storyreel/core test` is green including the new files; `probeVideo` run on a real generated fixture reports its true duration/fps/resolution, not a guessed/hardcoded value; `renderKenBurns`'s own output, re-probed, matches its requested size and duration.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m5-video/task-02.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m5-video-task2-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m5-video/task-02.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m5-video-t2
