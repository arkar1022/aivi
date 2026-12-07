import { describe, expect, it } from "vitest";
import { decideFitAction } from "./fitStrategy";

// Decision table for §6.3's ordered fit strategy: one row per overrun,
// the same clip budget throughout, replaying the state the caller's loop
// would produce at each step.
describe("decideFitAction", () => {
  it("within-budget: accepts immediately", () => {
    expect(
      decideFitAction({
        measuredSec: 4.0,
        targetMaxSec: 4.7,
        ratePercent: 0,
        shortenAttempts: 0,
        allowSceneExtend: false,
      }),
    ).toEqual({ kind: "accept" });
  });

  it("first overrun: rates up +10", () => {
    expect(
      decideFitAction({
        measuredSec: 6.2,
        targetMaxSec: 4.7,
        ratePercent: 0,
        shortenAttempts: 0,
        allowSceneExtend: false,
      }),
    ).toEqual({ kind: "rate_up", ratePercent: 10 });
  });

  it("second overrun: rates up +20", () => {
    expect(
      decideFitAction({
        measuredSec: 5.6,
        targetMaxSec: 4.7,
        ratePercent: 10,
        shortenAttempts: 0,
        allowSceneExtend: false,
      }),
    ).toEqual({ kind: "rate_up", ratePercent: 20 });
  });

  it("third overrun (rate maxed): shortens attempt 1", () => {
    expect(
      decideFitAction({
        measuredSec: 5.1,
        targetMaxSec: 4.7,
        ratePercent: 20,
        shortenAttempts: 0,
        allowSceneExtend: false,
      }),
    ).toEqual({ kind: "shorten", attempt: 1 });
  });

  it("fourth overrun: shortens attempt 2", () => {
    expect(
      decideFitAction({
        measuredSec: 4.9,
        targetMaxSec: 4.7,
        ratePercent: 20,
        shortenAttempts: 1,
        allowSceneExtend: false,
      }),
    ).toEqual({ kind: "shorten", attempt: 2 });
  });

  it("fifth overrun with allowSceneExtend=true: extends the scene", () => {
    expect(
      decideFitAction({
        measuredSec: 4.8,
        targetMaxSec: 4.7,
        ratePercent: 20,
        shortenAttempts: 2,
        allowSceneExtend: true,
      }),
    ).toEqual({ kind: "extend_scene" });
  });

  it("fifth overrun with allowSceneExtend=false: accepts short (accepts the overrun)", () => {
    expect(
      decideFitAction({
        measuredSec: 4.8,
        targetMaxSec: 4.7,
        ratePercent: 20,
        shortenAttempts: 2,
        allowSceneExtend: false,
      }),
    ).toEqual({ kind: "accept_short" });
  });
});
