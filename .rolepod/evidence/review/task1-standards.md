# M1 Task 1 — Monorepo scaffold, Prisma schema, Zod types — Standards Review

## Scope
Diff file: `/Users/arkar/Documents/StoryReel/.rolepod/evidence/review/m1-task1.diff` (1125 lines), read in full.
**Snapshot H1 (immutable):** `7aa094933792d9d74ddc1a928a21b4cb43eb7106` — not resolvable as a git object in this working tree (`git cat-file` fails); taking the diff file's own content as the frozen snapshot per the brief.
Files changed, all read: `.gitignore`, root `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, `packages/core/package.json`, `packages/core/tsconfig.json`, `packages/core/src/schemas/*.ts` (11 schema files + 8 test files), `packages/core/src/types/index.ts`, `packages/db/package.json`, `packages/db/prisma/schema.prisma`, `packages/db/src/client.ts`, `packages/db/.env`.
Referenced project docs (`SKILL.md`, `ARCHITECTURE.md`, `KICKOFF_PROMPT.md`) cited in the task record are not present anywhere in this checkout (repo root, `.rolepod/`, `.worktrees/`) — their specific numbered rules could not be verified against a primary source; graded against general TS/JS standards and the diff's own internal consistency instead.

## Read
Walked every new file for TS strictness, naming, dead code, error-handling boundaries and test assertions; cross-checked `packages/core/src/schemas/*.ts` field-for-field against `packages/db/prisma/schema.prisma`; checked `.gitignore` and `packages/db/.env` for secret exposure.

## Findings
- `packages/core/src/schemas/providerCredential.ts:9` — MINOR — standards — `z.instanceof(Buffer)` has no runtime type parameter, so `ProviderCredential.secretEnc` types as `Buffer` but nothing stops a non-Buffer being coerced upstream of `.parse()` silently passing through serialized JSON (Buffers don't survive `JSON.stringify`/`parse`) — not an `any` leak but a known, already-flagged gap (task record calls it out as an `Assuming:` for a future task) — no action needed now beyond the existing flag.
- `packages/db/src/client.ts:4` — MINOR — standards — `var __storyreelPrisma: PrismaClient | undefined` on `globalThis` is an untyped global with only an eslint-disable comment guarding it; standard pattern for Prisma singleton-in-dev, no better alternative needed, flagging only because it's the one deliberately loosened construct in the diff (not `any`, and justified).
- `packages/db/.env:1` — none (verified, not a finding) — contains `postgresql://postgres:postgres@localhost:5432/storyreel?schema=public`, a well-known Postgres Docker default placeholder, not a real credential; `.gitignore:14` explicitly un-ignores `!packages/db/.env` so this is deliberately committed. Note for the record: this placeholder's port (5432) and user/password (`postgres`/`postgres`) diverge from the "local dev values matching infra/docker-compose.yml" documented in `.env.example` (port 5434, user/password `storyreel`/`storyreel`) — harmless now since Task 1 only needs `prisma validate`/`generate` against a schema (no live connection), but will need reconciling once Task 2's compose file is the source of truth. Flagged as a Question, not a blocker.

No `any` was found anywhere in the diff (checked every `.ts` file; `tsconfig.base.json:7` sets `"noImplicitAny": true` and `"strict": true` at the shared base, inherited by `packages/core/tsconfig.json` via `extends`). No dead code, no unused imports, no inconsistent naming (camelCase fields/schemas, PascalCase types and Prisma models throughout, consistent with the enum/model pairing). No obvious error-handling boundary is missing: these are pure schema/type files with no I/O, so there is nothing to catch — `packages/db/src/client.ts` correctly leaves Prisma's own connection errors to Prisma.

## Risk surfaces touched
None (no auth, no payment, no user-facing I/O in this diff — pure schema/type scaffolding).

## Tests reviewed
8 test files, 16 assertions. Each follows the same shape: parse a valid fixture, assert one meaningful derived value (a default applied, e.g. `project.language === "my-MM"`, `job.attempt === 0`; or a parsed field round-tripping, e.g. `asset.params` deep-equal) — not a trivial `toBeDefined()` — then destructure out one required field and assert `.parse()` throws. This is a real round-trip + negative-path assertion, not a tautology; the assertions are tied to schema behavior (defaults, type coercion) rather than just "it didn't throw." Mock boundary: none needed (no I/O). Concurrency: not applicable to pure parsing. One gap: no test exercises `referenceImageSchema` or the enum schemas directly (covered only transitively through the other schemas that reference them) — acceptable for this slice since no behavior is unique to those schemas beyond enum membership, which Zod enforces structurally.

## Recommendation
APPROVED — no behavior-changing or rule-breaking issues found; both findings above are MINOR/informational and neither blocks merge.
