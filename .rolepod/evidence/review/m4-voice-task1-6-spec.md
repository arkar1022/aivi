# M4 Voice — Spec Lens Review

## Scope
Diff read in full (4410 lines, 33 files). Read (not skipped): `burmeseNormalize.ts`, `burmeseSyllables.ts`, `fitStrategy.ts`, `ttsFitCheck.ts`, `ttsProviders.ts`, `AzureTTSProvider.ts`, `EdgeTTSProvider.ts`, `voFit.ts`, `scenes/run/route.ts`, `audio/select/route.ts`, `audio/upload/route.ts`, `audio/retry/route.ts` (via plan excerpt + diff), `SceneBoard.tsx` (handlers + render block), `page.tsx` (asset query). Skipped (read only via diff stat, trusted against plan's own task-02/03/04 descriptions and not independently re-verified line-by-line): the six `*.test.ts` files — not re-run, not re-read in full; spec-lens scope is production code vs. spec.
**Snapshot H1 (immutable):** `0d2ce8ce9690ccf9183bff88b18c0342bca0bf4e`, tree `68e96f3`.

## Read
Traced: §6.2 normalization order (Zawgyi detect→convert, digits, emoji, pause) in `burmeseNormalize.ts`; §6.3 ladder (`decideFitAction`) and its wiring in `ttsFitCheck.ts`'s loop (rate_up→shorten→extend/accept_short, `loopRatePercent`/`shortenAttempts` state threaded correctly, shorten capped at 2 via `shortenAttempts<2`); VO-Fitter input object vs. AGENT_PROMPTS §4 (matches field-for-field); SRT cue derivation from `synthesis.words[0].start`/`words[last].end` (one per-scene cue from real boundary data, matching §4.6/§9's "per-scene SRT cue from word boundaries", not per-word — EDL §9 subtitle track is itself per-cue, not per-word, so this is the correct grain); `AzureTTSProvider`/`EdgeTTSProvider` fallback order via `ttsProviders.ts` (Azure rows first, then one unconditional `EdgeTTSProvider`, matching §8.3); `scenes/run`, `audio/{retry,upload,select}` routes against §11.

## Risk surfaces touched
Credential decryption/Azure API construction (`ttsProviders.ts` `wrapCredential`) — `apiKey` stays in local closure, never logged/returned; R4-flagged per plan, out of this spec-lens brief (separate security pass named in plan).

## Findings
- `apps/web/src/app/projects/[id]/scenes/SceneBoard.tsx:388-406` (handleGenerateAudio) / `apps/web/src/app/api/projects/[id]/scenes/run/route.ts:108-134` — MAJOR — spec/behavior — The scene-board "Regenerate audio" button (shown once `audioTakes.length > 0`, line 598) calls `POST scenes/run {stages:["audio"], ids:[scene.id]}` with no `force`. `scenes/run`'s own idempotency key for audio is `sha256("TTS:${scene.id}")` when `force` is falsy (route.ts:109-111), identical to the key the *first* generation used — so `prisma.job.findUnique({idempotencyKey})` (route.ts:113) finds the original completed Job and returns it unchanged; no new Job is enqueued, and even if it were, `ttsFitCheck.ts`'s own `inputHash` dedupe (keyed on unchanged voice/normalized-text/rate) would reuse the existing `Asset` too. — Impact: clicking "Regenerate audio" after a scene already has one audio take is a silent no-op: no re-synthesis, no new take, `audioStatus` stays `SUCCEEDED`, the UI shows a brief spinner then nothing changes and no error surfaces — the user has no way to tell the click did nothing. This also diverges from the image slot's own pattern, where the single "Retry"/"Generate this scene" button (SceneBoard.tsx:284-308) always calls the dedicated, always-forcing `image/retry` route regardless of prior takes. — Fix direction: either point "Regenerate audio" at the existing `audio/retry` route (like the separate "Retry audio" button already does), or pass `force: true` from `scenes/run` once `audioTakes.length > 0`, mirroring `scenes/run/route.ts`'s own documented `force` flag (used correctly by `handleAudioRetry` → `audio/retry`, which is unaffected).

## Questions
None.

## Follow-ups
None beyond what the plan already tracks (scene-extend not implemented, VO-budget calibration blocked on real Azure cred, `ALLOW_SCENE_EXTEND` unwired, edge-tts WAV never honored, mock fixture undecodable, inputHash on initial text only, `scene_context` is `imagePrompt`-only, `{language_name}` unsubstituted) — none found worse than described; nothing new to add beyond the Regenerate-audio finding above.

## Tests reviewed
Not independently re-run or line-audited (spec-lens coverage prioritized production code per the 20-tool-call budget); plan's own Task 1/2/3/4/5 receipts report green suites after each task and a Lead-caught cross-package lint regression (Task 3) that was fixed and re-verified — taken as given, not re-verified here.

## Recommendation
REJECTED — one MAJOR: `apps/web/src/app/projects/[id]/scenes/SceneBoard.tsx:388-406` / `apps/web/src/app/api/projects/[id]/scenes/run/route.ts:108-134`, the "Regenerate audio" control is a silent no-op once a scene already has an audio take. All seven numbered trace items (§6.2 order, §6.3 wiring, VO-Fitter shape, SRT grain, Azure/edge-tts fallback order, API surface, §6.1 padding target) hold against spec.
