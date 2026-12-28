/**
 * Atomic chart commit for native noise-area stage transforms.
 *
 * Writes only the transform tracks that actually changed so an unrelated drag
 * (such as translation) preserves existing easing curves on other axes, and
 * emits a single `session.commitChart` entry for one-step undo/redo.
 */
import { t } from "../../../i18n/index.ts";
import { createChartObjectId } from "../../global/chart/identity.ts";
import {
  BLOCK_AREA_EVENT_TRACKS,
  blockAreaBounds,
  type BlockArea,
  type BlockAreaEvent,
  type BlockAreaEventTrackName,
} from "../../global/chart/noise/blockArea.ts";
import {
  beatCopy,
  beatValue,
  compareBeats,
  maxBeat,
  toBeat,
  type Beat,
} from "../../global/chart/timing/beat.ts";
import { EventTrack } from "../../global/chart/timing/events.ts";
import { TempoMap } from "../../global/chart/timing/tempo.ts";
import type { EditorSession } from "../session/session.ts";
import { resolveBlockAreaIndex } from "./blockAreaSelection.ts";
import type { NoiseTransformPose } from "./noiseTransformMath.ts";
import { endNoiseTransformDrag, type NoiseTransformCommitMode } from "./noiseTransformSession.ts";

/** Input describing one atomic transform commit onto a native noise area. */
export interface CommitNoiseTransformInput {
  readonly areaTarget: string | number;
  readonly beat: Beat;
  readonly pose: NoiseTransformPose;
  readonly originPose?: NoiseTransformPose;
  readonly mode: NoiseTransformCommitMode;
  readonly changedTracks?: readonly BlockAreaEventTrackName[];
  readonly label?: string;
}

/** Result returned by {@link commitNoiseTransform} and {@link commitActiveNoiseTransformDrag}. */
export interface CommitNoiseTransformResult {
  readonly ok: boolean;
  readonly changed: boolean;
  readonly index: number;
}

const VALUE_EPSILON = 1e-6;

type PoseField = "x" | "y" | "rotation" | "scaleX" | "scaleY";

const TRACK_TO_FIELD: Record<BlockAreaEventTrackName, PoseField> = {
  moveXEvents: "x",
  moveYEvents: "y",
  rotateEvents: "rotation",
  scaleXEvents: "scaleX",
  scaleYEvents: "scaleY",
};

/** Create a constant linear transform event with a fresh object identity. */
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

/** Build a `TempoMap` when the chart carries valid tempo entries, or `null`. */
function tryCreateTempoMap(session: EditorSession): TempoMap | null {
  try {
    return new TempoMap(session.chart.BPMList);
  } catch {
    return null;
  }
}

/** Evaluate a single numeric event at `beat`, using easing via `EventTrack` when available. */
function sampleEventAtBeat(event: BlockAreaEvent, beat: Beat, tempo: TempoMap | null): number {
  const startNum = Number(event.start);
  const endNum = Number(event.end);
  if (startNum === endNum) {
    return startNum;
  }
  if (tempo) {
    const track = new EventTrack([event], tempo);
    return Number(
      track.sample(
        {
          event,
          start: tempo.seconds(event.startTime),
          end: tempo.seconds(event.endTime),
        },
        tempo.seconds(beat),
      ),
    );
  }
  const s = beatValue(event.startTime);
  const e = beatValue(event.endTime);
  if (e <= s) {
    return endNum;
  }
  const progress = Math.max(0, Math.min(1, (beatValue(beat) - s) / (e - s)));
  return startNum + (endNum - startNum) * progress;
}

/** Sort a shallow copy of a track by `startTime` ascending. */
function sortedTrackCopy(events: readonly BlockAreaEvent[] | undefined): BlockAreaEvent[] {
  return [...(events ?? [])].sort((a, b) => compareBeats(a.startTime, b.startTime));
}

/** Return the index of the last event starting at or before `beat`, or `-1`. */
function findActiveEventIndex(events: readonly BlockAreaEvent[], beat: Beat): number {
  let activeIndex = -1;
  for (let index = 0; index < events.length; index += 1) {
    if (compareBeats(events[index].startTime, beat) <= 0) {
      activeIndex = index;
    } else {
      break;
    }
  }
  return activeIndex;
}

/** Sample the fallback value of a track when no event is active at `beat`. */
function trackFallback(trackName: BlockAreaEventTrackName, area: BlockArea): number {
  if (trackName === "moveXEvents") {
    return blockAreaBounds(area).centerX;
  }
  if (trackName === "moveYEvents") {
    return blockAreaBounds(area).centerY;
  }
  if (trackName === "rotateEvents") {
    return 0;
  }
  return 1;
}

/** Sample the effective track value at `beat` for change detection. */
function sampleTrackAtBeat(
  events: readonly BlockAreaEvent[],
  trackName: BlockAreaEventTrackName,
  area: BlockArea,
  beat: Beat,
  tempo: TempoMap | null,
): number {
  const activeIndex = findActiveEventIndex(events, beat);
  if (activeIndex < 0) {
    return trackFallback(trackName, area);
  }
  return sampleEventAtBeat(events[activeIndex], beat, tempo);
}

/** Apply a `"current"` segment edit onto `events`, returning `null` if unchanged. */
function applyCurrentSegmentEdit(
  events: readonly BlockAreaEvent[],
  beat: Beat,
  targetValue: number,
  disappearTime: Beat,
  tempo: TempoMap | null,
): BlockAreaEvent[] | null {
  const nextEvents = sortedTrackCopy(events);
  const activeIndex = findActiveEventIndex(nextEvents, beat);
  if (activeIndex < 0) {
    const nextEvent = nextEvents[0];
    const endTime = nextEvent
      ? beatCopy(nextEvent.startTime)
      : maxBeat(beatCopy(beat), disappearTime);
    nextEvents.unshift(createConstantEvent(beat, endTime, targetValue));
    return nextEvents;
  }
  const current = nextEvents[activeIndex];
  const startNum = Number(current.start);
  const endNum = Number(current.end);
  if (startNum === endNum) {
    if (Math.abs(startNum - targetValue) <= VALUE_EPSILON) {
      return null;
    }
    nextEvents[activeIndex] = { ...current, start: targetValue, end: targetValue };
    return nextEvents;
  }
  if (compareBeats(beat, current.endTime) >= 0) {
    if (Math.abs(endNum - targetValue) <= VALUE_EPSILON) {
      return null;
    }
    nextEvents[activeIndex] = { ...current, end: targetValue };
    return nextEvents;
  }
  if (compareBeats(beat, current.startTime) === 0) {
    if (Math.abs(startNum - targetValue) <= VALUE_EPSILON) {
      return null;
    }
    nextEvents[activeIndex] = { ...current, start: targetValue };
    return nextEvents;
  }
  const sampled = sampleEventAtBeat(current, beat, tempo);
  const delta = targetValue - sampled;
  if (Math.abs(delta) <= VALUE_EPSILON) {
    return null;
  }
  nextEvents[activeIndex] = {
    ...current,
    start: startNum + delta,
    end: endNum + delta,
  };
  return nextEvents;
}

/** Apply a `"keyframe"` insertion or split onto `events`, returning `null` if unchanged. */
function applyKeyframeEdit(
  events: readonly BlockAreaEvent[],
  beat: Beat,
  targetValue: number,
  disappearTime: Beat,
): BlockAreaEvent[] | null {
  const nextEvents = sortedTrackCopy(events);
  let exactIndex = -1;
  for (let index = 0; index < nextEvents.length; index += 1) {
    if (compareBeats(nextEvents[index].startTime, beat) === 0) {
      exactIndex = index;
    }
  }
  if (exactIndex >= 0) {
    const current = nextEvents[exactIndex];
    const startNum = Number(current.start);
    const endNum = Number(current.end);
    const isFlatOrZero =
      startNum === endNum || compareBeats(current.startTime, current.endTime) === 0;
    if (
      Math.abs(startNum - targetValue) <= VALUE_EPSILON &&
      (!isFlatOrZero || Math.abs(endNum - targetValue) <= VALUE_EPSILON)
    ) {
      return null;
    }
    nextEvents[exactIndex] = isFlatOrZero
      ? { ...current, start: targetValue, end: targetValue }
      : { ...current, start: targetValue };
    return nextEvents;
  }

  let previousIndex = -1;
  for (let index = 0; index < nextEvents.length; index += 1) {
    if (compareBeats(nextEvents[index].startTime, beat) < 0) {
      previousIndex = index;
    } else {
      break;
    }
  }
  if (previousIndex >= 0 && compareBeats(nextEvents[previousIndex].endTime, beat) > 0) {
    const current = nextEvents[previousIndex];
    const isFlat = Number(current.start) === Number(current.end);
    const firstPart: BlockAreaEvent = {
      ...current,
      endTime: beatCopy(beat),
      end: targetValue,
    };
    const secondPart: BlockAreaEvent = {
      ...current,
      id: createChartObjectId(),
      startTime: beatCopy(beat),
      start: targetValue,
      end: isFlat ? targetValue : current.end,
    };
    nextEvents.splice(previousIndex, 1, firstPart, secondPart);
    return nextEvents;
  }

  const nextEvent = nextEvents.find((event) => compareBeats(event.startTime, beat) > 0);
  const endTime = nextEvent
    ? beatCopy(nextEvent.startTime)
    : maxBeat(beatCopy(beat), disappearTime);
  nextEvents.push(createConstantEvent(beat, endTime, targetValue));
  nextEvents.sort((a, b) => compareBeats(a.startTime, b.startTime));
  return nextEvents;
}

/**
 * Commit a stage transform pose to the target native noise area in one undo step.
 *
 * When `changedTracks` is omitted, only tracks whose pose value differs from
 * `originPose` (or the current track sample at `beat`) by more than `1e-6` are
 * rewritten.
 */
export function commitNoiseTransform(
  session: EditorSession,
  input: CommitNoiseTransformInput,
): CommitNoiseTransformResult {
  const index = resolveBlockAreaIndex(session.chart, input.areaTarget);
  if (index < 0 || !session.editable) {
    return { ok: false, changed: false, index };
  }
  const areas = session.chart.blockAreaList;
  const area = areas?.[index];
  if (!areas || !area) {
    return { ok: false, changed: false, index: -1 };
  }

  const beat = toBeat(input.beat);
  const tempo = tryCreateTempoMap(session);

  const requestedTracks: readonly BlockAreaEventTrackName[] = input.changedTracks
    ? [...new Set(input.changedTracks)].filter((track) => BLOCK_AREA_EVENT_TRACKS.includes(track))
    : BLOCK_AREA_EVENT_TRACKS;

  let nextArea: BlockArea | null = null;
  for (const trackName of requestedTracks) {
    const field = TRACK_TO_FIELD[trackName];
    const targetValue = input.pose[field];
    if (!Number.isFinite(targetValue)) {
      continue;
    }
    const existingEvents = sortedTrackCopy(area[trackName]);
    if (!input.changedTracks) {
      const reference = input.originPose
        ? input.originPose[field]
        : sampleTrackAtBeat(existingEvents, trackName, area, beat, tempo);
      if (Math.abs(targetValue - reference) <= VALUE_EPSILON) {
        continue;
      }
    }
    const updatedTrack =
      input.mode === "keyframe"
        ? applyKeyframeEdit(existingEvents, beat, targetValue, area.disappearTime)
        : applyCurrentSegmentEdit(existingEvents, beat, targetValue, area.disappearTime, tempo);
    if (!updatedTrack) {
      continue;
    }
    if (!nextArea) {
      nextArea = { ...area };
    }
    nextArea[trackName] = updatedTrack;
  }

  if (!nextArea) {
    return { ok: true, changed: false, index };
  }

  const nextAreas = [...areas];
  nextAreas[index] = nextArea;
  const label = input.label ?? t("editorPanels.noiseTransform.dockLabel");
  const committed = session.commitChart(label, {
    ...session.chart,
    blockAreaList: nextAreas,
  });
  return { ok: committed, changed: committed, index };
}

/** Finalize the active transient drag draft and commit it in one undo step. */
export function commitActiveNoiseTransformDrag(
  session: EditorSession,
  options?: { readonly label?: string; readonly mode?: NoiseTransformCommitMode },
): CommitNoiseTransformResult {
  const snapshot = endNoiseTransformDrag();
  if (!snapshot) {
    return { ok: true, changed: false, index: -1 };
  }
  return commitNoiseTransform(session, {
    areaTarget: snapshot.areaKey,
    beat: snapshot.beat,
    pose: snapshot.pose,
    originPose: snapshot.originPose,
    mode: options?.mode ?? snapshot.commitMode,
    label: options?.label,
  });
}
