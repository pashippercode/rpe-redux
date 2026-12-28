/**
 * Atomic, single-undo editing helpers for `BlockArea.activeIntervals`.
 *
 * Shared by `blockAreaEdits.ts` so interval add, duplicate, repeat, update,
 * and removal remain modular, preserve `readyFlash` and unknown extension
 * fields, and keep duplicate or overlapping intervals editable.
 */
import { isChartObjectId, type ChartObjectId } from "../../global/chart/identity.ts";
import type { BlockArea, BlockAreaInterval } from "../../global/chart/noise/blockArea.ts";
import {
  DEFAULT_NOISE_READY_FLASH,
  repeatActiveIntervals,
} from "../../global/chart/noise/blockAreaFactory.ts";
import { normalizeReadyFlashSeconds } from "../../global/chart/noise/readyFlash.ts";
import {
  addBeats,
  beatCopy,
  compareBeats,
  fromNumber,
  isDenseBeat,
  maxBeat,
  normalizeBeat,
  subtractBeats,
  toBeat,
  type Beat,
} from "../../global/chart/timing/beat.ts";
import { isRecord } from "../../utils/guards.ts";
import type { EditorSession } from "../session/session.ts";
import { resolveBlockAreaIndex } from "./blockAreaSelection.ts";

const ZERO_BEAT: Beat = [0, 0, 1];
const ONE_BEAT: Beat = [1, 0, 1];
const DEFAULT_INTERVAL_LENGTH: Beat = [4, 0, 1];
const MAX_REPEAT_COUNT = 1000;

/** Identifier or array index resolving one item inside `chart.blockAreaList`. */
export type BlockAreaTarget = string | number;

/** Result returned by every atomic noise-area edit helper. */
export interface BlockAreaMutationResult {
  readonly ok: boolean;
  readonly index: number;
  readonly id: string | null;
  readonly area: BlockArea | null;
  readonly addedCount?: number;
  readonly error?: string;
}

/** Options accepted by single-step label-carrying block-area edits. */
export interface BlockAreaEditLabelOptions {
  readonly label?: string;
}

/** Editable fields patched on one active interval by {@link updateActiveInterval}. */
export interface ActiveIntervalPatch {
  readonly startTime?: Beat;
  readonly endTime?: Beat;
  readonly readyFlash?: number | boolean | undefined;
}

/** Parameters for {@link repeatActiveInterval}. */
export interface RepeatActiveIntervalInput {
  readonly intervalIndex?: number;
  readonly base?: BlockAreaInterval;
  readonly count: number;
  readonly stepBeats: number | Beat;
  readonly includeBase?: boolean;
  readonly label?: string;
}

/** Options accepted by {@link addActiveInterval}. */
export interface AddActiveIntervalOptions extends BlockAreaEditLabelOptions {
  readonly currentBeat?: number | Beat;
}

/** Options accepted by {@link duplicateActiveInterval}. */
export interface DuplicateActiveIntervalOptions extends BlockAreaEditLabelOptions {
  readonly offsetBeats?: number | Beat;
}

/** Resolved location of one block area inside `session.chart.blockAreaList`. */
export interface LocatedBlockArea {
  readonly areas: BlockArea[];
  readonly index: number;
  readonly area: BlockArea;
}

/** Build a standardized failure result. */
export function failBlockAreaMutation(
  error: string,
  index = -1,
  id: string | null = null,
): BlockAreaMutationResult {
  return { ok: false, index, id, area: null, error };
}

/** True when `value` is a boolean or a non-negative finite number. */
export function isValidReadyFlash(value: unknown): value is number | boolean {
  return (
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value) && value >= 0)
  );
}

/** Validate and normalize a non-negative dense beat tuple. */
export function parseNonNegativeBeat(value: unknown): Beat | null {
  if (!isDenseBeat(value)) {
    return null;
  }
  const normalized = normalizeBeat(value);
  return compareBeats(normalized, ZERO_BEAT) < 0 ? null : normalized;
}

/** Parse a finite number or dense beat tuple into a canonical `Beat`, or `null`. */
function parseBeatDelta(value: unknown): Beat | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? toBeat(value) : null;
  }
  return isDenseBeat(value) ? toBeat(value) : null;
}

/** Validate and clone one active interval, preserving `readyFlash` and extra fields. */
export function validateAndCloneInterval(
  interval: unknown,
):
  | { readonly ok: true; readonly interval: BlockAreaInterval }
  | { readonly ok: false; readonly error: string } {
  if (!isRecord(interval)) {
    return { ok: false, error: "invalid_interval" };
  }
  const startTime = parseNonNegativeBeat(interval.startTime);
  const endTime = parseNonNegativeBeat(interval.endTime);
  if (!startTime || !endTime) {
    return { ok: false, error: "invalid_beat" };
  }
  if (compareBeats(endTime, startTime) < 0) {
    return { ok: false, error: "invalid_time_range" };
  }
  if (interval.readyFlash !== undefined && !isValidReadyFlash(interval.readyFlash)) {
    return { ok: false, error: "invalid_ready_flash" };
  }
  const cloned = structuredClone(interval) as BlockAreaInterval;
  cloned.startTime = startTime;
  cloned.endTime = endTime;
  if (Object.hasOwn(interval, "readyFlash")) {
    if (interval.readyFlash === undefined) {
      delete cloned.readyFlash;
    } else if (typeof interval.readyFlash === "number") {
      cloned.readyFlash = normalizeReadyFlashSeconds(interval.readyFlash);
    }
  }
  return { ok: true, interval: cloned };
}

/** Collect affected object metadata when the area carries a valid object ID. */
export function areaHistoryMetadata(area: BlockArea): { affectedObjectIds?: ChartObjectId[] } {
  return isChartObjectId(area.id) ? { affectedObjectIds: [area.id] } : {};
}

/** Resolve an existing area target from the current session chart. */
export function locateBlockArea(
  session: EditorSession,
  target: BlockAreaTarget,
): LocatedBlockArea | null {
  const areas = session.chart.blockAreaList;
  if (!Array.isArray(areas)) {
    return null;
  }
  const index = resolveBlockAreaIndex(session.chart, target);
  return index >= 0 && index < areas.length ? { areas, index, area: areas[index] } : null;
}

/** Replace one area in `chart.blockAreaList` and commit it in one undo step. */
export function commitAreaReplacement(
  session: EditorSession,
  located: LocatedBlockArea,
  next: BlockArea,
  label: string,
  addedCount?: number,
): BlockAreaMutationResult {
  const nextAreas = [...located.areas];
  nextAreas[located.index] = next;
  const committed = session.commitChart(
    label,
    { ...session.chart, blockAreaList: nextAreas },
    session.selectionState(),
    areaHistoryMetadata(next),
  );
  if (!committed) {
    return failBlockAreaMutation("commit_rejected", located.index, located.area.id ?? null);
  }
  return {
    ok: true,
    index: located.index,
    id: next.id ?? null,
    area: next,
    ...(addedCount === undefined ? {} : { addedCount }),
  };
}

/** Resolve the fallback start beat for a newly added interval. */
function resolveCurrentBeat(session: EditorSession, options?: AddActiveIntervalOptions): Beat {
  const candidate =
    options?.currentBeat !== undefined
      ? options.currentBeat
      : (session as { readonly beat?: unknown }).beat;
  if (typeof candidate === "number" && Number.isFinite(candidate)) {
    return normalizeBeat(fromNumber(Math.max(0, candidate)));
  }
  if (isDenseBeat(candidate)) {
    const normalized = normalizeBeat(candidate);
    return compareBeats(normalized, ZERO_BEAT) < 0 ? beatCopy(ZERO_BEAT) : normalized;
  }
  return beatCopy(ZERO_BEAT);
}

/**
 * Append an active interval to the targeted noise area in one undo step.
 *
 * Defaults `startTime` to the larger of `appearTime` and the current beat,
 * `endTime` to `startTime + 4` beats, and `readyFlash` to
 * {@link DEFAULT_NOISE_READY_FLASH}. Duplicate and overlapping intervals are
 * retained without merging.
 */
export function addActiveInterval(
  session: EditorSession,
  target: BlockAreaTarget,
  interval?: Partial<BlockAreaInterval>,
  options: AddActiveIntervalOptions = {},
): BlockAreaMutationResult {
  const located = locateBlockArea(session, target);
  if (!located) {
    return failBlockAreaMutation("not_found");
  }
  const areaId = located.area.id ?? null;

  let startTime: Beat;
  if (interval && Object.hasOwn(interval, "startTime") && interval.startTime !== undefined) {
    const parsed = parseNonNegativeBeat(interval.startTime);
    if (!parsed) {
      return failBlockAreaMutation("invalid_beat", located.index, areaId);
    }
    startTime = parsed;
  } else {
    const currentBeat = resolveCurrentBeat(session, options);
    const appear = parseNonNegativeBeat(located.area.appearTime) ?? beatCopy(ZERO_BEAT);
    startTime = maxBeat(appear, currentBeat);
  }

  let endTime: Beat;
  if (interval && Object.hasOwn(interval, "endTime") && interval.endTime !== undefined) {
    const parsed = parseNonNegativeBeat(interval.endTime);
    if (!parsed) {
      return failBlockAreaMutation("invalid_beat", located.index, areaId);
    }
    endTime = parsed;
  } else {
    endTime = addBeats(startTime, DEFAULT_INTERVAL_LENGTH);
  }
  if (compareBeats(endTime, startTime) < 0) {
    return failBlockAreaMutation("invalid_time_range", located.index, areaId);
  }

  const nextInterval: BlockAreaInterval = interval
    ? (structuredClone(interval) as BlockAreaInterval)
    : { startTime: beatCopy(startTime), endTime: beatCopy(endTime) };
  nextInterval.startTime = startTime;
  nextInterval.endTime = endTime;

  if (interval && Object.hasOwn(interval, "readyFlash")) {
    if (interval.readyFlash === undefined) {
      delete nextInterval.readyFlash;
    } else if (!isValidReadyFlash(interval.readyFlash)) {
      return failBlockAreaMutation("invalid_ready_flash", located.index, areaId);
    } else {
      nextInterval.readyFlash =
        typeof interval.readyFlash === "number"
          ? normalizeReadyFlashSeconds(interval.readyFlash)
          : interval.readyFlash;
    }
  } else {
    nextInterval.readyFlash = DEFAULT_NOISE_READY_FLASH;
  }

  const currentIntervals = Array.isArray(located.area.activeIntervals)
    ? located.area.activeIntervals
    : [];
  return commitAreaReplacement(
    session,
    located,
    { ...located.area, activeIntervals: [...currentIntervals, nextInterval] },
    options.label ?? "Add noise interval",
    1,
  );
}

/**
 * Duplicate one active interval right after itself in one undo step.
 *
 * Preserves `readyFlash` and all extra fields. When `options.offsetBeats` is
 * omitted, the duplicate shifts forward by the interval's own duration (or one
 * beat for zero-length intervals).
 */
export function duplicateActiveInterval(
  session: EditorSession,
  target: BlockAreaTarget,
  intervalIndex: number,
  options: DuplicateActiveIntervalOptions = {},
): BlockAreaMutationResult {
  const located = locateBlockArea(session, target);
  if (!located) {
    return failBlockAreaMutation("not_found");
  }
  const areaId = located.area.id ?? null;
  const intervals = located.area.activeIntervals;
  if (
    !Array.isArray(intervals) ||
    !Number.isSafeInteger(intervalIndex) ||
    intervalIndex < 0 ||
    intervalIndex >= intervals.length
  ) {
    return failBlockAreaMutation("invalid_interval_index", located.index, areaId);
  }
  const original = intervals[intervalIndex];
  if (
    !isRecord(original) ||
    !isDenseBeat(original.startTime) ||
    !isDenseBeat(original.endTime) ||
    compareBeats(original.endTime, original.startTime) < 0
  ) {
    return failBlockAreaMutation("invalid_interval", located.index, areaId);
  }

  let offset: Beat;
  if (options.offsetBeats !== undefined) {
    const parsed = parseBeatDelta(options.offsetBeats);
    if (!parsed) {
      return failBlockAreaMutation("invalid_offset_beats", located.index, areaId);
    }
    offset = parsed;
  } else {
    const duration = subtractBeats(original.endTime, original.startTime);
    offset = compareBeats(duration, ZERO_BEAT) > 0 ? duration : beatCopy(ONE_BEAT);
  }

  const nextStart = addBeats(original.startTime, offset);
  const nextEnd = addBeats(original.endTime, offset);
  if (compareBeats(nextStart, ZERO_BEAT) < 0 || compareBeats(nextEnd, ZERO_BEAT) < 0) {
    return failBlockAreaMutation("negative_beat", located.index, areaId);
  }

  const copy = structuredClone(original);
  copy.startTime = nextStart;
  copy.endTime = nextEnd;
  if (
    typeof copy.readyFlash === "number" &&
    Number.isFinite(copy.readyFlash) &&
    copy.readyFlash >= 0
  ) {
    copy.readyFlash = normalizeReadyFlashSeconds(copy.readyFlash);
  }

  const insertAt = intervalIndex + 1;
  return commitAreaReplacement(
    session,
    located,
    {
      ...located.area,
      activeIntervals: [...intervals.slice(0, insertAt), copy, ...intervals.slice(insertAt)],
    },
    options.label ?? "Duplicate noise interval",
    1,
  );
}

/**
 * Repeat an active interval at positive rational beat steps in one undo step.
 *
 * Uses `input.intervalIndex`, then `input.base`, then the last existing
 * interval as the template. Existing duplicates and overlaps are preserved.
 */
export function repeatActiveInterval(
  session: EditorSession,
  target: BlockAreaTarget,
  input: RepeatActiveIntervalInput,
): BlockAreaMutationResult {
  const located = locateBlockArea(session, target);
  if (!located) {
    return failBlockAreaMutation("not_found");
  }
  const areaId = located.area.id ?? null;
  if (!Number.isSafeInteger(input.count) || input.count < 1 || input.count > MAX_REPEAT_COUNT) {
    return failBlockAreaMutation("invalid_repeat_count", located.index, areaId);
  }
  const stepBeat = parseBeatDelta(input.stepBeats);
  if (!stepBeat || compareBeats(stepBeat, ZERO_BEAT) <= 0) {
    return failBlockAreaMutation("invalid_step_beats", located.index, areaId);
  }

  const intervals = Array.isArray(located.area.activeIntervals) ? located.area.activeIntervals : [];
  let base: BlockAreaInterval;
  let includeBase: boolean;
  let insertAt: number;
  if (input.intervalIndex !== undefined) {
    if (
      !Number.isSafeInteger(input.intervalIndex) ||
      input.intervalIndex < 0 ||
      input.intervalIndex >= intervals.length
    ) {
      return failBlockAreaMutation("invalid_interval_index", located.index, areaId);
    }
    base = intervals[input.intervalIndex];
    includeBase = input.includeBase ?? false;
    insertAt = input.intervalIndex + 1;
  } else if (input.base !== undefined) {
    base = input.base;
    includeBase = input.includeBase ?? true;
    insertAt = intervals.length;
  } else if (intervals.length > 0) {
    base = intervals[intervals.length - 1];
    includeBase = input.includeBase ?? false;
    insertAt = intervals.length;
  } else {
    return failBlockAreaMutation("missing_base_interval", located.index, areaId);
  }

  const validatedBase = validateAndCloneInterval(base);
  if (!validatedBase.ok) {
    return failBlockAreaMutation(validatedBase.error, located.index, areaId);
  }

  let generated: BlockAreaInterval[];
  try {
    generated = repeatActiveIntervals(validatedBase.interval, input.count, stepBeat, {
      includeBase,
    });
  } catch {
    return failBlockAreaMutation("invalid_repeat_input", located.index, areaId);
  }
  if (generated.length === 0) {
    return failBlockAreaMutation("no_intervals_generated", located.index, areaId);
  }

  return commitAreaReplacement(
    session,
    located,
    {
      ...located.area,
      activeIntervals: [
        ...intervals.slice(0, insertAt),
        ...generated,
        ...intervals.slice(insertAt),
      ],
    },
    input.label ?? "Repeat noise interval",
    generated.length,
  );
}

/**
 * Update `startTime`, `endTime`, or `readyFlash` on one active interval in one undo step.
 *
 * Unknown interval fields are preserved. Setting `readyFlash: undefined`
 * removes the property so preview uses its default fade behaviour.
 */
export function updateActiveInterval(
  session: EditorSession,
  target: BlockAreaTarget,
  intervalIndex: number,
  patch: ActiveIntervalPatch,
  options: BlockAreaEditLabelOptions = {},
): BlockAreaMutationResult {
  const located = locateBlockArea(session, target);
  if (!located) {
    return failBlockAreaMutation("not_found");
  }
  const areaId = located.area.id ?? null;
  const intervals = located.area.activeIntervals;
  if (
    !Array.isArray(intervals) ||
    !Number.isSafeInteger(intervalIndex) ||
    intervalIndex < 0 ||
    intervalIndex >= intervals.length
  ) {
    return failBlockAreaMutation("invalid_interval_index", located.index, areaId);
  }
  const original = intervals[intervalIndex];
  if (!isRecord(original)) {
    return failBlockAreaMutation("invalid_interval", located.index, areaId);
  }

  const nextInterval = structuredClone(original);
  if (Object.hasOwn(patch, "startTime") && patch.startTime !== undefined) {
    const parsed = parseNonNegativeBeat(patch.startTime);
    if (!parsed) {
      return failBlockAreaMutation("invalid_beat", located.index, areaId);
    }
    nextInterval.startTime = parsed;
  }
  if (Object.hasOwn(patch, "endTime") && patch.endTime !== undefined) {
    const parsed = parseNonNegativeBeat(patch.endTime);
    if (!parsed) {
      return failBlockAreaMutation("invalid_beat", located.index, areaId);
    }
    nextInterval.endTime = parsed;
  }
  const startTime = parseNonNegativeBeat(nextInterval.startTime);
  const endTime = parseNonNegativeBeat(nextInterval.endTime);
  if (!startTime || !endTime) {
    return failBlockAreaMutation("invalid_beat", located.index, areaId);
  }
  if (compareBeats(endTime, startTime) < 0) {
    return failBlockAreaMutation("invalid_time_range", located.index, areaId);
  }
  nextInterval.startTime = startTime;
  nextInterval.endTime = endTime;

  if (Object.hasOwn(patch, "readyFlash")) {
    if (patch.readyFlash === undefined) {
      delete nextInterval.readyFlash;
    } else if (!isValidReadyFlash(patch.readyFlash)) {
      return failBlockAreaMutation("invalid_ready_flash", located.index, areaId);
    } else {
      nextInterval.readyFlash =
        typeof patch.readyFlash === "number"
          ? normalizeReadyFlashSeconds(patch.readyFlash)
          : patch.readyFlash;
    }
  }

  const nextIntervals = [...intervals];
  nextIntervals[intervalIndex] = nextInterval;
  return commitAreaReplacement(
    session,
    located,
    { ...located.area, activeIntervals: nextIntervals },
    options.label ?? "Update noise interval",
  );
}

/** Remove one active interval from the targeted noise area in one undo step. */
export function removeActiveInterval(
  session: EditorSession,
  target: BlockAreaTarget,
  intervalIndex: number,
  options: BlockAreaEditLabelOptions = {},
): BlockAreaMutationResult {
  const located = locateBlockArea(session, target);
  if (!located) {
    return failBlockAreaMutation("not_found");
  }
  const intervals = located.area.activeIntervals;
  if (
    !Array.isArray(intervals) ||
    !Number.isSafeInteger(intervalIndex) ||
    intervalIndex < 0 ||
    intervalIndex >= intervals.length
  ) {
    return failBlockAreaMutation("invalid_interval_index", located.index, located.area.id ?? null);
  }
  return commitAreaReplacement(
    session,
    located,
    { ...located.area, activeIntervals: intervals.filter((_, idx) => idx !== intervalIndex) },
    options.label ?? "Remove noise interval",
  );
}
