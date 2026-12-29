/**
 * Shared pure helpers for noise-area transform tracks, display labels, and swatch formatting.
 *
 * Centralizes track default values, exact rational-beat event merging/clipping,
 * canonical `#index` area labels, and uppercase `#RRGGBB` swatch resolution so
 * timeline editors, inspectors, curve generators, and scripts share one rule set.
 */
import { createChartObjectId } from "../identity.ts";
import {
  beatCopy,
  beatValue,
  compareBeats,
  isDenseBeat,
  normalizeBeat,
  type Beat,
} from "../timing/beat.ts";
import { bezier, easing } from "../../../utils/easing.ts";
import {
  isBlockAreaInverted,
  isUnitSizeNoiseArea,
  type BlockArea,
  type BlockAreaEvent,
  type BlockAreaEventTrackName,
} from "./blockArea.ts";
import { blockAreaColor } from "./blockAreaColor.ts";
import { DEFAULT_NOISE_PREVIEW_COLOR_HEX, DEFAULT_NOISE_SIZE } from "./blockAreaFactory.ts";
import { resolveReadyFlashSeconds } from "./readyFlash.ts";

export { isBlockAreaInverted, isUnitSizeNoiseArea, resolveReadyFlashSeconds };

/** How incoming transform events combine with an existing noise-area track. */
export type BlockAreaTrackMergeMode = "append" | "replaceRange" | "replaceTrack";

/** Options accepted by {@link mergeBlockAreaTrackEvents}. */
export interface MergeBlockAreaTrackOptions {
  /** Merge strategy (`append`, `replaceRange`, or `replaceTrack`). */
  readonly mode: BlockAreaTrackMergeMode;
  /** Optional explicit `[start, end]` range clipped when `mode === "replaceRange"`. */
  readonly range?: readonly [Beat, Beat];
}

/** Options accepted by {@link formatNoiseAreaLabel}. */
export interface FormatNoiseAreaLabelOptions {
  /** Localized fallback word used when `area.Name` is empty (e.g. `"Noise"` / `"噪域"`). */
  readonly fallbackName?: string;
  /** Prefix with `#${index}` even when `area.Name` is present; defaults to `true`. */
  readonly includeIndex?: boolean;
}

/** Stable chronological comparator ordering events by `startTime`, then `endTime`. */
function compareEventsByBeat(left: BlockAreaEvent, right: BlockAreaEvent): number {
  const startOrder = compareBeats(left.startTime, right.startTime);
  return startOrder !== 0 ? startOrder : compareBeats(left.endTime, right.endTime);
}

/** Clone one event while normalizing its `startTime`/`endTime` beat tuples. */
function cloneBlockAreaEvent(event: BlockAreaEvent): BlockAreaEvent {
  const cloned = structuredClone(event);
  if (isDenseBeat(event.startTime)) {
    cloned.startTime = normalizeBeat(event.startTime);
  }
  if (isDenseBeat(event.endTime)) {
    cloned.endTime = normalizeBeat(event.endTime);
  }
  return cloned;
}

/** Evaluate a numeric event's value at `cutBeat` inside `[event.startTime, event.endTime]`. */
function evaluateEventAtBeat(
  event: BlockAreaEvent,
  cutBeat: Beat,
): { readonly value: number; readonly ratio: number } | null {
  if (typeof event.start !== "number" || typeof event.end !== "number") {
    return null;
  }
  if (!Number.isFinite(event.start) || !Number.isFinite(event.end)) {
    return null;
  }
  const startValue = beatValue(event.startTime);
  const endValue = beatValue(event.endTime);
  const span = endValue - startValue;
  if (!(span > 0)) {
    return { value: event.start, ratio: 0 };
  }
  const ratio = Math.max(0, Math.min(1, (beatValue(cutBeat) - startValue) / span));
  if (event.inst === true || Number(event.inst) === 1 || event.start === event.end) {
    return { value: event.start, ratio };
  }
  const isBezier = Boolean(event.bezier);
  let eased: number;
  if (isBezier && Array.isArray(event.bezierPoints) && event.bezierPoints.length >= 4) {
    eased = bezier(ratio, event.bezierPoints);
  } else {
    const easingType =
      typeof event.easingType === "number" && Number.isFinite(event.easingType)
        ? event.easingType
        : 1;
    const left =
      typeof event.easingLeft === "number" && Number.isFinite(event.easingLeft)
        ? event.easingLeft
        : 0;
    const right =
      typeof event.easingRight === "number" && Number.isFinite(event.easingRight)
        ? event.easingRight
        : 1;
    eased = easing(ratio, easingType, left, right);
  }
  const value = event.start + (event.end - event.start) * eased;
  return { value: Number.isFinite(value) ? value : event.start, ratio };
}

/** Create the clipped left or right residual of an existing event crossing a clip boundary. */
function clipResidualEvent(
  event: BlockAreaEvent,
  side: "left" | "right",
  cutBeat: Beat,
  reassignId: boolean,
): BlockAreaEvent {
  const residual = cloneBlockAreaEvent(event);
  if (reassignId) {
    residual.id = createChartObjectId();
  }
  const evaluated = evaluateEventAtBeat(event, cutBeat);
  const easingLeft =
    typeof event.easingLeft === "number" && Number.isFinite(event.easingLeft)
      ? event.easingLeft
      : 0;
  const easingRight =
    typeof event.easingRight === "number" && Number.isFinite(event.easingRight)
      ? event.easingRight
      : 1;
  const canSubrangeEasing =
    !event.bezier &&
    typeof event.easingType === "number" &&
    Number.isFinite(event.easingType) &&
    event.easingType !== 1 &&
    evaluated !== null;

  if (side === "left") {
    residual.endTime = beatCopy(cutBeat);
    if (evaluated !== null) {
      residual.end = evaluated.value;
      if (canSubrangeEasing) {
        residual.easingRight = easingLeft + (easingRight - easingLeft) * evaluated.ratio;
      }
    }
  } else {
    residual.startTime = beatCopy(cutBeat);
    if (evaluated !== null) {
      residual.start = evaluated.value;
      if (canSubrangeEasing) {
        residual.easingLeft = easingLeft + (easingRight - easingLeft) * evaluated.ratio;
      }
    }
  }
  return residual;
}

/**
 * Default endpoint value for a newly inserted noise transform event at `beat`.
 *
 * Uses the latest existing event whose `startTime <= beat` when present;
 * otherwise falls back to `DEFAULT_NOISE_SIZE` (`300`) for unit-size boxes or
 * `1` for native boxes on scale tracks, and `0` on move/rotate tracks.
 */
export function defaultNoiseTrackValue(
  area: BlockArea,
  track: BlockAreaEventTrackName,
  beat: Beat,
): number {
  const events = Array.isArray(area[track]) ? area[track] : [];
  let bestStart: Beat | null = null;
  let bestValue: number | null = null;
  for (const candidate of events) {
    if (!candidate || !isDenseBeat(candidate.startTime)) {
      continue;
    }
    if (compareBeats(candidate.startTime, beat) > 0) {
      continue;
    }
    if (bestStart === null || compareBeats(candidate.startTime, bestStart) >= 0) {
      const evaluated = evaluateEventAtBeat(candidate, beat);
      if (evaluated !== null) {
        bestStart = candidate.startTime;
        bestValue = evaluated.value;
      }
    }
  }
  if (bestValue !== null) {
    return bestValue;
  }
  if (track === "scaleXEvents" || track === "scaleYEvents") {
    return isUnitSizeNoiseArea(area) ? DEFAULT_NOISE_SIZE : 1;
  }
  return 0;
}

/**
 * Merge incoming events into an existing block-area transform track using exact
 * BigInt rational beat comparisons.
 *
 * - `replaceTrack`: returns cloned `incoming` sorted chronologically.
 * - `append`: keeps all `existing` events and appends cloned `incoming`, sorted.
 * - `replaceRange`: clips `existing` events against `[rangeStart, rangeEnd]`
 *   (derived from `options.range` or the span of `incoming`), splitting or
 *   trimming boundary-crossing events rather than deleting them wholesale, then
 *   merges cloned `incoming` sorted by `(startTime, endTime)`.
 */
export function mergeBlockAreaTrackEvents(
  existing: readonly BlockAreaEvent[],
  incoming: readonly BlockAreaEvent[],
  options: MergeBlockAreaTrackOptions,
): BlockAreaEvent[] {
  const clonedIncoming = incoming.map(cloneBlockAreaEvent);
  if (options.mode === "replaceTrack") {
    return clonedIncoming.sort(compareEventsByBeat);
  }
  if (options.mode === "append") {
    return [...existing.map(cloneBlockAreaEvent), ...clonedIncoming].sort(compareEventsByBeat);
  }

  let clipStart: Beat | null = null;
  let clipEnd: Beat | null = null;
  if (options.range) {
    clipStart = normalizeBeat(options.range[0]);
    clipEnd = normalizeBeat(options.range[1]);
  } else if (clonedIncoming.length > 0) {
    clipStart = beatCopy(clonedIncoming[0].startTime);
    clipEnd = beatCopy(clonedIncoming[0].endTime);
    for (let index = 1; index < clonedIncoming.length; index += 1) {
      const event = clonedIncoming[index];
      if (compareBeats(event.startTime, clipStart) < 0) {
        clipStart = beatCopy(event.startTime);
      }
      if (compareBeats(event.endTime, clipEnd) > 0) {
        clipEnd = beatCopy(event.endTime);
      }
    }
  }

  if (!clipStart || !clipEnd) {
    return existing.map(cloneBlockAreaEvent).sort(compareEventsByBeat);
  }
  if (compareBeats(clipEnd, clipStart) < 0) {
    const swap = clipStart;
    clipStart = clipEnd;
    clipEnd = swap;
  }

  const kept: BlockAreaEvent[] = [];
  const emptyClip = compareBeats(clipStart, clipEnd) === 0;
  for (const event of existing) {
    if (!event || !isDenseBeat(event.startTime) || !isDenseBeat(event.endTime)) {
      continue;
    }
    const start = normalizeBeat(event.startTime);
    const end = normalizeBeat(event.endTime);
    if (emptyClip) {
      // A zero-width clip only removes zero-width events at the exact same beat.
      if (compareBeats(start, clipStart) === 0 && compareBeats(end, clipEnd) === 0) {
        continue;
      }
      kept.push(cloneBlockAreaEvent(event));
      continue;
    }
    if (compareBeats(end, clipStart) <= 0 || compareBeats(start, clipEnd) >= 0) {
      kept.push(cloneBlockAreaEvent(event));
      continue;
    }
    const startsBefore = compareBeats(start, clipStart) < 0;
    const endsAfter = compareBeats(end, clipEnd) > 0;
    if (startsBefore && endsAfter) {
      kept.push(clipResidualEvent(event, "left", clipStart, false));
      kept.push(clipResidualEvent(event, "right", clipEnd, true));
    } else if (startsBefore) {
      kept.push(clipResidualEvent(event, "left", clipStart, false));
    } else if (endsAfter) {
      kept.push(clipResidualEvent(event, "right", clipEnd, false));
    }
  }

  return [...kept, ...clonedIncoming].sort(compareEventsByBeat);
}

/**
 * Format a noise area's canonical display label using 0-based `#index` numbering.
 *
 * Prevents mixed 0-based/1-based labels such as `#0 噪域 1`:
 * - Named (`Name: "Intro"`, index `0`): `"#0 Intro"` (or `"Intro"` when `includeIndex: false`)
 * - Unnamed (index `0`, `fallbackName: "噪域"`): `"#0 噪域"` (or `"噪域"` when `includeIndex: false`)
 * - Unnamed without `fallbackName`: `"#0"`
 */
export function formatNoiseAreaLabel(
  area: Pick<BlockArea, "Name"> | null | undefined,
  index: number,
  options?: FormatNoiseAreaLabelOptions,
): string {
  const safeIndex = Number.isInteger(index) && index >= 0 ? index : 0;
  const tag = `#${safeIndex}`;
  const trimmedName = typeof area?.Name === "string" ? area.Name.trim() : "";
  const includeIndex = options?.includeIndex !== false;
  if (trimmedName) {
    return includeIndex ? `${tag} ${trimmedName}` : trimmedName;
  }
  const fallback = typeof options?.fallbackName === "string" ? options.fallbackName.trim() : "";
  if (!fallback) {
    return tag;
  }
  return includeIndex ? `${tag} ${fallback}` : fallback;
}

/**
 * Format an authored noise-area colour as uppercase `#RRGGBB`.
 *
 * Falls back to `DEFAULT_NOISE_PREVIEW_COLOR_HEX` (`#FF5454`) when missing or malformed.
 */
export function noiseAreaSwatchHex(
  color: unknown,
  fallback = DEFAULT_NOISE_PREVIEW_COLOR_HEX,
): string {
  const parsed = blockAreaColor(color);
  if (!parsed) {
    return fallback.toUpperCase();
  }
  const toHex = (channel: number): string =>
    Math.max(0, Math.min(255, Math.round(channel * 255)))
      .toString(16)
      .padStart(2, "0")
      .toUpperCase();
  return `#${toHex(parsed[0])}${toHex(parsed[1])}${toHex(parsed[2])}`;
}
