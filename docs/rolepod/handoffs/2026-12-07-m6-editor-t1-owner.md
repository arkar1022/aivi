# Task 1: EDL schema + pure assembly/scene-extend logic
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m6-editor.md · Spec: docs/spec/ARCHITECTURE.md §4.7 (ASSEMBLE_EDL), §5 (data model — `Project.edl`/`version`, `Asset`, staleness rule), §6.3 (fit strategy, point 3: scene-extend), §7 (media sizes), §9 (Editor & EDL — the EDL JSON shape, editor features, preview), §11 (API surface — `PUT /api/projects/:id/edl`), §15 (M6 scope). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M5 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`packages/core/src/schemas/edl.ts` (Zod schema for the §9 EDL JSON shape, extended with a documented `freezeTailSec` field) and `packages/core/src/pipeline/assembleEdl.ts` (`assembleEdl(project, scenes, assets): Edl`, a pure function building the default EDL from each scene's selected image/clip/audio/subtitle assets, computing sequential track starts, and implementing §6.3 point 3's real scene-extend: when a scene's selected AUDIO asset's `durationSec` exceeds its selected CLIP asset's `durationSec` + `VO_PADDING` (0.3s, same constant M4 already uses), try 0.8× playback speed first; if that still doesn't cover the overrun, hold the last frame for the remainder (`freezeTailSec`); chaining a second clip is NOT implemented — see plan Follow-ups).
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
none
## Read first
docs/spec/ARCHITECTURE.md §9 (the EDL JSON example — transcribe its track/field names exactly, don't invent new ones beyond the one documented extension), §6.3 (fit strategy, specifically point 3's three ordered extend strategies), `packages/core/src/pipeline/fitStrategy.ts` (the `VO_PADDING`-equivalent constant and the existing `decideFitAction`'s `"extend_scene"` branch this task's logic parallels, now actually implementing it instead of just flagging it), `apps/worker/src/processors/ttsFitCheck.ts`'s `SCENE_EXTEND_NEEDED` JobEvent (context only — this task does NOT consume that JobEvent; it recomputes the overrun directly from the two assets' own `durationSec` fields at assembly time, which is simpler and doesn't depend on job history).
## Files allowed
- packages/core/src/schemas/edl.ts
- edl.test.ts
- packages/core/src/pipeline/assembleEdl.ts
- assembleEdl.test.ts
- packages/core/src/types/index.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m6-editor/task-01.md (base checkout only)
## Change
- `edl.ts`: Zod schema for `{version, fps, width, height, tracks: {video: VideoClip[], voice: VoiceClip[], music: MusicClip[], subtitle: SubtitleClip[], overlay: OverlayClip[]}, subtitleStyles: Record<string, SubtitleStyle>}` per §9's exact field names (`id`, `assetId`, `start`, `in`, `out`, `speed`, `transition` for video; `start`, `gainDb` for voice; `start`, `end`, `gainDb`, `duckUnderVoice` for music; `start`, `end`, `text`, `style` for subtitle; `assetId`, `start`, `end`, `x`, `y`, `scale` for overlay). Add one documented field beyond §9's example: `freezeTailSec?: number` on a video-track entry (extra seconds to hold the last decoded frame after `out`, for the hold-last-frame extend strategy — §9's own JSON is explicitly "abridged", so this is a minimal, disclosed extension, not an undocumented invention).
- `assembleEdl.ts`: `assembleEdl(project: {layout, ...}, scenes: Scene[], assets: Asset[]): Edl` — for each scene in `index` order: pick its `selectedImageId`/`selectedClipId`/`selectedAudioId`/subtitle Asset rows; build one video-track entry (`in: 0, out: clip.durationSec, speed: 1.0`) and one voice-track entry per scene, with `start` accumulated sequentially (scene N's start = sum of all prior scenes' *effective* duration, i.e. after any extend applied — not just `scene.durationSec`); one subtitle-track entry per SRT cue (reuse the scene's own `Asset(kind=SUBTITLE)` cue timing if already parsed, else a single cue spanning the scene). Scene-extend: `requiredSec = audioAsset.durationSec + VO_PADDING`; if `requiredSec <= clipAsset.durationSec`, no change; else if `requiredSec <= clipAsset.durationSec / 0.8`, set `speed: 0.8` (stretches playback to `clipAsset.durationSec / 0.8`); else set `speed: 0.8` AND `freezeTailSec: requiredSec - clipAsset.durationSec / 0.8` (0.8× first, then hold the last frame for the remainder) — document this exact two-strategy order as the implementation of §6.3 point 3's first two strategies; the third (chain a second clip) throws no error, just isn't attempted — flag via a returned `warnings: string[]` array (e.g. `"scene 3: extended via 0.8x + 2.1s freeze"`), not a thrown error (assembly must never fail the request). A scene missing any selected asset (image/clip/audio not yet generated) is skipped from the EDL with its own warning, not a thrown error.
## Test / evidence
`edl.test.ts` — schema round-trips the exact §9 example JSON (parse → no error) and rejects a track entry missing a required field. `assembleEdl.test.ts` — a decision-table style test: no-extend-needed (audio shorter than clip), 0.8×-alone-sufficient, 0.8×-plus-freeze-needed, a scene missing a selected asset (skipped + warning, not thrown), sequential `start` accumulation across 3 scenes including one that was extended (proving scene 3's start accounts for scene 2's *stretched* duration, not its nominal `durationSec`).
## Command
`pnpm --filter @storyreel/core test`
## Proof
core suite green
`pnpm --filter @storyreel/core test`
## Done when
`assembleEdl` is a pure function (no I/O) fully covered by the decision-table test above; the schema matches §9's field names exactly except the one disclosed `freezeTailSec` addition; `pnpm --filter @storyreel/core test` and `pnpm --filter @storyreel/core lint` are both green.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m6-editor/task-01.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m6-editor-task1-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m6-editor/task-01.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m6-editor-t1
