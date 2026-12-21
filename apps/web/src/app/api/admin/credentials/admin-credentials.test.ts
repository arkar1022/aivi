import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@storyreel/db";
import { encrypt, decrypt } from "@storyreel/core/src/crypto";
import { DEFAULT_HF_SPACE_ID } from "@storyreel/core";
import { seedProviderCredentialsFromEnv } from "../../../../lib/credentialSeed";

import { GET as listCredentials, POST as createCredential } from "./route";
import { PATCH as updateCredential, DELETE as deleteCredential } from "./[id]/route";
import { POST as testCredential } from "./[id]/test/route";

vi.mock("../../../../auth", () => ({ auth: vi.fn() }));
import { auth } from "../../../../auth";
const mockAuth = vi.mocked(auth);

const MASTER_KEY = Buffer.alloc(32, 9).toString("base64");
process.env.MASTER_KEY = MASTER_KEY;

/**
 * Admin credentials CRUD + env seeding + "test now" (this task's brief:
 * "a non-admin (or no) session gets 403/401 on every admin route;
 * env-seeding upserts the expected row count/labels from a fixture env;
 * 'test now' flips a seeded mock-backed credential to HEALTHY and sets
 * lastCheckedAt").
 */
describe("admin credentials routes", () => {
  let adminId: string;
  let userId: string;
  const createdCredentialIds: string[] = [];

  beforeAll(async () => {
    adminId = randomUUID();
    userId = randomUUID();
    await prisma.user.create({ data: { id: adminId, email: `${adminId}@example.test`, role: "ADMIN" } });
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test`, role: "USER" } });
  });

  afterAll(async () => {
    await prisma.providerCredential.deleteMany({ where: { id: { in: createdCredentialIds } } });
    await prisma.user.deleteMany({ where: { id: { in: [adminId, userId] } } });
    await prisma.$disconnect();
  });

  beforeEach(() => {
    mockAuth.mockReset();
  });

  describe("role gate", () => {
    const routes: { name: string; call: () => Promise<Response> }[] = [
      {
        name: "GET list",
        call: () => listCredentials(),
      },
      {
        name: "POST create",
        call: () =>
          createCredential(
            new NextRequest("http://localhost/api/admin/credentials", {
              method: "POST",
              body: JSON.stringify({ provider: "gemini", label: "gemini-x", secret: "s" }),
              headers: { "content-type": "application/json" },
            }),
          ),
      },
      {
        name: "PATCH update",
        call: () =>
          updateCredential(
            new NextRequest("http://localhost/api/admin/credentials/does-not-matter", {
              method: "PATCH",
              body: JSON.stringify({ enabled: false }),
              headers: { "content-type": "application/json" },
            }),
            { params: Promise.resolve({ id: "does-not-matter" }) },
          ),
      },
      {
        name: "DELETE",
        call: () =>
          deleteCredential(
            new NextRequest("http://localhost/api/admin/credentials/does-not-matter", { method: "DELETE" }),
            { params: Promise.resolve({ id: "does-not-matter" }) },
          ),
      },
      {
        name: "POST test",
        call: () =>
          testCredential(
            new NextRequest("http://localhost/api/admin/credentials/does-not-matter/test", { method: "POST" }),
            { params: Promise.resolve({ id: "does-not-matter" }) },
          ),
      },
    ];

    for (const route of routes) {
      it(`${route.name} rejects no session with 401`, async () => {
        mockAuth.mockResolvedValueOnce(null as never);
        const res = await route.call();
        expect(res.status).toBe(401);
      });

      it(`${route.name} rejects a non-admin (USER) session with 403`, async () => {
        mockAuth.mockResolvedValueOnce({ user: { id: userId, role: "USER" } } as never);
        const res = await route.call();
        expect(res.status).toBe(403);
      });
    }
  });

  describe("CRUD as admin", () => {
    beforeEach(() => {
      mockAuth.mockResolvedValue({ user: { id: adminId, role: "ADMIN" } } as never);
    });

    it("creates a credential, encrypts the secret, and never returns secretEnc", async () => {
      const req = new NextRequest("http://localhost/api/admin/credentials", {
        method: "POST",
        body: JSON.stringify({ provider: "openai", label: "openai-test-1", secret: "sk-plaintext-secret" }),
        headers: { "content-type": "application/json" },
      });
      const res = await createCredential(req);
      expect(res.status).toBe(201);
      const body = await res.json();
      createdCredentialIds.push(body.credential.id);
      expect(body.credential.secretEnc).toBeUndefined();
      expect(body.credential.status).toBe("HEALTHY");

      const row = await prisma.providerCredential.findUnique({ where: { id: body.credential.id } });
      expect(row).not.toBeNull();
      expect(decrypt(row!.secretEnc, MASTER_KEY)).toBe("sk-plaintext-secret");
    });

    it("lists credentials without secretEnc", async () => {
      const res = await listCredentials();
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(Array.isArray(body.credentials)).toBe(true);
      for (const c of body.credentials) expect(c.secretEnc).toBeUndefined();
    });

    it("updates (enable/disable + re-encrypt secret) and deletes a credential", async () => {
      const createRes = await createCredential(
        new NextRequest("http://localhost/api/admin/credentials", {
          method: "POST",
          body: JSON.stringify({ provider: "fal", label: "fal-test-1", secret: "first-secret" }),
          headers: { "content-type": "application/json" },
        }),
      );
      const { credential } = await createRes.json();

      const patchRes = await updateCredential(
        new NextRequest(`http://localhost/api/admin/credentials/${credential.id}`, {
          method: "PATCH",
          body: JSON.stringify({ enabled: false, secret: "rotated-secret" }),
          headers: { "content-type": "application/json" },
        }),
        { params: Promise.resolve({ id: credential.id }) },
      );
      expect(patchRes.status).toBe(200);
      const patched = await patchRes.json();
      expect(patched.credential.enabled).toBe(false);
      expect(patched.credential.secretEnc).toBeUndefined();

      const row = await prisma.providerCredential.findUnique({ where: { id: credential.id } });
      expect(decrypt(row!.secretEnc, MASTER_KEY)).toBe("rotated-secret");

      const deleteRes = await deleteCredential(
        new NextRequest(`http://localhost/api/admin/credentials/${credential.id}`, { method: "DELETE" }),
        { params: Promise.resolve({ id: credential.id }) },
      );
      expect(deleteRes.status).toBe(200);
      expect(await prisma.providerCredential.findUnique({ where: { id: credential.id } })).toBeNull();
    });

    it("test now flips a seeded credential to HEALTHY and sets lastCheckedAt", async () => {
      const createRes = await createCredential(
        new NextRequest("http://localhost/api/admin/credentials", {
          method: "POST",
          body: JSON.stringify({ provider: "openai", label: "openai-test-2", secret: "sk-another" }),
          headers: { "content-type": "application/json" },
        }),
      );
      const { credential } = await createRes.json();
      createdCredentialIds.push(credential.id);

      // force a non-HEALTHY starting state so the transition is observable
      await prisma.providerCredential.update({ where: { id: credential.id }, data: { status: "DISABLED" } });

      const testRes = await testCredential(
        new NextRequest(`http://localhost/api/admin/credentials/${credential.id}/test`, { method: "POST" }),
        { params: Promise.resolve({ id: credential.id }) },
      );
      expect(testRes.status).toBe(200);
      const { credential: tested } = await testRes.json();
      expect(tested.status).toBe("HEALTHY");
      expect(tested.lastCheckedAt).not.toBeNull();
    });
  });

  describe("env seeding", () => {
    it("upserts the expected row count/labels from a fixture env", async () => {
      const env = {
        OPENAI_IMAGE_API_KEYS: "oikey1,oikey2",
        FAL_KEYS: "fkey1",
        HF_TOKENS: "htok1",
        META_MUSE_API_KEY: "muse-secret-1",
      } as unknown as NodeJS.ProcessEnv;

      class Rollback extends Error {}
      try {
        await prisma.$transaction(async (tx) => {
          const results = await seedProviderCredentialsFromEnv(env, MASTER_KEY, tx);
          expect(results).toHaveLength(5);
          expect(results.map((r) => `${r.provider}:${r.label}`).sort()).toEqual(
            ["openai:openai-1", "openai:openai-2", "fal:fal-1", "hf_space:hf_space-1", "meta_muse:meta_muse-1"].sort(),
          );

          // Re-running inside the transaction proves the upsert is idempotent.
          const second = await seedProviderCredentialsFromEnv(env, MASTER_KEY, tx);
          expect(second.every((r) => r.created === false)).toBe(true);

          const rows = await tx.providerCredential.findMany({ where: { provider: "openai" } });
          expect(rows.some((r) => r.label === "openai-1" && decrypt(r.secretEnc, MASTER_KEY) === "oikey1")).toBe(true);
          const hf = await tx.providerCredential.findFirst({ where: { provider: "hf_space", label: "hf_space-1" } });
          expect(hf?.meta).toEqual({ spaceId: DEFAULT_HF_SPACE_ID });
          const muse = await tx.providerCredential.findFirst({ where: { provider: "meta_muse", label: "meta_muse-1" } });
          expect(muse).not.toBeNull();
          expect(decrypt(muse!.secretEnc, MASTER_KEY)).toBe("muse-secret-1");
          throw new Rollback();
        });
      } catch (error) {
        if (!(error instanceof Rollback)) throw error;
      }
    });
  });
});
