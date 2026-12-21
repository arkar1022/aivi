"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Edl, EdlMusicClip, EdlVoiceClip } from "@storyreel/core";

// Keep client preview helpers local: importing them from the core barrel also
// pulls its Sharp-based PNG renderer into Next's browser bundle.
const SUBTITLE_WORD_REVEAL_FRACTION = 0.72;
function splitSubtitleWords(text: string): string[] {
  if (Intl.Segmenter) {
    const segments: string[] = [];
    for (const { segment } of new Intl.Segmenter("my", { granularity: "word" }).segment(text)) {
      if (!segment.trim() && segments.length) segments[segments.length - 1] += segment;
      else if (segment.trim()) segments.push(segment);
    }
    if (segments.length > 1) return segments;
  }
  return text.match(/\S+\s*/gu) ?? [];
}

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

  const [playing, setPlaying] = useState(false);
  const [masterTime, setMasterTime] = useState(0);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(0.85);
  const [audioError, setAudioError] = useState<string | null>(null);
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

  const activeVoiceEntry = findActiveVoiceEntry(edl.tracks.voice, masterTime);

  useEffect(() => {
    const effectiveVolume = muted ? 0 : volume;
    if (voiceAudioRef.current) voiceAudioRef.current.volume = effectiveVolume;
    if (musicAudioRef.current) musicAudioRef.current.volume = effectiveVolume;
  }, [muted, volume]);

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

    // The source is often loaded while paused (for the initial preview or
    // after scrubbing). Starting playback must explicitly start the already
    // selected media element; changing only the master clock would leave the
    // preview silent and the picture frozen.
    if (playing && video.paused && freezeUntilRef.current === null) {
      void video.play().catch(() => undefined);
    } else if (!playing && !video.paused) {
      video.pause();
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
    if (!entry) {
      audio.pause();
      activeVoiceIdRef.current = null;
      return;
    }
    if (activeVoiceIdRef.current !== entry.id) {
      activeVoiceIdRef.current = entry.id;
      audio.src = assetUrl(projectId, entry.assetId);
      audio.currentTime = 0;
      setAudioError(null);
    }
    audio.volume = muted ? 0 : Math.min(1, volume * gainFromDb(entry.gainDb));
    if (playing && audio.paused && !audioError) {
      void audio.play().catch((error: unknown) => {
        setAudioError(error instanceof Error ? error.message : "The narration could not be played.");
      });
    }
    else if (!playing && !audio.paused) audio.pause();
  }, [masterTime, edl.tracks.voice, projectId, playing, muted, volume, audioError]);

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
    }
    if (playing && audio.paused) void audio.play().catch(() => undefined);
    else if (!playing && !audio.paused) audio.pause();
    const voiceOverlapping = activeVoiceEntry !== null && playing;
    const duckFactor = entry.duckUnderVoice && voiceOverlapping ? DUCK_FACTOR : 1;
    audio.volume = muted ? 0 : Math.min(1, volume * gainFromDb(entry.gainDb) * duckFactor);
  }, [masterTime, edl.tracks.music, projectId, playing, activeVoiceEntry, muted, volume]);

  // --- Subtitle overlay ---
  const activeCue = useMemo(
    () => edl.tracks.subtitle.find((cue) => masterTime >= cue.start && masterTime < cue.end) ?? null,
    [edl.tracks.subtitle, masterTime],
  );
  const activeStyle = activeCue ? edl.subtitleStyles[activeCue.style] : undefined;
  const subtitleText = useMemo(() => {
    if (!activeCue || activeStyle?.animation !== "word_by_word") return activeCue?.text ?? "";
    const tokens = splitSubtitleWords(activeCue.text);
    if (tokens.length < 2) return activeCue.text;
    const progress = Math.max(0, Math.min(1,
      (masterTime - activeCue.start) / ((activeCue.end - activeCue.start) * SUBTITLE_WORD_REVEAL_FRACTION),
    ));
    const shown = Math.max(1, Math.ceil(progress * tokens.length));
    return tokens.slice(0, shown).join("");
  }, [activeCue, activeStyle?.animation, masterTime]);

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
      <div
        className="editor-preview-stage"
        style={{
          aspectRatio: `${edl.width} / ${edl.height}`,
          width: "100%",
          maxWidth: edl.width < edl.height ? "min(100%, 342px)" : edl.width === edl.height ? "min(100%, 610px)" : "min(100%, 960px)",
          maxHeight: "none",
        }}
      >
        {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
        <video ref={videoRef} className="editor-preview-video" playsInline />
        {activeCue && (
          <div
            className={`editor-preview-subtitle ${activeStyle?.animation === "slide_in" ? "is-slide-in" : ""}`}
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: activeStyle?.position === "bottom" || !activeStyle ? "7%" : undefined,
              top: activeStyle?.position === "top" ? "7%" : undefined,
              textAlign: "center",
              fontFamily: activeStyle?.font,
              fontSize: `${(Math.min(activeStyle?.size ?? 36, edl.width * 0.052) / edl.width * 100).toFixed(2)}cqw`,
              color: activeStyle?.color,
              WebkitTextFillColor: activeStyle?.color,
              WebkitTextStroke: activeStyle ? `${Math.min(activeStyle.outline, 3)}px ${activeStyle.outlineColor ?? "#000000"}` : undefined,
              paintOrder: "stroke fill",
              pointerEvents: "none",
            }}
          >
            {subtitleText}
          </div>
        )}
      </div>
      <div className="editor-transport">
        <button className="editor-play-button" type="button" onClick={handlePlayPause} aria-label={playing ? "Pause preview" : "Play preview"}>
          {playing ? "❚❚" : "▶"}
        </button>
        <span className="editor-timecode">{formatTime(masterTime)} <span>/ {formatTime(totalDuration)}</span></span>
        <input
          className="editor-scrubber"
          type="range"
          min={0}
          max={totalDuration}
          step={0.01}
          value={masterTime}
          onChange={handleScrub}
        />
        <button className="editor-icon-button" type="button" onClick={() => setMuted((value) => !value)} aria-label={muted ? "Unmute preview" : "Mute preview"} title={muted ? "Unmute" : "Mute"}>
          {muted || volume === 0 ? "◖×" : "◖))"}
        </button>
        <input className="editor-volume" type="range" min={0} max={1} step={0.01} value={volume} aria-label="Preview volume" onChange={(event) => setVolume(Number(event.target.value))} />
        <span className="editor-volume-label">{Math.round((muted ? 0 : volume) * 100)}%</span>
      </div>
      <div className="editor-audio-monitor">
        <span className="editor-audio-icon">♫</span>
        <div className="editor-audio-copy">
          <strong>{activeVoiceEntry ? `Narration · Scene ${String(edl.tracks.voice.indexOf(activeVoiceEntry) + 1).padStart(2, "0")}` : "Narration"}</strong>
          <span>{activeVoiceEntry ? (playing ? "Playing voiceover" : "Ready to play") : "No voiceover at this point"}</span>
        </div>
        {/* Visible native controls make the selected voice track independently playable and diagnosable. */}
        {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
        <audio className="editor-audio-controls" ref={voiceAudioRef} controls preload="auto" onPlay={() => setAudioError(null)} onError={() => setAudioError("Narration audio could not be loaded. Check the voiceover asset and try again.")} />
        {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
        <audio className="editor-audio-hidden" ref={musicAudioRef} preload="metadata" />
      </div>
      {audioError && <p className="editor-audio-error" role="alert">{audioError}</p>}
    </div>
  );
}

function formatTime(time: number): string {
  const safe = Number.isFinite(time) ? Math.max(0, time) : 0;
  const minutes = Math.floor(safe / 60);
  const seconds = Math.floor(safe % 60);
  const tenths = Math.floor((safe % 1) * 10);
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${tenths}`;
}
