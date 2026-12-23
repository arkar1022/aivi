# Map: adapt-a-story

## Target
Three independently shippable specs covering the user's request (2026-12-21): a new "Adapt a Story" project-creation mode where the user imports existing story text (a novel excerpt or similar) and the system narrates it verbatim while the director AI extracts characters/objects, splits it into scenes, and lets the user pick a visual style (realistic / cartoon / custom) — plus two further capabilities layered on top: AI-assisted background-music sourcing, and dialogue lip sync. Also folds in a cross-cutting fix: Muse (and other image/video providers) generating ethnically/culturally inconsistent characters for non-English-language stories.

## Ground rules
- This is a new initiative, separate from the already-shipped `director-ai-expansion` map (mixed narration, Object entity, variable scene duration — all landed and verified this session).
- Phase 1 is the only phase that changes the project-creation flow and the character/object extraction prompt; Phases 2-3 are additive capabilities on top of the existing EDL/render pipeline and do not change how scenes are authored.
- The character-ethnicity-consistency fix belongs in Phase 1 because it is a prompt-construction change in the same files (`sceneScript.ts`'s character/object extraction prompt, `sceneImage.ts`, `videoClip.ts`'s Muse-direct prompt assembly) that Phase 1 already touches.

## Decided
- Mode name: "Adapt a Story" (user, 2026-12-21).
- Background music: the director AI names a mood/genre + placement, never a specific track/URL (hallucination risk); the system sources the actual file programmatically. (user, 2026-12-21)
- Mouth movement: scoped via each scene's existing `speakerSlug` (the credited speaker's face gets the mouth-movement instruction; other characters in frame stay on ordinary motion). (user, 2026-12-21)
- Mouth movement is an approximate Muse `motion_prompt` instruction, not real audio-synced lip sync — the user rejected the fal.ai real-lip-sync approach over its added cost (no existing `fal` credential, ~$0.05-$0.32/sec) and asked for this no-cost approximation instead. (user, 2026-12-21)

## Phases
| Phase | Outcome | Depends on | Build order | Spec file |
|---|---|---|---|---|
| 1 | Adapt a Story core: story-text import, character/object extraction from arbitrary text, verbatim scene-splitting, realistic/cartoon/custom style modes, character-ethnicity-consistency fix | None | 1st | `docs/rolepod/specs/adapt-a-story-core-2026-12-21.md` |
| 2 | AI-assisted background-music sourcing and auto-placement | Phase 1 (needs the mode to exist to test against, not a functional dependency) | 2nd | `docs/rolepod/specs/adapt-a-story-music-2026-12-21.md` |
| 3 | Dialogue mouth movement (revised 2026-12-21): Muse `motion_prompt` text asks for subtle talking mouth movement on the speaking character, no new provider/credential/cost | Phase 1 Task 3 (same `sceneScript.ts` rule) | 3rd | `docs/rolepod/specs/adapt-a-story-lipsync-2026-12-21.md` |

## Still fuzzy
None — all three phases' forks are resolved (see Decided).

## Ruled out
- The original Phase 3 approach (a new `FalLipSyncProvider` on a real fal.ai audio-driven lip-sync endpoint): needed a brand-new paid `fal` credential (none exists in the DB today) at ~$0.05-$0.32/sec per clip; the user rejected the added cost on 2026-12-21 and asked for a Muse-prompt-only approximation instead (see the revised Phase 3 spec).
