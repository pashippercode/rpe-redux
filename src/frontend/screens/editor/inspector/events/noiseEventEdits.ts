/**
 * Pure editing and resolution helpers for selected native noise-area timeline items.
 *
 * This module contains no React or DOM dependencies so Node tests can exercise
 * selection resolution, unit-size track labeling, and single-step copy-on-write
 * chart commits directly.
 */
import type { EditorSession } from "../../../../../core/edit/session/session.ts";
import { parseNoiseSelectionKey } from "../../../../../core/edit/session/session.ts";
import type { TempoGrid } from "../../../../../core/global/chart/editing/editGrid.ts";
import { isChartObjectId, type ChartObjectId } from "../../../../../core/global/chart/identity.ts";
import {
  BLOCK_AREA_EVENT_TRACKS,
  isUnitSizeNoiseArea,
  type BlockArea,
  type BlockAreaEvent,
  type BlockAreaEventTrackName,
  type BlockAreaInterval,
} from "../../../../../core/global/chart/noise/blockArea.ts";
import {
  normalizeReadyFlashSeconds,
  readyFlashBeatToSeconds,
  resolveReadyFlashSeconds,
} from "../../../../../core/global/chart/noise/readyFlash.ts";
import {
  beatCopy,
  compareBeats,
  isBeat,
  normalizeBeat,
  type Beat,
} from "../../../../../core/global/chart/timing/beat.ts";
import { clamp01 } from "../../../../../core/utils/numbers.ts";
import { t } from "../../../../../i18n/index.ts";
import { usableBezierPoints } from "../../sampling/samplingCurveModel.ts";

/** One selected native noise-area transform event resolved from `session.noiseSelection`. */
export interface SelectedNoiseEventItem {
  readonly kind: "event";
  readonly key: string;
  readonly areaIndex: number;
  readonly area: BlockArea;
  readonly track: BlockAreaEventTrackName;
  readonly eventIndex: number;
  readonly event: BlockAreaEvent;
  readonly isUnitSizeBox: boolean;
}

/** One selected native noise-area active interval resolved from `session.noiseSelection`. */
export interface SelectedNoiseIntervalItem {
  readonly kind: "active";
  readonly key: string;
  readonly areaIndex: number;
  readonly area: BlockArea;
  readonly intervalIndex: number;
  readonly interval: BlockAreaInterval;
}

/** Union of resolved native noise-area selection entries. */
export type SelectedNoiseItem = SelectedNoiseEventItem | SelectedNoiseIntervalItem;

/** Structural curve patch accepted by {@link applyNoiseSelectedCurve}. */
export interface EasingCurvePatchLike {
  easingType?: number;
  bezier?: boolean;
  bezierPoints?: readonly number[];
  easingLeft?: number;
  easingRight?: number;
}

/** Normalized ready-flash state for a native noise-area active interval. */
export interface ResolvedReadyFlash {
  readonly enabled: boolean;
  readonly seconds: number;
}

const ZERO_BEAT: Beat = [0, 0, 1];

const TRACK_ORDER = new Map<BlockAreaEventTrackName, number>(
  BLOCK_AREA_EVENT_TRACKS.map((track, index) => [track, index]),
);

function compareNoiseItems(left: SelectedNoiseItem, right: SelectedNoiseItem): number {
  if (left.areaIndex !== right.areaIndex) {
    return left.areaIndex - right.areaIndex;
  }
  const leftRank = left.kind === "active" ? -1 : (TRACK_ORDER.get(left.track) ?? 99);
  const rightRank = right.kind === "active" ? -1 : (TRACK_ORDER.get(right.track) ?? 99);
  if (leftRank !== rightRank) {
    return leftRank - rightRank;
  }
  const leftIndex = left.kind === "active" ? left.intervalIndex : left.eventIndex;
  const rightIndex = right.kind === "active" ? right.intervalIndex : right.eventIndex;
  return leftIndex - rightIndex;
}

/** Verifies that an authored noise beat pair is valid, non-negative, and ordered. */
function assertValidNoiseRange(startTime: unknown, endTime: unknown): void {
  if (
    !isBeat(startTime) ||
    !isBeat(endTime) ||
    compareBeats(startTime, ZERO_BEAT) < 0 ||
    compareBeats(endTime, ZERO_BEAT) < 0 ||
    compareBeats(endTime, startTime) < 0
  ) {
    throw new Error(t("editorPanels.noiseArea.intervals.invalidRange"));
  }
}

/** Resolves all currently valid entries from `session.noiseSelection` in stable order. */
export function resolveSelectedNoiseItems(session: EditorSession): SelectedNoiseItem[] {
  const selection = session.noiseSelection;
  const areas = session.chart.blockAreaList;
  if (!selection?.size || !Array.isArray(areas) || areas.length === 0) {
    return [];
  }
  const items: SelectedNoiseItem[] = [];
  for (const key of selection) {
    const parsed = parseNoiseSelectionKey(key);
    if (!parsed || parsed.areaIndex < 0 || parsed.areaIndex >= areas.length) {
      continue;
    }
    const area = areas[parsed.areaIndex];
    if (!area) {
      continue;
    }
    if (parsed.kind === "active") {
      const interval = Array.isArray(area.activeIntervals)
        ? area.activeIntervals[parsed.intervalIndex]
        : undefined;
      if (!interval) {
        continue;
      }
      items.push({
        kind: "active",
        key,
        areaIndex: parsed.areaIndex,
        area,
        intervalIndex: parsed.intervalIndex,
        interval,
      });
    } else {
      const trackEvents = area[parsed.track];
      const event = Array.isArray(trackEvents) ? trackEvents[parsed.eventIndex] : undefined;
      if (!event) {
        continue;
      }
      items.push({
        kind: "event",
        key,
        areaIndex: parsed.areaIndex,
        area,
        track: parsed.track,
        eventIndex: parsed.eventIndex,
        event,
        isUnitSizeBox: isUnitSizeNoiseArea(area),
      });
    }
  }
  items.sort(compareNoiseItems);
  return items;
}

/**
 * Resolves an interval's `readyFlash` setting using the single source of truth in
 * `core/global/chart/noise/readyFlash.ts`.
 *
 * `false` and `<= 0` disable ready flash; `true` and `undefined` default to `0.5s`;
 * positive finite numbers are preserved without `round3` truncation.
 */
export function resolveIntervalReadyFlash(interval: BlockAreaInterval): ResolvedReadyFlash {
  const seconds = resolveReadyFlashSeconds(interval.readyFlash);
  return {
    enabled: seconds > 0,
    seconds,
  };
}

/** Returns the localized track label with its unit semantics (`px`, `°`, or `×`). */
export function noiseTrackDisplayLabel(
  track: BlockAreaEventTrackName,
  isUnitSizeBox: boolean,
): string {
  switch (track) {
    case "moveXEvents":
      return t("editorPanels.noiseTimeline.trackMoveX");
    case "moveYEvents":
      return t("editorPanels.noiseTimeline.trackMoveY");
    case "rotateEvents":
      return t("editorPanels.noiseTimeline.trackRotate");
    case "scaleXEvents":
      return t(
        isUnitSizeBox
          ? "editorPanels.noiseTimeline.trackWidthPx"
          : "editorPanels.noiseTimeline.trackScaleX",
      );
    case "scaleYEvents":
      return t(
        isUnitSizeBox
          ? "editorPanels.noiseTimeline.trackHeightPx"
          : "editorPanels.noiseTimeline.trackScaleY",
      );
  }
}

/**
 * Applies a transform to every selected noise transform event in one undo commit.
 *
 * Affected `BlockArea` entries and track arrays are cloned copy-on-write so
 * existing metadata (`anchor`, `transform*`, `color`, `isInvert`, and extras)
 * stays intact without mutating prior chart snapshots.
 */
export function commitNoiseSelectedEvents(
  session: EditorSession,
  label: string,
  transform: (event: BlockAreaEvent, item: SelectedNoiseEventItem) => BlockAreaEvent,
): boolean {
  const areas = session.chart.blockAreaList;
  if (!Array.isArray(areas) || areas.length === 0) {
    return false;
  }
  const eventItems = resolveSelectedNoiseItems(session).filter(
    (item): item is SelectedNoiseEventItem => item.kind === "event",
  );
  if (eventItems.length === 0) {
    return false;
  }
  const byArea = new Map<number, Map<BlockAreaEventTrackName, SelectedNoiseEventItem[]>>();
  for (const item of eventItems) {
    let byTrack = byArea.get(item.areaIndex);
    if (!byTrack) {
      byTrack = new Map();
      byArea.set(item.areaIndex, byTrack);
    }
    let list = byTrack.get(item.track);
    if (!list) {
      list = [];
      byTrack.set(item.track, list);
    }
    list.push(item);
  }

  let changed = false;
  const affectedIds: ChartObjectId[] = [];
  const nextAreas: BlockArea[] = areas.map((area, areaIndex) => {
    const byTrack = byArea.get(areaIndex);
    if (!byTrack) {
      return area;
    }
    let nextArea: BlockArea = { ...area };
    let areaChanged = false;
    for (const [track, items] of byTrack) {
      const source = area[track];
      if (!Array.isArray(source)) {
        continue;
      }
      let nextTrack: BlockAreaEvent[] | null = null;
      for (const item of items) {
        const current = (nextTrack ?? source)[item.eventIndex];
        if (!current) {
          continue;
        }
        const next = transform(current, item);
        assertValidNoiseRange(next.startTime, next.endTime);
        if (next === current) {
          continue;
        }
        nextTrack ??= source.slice();
        nextTrack[item.eventIndex] = next;
      }
      if (nextTrack) {
        nextArea = { ...nextArea, [track]: nextTrack };
        areaChanged = true;
      }
    }
    if (!areaChanged) {
      return area;
    }
    changed = true;
    if (isChartObjectId(area.id)) {
      affectedIds.push(area.id);
    }
    return nextArea;
  });

  if (!changed) {
    return false;
  }
  return session.commitChart(
    label,
    { ...session.chart, blockAreaList: nextAreas },
    session.selectionState(),
    affectedIds.length ? { affectedObjectIds: affectedIds } : {},
  );
}

/**
 * Applies a transform to every selected noise active interval in one undo commit.
 *
 * Affected `BlockArea` entries and `activeIntervals` arrays are cloned copy-on-write
 * while preserving `readyFlash` and any extra fields unless replaced by `transform`.
 */
export function commitNoiseSelectedIntervals(
  session: EditorSession,
  label: string,
  transform: (interval: BlockAreaInterval, item: SelectedNoiseIntervalItem) => BlockAreaInterval,
): boolean {
  const areas = session.chart.blockAreaList;
  if (!Array.isArray(areas) || areas.length === 0) {
    return false;
  }
  const intervalItems = resolveSelectedNoiseItems(session).filter(
    (item): item is SelectedNoiseIntervalItem => item.kind === "active",
  );
  if (intervalItems.length === 0) {
    return false;
  }
  const byArea = new Map<number, SelectedNoiseIntervalItem[]>();
  for (const item of intervalItems) {
    let list = byArea.get(item.areaIndex);
    if (!list) {
      list = [];
      byArea.set(item.areaIndex, list);
    }
    list.push(item);
  }

  let changed = false;
  const affectedIds: ChartObjectId[] = [];
  const nextAreas: BlockArea[] = areas.map((area, areaIndex) => {
    const items = byArea.get(areaIndex);
    if (!items || !Array.isArray(area.activeIntervals)) {
      return area;
    }
    let nextIntervals: BlockAreaInterval[] | null = null;
    for (const item of items) {
      const current = (nextIntervals ?? area.activeIntervals)[item.intervalIndex];
      if (!current) {
        continue;
      }
      const next = transform(current, item);
      assertValidNoiseRange(next.startTime, next.endTime);
      if (next === current) {
        continue;
      }
      nextIntervals ??= area.activeIntervals.slice();
      nextIntervals[item.intervalIndex] = next;
    }
    if (!nextIntervals) {
      return area;
    }
    changed = true;
    if (isChartObjectId(area.id)) {
      affectedIds.push(area.id);
    }
    return { ...area, activeIntervals: nextIntervals };
  });

  if (!changed) {
    return false;
  }
  return session.commitChart(
    label,
    { ...session.chart, blockAreaList: nextAreas },
    session.selectionState(),
    affectedIds.length ? { affectedObjectIds: affectedIds } : {},
  );
}

/**
 * Updates `startTime` or `endTime` across every selected noise event and interval
 * in a single atomic undo commit.
 *
 * Returns `false` without mutating the chart when the beat is invalid, negative,
 * would invert any selected item's range, or changes nothing.
 */
export function commitNoiseSelectedBeats(
  session: EditorSession,
  field: "startTime" | "endTime",
  beat: Beat,
  label?: string,
): boolean {
  const areas = session.chart.blockAreaList;
  if (!Array.isArray(areas) || areas.length === 0 || !isBeat(beat)) {
    return false;
  }
  let normalized: Beat;
  try {
    normalized = normalizeBeat(beat);
  } catch {
    return false;
  }
  if (compareBeats(normalized, ZERO_BEAT) < 0) {
    return false;
  }
  const items = resolveSelectedNoiseItems(session);
  if (items.length === 0) {
    return false;
  }
  let anyChanged = false;
  for (const item of items) {
    const startTime = item.kind === "active" ? item.interval.startTime : item.event.startTime;
    const endTime = item.kind === "active" ? item.interval.endTime : item.event.endTime;
    const nextStart = field === "startTime" ? normalized : startTime;
    const nextEnd = field === "endTime" ? normalized : endTime;
    if (
      !isBeat(nextStart) ||
      !isBeat(nextEnd) ||
      compareBeats(nextStart, ZERO_BEAT) < 0 ||
      compareBeats(nextEnd, ZERO_BEAT) < 0 ||
      compareBeats(nextEnd, nextStart) < 0
    ) {
      return false;
    }
    const previous = field === "startTime" ? startTime : endTime;
    if (compareBeats(normalized, previous) !== 0) {
      anyChanged = true;
    }
  }
  if (!anyChanged) {
    return false;
  }

  const intervalsByArea = new Map<number, SelectedNoiseIntervalItem[]>();
  const eventsByArea = new Map<number, Map<BlockAreaEventTrackName, SelectedNoiseEventItem[]>>();
  for (const item of items) {
    if (item.kind === "active") {
      let list = intervalsByArea.get(item.areaIndex);
      if (!list) {
        list = [];
        intervalsByArea.set(item.areaIndex, list);
      }
      list.push(item);
    } else {
      let byTrack = eventsByArea.get(item.areaIndex);
      if (!byTrack) {
        byTrack = new Map();
        eventsByArea.set(item.areaIndex, byTrack);
      }
      let list = byTrack.get(item.track);
      if (!list) {
        list = [];
        byTrack.set(item.track, list);
      }
      list.push(item);
    }
  }

  const affectedIds: ChartObjectId[] = [];
  const nextAreas: BlockArea[] = areas.map((area, areaIndex) => {
    const intervalItems = intervalsByArea.get(areaIndex);
    const byTrack = eventsByArea.get(areaIndex);
    if (!intervalItems && !byTrack) {
      return area;
    }
    let nextArea: BlockArea = { ...area };
    let areaChanged = false;
    if (intervalItems && Array.isArray(area.activeIntervals)) {
      let nextIntervals: BlockAreaInterval[] | null = null;
      for (const item of intervalItems) {
        const current = (nextIntervals ?? area.activeIntervals)[item.intervalIndex];
        if (!current || compareBeats(normalized, current[field]) === 0) {
          continue;
        }
        nextIntervals ??= area.activeIntervals.slice();
        nextIntervals[item.intervalIndex] = { ...current, [field]: beatCopy(normalized) };
      }
      if (nextIntervals) {
        nextArea = { ...nextArea, activeIntervals: nextIntervals };
        areaChanged = true;
      }
    }
    if (byTrack) {
      for (const [track, trackItems] of byTrack) {
        const source = area[track];
        if (!Array.isArray(source)) {
          continue;
        }
        let nextTrack: BlockAreaEvent[] | null = null;
        for (const item of trackItems) {
          const current = (nextTrack ?? source)[item.eventIndex];
          if (!current || compareBeats(normalized, current[field]) === 0) {
            continue;
          }
          nextTrack ??= source.slice();
          nextTrack[item.eventIndex] = { ...current, [field]: beatCopy(normalized) };
        }
        if (nextTrack) {
          nextArea = { ...nextArea, [track]: nextTrack };
          areaChanged = true;
        }
      }
    }
    if (!areaChanged) {
      return area;
    }
    if (isChartObjectId(area.id)) {
      affectedIds.push(area.id);
    }
    return nextArea;
  });

  const onlyIntervals = eventsByArea.size === 0 && intervalsByArea.size > 0;
  const commitLabel =
    label ??
    t(
      onlyIntervals
        ? "editorPanels.noiseTimeline.undo.editInterval"
        : "editorPanels.noiseTimeline.undo.editEvent",
    );
  return session.commitChart(
    commitLabel,
    { ...session.chart, blockAreaList: nextAreas },
    session.selectionState(),
    affectedIds.length ? { affectedObjectIds: affectedIds } : {},
  );
}

/** Compares two 4-number Bezier tuples element-wise. */
function sameBezierPoints(left: unknown, right: readonly number[]): boolean {
  return (
    Array.isArray(left) &&
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

/**
 * Applies an easing or Bezier patch to every selected noise transform event in
 * one undo commit, clamping range bounds to `[0, 1]`.
 */
export function applyNoiseSelectedCurve(
  session: EditorSession,
  patch: EasingCurvePatchLike,
): boolean {
  if (patch.bezier !== undefined) {
    const nextBezier = patch.bezier ? 1 : 0;
    return commitNoiseSelectedEvents(
      session,
      t("editorPanels.inspector.event.toggleBezier"),
      (current) => {
        const nextPoints = nextBezier
          ? patch.bezierPoints
            ? usableBezierPoints(patch.bezierPoints)
            : usableBezierPoints(current.bezierPoints)
          : undefined;
        if (
          Number(current.bezier ?? 0) === nextBezier &&
          (!nextPoints || sameBezierPoints(current.bezierPoints, nextPoints))
        ) {
          return current;
        }
        return {
          ...current,
          bezier: nextBezier,
          ...(nextPoints ? { bezierPoints: nextPoints } : {}),
        };
      },
    );
  }
  if (patch.bezierPoints !== undefined) {
    const points = usableBezierPoints(patch.bezierPoints);
    return commitNoiseSelectedEvents(
      session,
      t("editorPanels.inspector.event.modifyBezier"),
      (current) =>
        sameBezierPoints(current.bezierPoints, points)
          ? current
          : { ...current, bezierPoints: [...points] },
    );
  }
  if (patch.easingType !== undefined) {
    const easingType = patch.easingType;
    return commitNoiseSelectedEvents(
      session,
      t("editorPanels.inspector.event.modifyEasing"),
      (current) =>
        Number(current.easingType ?? 1) === easingType ? current : { ...current, easingType },
    );
  }
  if (patch.easingLeft === undefined && patch.easingRight === undefined) {
    return false;
  }
  const field = patch.easingLeft !== undefined ? "easingLeft" : "easingRight";
  const title = t(
    field === "easingLeft"
      ? "editorPanels.inspector.event.easingLeft"
      : "editorPanels.inspector.event.easingRight",
  );
  return commitNoiseSelectedEvents(
    session,
    t("editorPanels.inspector.event.modify", { field: title }),
    (current) => {
      const nextLeft =
        patch.easingLeft !== undefined ? clamp01(patch.easingLeft) : current.easingLeft;
      const nextRight =
        patch.easingRight !== undefined ? clamp01(patch.easingRight) : current.easingRight;
      const leftUnchanged =
        patch.easingLeft === undefined ||
        (typeof current.easingLeft === "number" && Math.abs(current.easingLeft - nextLeft!) < 1e-9);
      const rightUnchanged =
        patch.easingRight === undefined ||
        (typeof current.easingRight === "number" &&
          Math.abs(current.easingRight - nextRight!) < 1e-9);
      if (leftUnchanged && rightUnchanged) {
        return current;
      }
      return {
        ...current,
        ...(patch.easingLeft !== undefined ? { easingLeft: nextLeft } : {}),
        ...(patch.easingRight !== undefined ? { easingRight: nextRight } : {}),
      };
    },
  );
}

/**
 * Updates `readyFlash` across all selected noise active intervals in one undo commit.
 *
 * Accepts a non-negative lead time in seconds (`0` disables, normalized to microsecond
 * precision without collapsing sub-microsecond positive values) or a boolean (`false`
 * disables, `true` enables the default `0.5s` lead). Throws on negative or non-finite
 * numeric input.
 */
export function updateNoiseSelectedReadyFlash(
  session: EditorSession,
  readyFlash: number | boolean,
): boolean {
  let nextValue: number | boolean;
  if (typeof readyFlash === "boolean") {
    nextValue = readyFlash;
  } else if (typeof readyFlash === "number" && Number.isFinite(readyFlash) && readyFlash >= 0) {
    nextValue = normalizeReadyFlashSeconds(readyFlash);
  } else {
    throw new Error(t("editorPanels.noiseArea.intervals.invalidFlash"));
  }
  return commitNoiseSelectedIntervals(
    session,
    t("editorPanels.noiseTimeline.undo.editInterval"),
    (current) =>
      Object.is(current.readyFlash, nextValue) ? current : { ...current, readyFlash: nextValue },
  );
}

/**
 * Toggles `readyFlash` across all selected noise active intervals in one undo commit.
 *
 * Enabling from a mixed selection preserves already-enabled intervals untouched and
 * restores disabled ones to `fallbackSeconds`; disabling sets every interval to `false`.
 */
export function toggleNoiseSelectedReadyFlash(
  session: EditorSession,
  enable: boolean,
  fallbackSeconds = 0.5,
): boolean {
  if (!enable) {
    return updateNoiseSelectedReadyFlash(session, false);
  }
  const normalizedFallback =
    Number.isFinite(fallbackSeconds) && fallbackSeconds > 0
      ? normalizeReadyFlashSeconds(fallbackSeconds)
      : 0.5;
  return commitNoiseSelectedIntervals(
    session,
    t("editorPanels.noiseTimeline.undo.editInterval"),
    (current) => {
      if (resolveReadyFlashSeconds(current.readyFlash) > 0) {
        return current;
      }
      return { ...current, readyFlash: normalizedFallback };
    },
  );
}

/**
 * Converts `leadBeat` into normalized seconds per selected interval using each
 * interval's own `startTime` against `tempo`, committing all updates atomically.
 */
export function updateNoiseSelectedReadyFlashBeats(
  session: EditorSession,
  tempo: TempoGrid,
  leadBeat: Beat,
): boolean {
  return commitNoiseSelectedIntervals(
    session,
    t("editorPanels.noiseTimeline.undo.editInterval"),
    (current) => {
      const nextSeconds = readyFlashBeatToSeconds(tempo, current.startTime, leadBeat);
      return Object.is(current.readyFlash, nextSeconds)
        ? current
        : { ...current, readyFlash: nextSeconds };
    },
  );
}
