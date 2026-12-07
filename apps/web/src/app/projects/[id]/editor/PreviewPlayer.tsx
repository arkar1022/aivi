"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Edl, EdlMusicClip, EdlVoiceClip } from "@storyreel/core";

/**
 * `/projects/:id/editor` preview compositor (ARCHITECTURE.md §9 "Editor &
 * EDL" -- "Preview: Remotion Player or custom HTML5 compositor reading the
 * EDL and signed asset URLs"). This is the "custom HTML5 compositor" half
 * of that either/or: a single `<video>` that cycles through
 * `edl.tracks.video` in `start`-order, two `<audio>` elements (voice,
 * music) synced to the video's own master clock, and a DOM-overlaid
 * subtitle `<div>` -- all driving playback through this app's existing
 * `/api/projects/:id/assets/:assetId` signed-URL-redirect route, the same
 * pattern `scenes/SceneBoard.tsx`'s `<video controls src=.../>` /
 * `<audio controls src=.../>` tags already use (never a raw S3 URL).
 *
 * Standalone component per the brief: not mounted into `EditorBoard.tsx`
 * in this task (that file is outside Files allowed). Wiring it into the
 * editor shell is a residual for a later task.
 *
 * FFmpeg does the real render (M7); this preview is intentionally a rough
 * approximation of it, not a frame-accurate stand-in -- see the ducking
 * comment below for the one explicitly-disclosed simplification.
 */

function assetUrl(projectId: string, assetId: string): string {
  return `/api/projects/${projectId}/assets/${assetId}`;
}

/** `(out - in) / speed`, the video-track entry's own playback duration (excludes `freezeTailSec`). */
function clipPlayDuration(clip: Edl["tracks"]["video"][number]): number {
  return (clip.out - clip.in) / clip.speed;
}

/** Playback duration plus the held last-frame pause. */
function clipEffectiveDuration(clip: Edl["tracks"]["video"][number]): number {
  return clipPlayDuration(clip) + (clip.freezeTailSec ?? 0);
}

interface VideoTimelineEntry {
  clip: Edl["tracks"]["video"][number];
  /** Master-clock offset (seconds) where this clip's own playback starts. */
  timelineStart: number;
  /** Master-clock offset where this clip's effective duration (incl. freeze tail) ends. */
  timelineEnd: number;
}

/**
 * Lays `edl.tracks.video` out along one master clock in `start`-order
 * (the brief's own track-end timeline, not each clip's own internal
 * `start` field, which is the EDL's authored position and may not be
 * contiguous/sorted in a hand-edited EDL).
 */
function buildVideoTimeline(edl: Edl): VideoTimelineEntry[] {
  const sorted = [...edl.tracks.video].sort((a, b) => a.start - b.start);
  let cursor = 0;
  return sorted.map((clip) => {
    const timelineStart = cursor;
    const timelineEnd = cursor + clipEffectiveDuration(clip);
    cursor = timelineEnd;
    return { clip, timelineStart, timelineEnd };
  });
}

function findActiveVideoEntry(timeline: VideoTimelineEntry[], t: number): VideoTimelineEntry | null {
  for (const entry of timeline) {
    if (t >= entry.timelineStart && t < entry.timelineEnd) return entry;
  }
  // Past the end: hold on the last entry (its freeze tail already covers
  // the final pause, but the master clock loop stops the RAF anyway once
  // `t >= totalDuration`).
  return timeline.length > 0 ? timeline[timeline.length - 1]! : null;
}

function findActiveVoiceEntry(entries: EdlVoiceClip[], t: number): EdlVoiceClip | null {
  // Voice clips carry no explicit `end` in the schema -- "active" means
  // "the latest entry whose `start` the clock has crossed", same shape as
  // a one-shot audio cue rather than a ranged one.
  let active: EdlVoiceClip | null = null;
  for (const entry of entries) {
    if (t >= entry.start && (active === null || entry.start > active.start)) active = entry;
  }
  return active;
}

function findActiveMusicEntry(entries: EdlMusicClip[], t: number): EdlMusicClip | null {
  for (const entry of entries) {
    if (t >= entry.start && t < entry.end) return entry;
  }
  return null;
}

/** `10 ** (gainDb / 20)` -- standard dB-to-linear-gain conversion. */
function gainFromDb(gainDb: number): number {
  return 10 ** (gainDb / 20);
}

// Explicitly-disclosed simplification: while the master clock falls
// inside ANY voice-track entry's active window, the music `GainNode`'s
// value is simply multiplied by this constant factor. This is NOT real
// sidechain compression (no attack/release envelope, no level-dependent
// response) -- that's FFmpeg's `sidechaincompress` filter at render time
// (M7, ARCHITECTURE.md §9's own Render line). This is only a cheap
// preview approximation so the editor doesn't sound misleadingly loud
// under narration.
const DUCK_FACTOR = 0.3;

interface PreviewPlayerProps {
  projectId: string;
  edl: Edl;
}

export function PreviewPlayer({ projectId, edl }: PreviewPlayerProps) {
  const videoTimeline = useMemo(() => buildVideoTimeline(edl), [edl]);
  const totalDuration = useMemo(
    () => videoTimeline.reduce((sum, entry) => sum + clipEffectiveDuration(entry.clip), 0),
    [videoTimeline],
  );

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const voiceAudioRef = useRef<HTMLAudioElement | null>(null);
  const musicAudioRef = useRef<HTMLAudioElement | null>(null);

  // Web Audio graph for per-track gain (`createMediaElementSource` can only
  // be called once per media element, so these are created lazily on first
  // use and kept for the element's lifetime).
  const audioCtxRef = useRef<AudioContext | null>(null);
  const voiceGainRef = useRef<GainNode | null>(null);
  const musicGainRef = useRef<GainNode | null>(null);

  const [playing, setPlaying] = useState(false);
  const [masterTime, setMasterTime] = useState(0);
  // Mirrors `masterTime` every render -- same pattern as `EditorBoard.tsx`'s
  // own autosave effect's `stateRef` -- so the master-clock RAF loop below
  // (whose `tick` is only recreated on `[playing]`, never on `masterTime`)
  // always reads the live value instead of the one closed over when play
  // began.
  const masterTimeRef = useRef(masterTime);
  masterTimeRef.current = masterTime;

  // Which video-timeline entry / voice entry / music entry is currently
  // loaded into its element, so src/seek changes only fire on a track
  // switch rather than every animation frame.
  const activeVideoIdRef = useRef<string | null>(null);
  const activeVoiceIdRef = useRef<string | null>(null);
  const activeMusicIdRef = useRef<string | null>(null);
  const freezeUntilRef = useRef<number | null>(null);

  const rafRef = useRef<number | null>(null);
  const clockBaseRef = useRef<{ wallStart: number; masterStart: number } | null>(null);

  const ensureAudioGraph = useCallback(() => {
    if (audioCtxRef.current) return audioCtxRef.current;
    const AudioContextCtor =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextCtor) return null;
    const ctx = new AudioContextCtor();
    audioCtxRef.current = ctx;

    if (voiceAudioRef.current) {
      const src = ctx.createMediaElementSource(voiceAudioRef.current);
      const gain = ctx.createGain();
      src.connect(gain).connect(ctx.destination);
      voiceGainRef.current = gain;
    }
    if (musicAudioRef.current) {
      const src = ctx.createMediaElementSource(musicAudioRef.current);
      const gain = ctx.createGain();
      src.connect(gain).connect(ctx.destination);
      musicGainRef.current = gain;
    }
    return ctx;
  }, []);

  // --- Video track: advance entries as the master clock crosses them ---
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const entry = findActiveVideoEntry(videoTimeline, masterTime);
    if (!entry) return;

    if (activeVideoIdRef.current !== entry.clip.id) {
      activeVideoIdRef.current = entry.clip.id;
      freezeUntilRef.current = null;
      video.src = assetUrl(projectId, entry.clip.assetId);
      video.playbackRate = entry.clip.speed;
      const onLoaded = () => {
        video.currentTime = entry.clip.in;
        if (playing) void video.play().catch(() => undefined);
        video.removeEventListener("loadedmetadata", onLoaded);
      };
      video.addEventListener("loadedmetadata", onLoaded);
      return;
    }

    // Already on the right clip: handle the within-clip "reached `out`,
    // hold on last frame for `freezeTailSec`" transition. The main RAF
    // loop (below) advances `masterTime` purely off wall-clock time once
    // a freeze starts, since the paused video no longer advances its own
    // `currentTime`.
    const playDuration = clipPlayDuration(entry.clip);
    const elapsedInClip = masterTime - entry.timelineStart;
    if (entry.clip.freezeTailSec && elapsedInClip >= playDuration && freezeUntilRef.current === null) {
      video.pause();
      freezeUntilRef.current = entry.timelineEnd;
    }
  }, [masterTime, videoTimeline, projectId, playing]);

  // --- Voice track: switch src/play when the clock crosses a new entry's `start` ---
  useEffect(() => {
    const audio = voiceAudioRef.current;
    if (!audio) return;
    const entry = findActiveVoiceEntry(edl.tracks.voice, masterTime);
    if (!entry) return;
    if (activeVoiceIdRef.current === entry.id) return;
    activeVoiceIdRef.current = entry.id;
    audio.src = assetUrl(projectId, entry.assetId);
    audio.currentTime = 0;
    if (voiceGainRef.current) voiceGainRef.current.gain.value = gainFromDb(entry.gainDb);
    if (playing) void audio.play().catch(() => undefined);
  }, [masterTime, edl.tracks.voice, projectId, playing]);

  // --- Music track: switch src/play on entry change; apply ducking while voice overlaps ---
  useEffect(() => {
    const audio = musicAudioRef.current;
    if (!audio) return;
    const entry = findActiveMusicEntry(edl.tracks.music, masterTime);
    if (!entry) {
      if (activeMusicIdRef.current !== null) {
        activeMusicIdRef.current = null;
        audio.pause();
      }
      return;
    }
    if (activeMusicIdRef.current !== entry.id) {
      activeMusicIdRef.current = entry.id;
      audio.src = assetUrl(projectId, entry.assetId);
      audio.currentTime = masterTime - entry.start;
      if (playing) void audio.play().catch(() => undefined);
    }
    if (musicGainRef.current) {
      const base = gainFromDb(entry.gainDb);
      const voiceOverlapping =
        activeVoiceIdRef.current !== null && !(voiceAudioRef.current?.paused ?? true);
      musicGainRef.current.gain.value = entry.duckUnderVoice && voiceOverlapping ? base * DUCK_FACTOR : base;
    }
  }, [masterTime, edl.tracks.music, projectId, playing]);

  // --- Subtitle overlay ---
  const activeCue = useMemo(
    () => edl.tracks.subtitle.find((cue) => masterTime >= cue.start && masterTime < cue.end) ?? null,
    [edl.tracks.subtitle, masterTime],
  );
  const activeStyle = activeCue ? edl.subtitleStyles[activeCue.style] : undefined;

  // --- Master clock loop ---
  useEffect(() => {
    if (!playing) {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      clockBaseRef.current = null;
      return;
    }

    clockBaseRef.current = { wallStart: performance.now(), masterStart: masterTimeRef.current };

    const tick = () => {
      const base = clockBaseRef.current;
      if (!base) return;

      if (freezeUntilRef.current !== null) {
        const elapsedSec = (performance.now() - base.wallStart) / 1000;
        const next = base.masterStart + elapsedSec;
        if (next >= freezeUntilRef.current) {
          freezeUntilRef.current = null;
          clockBaseRef.current = { wallStart: performance.now(), masterStart: next };
        }
        setMasterTime(Math.min(next, totalDuration));
      } else {
        const video = videoRef.current;
        const entry = findActiveVideoEntry(videoTimeline, masterTimeRef.current);
        if (video && entry && !video.paused) {
          const withinClip = (video.currentTime - entry.clip.in) / entry.clip.speed;
          setMasterTime(Math.min(entry.timelineStart + withinClip, totalDuration));
        } else {
          const elapsedSec = (performance.now() - base.wallStart) / 1000;
          setMasterTime(Math.min(base.masterStart + elapsedSec, totalDuration));
        }
      }

      if (masterTimeRef.current >= totalDuration) {
        setPlaying(false);
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing]);

  // `ended` fallback: if the active clip's own video element fires
  // `ended` before our `freezeTailSec`/`out` bookkeeping catches up
  // (e.g. its underlying asset is shorter than `out` claims), still
  // advance rather than stall.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onEnded = () => {
      const entry = findActiveVideoEntry(videoTimeline, masterTime);
      if (entry && freezeUntilRef.current === null && (entry.clip.freezeTailSec ?? 0) > 0) {
        video.pause();
        freezeUntilRef.current = entry.timelineEnd;
      }
    };
    video.addEventListener("ended", onEnded);
    return () => video.removeEventListener("ended", onEnded);
  }, [videoTimeline, masterTime]);

  function handlePlayPause() {
    ensureAudioGraph();
    if (audioCtxRef.current?.state === "suspended") void audioCtxRef.current.resume();
    setPlaying((prev) => !prev);
  }

  function handleScrub(e: React.ChangeEvent<HTMLInputElement>) {
    const next = Number(e.target.value);
    setPlaying(false);
    // Force every track to re-resolve against the new time on the next
    // render by clearing "already loaded" bookkeeping.
    activeVideoIdRef.current = null;
    activeVoiceIdRef.current = null;
    activeMusicIdRef.current = null;
    freezeUntilRef.current = null;
    setMasterTime(next);
  }

  return (
    <div>
      <div style={{ position: "relative", width: edl.width, height: edl.height, background: "#000" }}>
        {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
        <video ref={videoRef} style={{ width: "100%", height: "100%" }} />
        {activeCue && (
          <div
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: activeStyle?.position === "bottom" || !activeStyle ? "5%" : undefined,
              top: activeStyle?.position === "top" ? "5%" : undefined,
              textAlign: "center",
              fontFamily: activeStyle?.font,
              fontSize: activeStyle?.size,
              color: activeStyle?.color,
              WebkitTextStroke: activeStyle ? `${activeStyle.outline}px black` : undefined,
              pointerEvents: "none",
            }}
          >
            {activeCue.text}
          </div>
        )}
      </div>
      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
      <audio ref={voiceAudioRef} />
      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
      <audio ref={musicAudioRef} />

      <div>
        <button type="button" onClick={handlePlayPause}>
          {playing ? "Pause" : "Play"}
        </button>
        <input
          type="range"
          min={0}
          max={totalDuration}
          step={0.01}
          value={masterTime}
          onChange={handleScrub}
          style={{ width: "100%" }}
        />
      </div>
    </div>
  );
}
