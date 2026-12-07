import { afterEach, describe, expect, it } from "vitest";
import { MockModerationProvider, OpenAIModerationProvider, type ModerationProvider } from "@storyreel/core";
import { getModerationProvider } from "./moderationProviders";

describe("getModerationProvider", () => {
  const previousMock = process.env.MOCK_PROVIDERS;
  const previousApiKey = process.env.OPENAI_API_KEY;

  afterEach(() => {
    process.env.MOCK_PROVIDERS = previousMock;
    process.env.OPENAI_API_KEY = previousApiKey;
  });

  it("MOCK_PROVIDERS=true returns a MockModerationProvider and never touches the real openai SDK", () => {
    process.env.MOCK_PROVIDERS = "true";

    const provider = getModerationProvider();

    expect(provider).toBeInstanceOf(MockModerationProvider);
  });

  it("MOCK_PROVIDERS=true with an injected createProvider override returns that override instead of the default mock", () => {
    process.env.MOCK_PROVIDERS = "true";
    const forced: ModerationProvider = {
      id: "forced",
      checkText: async () => ({ flagged: true, categories: ["violence"] }),
    };

    const provider = getModerationProvider({ createProvider: () => forced });

    expect(provider).toBe(forced);
  });

  it("MOCK_PROVIDERS=false with an injected createProvider returns the override and never constructs the real provider or touches the network", () => {
    process.env.MOCK_PROVIDERS = "false";
    const fake: ModerationProvider = {
      id: "fake-openai-moderation",
      checkText: async () => ({ flagged: false, categories: [] }),
    };

    const provider = getModerationProvider({ createProvider: () => fake });

    expect(provider).toBe(fake);
  });

  it("MOCK_PROVIDERS=false with no override constructs the real OpenAIModerationProvider shape from OPENAI_API_KEY", () => {
    process.env.MOCK_PROVIDERS = "false";
    process.env.OPENAI_API_KEY = "sk-test-key-not-real";

    const provider = getModerationProvider();

    expect(provider).toBeInstanceOf(OpenAIModerationProvider);
  });

  it("MOCK_PROVIDERS=false with no override and no OPENAI_API_KEY throws", () => {
    process.env.MOCK_PROVIDERS = "false";
    delete process.env.OPENAI_API_KEY;

    expect(() => getModerationProvider()).toThrow(/OPENAI_API_KEY/);
  });
});
