import { describe, expect, it } from "vitest";
import {
  GEMINI_ASPECT_RATIO_BY_LAYOUT,
  VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER,
} from "./sizes";

describe("GEMINI_ASPECT_RATIO_BY_LAYOUT", () => {
  it("maps each Layout to its ImageProvider.generate aspectRatio", () => {
    expect(GEMINI_ASPECT_RATIO_BY_LAYOUT.LANDSCAPE).toBe("16:9");
    expect(GEMINI_ASPECT_RATIO_BY_LAYOUT.PORTRAIT).toBe("9:16");
    expect(GEMINI_ASPECT_RATIO_BY_LAYOUT.SQUARE).toBe("1:1");
  });
});

describe("VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER", () => {
  it("transcribes ARCHITECTURE.md §7's table exactly", () => {
    expect(VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.LANDSCAPE).toEqual({
      hfSpace480p: { w: 832, h: 480 },
      provider720p: { w: 1280, h: 720 },
    });
    expect(VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.PORTRAIT).toEqual({
      hfSpace480p: { w: 480, h: 832 },
      provider720p: { w: 720, h: 1280 },
    });
    expect(VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER.SQUARE).toEqual({
      hfSpace480p: { w: 640, h: 640 },
      provider720p: { w: 960, h: 960 },
    });
  });

  it("every configured size is a multiple of 16", () => {
    for (const tiers of Object.values(VIDEO_INPUT_SIZE_BY_LAYOUT_AND_TIER)) {
      for (const size of Object.values(tiers)) {
        expect(size.w % 16).toBe(0);
        expect(size.h % 16).toBe(0);
      }
    }
  });
});
