# M4 Voice — Security Lens Review (Task 3: Azure Speech credential + real adapter)

## Scope
- Diff: `.rolepod/evidence/review/m4-voice-plan.diff` (hash `0d2ce8ce9690ccf9183bff88b18c0342bca0bf4e`)
- **Snapshot H1 (immutable):** tree `68e96f3` (plan status confirms this is the Task 6 HEAD commit), diff hash `0d2ce8ce9690ccf9183bff88b18c0342bca0bf4e`
- Read: `packages/core/src/crypto.ts`, `apps/worker/src/providers/ttsProviders.ts`, `packages/core/src/providers/azure/AzureTTSProvider.ts`, `packages/core/src/providers/edge/EdgeTTSProvider.ts`, `packages/core/src/pipeline/runWithProviders.ts`, `packages/core/src/pipeline/credentialScheduler.ts` (grepped for `console`/secret handling), `apps/worker/src/processors/ttsFitCheck.ts`, `apps/web/src/app/api/projects/[id]/scenes/run/route.ts`, `apps/web/src/app/api/projects/[id]/scenes/[sid]/audio/{retry,upload,select}/route.ts`, `apps/web/src/app/api/projects/route.ts`, `packages/core/src/schemas/project.ts`, `packages/db/prisma/schema.prisma` (voiceId/speechRate fields).
- Not read in full: `apps/worker/src/index.ts` (grepped for console/failed-handler logging only — no evidence of secret-bearing logs found).

## Read
Traced `decrypt()`'s one call site (`ttsProviders.ts:87`) through `wrapCredential`: the plaintext `apiKey` lives only in a local variable, passed to `AzureTTSProvider`'s constructor and into `DecryptedCredential.secret` (never itself logged or returned — only passed as `ctx.credential` to the provider call). Checked every catch/log site reachable from this path (`ttsProviders.ts`, `AzureTTSProvider.ts`, `runWithProviders.ts`, `ttsFitCheck.ts`'s 3 `console.error` calls, `JobEvent.data` payloads for `SUCCEEDED`/`FAILED`/`VO_SHORTENED`/`SCENE_EXTEND_NEEDED`/`VO_BUDGET_EXCEEDED`): none embed the key or any raw provider error string that could carry it. `decrypt()`'s own thrown errors ("payload too short…", Node's GCM auth-tag mismatch message) never include plaintext or key material.

Walked all 6 threats:
1. **Secret exfiltration** — clean. No `console.log`/error/thrown message/`JobEvent.data`/return value anywhere on the decrypt→use path embeds the key.
2. **IDOR** — clean on all 4 surfaces. `select` verifies `{id: assetId, sceneId, kind: "AUDIO"}` before persisting (`select/route.ts:41-46`); `upload`/`retry` scope the `Scene` lookup to `{id: sceneId, projectId}` (404s a foreign scene); `scenes/run`'s widened `stages` scopes its `ids` filter inside `{projectId, ...}` (route.ts), so a foreign id is silently excluded, not a leak.
3. **Path traversal** — `audio/upload/route.ts:23-28` carries the identical filename regex/refine (`/^[^/\\]+$/` + reject `.`/`..`) as `image/upload/route.ts`, confirmed by diff.
4. **SSRF** — clean. All `storageKey`s are server-built from `projectId`/`sceneId`/`inputHash`, never attacker-supplied URLs.
5. **MOCK_PROVIDERS bypass** — clean. `ttsProviders.ts:131` checks `=== "true"` and returns before any DB query/decrypt/scheduler call; no other conditional reaches it.
6. **SSML/text injection (voiceover)** — `buildAzureSsml` (`AzureTTSProvider.ts:64-68`) calls `escapeSsml(text)` on the voiceover body — clean.

## Findings
- `packages/core/src/providers/azure/AzureTTSProvider.ts:67` — MAJOR — security (SSML injection, adjacent to threat 6) — `buildAzureSsml` interpolates `voice` unescaped into the `<voice name="${voice}">` attribute (only `text` is passed through `escapeSsml`); `voice` is `Project.voiceId`, a `z.string()` with no enum/pattern constraint (`packages/core/src/schemas/project.ts:20`, `createProjectInputSchema` in `apps/web/src/app/api/projects/route.ts` accepts it verbatim at project creation) and no PATCH route currently allows changing it post-creation, but any authenticated user controls it for their own project at creation time. — **Impact**: a `voiceId` like `x"><prosody rate="+200%"><audio src="https://attacker.example/x"/></prosody><voice name="y` breaks out of the attribute and injects arbitrary SSML elements into every synthesis request built from that project — altering voice/rate/pitch, malforming the SSML (triggering `BAD_INPUT`/`PROVIDER_UNAVAILABLE` churn against the shared Azure credential's quota, a DoS vector against other projects sharing that credential row), or (SSML `<audio src="...">` is a real Azure Speech feature) causing Azure's own synthesis backend to fetch an attacker-chosen URL — a third-party-mediated SSRF-adjacent primitive, not against this app's own network but still an abuse primitive against the shared credential/billing. — **Fix direction**: apply the same `escapeSsml()` (or a stricter voice-name allowlist pattern, since real Azure voice names are a fixed `xx-XX-NameNeural` shape) to `voice` before interpolating it into the `name` attribute, and/or constrain `voiceId` to a validated enum/regex at the `projectSchema` level.

## Questions
- `packages/core/src/schemas/project.ts:20` — Is `voiceId` meant to ever become user-editable via a future PATCH route? If so the unescaped-attribute issue above becomes directly user-triggerable per-request rather than only at project setup.

## Follow-ups
None beyond what the plan's own "Follow-ups" section already tracks (`EdgeTTSProvider`'s WAV-ignored behavior, `MockTTSProvider`'s non-decodable fixture) — neither is a security finding.

## Tests reviewed
`AzureTTSProvider.test.ts` (not independently re-run; plan claims core 143/143 green) exercises SSML shape/error classification against a fake client — did not find (and the plan's own task receipt doesn't mention) a test asserting `voice` is escaped, consistent with the gap found above.

## Recommendation
REJECTED — open MAJOR (`AzureTTSProvider.ts:67`, unescaped `voice` attribute enabling SSML injection via `Project.voiceId`), introduced in this diff, neither fixed nor parked.
