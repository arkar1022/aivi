# Adapt a Story (core mode) Spec

## Goal
Let a user import existing story text (a novel excerpt or similar) as a new project, and have the system narrate it verbatim while automatically extracting its characters/objects, splitting it into scenes, and applying a realistic/cartoon/custom visual style — instead of the director AI inventing an original story from a short brief.

## User / actor
Any StoryReel user creating a new project who has existing text they want turned into a narrated video, rather than describing a premise for the AI to invent.

## Non-goals
- Background-music sourcing/placement — Phase 2 (`adapt-a-story-music-2026-12-21.md`).
- Dialogue lip sync — Phase 3 (`adapt-a-story-lipsync-2026-12-21.md`).
- Editing or correcting the user's source text for grammar/style — it is quoted, not rewritten.
- Multi-language source text translation — the source text's own language is the narration language (same `language`/`voiceId` fields as today).
- A new object-locking mechanism — reuses the existing `Character`/`StoryObject` entities and locking pipeline unchanged.

## Current behavior
Product: change.
Today, project creation (`apps/web/src/app/projects/new/NewProjectForm.tsx`) always takes a short creative `brief` (free text, a premise/outline) plus `characterNotes`. The `STORY_PLAN` job (`apps/worker/src/processors/storyPlan.ts`) sends that brief to the director LLM, which **invents** an original synopsis, up to `MAX_CHARACTERS` characters, and objects, then `SCENE_SCRIPT` (`sceneScript.ts`) invents the scene-by-scene voiceover text from that synopsis. `Project.style` is one free-text field describing the visual look (e.g. "cinematic documentary realism..."), consumed by `sceneImage.ts`/`videoClip.ts`'s prompt construction; there is no realistic/cartoon/custom distinction today. Consumers of `brief`/`style`/the character-extraction prompt: `storyPlan.ts`, `sceneScript.ts`, `sceneImage.ts`, `videoClip.ts`'s Muse-direct path, and the project-creation form/API route.

## Desired behavior
Added:
- A new `Project.creationMode` field: `AI_GENERATED` (today's behavior, default) or `ADAPTATION`.
- A new `Project.sourceText` field (large text), populated only in `ADAPTATION` mode — the user's pasted story text.
- In `ADAPTATION` mode, `STORY_PLAN`'s system prompt switches to an extraction-only variant: it must not invent plot, dialogue, or characters — it extracts every character mentioned in `sourceText` (comprehensive, not just ones in 2+ scenes — adaptation text doesn't get the "background extras" filter today's invented-story prompt uses) and every recurring object, using the same `characters[]`/`objects[]` JSON shape `STORY_PLAN` already produces.
- In `ADAPTATION` mode, `SCENE_SCRIPT`'s system prompt switches to a splitting-only variant: each scene's `voiceover` must be an exact, contiguous quoted span of `sourceText` (never paraphrased, invented, or reordered), and scenes must cover `sourceText` in its original order with no gaps or omissions of narrative content (minor connective text may be dropped at a scene boundary, consistent with this session's own "trim connective tissue, never touch a quoted line" practice, but no plot content may be skipped).
- A new `Project.styleMode` field: `REALISTIC` (default), `CARTOON`, or `CUSTOM`. `REALISTIC` and `CARTOON` each seed `Project.style` with a fixed baseline description (photoreal cinematic vs. 2D animated cartoon, flat colors/bold outlines) that the user can still see and edit; `CUSTOM` leaves `style` fully user-authored, same as today's single free-text field.
- The project-creation form gains: a mode toggle ("Write an original story" / "Adapt a Story"), a source-text textarea (shown only in `ADAPTATION` mode, replacing `brief`), and a style-mode selector (realistic / cartoon / custom, each visible regardless of creation mode).
- Character-ethnicity-consistency fix (applies to BOTH creation modes): the character/object-extraction system prompt (`storyPlan.ts`) gains an explicit instruction that each character's `visualAnchor` must state an explicit ethnicity/region appearance whenever the story's language or setting implies one (e.g. a `my-MM`-language or Yangon/Myanmar-set story's characters must be described as Burmese/Southeast Asian in appearance), rather than leaving ethnicity unstated and letting the image/video model default to a Western appearance. `sceneImage.ts` and `videoClip.ts`'s Muse-direct prompt assembly already pass `visualAnchor` straight through, so this requires no change in those two files once `visualAnchor` itself reliably states it.

Changed:
- None to existing `AI_GENERATED`-mode behavior beyond the ethnicity-consistency prompt addition (additive, applies equally in both modes).

Removed:
- None.

## Success criteria
- A project created with `creationMode: ADAPTATION` and a pasted multi-paragraph story produces `Character`/`StoryObject` rows covering every named character and every object mentioned 2+ times in the source text, with none missing — proven by: a fixture test in `storyPlan.test.ts` asserting the extraction prompt's output against a known multi-character fixture story, naming every character the fixture contains.
- Every scene's `voiceover` in an `ADAPTATION`-mode project is a verbatim substring of `Project.sourceText` — proven by: a `sceneScript.test.ts` assertion that `sourceText.includes(scene.voiceover.trim())` for every generated scene.
- A `my-MM`-language `ADAPTATION`-mode project's extracted characters each have a `visualAnchor` containing an explicit Burmese/Southeast Asian appearance phrase — proven by: a `storyPlan.test.ts` fixture assertion on the character-extraction prompt's own system-prompt text (the instruction is present) and on a fixture response's `visualAnchor` fields.
- A user can select `CARTOON` style mode and the resulting project's `style` field contains the cartoon baseline description — proven by: a project-creation API route test asserting `style` content per `styleMode` selection.
- The project-creation form shows the source-text field only in Adaptation mode and the style-mode selector in both modes — proven by: a component test / manual browser check against the real running web app.

## Testing decisions
- `storyPlan.test.ts` (existing seam): add fixtures for `ADAPTATION` mode's extraction-only prompt (comprehensive character/object coverage, no invention) and the ethnicity-consistency instruction.
- `sceneScript.test.ts` (existing seam): add a fixture asserting verbatim-quote scene splitting in `ADAPTATION` mode.
- Project-creation API route test (existing seam, e.g. `apps/web/src/app/api/projects/route.test.ts`): assert `creationMode`/`sourceText`/`styleMode` persist correctly and `style` seeds correctly per `styleMode`.
- **Phase-end review:** the spec lens checks that `ADAPTATION` mode's prompts never invent content (the single highest-risk behavior this phase adds) and that the ethnicity-consistency instruction is present and correctly conditioned on language/setting, not hardcoded to one language.

## Constraints
- No change to the TTS/video/render pipeline downstream of `Scene`/`Character`/`StoryObject` — `ADAPTATION` mode only changes how those rows get populated.
- `sourceText` has no hard length cap stated by the user; the director LLM's own context window is the practical limit — if `sourceText` is long enough to risk exceeding it, `STORY_PLAN` must chunk/summarize-for-extraction-purposes-only (never for the quoted voiceover itself) rather than silently truncating. Flagged as an open question below since the user did not state a length expectation.

## High-risk surfaces
None — no auth, billing, payment, credential, or data-deletion surface is touched. The LLM-invention-vs-extraction distinction is a correctness risk (covered in Testing decisions), not a security one.

## Chosen approach
Reuse `STORY_PLAN`'s existing character/object-extraction JSON schema and `Character`/`StoryObject` tables entirely unchanged — only the system prompt text and input framing differ by `creationMode`. Add three new `Project` columns (`creationMode` enum, `sourceText` nullable text, `styleMode` enum) via a normal additive migration; no change to any existing column. `SCENE_SCRIPT`'s existing per-scene `duration_sec`/`image_prompt`/`motion_prompt` fields are unchanged — only the `voiceover` field's generation rule differs by mode (invented vs. verbatim-quoted).

This is the **minimal** lens: it adds the smallest new surface (three columns + two conditional prompt branches) by maximizing reuse of the extraction pipeline already proven this session (Object entity, mixed narration) rather than building a separate adaptation-specific data model. The **clean** lens would instead model `creationMode` as a polymorphic "project source" entity with its own table — rejected below as premature: StoryReel has exactly two creation modes today, not an open-ended set, so a dedicated table buys flexibility nobody has asked for yet.

## Rejected approaches
A separate `AdaptationProject`/`sourceText`-only table joined to `Project` (the clean-lens alternative) was considered and rejected: it would require duplicating every existing `Project`-scoped query (scenes, characters, objects, jobs) with a join, for no behavioral difference from three extra columns on `Project` itself. Revisit only if a third creation mode is requested later and the enum starts feeling cramped.

## Open questions
- `sourceText` length limit / chunking strategy when it risks exceeding the director LLM's context window — the user did not state an expected maximum source length. Recommended default: cap at a generous but concrete limit (e.g. 50,000 characters, well above a short-story-length excerpt) with a clear form-level error above that, and revisit chunking only if real usage hits the cap. Needs the user's confirmation before `write-plan`.
