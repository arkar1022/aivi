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
});
