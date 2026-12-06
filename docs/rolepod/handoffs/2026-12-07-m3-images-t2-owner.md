# Task 2: Media-size config + image post-processing helper
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m3-images.md · Spec: ARCHITECTURE.md §4.2 (CHARACTER_IMAGES), §4.4 (SCENE_IMAGE), §5 (data model), §7 (media sizes), §8.1-8.4 (credential scheduler, error codes, fallback ladder, HF Space specifics — §8.4 not used until M5), §11 (API surface), §15 (M3 scope); AGENT_PROMPTS.md §7 (Gemini image prompt templates + example call). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1 Foundation and M2 Story complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`packages/core/src/media/sizes.ts` (ARCHITECTURE §7's Layout→aspectRatio/size table, as typed config, not hard-coded per call site) and `packages/core/src/media/imageProcessing.ts` (normalize-to-PNG, generate a thumbnail, crop/resize to a target size with smart center-crop, built on `sharp`) — Tasks 4 and 6 both consume these.
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
none
## Read first
ARCHITECTURE.md §7's table (quoted in this task's Change line below), `packages/core/src/providers/types.ts` (`ImageProvider.generate`'s `aspectRatio: "16:9" | "9:16" | "1:1"` — `sizes.ts` keys off the same three values)
## Files allowed
- packages/core/package.json
- packages/core/src/media/sizes.ts
- sizes.test.ts
- packages/core/src/media/imageProcessing.ts
- imageProcessing.test.ts
- packages/core/src/types/index.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-02.md (base checkout only)
## Change
- [ ] `package.json`: add `"sharp": "^0.35.6"` (pin the version confirmed installable; this task's own `pnpm install` proves it resolves)
- [ ] `sizes.ts`: `GEMINI_ASPECT_RATIO_BY_LAYOUT: Record<Layout, "16:9"|"9:16"|"1:1">` (`LANDSCAPE→16:9`, `PORTRAIT→9:16`, `SQUARE→1:1`); `VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER: Record<Layout, { hfSpace480p: {w,h}; provider720p: {w,h} }>` transcribing §7's table exactly (Landscape 832×480/1280×720, Portrait 480×832/720×1280, Square 640×640/960×960) — a doc comment notes all sizes are multiples of 16 per §7's own note
- [ ] `imageProcessing.ts`: `normalizeToPng(buffer: Buffer): Promise<Buffer>` (sharp `.png()`), `generateThumbnail(buffer: Buffer, maxDimension = 320): Promise<Buffer>` (sharp `.resize({ width: maxDimension, height: maxDimension, fit: "inside" }).png()`), `cropResizeToSize(buffer: Buffer, target: { w: number; h: number }): Promise<Buffer>` (sharp `.resize(target.w, target.h, { fit: "cover", position: "centre" })` — §7's "pre-crop ... center-weighted")
- [ ] `types/index.ts`: re-export the four new functions/consts and their types from the package root
## Test / evidence
unit tests feeding a small in-memory PNG fixture (generate one with `sharp` itself in a `beforeAll`, e.g. a 100×100 solid-color PNG) through each function, asserting output dimensions/format via `sharp(output).metadata()`
## Command
`pnpm --filter @storyreel/core test`
## Proof
core suite green
`pnpm --filter @storyreel/core test`
## Done when
`pnpm --filter @storyreel/core test` is green including the new files; `cropResizeToSize` on a non-matching-aspect-ratio input produces exactly the requested `w`×`h` output (verified by the test, not just typed).
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-02.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m3-images-task2-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m3-images/task-02.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — this is the one condition that should actually stop the overnight autonomous run, since the Lead has no one to ask yet. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation (a fix for one task reopens another).
Agent: owner-2026-12-07-m3-images-t2
