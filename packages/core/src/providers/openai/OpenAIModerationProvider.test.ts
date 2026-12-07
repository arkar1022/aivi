import { describe, expect, it, vi } from "vitest";
import type { OpenAIModerationClient } from "./OpenAIModerationProvider";
import { OpenAIModerationProvider } from "./OpenAIModerationProvider";

function fakeClient(create: OpenAIModerationClient["moderations"]["create"]): OpenAIModerationClient {
  return { moderations: { create } };
}

describe("OpenAIModerationProvider", () => {
  it("sends the given text as the moderation endpoint's input", async () => {
    const create = vi.fn().mockResolvedValue({
      results: [{ flagged: false, categories: { sexual: false, violence: false } }],
    });
    const provider = new OpenAIModerationProvider({ apiKey: "unused", client: fakeClient(create) });

    await provider.checkText("a harmless story brief");

    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({ input: "a harmless story brief" });
  });

  it("maps an unflagged result to {flagged: false, categories: []}", async () => {
    const create = vi.fn().mockResolvedValue({
      results: [{ flagged: false, categories: { sexual: false, violence: false, "sexual/minors": false } }],
    });
    const provider = new OpenAIModerationProvider({ apiKey: "unused", client: fakeClient(create) });

    const result = await provider.checkText("clean text");

    expect(result).toEqual({ flagged: false, categories: [] });
  });

  it("maps a flagged result to {flagged: true, categories: [<true keys>]}, excluding false/null categories", async () => {
    const create = vi.fn().mockResolvedValue({
      results: [
        {
          flagged: true,
          categories: {
            sexual: false,
            "sexual/minors": true,
            violence: true,
            illicit: null,
          },
        },
      ],
    });
    const provider = new OpenAIModerationProvider({ apiKey: "unused", client: fakeClient(create) });

    const result = await provider.checkText("flagged text");

    expect(result.flagged).toBe(true);
    expect(result.categories.sort()).toEqual(["sexual/minors", "violence"]);
  });

  it("never includes the constructor's apiKey in a thrown error's message", async () => {
    const SECRET_KEY = "sk-super-secret-do-not-leak";
    const create = vi.fn().mockRejectedValue(new Error(`upstream failure for key ${SECRET_KEY}`));
    const provider = new OpenAIModerationProvider({ apiKey: SECRET_KEY, client: fakeClient(create) });

    await expect(provider.checkText("some text")).rejects.toThrow();
    try {
      await provider.checkText("some text");
      expect.unreachable();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      expect(message).not.toContain(SECRET_KEY);
    }
  });
});
