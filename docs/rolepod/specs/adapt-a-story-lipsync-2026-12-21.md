# Adapt a Story — Dialogue Mouth Movement Spec

## Goal
When a scene's script is spoken dialogue and a specific character is credited as the speaker, that character's motion prompt asks Muse for subtle talking mouth movement during the sub-clip, instead of today's generic motion prompt that never mentions the mouth. (Revised 2026-12-21: the user rejected the original real-audio-lip-sync approach — see Rejected approaches — in favor of this no-new-cost, Muse-only approximation.)

## User / actor
Any StoryReel user whose project includes dialogue scenes (today's `mixed` script-style preset already marks which scenes are dialogue via `Scene.speakerSlug`; `ADAPTATION` mode's quoted dialogue lines will also set it).

## Non-goals
- True audio-synced lip sync (mouth shapes matching actual phonemes/timing of the voiceover) — out of scope. Muse has no audio input; this is an approximate "talking" motion cue, not frame-accurate sync. The user explicitly chose this cheaper, approximate version over a real lip-sync provider.
- Syncing more than one face per scene simultaneously — unchanged from the original scope: one speaker per scene via `speakerSlug`.
- Any new provider, credential, or per-clip cost beyond the project's existing Muse usage.

## Current behavior
Product: change (prompt-text only). Today, `sceneScript.ts`'s rule 5 (`motion_prompt`) never mentions mouth movement regardless of whether the scene is dialogue; rule 9 already sets `speaker_slug` for `mixed`-preset (and, per Phase 1, `ADAPTATION`-mode) dialogue scenes, but nothing downstream reads it to change the motion prompt text. `videoClip.ts`'s Muse-direct path passes `motion_prompt` straight through to Muse unchanged.

## Desired behavior
Added:
- When a sub-clip's scene has a non-null `speaker_slug`, `sceneScript.ts`'s LLM-facing rule 5 instruction gains one added sentence: for that sub-clip's `motion_prompt`, include subtle talking mouth movement for the speaking character (small, natural mouth/jaw motion as if speaking, alongside the sub-clip's other already-allowed motion) — this is prompt text the LLM writes into `motion_prompt` itself, not a new field or a new provider branch.
- No routing change in `videoClip.ts` — the sub-clip still goes through the exact same Muse/fallback ladder it does today; only the motion-prompt text going into that existing call differs for dialogue sub-clips.

Changed: `sceneScript.ts`'s rule 5 text only.

Removed: the original fal.ai real-lip-sync approach (see Rejected approaches) — no `FalLipSyncProvider`, no new `fal` credential, no new per-clip cost.

## Success criteria
- A dialogue sub-clip (non-null `speaker_slug`) gets a `motion_prompt` that mentions mouth/talking movement for the speaking character — proven by: a `sceneScript.test.ts` case asserting the generated system prompt instructs this for a scene with `speaker_slug` set, and does not for a scene without one.
- No change to `videoClip.ts`'s provider routing or fallback ladder — proven by: `videoClip.test.ts`'s existing suite passes unchanged (no new test needed, since nothing in that file changes).

## Testing decisions
- `sceneScript.test.ts` (existing seam, same file Phase 1 Task 3 already touches): one new case for the mouth-movement instruction.
- **Phase-end review:** the spec lens checks that no provider/credential/cost surface was added, matching this revised scope.

## Constraints
- None beyond Phase 1 Task 3 landing first (same file, same `speaker_slug` rule).

## High-risk surfaces
None.

## Chosen approach
Add one sentence to `sceneScript.ts`'s existing rule 5 (motion_prompt instructions), conditioned on `speaker_slug` being set — the same mechanism every other motion-prompt instruction already uses (plain system-prompt text the LLM follows), with zero new files, providers, or credentials.

This is the **minimal** lens, and the one the user chose directly: no clean-lens alternative is worth drafting since the user's own instruction was explicitly to avoid any new cost or provider.

## Rejected approaches
The original plan — a new `FalLipSyncProvider` calling a real fal.ai image+audio lip-sync endpoint (`fal-ai/sync-lipsync`), routed via a new `videoClip.ts` branch — was approved in Discovery and planned, but rejected by the user on 2026-12-21 before build started: it needed a brand-new paid `fal` credential (none existed in the DB) at ~$0.05-$0.32/sec per clip, and the user did not want the added cost. This Muse-prompt-only approach replaces it entirely.

## Open questions
None.
