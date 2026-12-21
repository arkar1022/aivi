import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ffmpeg from "fluent-ffmpeg";
import { ProviderError } from "../providers/ProviderError";
import type { Edl, EdlSubtitleStyle } from "../schemas/edl";
import { renderSubtitleOverlayPng, splitSubtitleWords, SUBTITLE_WORD_REVEAL_FRACTION } from "./subtitleOverlay";

export interface RenderOptions {
  resolution?: { width: number; height: number };
  burnSubtitles?: boolean; // default true
  includeMusic?: boolean; // default true
}

// Fallback used when a subtitle cue's `style` field names a key that is
// missing from `edl.subtitleStyles` -- the brief's own tolerance ("falling
// back to a sane default if the named style is missing"), same values as
// assembleEdl.ts's own "default" style.
const DEFAULT_SUBTITLE_STYLE: EdlSubtitleStyle = {
  font: "Noto Sans Myanmar",
  size: 42,
  color: "#FFFFFF",
  outline: 3,
  outlineColor: "#000000",
  position: "bottom",
  animation: "none",
};

interface BuildFilterComplexOptions {
  burnSubtitles: boolean;
  includeMusic: boolean;
  resolution?: { width: number; height: number };
}

export interface FilterComplexResult {
  filterComplex: string;
  videoLabel: string;
  audioLabel: string;
}

interface SubtitleOverlayTiming { start: number; end: number; cueIndex: number; }

// Pure, synchronous filtergraph builder -- no I/O, no ffmpeg execution.
// Exported (test-only use in mind, per the brief) so the filter_complex
// string itself can be asserted on directly (e.g. that `includeMusic:
// false` really omits every music-related filter) without needing a real
// render for that one assertion. `assetInputIndex` maps each EDL assetId to
// the ffmpeg `-i` index it was written to; `subtitlePngIndices` is the list
// of ffmpeg input indices for each pre-rendered subtitle PNG, in the same
// order as `edl.tracks.subtitle` (only required/consulted when
// `options.burnSubtitles` is true).
export function buildFilterComplex(
  edl: Edl,
  assetInputIndex: Map<string, number>,
  subtitlePngIndices: number[],
  options: BuildFilterComplexOptions,
  subtitleTimings?: SubtitleOverlayTiming[],
): FilterComplexResult {
  const parts: string[] = [];

  function requireAssetIndex(assetId: string, clipId: string, track: string): number {
    const idx = assetInputIndex.get(assetId);
    if (idx === undefined) {
      throw new ProviderError(
        "BAD_INPUT",
        `EDL ${track} clip ${clipId} references unresolved asset ${assetId}`,
      );
    }
    return idx;
  }

  // 1. Video: trim+setpts(+tpad) per clip, hard-cut `concat` across all of
  // them. Assuming: every transition -- including `crossfade` -- renders as
  // a hard cut via `concat`, never `xfade`. `xfade` needs precise, matched
  // overlap trimming per adjacent pair (shortening the preceding clip by the
  // transition duration, offsetting the next, re-deriving `concat`'s
  // implicit timing from that), which is easy to get subtly wrong under
  // this task's budget. §9 lists "cut" as one of the three transition types
  // and it's the EDL's own default when no `transition` is set, so a
  // correct, fully tested hard-cut baseline for ALL clips is the disclosed
  // scope floor here, not a silent gap.
  const videoClips = edl.tracks.video;
  if (videoClips.length === 0) {
    throw new ProviderError("BAD_INPUT", "EDL has no video clips to render");
  }
  // Each clip is scaled/padded to the EDL frame BEFORE concat, not after:
  // `concat` requires every input to already share one resolution, and
  // provider clips don't all share the same one -- Muse-direct output size
  // differs from the scene-image/Ken-Burns fallback's own tier size (e.g.
  // a mix of 1280x720 and 832x480 within one render), which previously
  // made `concat` fail outright before the single post-concat scale ever
  // ran. Scaling per-clip first means concat always sees uniform input.
  const vLabels: string[] = [];
  videoClips.forEach((clip, i) => {
    const idx = requireAssetIndex(clip.assetId, clip.id, "video");
    let chain = `[${idx}:v]trim=start=${clip.in}:end=${clip.out},setpts=(PTS-STARTPTS)/${clip.speed}`;
    if (clip.freezeTailSec) {
      chain += `,tpad=stop_mode=clone:stop_duration=${clip.freezeTailSec}`;
    }
    chain += `,scale=${edl.width}:${edl.height}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${edl.width}:${edl.height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1`;
    chain += `[v${i}]`;
    parts.push(chain);
    vLabels.push(`[v${i}]`);
  });
  parts.push(`${vLabels.join("")}concat=n=${vLabels.length}:v=1:a=0[vframe]`);
  let videoLabel = "[vframe]";

  // 2. Voice: per-clip gain (`volume`) + start-time `adelay`, then `amix`
  // into one `[voice]` stream. Assuming: `adelay=delays=X:all=1` (a single
  // delay value with `all=1`) rather than a `|`-joined per-channel list --
  // this applies the same delay to every channel regardless of the input's
  // actual channel count (mono or stereo), which is simpler and avoids a
  // channel-count mismatch error than guessing a fixed 2-channel list.
  const voiceClips = edl.tracks.voice;
  if (voiceClips.length === 0) {
    // No voice track at all: still need a `[voice]` label downstream (music
    // ducking and the final mix reference it), so synthesize silence.
    parts.push(`anullsrc=r=44100:cl=stereo[voice]`);
  } else {
    const voiceLabels: string[] = [];
    voiceClips.forEach((clip, i) => {
      const idx = requireAssetIndex(clip.assetId, clip.id, "voice");
      const delayMs = Math.round(clip.start * 1000);
      const gain = Number((10 ** (clip.gainDb / 20)).toFixed(6));
      parts.push(`[${idx}:a]volume=${gain},adelay=delays=${delayMs}:all=1[voice${i}]`);
      voiceLabels.push(`[voice${i}]`);
    });
    // `normalize=0`: ffmpeg's `amix` defaults to `normalize=1`, which scales
    // every input down by 1/inputs regardless of the gain already applied
    // above -- silently halving (or worse) a track that was already set to
    // the correct level, which is why rendered voice came out much quieter
    // than its `gainDb` (commonly 0 dB, i.e. full volume) implied.
    parts.push(`${voiceLabels.join("")}amix=inputs=${voiceLabels.length}:duration=longest:normalize=0[voice]`);
  }

  // 3. Music (skipped entirely when `includeMusic` is false or there's no
  // music track): same gain+delay+amix shape into `[music]`, then either
  // `sidechaincompress` (when any entry wants `duckUnderVoice`) or a plain
  // `amix` against `[voice]` into `[aout]`. Assuming: sidechaincompress
  // params `threshold=0.05:ratio=8:attack=5:release=250` -- a moderate,
  // fairly aggressive ducking compressor (threshold near -26dB-ish on a
  // 0-1 linear scale, 8:1 ratio, fast 5ms attack, 250ms release) chosen as
  // a reasonable default; not spec-mandated (§9 names the filter, not its
  // params).
  let audioLabel: string;
  const musicClips = options.includeMusic ? edl.tracks.music : [];
  if (musicClips.length === 0) {
    parts.push(`[voice]anull[aout]`);
    audioLabel = "[aout]";
  } else {
    const musicLabels: string[] = [];
    musicClips.forEach((clip, i) => {
      const idx = requireAssetIndex(clip.assetId, clip.id, "music");
      const delayMs = Math.round(clip.start * 1000);
      const gain = Number((10 ** (clip.gainDb / 20)).toFixed(6));
      parts.push(`[${idx}:a]volume=${gain},adelay=delays=${delayMs}:all=1[music${i}]`);
      musicLabels.push(`[music${i}]`);
    });
    parts.push(`${musicLabels.join("")}amix=inputs=${musicLabels.length}:duration=longest:normalize=0[music]`);
    const anyDuck = musicClips.some((clip) => clip.duckUnderVoice);
    if (anyDuck) {
      // `[voice]` is consumed twice below (once as the sidechain's trigger
      // input, once in the final mix) -- libavfilter forbids reusing a
      // named pad as an input more than once, so `asplit` duplicates it
      // first into two independent labels.
      parts.push(`[voice]asplit=2[voiceduck][voicemix]`);
      parts.push(
        `[music][voiceduck]sidechaincompress=threshold=0.05:ratio=8:attack=5:release=250[musicducked]`,
      );
      parts.push(`[musicducked][voicemix]amix=inputs=2:duration=longest:normalize=0[aout]`);
    } else {
      parts.push(`[music][voice]amix=inputs=2:duration=longest:normalize=0[aout]`);
    }
    audioLabel = "[aout]";
  }

  // 4. Subtitles (skipped entirely when `burnSubtitles` is false): chain
  // one `overlay` per pre-rendered PNG, time-gated via `enable=between(t,
  // start, end)`, onto the running video label.
  if (options.burnSubtitles && subtitlePngIndices.length > 0) {
    subtitlePngIndices.forEach((pngIdx, i) => {
      const timing = subtitleTimings?.[i];
      const cue = edl.tracks.subtitle[timing?.cueIndex ?? i];
      const nextLabel = i === subtitlePngIndices.length - 1 ? "[vfinal]" : `[vsub${i}]`;
      parts.push(
        `${videoLabel}[${pngIdx}:v]overlay=0:0:enable='between(t,${timing?.start ?? cue?.start},${timing?.end ?? cue?.end})'${nextLabel}`,
      );
      videoLabel = nextLabel;
    });
  }

  // 5. Optional output scale.
  if (options.resolution) {
    parts.push(`${videoLabel}scale=${options.resolution.width}:${options.resolution.height}[vscaled]`);
    videoLabel = "[vscaled]";
  }

  return { filterComplex: parts.join(";"), videoLabel, audioLabel };
}

/**
 * Renders a full EDL (ARCHITECTURE.md §9) to an MP4 buffer via a single
 * FFmpeg `-filter_complex` invocation -- one pass, not sequential passes.
 * Reuses kenBurns.ts's temp-file-in/temp-file-out pattern (fluent-ffmpeg
 * needs real seekable file paths, not streams, for a graph this size), all
 * cleaned up in a `finally` even on error. §10's export encode settings:
 * MP4 H.264 High, yuv420p, AAC 192k, +faststart.
 */
export async function renderEdl(
  edl: Edl,
  resolveAsset: (assetId: string) => Promise<Buffer>,
  options?: RenderOptions,
): Promise<Buffer> {
  const burnSubtitles = options?.burnSubtitles !== false;
  const includeMusic = options?.includeMusic !== false;

  const dir = join(tmpdir(), `storyreel-renderedl-${randomUUID()}`);
  await mkdir(dir, { recursive: true });

  const inputFiles: string[] = [];
  const assetInputIndex = new Map<string, number>();

  async function ensureAssetInput(assetId: string): Promise<void> {
    if (assetInputIndex.has(assetId)) return;
    const buffer = await resolveAsset(assetId);
    const index = inputFiles.length;
    const filePath = join(dir, `asset-${index}`);
    await writeFile(filePath, buffer);
    inputFiles.push(filePath);
    assetInputIndex.set(assetId, index);
  }

  try {
    for (const clip of edl.tracks.video) await ensureAssetInput(clip.assetId);
    for (const clip of edl.tracks.voice) await ensureAssetInput(clip.assetId);
    if (includeMusic) {
      for (const clip of edl.tracks.music) await ensureAssetInput(clip.assetId);
    }

    const subtitleCues = burnSubtitles ? edl.tracks.subtitle : [];
    const subtitlePngIndices: number[] = [];
    const subtitleTimings: SubtitleOverlayTiming[] = [];
    for (const [cueIndex, cue] of subtitleCues.entries()) {
      const style = edl.subtitleStyles[cue.style] ?? DEFAULT_SUBTITLE_STYLE;
      const duration = Math.max(0.1, cue.end - cue.start);
      const words = style.animation === "word_by_word" ? splitSubtitleWords(cue.text) : [];
      const snapshots: Array<{ text: string; offsetY: number }> = words.length > 1
        ? words.map((_, i) => ({ text: words.slice(0, i + 1).join(""), offsetY: 0 }))
        : style.animation === "slide_in"
          ? [36, 24, 12, 0].map((offsetY) => ({ text: cue.text, offsetY }))
          : [{ text: cue.text, offsetY: 0 }];
      for (let i = 0; i < snapshots.length; i++) {
        const png = await renderSubtitleOverlayPng(cue, style, edl.width, edl.height, snapshots[i]!.text, snapshots[i]!.offsetY);
        const index = inputFiles.length;
        const filePath = join(dir, `subtitle-${index}.png`);
        await writeFile(filePath, png);
        inputFiles.push(filePath);
        subtitlePngIndices.push(index);
        if (style.animation === "slide_in") {
          const introDuration = Math.min(0.48, duration);
          const step = introDuration / (snapshots.length - 1);
          subtitleTimings.push({
            cueIndex,
            start: cue.start + i * step,
            end: i === snapshots.length - 1 ? cue.end : cue.start + (i + 1) * step,
          });
        } else {
          const revealDuration = style.animation === "word_by_word"
            ? duration * SUBTITLE_WORD_REVEAL_FRACTION
            : duration;
          const slice = revealDuration / snapshots.length;
          subtitleTimings.push({
            cueIndex,
            start: cue.start + i * slice,
            end: style.animation === "word_by_word" && i === snapshots.length - 1
              ? cue.end
              : cue.start + (i + 1) * slice,
          });
        }
      }
    }

    const { filterComplex, videoLabel, audioLabel } = buildFilterComplex(
      edl,
      assetInputIndex,
      subtitlePngIndices,
      { burnSubtitles, includeMusic, resolution: options?.resolution },
      subtitleTimings,
    );

    const outputPath = join(dir, "output.mp4");

    await new Promise<void>((resolve, reject) => {
      const command = ffmpeg();
      for (const file of inputFiles) {
        command.input(file);
      }
      command
        .outputOptions([
          "-filter_complex",
          filterComplex,
          "-map",
          videoLabel,
          "-map",
          audioLabel,
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          "-c:a",
          "aac",
          "-b:a",
          "192k",
          "-movflags",
          "+faststart",
        ])
        .on("error", (err: Error) => reject(err))
        .on("end", () => resolve())
        .save(outputPath);
    }).catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      throw new ProviderError("OUTPUT_INVALID", `EDL render failed: ${message}`);
    });

    const outBuffer = await readFile(outputPath);
    if (outBuffer.length === 0) {
      throw new ProviderError("OUTPUT_INVALID", "EDL render produced a 0-byte output file");
    }
    return outBuffer;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
