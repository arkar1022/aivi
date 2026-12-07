/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { Edl } from "@storyreel/core";
import { createReorderScenesCommand, createTrimClipCommand, useEdlHistory } from "./useEdlHistory";

function makeEdl(): Edl {
  return {
    version: 1,
    fps: 30,
    width: 1280,
    height: 720,
    tracks: {
      video: [
        { id: "v1", assetId: "clip_01", start: 0, in: 0, out: 5, speed: 1 },
        { id: "v2", assetId: "clip_02", start: 5, in: 0, out: 4, speed: 1 },
      ],
      voice: [],
      music: [],
      subtitle: [],
      overlay: [],
    },
    subtitleStyles: {},
  };
}

describe("useEdlHistory", () => {
  it("dispatching a command updates state", () => {
    const { result } = renderHook(() => useEdlHistory(makeEdl()));

    act(() => {
      result.current.dispatch(createReorderScenesCommand(0, 1));
    });

    expect(result.current.state.tracks.video.map((c) => c.id)).toEqual(["v2", "v1"]);
    expect(result.current.canUndo).toBe(true);
    expect(result.current.canRedo).toBe(false);
  });

  it("undo reverts to the prior state", () => {
    const { result } = renderHook(() => useEdlHistory(makeEdl()));

    act(() => {
      result.current.dispatch(createReorderScenesCommand(0, 1));
    });
    act(() => {
      result.current.undo();
    });

    expect(result.current.state.tracks.video.map((c) => c.id)).toEqual(["v1", "v2"]);
    expect(result.current.canUndo).toBe(false);
    expect(result.current.canRedo).toBe(true);
  });

  it("redo reapplies the undone command", () => {
    const { result } = renderHook(() => useEdlHistory(makeEdl()));

    act(() => {
      result.current.dispatch(createReorderScenesCommand(0, 1));
    });
    act(() => {
      result.current.undo();
    });
    act(() => {
      result.current.redo();
    });

    expect(result.current.state.tracks.video.map((c) => c.id)).toEqual(["v2", "v1"]);
    expect(result.current.canUndo).toBe(true);
    expect(result.current.canRedo).toBe(false);
  });

  it("canUndo/canRedo reflect stack position across multiple commands", () => {
    const { result } = renderHook(() => useEdlHistory(makeEdl()));

    expect(result.current.canUndo).toBe(false);
    expect(result.current.canRedo).toBe(false);

    act(() => {
      result.current.dispatch(createTrimClipCommand("v1", { in: 0, out: 5 }, { in: 1, out: 4 }));
    });
    act(() => {
      result.current.dispatch(createReorderScenesCommand(0, 1));
    });

    expect(result.current.canUndo).toBe(true);
    expect(result.current.canRedo).toBe(false);

    act(() => {
      result.current.undo();
    });
    expect(result.current.canUndo).toBe(true);
    expect(result.current.canRedo).toBe(true);

    act(() => {
      result.current.undo();
    });
    expect(result.current.canUndo).toBe(false);
    expect(result.current.canRedo).toBe(true);
    expect(result.current.state.tracks.video.find((c) => c.id === "v1")).toMatchObject({ in: 0, out: 5 });

    // dispatching a new command after undoing drops the stale redo future.
    act(() => {
      result.current.dispatch(createReorderScenesCommand(1, 0));
    });
    expect(result.current.canRedo).toBe(false);
  });

  it("reorder recomputes `start` from the new array order, not the original order", () => {
    const { result } = renderHook(() => useEdlHistory(makeEdl()));

    act(() => {
      result.current.dispatch(createReorderScenesCommand(0, 1));
    });

    // v1 (out=5, speed=1 -> duration 5) moved after v2 (out=4, speed=1 ->
    // duration 4): array order is now [v2, v1], so v2 starts at 0 and v1
    // starts at 4 (v2's own effective duration) -- NOT at 5 (its original
    // `start`, which `buildVideoTimeline`'s start-sort would otherwise
    // keep using).
    expect(result.current.state.tracks.video).toEqual([
      { id: "v2", assetId: "clip_02", start: 0, in: 0, out: 4, speed: 1 },
      { id: "v1", assetId: "clip_01", start: 4, in: 0, out: 5, speed: 1 },
    ]);
  });

  it("undoing a reorder restores the original `start`s, not just array order", () => {
    const { result } = renderHook(() => useEdlHistory(makeEdl()));

    act(() => {
      result.current.dispatch(createReorderScenesCommand(0, 1));
    });
    act(() => {
      result.current.undo();
    });

    expect(result.current.state.tracks.video).toEqual([
      { id: "v1", assetId: "clip_01", start: 0, in: 0, out: 5, speed: 1 },
      { id: "v2", assetId: "clip_02", start: 5, in: 0, out: 4, speed: 1 },
    ]);
  });

  it("trimming an entry shifts every LATER entry's `start`", () => {
    const { result } = renderHook(() => useEdlHistory(makeEdl()));

    act(() => {
      // v1's effective duration shrinks from 5 (out=5) to 3 (out=3).
      result.current.dispatch(createTrimClipCommand("v1", { in: 0, out: 5 }, { in: 0, out: 3 }));
    });

    expect(result.current.state.tracks.video).toEqual([
      { id: "v1", assetId: "clip_01", start: 0, in: 0, out: 3, speed: 1 },
      { id: "v2", assetId: "clip_02", start: 3, in: 0, out: 4, speed: 1 },
    ]);

    act(() => {
      result.current.undo();
    });

    expect(result.current.state.tracks.video).toEqual([
      { id: "v1", assetId: "clip_01", start: 0, in: 0, out: 5, speed: 1 },
      { id: "v2", assetId: "clip_02", start: 5, in: 0, out: 4, speed: 1 },
    ]);
  });

  it("reorder and trim also realign voice/subtitle `start` by array index", () => {
    function makeEdlWithTracks(): Edl {
      const edl = makeEdl();
      return {
        ...edl,
        tracks: {
          ...edl.tracks,
          voice: [
            { id: "a1", assetId: "aud_01", start: 0, gainDb: 0 },
            { id: "a2", assetId: "aud_02", start: 5, gainDb: 0 },
          ],
          subtitle: [
            { id: "s1", start: 0, end: 5, text: "one", style: "default" },
            { id: "s2", start: 5, end: 9, text: "two", style: "default" },
          ],
        },
      };
    }

    const { result } = renderHook(() => useEdlHistory(makeEdlWithTracks()));

    act(() => {
      result.current.dispatch(createReorderScenesCommand(0, 1));
    });

    expect(result.current.state.tracks.voice).toEqual([
      { id: "a2", assetId: "aud_02", start: 0, gainDb: 0 },
      { id: "a1", assetId: "aud_01", start: 4, gainDb: 0 },
    ]);
    expect(result.current.state.tracks.subtitle).toEqual([
      { id: "s2", start: 0, end: 4, text: "two", style: "default" },
      { id: "s1", start: 4, end: 9, text: "one", style: "default" },
    ]);
  });
});
