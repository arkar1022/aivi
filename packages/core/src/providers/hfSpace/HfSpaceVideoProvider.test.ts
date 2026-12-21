import { describe, expect, it, vi } from "vitest";
import type { ProviderContext } from "../types";
import type { HfSpaceApiInfo, HfSpaceClient } from "./HfSpaceVideoProvider";
import { HF_SPACE_EXPECTED_PARAMETERS, HfSpaceVideoProvider } from "./HfSpaceVideoProvider";

const ctx: ProviderContext = {
  credential: {
    id: "cred-1",
    provider: "hf_space",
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

const baseReq = {
  image: Buffer.from("fake-image-bytes"),
  prompt: "slow pull-out, water rippling",
  negativePrompt: "fast motion, blurry",
  durationSec: 5,
};

function apiInfoFor(parameterNames: readonly string[]): HfSpaceApiInfo {
  return {
    named_endpoints: {
      "/generate_video": {
        parameters: parameterNames.map((parameter_name) => ({ parameter_name })),
      },
    },
  };
}

function fakeClient(opts: {
  predict?: HfSpaceClient["predict"];
  view_api?: HfSpaceClient["view_api"];
}): HfSpaceClient {
  return {
    predict: opts.predict ?? vi.fn(),
    view_api: opts.view_api ?? vi.fn(),
  };
}

describe("HfSpaceVideoProvider", () => {
  it("calls /generate_video with §8.4's reference parameters and returns [video, seed]", async () => {
    const predict = vi.fn().mockResolvedValue({ video: Buffer.from("video-bytes"), seed: 7 });
    const provider = new HfSpaceVideoProvider({
      hfToken: "unused",
      spaceId: "test/space",
      client: fakeClient({ predict }),
    });

    const result = await provider.generate({ ...baseReq, steps: 4, seed: 42 }, ctx);

    expect(predict).toHaveBeenCalledTimes(1);
    const [endpoint, data] = predict.mock.calls[0]!;
    expect(endpoint).toBe("/generate_video");
    expect(data).toEqual({
      input_image: baseReq.image,
      prompt: baseReq.prompt,
      steps: 4,
      negative_prompt: baseReq.negativePrompt,
      duration_seconds: baseReq.durationSec,
      guidance_scale: 1,
      guidance_scale_2: 1,
      seed: 42,
      randomize_seed: true,
    });

    expect(result.video).toEqual(Buffer.from("video-bytes"));
    expect(result.seed).toBe(7);
  });

  it("defaults steps to 4 and seed to 42 when omitted", async () => {
    const predict = vi.fn().mockResolvedValue({ video: Buffer.from("v"), seed: 1 });
    const provider = new HfSpaceVideoProvider({ hfToken: "unused", spaceId: "test/space", client: fakeClient({ predict }) });

    await provider.generate(baseReq, ctx);

    expect(predict.mock.calls[0]![1].steps).toBe(4);
    expect(predict.mock.calls[0]![1].seed).toBe(42);
  });

  it("throws OUTPUT_INVALID when the client returns an empty video buffer", async () => {
    const predict = vi.fn().mockResolvedValue({ video: Buffer.alloc(0) });
    const provider = new HfSpaceVideoProvider({ hfToken: "unused", spaceId: "test/space", client: fakeClient({ predict }) });

    await expect(provider.generate(baseReq, ctx)).rejects.toMatchObject({ code: "OUTPUT_INVALID" });
  });

  it("classifies a GPU-quota error message as QUOTA_EXHAUSTED", async () => {
    const predict = vi.fn().mockRejectedValue(new Error("You have exceeded your GPU quota"));
    const provider = new HfSpaceVideoProvider({ hfToken: "unused", spaceId: "test/space", client: fakeClient({ predict }) });

    await expect(provider.generate(baseReq, ctx)).rejects.toMatchObject({ code: "QUOTA_EXHAUSTED" });
  });

  it("classifies a 'sleeping' Space error message as PROVIDER_UNAVAILABLE", async () => {
    const predict = vi.fn().mockRejectedValue(new Error("Space is sleeping"));
    const provider = new HfSpaceVideoProvider({ hfToken: "unused", spaceId: "test/space", client: fakeClient({ predict }) });

    await expect(provider.generate(baseReq, ctx)).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
  });

  it("classifies an unauthorized error message as AUTH_INVALID, never leaking the hfToken", async () => {
    const predict = vi.fn().mockRejectedValue(new Error("unauthorized: invalid token for secret-hf-token-value"));
    const provider = new HfSpaceVideoProvider({ hfToken: "secret-hf-token-value", spaceId: "test/space", client: fakeClient({ predict }) });

    await expect(provider.generate(baseReq, ctx)).rejects.toMatchObject({ code: "AUTH_INVALID" });
    try {
      await provider.generate(baseReq, ctx);
      throw new Error("expected generate() to reject");
    } catch (err) {
      expect(String((err as Error).message)).not.toContain("secret-hf-token-value");
    }
  });

  it("checkContract passes silently when the live parameter list matches §8.4's reference list exactly", async () => {
    const view_api = vi.fn().mockResolvedValue(apiInfoFor(HF_SPACE_EXPECTED_PARAMETERS));
    const provider = new HfSpaceVideoProvider({ hfToken: "unused", spaceId: "test/space", client: fakeClient({ view_api }) });

    await expect(provider.checkContract(ctx)).resolves.toBeUndefined();
  });

  it("checkContract throws CONTRACT_CHANGED when a parameter is missing", async () => {
    const view_api = vi.fn().mockResolvedValue(apiInfoFor(HF_SPACE_EXPECTED_PARAMETERS.slice(0, -1)));
    const provider = new HfSpaceVideoProvider({ hfToken: "unused", spaceId: "test/space", client: fakeClient({ view_api }) });

    await expect(provider.checkContract(ctx)).rejects.toMatchObject({ code: "CONTRACT_CHANGED" });
  });

  it("checkContract throws CONTRACT_CHANGED when a parameter is renamed", async () => {
    const renamed: string[] = [...HF_SPACE_EXPECTED_PARAMETERS];
    renamed[0] = "init_image";
    const view_api = vi.fn().mockResolvedValue(apiInfoFor(renamed));
    const provider = new HfSpaceVideoProvider({ hfToken: "unused", spaceId: "test/space", client: fakeClient({ view_api }) });

    await expect(provider.checkContract(ctx)).rejects.toMatchObject({ code: "CONTRACT_CHANGED" });
  });

  it("checkContract throws CONTRACT_CHANGED when the /generate_video endpoint is missing entirely", async () => {
    const view_api = vi.fn().mockResolvedValue({ named_endpoints: {} });
    const provider = new HfSpaceVideoProvider({ hfToken: "unused", spaceId: "test/space", client: fakeClient({ view_api }) });

    await expect(provider.checkContract(ctx)).rejects.toMatchObject({ code: "CONTRACT_CHANGED" });
  });
});
