import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * AES-256-GCM envelope for ProviderCredential.secretEnc (ARCHITECTURE.md
 * §12 "provider credentials encrypted at rest (AES-256-GCM, key from KMS
 * or MASTER_KEY); decrypted only inside workers; never sent to the
 * browser"). `masterKey` is the raw `MASTER_KEY` env value — SKILL.md's
 * env block documents it as "32-byte base64 for AES-GCM".
 *
 * Wire format: iv (12 bytes) | authTag (16 bytes) | ciphertext — the IV is
 * random per call and prefixed to the output so `decrypt` can recover it;
 * the authTag is GCM's built-in tamper check, so any bitflip anywhere in
 * the returned Buffer makes `decrypt` throw instead of returning garbage.
 */
const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

function resolveKey(masterKey: string): Buffer {
  const key = Buffer.from(masterKey, "base64");
  if (key.length !== 32) {
    throw new Error(`MASTER_KEY must decode (base64) to 32 bytes for AES-256-GCM, got ${key.length}`);
  }
  return key;
}

export function encrypt(plaintext: string, masterKey: string): Buffer {
  const key = resolveKey(masterKey);
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, ciphertext]);
}

export function decrypt(data: Buffer, masterKey: string): string {
  const key = resolveKey(masterKey);
  if (data.length < IV_LENGTH + AUTH_TAG_LENGTH) {
    throw new Error("encrypted payload too short to contain iv + authTag");
  }
  const iv = data.subarray(0, IV_LENGTH);
  const authTag = data.subarray(IV_LENGTH, IV_LENGTH + AUTH_TAG_LENGTH);
  const ciphertext = data.subarray(IV_LENGTH + AUTH_TAG_LENGTH);
  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}
