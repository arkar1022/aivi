import { describe, expect, it } from "vitest";
import { providerCredentialSchema } from "./providerCredential";

const validCredential = {
  id: "cred_1",
  provider: "gemini",
  label: "Gemini project B",
  secretEnc: Buffer.from("encrypted-secret"),
  status: "HEALTHY",
};

describe("providerCredentialSchema", () => {
  it("round-trips a valid provider credential", () => {
    const parsed = providerCredentialSchema.parse(validCredential);
    expect(parsed.maxConcurrency).toBe(1); // default applied
    expect(parsed.enabled).toBe(true); // default applied
  });

  it("rejects a provider credential missing a required field (secretEnc)", () => {
    const { secretEnc: _secretEnc, ...missingSecretEnc } = validCredential;
    expect(() => providerCredentialSchema.parse(missingSecretEnc)).toThrow();
  });
});
