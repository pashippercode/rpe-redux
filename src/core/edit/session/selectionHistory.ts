/**
 * Captures and compares the selection state that undo has to restore.
 *
 * Every field is flattened into sorted arrays so equality can be checked
 * without reading the live session, and disabled multi-line fields stay
 * explicit because restoring an entry must also restore the mode that was
 * active.
 */
import { eventList, eventKey } from "../events/eventTracks.ts";
import type { EventSession } from "../events/eventTracks.ts";
import { beatValue, compareBeats, isDenseBeat } from "../../global/chart/timing/beat.ts";
import type { Chart } from "../../global/chart/chart.ts";
import type { HistoryBeatRange } from "./history.ts";
import {
  noiseActiveIntervalKey,
  noiseTrackEventKey,
  normalizeMultiLineMode,
  parseNoiseSelectionKey,
  type EditorSession,
  type EditorFocus,
  type MultiLineMode,
  type SelectionMode,
} from "./session.ts";
import {
  tokensFromLines,
  tokensFromNoiseIndices,
  type LineSelectionToken,
  type NoiseSelectionToken,
} from "../state/lineSelectionTokens.ts";

/** Everything a commit captures around a change so undo can restore it. */
export interface SelectionState {
  lineIndex: number;
  eventLayer: number;
  focus: EditorFocus;
  /** The gesture that produced the selection controls Inspector routing. */
  marqueeSelection?: "notes" | "events" | null;
  /** Whether the active selection is single-object or multi-select intent. */
  selectionMode?: SelectionMode;
  selection: number[];
  eventSelection: string[];
  multiLineSelection: [number, number[]][];
  multiEventSelection: [number, string[]][];
  multiLineEnabled: boolean;
  multiLineMode: MultiLineMode;
  multiLineMerge: boolean;
  multiLineIndices: number[];
  /** The authored expression behind the line list, in written order. */
  multiLineTokens?: LineSelectionToken[];
  /** Optional `#` noise-area index filter used in multi-line noise mode. */
  multiLineNoiseIndices?: number[];
  /** Authored `#` noise-area expression behind `multiLineNoiseIndices`. */
  multiLineNoiseTokens?: NoiseSelectionToken[];
  /** Selected active intervals and transform events in the noise timeline. */
  noiseSelection?: string[];
}

/** Flattens the live selection into a comparable, detached snapshot. */
export function selectionState(session: EditorSession): SelectionState {
  const multiLineSelection = [...(session.multiLineSelection ?? new Map())]
    .filter(([, values]) => values.size > 0)
    .map(([line, values]): [number, number[]] => [
      line,
      [...values].sort((left, right) => left - right),
    ])
    .sort((left, right) => left[0] - right[0]);
  const multiEventSelection = [...(session.multiEventSelection ?? new Map())]
    .filter(([, values]) => values.size > 0)
    .map(([line, values]): [number, string[]] => [line, [...values].sort()])
    .sort((left, right) => left[0] - right[0]);
  return {
    lineIndex: session.lineIndex,
    eventLayer: session.eventLayer,
    focus: session.focus,
    marqueeSelection: session.marqueeSelection,
    selectionMode: session.selectionMode,
    selection: [...session.selection].sort((left, right) => left - right),
    eventSelection: [...session.eventSelection].sort(),
    multiLineSelection,
    multiEventSelection,
    multiLineEnabled: session.multiLineEnabled,
    multiLineMode: session.multiLineMode,
    multiLineMerge: session.multiLineMerge,
    multiLineIndices: [...(session.multiLineIndices ?? [])],
    multiLineTokens: (session.multiLineTokens ?? []).map((token) => ({ ...token })),
    ...(session.multiLineNoiseIndices?.length
      ? { multiLineNoiseIndices: [...session.multiLineNoiseIndices] }
      : {}),
    ...(session.multiLineNoiseTokens?.length
      ? { multiLineNoiseTokens: session.multiLineNoiseTokens.map((token) => ({ ...token })) }
      : {}),
    ...(session.noiseSelection?.size ? { noiseSelection: [...session.noiseSelection].sort() } : {}),
  };
}

/**
 * The beat span covered by one selection snapshot against a chart revision.
 *
 * It reads the selected notes and events directly, so a history entry can keep
 * the edited time even when the object has been deleted from the committed
 * revision. Returns null when the selection addresses no timed object.
 */
export function selectionBeatRange(chart: Chart, state: SelectionState): HistoryBeatRange | null {
  let start = Infinity;
  let end = -Infinity;
  const consider = (item: { startTime?: readonly number[]; endTime?: readonly number[] }): void => {
    if (!item?.startTime || !item?.endTime) {
      return;
    }
    try {
      start = Math.min(start, beatValue(item.startTime));
      end = Math.max(end, beatValue(item.endTime));
    } catch {
      // A malformed selection entry contributes no span instead of hiding the
      // valid objects selected beside it.
    }
  };
  const notesOnLine = (lineIndex: number, indices: readonly number[]): void => {
    const notes = chart.judgeLineList?.[lineIndex]?.notes ?? [];
    for (const index of indices) {
      if (Number.isInteger(index)) {
        consider(notes[index]);
      }
    }
  };
  notesOnLine(state.lineIndex, state.selection);
  for (const [lineIndex, indices] of state.multiLineSelection ?? []) {
    notesOnLine(lineIndex, indices);
  }
  const eventsOnLine = (lineIndex: number, keys: readonly string[]): void => {
    const eventSession: EventSession = {
      chart,
      lineIndex,
      eventLayer: state.eventLayer,
    };
    for (const key of keys) {
      const separator = String(key).lastIndexOf(":");
      if (separator <= 0) {
        continue;
      }
      const index = Number(String(key).slice(separator + 1));
      if (!Number.isInteger(index)) {
        continue;
      }
      consider(eventList(eventSession, String(key).slice(0, separator))[index]);
    }
  };
  eventsOnLine(state.lineIndex, state.eventSelection);
  for (const [lineIndex, keys] of state.multiEventSelection ?? []) {
    eventsOnLine(lineIndex, keys);
  }
  return Number.isFinite(start) && Number.isFinite(end) ? { start, end } : null;
}

/** Index-wise equality of the two index/event-key lists. */
function sameIndices(
  left: readonly (number | string)[],
  right: readonly (number | string)[],
): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/** True when both snapshots describe the same selection and mode. */
export function sameSelection(left: SelectionState, right: SelectionState | undefined): boolean {
  return Boolean(
    right &&
    left.lineIndex === right.lineIndex &&
    left.eventLayer === right.eventLayer &&
    left.focus === right.focus &&
    (left.marqueeSelection ?? null) === (right.marqueeSelection ?? null) &&
    (left.selectionMode ?? "none") === (right.selectionMode ?? "none") &&
    left.multiLineEnabled === right.multiLineEnabled &&
    left.multiLineMode === right.multiLineMode &&
    left.multiLineMerge === right.multiLineMerge &&
    JSON.stringify(left.multiLineIndices ?? []) === JSON.stringify(right.multiLineIndices ?? []) &&
    JSON.stringify(left.multiLineTokens ?? []) === JSON.stringify(right.multiLineTokens ?? []) &&
    JSON.stringify(left.multiLineSelection ?? []) ===
      JSON.stringify(right.multiLineSelection ?? []) &&
    JSON.stringify(left.multiEventSelection ?? []) ===
      JSON.stringify(right.multiEventSelection ?? []) &&
    JSON.stringify(left.multiLineNoiseIndices ?? []) ===
      JSON.stringify(right.multiLineNoiseIndices ?? []) &&
    JSON.stringify(left.multiLineNoiseTokens ?? []) ===
      JSON.stringify(right.multiLineNoiseTokens ?? []) &&
    sameIndices(left.noiseSelection ?? [], right.noiseSelection ?? []) &&
    sameIndices(left.selection, right.selection) &&
    sameIndices(left.eventSelection, right.eventSelection),
  );
}

/**
 * Maps indices from one document to another: an object that survived the edit
 * keeps its selection, and otherwise — when the two documents are parallel —
 * the index itself is the answer.
 */
function remapIndices<T extends object>(
  source: readonly T[],
  target: readonly T[],
  indices: readonly number[],
): number[] {
  const locations = new Map<T, number>(target.map((item, index): [T, number] => [item, index]));
  const ids = new Map<string, number>();
  target.forEach((item, index) => {
    if ("id" in item && typeof item.id === "string") {
      ids.set(item.id, index);
    }
  });
  const sourceItems = new Set(source);
  return indices.flatMap((index) => {
    const item = source[index];
    if (!item) {
      return [];
    }
    const mapped = locations.get(item);
    if (mapped !== undefined) {
      return [mapped];
    }
    if ("id" in item && typeof item.id === "string") {
      const byId = ids.get(item.id);
      return byId === undefined ? [] : [byId];
    }
    return source.length === target.length && target[index] && !sourceItems.has(target[index])
      ? [index]
      : [];
  });
}

/** Find a corresponding line by reference, stable id, or shared child arrays. */
function remapLineIndex(source: Chart, target: Chart, sourceIndex: number): number | null {
  const sourceLine = source.judgeLineList?.[sourceIndex];
  if (!sourceLine) {
    return null;
  }
  const targetIndex = (target.judgeLineList ?? []).findIndex(
    (candidate) =>
      candidate === sourceLine ||
      (sourceLine.id !== undefined && candidate.id === sourceLine.id) ||
      (candidate.notes === sourceLine.notes && candidate.eventLayers === sourceLine.eventLayers),
  );
  return targetIndex >= 0 ? targetIndex : null;
}

/** Find a corresponding noise area by reference, stable id, or parallel replacement index. */
function remapBlockAreaIndex(source: Chart, target: Chart, sourceIndex: number): number | null {
  const sourceAreas = source.blockAreaList ?? [];
  const sourceArea = sourceAreas[sourceIndex];
  if (!sourceArea) {
    return null;
  }
  const targetAreas = target.blockAreaList ?? [];
  const byRef = targetAreas.indexOf(sourceArea);
  if (byRef >= 0) {
    return byRef;
  }
  if (sourceArea.id !== undefined) {
    const byId = targetAreas.findIndex((candidate) => candidate?.id === sourceArea.id);
    return byId >= 0 ? byId : null;
  }
  const sourceSet = new Set(sourceAreas);
  return sourceAreas.length === targetAreas.length &&
    targetAreas[sourceIndex] &&
    !sourceSet.has(targetAreas[sourceIndex])
    ? sourceIndex
    : null;
}

/**
 * Map authored noise-selection tokens onto a revised `blockAreaList`.
 *
 * An unchanged run keeps its authored range/step spelling. When an area is
 * inserted, removed, or reordered, surviving members are emitted as compact
 * tokens so no token can address a different area.
 */
function remapNoiseSelectionTokens(
  source: Chart,
  target: Chart,
  tokens: readonly NoiseSelectionToken[],
): NoiseSelectionToken[] {
  return tokens.flatMap((token): NoiseSelectionToken[] => {
    if (token.kind === "noiseAll") {
      return [{ ...token }];
    }
    if (token.kind === "noise") {
      const mapped = remapBlockAreaIndex(source, target, token.index);
      return mapped === null ? [] : [{ kind: "noise", index: mapped }];
    }
    const start = Math.min(token.start, token.end);
    const end = Math.max(token.start, token.end);
    const step = Math.max(1, Math.floor(token.step));
    const original: number[] = [];
    const mapped: number[] = [];
    for (let index = start; index <= end; index += step) {
      original.push(index);
      const targetIndex = remapBlockAreaIndex(source, target, index);
      if (targetIndex !== null) {
        mapped.push(targetIndex);
      }
    }
    if (
      mapped.length === original.length &&
      mapped.every((value, index) => value === original[index])
    ) {
      return [{ ...token }];
    }
    return tokensFromNoiseIndices(mapped);
  });
}

/** True when two active intervals share the exact same `(startTime, endTime)` beat span. */
function sameIntervalSpan(
  left: { startTime?: readonly number[]; endTime?: readonly number[] } | undefined,
  right: { startTime?: readonly number[]; endTime?: readonly number[] } | undefined,
): boolean {
  return Boolean(
    left &&
    right &&
    isDenseBeat(left.startTime) &&
    isDenseBeat(right.startTime) &&
    isDenseBeat(left.endTime) &&
    isDenseBeat(right.endTime) &&
    compareBeats(left.startTime, right.startTime) === 0 &&
    compareBeats(left.endTime, right.endTime) === 0,
  );
}

/**
 * Remap one group of noise active-interval indices from `sourceIntervals` to `targetIntervals`.
 *
 * Reserves exact object-reference matches first so deleted earlier intervals with
 * identical `(startTime, endTime)` spans cannot steal a surviving interval's slot,
 * then resolves remaining entries by exact beat span (preferring the same index)
 * and finally by parallel replacement index.
 */
function remapActiveIntervalIndices(
  sourceIntervals: readonly { startTime?: readonly number[]; endTime?: readonly number[] }[],
  targetIntervals: readonly { startTime?: readonly number[]; endTime?: readonly number[] }[],
  sourceIndices: readonly number[],
): number[] {
  const usedTargetIndices = new Set<number>();
  const resolved = new Map<number, number>();
  const sortedIndices = [...new Set(sourceIndices)].sort((left, right) => left - right);
  for (const sourceIndex of sortedIndices) {
    const sourceItem = sourceIntervals[sourceIndex];
    if (!sourceItem) {
      continue;
    }
    const byRef = targetIntervals.indexOf(sourceItem);
    if (byRef >= 0 && !usedTargetIndices.has(byRef)) {
      usedTargetIndices.add(byRef);
      resolved.set(sourceIndex, byRef);
    }
  }
  const sourceSet = new Set(sourceIntervals);
  for (const sourceIndex of sortedIndices) {
    if (resolved.has(sourceIndex)) {
      continue;
    }
    const sourceItem = sourceIntervals[sourceIndex];
    if (!sourceItem) {
      continue;
    }
    if (
      sameIntervalSpan(sourceItem, targetIntervals[sourceIndex]) &&
      !usedTargetIndices.has(sourceIndex)
    ) {
      usedTargetIndices.add(sourceIndex);
      resolved.set(sourceIndex, sourceIndex);
      continue;
    }
    const bySpan = targetIntervals.findIndex(
      (candidate, index) =>
        !usedTargetIndices.has(index) && sameIntervalSpan(sourceItem, candidate),
    );
    if (bySpan >= 0) {
      usedTargetIndices.add(bySpan);
      resolved.set(sourceIndex, bySpan);
      continue;
    }
    if (
      sourceIntervals.length === targetIntervals.length &&
      targetIntervals[sourceIndex] &&
      !sourceSet.has(targetIntervals[sourceIndex]) &&
      !usedTargetIndices.has(sourceIndex)
    ) {
      usedTargetIndices.add(sourceIndex);
      resolved.set(sourceIndex, sourceIndex);
    }
  }
  return [...resolved.values()].sort((left, right) => left - right);
}

/** Maps a selection snapshot onto another chart revision by id and position. */
export function remapSelection(
  source: Chart,
  target: Chart,
  state: SelectionState,
): SelectionState {
  const line = source.judgeLineList?.[state.lineIndex];
  const lines = target.judgeLineList ?? [];
  const matching = remapLineIndex(source, target, state.lineIndex) ?? -1;
  const lineIndex =
    matching >= 0 ? matching : Math.max(0, Math.min(state.lineIndex, lines.length - 1));
  const sourceSession = { ...state, chart: source, line };
  const targetSession = { ...state, chart: target, lineIndex, line: lines[lineIndex] };
  const selection = remapIndices(
    line?.notes ?? [],
    targetSession.line?.notes ?? [],
    state.selection,
  );
  const eventSelection: string[] = [];
  const byType = new Map<string, number[]>();
  for (const key of state.eventSelection) {
    const [type, index] = key.split(":");
    if (!byType.has(type)) {
      byType.set(type, []);
    }
    byType.get(type)?.push(Number(index));
  }
  for (const [type, indices] of byType) {
    for (const index of remapIndices(
      eventList(sourceSession, type),
      eventList(targetSession, type),
      indices,
    )) {
      eventSelection.push(eventKey(type, index));
    }
  }
  const multiEventSelection = (state.multiEventSelection ?? []).flatMap(
    ([sourceLineIndex, keys]): [number, string[]][] => {
      const sourceLine = source.judgeLineList?.[sourceLineIndex];
      const targetLineIndex = remapLineIndex(source, target, sourceLineIndex);
      if (!sourceLine || targetLineIndex === null) {
        return [];
      }
      const targetLine = target.judgeLineList?.[targetLineIndex];
      if (!targetLine) {
        return [];
      }
      const sourceSession = {
        ...state,
        chart: source,
        lineIndex: sourceLineIndex,
        line: sourceLine,
      };
      const targetSession = {
        ...state,
        chart: target,
        lineIndex: targetLineIndex,
        line: targetLine,
      };
      const byType = new Map<string, number[]>();
      for (const key of keys) {
        const [type, index] = String(key).split(":");
        if (!byType.has(type)) {
          byType.set(type, []);
        }
        byType.get(type)?.push(Number(index));
      }
      const mapped: string[] = [];
      for (const [type, indices] of byType) {
        for (const index of remapIndices(
          eventList(sourceSession, type),
          eventList(targetSession, type),
          indices,
        )) {
          mapped.push(eventKey(type, index));
        }
      }
      return mapped.length ? [[targetLineIndex, mapped]] : [];
    },
  );
  const multiLineSelection = (state.multiLineSelection ?? []).flatMap(
    ([sourceLineIndex, indices]): [number, number[]][] => {
      const sourceNotes = source.judgeLineList?.[sourceLineIndex]?.notes ?? [];
      const targetLineIndex = remapLineIndex(source, target, sourceLineIndex);
      if (targetLineIndex === null) {
        return [];
      }
      const targetNotes = target.judgeLineList?.[targetLineIndex]?.notes ?? [];
      const mapped = remapIndices(sourceNotes, targetNotes, indices);
      return mapped.length ? [[targetLineIndex, mapped]] : [];
    },
  );
  const multiLineIndices = (state.multiLineIndices ?? []).flatMap((sourceLineIndex) => {
    const targetLineIndex = remapLineIndex(source, target, sourceLineIndex);
    return targetLineIndex === null ? [] : [targetLineIndex];
  });
  // Folder tokens survive a line edit because their members resolve against the
  // new chart. Numeric tokens are remapped line by line so no token can point at
  // a line the edit moved or removed.
  const multiLineTokens = (
    state.multiLineTokens ?? tokensFromLines(state.multiLineIndices ?? [])
  ).flatMap((token): LineSelectionToken[] => {
    if (token.kind === "all") {
      return [{ ...token }];
    }
    if (token.kind === "group") {
      return [{ ...token }];
    }
    if (token.kind === "line") {
      const targetLineIndex = remapLineIndex(source, target, token.line);
      return targetLineIndex === null ? [] : [{ kind: "line", line: targetLineIndex }];
    }
    if (token.kind !== "range") {
      return [{ ...token }];
    }
    const start = Math.min(token.start, token.end);
    const end = Math.max(token.start, token.end);
    const step = Math.max(1, Math.floor(token.step));
    const mapped: number[] = [];
    for (let sourceLineIndex = start; sourceLineIndex <= end; sourceLineIndex += step) {
      const targetLineIndex = remapLineIndex(source, target, sourceLineIndex);
      if (targetLineIndex !== null) {
        mapped.push(targetLineIndex);
      }
    }
    return tokensFromLines(mapped);
  });
  const multiLineNoiseIndices: number[] = [];
  const seenNoiseAreas = new Set<number>();
  for (const sourceAreaIndex of state.multiLineNoiseIndices ?? []) {
    const targetAreaIndex = remapBlockAreaIndex(source, target, sourceAreaIndex);
    if (targetAreaIndex !== null && !seenNoiseAreas.has(targetAreaIndex)) {
      seenNoiseAreas.add(targetAreaIndex);
      multiLineNoiseIndices.push(targetAreaIndex);
    }
  }
  const multiLineNoiseTokens = state.multiLineNoiseTokens
    ? remapNoiseSelectionTokens(source, target, state.multiLineNoiseTokens)
    : undefined;
  const noiseSelectionSet = new Set<string>();
  const activeIntervalsByArea = new Map<
    number,
    { sourceAreaIndex: number; targetAreaIndex: number; indices: number[] }
  >();
  for (const key of state.noiseSelection ?? []) {
    const parsed = parseNoiseSelectionKey(key);
    if (!parsed) {
      continue;
    }
    const targetAreaIndex = remapBlockAreaIndex(source, target, parsed.areaIndex);
    if (targetAreaIndex === null) {
      continue;
    }
    const sourceArea = source.blockAreaList?.[parsed.areaIndex];
    const targetArea = target.blockAreaList?.[targetAreaIndex];
    if (!sourceArea || !targetArea) {
      continue;
    }
    if (parsed.kind === "active") {
      let group = activeIntervalsByArea.get(parsed.areaIndex);
      if (!group) {
        group = { sourceAreaIndex: parsed.areaIndex, targetAreaIndex, indices: [] };
        activeIntervalsByArea.set(parsed.areaIndex, group);
      }
      group.indices.push(parsed.intervalIndex);
      continue;
    }
    for (const eventIndex of remapIndices(
      sourceArea[parsed.track] ?? [],
      targetArea[parsed.track] ?? [],
      [parsed.eventIndex],
    )) {
      noiseSelectionSet.add(noiseTrackEventKey(targetAreaIndex, parsed.track, eventIndex));
    }
  }
  for (const group of activeIntervalsByArea.values()) {
    const sourceIntervals = source.blockAreaList?.[group.sourceAreaIndex]?.activeIntervals ?? [];
    const targetIntervals = target.blockAreaList?.[group.targetAreaIndex]?.activeIntervals ?? [];
    for (const targetIntervalIndex of remapActiveIntervalIndices(
      sourceIntervals,
      targetIntervals,
      group.indices,
    )) {
      noiseSelectionSet.add(noiseActiveIntervalKey(group.targetAreaIndex, targetIntervalIndex));
    }
  }
  const noiseSelection = [...noiseSelectionSet].sort();
  const next: SelectionState = {
    ...state,
    lineIndex,
    selection,
    eventSelection,
    multiLineSelection,
    multiEventSelection,
    multiLineIndices,
    multiLineTokens,
  };
  if (multiLineNoiseIndices.length > 0) {
    next.multiLineNoiseIndices = multiLineNoiseIndices;
  } else {
    delete next.multiLineNoiseIndices;
  }
  if (multiLineNoiseTokens?.length) {
    next.multiLineNoiseTokens = multiLineNoiseTokens;
  } else {
    delete next.multiLineNoiseTokens;
  }
  if (noiseSelection.length > 0) {
    next.noiseSelection = noiseSelection;
  } else {
    delete next.noiseSelection;
  }
  return next;
}

/** Applies a snapshot back onto a session, dropping indices the chart lost. */
export function restoreSelection(session: EditorSession, state: SelectionState): void {
  session.lineIndex = Math.max(
    0,
    Math.min(state.lineIndex, (session.chart.judgeLineList?.length ?? 0) - 1),
  );
  session.eventLayer = state.eventLayer;
  session.focus = state.focus;
  session.marqueeSelection = state.marqueeSelection ?? null;
  const hasSelection =
    state.selection.length > 0 ||
    state.eventSelection.length > 0 ||
    state.multiLineSelection.some(([, values]) => values.length > 0) ||
    state.multiEventSelection.some(([, values]) => values.length > 0);
  session.selectionMode = state.selectionMode ?? (hasSelection ? "single" : "none");
  session.selection = new Set(state.selection.filter((index) => session.notes[index]));
  session.multiLineSelection = new Map(
    (state.multiLineSelection ?? [])
      .map(([lineIndex, indices]): [number, Set<number>] => [
        lineIndex,
        new Set(
          indices.filter((index) => session.chart.judgeLineList?.[lineIndex]?.notes?.[index]),
        ),
      ])
      .filter(([, values]) => values.size),
  );
  session.eventSelection = new Set(
    state.eventSelection.filter((key) => {
      const [type, index] = key.split(":");
      return eventList(session, type)[Number(index)];
    }),
  );
  session.multiEventSelection = new Map(
    (state.multiEventSelection ?? [])
      .map(([lineIndex, keys]): [number, Set<string>] => [
        lineIndex,
        new Set(
          keys.filter((key) => {
            const [type, index] = String(key).split(":");
            const line = session.chart.judgeLineList?.[lineIndex];
            const lineSession: EventSession = {
              chart: session.chart,
              lineIndex,
              eventLayer: session.eventLayer,
            };
            return line && eventList(lineSession, type)[Number(index)];
          }),
        ),
      ])
      .filter(([, keys]) => keys.size),
  );
  session.multiLineEnabled = state.multiLineEnabled ?? false;
  session.multiLineMode = normalizeMultiLineMode(state.multiLineMode);
  session.multiLineMerge = state.multiLineMerge ?? true;
  session.multiLineTokens = [
    ...(state.multiLineTokens ?? tokensFromLines(state.multiLineIndices ?? [])),
  ];
  session.multiLineIndices = [...(state.multiLineIndices ?? [])];
  session.multiLineNoiseIndices = [...(state.multiLineNoiseIndices ?? [])];
  session.multiLineNoiseTokens = (state.multiLineNoiseTokens ?? []).map((token) => ({ ...token }));
  const areas = session.chart.blockAreaList ?? [];
  session.noiseSelection = new Set(
    (state.noiseSelection ?? []).filter((key) => {
      const parsed = parseNoiseSelectionKey(key);
      if (!parsed) {
        return false;
      }
      const area = areas[parsed.areaIndex];
      if (!area) {
        return false;
      }
      if (parsed.kind === "active") {
        return Boolean(area.activeIntervals?.[parsed.intervalIndex]);
      }
      return Boolean(area[parsed.track]?.[parsed.eventIndex]);
    }),
  );
  session.normalizeMultiLine();
  session.multiLineEnabled =
    session.multiLineMode === "noise"
      ? Boolean(state.multiLineEnabled)
      : session.multiLineIndices.length > 1;
}
