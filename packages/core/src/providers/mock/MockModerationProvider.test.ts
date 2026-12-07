import { describe, expect, it } from "vitest";
import { MockModerationProvider } from "./MockModerationProvider";

describe("MockModerationProvider", () => {
  it("defaults to {flagged: false, categories: []} and never blocks", async () => {
    const provider = new MockModerationProvider();

    const result = await provider.checkText("any text at all", { log: undefined as never });

    expect(result).toEqual({ flagged: false, categories: [] });
  });

  it("returns the constructor's forceResult when set, without needing MOCK_PROVIDERS=false or a real network call", async () => {
    const provider = new MockModerationProvider({
      forceResult: { flagged: true, categories: ["sexual/minors"] },
    });

    const result = await provider.checkText("flagged text", { log: undefined as never });

    expect(result).toEqual({ flagged: true, categories: ["sexual/minors"] });
  });

  it("supports setting forceResult as a property after construction", async () => {
    const provider = new MockModerationProvider();
    provider.forceResult = { flagged: true, categories: ["violence"] };

    const result = await provider.checkText("flagged text", { log: undefined as never });

    expect(result).toEqual({ flagged: true, categories: ["violence"] });
  });
});
