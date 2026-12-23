<!-- Rolepod cohesion contract — pin this BEFORE any parallel agent starts. -->

# Adapt a Story — Phase 1 Cohesion Contract

## Shared goal
Add the "Adapt a Story" creation mode (import, extraction, verbatim scene-splitting, style modes) without regressing the existing AI-generated-story flow.

## Owners
- `rolepod-builder` (Track A: director AI) — Tasks 1-3 (schema/migration/seeding, then STORY_PLAN, then SCENE_SCRIPT)
- `rolepod-builder` (Track B: web form) — Task 4 (project-creation UI), starts once Track A's Task 1 merges

## File ownership
- `rolepod-builder` (T1): `packages/db/prisma/schema.prisma`, `packages/db/prisma/migrations/`, `packages/core/src/schemas/project.ts`, `apps/web/src/app/api/projects/route.ts`, `packages/core/src/media/styleModes.ts`, `packages/core/src/media/styleModes.test.ts`, `apps/web/src/app/api/projects/route.test.ts`
- `rolepod-builder` (T2): `apps/worker/src/processors/storyPlan.ts`, `apps/worker/src/processors/storyPlan.test.ts`
- `rolepod-builder` (T3): `apps/worker/src/processors/sceneScript.ts`, `apps/worker/src/processors/sceneScript.test.ts`
- `rolepod-builder` (T4): `apps/web/src/app/projects/new/NewProjectForm.tsx`

## Shared interfaces
- C1 (`projectSchema`, `packages/core/src/schemas/project.ts`): T1 adds `creationMode`, `sourceText`, `styleMode` fields; T2, T3 and T4 all read these exact field names and enum values (`creationMode: "AI_GENERATED" | "ADAPTATION"`, `styleMode: "REALISTIC" | "CARTOON" | "CUSTOM"`) — frozen once T1 merges.

## Merge order
T1 → (T2 → T3 on Track A) and (T4 on Track B) in either order, both after T1. T2 before T3 (T3 reads the `Character`/`StoryObject` rows T2's extraction mode produces).

## Do-not-touch list
- Track B (T4) never edits any file under `apps/worker/src/processors/` or `packages/db/prisma/`.
- Track A (T2, T3) never edits `apps/web/src/app/projects/new/NewProjectForm.tsx`.

## Verification per agent
- T1: migration applies cleanly; `styleModes.test.ts` and `route.test.ts`'s three new cases green; `tsc --noEmit` clean.
- T2: `storyPlan.test.ts` full suite green including its two new cases.
- T3: `sceneScript.test.ts` full suite green including its two new cases; `tsc --noEmit` clean for `apps/worker`.
- T4: manual browser check in both modes; `tsc --noEmit` clean for `apps/web`.

## Integration owner
The Lead (orchestrating-plans) — merges Track A's three tasks in order, then Track B's Task 4, verifying C1 stayed frozen before each merge.
