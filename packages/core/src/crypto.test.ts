import { describe, expect, it } from "vitest";
import { decrypt, encrypt } from "./crypto";

const MASTER_KEY = Buffer.alloc(32, 7).toString("base64");

describe("crypto encrypt/decrypt", () => {
  it("round-trips: decrypt(encrypt(x)) === x", () => {
    const plaintext = "sk-super-secret-provider-token";
    const encrypted = encrypt(plaintext, MASTER_KEY);
    expect(decrypt(encrypted, MASTER_KEY)).toBe(plaintext);
  });

  it("uses a random IV per call (same plaintext -> different ciphertext)", () => {
    const plaintext = "same-secret";
    const a = encrypt(plaintext, MASTER_KEY);
    const b = encrypt(plaintext, MASTER_KEY);
    expect(a.equals(b)).toBe(false);
    expect(decrypt(a, MASTER_KEY)).toBe(plaintext);
    expect(decrypt(b, MASTER_KEY)).toBe(plaintext);
  });

  it("throws if the ciphertext bytes are tampered with", () => {
    const encrypted = encrypt("tamper-me", MASTER_KEY);
    const tampered = Buffer.from(encrypted);
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0xff;
    expect(() => decrypt(tampered, MASTER_KEY)).toThrow();
  });

  it("throws if the IV bytes are tampered with", () => {
    const encrypted = encrypt("tamper-me-too", MASTER_KEY);
    const tampered = Buffer.from(encrypted);
    tampered[0] = tampered[0]! ^ 0xff;
    expect(() => decrypt(tampered, MASTER_KEY)).toThrow();
  });

  it("rejects a MASTER_KEY that does not decode to 32 bytes", () => {
    expect(() => encrypt("x", Buffer.alloc(16).toString("base64"))).toThrow(/32 bytes/);
  });
});
