/**
 * ARCHITECTURE.md §6.3 "Fit strategy (FIT_CHECK job), in order":
 *   1. Rate up: re-synthesise at +10%, then +20% (never above +25%).
 *   2. Shorten: call the VO-Fitter agent, max 2 calls.
 *   3. Extend scene: if still too long and ALLOW_SCENE_EXTEND=true, extend
 *      the scene to fit.
 *   4. If VO is much shorter than the clip, keep the clip length (silence
 *      is fine) -- do not stretch speech.
 *
 * `decideFitAction` is the pure decision function: given the current state
 * of a FIT_CHECK loop, it returns the single next action to take. The
 * actual TTS/LLM calls, measurement and looping live in the caller
 * (Task 4's processor); this module only decides what to do next.
 */

export type FitAction =
  | { kind: "accept" }
  | { kind: "rate_up"; ratePercent: number }
  | { kind: "shorten"; attempt: 1 | 2 }
  | { kind: "extend_scene" }
  | { kind: "accept_short" };

export interface DecideFitActionInput {
  /** Measured VO duration in seconds, at the current rate/text. */
  measuredSec: number;
  /** `scene.duration_sec - VO_PADDING`, the budget the VO must end by. */
  targetMaxSec: number;
  /** The rate bump already applied: 0, 10 or 20. */
  ratePercent: number;
  /** How many VO-Fitter shorten calls have already been made (0, 1 or 2). */
  shortenAttempts: number;
  /** Config: whether scene extension is permitted as a last resort. */
  allowSceneExtend: boolean;
}

export function decideFitAction(input: DecideFitActionInput): FitAction {
  const { measuredSec, targetMaxSec, ratePercent, shortenAttempts, allowSceneExtend } = input;

  if (measuredSec <= targetMaxSec) {
    return { kind: "accept" };
  }

  if (ratePercent < 20) {
    return { kind: "rate_up", ratePercent: ratePercent === 0 ? 10 : 20 };
  }

  if (shortenAttempts < 2) {
    return { kind: "shorten", attempt: (shortenAttempts + 1) as 1 | 2 };
  }

  if (allowSceneExtend) {
    return { kind: "extend_scene" };
  }

  return { kind: "accept_short" };
}
