# Adapt a Story — Background Music Sourcing Spec

## Goal
Automatically source and place royalty-free background music for a project, driven by the director AI's mood/placement judgment, without manual sourcing by a human each time.

## User / actor
Any StoryReel user whose project currently ends up with no background music unless someone manually uploads one (today's only path: `POST /api/projects/:id/music/upload` + a hand-authored `EdlMusicClip` entry, as done by hand for this session's two delivered videos).

## Non-goals
- Letting the director LLM name a specific real track/artist/URL to fetch — rejected as too hallucination-prone (user decision, see map). The LLM only names mood/genre/placement.
- Building a licensed-music-provider integration with a paid API (e.g. a commercial music API with a real search endpoint) — out of scope unless a Phase 2 Open question below resolves to needing one; the default approach reuses the same free, attribution-light sources (Pixabay Content License tracks, CC-licensed archive.org tracks) sourced by hand this session, now automated.
- Per-scene music swapping mid-scene (a music clip's `start`/`end` already supports arbitrary placement in `EdlMusicClip`; this phase decides WHERE to place one or more clips, not a beat-matched edit).

## Current behavior
Product: new (additive capability; no existing automatic path).
Today, nothing in the render pipeline selects, sources, or places background music automatically. `assembleEdl.ts` always sets `tracks.music: []`; a human (or, this session, a one-off script) must upload a `MUSIC` asset and manually push an `EdlMusicClip` onto the EDL before render. `renderEdl.ts`'s `includeMusic` option and `duckUnderVoice` sidechain-compression already work correctly (used successfully twice this session) — nothing in the actual mixing/render path needs to change.

## Desired behavior
Added:
- A new job stage (after `STORY_PLAN`, informed by the project's full scene list/mood/genre/tone) where the director LLM outputs one or more music **cues**: each a mood/genre description (e.g. "dark ambient, tense", "warm acoustic, hopeful"), a placement (`start`/`end` in seconds, or "whole piece"), and a target loudness intent (background vs. prominent).
- A new music-sourcing step that takes each cue's mood/genre text and searches a real, licensed, programmatically-queryable source for a matching track (the same category of source used by hand this session — Pixabay Content License or archive.org CC tracks), downloads it, creates a `MUSIC` asset, and pushes a corresponding `EdlMusicClip` (reusing the exact schema already in `packages/core/src/schemas/edl.ts`, unchanged) at the LLM's chosen placement.
- If a cue's search returns no usable match, the system must fail that cue gracefully (log a warning, skip that music clip) rather than failing the whole render — a project may end up with partial or no music rather than a broken render.

Changed: None to `assembleEdl.ts`/`renderEdl.ts` — both already support everything this phase needs.

Removed: None.

## Success criteria
- A completed project (either creation mode) ends up with at least one `EdlMusicClip` sourced without any manual upload step, when the director LLM's music-cue stage ran successfully — proven by: an integration test enqueuing the new music-cue job against a fixture project and asserting a `MUSIC` asset + `EdlMusicClip` exist afterward.
- A music cue whose search finds no match does not fail the project's render — proven by: a test forcing a no-match search result and asserting the render job still succeeds with `tracks.music` simply shorter by that one cue.
- Every sourced track's license is recorded on its `MUSIC` asset's `params` (title/artist/source/license), matching the pattern already used by hand this session — proven by: an assertion on the created `Asset.params` shape.

## Testing decisions
- New processor test (new seam, since no music-cue job exists yet): fixture the director LLM's cue output and the search/download step (mocked network), assert the resulting `EdlMusicClip`/`MUSIC` asset shape.
- Reuses `renderEdl.test.ts`'s existing music-track assertions unchanged — no new render-side test needed, since this phase only populates what that file's existing tests already exercise.
- **Phase-end review:** the spec lens checks that a failed/no-match music search degrades gracefully rather than failing the render, and that no track is attached without a recorded license.

## Constraints
- Must respect the Pixabay/CC licensing caution already established this session (no attribution-required source used without recording that attribution; no track used outside its license's scope).
- No new paid credential/API key unless the Open question below resolves to needing one.

## High-risk surfaces
None directly (no auth/billing/payment/credential/deletion surface). Licensing correctness is a legal-adjacent concern worth a careful read at review, not a security one.

## Chosen approach
A new `MUSIC_CUE` job type, modeled exactly on the existing `STORY_PLAN`/`SCENE_IMAGE` job pattern (own `JobType` enum value, own processor, own queue), runs once per project after scenes are finalized. Its LLM call reuses the existing `FallbackLLMProvider` (Gemini/OpenAI ladder) already used by `storyPlan.ts`/`sceneScript.ts` — no new LLM integration. Its search/download step is a new, small provider-style module (not a full `ProviderCredential`-scheduled provider, since it has no API key/credential to rotate) that queries one fixed, free, programmatically-usable source.

This is the **pragmatic** lens: minimal new infrastructure (one job type, one small search module) while keeping the director LLM's role narrow (mood/placement judgment only) to avoid the hallucination risk the user explicitly flagged.

## Rejected approaches
A commercial licensed-music-API integration (the **clean** lens: guaranteed real catalog, real search, no scraping-adjacent fragility) was considered and rejected for this phase: it requires a paid account/API key the user has not provisioned, and the free-source approach already proved workable twice by hand this session. Revisit if the free-source search step proves too unreliable in practice (tracked as a Follow-up, not blocking this spec).

## Open questions
None — resolved: the search source is the archive.org-style no-key approach (`advancedsearch.php`, CC0/CC-BY/CC-BY-SA only, same method proven by hand this session). A Pixabay API key remains a possible later upgrade, tracked as a Follow-up, not required for this phase.
