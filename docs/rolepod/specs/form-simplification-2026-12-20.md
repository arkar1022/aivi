# Project-creation form simplification Spec

Phase 1 of `docs/rolepod/maps/director-ai-expansion.md`. Lands before Phase 2 (object references) and Phase 3 (variable scene duration), which edit the same SCENE_SCRIPT prompt / `scene_batch` schema surface.

## Goal
A user creating a project at `/projects/new` can fill the voice and narration settings by choosing from lists and a slider instead of guessing free-text values, and can pick a new "mixed" narration style in which some scenes are third-person narration and others are a character's own first-person words, all read by one narrator voice.

## User / actor
The signed-in project owner using the `/projects/new` setup form (and the narration-style picker on the scenes page, which reuses the same preset list). The SCENE_SCRIPT worker is the downstream consumer of the new style.

## Non-goals
- Per-character TTS voices, voice switching per scene, or multi-voice audio mixing for dialogue lines (Decided in the map: one narrator voice throughout).
- Any change to `ttsFitCheck.ts`, the TTS providers, or the VO-Fitter shorten agent.
- Editing a scene's speaker from the scenes page (the scene PATCH route's editable fields stay `voiceover`, `imagePrompt`, `motionPrompt`, `camera`, `onScreenText`).
- Adding languages beyond the two the pipeline already names (`my-MM`, `en-US`), or making English reach Burmese-level quality (the syllable budget and Burmese normalizer stay Burmese-only).
- Introducing a Prisma migration history; this repo applies schema with `prisma db push` (README, `docs/STATUS.md`), and this slice follows that.
- Reworking the other free-text fields (Style, Genre, Audience, Style preset, Character notes, Budget cap), the reference-image step, or the Layout / Target length inputs.
- Object slugs (Phase 2) and duration / sub-clip fields (Phase 3).

## Current behavior
Product: change

- `apps/web/src/app/projects/new/NewProjectForm.tsx`: under "Advanced", **Language** and **Voice ID** are plain `<input>` text fields with empty defaults; **Speech rate (%)** is an unbounded `type="number"` input; **Voice engine** is a `<select>` (`edge` / `myanmar_tts`). Empty fields are omitted from the POST body, so the DB defaults apply (`language` `my-MM`, `voiceId` `my-MM-NilarNeural`, `speechRate` `0`). Language and voice are independent: picking a language never changes the voice. The narration style is a `ScriptStylePicker` select, sent as `tone`.
- `packages/core/src/schemas/project.ts`: `language: z.string()`, `voiceId: z.string()`, `speechRate: z.number().int()` — no list, no bounds. `apps/web/src/app/api/projects/route.ts`'s `createProjectInputSchema` derives from it, and `PATCH /api/projects/:id` derives from that, so both accept any language, voice, or integer rate.
- No list of supported languages or voices exists. The only language knowledge is `LANGUAGE_NAMES` (`my-MM` → Burmese, `en-US` → English), duplicated in `apps/worker/src/processors/storyPlan.ts` and `sceneScript.ts`. Voice strings appear only as the `my-MM-NilarNeural` default (Prisma, Zod, `.env` `DEFAULT_VOICE`) and `en-US-AriaNeural` in `EdgeTTSProvider.test.ts`.
- TTS: `ttsFitCheck.ts` synthesizes with `project.voiceId` and `ratePercent = project.speechRate + loopRatePercent`, where the fit loop (`packages/core/src/pipeline/fitStrategy.ts`) adds +10 then +20. `EdgeTTSProvider` and `AzureTTSProvider` apply both voice and rate. `MyanmarTTSProvider` ignores both: its own comment says `ratePercent` is not applied because the Space exposes no rate parameter, and it never reads `req.voice`. It is a Burmese-only model and falls back to edge-tts.
- `packages/core/src/schemas/scriptStyle.ts`: `SCRIPT_STYLE_PRESETS` has 9 presets: `documentary`, `comedy`, `conversation`, `presenter`, `educational`, `storytelling`, `news`, `inspirational`, `interview`. `getScriptStyle` falls back to index 2 (`conversation`). `buildScriptStylePromptSnapshot` renders `NARRATION STYLE: <label>\n<instructions>` plus a Burmese register block for `my-MM`. The `interview` preset's instructions end with "Do not invent direct quotes or attribute words to real people unless supplied in the brief." The scenes-page regenerate route (`scenes/generate/route.ts`) validates `tone` against `scriptStyleSchema`.
- `apps/worker/src/processors/sceneScript.ts`: HARD RULE 3 says "Write one coherent narration across the scenes" and that the voiceover holds "ONLY words the narrator should speak". The style snapshot is appended after rule 3. `sceneBatchJsonSchema` lists 14 required per-scene properties with `additionalProperties: false`. `sceneBatchSceneSchema` (`packages/core/src/schemas/sceneBatch.ts`) mirrors them. The Prisma `Scene` model and `buildFixtureSceneBatch` carry the same fields. No field marks a line as narration or a character's own words. `previous_scenes` continuity carry holds `index`, `voiceover`, `continuity_note`.
- Affected consumers of the new scene field: `packages/core/src/schemas/scene.ts` `sceneSchema` (in scope), the scenes page `SceneBoard` scene cards (in scope, read-only label), the scene PATCH route (Non-goal), `zip.ts` export (unchanged: it copies named fields only).

## Desired behavior
Added / Changed:

1. **Language dropdown** (changed: text input → `<select>`). Options come from a new shared catalog in `@storyreel/core`: `my-MM` "Burmese (မြန်မာ)" (default, preselected) and `en-US` "English (US)".
2. **Voice dropdown** (changed: Voice ID text input → `<select>`). Options are the selected language's catalog voices. Changing the language auto-selects that language's default voice. `my-MM`: `my-MM-NilarNeural` "Nilar (female)" (default), `my-MM-ThihaNeural` "Thiha (male)". `en-US`: `en-US-AriaNeural` "Aria (female)" (default), `en-US-GuyNeural` "Guy (male)". The form always sends `language` and `voiceId`.
3. **Voice engine**: when the language is not `my-MM`, the `myanmar_tts` option is disabled and the engine is set to `edge`, because MyanmarTTS is a Burmese-only model. When `myanmar_tts` is selected, the voice select shows a hint: "MyanmarTTS uses its own Burmese voice; this voice is used only if it falls back to edge-tts."
4. **Speech rate slider** (changed: number input → `<input type="range">`). Range is −20 to +20 in steps of 5, default 0, with a live "+5%" style readout. When the engine is `myanmar_tts`, the slider is disabled with the hint "MyanmarTTS does not support speech rate; it applies only if it falls back to edge-tts." Its value is still sent.
5. **API validation** (changed): `POST /api/projects` and `PATCH /api/projects/:id` reject a `speechRate` outside −20..20 and a `language` outside the catalog with `400 VALIDATION_ERROR`. `voiceId` stays a free string at the API.
6. **"Mixed narration & dialogue" style** (added): a 10th preset `mixed`, appended after `interview`. It appears in every place that lists presets (setup form, scenes-page picker, `scriptStyleSchema`). With `mixed`, the SCENE_SCRIPT output interleaves third-person narration scenes with scenes where one story-plan character speaks their own first-person words. Every line is read by the project's one narrator voice.
7. **Per-scene speaker** (added): every generated scene carries `speaker_slug` (`speakerSlug` on the `Scene` row). It is `null` for narration and holds a story-plan character slug for a dialogue line. On the scenes page, a scene with a non-null `speakerSlug` shows a read-only "Dialogue · <character name>" label.
8. For every non-`mixed` style, generated scenes behave exactly as today and persist `speakerSlug = null`.

## Success criteria
- `/projects/new` shows Language and Voice as dropdowns. Switching Language from Burmese to English changes the Voice options to the two English voices and preselects `en-US-AriaNeural` — proven by: new `apps/web/src/app/projects/new/NewProjectForm.test.tsx` (`pnpm --filter @storyreel/web test -- NewProjectForm`), plus a one-time browser observation in Verify.
- Submitting the form untouched sends `language: "my-MM"`, `voiceId: "my-MM-NilarNeural"`, `speechRate: 0`, `ttsEngine: "edge"` — proven by: `NewProjectForm.test.tsx` asserting the mocked `fetch` body.
- Selecting `myanmar_tts` disables the speech-rate slider and shows both hints, and selecting English disables the `myanmar_tts` option — proven by: `NewProjectForm.test.tsx`.
- `POST /api/projects` with `speechRate: 25` or `language: "fr-FR"` returns 400 `VALIDATION_ERROR`, and `speechRate: -20` and `20` are accepted — proven by: new cases in `apps/web/src/app/api/projects/route.test.ts` (`pnpm --filter @storyreel/web test -- api/projects/route`, needs the dev Postgres).
- `scriptStyleSchema.parse("mixed")` succeeds, the preset list has 10 entries with `mixed` last, and `getScriptStyle(undefined).id` is still `conversation` — proven by: new `packages/core/src/schemas/scriptStyle.test.ts` (`pnpm --filter @storyreel/core test -- scriptStyle`).
- `buildSceneBatchSchema` accepts a mixed-mode scene whose `speaker_slug` is a known character slug, rejects an unknown slug, and accepts `speaker_slug: null` — proven by: new cases in `packages/core/src/schemas/sceneBatch.test.ts`.
- A SCENE_SCRIPT run on a `tone: "mixed"` project sends a system prompt containing the MIXED VOICE-OVER block and persists the fixture's `speaker_slug` as `Scene.speakerSlug`. A run on a `tone: "conversation"` project contains no MIXED block and persists `speakerSlug = null` even when the LLM returned a slug — proven by: new cases in `apps/worker/src/processors/sceneScript.test.ts` using its existing `RecordingMockLLMProvider` (`pnpm --filter @storyreel/worker test -- sceneScript`).
- Existing `Scene` rows remain readable after the schema push, with `speakerSlug` null — proven by: `pnpm --filter @storyreel/db exec prisma db push` succeeding with no data-loss prompt, then the existing `sceneScript.test.ts` and `route.test.ts` suites passing.
- A real mixed project's scenes page shows at least one "Dialogue · <name>" label and at least one unlabeled narration scene, and the exported audio uses one voice throughout — proven by: one manual run in Verify against a real LLM (not observable under mocks).

## Testing decisions
- **Core seams (pure, fast):** new `packages/core/src/schemas/scriptStyle.test.ts` covers the preset count and order, `mixed` parsing, the fallback, and that `buildScriptStylePromptSnapshot("mixed")` contains the mixed instructions. New `packages/core/src/schemas/voices.test.ts` checks that every language has at least one voice, the default voice belongs to its language, and `defaultVoiceFor("en-US")` returns `en-US-AriaNeural`. The existing `sceneBatch.test.ts` gains `speaker_slug` cases and keeps its current fixtures valid by adding `speaker_slug: null`. The existing `project.test.ts` round-trip stays green.
- **API seam:** `apps/web/src/app/api/projects/route.test.ts` (prior art: its "creates a project row" case) gets boundary cases: −20 and 20 accepted, −25 and 25 rejected, unknown language rejected.
- **Worker seam:** `apps/worker/src/processors/sceneScript.test.ts` (prior art: `RecordingMockLLMProvider` asserting recorded LLM input) gets a mixed-tone case and a non-mixed case. `buildFixtureSceneBatch` emits `speaker_slug` = the first known character slug on even indices when the user input carries `script_style: "mixed"` and there is a known slug; otherwise it emits `null`. This keeps the fixture schema-valid and exercises both branches.
- **New UI seam:** no component test exists in `apps/web` today. `@testing-library/react` and `jsdom` are already devDependencies but unused. `NewProjectForm.test.tsx` is the first one, with a `// @vitest-environment jsdom` pragma, `next/navigation` mocked, and `fetch` stubbed. It is justified because the language→voice coupling and the engine-dependent disabling are client-only logic that no API test reaches. No permanent E2E.
- **Phase-end review:** the spec lens checks that all four scene-shape surfaces (JSON schema, Zod, Prisma, fixture) carry `speaker_slug` / `speakerSlug` consistently, and that non-mixed prompts are unchanged apart from the one-line rule 9.

## Constraints
- Stack as-is: Next.js web form with plain controlled state (no form library), Zod in `@storyreel/core`, Prisma 5 with `prisma db push`, BullMQ worker, vitest.
- No new dependencies.
- Build after nothing and before Phase 2 (map Ground rules). Phase 2 and Phase 3 plans read this slice's post-change `sceneScript.ts` / `sceneBatch.ts`.
- The OpenAI structured-output `scene_batch` schema must stay strict (`additionalProperties: false`, every property in `required`). So the new field is required-and-nullable, not optional.
- Rollback: revert the code. The added `Scene.speakerSlug` column is nullable and unread by the old code, so it can stay in place. Dropping it later with `db push` loses only speaker labels.

## High-risk surfaces
- **DB schema change:** one additive nullable column on `Scene`. It is non-destructive, existing rows get `NULL`, and it is applied with `prisma db push`, which should not prompt for data loss on an additive nullable column. A prompt there means stop and investigate.
- **LLM output contract (`scene_batch` JSON schema + Zod):** a new required property. A mismatch between the JSON schema and Zod would fail every SCENE_SCRIPT call, so the worker test covers both styles.
- **Internal API contract tightening:** `POST/PATCH /api/projects` now reject an out-of-range `speechRate` or an unknown `language`. The only caller is this app's own UI.
- No auth, secret, payment, or external-messaging surface is touched.

## Chosen approach
**Approach B (pragmatic): a single nullable `speaker_slug` per scene, plus a shared language/voice catalog in core.**

Language/voice catalog — new `packages/core/src/schemas/voices.ts`, exported through the schemas index:
```ts
export const SUPPORTED_LANGUAGES = [
  { code: "my-MM", label: "Burmese (မြန်မာ)", defaultVoiceId: "my-MM-NilarNeural",
    voices: [{ id: "my-MM-NilarNeural", label: "Nilar (female)" }, { id: "my-MM-ThihaNeural", label: "Thiha (male)" }] },
  { code: "en-US", label: "English (US)", defaultVoiceId: "en-US-AriaNeural",
    voices: [{ id: "en-US-AriaNeural", label: "Aria (female)" }, { id: "en-US-GuyNeural", label: "Guy (male)" }] },
] as const;
export const languageCodeSchema: z.ZodEnum<["my-MM", "en-US"]>;
export function defaultVoiceFor(code: string): string; // falls back to "my-MM-NilarNeural"
export const SPEECH_RATE_MIN = -20, SPEECH_RATE_MAX = 20, SPEECH_RATE_STEP = 5;
```
- `createProjectInputSchema` overrides `language: languageCodeSchema` and `speechRate: z.number().int().min(-20).max(20)` (both still optional). `projectSchema`, the persisted-row shape, stays permissive so existing rows with other values still parse. `PATCH` inherits the bounds via its existing derivation.
- The edge voice list is limited to the two voices per language that edge-tts serves for these locales. `my-MM` has exactly Nilar and Thiha.
- For `en-US`, Aria and Guy are long-standing edge voices. Before the build, verify them against the edge-tts voice list and replace any missing one with another listed `en-US-*Neural` voice (assumed)
- The speech-rate range of −20..+20 in steps of 5 keeps base plus the fit loop's +20 within +40% on edge-tts, where higher rates get noticeably hard to follow for Burmese (assumed)
- The language dropdown includes `en-US` even though the VO syllable budget and Burmese normalizer are Burmese-only. `en-US` is already named by both processors' `LANGUAGE_NAMES` and served by edge-tts. It is labeled plainly with no extra warning (assumed)

Mixed style — the 10th entry appended to `SCRIPT_STYLE_PRESETS`. Appending keeps `getScriptStyle`'s index-2 fallback and every existing id stable:
```ts
{ id: "mixed", label: "Mixed narration & dialogue",
  description: "Mostly narration, with key moments spoken in a character's own words.",
  instructions: "Tell the story mainly as third-person narration, and at key moments let a story character speak one line in their own first-person words. Mark each such line with that character's speaker_slug and use null for narration. Make it clear from the previous narration line or the line itself who is speaking, without speaker labels, quotation marks, or 'he said' tags. Dialogue may be written for fictional characters from the story plan; never invent words for real, identifiable people unless the brief supplies them. All lines are read by one narrator voice." }
```
The setup form's default style stays `conversation`.

Per-scene field (the agreed contract):
- JSON schema (`sceneBatchJsonSchema`): add `"speaker_slug"` to `required` and `speaker_slug: { type: ["string", "null"] }` to `properties`.
- Zod (`sceneBatchSceneSchema`): `speaker_slug: z.string().nullable()`. `buildSceneBatchSchema` gains `scriptStyle?: string | null`. When `scriptStyle === "mixed"` and `speaker_slug` is non-null, its `superRefine` adds an issue if the slug is not in `knownCharacterSlugs` (repairable via `callWithRepair`). When the style is not `mixed`, it does not validate the field.
- Prisma `Scene`: `speakerSlug String?`, with a doc comment: "null = narration; a Character slug = that character's own first-person line (mixed style only). Same narrator voice either way." No default and no backfill.
- Core `sceneSchema`: `speakerSlug: z.string().nullable().optional()`.
- Persistence in `processSceneScript`: `speakerSlug: project.tone === "mixed" ? scene.speaker_slug : null`. Normalizing instead of rejecting means a non-mixed run never spends a repair call on a field it ignores. The field is meaningful only in mixed mode, and that invariant holds in the DB.
- Continuity carry: `previous_scenes` entries add `speaker_slug`, so the next chunk keeps who-spoke context.
- `buildFixtureSceneBatch`: as in Testing decisions. `SceneScriptUserInput` gains `script_style: string | null` so the fixture can read it. The real LLM also benefits from seeing the style in the input.

Prompt reconciliation in `buildSystemPrompt`:
- New HARD RULE 9, for all styles: "speaker_slug: null unless the narration style below tells you otherwise." This is the only text added for non-mixed styles.
- When `scriptStyle === "mixed"`, a `MIXED VOICE-OVER` block is appended after the style snapshot. It states that rule 3's "one coherent narration" means one coherent story through-line across narration and dialogue lines. A dialogue line is still exactly one complete spoken sentence and follows rule 3's Burmese ending and "။" requirements. It is in the character's own voice and may use that character's natural register, still courteous. The speaker must be a slug from `known_character_slugs` and is normally listed in that scene's `characters`. Most scenes stay narration, and the opening and final scenes are narration. With no known characters, every scene is narration.
- Dialogue proportion and placement are prompt guidance only: the server enforces no minimum or maximum count of dialogue scenes and does not require the speaker to appear in that scene's `characters` (assumed)
- Invented quotes: unlike `interview`, which summarizes real viewpoints, `mixed` is for story-plan characters, and the brief-to-plan pipeline already invents those characters. The LLM may therefore write their lines. The `interview` rule is carried over for real people: no invented words attributed to real, identifiable people unless the brief supplies them. The `interview` preset itself is unchanged.
- The rule 3 sentence "The voiceover field must contain ONLY words the narrator should speak" still holds, since the narrator voice speaks the dialogue line. The mixed instructions forbid speaker labels so TTS never reads "Name:".

UI: `NewProjectForm.tsx` replaces the three inputs as in Desired behavior, using the catalog constants. Its initial state becomes `language: "my-MM"`, `voiceId: "my-MM-NilarNeural"`, `speechRate: "0"`, so the form always sends them. Speech rate and engine stay under Advanced.
- Language and voice move out of "Advanced" into the main form next to the narration style, since they are the fields the user found confusing (assumed)
- `ScriptStylePicker` needs no change, because it maps over `SCRIPT_STYLE_PRESETS`. `SceneBoard` renders the read-only speaker label, resolving the name from the project's characters and falling back to the slug.

Invariants: `speakerSlug` is non-null only on scenes generated under `tone === "mixed"`. A non-null value was a known character slug at generation time. Audio synthesis ignores `speakerSlug`.

## Rejected approaches
- **A (minimal): prompt-only, no new field.** The mixed preset just tells the LLM to write some first-person lines inside `voiceover`. This is the smallest diff, with no schema or DB change. Rejected because nothing can tell a dialogue line from narration afterwards. There is no server check that the speaker exists, no scenes-page label, and no continuity signal across chunks. Phase 2/3 would also inherit an implicit convention instead of a field. The cost of B over A is one nullable column and one schema property.
- **C (clean): two fields, `voiceover_mode: "narration" | "dialogue"` plus `speaker_slug: string | null`.** Mode is explicit and leaves room for future modes. Rejected because it allows invalid combinations (dialogue with a null speaker, narration with a speaker), which need a cross-field refine and repair calls. It also adds a second strict-schema property that every scene in every style must emit. With one voice decided, "mode" carries no information beyond "has a speaker". If a third mode is ever needed, an enum can be added alongside `speaker_slug` without breaking it.
- **Language→voice: keep voice as free text, only add the language dropdown.** Rejected because "which voice do I even type" is the actual complaint.
- **Language→voice: fetch the live edge-tts voice list at runtime.** Rejected as a network dependency in a setup form, offering voices no one has tested.
- **Speech rate: bounds on `projectSchema` itself.** Rejected because `projectSchema` is also the persisted-row shape, and tightening it could fail parsing of existing rows. The bounds go on the create/patch input only.

## Open questions
None
