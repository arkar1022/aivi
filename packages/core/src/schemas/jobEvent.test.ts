import { describe, expect, it } from "vitest";
import { jobEventSchema } from "./jobEvent";

const validJobEvent = {
  id: "jobevent_1",
  jobId: "job_1",
  at: new Date(),
  level: "info",
  message: "RUNNING",
};

describe("jobEventSchema", () => {
  it("round-trips a valid job event", () => {
    const parsed = jobEventSchema.parse(validJobEvent);
    expect(parsed.message).toBe("RUNNING");
  });

  it("rejects a job event missing a required field (message)", () => {
    const { message: _message, ...missingMessage } = validJobEvent;
    expect(() => jobEventSchema.parse(missingMessage)).toThrow();
  });
});
