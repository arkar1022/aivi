import { describe, expect, it } from "vitest";
import { rollupClipStatus, sceneCountFor, voMaxUnitsFor } from "./sceneTiming";

describe("rollupClipStatus", () => {
  const of = (...statuses: string[]) => rollupClipStatus(statuses.map((clipStatus) => ({ clipStatus })));

  it("is PENDING for a scene with no sub-clips", () => {
    expect(of()).toBe("PENDING");
  });
  it("is FAILED when any sub-clip failed, over every other status", () => {
    expect(of("SUCCEEDED", "RUNNING", "FAILED", "QUEUED")).toBe("FAILED");
  });
  it("is RUNNING when any is running, outranking QUEUED", () => {
    expect(of("QUEUED", "RUNNING", "SUCCEEDED")).toBe("RUNNING");
  });
  it("is QUEUED when any is queued and none running", () => {
    expect(of("SUCCEEDED", "QUEUED", "STALE")).toBe("QUEUED");
  });
  it("is SUCCEEDED when all are SUCCEEDED or MANUAL", () => {
    expect(of("SUCCEEDED", "MANUAL")).toBe("SUCCEEDED");
    expect(of("MANUAL")).toBe("SUCCEEDED");
  });
  it("is STALE when any is stale and nothing is failed or in flight", () => {
    expect(of("SUCCEEDED", "STALE", "PENDING")).toBe("STALE");
  });
  it("is PENDING otherwise", () => {
    expect(of("SUCCEEDED", "PENDING")).toBe("PENDING");
    expect(of("BLOCKED")).toBe("PENDING");
  });
});

describe("scene timing", () => {
  it("uses eight seconds as the target scene average", () => {
    expect(sceneCountFor(1)).toBe(1);
    expect(sceneCountFor(8)).toBe(1);
    expect(sceneCountFor(9)).toBe(2);
    expect(sceneCountFor(60)).toBe(8);
  });
  it("scales the VO unit budget at 2.8 syllables per second", () => {
    expect(voMaxUnitsFor(5)).toBe(14);
    expect(voMaxUnitsFor(10)).toBe(28);
    expect(voMaxUnitsFor(20)).toBe(56);
  });
});
