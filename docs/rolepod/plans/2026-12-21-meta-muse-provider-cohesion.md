# Meta Muse Provider Cohesion Contract

## Shared goal
Add Meta Muse as a selectable image/voice/motion provider per project, per the plan at `docs/rolepod/plans/2026-12-21-meta-muse-provider.md`.

## Owners
- `rolepod-builder (T1)` — schema + credential migration
- `rolepod-builder (T3)` — image adapter
- `rolepod-builder (T5)` — motion adapter
- `rolepod-builder (T6)` — pipeline skip-image branch
- `rolepod-builder (T7)` — form UI
- `rolepod-builder (T2)` — voice spike
- `rolepod-builder (T4)` — voice adapter

## File ownership
- `rolepod-builder (T1)`: `packages/db/prisma/schema.prisma`, `packages/db/prisma/migrations/**`, `packages/core/src/schemas/project.ts`, `apps/web/src/lib/credentialSeed.ts`, `apps/web/src/app/admin/credentials/CredentialsManager.tsx`, `apps/worker/.env`
- `rolepod-builder (T3)`: `packages/core/src/providers/metaMuse/MuseImageProvider.ts`, `packages/core/src/providers/metaMuse/MuseImageProvider.test.ts`, `apps/worker/src/providers/imageProviders.ts`, `packages/core/src/index.ts`
- `rolepod-builder (T5)`: `packages/core/src/providers/metaMuse/MuseVideoProvider.ts`, `packages/core/src/providers/metaMuse/MuseVideoProvider.test.ts`, `packages/core/src/providers/types.ts`, `apps/worker/src/providers/videoProviders.ts`
- `rolepod-builder (T6)`: `apps/worker/src/processors/sceneScript.ts`, `apps/worker/src/processors/videoClip.ts`
- `rolepod-builder (T7)`: `apps/web/src/app/projects/new/NewProjectForm.tsx`
- `rolepod-builder (T2)`: a throwaway spike script (not committed product code)
- `rolepod-builder (T4)`: `packages/core/src/providers/metaMuse/MuseVoiceProvider.ts`, `packages/core/src/providers/metaMuse/MuseVoiceProvider.test.ts`, `apps/worker/src/providers/ttsProviders.ts`

## Shared interfaces
- C1 (`packages/core/src/providers/types.ts`, `TTSProvider`):
  > `synthesize(req: { text: string; voice: string; ratePercent: number; format: "wav" | "mp3" }, ctx: ProviderContext): Promise<{ audio: Buffer; durationSec: number; words: { text: string; start: number; end: number }[] }>` — unchanged by this plan; Task 4 builds `MuseVoiceProvider` against this exact existing shape, never a new one.
- C2 (`packages/core/src/schemas/project.ts`, `ttsEngine`):
  > `ttsEngine: z.enum(["edge", "myanmar_tts", "muse"])` — track A (Task 1) adds `"muse"` to this enum; track B's Task 4 depends on it existing but never edits this file itself. If Task 2's spike finds Muse voice non-viable, track B's Task 4 is the one to remove `"muse"` from this enum (coordinate with track A before editing a track-A-owned file — do not edit `project.ts` from track B without this contract's amendment).

## Merge order
Track A merges first (it owns the schema migration and the shared `project.ts` enum that track B's Task 4 reads). Track B merges second, rebased onto track A's merged schema.

## Do-not-touch list
- Track B does not edit any file under track A's File ownership list above, including `packages/core/src/schemas/project.ts`, except the one narrow case in Shared interface C2 (removing `"muse"` from `ttsEngine` only), which requires updating this contract first.
- Track A does not edit `apps/worker/src/providers/ttsProviders.ts` or any `MuseVoiceProvider*` file.

## Verification per agent
- Track A: `cd packages/db && pnpm exec prisma migrate dev --name add_meta_muse`, then each task's own Command (Tasks 1, 3, 5, 6, 7) green before handoff.
- Track B: Task 2's manual spike evidence recorded in its receipt; Task 4's Command green (whichever branch — adapter test or enum-removal test) before handoff.

## Integration owner
`rolepod-builder (track A)` — merges track B onto track A's branch after track A's own tasks are reviewed, then runs the final branch review per `orchestrating-plans` step 4/6.
