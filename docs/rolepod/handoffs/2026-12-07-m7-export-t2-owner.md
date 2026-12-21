# Task 2: EDL-to-MP4 render filtergraph + executor
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m7-export.md · Spec: docs/spec/ARCHITECTURE.md §4.7-4.8 (ASSEMBLE_EDL recap, RENDER/ZIP), §5 (data model — `Asset(kind=RENDER|ZIP)`, `Job(type=RENDER|ZIP)`), §9 (render line: "FFmpeg filtergraph built from EDL — concat/xfade for video, adelay+amix for voice, sidechaincompress for ducking, ass filter for subtitles... Always test Burmese subtitle shaping"), §10 (Export: full-video encode settings, raw ZIP layout, large-ZIP streaming+notify), §11 (API surface — `POST /api/projects/:id/export {type, options}`), §15 (M7 scope). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M6 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`packages/core/src/media/renderEdl.ts` — `renderEdl(edl: Edl, resolveAsset: (assetId: string) => Promise<Buffer>, options?: RenderOptions): Promise<Buffer>`, building and executing the real FFmpeg filtergraph: video track `concat`/`xfade` honoring each entry's `speed` (`setpts`) and `freezeTailSec` (`tpad`), voice track `adelay`+`amix`, music track `amix` with real `sidechaincompress` ducking when `duckUnderVoice` (replacing M6 preview's flat-gain approximation — §9's own documented real mix), subtitle track composited via Task 1's `renderSubtitleOverlayPng` through FFmpeg's `overlay` filter with a `between(t,start,end)` enable expression per cue, final encode per §10 (`H.264 High, yuv420p, AAC 192k, +faststart`). `RenderOptions` (§10: resolution, burn subtitles on/off, include music on/off) gate the subtitle-overlay and music-mix stages and the output `scale`.
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
Task 1 (`renderSubtitleOverlayPng`)
## Read first
`packages/core/src/media/kenBurns.ts` (the exact `fluent-ffmpeg` temp-file-in/temp-file-out pattern, `finally`-block cleanup discipline — this task reuses that shape for a much larger filtergraph, not a different one), `packages/core/src/schemas/edl.ts` (every track's exact field shape this function reads), `packages/core/src/pipeline/assembleEdl.ts`'s `effectiveDurationSec`-equivalent math (the same `(out-in)/speed [+ freezeTailSec]` formula, now expressed as real FFmpeg filter arguments instead of a JS number) — confirmed real FFmpeg filters available on this dev machine for every stage named above (`concat`, `xfade`, `setpts`, `tpad`, `adelay`, `amix`, `atrim`, `sidechaincompress`, `overlay`, `scale`, `fps`, `format` — verified via `ffmpeg -filters`, no `ass`/`subtitles`/`drawtext` available, hence Task 1's PNG-overlay approach).
/Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m7-export/task-01.md
## Files allowed
- packages/core/src/media/renderEdl.ts
- renderEdl.test.ts
- packages/core/src/types/index.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m7-export/task-02.md (base checkout only)
## Change
- `renderEdl.ts`: writes each referenced asset (video clips, voice/music audio, Task 1's per-cue subtitle PNGs) to its own temp file (same discipline as `kenBurns.ts`); builds one `fluent-ffmpeg` command: `-filter_complex` string chaining `[0:v]setpts=.../[v0]` per video entry (applying `speed`'s PTS scale and `tpad`'s `stop_mode=clone:stop_duration=<freezeTailSec>` for a held last frame) into a `concat`/`xfade`-per-transition-type chain producing `[vout]`; a parallel audio chain `adelay`-ing each voice-track entry to its `start` then `amix`-ing them into `[voice]`, same for music into `[music]`, `sidechaincompress`ing `[music]` against `[voice]` when any music entry has `duckUnderVoice`, then `amix`ing `[voice]`+`[music]` into `[aout]` (music entirely excluded from the graph when `options.includeMusic === false`); overlaying each subtitle PNG onto `[vout]` in turn (each wrapped `overlay=enable='between(t,{start},{end})'`) into a final `[vfinal]` (skipped entirely when `options.burnSubtitles === false`); `scale`s `[vfinal]` to `options.resolution` when given; maps `[vfinal]`+`[aout]` to the output, `-c:v libx264 -pix_fmt yuv420p -c:a aac -b:a 192k -movflags +faststart` per §10. Cleans up every temp file in a `finally`. Throws `ProviderError("OUTPUT_INVALID", ...)` (reusing the existing error-code enum, same convention `videoProbe.ts`/`videoClip.ts` already use for a bad media result) if FFmpeg exits non-zero or produces a 0-byte file.
## Test / evidence
a real end-to-end test (no mocking, the real local `ffmpeg` binary) builds a small synthetic `Edl` (2 short generated-fixture video clips via FFmpeg's own `lavfi` color source, one with `speed: 0.8`, one subtitle cue with Burmese text, a short voice track, a short music track with `duckUnderVoice: true`), calls `renderEdl`, and asserts: the output is a valid MP4 (re-probed with `probeVideo` from M5, matching the EDL's total computed duration within tolerance), has an audio stream, and — a real-content check, not a golden image — extracting a single frame at a subtitle cue's midpoint timestamp (via `fluent-ffmpeg`'s own frame-extraction, same `ffmpeg` binary) shows non-background pixels in the subtitle's expected region (proving the overlay actually composited, not silently skipped). A second test proves `options.burnSubtitles: false` and `options.includeMusic: false` each measurably change the output (no subtitle region pixels; no music frequency content — or, simpler and still real, assert the filtergraph the function builds omits those stages, inspected via a test-only seam that returns the built command string before executing it, alongside the real end-to-end test above).
## Command
`pnpm --filter @storyreel/core test`
## Proof
core suite green, real ffmpeg filtergraph executed and content-verified
`pnpm --filter @storyreel/core test`
## Done when
`pnpm --filter @storyreel/core test` is green including the new file; a real rendered MP4 from a synthetic multi-scene EDL (including a sped-up scene, a frozen-tail scene, ducked music, and a burned subtitle cue) is produced and content-verified, not merely "ffmpeg didn't crash"; `options.burnSubtitles`/`includeMusic` are proven to actually change the output.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m7-export/task-02.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m7-export-task2-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m7-export/task-02.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m7-export-t2
