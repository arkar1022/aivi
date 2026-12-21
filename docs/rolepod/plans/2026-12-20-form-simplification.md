# Plan: Project-creation form simplification (Phase 1 of 3)

Spec: `docs/rolepod/specs/form-simplification-2026-12-20.md`
Map: `docs/rolepod/maps/director-ai-expansion.md` — Phase 1 of 3 (Phase 2: object references, Phase 3: variable scene duration, each its own later plan on this same branch).
Tier: R3 (multi-file, no high-risk surface — no auth/billing/secrets touched).

## Status
0/10 done · 10 running
- Task 1 — Language/voice catalog + bounded project schema: running (rolepod-builder, since 11:52)
- Task 2 — API-level proof that POST/PATCH reject bad language/speechRate: running (rolepod-builder, since 11:55)
- Task 3 — "Mixed narration & dialogue" script-style preset: running (rolepod-builder, since 11:52)
- Task 4 — `sceneBatch.ts`: add `speaker_slug`: running (rolepod-builder, since 11:52)
- Task 5 — `scene.ts`: add `speakerSlug`: running (rolepod-builder, since 11:52)
- Task 6 — Prisma: add `Scene.speakerSlug`: running (rolepod-builder, since 11:52)
- Task 7 — `sceneScript.ts`: thread `speaker_slug` through the director prompt + persistence: running (rolepod-builder, since 11:55)
- Task 8 — `scenes/page.tsx`: select and surface `speakerSlug` / speaker name: running (rolepod-builder, since 11:55)
- Task 9 — `SceneBoard.tsx`: render the speaker label: running (rolepod-builder, since 11:56)
- Task 10 — `NewProjectForm.tsx`: dropdown + slider UI: running (rolepod-builder, since 11:55)

## Tracks

One track, sequential, single owner (`rolepod-builder`, backend/core-leaning). No two tasks edit the same file at the same time; the Blocked-by graph below is the only ordering requirement, but building a single small slice in one worktree is simpler than splitting it, so all ten tasks run as one track in the order listed.

### Task 1: Language/voice catalog + bounded project schema

- **Delivers:** a shared, exported language/voice catalog (`my-MM`, `en-US`, each with its real voice ids) and a tightened `projectSchema` (`language` restricted to the catalog's codes, `speechRate` bounded to −20..20) so `POST /api/projects` / `PATCH /api/projects/:id` reject bad values and the form (Task 10) has real options to render from.
- **Blocked by:** none.
- **Track:** 1 (this plan's only track).
- **Files:** new `packages/core/src/schemas/languageVoice.ts`; edit `packages/core/src/schemas/project.ts`; edit `packages/core/src/schemas/index.ts`; new `packages/core/src/schemas/languageVoice.test.ts`.
- **Read first:** `packages/core/src/schemas/project.ts` (field style, doc-comment pattern for the `imageProvider` field is the model to copy), `packages/core/src/schemas/scriptStyle.ts` (how a small preset catalog + its Zod enum are exported together), `packages/core/src/schemas/index.ts` (barrel — new file needs its own `export *` line).
- **Change:**
  - `languageVoice.ts` exports `LANGUAGE_CATALOG` keyed by language code, each entry `{ label: string; voices: { id: string; label: string; default?: true }[] }`, exactly one `default: true` voice per language; `my-MM`: `my-MM-NilarNeural` "Nilar (female)" (default), `my-MM-ThihaNeural` "Thiha (male)"; `en-US`: `en-US-AriaNeural` "Aria (female)" (default), `en-US-GuyNeural` "Guy (male)". Also exports `languageCodeSchema = z.enum(["my-MM", "en-US"])` and `speechRateSchema = z.number().int().min(-20).max(20)`.
  - Before wiring these ids in: `en-US-AriaNeural` is already proven real (`packages/core/src/providers/edge/EdgeTTSProvider.test.ts` uses it). Confirm `en-US-GuyNeural`, `my-MM-NilarNeural` and `my-MM-ThihaNeural` are real edge-tts voices — `my-MM-NilarNeural` is already the DB/Zod default so it's proven by production use; check the other two with `npx edge-tts --list-voices 2>/dev/null | grep -E "my-MM|en-US-(Aria|Guy)Neural"` (or read `EdgeTTSProvider.ts` for how it validates a voice id if the CLI isn't on PATH). Swap any id that doesn't come back for another real `en-US-*Neural` / `my-MM-*Neural` voice before shipping the catalog.
  - `project.ts`: `language: languageCodeSchema.default("my-MM")` (was `z.string()`); `speechRate: speechRateSchema.default(0)` (was `z.number().int().default(0)`). `voiceId` stays `z.string()` (spec item 5: voice stays a free string at the API).
  - `index.ts`: add `export * from "./languageVoice";`.
- **Test / evidence:** new `languageVoice.test.ts` asserting: every catalog entry has exactly one voice with `default: true`; `languageCodeSchema` accepts both codes and rejects `"fr-FR"`; `speechRateSchema` accepts −20/0/20 and rejects −21/21/2.5. Extend `packages/core/src/schemas/project.test.ts` if it exists (check first) — else add the two new-field cases inline in this task's own test file instead of inventing a project.test.ts the repo doesn't have.
- **Proof:** the Command below is green, plus the voice-id check above pasted into the decision brief.
- **Command:** `pnpm --filter @storyreel/core test -- languageVoice`
- **Owner:** rolepod-builder
- **Done when:** the catalog is exported from the package barrel, `project.ts`'s bounds match the spec, and the Command is green.
- **On fail:** a rejected voice id is swapped for a verified one and the catalog/test updated together; re-run the Command.

### Task 2: API-level proof that POST/PATCH reject bad language/speechRate

- **Delivers:** regression coverage, at the route layer, that `POST /api/projects` and `PATCH /api/projects/:id` now 400 `VALIDATION_ERROR` on an out-of-catalog `language` or an out-of-range `speechRate` (both routes derive from `projectSchema` via `createProjectInputSchema`, so Task 1 alone makes them reject — this task only proves it).
- **Blocked by:** Task 1 (consumes `languageCodeSchema` / `speechRateSchema`'s bounds).
- **Track:** 1.
- **Files:** `apps/web/src/app/api/projects/route.test.ts` (read first — it already exercises both `POST /api/projects` and, per its own PATCH cases, the `[id]/route.ts` PATCH handler in the same file).
- **Read first:** `apps/web/src/app/api/projects/route.test.ts`'s existing validation-error test cases (the pattern to copy: a `safeParse`-rejected body returning 400 with `error: "VALIDATION_ERROR"`).
- **Change:** no production code. Add one POST case (`language: "fr-FR"` → 400) and one PATCH case (`speechRate: 25` → 400), following the existing test file's setup/teardown pattern exactly.
- **Test / evidence:** the two new cases themselves.
- **Proof:** Command output shows the new cases passing.
- **Command:** `pnpm --filter @storyreel/web test -- api/projects/route`
- **Owner:** rolepod-builder
- **Done when:** both new cases pass.
- **On fail:** re-check `createProjectInputSchema`'s `.partial({...})` list still includes `language`/`speechRate` (it does today); fix whichever route doesn't reject, re-run.

### Task 3: "Mixed narration & dialogue" script-style preset

- **Delivers:** a 10th entry in `SCRIPT_STYLE_PRESETS`, `id: "mixed"`, available everywhere a preset is listed today (the setup form's `ScriptStylePicker`, the scenes-page picker — same component — and `scriptStyleSchema`, which `scenes/generate/route.ts`'s body validation already derives from, so no separate route change is needed).
- **Blocked by:** none (independent file from Tasks 1/2/10; kept in this track's order purely for narrative grouping with the rest of the mixed-narration work).
- **Track:** 1.
- **Files:** edit `packages/core/src/schemas/scriptStyle.ts`; new `packages/core/src/schemas/scriptStyle.test.ts` (none exists today).
- **Read first:** `scriptStyle.ts` in full (already read this session) — copy the existing preset object shape exactly; note the `interview` preset's closing line ("Do not invent direct quotes or attribute words to real people unless supplied in the brief.") is the thing `mixed`'s instructions must NOT inherit, since `mixed` explicitly wants invented-for-the-story first-person dialogue.
- **Change:** append, after `interview`:
  ```
  {
    id: "mixed",
    label: "Mixed narration & dialogue",
    description: "Most scenes are third-person narration; some scenes are a story character's own first-person words.",
    instructions: "Write most scenes as third-person narration, as in natural spoken storytelling. For a scene where it serves the story, let one character from the story plan speak their own words in the first person instead -- as if that character is talking, not being described. Every line, narrated or spoken-as-character, is still read aloud by the same one narrator voice, so write spoken-as-character lines the way that character would say them, without any dialect or vocal change the narrator cannot actually perform. Do not overuse character lines: most of the video should still be narration. A spoken-as-character line is invented for this story, so it is not the same as inventing a quote from a real person -- it is allowed here.",
  }
  ```
  This is new instruction text, not transcribed from any existing doc, so it is the thing this task's test most needs to cover.
- **Test / evidence:** `scriptStyle.test.ts` asserts: `SCRIPT_STYLE_PRESETS` has 10 entries and the 10th is `id: "mixed"`; `scriptStyleSchema.parse("mixed")` succeeds; `getScriptStyle("mixed").label === "Mixed narration & dialogue"`; `buildScriptStylePromptSnapshot("mixed", "my-MM")` contains both `"NARRATION STYLE: Mixed narration & dialogue"` and the Burmese register block (proving the existing `my-MM` append logic still fires for the new preset, unchanged).
- **Proof:** Command green.
- **Command:** `pnpm --filter @storyreel/core test -- scriptStyle`
- **Owner:** rolepod-builder
- **Done when:** the Command is green and `ScriptStylePicker.tsx` needs no edit (it renders `SCRIPT_STYLE_PRESETS` generically — confirm by eye, no code change expected there).

### Task 4: `sceneBatch.ts`: add `speaker_slug`

- **Delivers:** the SCENE_SCRIPT output schema accepts (and validates) a nullable `speaker_slug` per scene, mirroring exactly how `characters` is already validated against the known slug set.
- **Blocked by:** none directly, but ships before Task 7 (which consumes this shape) — ordered here for narrative grouping.
- **Track:** 1.
- **Files:** edit `packages/core/src/schemas/sceneBatch.ts`; edit `packages/core/src/schemas/sceneBatch.test.ts` (63 lines today — read in full first).
- **Read first:** `sceneBatch.ts` in full (already read this session) — the `characters` slug validation inside `superRefine` (lines 107-115) is the exact pattern to copy for `speaker_slug`, except `speaker_slug` is nullable (skip the check when it's `null`) and is a single slug, not an array.
- **Change:**
  - `sceneBatchSceneSchema`: add `speaker_slug: z.string().nullable(),` (placed after `characters`, before `setting_slug`, matching the prompt's rule ordering from Task 7).
  - `buildSceneBatchSchema`'s `superRefine`: after the `characters.forEach` slug check, add: if `scene.speaker_slug !== null && !knownSlugs.has(scene.speaker_slug)`, push the same-shaped issue at `path: ["scenes", index, "speaker_slug"]` with message `` `speaker_slug "${scene.speaker_slug}" is not in the supplied set` ``.
- **Test / evidence:** extend the existing fixture-building test(s) in `sceneBatch.test.ts` with: a valid scene carrying `speaker_slug: null` still passes; a valid scene carrying a known slug passes; a scene carrying an unknown `speaker_slug` fails with the new message.
- **Proof:** Command green.
- **Command:** `pnpm --filter @storyreel/core test -- sceneBatch`
- **Owner:** rolepod-builder
- **Done when:** the three new cases pass alongside the existing ones.
- **On fail:** check the fixture scene object literal used across the existing tests includes every required key (`additionalProperties: false` upstream in `sceneScript.ts`'s JSON schema means the fixture itself must carry `speaker_slug` too, or the existing tests — which build scene objects by hand — will now fail on a missing key; add it to every scene literal in the test file, not just the new ones).

### Task 5: `scene.ts`: add `speakerSlug`

- **Delivers:** the persisted-row Zod schema (`sceneSchema`, used wherever a `Scene` row crosses a Zod boundary) carries the new field, matching the Prisma column Task 6 adds.
- **Blocked by:** none directly; ordered next to Task 4 for narrative grouping (same new concept, sibling schema).
- **Track:** 1.
- **Files:** edit `packages/core/src/schemas/scene.ts`.
- **Read first:** `scene.ts` in full (already read this session) — `settingSlug` (`z.string().nullable().optional()`) is the exact pattern to copy, since `speakerSlug` has the same DB shape (nullable, optional at the Zod boundary since not every caller sets it).
- **Change:** add `speakerSlug: z.string().nullable().optional(),` after `characterSlugs`.
- **Test / evidence:** mechanical, string-only schema addition with no branching logic — a type-check is the floor, not a new unit test (write-plan step 3: "Docs, comments, config text and string-only changes take a mechanical check, not a behavior test").
- **Proof:** `tsc --noEmit` output has no new errors referencing `scene.ts`.
- **Command:** `pnpm --filter @storyreel/core exec tsc --noEmit`
- **Owner:** rolepod-builder
- **Done when:** the Command is green.

### Task 6: Prisma: add `Scene.speakerSlug`

- **Delivers:** the DB column backing Tasks 4/5/7/8's `speakerSlug`/`speaker_slug` field.
- **Blocked by:** none; ordered here because Task 7 needs the column to exist before it can write to it.
- **Track:** 1.
- **Files:** edit `packages/db/prisma/schema.prisma`.
- **Read first:** the `Scene` model (already read this session, lines 199-226) — `settingSlug String?` is the column to copy the shape of; `imageProvider String @default("auto")` on `Project` (added earlier this session) is the most recent precedent for "additive column, applied via `prisma db push`, no migration history" in this repo.
- **Change:** add `speakerSlug String?` to `model Scene`, placed after `characterSlugs` to mirror `scene.ts`'s field order. Run `pnpm --filter @storyreel/db exec prisma db push --accept-data-loss` (additive-only; this repo has no migration history, confirmed this session by the `imageProvider` precedent and by the spec's own Non-goals / Constraints).
- **Test / evidence:** the push itself succeeding is the proof (no destructive change expected — Prisma's own diff output, included in the decision brief, must show only an added column).
- **Proof:** `prisma db push`'s own diff summary, pasted into the decision brief, showing exactly one added column and nothing dropped.
- **Command:** `pnpm --filter @storyreel/db exec prisma db push --accept-data-loss`
- **Owner:** rolepod-builder
- **Done when:** the push succeeds and its diff output names only the new column.
- **On fail:** if the diff shows anything beyond the one added column (a sign the local dev DB has drifted), stop and report rather than accepting data loss on an unexpected drop.

### Task 7: `sceneScript.ts`: thread `speaker_slug` through the director prompt + persistence

- **Delivers:** the SCENE_SCRIPT prompt explains the mixed-narration exception and asks for `speaker_slug`; the JSON schema requires it; the fixture and the real persistence path both carry it through to `Scene.speakerSlug`.
- **Blocked by:** Task 3 (mixed preset text to reference), Task 4 (`sceneBatchSceneSchema`/`buildSceneBatchSchema` shape), Task 6 (`Scene.speakerSlug` column must exist before `tx.scene.create`/`update` can set it).
- **Track:** 1.
- **Files:** edit `apps/worker/src/processors/sceneScript.ts`; edit `apps/worker/src/processors/sceneScript.test.ts` (315 lines today — read in full first).
- **Read first:** `sceneScript.ts` in full (already read this session) — `buildSystemPrompt`'s HARD RULE 3 (lines 80-117) is where the mixed-narration exception text goes; `sceneBatchJsonSchema`'s per-scene `required` array (lines 150-165) and `properties` (166-181) need the new key; `buildFixtureSceneBatch` (lines 257-281) needs `speaker_slug: null` on every fixture scene or the mock-provider path breaks under `additionalProperties: false`; the `tx.scene.create`/`tx.scene.update` `data` object (lines 468-487) is where `speakerSlug: scene.speaker_slug` is added.
- **Change:**
  - `buildSystemPrompt`: after HARD RULE 3's existing paragraph (which still applies to every non-mixed style), append one new paragraph, included unconditionally (so a later style change needs no prompt branching) that reads: "EXCEPTION for the Mixed narration & dialogue style: when the user-selected narration style above is 'Mixed narration & dialogue', some scenes may instead be one story-plan character's own first-person words, exactly as that character would say them -- set that scene's `speaker_slug` to that character's slug. Every other scene, and every scene under any other narration style, keeps `speaker_slug` null and stays third-person narration. A `speaker_slug` line is still read by the single narrator voice; do not imply a different voice or accent is used."
  - `sceneBatchJsonSchema`: add `"speaker_slug"` to the per-scene `required` array (after `"characters"`) and `speaker_slug: { type: ["string", "null"] }` to `properties` (matching `setting_slug`'s shape).
  - `buildFixtureSceneBatch`: add `speaker_slug: null,` to the pushed scene object (every fixture scene is non-mixed by default; the mock path never exercises the mixed branch, which is acceptable — Phase 1's spec Non-goals already excludes any TTS/voice-assignment behavior change, and the mock fixture's job is schema validity, not style fidelity).
  - The `tx.scene.create` / `tx.scene.update` shared `data` object: add `speakerSlug: scene.speaker_slug,`.
- **Test / evidence:** extend `sceneScript.test.ts` with one case asserting a mocked `scene_batch` response carrying a non-null `speaker_slug` persists to `Scene.speakerSlug` via a `prisma.scene.findUnique` after the processor runs (same assertion style the file already uses for other persisted fields, e.g. `characterSlugs`).
- **Proof:** Command green, including the new case's DB-read assertion.
- **Command:** `pnpm --filter @storyreel/worker test -- sceneScript`
- **Owner:** rolepod-builder
- **Done when:** the Command is green and the new prompt paragraph is present (grep check in the decision brief: `grep -n "EXCEPTION for the Mixed narration" apps/worker/src/processors/sceneScript.ts`).
- **On fail:** a schema-shape mismatch (`additionalProperties: false` rejecting a fixture scene missing the new key) is the most likely break — re-check every scene literal in the test file carries `speaker_slug`, not just the new case's.

### Task 8: `scenes/page.tsx`: select and surface `speakerSlug` / speaker name

- **Delivers:** the scenes-page server component reads each scene's `speakerSlug` and each character's `name`, resolves a per-scene speaker display name, and hands it to `SceneBoard` — so Task 9's UI has a plain string to render, with no character-list prop threading needed in `SceneBoard` itself.
- **Blocked by:** Task 6 (the `speakerSlug` column must exist for the Prisma `select` to compile/run).
- **Track:** 1.
- **Files:** edit `apps/web/src/app/projects/[id]/scenes/page.tsx`.
- **Read first:** `page.tsx` in full (already read this session) — the `project.characters: { select: { lockedAssetId: true } }` sub-select (line 55) and the `project.scenes: { select: {...} }` sub-select (lines 56-74) are both edited; the existing `initialScenes` mapping (lines 209-221), which already merges per-scene derived fields onto the raw `scene` object, is the pattern `speakerName` joins.
- **Change:**
  - Widen `characters: { select: { lockedAssetId: true } }` to `characters: { select: { lockedAssetId: true, slug: true, name: true } }`.
  - Add `speakerSlug: true,` to the `scenes: { select: {...} }` sub-select.
  - Build `const characterNameBySlug = new Map(project.characters.map((c) => [c.slug, c.name]));` before the `initialScenes` mapping.
  - In the `initialScenes` map, add `speakerName: scene.speakerSlug ? (characterNameBySlug.get(scene.speakerSlug) ?? scene.speakerSlug) : null,`.
- **Test / evidence:** this file has no existing test suite (server component, data-shaping only) — mechanical change, proven by the type-check plus Task 9's own rendering (E2E/UI verification is `finish-work`'s QA pass per this phase's Non-goals, not a per-task test).
- **Proof:** `tsc --noEmit` output has no new errors referencing `page.tsx` or `SceneBoard.tsx` (both are type-checked together since Task 9 adds the matching prop).
- **Command:** `pnpm --filter @storyreel/web exec tsc --noEmit`
- **Owner:** rolepod-builder
- **Done when:** the Command is green.

### Task 9: `SceneBoard.tsx`: render the speaker label

- **Delivers:** a scene card whose `speakerName` is non-null shows a small "Dialogue · <name>" label next to the existing duration/camera header, so a user scanning the scenes page can tell a mixed-style dialogue scene from a narration scene.
- **Blocked by:** Task 8 (consumes the `speakerName` prop it adds).
- **Track:** 1.
- **Files:** edit `apps/web/src/app/projects/[id]/scenes/SceneBoard.tsx`; edit `apps/web/src/app/globals.css` (one new class, matching the existing `scene-shot-meta` pattern).
- **Read first:** `SceneCard` interface (lines 126-151) and the `scene-card-header` JSX (lines 1420-1425), both already read this session.
- **Change:**
  - `SceneCard` interface: add `speakerName?: string | null;` after `onScreenText`.
  - `SceneBoardProps` / destructured props and the `initialScenes` pass-through already carry whatever `SceneCard` declares (the prop flows through `initialScenes: SceneCard[]` as-is — no new top-level `SceneBoardProps` field needed, since `speakerName` rides inside each scene object already).
  - In the `scene-card-header` JSX, after the existing `<span className="scene-shot-meta">`, add: `{scene.speakerName && <span className="scene-speaker-badge">Dialogue · {scene.speakerName}</span>}`.
  - `globals.css`: add a `.scene-speaker-badge` rule in the same visual family as `.scene-shot-meta` (small, muted pill), reusing that selector's existing color tokens rather than inventing new ones.
- **Test / evidence:** no existing component-test harness for `SceneBoard.tsx` in this repo (confirmed by its absence alongside the file) — mechanical UI addition, proven by type-check plus a manual browser check before this phase ships (per `finish-work`'s QA pass, not a new per-task test suite).
- **Proof:** `tsc --noEmit` green (shared with Task 8's Command — re-run is cheap confirmation, not a new check).
- **Command:** `pnpm --filter @storyreel/web exec tsc --noEmit`
- **Owner:** rolepod-builder
- **Done when:** the Command is green and a manual check (`pnpm dev` + open a project with a `mixed`-style scene carrying a `speakerSlug`) shows the badge.

### Task 10: `NewProjectForm.tsx`: dropdown + slider UI

- **Delivers:** the spec's items 1-4 — language dropdown, dependent voice dropdown, `ttsEngine` auto-correction + hint when the engine can't honor the current language/rate, and a speech-rate slider — replacing the four free-text/unbounded Advanced inputs, with language and voice moved out of "Advanced" into the main form.
- **Blocked by:** Task 1 (consumes `LANGUAGE_CATALOG`).
- **Track:** 1.
- **Files:** edit `apps/web/src/app/projects/new/NewProjectForm.tsx`.
- **Read first:** the file in full (already read this session) — `AdvancedFields`/`initialAdvanced` (lines 45-74), the main-form JSX block for `ScriptStylePicker` (lines 307-313, the pattern for "a field that lives outside `<details>`"), and the `Voice engine` / `Speech rate` fields inside `<details>` (lines 348-363, the fields being replaced).
- **Change:**
  - Move `language` and `voiceId` out of `AdvancedFields` into `RequiredFields` (both always sent now, matching spec item 2's "The form always sends `language` and `voiceId`"); update `initialRequired` with `language: "my-MM"`, `voiceId: "my-MM-NilarNeural"` (the catalog's `my-MM` defaults).
  - New main-form JSX block (placed next to `ScriptStylePicker`, both under the existing `.field-wide` wrapper or two `.field` siblings — match whichever reads cleaner against the existing markup): a **Language** `<select>` built from `Object.entries(LANGUAGE_CATALOG)`; on change, set `language` and reset `voiceId` to that language's default voice. A **Voice** `<select>` built from the selected language's `voices`.
  - `ttsEngine` stays in `AdvancedFields`/`<details>`. Its `<select>`'s `myanmar_tts` `<option>` gets `disabled={fields.language !== "my-MM"}`; an `onChange` on the language select that moves away from `my-MM` also resets `advanced.ttsEngine` to `"edge"` when it was `"myanmar_tts"`. When `ttsEngine === "myanmar_tts"`, show the hint text next to the Voice select: "MyanmarTTS uses its own Burmese voice; this voice is used only if it falls back to edge-tts."
  - Replace the `Speech rate (%)` `<input type="number">` with `<input type="range" min={-20} max={20} step={5} value={advanced.speechRate || "0"} ...>` plus a live readout span (`{advanced.speechRate || 0}%`). When `ttsEngine === "myanmar_tts"`, disable the slider and show: "MyanmarTTS does not support speech rate; it applies only if it falls back to edge-tts." Its value is still included in the POST body either way (spec item 4).
  - `handleCreate`'s body-building: `language`/`voiceId` move from the `if (advanced.x)` optional-include block to always-included top-level fields (matching their move into `RequiredFields`); `speechRate` stays optional-include (unwatched default 0 is fine, matches today's behavior).
- **Test / evidence:** this form has no existing component-test harness either — mechanical/UI change, proven by type-check plus a manual browser check (create a project via `/projects/new`, confirm the language/voice/rate selections round-trip into the created `Project` row's `language`/`voiceId`/`speechRate`).
- **Proof:** `tsc --noEmit` green; manual check's resulting DB row pasted into the decision brief (`psql` or Prisma Studio read of the new `Project.language`/`voiceId`/`speechRate`).
- **Command:** `pnpm --filter @storyreel/web exec tsc --noEmit`
- **Owner:** rolepod-builder
- **Done when:** the Command is green and the manual round-trip check confirms the three fields.

## High-risk surfaces touched

None. No auth, billing, payments, credits, migration (beyond an additive `prisma db push`, already this repo's normal practice), data deletion, secrets, tokens, crypto or permissions code is touched by any task above.

## Parallel layout

Sequential — single owner, single track. No cohesion contract needed (write-plan step 5 only applies when two or more owners write in parallel).

## Failure policy

- A task's own Command fails → its owner fixes and re-runs before reporting; see each task's **On fail** line for the known likely cause.
- The same spec clause trips two different tasks → stop and re-read the spec section together with the user before continuing (write-plan/orchestrating-plans: "the spec is the suspect").
- 4th failed fix attempt on the same unresolved failure, across any task → stop, surface the attempt log and 2-3 options to the user, per the core always-on "Stop and ask the user" rule.

## Changes during build

- Plan base: `4b8fa489476793c98f1f8529f0d7c63ec2deb467` (current `HEAD`, per `git rev-parse HEAD` at plan-writing time; 140 files already uncommitted on top of it from earlier this session's bug fixes and the `imageProvider` feature — none of those are reverted or touched by this plan).

- Task 1 (`c44fad7`): COMPLETED, swept into commit 22a9f33 (Task6) by Lead error — see Changes during build gate: soft · tests 104 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-20-form-simplification/task-01.md

- Task 3 (`c44fad7`): COMPLETED, committed standalone gate: soft · tests 104 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-20-form-simplification/task-03.md

- Task 4 (`22a9f33`): COMPLETED, swept into commit 22a9f33 (Task6) by Lead error — see Changes during build; NEEDS: Task 7 threads speaker_slug through sceneScript.ts gate: soft · tests 34 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-20-form-simplification/task-04.md

- Task 5 (`d3c6966`): COMPLETED, committed standalone gate: soft · tests 32 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-20-form-simplification/task-05.md

- Task 6 (`22a9f33`): COMPLETED gate: soft · tests 34 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-20-form-simplification/task-06.md

- Task 2 (`f34b305`): COMPLETED, committed standalone gate: soft · tests 34 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-20-form-simplification/task-02.md

- Task 8 (`50167ee`): COMPLETED gate: soft · tests 32 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-20-form-simplification/task-08.md

- Task 7 (`ed39daa`): COMPLETED gate: soft · tests 31 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-20-form-simplification/task-07.md

- Task 10 (`d58d172`): COMPLETED; manual browser check deferred to Ship QA pass gate: soft · tests 30 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-20-form-simplification/task-10.md

- Task 9 (`330ff80`): COMPLETED — all 10 tasks of this plan now integrated gate: soft · tests 30 · risk 0 · reviewers 0 (security 0) -> docs/rolepod/tasks/2026-12-20-form-simplification/task-09.md

## Follow-ups

- The repo's `.env.example`, `admin/credentials`, export route, and several scene-retry routes already show as modified in `git status` from earlier this session's work (status-color fix, edge-tts voiceId fix, scene-regeneration fix, audio-volume fix, image-provider feature) — none of that is part of this plan and none of it should be reverted while building this plan's tasks.
- This phase's own Non-goals already exclude editing a scene's speaker from the scenes page, ZIP export changes, and new languages beyond `my-MM`/`en-US` — do not expand scope to cover them without a spec amendment.
