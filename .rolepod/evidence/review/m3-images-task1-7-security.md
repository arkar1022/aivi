# M3 Images — Security Lens Review

## Scope
Diff: `.rolepod/evidence/review/m3-images-plan.diff` (hash `819107887aed94cab14c84292f1fcfd2cf5d3a63`), tree at HEAD `e60acab`.

Read (current working-tree files, matching the diff's final state):
- `apps/worker/src/providers/imageProviders.ts`, `packages/core/src/providers/gemini/GeminiImageProvider.ts`, `packages/core/src/crypto.ts`
- `apps/web/src/app/api/projects/[id]/assets/[assetId]/route.ts`
- `apps/web/src/app/api/projects/[id]/characters/[cid]/lock/route.ts`, `.../characters/[cid]/upload/route.ts`, `.../characters/generate/route.ts`
- `apps/web/src/app/api/projects/[id]/scenes/run/route.ts`, `.../scenes/[sid]/image/{retry,select,upload}/route.ts`
- `apps/web/src/lib/s3.ts`, `apps/web/src/lib/requireProjectAccess.ts`
- `apps/worker/src/processors/characterImage.ts`, `apps/worker/src/processors/sceneImage.ts`
- `docs/spec/ARCHITECTURE.md` §8.1, §12
- Skipped: `docs/rolepod/plans/2026-12-07-m3-images.md` (plan context inferred from doc comments in the code itself, which are extensive and self-consistent; not needed to re-confirm the six threats), front-end `.tsx` board files (no credential/IDOR surface, out of lens), `GeminiImageProvider.test.ts` / `imageProviders.test.ts` (grepped for `apiKey`/`console.` only, no hits).

## Read
Threat-by-threat:

1. **Secret exfiltration** — traced `decrypt()`'s only call site, `imageProviders.ts:85` (inside `wrapCredential`'s `generate`). The resulting `apiKey` flows to `deps.createProvider({ apiKey })` (constructs `GeminiImageProvider`) and into a local `decryptedCredential.secret` used only to build the `ctx` passed to `provider.generate` — never returned, logged, or put on `JobEvent.data` (both processors' `safeAppendJobEvent` calls pass only `assetId`/`errorCode`/`characterSlugs`, never credential/key fields). `GeminiImageProvider`'s constructor builds `GoogleGenAI({ apiKey })` and stores it only inside the SDK client instance, never on `this` as a plain field; `classifySdkError` builds `ProviderError` messages from a literal string plus `status`/HTTP code only, never `err.message` or any SDK payload. `crypto.ts`'s `decrypt`/`resolveKey` error paths (`MASTER_KEY must decode...got ${key.length}`, `encrypted payload too short...`) report only a byte count, never the key or ciphertext. No leak found.

2. **IDOR** — every one of the six new/changed routes calls `requireProjectOwner(projectId, session.user.id)` first (404-not-403 on mismatch, confirmed in `requireProjectAccess.ts`), then re-scopes the nested lookup by the owned `projectId` (`findUnique({ id: sceneId/characterId, projectId })`, or for `lock`/`select` a `findFirst({ id: assetId, characterId/sceneId })` before trusting the posted id). `assets/[assetId]/route.ts:34` does `findFirst({ id: assetId, projectId })` before presigning — a foreign asset id 404s. No IDOR found.

3. **Path traversal** — both upload routes' `bodySchema.filename` carries `.regex(/^[^/\\]+$/, ...)` plus a `.refine` rejecting bare `.`/`..` (`characters/[cid]/upload/route.ts:39-43`, `scenes/[sid]/image/upload/route.ts:24-28`), confirmed present (not dropped) and correctly composed into the S3 key. No traversal found.

4. **Presigned URL scope** — `presignGetUrl` (`apps/web/src/lib/s3.ts:49-56`) presigns a `GetObjectCommand` for exactly the one `Key` the caller passes, default `expiresIn: 300`s; `assets/[assetId]/route.ts` passes only `asset.storageKey` (the one row already ownership-checked) and no caller overrides `expiresInSec`. Scope and expiry both bounded as intended.

5. **SSRF** — `fetchReferenceBytes`/`fetchAssetBytes` in both processors pass `storageKey` only as the S3 SDK's `Key` parameter of `GetObjectCommand`, never interpolated into a URL or `fetch()` call; the SDK resolves the real request against the fixed `S3_ENDPOINT`/bucket. No SSRF vector.

6. **MOCK_PROVIDERS bypass** — `getImageProviders` (`imageProviders.ts:125-127`) returns immediately (`return [new MockImageProvider()]`) when `process.env.MOCK_PROVIDERS === "true"`, before `masterKey` is even read and before any `prisma.providerCredential.findMany` call — the real branch (masterKey check, DB query, `decrypt`, `GeminiImageProvider` construction) is syntactically unreachable on that path. Confirmed by reading the actual conditional, not a comment.

## Risk surfaces touched
Credential decryption/external API call (new), presigned S3 URLs (GET, new route), IDOR-prone nested resource routes (characters/scenes/assets), path-traversal-prone upload key construction.

## Findings
None.

## Questions
None.

## Follow-ups
None — all six threats investigated are clean on the current tree.

## Tests reviewed
Not exercised (lens is read/trace-only); `imageProviders.test.ts` and `GeminiImageProvider.test.ts` were grepped for `apiKey`/`console.` to confirm no secret-logging test artifact — no hits.

## Recommendation
APPROVED — walked all six named threats against the actual code paths (not doc comments); no secret exfiltration, IDOR, path-traversal, presign over-scope, SSRF, or mock-bypass found.
