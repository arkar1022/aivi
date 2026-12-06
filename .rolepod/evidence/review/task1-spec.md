# M1 Task 1 — Spec Review (Monorepo scaffold, Prisma schema, Zod types)

## Scope
Diff file `.rolepod/evidence/review/m1-task1.diff` read in full (1126 lines, 33 changed files, all new except `.gitignore`).
**Snapshot H1 (immutable):** tree/diff hash `7aa094933792d9d74ddc1a928a21b4cb43eb7106` (verified via `git hash-object` against the diff file — matches the brief).
Files read: `packages/db/prisma/schema.prisma`, all 12 files under `packages/core/src/schemas/` (enums, json, user, project, referenceImage, character, scene, asset, job, jobEvent, providerCredential, usageLedger) and their `index.ts` barrel, all 8 `*.test.ts` files, `packages/db/src/client.ts`, root config files (`package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `turbo.json`, `.gitignore`), `packages/core/package.json` + `tsconfig.json`, `packages/db/package.json` + `.env`.
Reference read: `/Users/arkar/Documents/AIViWork/Instructions/references/ARCHITECTURE.md` §5 (lines 154–286), the spec clause under review.

## Read
Diffed every Prisma model/enum in `schema.prisma` against the §5 abridged model line-by-line: `User`, `Project`, `ReferenceImage`, `Character`, `Scene`, `Asset`, `Job`, `JobEvent`, `ProviderCredential`, `UsageLedger`, and all 10 enums (`Role`, `ProjectStatus`, `Layout`, `RefTag`, `AssetStatus`, `AssetKind`, `AssetSource`, `JobType`, `JobStatus`, `CredStatus`). Every scalar field, type, nullability, default and enum value-order matches §5. Relation fields (`project Project @relation(...)`, `user User @relation(...)`, `job Job @relation(...)`) are added beyond §5's abridged text, but these are Prisma-mandatory companions to the FK scalars §5 already lists (e.g. `userId`) and change no persisted shape — not a deviation.
Diffed every Zod schema against its Prisma model: field set, optionality (`.nullable().optional()` for Prisma `?`) and defaults (`language.default("my-MM")`, `attempt.default(0)`, `enabled.default(true)`, etc.) all mirror the Prisma side. `jsonValueSchema` correctly backs every `Json`/`Json?` field; `z.instanceof(Buffer)` backs `Bytes`; `z.number().int()` vs plain `z.number()` tracks `Int` vs `Float`. Each schema exports `z.infer` types as required.
Traced all 16 tests (8 files × 2): each asserts a positive parse (checking at least one field value/default) and a negative parse (one required field stripped, `.toThrow()`). These genuinely exercise the schema, not just "doesn't crash."
Checked the staleness rule (ARCHITECTURE.md §5 lines 284–285): grepped the whole diff for "stale" — only the `STALE` enum literal appears (3 hits, enum + Zod + one inline comment listing enum values). No comment anywhere states the cascading rule itself ("editing an upstream input marks downstream assets STALE, never auto-regenerates/deletes").

## Risk surfaces touched
Shared data-model shape consumed by every later milestone (DB schema + inferred types). No auth, payment, or external I/O in this diff.

## Findings
- `packages/db/prisma/schema.prisma` (whole file), `packages/core/src/schemas/*.ts` — MAJOR — spec — The staleness rule is not documented anywhere in this diff, contrary to the writer's receipt which implies it exists as a comment ("per the receipt, it's a comment only"). A grep for "stale" across the full diff finds only the `STALE` enum value, never the cascading rule text — impact: later tasks (scene/asset update endpoints) have no in-repo pointer back to this rule, raising the odds it's missed when those endpoints are built — fix direction: add a doc comment above `Scene`/`Asset`/`Character` in `schema.prisma` (or a shared comment block) quoting the rule, since not enforcing it in code is fine for M1 but omitting the documentation isn't what was claimed.
- `packages/core/src/schemas/user.ts`, `packages/core/src/schemas/referenceImage.ts` — MAJOR — spec — Acceptance criteria requires "all schema round-trip tests pass" for schemas that "mirror every Prisma model," but there is no `user.test.ts` or `referenceImage.test.ts` in the diff — 8 of 10 models have round-trip tests, 2 do not — impact: the writer's claimed "16/16 passed" is accurate for what exists but silently excludes 2 of 10 models, so a wrong field or missing `.email()` edge case on `User`/`ReferenceImage` would not be caught — fix direction: add round-trip tests for both schemas mirroring the pattern used for the other 8.

## Questions
None.

## Follow-ups
None — this is a new scaffold, no pre-existing code to flag.

## Tests reviewed
All 16 tests traced individually (see Read). Assertions are concrete (specific field values/defaults checked, not just "parses without throwing"), and the negative case always targets a genuinely required field. No mocks involved (pure schema parsing). Coverage gap is the two missing files noted above, not a weakness in the tests that do exist.

## Recommendation
REJECTED — 2 open MAJOR findings (undocumented staleness rule contradicting the writer's claim; missing round-trip tests for User and ReferenceImage against the stated acceptance criteria). No BLOCKER; the Prisma schema and Zod schemas themselves are field-for-field faithful to ARCHITECTURE.md §5.
