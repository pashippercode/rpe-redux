/**
 * Pure placement and drag-commit operations for the native noise-area timeline.
 *
 * Kept free of React/DOM popup imports so both `EventInteraction` and Node unit
 * tests exercise the exact same placement, beat-clamping, and undo-commit logic.
 */
import {
  addBeats,
  compareBeats,
  fromNumber,
  maxBeat,
  minBeat,
  subtractBeats,
  toBeat,
  type Beat,
} from "../../../../../../core/global/chart/timing/beat.ts";
import { createChartObjectId } from "../../../../../../core/global/chart/identity.ts";
import type {
  BlockArea,
  BlockAreaEvent,
  BlockAreaEventTrackName,
} from "../../../../../../core/global/chart/noise/blockArea.ts";
import { addActiveInterval } from "../../../../../../core/edit/noise/blockAreaEdits.ts";
import {
  resolveBlockAreaIndex,
  selectBlockArea,
} from "../../../../../../core/edit/noise/blockAreaSelection.ts";
import {
  noiseActiveIntervalKey,
  noiseTrackEventKey,
  parseNoiseSelectionKey,
  type EditorSession,
  type NoiseTimelineTrackId,
} from "../../../../../../core/edit/session/session.ts";
import { t } from "../../../../../../i18n/index.ts";
import {
  isUnitSizeNoiseArea,
  resolveNoisePlacementTarget,
  type NoiseDragPreviewState,
  type NoisePendingPlacement,
} from "./noiseMultiLineDrawing.ts";

/** Zero beat triple used as the lower clamp bound for noise edits. */
export const ZERO_BEAT: Beat = [0, 0, 1];
/** Default beat length for a double-clicked active interval. */
export const NOISE_DEFAULT_INTERVAL_LENGTH: Beat = [2, 0, 1];
/** Default beat length for a double-clicked transform track event. */
export const NOISE_DEFAULT_EVENT_LENGTH: Beat = [1, 0, 1];

/** Active pointer drag inside the native noise-area timeline. */
export interface NoiseDragState {
  pointerId: number;
  kind: NoiseDragPreviewState["kind"];
  targets: Set<string>;
  startY: number;
  startBeat: number;
  deltaBeats: number;
  moved: boolean;
  hasActive: boolean;
  hasEvent: boolean;
}

/** Minimal timeline surface needed by two-step noise placement (`Q` / `R` / `0-9`). */
export interface NoisePlacementHost {
  readonly getSession: () => EditorSession;
  readonly canvasWidth: number;
  readonly cursor: { readonly x: number; readonly y: number } | null;
  readonly viewport: Parameters<typeof resolveNoisePlacementTarget>[0]["viewport"] & {
    readonly division: number;
    eventBeatAtTriple(vertical: number, type: string): Beat;
  };
}

/** Default endpoint value for a newly inserted noise transform event. */
export function defaultNoiseTrackValue(
  area: BlockArea,
  track: BlockAreaEventTrackName,
  beat: Beat,
): number {
  const events = Array.isArray(area[track]) ? area[track] : [];
  let bestStart: Beat | null = null;
  let bestValue: number | null = null;
  for (const candidate of events) {
    if (!candidate || compareBeats(candidate.startTime, beat) > 0) {
      continue;
    }
    if (bestStart === null || compareBeats(candidate.startTime, bestStart) >= 0) {
      if (typeof candidate.end === "number" && Number.isFinite(candidate.end)) {
        bestStart = candidate.startTime;
        bestValue = candidate.end;
      }
    }
  }
  if (bestValue !== null) {
    return bestValue;
  }
  if (track === "scaleXEvents" || track === "scaleYEvents") {
    return isUnitSizeNoiseArea(area) ? 300 : 1;
  }
  return 0;
}

/** Shift a start/end beat pair while keeping `startTime >= 0` and `endTime >= startTime`. */
export function shiftNoiseBeatPair(
  startTime: Beat,
  endTime: Beat,
  kind: NoiseDragPreviewState["kind"],
  delta: Beat,
): { startTime: Beat; endTime: Beat } {
  if (kind === "endTime") {
    return {
      startTime,
      endTime: maxBeat(startTime, addBeats(endTime, delta)),
    };
  }
  if (kind === "startTime") {
    const shifted = maxBeat(ZERO_BEAT, addBeats(startTime, delta));
    return {
      startTime: compareBeats(shifted, endTime) > 0 ? endTime : shifted,
      endTime,
    };
  }
  const duration = maxBeat(ZERO_BEAT, subtractBeats(endTime, startTime));
  const nextStart = maxBeat(ZERO_BEAT, addBeats(startTime, delta));
  return {
    startTime: nextStart,
    endTime: addBeats(nextStart, duration),
  };
}

/** Commit all selected noise-interval and track-event drags in one undo step. */
export function commitNoiseDrag(session: EditorSession, drag: NoiseDragState): boolean {
  if (!session.editable) {
    return false;
  }
  const areas = session.chart.blockAreaList;
  if (!Array.isArray(areas) || areas.length === 0) {
    return false;
  }
  const activeTargets = new Map<number, Set<number>>();
  const eventTargets = new Map<number, Map<BlockAreaEventTrackName, Set<number>>>();
  for (const key of drag.targets) {
    const parsed = parseNoiseSelectionKey(key);
    if (!parsed || parsed.areaIndex >= areas.length) {
      continue;
    }
    if (parsed.kind === "active") {
      let indices = activeTargets.get(parsed.areaIndex);
      if (!indices) {
        indices = new Set();
        activeTargets.set(parsed.areaIndex, indices);
      }
      indices.add(parsed.intervalIndex);
    } else {
      let byTrack = eventTargets.get(parsed.areaIndex);
      if (!byTrack) {
        byTrack = new Map();
        eventTargets.set(parsed.areaIndex, byTrack);
      }
      let indices = byTrack.get(parsed.track);
      if (!indices) {
        indices = new Set();
        byTrack.set(parsed.track, indices);
      }
      indices.add(parsed.eventIndex);
    }
  }
  if (activeTargets.size === 0 && eventTargets.size === 0) {
    return false;
  }
  const deltaBeat = fromNumber(drag.deltaBeats);
  let changed = false;
  const nextAreas: BlockArea[] = areas.map((area, areaIndex) => {
    const intervalsToMove = activeTargets.get(areaIndex);
    const tracksToMove = eventTargets.get(areaIndex);
    if (!intervalsToMove && !tracksToMove) {
      return area;
    }
    let nextArea: BlockArea = { ...area };
    let areaChanged = false;
    if (intervalsToMove && Array.isArray(area.activeIntervals)) {
      let intervalsChanged = false;
      const nextIntervals = area.activeIntervals.map((interval, index) => {
        if (!intervalsToMove.has(index)) {
          return interval;
        }
        const shifted = shiftNoiseBeatPair(
          interval.startTime,
          interval.endTime,
          drag.kind,
          deltaBeat,
        );
        if (
          compareBeats(shifted.startTime, interval.startTime) === 0 &&
          compareBeats(shifted.endTime, interval.endTime) === 0
        ) {
          return interval;
        }
        intervalsChanged = true;
        return { ...interval, startTime: shifted.startTime, endTime: shifted.endTime };
      });
      if (intervalsChanged) {
        nextArea = { ...nextArea, activeIntervals: nextIntervals };
        areaChanged = true;
      }
    }
    if (tracksToMove) {
      for (const [track, indices] of tracksToMove) {
        const events = area[track];
        if (!Array.isArray(events)) {
          continue;
        }
        let trackChanged = false;
        const nextEvents = events.map((entry, index) => {
          if (!indices.has(index)) {
            return entry;
          }
          const shifted = shiftNoiseBeatPair(entry.startTime, entry.endTime, drag.kind, deltaBeat);
          if (
            compareBeats(shifted.startTime, entry.startTime) === 0 &&
            compareBeats(shifted.endTime, entry.endTime) === 0
          ) {
            return entry;
          }
          trackChanged = true;
          return { ...entry, startTime: shifted.startTime, endTime: shifted.endTime };
        });
        if (trackChanged) {
          nextArea = { ...nextArea, [track]: nextEvents };
          areaChanged = true;
        }
      }
    }
    if (!areaChanged) {
      return area;
    }
    changed = true;
    return nextArea;
  });
  if (!changed) {
    return false;
  }
  const label =
    drag.hasActive && !drag.hasEvent
      ? t("editorPanels.noiseTimeline.undo.moveInterval")
      : t("editorPanels.noiseTimeline.undo.moveEvent");
  return session.commitChart(
    label,
    { ...session.chart, blockAreaList: nextAreas },
    session.selectionState(),
  );
}

/** Commit one new noise active interval or transform event and select it. */
export function insertNoiseTimelineItem(
  session: EditorSession,
  areaIndex: number,
  areaKey: string,
  area: BlockArea,
  track: NoiseTimelineTrackId,
  startBeat: Beat,
  endBeat: Beat,
  easingType = 1,
  inst = false,
): boolean {
  if (track === "active") {
    const previousCount = Array.isArray(area.activeIntervals) ? area.activeIntervals.length : 0;
    const result = addActiveInterval(
      session,
      areaKey,
      { startTime: startBeat, endTime: endBeat },
      { label: t("editorPanels.noiseArea.undo.intervals") },
    );
    if (!result.ok) {
      return false;
    }
    session.noiseSelection = new Set([noiseActiveIntervalKey(areaIndex, previousCount)]);
    session.focus = "events";
    session.selectionMode = "single";
    session.selectionRevision += 1;
    session.notify("selection");
    return true;
  }
  const areas = session.chart.blockAreaList;
  if (!Array.isArray(areas) || areaIndex < 0 || areaIndex >= areas.length) {
    return false;
  }
  const existing = Array.isArray(area[track]) ? area[track] : [];
  const value = defaultNoiseTrackValue(area, track, startBeat);
  const created: BlockAreaEvent = {
    id: createChartObjectId(),
    startTime: startBeat,
    endTime: endBeat,
    start: value,
    end: value,
    easingType,
    ...(inst ? { inst: true } : {}),
  };
  const nextAreas = [...areas];
  nextAreas[areaIndex] = { ...area, [track]: [...existing, created] };
  const committed = session.commitChart(
    t("editorPanels.noiseTimeline.undo.addEvent"),
    { ...session.chart, blockAreaList: nextAreas },
    session.selectionState(),
  );
  if (!committed) {
    return false;
  }
  session.noiseSelection = new Set([noiseTrackEventKey(areaIndex, track, existing.length)]);
  session.focus = "events";
  session.selectionMode = "single";
  session.selectionRevision += 1;
  session.notify("selection");
  return true;
}

/** Result of one two-step noise placement invocation (`Q` / `R` / `0-9`). */
export interface NoisePlacementStepResult {
  readonly handled: boolean;
  readonly pending: NoisePendingPlacement | null;
}

/**
 * Execute one step of two-step placement inside the native noise-area timeline.
 *
 * The first step arms a pending anchor under the hovered noise panel and track
 * column; the second step commits an active interval or transform event and
 * clears the pending anchor.
 */
export function runNoisePlacementStep(
  host: NoisePlacementHost,
  currentPending: NoisePendingPlacement | null,
  options: {
    readonly type?: string | null;
    readonly beat?: number | Beat;
    readonly easingType?: number | null;
    readonly inst?: boolean;
  } = {},
): NoisePlacementStepResult {
  const session = host.getSession();
  if (!session.editable) {
    return { handled: false, pending: currentPending };
  }
  const point = host.cursor;
  if (options.beat === undefined && !point) {
    return { handled: false, pending: currentPending };
  }
  const at =
    options.beat !== undefined
      ? maxBeat(ZERO_BEAT, toBeat(options.beat))
      : point
        ? maxBeat(ZERO_BEAT, host.viewport.eventBeatAtTriple(point.y, ""))
        : undefined;
  if (at === undefined) {
    return { handled: false, pending: currentPending };
  }
  const inst = Boolean(options.inst);
  if (!currentPending) {
    const target = resolveNoisePlacementTarget(
      { getSession: host.getSession, viewport: host.viewport },
      host.canvasWidth,
      point,
      options.type,
    );
    if (!target) {
      return { handled: false, pending: null };
    }
    const armed: NoisePendingPlacement = {
      areaIndex: target.panel.areaIndex,
      areaKey: target.panel.areaKey,
      track: target.column.track,
      beat: at,
      inst,
    };
    selectBlockArea(target.panel.areaKey);
    session.focus = "events";
    session.selection.clear();
    session.notify("selection");
    return { handled: true, pending: armed };
  }
  const resolvedIndex = resolveBlockAreaIndex(session.chart, currentPending.areaKey);
  const areas = session.chart.blockAreaList;
  const areaIndex =
    resolvedIndex >= 0
      ? resolvedIndex
      : currentPending.areaIndex >= 0 && currentPending.areaIndex < (areas?.length ?? 0)
        ? currentPending.areaIndex
        : -1;
  const area = areaIndex >= 0 ? areas?.[areaIndex] : undefined;
  if (!area || !areas) {
    return { handled: false, pending: null };
  }
  const startBeat = minBeat(currentPending.beat, at);
  let endBeat = maxBeat(currentPending.beat, at);
  if (compareBeats(startBeat, endBeat) === 0) {
    const division = host.viewport.division > 0 ? host.viewport.division : 4;
    endBeat = addBeats(startBeat, fromNumber(1 / division));
  }
  // Numeric easing completion (`0-9`) omits `inst`, so inherit the armed hook mode.
  const hooked =
    options.easingType !== undefined && options.easingType !== null ? currentPending.inst : inst;
  const committed = insertNoiseTimelineItem(
    session,
    areaIndex,
    currentPending.areaKey,
    area,
    currentPending.track,
    startBeat,
    endBeat,
    options.easingType ?? 1,
    hooked,
  );
  return {
    handled: committed,
    pending: committed ? null : currentPending,
  };
}
