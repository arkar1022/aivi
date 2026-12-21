# Task 1: Subtitle overlay PNG renderer
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m7-export.md · Spec: docs/spec/ARCHITECTURE.md §4.7-4.8 (ASSEMBLE_EDL recap, RENDER/ZIP), §5 (data model — `Asset(kind=RENDER|ZIP)`, `Job(type=RENDER|ZIP)`), §9 (render line: "FFmpeg filtergraph built from EDL — concat/xfade for video, adelay+amix for voice, sidechaincompress for ducking, ass filter for subtitles... Always test Burmese subtitle shaping"), §10 (Export: full-video encode settings, raw ZIP layout, large-ZIP streaming+notify), §11 (API surface — `POST /api/projects/:id/export {type, options}`), §15 (M7 scope). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M6 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`packages/core/src/media/subtitleOverlay.ts` — `renderSubtitleOverlayPng(cue: EdlSubtitleCue, style: EdlSubtitleStyle, width: number, height: number): Promise<Buffer>`, a pure-ish function (no network, one `sharp` call) rendering one subtitle cue's text as a transparent PNG sized to the video frame, positioned per `style.position` ("top"/"bottom"), styled per `style.font`/`size`/`color`/`outline`.
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
none
## Read first
docs/spec/ARCHITECTURE.md §9's `subtitleStyles.default` example (`font: "Noto Sans Myanmar", size: 42, color: "#FFFFFF", outline: 3, position: "bottom"`), `packages/core/src/schemas/edl.ts` (`EdlSubtitleCue`/`EdlSubtitleStyle` exact shapes, Task 1 of M6), `packages/core/src/media/kenBurns.ts` (the sibling media-helpers file's export/doc-comment convention, and its real-binary-no-mocking testing discipline — this task's own real dependency is `sharp`'s SVG rasterizer, not FFmpeg, but the same "exercise the real thing, don't mock" rule applies).
## Files allowed
- packages/core/src/media/subtitleOverlay.ts
- subtitleOverlay.test.ts
- packages/core/src/types/index.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m7-export/task-01.md (base checkout only)
## Change
- `subtitleOverlay.ts`: builds an SVG string (`<svg>` sized `width`×`height`, a `<text>` element at the position `style.position` implies — bottom: near-bottom-center; top: near-top-center — with `font-family`, `font-size`, `fill` from `style`, and a `stroke`/`stroke-width` or `paint-order` pair approximating `style.outline` as a text outline), renders it via `sharp(Buffer.from(svg)).png().toBuffer()`. Text is escaped for SVG/XML safety (no injection vector from a scene's own user-editable voiceover/subtitle text — this function is the one place subtitle cue text reaches a markup-generating call, so escape `&<>"'` before interpolating).
## Test / evidence
a real test renders a cue containing Burmese text (e.g. `"မင်္ဂလာပါ"`, which has a stacked kinzi conjunct, same test-content class M4's Burmese-normalization tests already use) via the real `sharp` binary (no mocking) at a realistic frame size (e.g. 1280×720), asserts the output is a valid PNG with the requested dimensions and has a meaningful fraction of non-transparent pixels in the expected text region (a real-content check, not a byte-for-byte golden image — this project has no golden-image CI harness yet, see Follow-ups) — proving real glyphs were drawn, not a blank/corrupt image. A second test proves SVG-unsafe characters (`<`, `&`, `"`) in cue text do not break the rendered SVG (render succeeds, doesn't throw, isn't empty).
## Command
`pnpm --filter @storyreel/core test`
## Proof
core suite green, real sharp/SVG rendering exercised, no mocking
`pnpm --filter @storyreel/core test`
## Done when
`pnpm --filter @storyreel/core test` is green including the new file; a real Burmese-text cue renders non-blank, correctly-shaped glyphs (verified by a non-transparent-pixel-count assertion, not assumed); SVG-unsafe cue text never breaks the renderer.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m7-export/task-01.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m7-export-task1-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m7-export/task-01.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m7-export-t1
