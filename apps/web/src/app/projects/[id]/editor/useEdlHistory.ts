"use client";

import { useCallback, useMemo, useState } from "react";
import type { Edl, EdlVideoClip } from "@storyreel/core";

/**
 * `/projects/:id/editor` command-stack hook (ARCHITECTURE.md §9 "Editor &
 * EDL" -- "reorder scenes", "trim clips"). A pure undo/redo stack: every
 * local edit is an `EdlCommand` ({ apply, invert }, both pure functions
 * over the `Edl` shape from `packages/core/src/schemas/edl.ts`), so
 * undo/redo never round-trip to the server -- only `EditorBoard`'s
 * separate debounced autosave effect talks to `PUT .../edl`.
 *
 * Implementation: a plain `past`/`present`/`future` stack (the standard
 * "linear undo history" shape), not `useReducer` -- `dispatch` needs to
 * push the *inverse* of whatever command ran onto `past` so `undo` can
 * pop and `apply` it, which a single reducer action can't express without
 * also stashing the command itself (same result, more indirection).
 */
export interface EdlCommand {
  apply: (edl: Edl) => Edl;
  invert: (edl: Edl) => Edl;
}

interface HistoryState {
  past: EdlCommand[];
  present: Edl;
  future: EdlCommand[];
}

export interface UseEdlHistoryResult {
  state: Edl;
  dispatch: (command: EdlCommand) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
}

export function useEdlHistory(initial: Edl): UseEdlHistoryResult {
  const [history, setHistory] = useState<HistoryState>({ past: [], present: initial, future: [] });

  const dispatch = useCallback((command: EdlCommand) => {
    setHistory((prev) => ({
      past: [...prev.past, command],
      present: command.apply(prev.present),
      future: [],
    }));
  }, []);

  const undo = useCallback(() => {
    setHistory((prev) => {
      if (prev.past.length === 0) return prev;
      const command = prev.past[prev.past.length - 1]!;
      return {
        past: prev.past.slice(0, -1),
        present: command.invert(prev.present),
        future: [command, ...prev.future],
      };
    });
  }, []);

  const redo = useCallback(() => {
    setHistory((prev) => {
      if (prev.future.length === 0) return prev;
      const command = prev.future[0]!;
      return {
        past: [...prev.past, command],
        present: command.apply(prev.present),
        future: prev.future.slice(1),
      };
    });
  }, []);

  return useMemo(
    () => ({
      state: history.present,
      dispatch,
      undo,
      redo,
      canUndo: history.past.length > 0,
      canRedo: history.future.length > 0,
    }),
    [history, dispatch, undo, redo],
  );
}

/**
 * A video-track entry's effective screen duration -- same formula
 * `assembleEdl.ts` uses to advance its own cursor: `(out - in) / speed`
 * (the sped-up/slowed-down play duration), plus `freezeTailSec` when the
 * scene-extend strategy held the last frame.
 */
function effectiveDurationSec(clip: EdlVideoClip): number {
  return (clip.out - clip.in) / clip.speed + (clip.freezeTailSec ?? 0);
}

/**
 * Recomputes every track's `start` field from the video track's *array
 * order* (not its pre-existing `start`s), so array order and `start`
 * order are never allowed to drift apart -- the bug both
 * `createReorderScenesCommand` (moves array elements without touching
 * `start`) and `createTrimClipCommand` (changes `in`/`out` without
 * shifting later scenes' `start`) would otherwise leave behind.
 *
 * `voice`/`subtitle` are scene-aligned by array index with `video` (same
 * convention `createReorderScenesCommand` already assumes -- "voice/
 * subtitle are only reordered up to their own shorter length"), so each
 * is realigned to the video entry at the same index when one exists;
 * entries past the shorter track's own length are left untouched. A
 * subtitle cue's own duration (`end - start`) is preserved -- only its
 * `start` (and `end` by the same shift) moves.
 */
export function recomputeStarts(edl: Edl): Edl {
  const starts: number[] = [];
  let cursor = 0;
  for (const clip of edl.tracks.video) {
    starts.push(cursor);
    cursor += effectiveDurationSec(clip);
  }

  if (edl.tracks.video.some((clip) => clip.group)) {
    const previousGroupStart = new Map<string, number>();
    const nextGroupStart = new Map<string, number>();
    edl.tracks.video.forEach((clip, i) => {
      const group = clip.group ?? clip.id;
      if (!previousGroupStart.has(group)) previousGroupStart.set(group, clip.start);
      if (!nextGroupStart.has(group)) nextGroupStart.set(group, starts[i]!);
    });
    const shift = (group: string | undefined, start: number) =>
      group && previousGroupStart.has(group) && nextGroupStart.has(group)
        ? start + nextGroupStart.get(group)! - previousGroupStart.get(group)!
        : start;
    return {
      ...edl,
      tracks: {
        ...edl.tracks,
        video: edl.tracks.video.map((clip, i) => ({ ...clip, start: starts[i]! })),
        voice: edl.tracks.voice.map((clip) => ({ ...clip, start: shift(clip.group, clip.start) })),
        subtitle: edl.tracks.subtitle.map((cue) => {
          const nextStart = shift(cue.group, cue.start);
          return { ...cue, start: nextStart, end: cue.end + nextStart - cue.start };
        }),
      },
    };
  }

  return {
    ...edl,
    tracks: {
      ...edl.tracks,
      video: edl.tracks.video.map((clip, i) => ({ ...clip, start: starts[i]! })),
      voice: edl.tracks.voice.map((clip, i) =>
        i < starts.length ? { ...clip, start: starts[i]! } : clip,
      ),
      subtitle: edl.tracks.subtitle.map((cue, i) => {
        if (i >= starts.length) return cue;
        const duration = cue.end - cue.start;
        return { ...cue, start: starts[i]!, end: starts[i]! + duration };
      }),
    },
  };
}

/**
 * Reorders every scene-aligned track (video/voice/subtitle, per the
 * brief's "keeping them scene-aligned by index") by moving the entry at
 * `fromIndex` to `toIndex` in each array. `voice`/`subtitle` are only
 * reordered up to their own shorter length (a video track with more
 * entries than voice/subtitle cues is valid per the Zod schema -- no
 * entry is invented or dropped here).
 */
export function createReorderScenesCommand(fromIndex: number, toIndex: number): EdlCommand {
  function move<T>(arr: T[], from: number, to: number): T[] {
    if (from < 0 || from >= arr.length || to < 0 || to >= arr.length) return arr;
    const copy = arr.slice();
    const [item] = copy.splice(from, 1);
    copy.splice(to, 0, item!);
    return copy;
  }

  function reorder(edl: Edl, from: number, to: number): Edl {
    if (!edl.tracks.video.some((clip) => clip.group)) {
      return recomputeStarts({ ...edl, tracks: { ...edl.tracks,
        video: move(edl.tracks.video, from, to),
        voice: move(edl.tracks.voice, from, to),
        subtitle: move(edl.tracks.subtitle, from, to),
      } });
    }
    const keys = [...new Set(edl.tracks.video.map((clip) => clip.group ?? clip.id))];
    const moved = move(keys, from, to);
    const rank = new Map(moved.map((key, i) => [key, i]));
    const sortByGroup = <T extends { group?: string; id: string }>(entries: T[]) =>
      entries.map((entry, i) => ({ entry, i }))
        .sort((a, b) => (rank.get(a.entry.group ?? a.entry.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.entry.group ?? b.entry.id) ?? Number.MAX_SAFE_INTEGER) || a.i - b.i)
        .map(({ entry }) => entry);
    return recomputeStarts({ ...edl, tracks: { ...edl.tracks,
      video: sortByGroup(edl.tracks.video), voice: sortByGroup(edl.tracks.voice), subtitle: sortByGroup(edl.tracks.subtitle),
    } });
  }

  return {
    apply: (edl) => reorder(edl, fromIndex, toIndex),
    invert: (edl) => reorder(edl, toIndex, fromIndex),
  };
}

/**
 * Sets a video-track entry's `in`/`out` trim points by its `id`. Takes
 * both the prior and next values explicitly -- `invert` cannot recover
 * "the value before this command ran" from the post-apply `Edl` alone
 * (by the time `invert` runs, the track already holds `next`), so the
 * caller (which reads the entry's current trim before editing it) must
 * supply `from`.
 */
export function createTrimClipCommand(
  clipId: string,
  from: { in: number; out: number },
  to: { in: number; out: number },
): EdlCommand {
  function setTrim(edl: Edl, values: { in: number; out: number }): Edl {
    return recomputeStarts({
      ...edl,
      tracks: {
        ...edl.tracks,
        video: edl.tracks.video.map((clip) => (clip.id === clipId ? { ...clip, ...values } : clip)),
      },
    });
  }

  return {
    apply: (edl) => setTrim(edl, to),
    invert: (edl) => setTrim(edl, from),
  };
}
