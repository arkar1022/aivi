# Plan: Adapt a Story — Phase 1 (core mode)

Spec: `docs/rolepod/specs/adapt-a-story-core-2026-12-21.md`
Map: `docs/rolepod/maps/adapt-a-story-2026-12-21.md` (phase 1 of 3)
Route: R4 (DB migration + director-AI prompt changes + project-creation form) · Plan → write-plan · Owner: Lead

## Status
4/4 done · 0 running · final branch review in fix-verify (round 1 rejected, fixing)
- Task 1 — Schema, migration, and style-mode seeding: done
- Task 2 — STORY_PLAN extraction-mode + ethnicity-consistency fix: done
- Task 3 — SCENE_SCRIPT verbatim-quote mode + dialogue speaker_slug extension: done
- Task 4 — Project-creation form UI: done

## Tracks

Two tracks, no shared files, both start after Task 1 merges:
- **Track A** (worker/director AI): Task 1 → Task 2 → Task 3, sequential (same processors surface, Task 3 consumes Task 2's output).
- **Track B** (web form): Task 4, alone, blocked only by Task 1.

### Task 1: Schema, migration, and style-mode seeding

- **Delivers:** `Project.creationMode` (`AI_GENERATED` default | `ADAPTATION`), `Project.sourceText` (nullable text), `Project.styleMode` (`REALISTIC` default | `CARTOON` | `CUSTOM`) columns + additive migration; `projectSchema` and `createProjectInputSchema` updated to accept them; a `REALISTIC`/`CARTOON` baseline style string seeded into `Project.style` server-side at creation when the caller leaves `style` at its empty default, `CUSTOM` leaves the caller's `style` text untouched.
- **Blocked by:** none
- **Track:** A (first task, both tracks depend on it)
- **Files:** `packages/db/prisma/schema.prisma`, `packages/db/prisma/migrations/`, `packages/core/src/schemas/project.ts`, `apps/web/src/app/api/projects/route.ts`, new `packages/core/src/media/styleModes.ts` (+ `styleModes.test.ts`)
- **Read first:** `packages/db/prisma/schema.prisma` lines 127-173 (`Project` model), `packages/core/src/schemas/project.ts` (full, 43 lines), `apps/web/src/app/api/projects/route.ts` (full, 71 lines)
- **Change:** add the three columns to the `Project` model (enums `CreationMode`, `ProjectStyleMode`); run `prisma migrate dev` to generate the migration; add the matching fields to `projectSchema` (`creationMode: creationModeSchema.default("AI_GENERATED")`, `sourceText: z.string().nullable().optional()`, `styleMode: projectStyleModeSchema.default("REALISTIC")`); add them to `createProjectInputSchema`'s `.partial()` list in `route.ts`; in the `POST` handler, after parsing, when `parsed.data.styleMode !== "CUSTOM"` and `parsed.data.style` is empty, set `data.style` to `styleModes.REALISTIC` or `styleModes.CARTOON` from the new `styleModes.ts` constants (two fixed baseline strings, English, each 20-40 words, matching the style-block tone `storyPlan.ts`'s own system prompt already produces).
- **Test / evidence:** unit test on `styleModes.ts` (returns the right baseline per mode); `route.test.ts` cases: creating a project with `styleMode: "CARTOON"` and empty `style` persists the cartoon baseline; `styleMode: "CUSTOM"` with a caller-supplied `style` persists that text unchanged; omitting `creationMode`/`styleMode` defaults to `AI_GENERATED`/`REALISTIC`.
- **Proof:** the three new `route.test.ts` cases above, passing.
- **Command:** `cd packages/db && npx prisma migrate dev --name adapt_a_story_core && cd ../core && pnpm vitest run src/media/styleModes.test.ts && pnpm exec tsc --noEmit && cd ../../apps/web && pnpm vitest run src/app/api/projects/route.test.ts`
- **Owner:** rolepod-builder
- **Done when:** migration applied cleanly to the dev DB, all listed tests pass, `tsc --noEmit` clean.
- **On fail:** re-check the migration against the running Postgres (`packages/db/.env`'s `DATABASE_URL`) before touching the schema file again.

### Task 2: STORY_PLAN extraction-mode + ethnicity-consistency fix

- **Delivers:** `buildSystemPrompt()` in `storyPlan.ts` branches on `creationMode`: `ADAPTATION` gets an extract-only variant (comprehensive character/object extraction from `sourceText` — no "2+ scenes" filter, no character invention, "nothing must not miss" per the spec) in place of today's invent-a-story rules; both modes' `visual_anchor` instruction is strengthened to require an explicit ethnicity/region appearance whenever the story's `language`/setting implies one (generalized by language code, not hardcoded to Myanmar — replacing the current Myanmar-only clothing/food/festival line in the QUALITY BAR section, which already exists but never reaches the character's physical appearance).
- **Blocked by:** Task 1 (needs `Project.creationMode`/`sourceText` columns to read)
- **Track:** A
- **Files:** `apps/worker/src/processors/storyPlan.ts`, `apps/worker/src/processors/storyPlan.test.ts`
- **Read first:** `apps/worker/src/processors/storyPlan.ts` (full, already read this session: system prompt rules 1-12 at lines ~53-108, `storyPlanJsonSchema` at ~127-230, `buildUserInput`/`processStoryPlan` at ~260-end), `storyPlan.test.ts`'s existing fixture-building pattern (for the two new test cases below)
- **Change:** `buildSystemPrompt()` takes a new `creationMode` param; when `"ADAPTATION"`, rules 3 and 12 drop their "2+ scenes"/count-limit framing in favor of "extract every character/object mentioned in `<source_text>`, missing none, inventing none"; `buildUserInput()` passes `sourceText` as a new `source_text` field (wrapped the same way `user_brief` is) when `creationMode === "ADAPTATION"`, else omits it; rule 5/7 (`visual_anchor`) gets one added sentence: "When the narration language or setting implies a specific ethnicity or region, visual_anchor must state the character's visible ethnicity/region appearance explicitly (for example, Burmese/Southeast Asian appearance for a `my-MM` story) — this applies in both modes." `storyPlanJsonSchema` stays unchanged (same shape, per the spec's Chosen approach).
- **Test / evidence:** `storyPlan.test.ts` cases: (1) `creationMode: "ADAPTATION"` builds a system prompt containing the extraction instruction and no character-count ceiling language; (2) the ethnicity instruction string appears in the system prompt for a `my-MM` project regardless of `creationMode`.
- **Proof:** the two new test cases above, passing, plus the full existing `storyPlan.test.ts` suite green (no regression to the `AI_GENERATED` path).
- **Command:** `cd apps/worker && pnpm vitest run src/processors/storyPlan.test.ts`
- **Owner:** rolepod-builder
- **Done when:** both new cases pass and the existing suite is unchanged in count/outcome.
- **On fail:** diff the exact system-prompt string the test captures against what changed; this file's prompt is transcribed verbatim elsewhere, so a stray paraphrase is the usual cause.

### Task 3: SCENE_SCRIPT verbatim-quote mode + dialogue speaker_slug extension

- **Delivers:** `buildSystemPrompt()` in `sceneScript.ts` branches on `creationMode`: `ADAPTATION` requires each scene's `voiceover` to be an exact contiguous span of the next unconsumed portion of `sourceText`, covering the whole text in order with no gaps or omissions of narrative content (replacing rule 3's invented-narration instructions for this mode); rule 2's "sum over the whole video must stay within ±5% of `targetSeconds`" is relaxed to a pacing guide only in `ADAPTATION` mode — total runtime follows the verbatim text's own length, `targetSeconds`/`sceneSeconds` only shape average scene pacing (Assuming: the spec is silent on this; reversible, low-risk, and required by "nothing must not miss"). Rule 9 (`speaker_slug`) is extended so `ADAPTATION` mode also sets `speaker_slug` when the source text's own span attributes a line to a known character (today this only fires under the `mixed` script-style preset).
- **Blocked by:** Task 2 (needs `ADAPTATION`-mode `Character`/`StoryObject` rows to exist before SCENE_SCRIPT can reference `known_character_slugs`/`known_object_slugs`, same dependency the real pipeline already has)
- **Track:** A
- **Files:** `apps/worker/src/processors/sceneScript.ts`, `apps/worker/src/processors/sceneScript.test.ts`
- **Read first:** `apps/worker/src/processors/sceneScript.ts` lines 1-230 (already read this session: payload schema, `buildSystemPrompt` rules 1-11, `SCENE_CHUNK`/`CONTINUITY_SCENES` chunking constants), the chunk-dispatch loop further down the file that tracks `secondsUsedSoFar`/`remainingSeconds` across chunks (need the equivalent "how much of `sourceText` is already consumed" tracking for the verbatim-span rule)
- **Change:** thread a `sourceTextRemaining` (or equivalent cursor) alongside the existing `secondsUsedSoFar` chunk-state so each chunk's prompt can state exactly which unconsumed span of `sourceText` it must draw from; add the `ADAPTATION`-mode system-prompt branch; extend rule 9's text to cover `ADAPTATION` mode's dialogue attribution, not only `mixed`.
- **Test / evidence:** `sceneScript.test.ts` cases: (1) `ADAPTATION` mode's system prompt instructs verbatim-span coverage and omits the ±5%-of-`targetSeconds` hard constraint language; (2) a scene whose source span is attributed to a known character gets `speaker_slug` set under `ADAPTATION` mode (not just `mixed`).
- **Proof:** the two new cases above, passing, plus the full existing `sceneScript.test.ts` suite green.
- **Command:** `cd apps/worker && pnpm vitest run src/processors/sceneScript.test.ts`
- **Owner:** rolepod-builder
- **Done when:** both new cases pass and the existing suite is unchanged in count/outcome; `tsc --noEmit` clean for `apps/worker`.
- **On fail:** check the chunk-state cursor math first — an off-by-one there silently duplicates or drops a span of source text across chunk boundaries.

### Task 4: Project-creation form UI

- **Delivers:** a mode toggle ("Write an original story" / "Adapt a Story") on `/projects/new`; a source-text textarea shown only when "Adapt a Story" is selected (maps to `sourceText`); a style-mode selector (Realistic / Cartoon / Custom) shown in both modes, with a free-text style field shown only for Custom (reusing the existing `style` field) and hidden/disabled for Realistic/Cartoon (seeded server-side per Task 1).
- **Blocked by:** Task 1 (needs the three fields on `createProjectInputSchema`)
- **Track:** B (parallel to Track A once Task 1 merges)
- **Files:** `apps/web/src/app/projects/new/NewProjectForm.tsx`
- **Read first:** `apps/web/src/app/projects/new/NewProjectForm.tsx` full file (453 lines: `RequiredFields`/`AdvancedFields` interfaces at ~34-55, `initialRequired`/`initialAdvanced` at ~56-80, the `style` field's existing `<textarea>` at ~280-290, the submit body-building block at ~109-120)
- **Change:** add `creationMode`, `sourceText`, `styleMode` to `RequiredFields`/the submit body; render the mode toggle above the existing brief/style fields; when `creationMode === "ADAPTATION"`, swap the `brief` field's role for a `sourceText` textarea (the spec's Desired behavior: adaptation mode still uses `brief` as a short genre/tone note per `storyPlan.ts`'s existing `user_brief` field, with `sourceText` carrying the full pasted story — keep both fields, label `sourceText`'s textarea "Paste your story text"); add the style-mode `<select>` next to the existing `style` textarea, hiding/disabling `style` unless `styleMode === "CUSTOM"`.
- **Test / evidence:** this file has no existing test harness (none of `NewProjectForm`'s siblings do either — confirm via `ls apps/web/src/app/projects/new/*.test.*` before writing one); evidence is a manual check: `pnpm --filter web dev`, visit `/projects/new`, toggle to "Adapt a Story", confirm the source-text textarea appears and the POST body includes `creationMode: "ADAPTATION"` and the pasted text as `sourceText` (via the browser network tab).
- **Proof:** a screenshot or network-tab capture of the POST body showing the three new fields set correctly in both modes.
- **Command:** `cd apps/web && pnpm exec tsc --noEmit` (type-check only; the manual check above is the behavioral proof since no test harness exists for this file)
- **Owner:** rolepod-builder
- **Done when:** the manual check passes in both modes and `tsc --noEmit` is clean.
- **On fail:** check `updateField`/`updateAdvanced`'s existing setter pattern — the new fields must follow it exactly or the controlled-input state will desync.

## High-risk surfaces touched

- DB migration (schema change) → Task 1 — additive only (three new nullable/defaulted columns, no column drop, no data deletion, no backfill of existing rows beyond their defaults).

No auth, billing, credential, or deletion path in any task.

## Parallel layout

Track A (Tasks 1→2→3) and Track B (Task 4) run on one worktree/branch each once Task 1 merges to the shared base; no file overlap between tracks. Cohesion contract: `docs/rolepod/plans/2026-12-21-adapt-a-story-core-contract.md`.

## Failure policy

A task's own Command fails → fix within the owning track before starting the next task in that track; a cross-track regression (Track B's manual check fails only after a Track A merge) → bisect to the merging task, not Task 4's own diff.

## Changes during build

- Plan base: `e2c4437f21e7c6d4e9ebc843ba54c5cd2dcc5488` (current `HEAD` on branch `director-ai-expansion` at plan-writing time), branched to `adapt-a-story` before Task 1 dispatch. Pre-existing uncommitted files from earlier session work (untracked scripts, docs, handoffs) carried forward on the new branch, untouched by this plan.

- Task 1 (`1d096da`): COMPLETED, verified; pre-existing worker-timing flakes confirmed unrelated -> docs/rolepod/tasks/2026-12-21-adapt-a-story-core/task-01.md gate: no record -> docs/rolepod/tasks/2026-12-21-adapt-a-story-core/task-01.md

- Task 2 (`29ff574`): COMPLETED, verified: 2 new unit cases + 4 existing integration cases green gate: no record -> docs/rolepod/tasks/2026-12-21-adapt-a-story-core/task-02.md

- Task 4 (`3babc3b`): COMPLETED, verified: 5/5 tests pass; standards-lens MAJOR fixed and re-checked APPROVED-WITH-NITS gate: no record -> docs/rolepod/tasks/2026-12-21-adapt-a-story-core/task-04.md

- Task 3 (`56b7ac0`): COMPLETED, verified: 10/10 tests pass; NEEDS flagged for sceneBatch.ts speaker_slug validation gate: no record -> docs/rolepod/tasks/2026-12-21-adapt-a-story-core/task-03.md

## Follow-ups

- The `sourceText` length cap (spec's `(assumed)` 50,000 characters) is not enforced by any task above at the schema level — if the user wants a hard server-side cap, add a `.max(50_000)` to `projectSchema.sourceText` in a follow-up task; left open here since the spec only assumed a default, not a requirement.
- `packages/core/src/schemas/sceneBatch.ts`'s `speaker_slug` superRefine still only restricts to known slugs under `scriptStyle === "mixed"`, not `ADAPTATION` mode (flagged by Task 3's receipt and confirmed by Track A's standards-lens review, parked there as pre-existing/out-of-scope). Needs a follow-up task if stricter validation is wanted.
- `sceneScript.ts`'s `sourceTextRemaining` cursor-advance is a best-effort `indexOf`+slice match, which can land on an earlier repeated line in the source text rather than the intended span (Track A standards-lens MINOR). A future task adding verbatim-match validation/repair should start at this loop.

- Track A track-end review: standards APPROVED-WITH-NITS, spec REJECTED (2 MAJOR: tests only asserted prompt text, not LLM-response behavior) -> fixed (`fb73866`) -> spec re-check APPROVED. Reports: .rolepod/evidence/review/2026-12-21-adapt-a-story-core-trackA-{spec,standards,spec-r2}.md
- Final branch review (two tracks): REJECTED (2 MAJOR: no creationMode<->sourceText cross-field validation; style baseline hidden instead of visible/editable per spec) -> user decided style field should be visible+editable, matching the spec -> fixed (`c3c10b0`) -> re-check APPROVED. Reports: .rolepod/evidence/review/2026-12-21-adapt-a-story-core-final{,-r2}.md
- Phase 1 COMPLETE. HEAD: `c3c10b0a08c284bab42eebbd6fa2352080029b70` on branch `adapt-a-story`. Not pushed, no PR opened.
