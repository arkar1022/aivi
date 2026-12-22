import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadTrack, searchTrack } from "./musicSearch";

function jsonResponse(body: unknown, ok = true) {
  return {
    ok,
    status: ok ? 200 : 500,
    json: async () => body,
    arrayBuffer: async () => new TextEncoder().encode("fake-audio-bytes").buffer,
  } as Response;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("searchTrack", () => {
  it("returns the matched metadata for a qualifying CC-BY result", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({
          response: {
            docs: [
              {
                identifier: "calm-ambient-track",
                title: "Calm Ambient Track",
                creator: "Jane Doe",
                licenseurl: "https://creativecommons.org/licenses/by/4.0/",
              },
            ],
          },
        }),
      ),
    );

    const result = await searchTrack("calm ambient");

    expect(result).toEqual({
      identifier: "calm-ambient-track",
      title: "Calm Ambient Track",
      artist: "Jane Doe",
      licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
    });
  });

  it("returns the matched metadata for a qualifying CC0 result", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({
          response: {
            docs: [
              {
                identifier: "cc0-track",
                title: "CC0 Track",
                creator: "Jane Doe",
                licenseurl: "https://creativecommons.org/publicdomain/zero/1.0/",
              },
            ],
          },
        }),
      ),
    );

    const result = await searchTrack("calm ambient");

    expect(result).toEqual({
      identifier: "cc0-track",
      title: "CC0 Track",
      artist: "Jane Doe",
      licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
    });
  });

  it("returns the matched metadata for a qualifying CC-BY-SA result", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({
          response: {
            docs: [
              {
                identifier: "by-sa-track",
                title: "By SA Track",
                creator: "Jane Doe",
                licenseurl: "https://creativecommons.org/licenses/by-sa/4.0/",
              },
            ],
          },
        }),
      ),
    );

    const result = await searchTrack("calm ambient");

    expect(result).toEqual({
      identifier: "by-sa-track",
      title: "By SA Track",
      artist: "Jane Doe",
      licenseUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
    });
  });

  it("returns null when every result is by-nc (or nd) licensed", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({
          response: {
            docs: [
              {
                identifier: "non-commercial-track",
                title: "Non Commercial Track",
                creator: "John Roe",
                licenseurl: "https://creativecommons.org/licenses/by-nc-sa/4.0/",
              },
              {
                identifier: "no-derivatives-track",
                title: "No Derivatives Track",
                creator: "Ann Poe",
                licenseurl: "https://creativecommons.org/licenses/by-nd/4.0/",
              },
            ],
          },
        }),
      ),
    );

    const result = await searchTrack("calm ambient");

    expect(result).toBeNull();
  });

  it("returns null when the only result has an unrecognized or malformed license-URL shape", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse({
          response: {
            docs: [
              {
                identifier: "not-a-license-track",
                title: "Not A License Track",
                creator: "John Roe",
                licenseurl: "https://example.com/not-a-license",
              },
              {
                identifier: "weird-slug-track",
                title: "Weird Slug Track",
                creator: "Ann Poe",
                licenseurl: "https://creativecommons.org/licenses/weird-unknown-slug/1.0/",
              },
            ],
          },
        }),
      ),
    );

    const result = await searchTrack("calm ambient");

    expect(result).toBeNull();
  });

  it("returns null (never throws) on a network error", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));

    const result = await searchTrack("calm ambient");

    expect(result).toBeNull();
  });
});

describe("downloadTrack", () => {
  it("fetches the item's mp3 file bytes via the metadata manifest", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/metadata/")) {
        return jsonResponse({
          files: [
            { name: "track.png", format: "PNG" },
            { name: "track.mp3", format: "VBR MP3" },
          ],
        });
      }
      return jsonResponse({});
    });
    vi.stubGlobal("fetch", fetchMock);

    const buffer = await downloadTrack("calm-ambient-track");

    expect(buffer).toBeInstanceOf(Buffer);
    expect(buffer.toString()).toBe("fake-audio-bytes");
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/metadata/calm-ambient-track"));
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/download/calm-ambient-track/track.mp3"));
  });

  it("throws when no audio file is found in the manifest", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse({ files: [{ name: "cover.png", format: "PNG" }] })),
    );

    await expect(downloadTrack("no-audio-item")).rejects.toThrow(/no audio file found/);
  });
});
