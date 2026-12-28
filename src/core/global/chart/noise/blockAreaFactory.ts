/**
 * Pure factories and interval helpers for native noise-area (`blockAreaList`) objects.
 *
 * All functions stay host-independent, avoid importing `chart.ts`, and preserve
 * unknown extension fields so editor workflows can create, duplicate, repeat,
 * and normalize areas without losing future or user-authored metadata.
 */
import { createChartObjectId, type ChartObjectId } from "../identity.ts";
import {
  addBeatFraction,
  addBeats,
  beatCopy,
  beatFromParts,
  compareBeats,
  isDenseBeat,
  minBeat,
  multiplyBeats,
  normalizeBeat,
  toBeat,
  type Beat,
} from "../timing/beat.ts";
import {
  BLOCK_AREA_EVENT_TRACKS,
  type BlockArea,
  type BlockAreaEvent,
  type BlockAreaInterval,
  type BlockAreaPoint,
} from "./blockArea.ts";

/** Default width and height (in RPE pixels) for a newly created noise area. */
export const DEFAULT_NOISE_SIZE = 300;

/** Default preview tint hex used when a noise area omits an explicit colour. */
export const DEFAULT_NOISE_PREVIEW_COLOR_HEX = "#FF5454";

/** Default lead-in ready flash duration in seconds. */
export const DEFAULT_NOISE_READY_FLASH = 0.5;

const ZERO_BEAT: Beat = [0, 0, 1];
const DEFAULT_DISAPPEAR_BEAT: Beat = [1_000_000, 0, 1];
const MAX_REPEAT_COUNT = 10_000;

/** Options accepted by {@link createDefaultBlockArea}. */
export interface CreateDefaultBlockAreaOptions {
  readonly id?: ChartObjectId;
  readonly name?: string;
  readonly color?: unknown;
  readonly width?: number;
  readonly height?: number;
  readonly centerX?: number;
  readonly centerY?: number;
  readonly bottomLeft?: BlockAreaPoint;
  readonly topRight?: BlockAreaPoint;
  readonly appearTime?: number | readonly number[];
  readonly disappearTime?: number | readonly number[];
  readonly activeIntervals?: readonly BlockAreaInterval[];
  readonly isInvert?: boolean;
}

/** Options accepted by {@link repeatActiveIntervals}. */
export interface RepeatActiveIntervalsOptions {
  /** Include the unshifted base interval at offset `0`; defaults to `true`. */
  readonly includeBase?: boolean;
  /** Optional upper beat bound; later intervals are skipped and overlapping ends clamped. */
  readonly maxEndBeat?: number | readonly number[];
}

/** Options accepted by {@link normalizeBlockAreaIntervals}. */
export interface NormalizeBlockAreaIntervalsOptions {
  /** Merge strictly overlapping intervals (`next.start < prev.end`); defaults to `false`. */
  readonly mergeOverlaps?: boolean;
  /** Deduplicate identical `(startTime, endTime)` pairs when not merging; defaults to `false`. */
  readonly deduplicate?: boolean;
  /** Retain zero-length intervals (`endTime === startTime`); defaults to `false`. */
  readonly allowEmpty?: boolean;
  /** Sort intervals by `(startTime, endTime)` ascending; defaults to `true`. */
  readonly sort?: boolean;
}

/** True when `value` is a non-null, non-array object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** True when `value` is a point object with finite `x` and `y` coordinates. */
function isValidPoint(value: unknown): value is BlockAreaPoint {
  return (
    isRecord(value) &&
    typeof value.x === "number" &&
    Number.isFinite(value.x) &&
    typeof value.y === "number" &&
    Number.isFinite(value.y)
  );
}

/** True when `value` is a valid `readyFlash` flag or non-negative finite duration. */
function isValidReadyFlash(value: unknown): value is number | boolean {
  return (
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value) && value >= 0)
  );
}

/** Resolve a numeric or beat-tuple input into a canonical reduced `Beat`. */
function parseBeatInput(value: number | readonly number[], label: string): Beat {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`Invalid ${label}: expected a finite number.`);
    }
    return toBeat(value);
  }
  if (!isDenseBeat(value)) {
    throw new Error(`Invalid ${label}: expected a valid beat tuple.`);
  }
  return toBeat(value);
}

/** Create one constant linear event carrying a fresh object identity and beat copies. */
function createConstantEvent(startTime: Beat, endTime: Beat, value: number): BlockAreaEvent {
  return {
    id: createChartObjectId(),
    startTime: beatCopy(startTime),
    endTime: beatCopy(endTime),
    start: value,
    end: value,
    easingType: 1,
    easingLeft: 0,
    easingRight: 1,
    bezier: 0,
    bezierPoints: [0, 0, 1, 1],
    linkgroup: 0,
  };
}

/** Deep-clone one active interval with fresh beat tuples. */
function cloneInterval(interval: BlockAreaInterval): BlockAreaInterval {
  const cloned = structuredClone(interval);
  if (isDenseBeat(interval.startTime)) {
    cloned.startTime = beatCopy(interval.startTime);
  }
  if (isDenseBeat(interval.endTime)) {
    cloned.endTime = beatCopy(interval.endTime);
  }
  return cloned;
}

/** Canonical string key for an already-normalized `(startTime, endTime)` pair. */
function intervalKey(interval: BlockAreaInterval): string {
  const s = interval.startTime;
  const e = interval.endTime;
  return `${s[0]}:${s[1]}/${s[2]}|${e[0]}:${e[1]}/${e[2]}`;
}

/** Stable comparator ordering intervals by `startTime`, then `endTime`. */
function compareIntervals(left: BlockAreaInterval, right: BlockAreaInterval): number {
  const startOrder = compareBeats(left.startTime, right.startTime);
  return startOrder !== 0 ? startOrder : compareBeats(left.endTime, right.endTime);
}

/**
 * Build a default native noise area centred on the chart origin.
 *
 * When both valid `bottomLeft` and `topRight` points are supplied they are
 * cloned verbatim; otherwise a rectangle of `width × height` (defaulting to
 * {@link DEFAULT_NOISE_SIZE}) is centred on `(0, 0)`. All five event tracks
 * receive one constant linear event spanning `[appearTime, min(appearTime + 1, disappearTime)]`,
 * each with its own unique {@link ChartObjectId}.
 */
export function createDefaultBlockArea(options?: CreateDefaultBlockAreaOptions): BlockArea {
  let bottomLeft: BlockAreaPoint;
  let topRight: BlockAreaPoint;
  if (isValidPoint(options?.bottomLeft) && isValidPoint(options?.topRight)) {
    bottomLeft = { x: options.bottomLeft.x, y: options.bottomLeft.y };
    topRight = { x: options.topRight.x, y: options.topRight.y };
  } else {
    const width =
      typeof options?.width === "number" && Number.isFinite(options.width)
        ? options.width
        : DEFAULT_NOISE_SIZE;
    const height =
      typeof options?.height === "number" && Number.isFinite(options.height)
        ? options.height
        : DEFAULT_NOISE_SIZE;
    const halfWidth = width / 2;
    const halfHeight = height / 2;
    bottomLeft = { x: -halfWidth, y: -halfHeight };
    topRight = { x: halfWidth, y: halfHeight };
  }

  const rawAppear =
    options?.appearTime !== undefined
      ? parseBeatInput(options.appearTime, "appearTime")
      : beatCopy(ZERO_BEAT);
  const appearTime = compareBeats(rawAppear, ZERO_BEAT) < 0 ? beatCopy(ZERO_BEAT) : rawAppear;

  const rawDisappear =
    options?.disappearTime !== undefined
      ? parseBeatInput(options.disappearTime, "disappearTime")
      : beatCopy(DEFAULT_DISAPPEAR_BEAT);
  const disappearTime =
    compareBeats(rawDisappear, appearTime) < 0 ? beatCopy(appearTime) : rawDisappear;

  const eventEndTime = minBeat(addBeatFraction(appearTime, 1, 1), disappearTime);

  const moveX =
    typeof options?.centerX === "number" && Number.isFinite(options.centerX)
      ? options.centerX
      : (bottomLeft.x + topRight.x) / 2;
  const moveY =
    typeof options?.centerY === "number" && Number.isFinite(options.centerY)
      ? options.centerY
      : (bottomLeft.y + topRight.y) / 2;

  const activeIntervals = options?.activeIntervals
    ? options.activeIntervals.map(cloneInterval)
    : [];

  const area: BlockArea = {
    id: options?.id ?? createChartObjectId(),
    Name: options?.name ?? "",
    bottomLeft,
    topRight,
    appearTime,
    disappearTime,
    activeIntervals,
    isInvert: Boolean(options?.isInvert),
    moveXEvents: [createConstantEvent(appearTime, eventEndTime, moveX)],
    moveYEvents: [createConstantEvent(appearTime, eventEndTime, moveY)],
    rotateEvents: [createConstantEvent(appearTime, eventEndTime, 0)],
    scaleXEvents: [createConstantEvent(appearTime, eventEndTime, 1)],
    scaleYEvents: [createConstantEvent(appearTime, eventEndTime, 1)],
  };

  if (options?.color !== undefined) {
    area.color = structuredClone(options.color);
  }

  return area;
}

/**
 * Deep-clone a noise area and assign fresh IDs to the area and every transform event.
 *
 * Unknown top-level properties, event extensions (`anchor`, `transform*`),
 * `color`, `isInvert`, and `activeIntervals` are preserved without shared
 * references.
 */
export function duplicateBlockArea(area: BlockArea, id?: ChartObjectId): BlockArea {
  const cloned = structuredClone(area);
  cloned.id = id ?? createChartObjectId();
  for (const trackName of BLOCK_AREA_EVENT_TRACKS) {
    const track = cloned[trackName];
    if (!Array.isArray(track)) {
      continue;
    }
    for (const event of track) {
      if (isRecord(event)) {
        event.id = createChartObjectId();
      }
    }
  }
  return cloned;
}

/**
 * Repeat a base active interval at exact rational beat steps.
 *
 * By default (`includeBase: true`), emits offsets `0 .. count - 1`. When
 * `includeBase` is `false`, emits offsets `1 .. count` for appending after an
 * existing interval. Intervals with negative endpoints are skipped, and
 * duplicate or overlapping intervals are never merged.
 */
export function repeatActiveIntervals(
  base: BlockAreaInterval,
  count: number,
  stepBeats: number | readonly number[],
  options?: RepeatActiveIntervalsOptions,
): BlockAreaInterval[] {
  if (
    !isRecord(base) ||
    !isDenseBeat(base.startTime) ||
    !isDenseBeat(base.endTime) ||
    compareBeats(base.endTime, base.startTime) < 0
  ) {
    throw new Error("Invalid base interval: startTime and endTime must be ordered beat tuples.");
  }
  if (!Number.isSafeInteger(count) || count < 0 || count > MAX_REPEAT_COUNT) {
    throw new Error(
      `Invalid repeat count: expected a safe integer between 0 and ${MAX_REPEAT_COUNT}.`,
    );
  }
  if (count === 0) {
    return [];
  }

  const step = parseBeatInput(stepBeats, "stepBeats");
  const maxBeatLimit =
    options?.maxEndBeat !== undefined
      ? parseBeatInput(options.maxEndBeat, "maxEndBeat")
      : undefined;
  const includeBase = options?.includeBase !== false;
  const startIndex = includeBase ? 0 : 1;
  const endIndex = includeBase ? count : count + 1;
  const baseIsEmpty = compareBeats(base.endTime, base.startTime) === 0;

  const result: BlockAreaInterval[] = [];
  for (let k = startIndex; k < endIndex; k += 1) {
    const offset = multiplyBeats(step, beatFromParts(k, 0, 1));
    const startTime = addBeats(base.startTime, offset);
    let endTime = addBeats(base.endTime, offset);

    if (compareBeats(startTime, ZERO_BEAT) < 0 || compareBeats(endTime, ZERO_BEAT) < 0) {
      continue;
    }
    if (maxBeatLimit !== undefined) {
      if (compareBeats(startTime, maxBeatLimit) >= 0) {
        continue;
      }
      if (compareBeats(endTime, maxBeatLimit) > 0) {
        endTime = beatCopy(maxBeatLimit);
        if (!baseIsEmpty && compareBeats(endTime, startTime) <= 0) {
          continue;
        }
      }
    }

    const cloned = structuredClone(base);
    cloned.startTime = startTime;
    cloned.endTime = endTime;
    result.push(cloned);
  }

  return result;
}

/**
 * Filter, clone, canonicalize, and optionally deduplicate or merge active intervals.
 *
 * Invalid, negative, inverted, and (unless `allowEmpty` is `true`) zero-length
 * intervals are dropped. Valid `readyFlash` values (`boolean` or finite
 * non-negative number) and all extra fields are preserved on deep clones.
 * By default, editable duplicate and overlapping intervals are retained.
 */
export function normalizeBlockAreaIntervals(
  intervals: readonly BlockAreaInterval[],
  options?: NormalizeBlockAreaIntervalsOptions,
): BlockAreaInterval[] {
  const allowEmpty = options?.allowEmpty === true;
  const mergeOverlaps = options?.mergeOverlaps === true;
  const deduplicate = !mergeOverlaps && options?.deduplicate === true;
  const shouldSort = mergeOverlaps || options?.sort !== false;

  const normalized: BlockAreaInterval[] = [];
  for (const entry of intervals) {
    if (!isRecord(entry) || !isDenseBeat(entry.startTime) || !isDenseBeat(entry.endTime)) {
      continue;
    }
    const startTime = normalizeBeat(entry.startTime);
    const endTime = normalizeBeat(entry.endTime);
    if (compareBeats(startTime, ZERO_BEAT) < 0 || compareBeats(endTime, ZERO_BEAT) < 0) {
      continue;
    }
    const spanOrder = compareBeats(endTime, startTime);
    if (spanOrder < 0 || (spanOrder === 0 && !allowEmpty)) {
      continue;
    }

    const cloned = structuredClone(entry);
    cloned.startTime = startTime;
    cloned.endTime = endTime;
    if (cloned.readyFlash !== undefined && !isValidReadyFlash(cloned.readyFlash)) {
      delete cloned.readyFlash;
    }
    normalized.push(cloned);
  }

  if (shouldSort) {
    normalized.sort(compareIntervals);
  }

  if (mergeOverlaps) {
    const merged: BlockAreaInterval[] = [];
    for (const current of normalized) {
      const previous = merged.at(-1);
      if (previous && compareBeats(current.startTime, previous.endTime) < 0) {
        if (compareBeats(current.endTime, previous.endTime) > 0) {
          previous.endTime = beatCopy(current.endTime);
        }
        if (
          compareBeats(current.startTime, previous.startTime) === 0 &&
          typeof previous.readyFlash === "number" &&
          typeof current.readyFlash === "number"
        ) {
          previous.readyFlash = Math.max(previous.readyFlash, current.readyFlash);
        }
        continue;
      }
      merged.push(current);
    }
    return merged;
  }

  if (deduplicate) {
    const seen = new Set<string>();
    const unique: BlockAreaInterval[] = [];
    for (const current of normalized) {
      const key = intervalKey(current);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      unique.push(current);
    }
    return unique;
  }

  return normalized;
}
