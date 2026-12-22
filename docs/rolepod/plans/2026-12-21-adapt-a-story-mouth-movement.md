# Plan: Adapt a Story — Phase 3 (dialogue mouth movement)

Spec: `docs/rolepod/specs/adapt-a-story-lipsync-2026-12-21.md` (revised 2026-12-21: Muse-prompt-only approximation, no new provider/credential/cost)
Map: `docs/rolepod/maps/adapt-a-story-2026-12-21.md` (phase 3 of 3)
Route: R2 (one file + its own test, clear scope, small logic change) → Build → orchestrating-plans · Owner: Lead

This phase is small enough to qualify as R2 per `using-rolepod`'s tiering rule (one source file + its own test, clear scope, no high-risk surface) — written as a plan artifact anyway since it is phase 3 of an already-planned spec set and shares a file with Phase 1's Task 3.

### Task 1: mouth-movement instruction in `sceneScript.ts`'s motion-prompt rule

- **Delivers:** `buildSystemPrompt()`'s rule 5 (motion_prompt instructions) gains one added sentence, applied whenever a sub-clip's scene has a non-null `speaker_slug`: ask for subtle talking mouth/jaw movement on the speaking character, alongside whatever other motion that sub-clip already calls for. No new field, no new provider branch, no routing change in `videoClip.ts`.
- **Blocked by:** Phase 1 Task 3 (`docs/rolepod/plans/2026-12-21-adapt-a-story-core.md` Task 3) — same file, same `speaker_slug`-conditioned rule; this task's sentence is added to that task's already-landed rule text, not written against the pre-Phase-1 version.
- **Files:** `apps/worker/src/processors/sceneScript.ts`, `apps/worker/src/processors/sceneScript.test.ts`
- **Read first:** `apps/worker/src/processors/sceneScript.ts`'s rule 5 and rule 9 text, as landed by Phase 1 Task 3 (re-read at build time — do not assume the pre-Phase-1 text read earlier this session still matches)
- **Change:** one added sentence in rule 5's prose, gated on `speaker_slug` being non-null for that sub-clip (reusing the same condition rule 9 already uses to set `speaker_slug` itself).
- **Test / evidence:** `sceneScript.test.ts` case: a scene with `speaker_slug` set produces a system prompt containing the mouth-movement instruction; a scene without one does not.
- **Proof:** the new case passing, plus the full existing `sceneScript.test.ts` suite (including Phase 1 Task 3's own new cases) green.
- **Command:** `cd apps/worker && pnpm vitest run src/processors/sceneScript.test.ts`
- **Owner:** rolepod-builder
- **Done when:** the new case passes and the existing suite is unchanged in count/outcome; `tsc --noEmit` clean for `apps/worker`.
- **On fail:** check the sentence is inserted inside the conditional branch rule 9 already uses for `speaker_slug`, not unconditionally — an unconditional mouth-movement instruction would wrongly apply it to narration-only sub-clips too.

## Status
0/1 done · 0 running
- Task 1 — mouth-movement instruction in `sceneScript.ts`'s motion-prompt rule: todo

## High-risk surfaces touched

None.

## Parallel layout

Sequential — single owner, single task.

## Failure policy

The task's Command fails → fix before marking this phase done; no other task depends on this one.

## Changes during build

(plan base recorded at Task 1 dispatch)

- Task 1 (`5e78d97`): COMPLETED/VERIFIED: 14/14 tests, tsc clean. Reviewers spec+standards both APPROVED clean. Phase 3 (whole plan) done. gate: soft · tests 68 · risk 0 · reviewers 2 (security 0) -> docs/rolepod/tasks/2026-12-21-adapt-a-story-mouth-movement/task-01.md

## Follow-ups

None.
