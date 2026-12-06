import { describe, expect, it } from "vitest";
import { jobSchema } from "./job";

const validJob = {
  id: "job_1",
  projectId: "proj_1",
  type: "SCENE_IMAGE",
  status: "QUEUED",
  maxAttempts: 4,
  idempotencyKey: "sha256:abc123",
};

describe("jobSchema", () => {
  it("round-trips a valid job", () => {
    const parsed = jobSchema.parse(validJob);
    expect(parsed.attempt).toBe(0); // default applied
    expect(parsed.idempotencyKey).toBe("sha256:abc123");
  });

  it("rejects a job missing a required field (idempotencyKey)", () => {
    const { idempotencyKey: _idempotencyKey, ...missingIdempotencyKey } = validJob;
    expect(() => jobSchema.parse(missingIdempotencyKey)).toThrow();
  });
});
