import { afterEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@storyreel/db";
import { MockImageProvider, MockVideoProvider } from "@storyreel/core";
import { getImageProviders } from "./imageProviders";
import { getVideoProviders } from "./videoProviders";

describe("real provider requirement", () => {
  const previousMode = process.env.MOCK_PROVIDERS;

  afterEach(() => {
    if (previousMode === undefined) delete process.env.MOCK_PROVIDERS;
    else process.env.MOCK_PROVIDERS = previousMode;
  });

  function noCredentials() {
    const findMany = vi.fn(async () => []);
    return { client: { providerCredential: { findMany } } as unknown as PrismaClient, findMany };
  }

  it("fails clearly when image and video credentials are missing in real mode", async () => {
    process.env.MOCK_PROVIDERS = "false";
    const { client } = noCredentials();
    await expect(getImageProviders(client, { masterKey: "test-master-key" })).rejects.toMatchObject({ code: "CREDENTIAL_UNAVAILABLE" });
    await expect(getVideoProviders(client, { masterKey: "test-master-key" })).rejects.toMatchObject({ code: "CREDENTIAL_UNAVAILABLE" });
  });

  it("uses fixture providers only in explicit mock mode", async () => {
    process.env.MOCK_PROVIDERS = "true";
    const { client, findMany } = noCredentials();
    expect((await getImageProviders(client))[0]).toBeInstanceOf(MockImageProvider);
    expect((await getVideoProviders(client))[0]).toBeInstanceOf(MockVideoProvider);
    expect(findMany).not.toHaveBeenCalled();
  });
});
