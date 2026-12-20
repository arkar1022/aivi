import { describe, expect, it, vi } from "vitest";
import type { ProviderContext } from "../types";
import type { OpenAIImageClient, OpenAIImageResponse } from "./OpenAIImageProvider";
import { OpenAIImageProvider } from "./OpenAIImageProvider";

const ctx: ProviderContext = {
  credential: {
    id: "cred-1",
    provider: "openai",
    label: "test",
    enabled: true,
    status: "HEALTHY",
    maxConcurrency: 1,
    inFlight: 0,
    usedToday: 0,
    priority: 100,
    secret: "unused-in-these-tests",
  },
  signal: new AbortController().signal,
  log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
};

const okResponse: OpenAIImageResponse = {
  data: [{ b64_json: Buffer.from("fake-png-bytes").toString("base64") }],
};

function fakeClient(edit: OpenAIImageClient["images"]["edit"]): OpenAIImageClient {
  return {
    images: {
      generate: vi.fn(async () => okResponse),
      edit,
    },
  };
}

function ref(label: string, kind?: "character" | "object") {
  return { label, mime: "image/png", data: Buffer.from("x"), kind };
}

describe("OpenAIImageProvider ref wording", () => {
  it("words a ref with no kind as the pre-existing character-appearance sentence, byte for byte", async () => {
    const edit = vi.fn<OpenAIImageClient["images"]["edit"]>(async () => okResponse);
    const provider = new OpenAIImageProvider({ apiKey: "k", client: fakeClient(edit) });

    await provider.generate({ prompt: "scene", refs: [ref("Alice")], aspectRatio: "1:1" }, ctx);

    const params = edit.mock.calls[0]![0] as { prompt: string };
    expect(params.prompt).toBe("Reference image for Alice: preserve this character's appearance.\n\nscene");
  });

  it("words a ref with kind 'object' as the object-appearance sentence", async () => {
    const edit = vi.fn<OpenAIImageClient["images"]["edit"]>(async () => okResponse);
    const provider = new OpenAIImageProvider({ apiKey: "k", client: fakeClient(edit) });

    await provider.generate({ prompt: "scene", refs: [ref("Lantern", "object")], aspectRatio: "1:1" }, ctx);

    const params = edit.mock.calls[0]![0] as { prompt: string };
    expect(params.prompt).toBe("Reference image for Lantern: preserve this object's exact appearance.\n\nscene");
  });

  it("keeps mixed character/object refs in input order in the final prompt", async () => {
    const edit = vi.fn<OpenAIImageClient["images"]["edit"]>(async () => okResponse);
    const provider = new OpenAIImageProvider({ apiKey: "k", client: fakeClient(edit) });

    await provider.generate(
      {
        prompt: "scene",
        refs: [ref("Alice"), ref("Lantern", "object"), ref("Bob", "character")],
        aspectRatio: "1:1",
      },
      ctx,
    );

    const params = edit.mock.calls[0]![0] as { prompt: string };
    expect(params.prompt).toBe(
      [
        "Reference image for Alice: preserve this character's appearance.",
        "Reference image for Lantern: preserve this object's exact appearance.",
        "Reference image for Bob: preserve this character's appearance.",
        "scene",
      ].join("\n\n"),
    );
  });

  it("throws BAD_INPUT when more than 16 refs are given", async () => {
    const edit = vi.fn<OpenAIImageClient["images"]["edit"]>(async () => okResponse);
    const provider = new OpenAIImageProvider({ apiKey: "k", client: fakeClient(edit) });
    const refs = Array.from({ length: 17 }, (_, i) => ref(`ref-${i}`));

    await expect(provider.generate({ prompt: "scene", refs, aspectRatio: "1:1" }, ctx)).rejects.toMatchObject({
      code: "BAD_INPUT",
    });
    expect(edit).not.toHaveBeenCalled();
  });
});
