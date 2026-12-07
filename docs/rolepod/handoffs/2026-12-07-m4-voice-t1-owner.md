# Task 1: Burmese text normalization + VO-budget syllable-counter fix
Plan: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/plans/2026-12-07-m4-voice.md · Spec: docs/spec/ARCHITECTURE.md §4.6 (TTS + FIT_CHECK), §5 (data model), §6.1-6.3 (scene budget, text normalization, fit strategy), §8.1-8.3 (credential scheduler, error codes, fallback ladder), §11 (API surface), §15 (M4 scope); docs/spec/AGENT_PROMPTS.md §4 (VO Fitter prompt + schema). Project root: `/Users/arkar/Documents/AIViWork/StoryReel` (M1-M3 complete, reviewed, merged to `master`).
## Checkout
main checkout — no worktree; run every command in the main checkout
## Goal
`packages/core/src/text/burmeseNormalize.ts` implementing §6.2's pipeline (Zawgyi→Unicode detection/conversion, digit/date/currency→words, strip emojis, `။`/`၊`→pause markers), and a fix to the M2-era `countBurmeseSyllables`'s known kinzi/stacked-final-conjunct overcounting bug (tracked in `docs/STATUS.md`'s Known gaps, explicitly deferred to "alongside M4").
## Tier
R3 (multi-file)
Workflow mode: lite (global)
## Blocked by
none
## Read first
docs/spec/ARCHITECTURE.md §6.2 (quoted in Change below), `packages/core/src/text/burmeseSyllables.ts` (the existing M2 counter and its documented kinzi limitation)
## Files allowed
- packages/core/package.json
- packages/core/src/text/burmeseNormalize.ts
- burmeseNormalize.test.ts
- packages/core/src/text/burmeseSyllables.ts
- burmeseSyllables.test.ts
- packages/core/src/types/index.ts
- Canonical task receipt /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m4-voice/task-01.md (base checkout only)
## Change
- [ ] `package.json`: add `"myanmar-tools": "^1.2.0"` (confirmed installable; covers both Zawgyi detection via `ZawgyiDetector.getZawgyiProbability` and bidirectional conversion via `ZawgyiConverter.zawgyiToUnicode`/`.unicodeToZawgyi` — no separate converter package needed)
- [ ] `burmeseNormalize.ts`: `normalizeBurmeseText(text: string): { normalized: string; wasZawgyi: boolean }` — detects Zawgyi (a documented probability threshold, e.g. `> 0.5`) and converts if so; converts digit sequences to Burmese number words (a small lookup table for 0-9 plus a basic place-value renderer, not a full date/currency-locale library — document the simplification); strips emoji codepoints (a Unicode emoji-range regex); maps `။` and `၊` to an explicit pause marker in a documented, parseable form (e.g. literal `<pause:long>`/`<pause:short>` tokens) that a later TTS-input builder can either keep as SSML break tags or strip for the subtitle text (§6.2's own "keep the original text for subtitles; send the normalised text to TTS" — this function's output is for TTS only, callers keep the original for subtitles)
- [ ] `burmeseSyllables.ts`: fix the documented kinzi/stacked-final-conjunct bug — a consonant + U+103A (asat) + U+1039 (virama) + consonant sequence should count as one syllable cluster, not two; update the doc comment removing the "known simplification" note once fixed
- [ ] `types/index.ts`: re-export `normalizeBurmeseText` and its result type from the package root
## Test / evidence
unit tests — a table of known Zawgyi strings converting correctly (round-trip-able against `myanmar-tools`' own converter, not a hand-rolled oracle), a table of digit/number-word conversions, emoji-stripping cases, pause-marker mapping cases; a new syllable-count test proving the kinzi pattern (e.g. "မင်္ဂလာပါ") now counts correctly against a hand-verified expected count
## Command
`pnpm --filter @storyreel/core test`
## Proof
core suite green
`pnpm --filter @storyreel/core test`
## Done when
`pnpm --filter @storyreel/core test` is green including the new/changed files; a known Zawgyi sample string normalizes to the same Unicode `myanmar-tools` itself would produce.
Canonical task receipt: /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m4-voice/task-01.md
## Reviewers
`none` — the track-end review covers this task
## Bounds
- Edit only Files allowed, in the main checkout; no backup copies (.bak / .orig). Never commit or push; leave the tree staged. Never `git stash`. One exception: a file the task needs that is in no Files list (not forbidden) - edit it and add an Also touched: line.
- Return with passing scoped Command evidence; run the repo commit check once. Review reports: .rolepod/evidence/review/2026-12-07-m4-voice-task1-<lens>.md, <lens> one of spec · standards · security · adversarial · perf · ui · arch.
- Write your decision brief to /Users/arkar/Documents/AIViWork/StoryReel/docs/rolepod/tasks/2026-12-07-m4-voice/task-01.md on the base checkout; its Handoff section is at most ~15 lines, only what a Blocked-by task consumes (signatures, invariants). Never edit the plan file.
- Budget: build <= 40 tool calls, whole loop <= 120; past it return PARTIAL with what is done, never grind.
- Return a decision brief: verdict, `git diff --cached --stat | tail -3`, Command last 3 lines verbatim, reviewer verdicts + report paths, `Assuming:` lines, residuals. Your chat reply stays within 12 lines: status, receipt path, Command tail, reviewer verdicts + report paths, residuals; the receipt holds the rest.
## Failure policy
Default: a failing **Command** → debug-issue (reproduce → minimal fix → re-run the same Command). Count failed fixes for the same unresolved repro or criterion across owners and phases. After 2 failures, get one Second opinion; attempts 3 and 4 require a fresh trace and use its advice. No usable advisor means stop before another fix; after 4 failed fixes, stop: an owner returns BLOCKED with the attempts; the Lead asks the user — the one condition that should actually stop the overnight autonomous run. Keep review rounds separate; they never reset fix attempts. Also stop on oscillation.
Agent: owner-2026-12-07-m4-voice-t1
