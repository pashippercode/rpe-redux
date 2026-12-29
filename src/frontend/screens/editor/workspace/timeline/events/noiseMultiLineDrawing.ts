/**
 * Renders the single-area and multi-area native noise (`blockAreaList`) event
 * timeline onto the event canvas stack.
 *
 * Owns panel/column layout computation, per-frame hit-rect capture, transient
 * drag-preview offsets, ready-flash diagonal hatching, easing curves, and the
 * two-row header chrome. Pointer mutations and undo commits live in
 * `eventInteraction.ts`, which shares this module's geometry and hit state.
 */
/* eslint-disable max-lines -- single/multi noise layout, ready-flash bars, easing curves, and hit rects share one canvas pass. */
import {
  isBlockAreaInverted,
  isUnitSizeNoiseArea,
  type BlockArea,
  type BlockAreaEvent,
  type BlockAreaEventTrackName,
} from "../../../../../../core/global/chart/noise/blockArea.ts";
import { formatNoiseAreaLabel } from "../../../../../../core/global/chart/noise/blockAreaTracks.ts";
import { blockAreaColor } from "../../../../../../core/global/chart/noise/blockAreaColor.ts";
import { DEFAULT_NOISE_PREVIEW_COLOR_HEX } from "../../../../../../core/global/chart/noise/blockAreaFactory.ts";
import { resolveReadyFlashSeconds } from "../../../../../../core/global/chart/noise/readyFlash.ts";
import {
  beatValue,
  isBeat,
  maxBeat,
  minBeat,
  type Beat,
} from "../../../../../../core/global/chart/timing/beat.ts";
import {
  clampMultiLineWindowWidth,
  MULTI_LINE_WINDOW_WIDTH_DEFAULT,
  multiLineWidthRatio,
  panelGap as corePanelGap,
  panelStride as corePanelStride,
  panelWidth as corePanelWidth,
  viewportOffset as coreViewportOffset,
  visiblePanelRange as coreVisiblePanelRange,
  type TimelinePanelLayout,
} from "../../../../../../core/edit/timeline/timelineCoordinates.ts";
import { eventChains, type EventChain } from "../../../../../../core/edit/timeline/eventChains.ts";
import { eventValueNumber } from "../../../../../../core/edit/timeline/model.ts";
import {
  blockAreaSelectionKey,
  getSelectedBlockArea,
} from "../../../../../../core/edit/noise/blockAreaSelection.ts";
import {
  NOISE_TIMELINE_TRACKS,
  noiseActiveIntervalKey,
  noiseTrackEventKey,
  type NoiseTimelineTrackId,
} from "../../../../../../core/edit/session/session.ts";
import { editorMultiLineNoiseTracks } from "../../../../../../core/edit/state/publishedValues.ts";
import { bezier, easing } from "../../../../../../core/utils/easing.ts";
import { t } from "../../../../../../i18n/index.ts";
import {
  fallbackCanvasPixelRatio,
  measureCanvas,
  prepareCanvas,
} from "../../../canvas/canvas2d.ts";
import { fitNumericText } from "../../../canvas/numericText.ts";
import {
  readCanvasPalette,
  rgbChannels,
  type CanvasPalette,
  type CanvasRgb,
} from "../../../canvas/palette.ts";
import { CANVAS_FONT_FAMILY, canvasFont, canvasTypePx } from "../../../canvas/text.ts";
import { BACKGROUND_GRID, gridBatchKey, strokeVerticalGrid } from "../drawing/gridDrawing.ts";
import type { TimelineEventDrawingReceiver } from "../drawing/timelineReceiver.ts";
import { drawProposalBeatBands } from "../proposal/proposalBands.ts";
import { createVerticalAtBeat } from "./eventRenderCache.ts";

/** Total height in CSS pixels of the two-row header in single-noise mode. */
export const NOISE_SINGLE_HEADER_HEIGHT = 42;
/** Total height in CSS pixels of the two-row header in multi-noise mode. */
export const NOISE_MULTI_HEADER_HEIGHT = 42;

const HEADER_TOP = 22;
const HEADER_BOTTOM = 20;
const GAP_RATIO = 0.04;
const ACTIVE_RATIO = 0.72;
const DEFAULT_BAR_RATIO = 0.82;
const FALLBACK_RGB: CanvasRgb = [255, 84, 84];
const WARNING_RGB: CanvasRgb = [245, 158, 11];
const FLASH_STEP = 6;
const MIN_DRAW_BAR_HEIGHT = 6;

/** Pending two-step placement anchor inside the native noise-area timeline. */
export interface NoisePendingPlacement {
  readonly areaIndex: number;
  readonly areaKey: string;
  readonly track: NoiseTimelineTrackId;
  readonly beat: Beat;
  readonly inst: boolean;
}

/** Horizontal column geometry for one rendered track inside a noise panel. */
export interface NoiseTrackColumnLayout {
  readonly track: NoiseTimelineTrackId;
  readonly left: number;
  readonly width: number;
  readonly barX: number;
  readonly barWidth: number;
  readonly isUnitSizeBox: boolean;
}

/** Screen-space layout and metadata for one visible noise-area panel. */
export interface NoisePanelLayout {
  readonly panelIndex: number;
  readonly areaIndex: number;
  readonly areaKey: string;
  readonly area: BlockArea;
  readonly left: number;
  readonly width: number;
  readonly headerHeight: number;
  readonly columns: readonly NoiseTrackColumnLayout[];
  readonly selected: boolean;
}

/** Hit-testable screen rectangle recorded for an active interval or track event. */
export type NoiseTimelineHitRect =
  | {
      readonly kind: "active";
      readonly key: string;
      readonly areaIndex: number;
      readonly areaKey: string;
      readonly intervalIndex: number;
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly startBeat: number;
      readonly endBeat: number;
    }
  | {
      readonly kind: "event";
      readonly key: string;
      readonly areaIndex: number;
      readonly areaKey: string;
      readonly track: BlockAreaEventTrackName;
      readonly eventIndex: number;
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly startBeat: number;
      readonly endBeat: number;
    };

/** Transient drag preview applied while moving or resizing noise timeline items. */
export interface NoiseDragPreviewState {
  readonly kind: "move" | "startTime" | "endTime";
  readonly targets: ReadonlySet<string>;
  readonly deltaBeats: number;
}

type NoiseLayoutReceiver = Pick<TimelineEventDrawingReceiver, "getSession"> & {
  readonly viewport: Pick<
    TimelineEventDrawingReceiver["viewport"],
    "eventBarWidth" | "eventInset" | "multiLineScroll"
  > & { readonly multiLineWindowWidth?: number };
};

interface NoiseDrawFrame {
  readonly receiver: TimelineEventDrawingReceiver;
  readonly ctx: CanvasRenderingContext2D;
  readonly height: number;
  readonly verticalAt: (beat: number) => number;
  readonly palette: CanvasPalette;
  readonly warningRgb: CanvasRgb;
  readonly preview: NoiseDragPreviewState | null;
  readonly selection: ReadonlySet<string>;
  readonly hitRects: NoiseTimelineHitRect[];
  readonly showCurves: boolean;
  readonly baseValueFont: number;
}

interface ProjectedEvent {
  readonly eventIndex: number;
  readonly key: string;
  readonly event: BlockAreaEvent;
  readonly startBeat: number;
  readonly endBeat: number;
  readonly previewStart: number;
  readonly previewEnd: number;
  readonly startY: number;
  readonly endY: number;
  readonly startNum: number;
  readonly endNum: number;
  readonly selected: boolean;
  chainId: number;
}

const dragPreviews = new WeakMap<object, NoiseDragPreviewState | null>();
const hitRectStore = new WeakMap<object, NoiseTimelineHitRect[]>();
const EMPTY_RECTS: readonly NoiseTimelineHitRect[] = Object.freeze([]);

export { isUnitSizeNoiseArea };

/** Store or clear the active drag preview for a timeline receiver. */
export function setNoiseDragPreview(owner: object, preview: NoiseDragPreviewState | null): void {
  dragPreviews.set(owner, preview);
}

/** Read the active drag preview for a timeline receiver, or `null` when idle. */
export function getNoiseDragPreview(owner: object): NoiseDragPreviewState | null {
  return dragPreviews.get(owner) ?? null;
}

/** Return the hit rectangles recorded by the latest noise timeline draw pass. */
export function getNoiseHitRects(owner: object): readonly NoiseTimelineHitRect[] {
  return hitRectStore.get(owner) ?? EMPTY_RECTS;
}

const rgba = (rgb: CanvasRgb, alpha: number): string =>
  `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${Math.max(0, Math.min(1, alpha))})`;

/** Resolve a beat triple or finite numeric beat value, returning `null` when invalid. */
function readNoiseBeatValue(value: unknown): number | null {
  if (isBeat(value)) {
    return beatValue(value);
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  return null;
}

/** Resolve ready-flash lead seconds via the shared core single source of truth. */
export function resolveNoiseReadyFlashSeconds(value: unknown): number {
  return resolveReadyFlashSeconds(value);
}

/** Clamp a bar vertical span to the visible field with a clickable minimum height. */
function projectVisibleBarSpan(
  startY: number,
  endY: number,
  fieldTop: number,
  height: number,
): { readonly y: number; readonly h: number } | null {
  const rawTop = Math.min(startY, endY);
  const rawBottom = Math.max(startY, endY);
  if (rawBottom < fieldTop || rawTop > height) {
    return null;
  }
  const clippedTop = Math.max(fieldTop, rawTop);
  const clippedBottom = Math.min(height, rawBottom);
  const rawHeight = clippedBottom - clippedTop;
  if (rawHeight >= MIN_DRAW_BAR_HEIGHT) {
    return { y: clippedTop, h: rawHeight };
  }
  const targetHeight = Math.min(MIN_DRAW_BAR_HEIGHT, Math.max(0, height - fieldTop));
  if (targetHeight <= 0) {
    return null;
  }
  const center = (clippedTop + clippedBottom) / 2;
  const y = Math.max(fieldTop, Math.min(height - targetHeight, center - targetHeight / 2));
  return { y, h: targetHeight };
}

function resolveVisibleTracks(
  visibleTracks?: readonly NoiseTimelineTrackId[],
): readonly NoiseTimelineTrackId[] {
  const source = visibleTracks !== undefined ? visibleTracks : editorMultiLineNoiseTracks.get();
  if (!source.length) {
    return [];
  }
  const allowed = new Set<NoiseTimelineTrackId>(source);
  const ordered = NOISE_TIMELINE_TRACKS.filter((track) => allowed.has(track));
  return ordered;
}

function panelLayoutOf(
  viewport: NoiseLayoutReceiver["viewport"],
  count: number,
  single: boolean,
): { layout: TimelinePanelLayout; scroll: number } {
  const win = clampMultiLineWindowWidth(
    typeof viewport.multiLineWindowWidth === "number"
      ? viewport.multiLineWindowWidth
      : MULTI_LINE_WINDOW_WIDTH_DEFAULT,
  );
  const raw = viewport.multiLineScroll;
  const scroll = typeof raw === "number" ? raw : Number(raw?.events) || 0;
  return {
    layout: {
      active: !single && count > 1,
      count: Math.max(1, count),
      widthRatio: multiLineWidthRatio(win, GAP_RATIO),
      gapRatio: GAP_RATIO,
      gapMinimum: 0,
    },
    scroll,
  };
}

function buildColumns(
  left: number,
  contentWidth: number,
  tracks: readonly NoiseTimelineTrackId[],
  single: boolean,
  barRatio: number,
  isUnitSizeBox: boolean,
): NoiseTrackColumnLayout[] {
  if (!tracks.length || contentWidth <= 0) {
    return [];
  }
  const hasActive = tracks.includes("active");
  const eventCount = hasActive ? tracks.length - 1 : tracks.length;
  const activeW = hasActive
    ? eventCount === 0
      ? contentWidth
      : Math.min(contentWidth, Math.max(16, Math.min(single ? 30 : 24, contentWidth * 0.12)))
    : 0;
  const eventW = eventCount > 0 ? Math.max(0, contentWidth - activeW) / eventCount : 0;
  let x = left;
  return tracks.map((track) => {
    const isActive = track === "active";
    const width = isActive ? activeW : eventW;
    const barWidth = Math.max(0, width * (isActive ? ACTIVE_RATIO : barRatio));
    const col: NoiseTrackColumnLayout = {
      track,
      left: x,
      width,
      barX: x + (width - barWidth) / 2,
      barWidth,
      isUnitSizeBox,
    };
    x += width;
    return col;
  });
}

/**
 * Compute screen-space layouts for all visible noise-area panels in the current
 * `single` or `multi` noise timeline frame.
 */
export function computeNoisePanelLayouts(
  receiver: NoiseLayoutReceiver,
  canvasWidth: number,
  visibleTracks?: readonly NoiseTimelineTrackId[],
): NoisePanelLayout[] {
  const session = receiver.getSession();
  const areas = session.chart.blockAreaList;
  const indices = session.targetNoiseIndices;
  if (
    (session.noiseMode !== "single" && session.noiseMode !== "multi") ||
    canvasWidth <= 0 ||
    !areas?.length ||
    !indices.length
  ) {
    return [];
  }
  const single = session.noiseMode === "single";
  const tracks = resolveVisibleTracks(visibleTracks);
  const headerHeight = single ? NOISE_SINGLE_HEADER_HEIGHT : NOISE_MULTI_HEADER_HEIGHT;
  const selectedKey = getSelectedBlockArea(session.chart)?.key ?? null;
  const barRatio = Math.max(
    0.35,
    Math.min(1, receiver.viewport.eventBarWidth ?? DEFAULT_BAR_RATIO),
  );
  const { layout, scroll } = panelLayoutOf(receiver.viewport, indices.length, single);
  const width = single ? canvasWidth : corePanelWidth(canvasWidth, layout);
  const stride = single ? width : corePanelStride(canvasWidth, layout);
  const offset = single ? 0 : coreViewportOffset(canvasWidth, layout, scroll);
  const [first, last] = single ? [0, 0] : coreVisiblePanelRange(canvasWidth, layout, scroll);
  const inset = receiver.viewport.eventInset(width);
  const contentWidth = Math.max(1, width - inset * 2);
  const panels: NoisePanelLayout[] = [];
  for (let panelIndex = first; panelIndex <= last; panelIndex += 1) {
    const areaIndex = indices[panelIndex];
    const area = areaIndex === undefined ? undefined : areas[areaIndex];
    if (areaIndex === undefined || !area) {
      continue;
    }
    const left = single ? 0 : panelIndex * stride - offset;
    const areaKey = blockAreaSelectionKey(area, areaIndex);
    panels.push({
      panelIndex,
      areaIndex,
      areaKey,
      area,
      left,
      width,
      headerHeight,
      columns: buildColumns(
        left + inset,
        contentWidth,
        tracks,
        single,
        barRatio,
        isUnitSizeNoiseArea(area),
      ),
      selected: selectedKey !== null && selectedKey === areaKey,
    });
  }
  return panels;
}

function findSpan<T extends { readonly left: number; readonly width: number }>(
  items: readonly T[],
  x: number,
  fromEnd: boolean,
): T | null {
  const step = fromEnd ? -1 : 1;
  const start = fromEnd ? items.length - 1 : 0;
  for (let i = start; i >= 0 && i < items.length; i += step) {
    const item = items[i];
    if (item && x >= item.left && x < item.left + item.width) {
      return item;
    }
  }
  for (let i = start; i >= 0 && i < items.length; i += step) {
    const item = items[i];
    if (item && x >= item.left && x <= item.left + item.width) {
      return item;
    }
  }
  return null;
}

/** Hit-test one canvas-local point against the current noise panel layouts. */
export function hitTestNoisePanelColumn(
  layouts: readonly NoisePanelLayout[],
  point: { readonly x: number; readonly y: number },
): {
  readonly panel: NoisePanelLayout;
  readonly column: NoiseTrackColumnLayout | null;
  readonly inHeader: boolean;
} | null {
  const panel = findSpan(layouts, point.x, true);
  if (!panel) {
    return null;
  }
  return {
    panel,
    column: findSpan(panel.columns, point.x, false),
    inHeader: point.y >= 0 && point.y < panel.headerHeight,
  };
}

function resolveAreaRgb(area: BlockArea, palette: CanvasPalette): CanvasRgb {
  const parsed = blockAreaColor(area.color);
  if (parsed) {
    return [Math.round(parsed[0] * 255), Math.round(parsed[1] * 255), Math.round(parsed[2] * 255)];
  }
  return (
    rgbChannels(DEFAULT_NOISE_PREVIEW_COLOR_HEX) ?? rgbChannels(palette.bottomValue) ?? FALLBACK_RGB
  );
}

function applyPreview(
  start: number,
  end: number,
  key: string,
  preview: NoiseDragPreviewState | null,
): { start: number; end: number } {
  if (!preview || !preview.deltaBeats || !preview.targets.has(key)) {
    return { start, end };
  }
  if (preview.kind === "move") {
    return { start: start + preview.deltaBeats, end: end + preview.deltaBeats };
  }
  if (preview.kind === "startTime") {
    return { start: Math.min(start + preview.deltaBeats, end), end };
  }
  return { start, end: Math.max(end + preview.deltaBeats, start) };
}

function drawSelectionBox(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  palette: CanvasPalette,
): void {
  ctx.save();
  ctx.fillStyle = palette.selectionEventsFill;
  ctx.globalAlpha = 0.26;
  ctx.fillRect(x, y, w, h);
  ctx.globalAlpha = 1;
  ctx.strokeStyle = palette.selectionEventsStroke;
  ctx.lineWidth = 2;
  ctx.strokeRect(x + 1, y + 1, Math.max(0, w - 2), Math.max(0, h - 2));
  ctx.restore();
}

function drawReadyFlash(
  ctx: CanvasRenderingContext2D,
  x: number,
  top: number,
  w: number,
  h: number,
  rgb: CanvasRgb,
): void {
  if (w <= 0 || h <= 0) {
    return;
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, top, w, h);
  ctx.clip();
  ctx.fillStyle = rgba(rgb, 0.2);
  ctx.fillRect(x, top, w, h);
  ctx.strokeStyle = rgba(rgb, 0.58);
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  for (let offset = -h; offset <= w + h; offset += FLASH_STEP) {
    ctx.moveTo(x + offset, top + h);
    ctx.lineTo(x + offset + h, top);
  }
  ctx.stroke();
  ctx.fillStyle = rgba(rgb, 0.72);
  ctx.fillRect(x, top + h - 1, w, 1);
  ctx.restore();
}

function drawActiveColumn(
  frame: NoiseDrawFrame,
  panel: NoisePanelLayout,
  col: NoiseTrackColumnLayout,
  areaRgb: CanvasRgb,
): void {
  const { ctx, height, verticalAt, warningRgb, palette, preview, selection, hitRects } = frame;
  const fieldTop = panel.headerHeight;
  ctx.fillStyle = rgba(areaRgb, 0.1);
  ctx.fillRect(col.left, fieldTop, col.width, Math.max(0, height - fieldTop));
  const intervals = panel.area.activeIntervals;
  if (!Array.isArray(intervals) || !intervals.length) {
    return;
  }
  const tempo = frame.receiver.viewport.tempo;
  for (let i = 0; i < intervals.length; i += 1) {
    const iv = intervals[i];
    const startVal = iv ? readNoiseBeatValue(iv.startTime) : null;
    const endVal = iv ? readNoiseBeatValue(iv.endTime) : null;
    if (!iv || startVal === null || endVal === null) {
      continue;
    }
    const rawStart = Math.min(startVal, endVal);
    const rawEnd = Math.max(startVal, endVal);
    const key = noiseActiveIntervalKey(panel.areaIndex, i);
    const p = applyPreview(rawStart, rawEnd, key, preview);
    const selected = selection.has(key);
    const rawTop = verticalAt(p.end);
    const rawBottom = verticalAt(p.start);
    const flashSec = resolveNoiseReadyFlashSeconds(iv.readyFlash);
    if (flashSec > 0 && col.barWidth > 0) {
      const fTop = Math.max(fieldTop, rawBottom);
      const fBottom = Math.min(
        height,
        verticalAt(tempo.beat(Math.max(0, tempo.seconds(p.start) - flashSec))),
      );
      if (fBottom > fTop) {
        drawReadyFlash(ctx, col.barX, fTop, col.barWidth, fBottom - fTop, warningRgb);
      }
    }
    if (col.barWidth <= 0) {
      continue;
    }
    const span = projectVisibleBarSpan(rawBottom, rawTop, fieldTop, height);
    if (!span) {
      continue;
    }
    const { y, h } = span;
    ctx.save();
    ctx.fillStyle = rgba(areaRgb, selected ? 0.64 : 0.48);
    ctx.fillRect(col.barX, y, col.barWidth, h);
    ctx.fillStyle = rgba(areaRgb, 0.95);
    ctx.fillRect(col.barX, y, Math.min(2, col.barWidth), h);
    if (rawTop >= fieldTop) {
      ctx.fillRect(col.barX, y, col.barWidth, 1.5);
    }
    if (isBlockAreaInverted(panel.area) && col.barWidth >= 6 && h >= 8) {
      ctx.strokeStyle = rgba(areaRgb, 0.92);
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(col.barX + 1.5, y + 1.5, col.barWidth - 3, h - 3);
    }
    ctx.restore();
    if (selected) {
      drawSelectionBox(ctx, col.barX, y, col.barWidth, h, palette);
    }
    hitRects.push({
      kind: "active",
      key,
      areaIndex: panel.areaIndex,
      areaKey: panel.areaKey,
      intervalIndex: i,
      x: col.barX,
      y,
      width: col.barWidth,
      height: h,
      startBeat: rawStart,
      endBeat: rawEnd,
    });
  }
}

function formatTrackValue(
  value: number,
  track: BlockAreaEventTrackName,
  isUnitSizeBox: boolean,
  withUnit: boolean,
): string {
  const num =
    Math.abs(value - Math.round(value)) < 0.005
      ? String(Math.round(value))
      : value.toFixed(2).replace(/\.?0+$/, "");
  if (!withUnit) {
    return num;
  }
  if (track === "rotateEvents") {
    return `${num}°`;
  }
  if (track === "scaleXEvents" || track === "scaleYEvents") {
    return isUnitSizeBox ? `${num}px` : `${num}×`;
  }
  return num;
}

function fitValue(
  ctx: CanvasRenderingContext2D,
  value: number,
  track: BlockAreaEventTrackName,
  isUnitSizeBox: boolean,
  maxWidth: number,
): string {
  if (!Number.isFinite(value) || maxWidth <= 8) {
    return "";
  }
  const measure = (text: string): number => ctx.measureText(text).width;
  const full = formatTrackValue(value, track, isUnitSizeBox, true);
  if (measure(full) <= maxWidth) {
    return full;
  }
  const fitted = fitNumericText(full, maxWidth, measure);
  return measure(fitted) <= maxWidth
    ? fitted
    : fitNumericText(formatTrackValue(value, track, isUnitSizeBox, false), maxWidth, measure);
}

const trackChainCache = new WeakMap<
  readonly BlockAreaEvent[],
  Map<number, EventChain<BlockAreaEvent>>
>();

function fullTrackChainMap(
  events: readonly BlockAreaEvent[],
): Map<number, EventChain<BlockAreaEvent>> {
  const cached = trackChainCache.get(events);
  if (cached) {
    return cached;
  }
  const map = new Map<number, EventChain<BlockAreaEvent>>();
  for (const chain of eventChains(events)) {
    for (const entry of chain.entries) {
      map.set(entry.index, chain);
    }
  }
  trackChainCache.set(events, map);
  return map;
}

function drawCurve(
  ctx: CanvasRenderingContext2D,
  entry: ProjectedEvent,
  range: { min: number; max: number } | undefined,
  barX: number,
  barW: number,
  fieldTop: number,
  height: number,
  color: string,
): void {
  if (!range || !Number.isFinite(entry.startNum) || !Number.isFinite(entry.endNum)) {
    return;
  }
  const span = range.max - range.min;
  const pad = Math.min(4, Math.max(2, barW * 0.1));
  const plotLeft = barX + pad;
  const plotW = Math.max(1, barW - pad * 2);
  const { event, startY, endY } = entry;
  const steps =
    entry.startNum === entry.endNum || (!event.bezier && (event.easingType ?? 1) === 1) ? 1 : 20;
  ctx.save();
  ctx.beginPath();
  ctx.rect(barX, fieldTop, barW, Math.max(0, height - fieldTop));
  ctx.clip();
  ctx.strokeStyle = color;
  ctx.lineWidth = entry.selected ? 2 : 1.35;
  ctx.beginPath();
  for (let s = 0; s <= steps; s += 1) {
    const p = s / steps;
    const e =
      p === 0 || p === 1
        ? p
        : event.bezier
          ? bezier(p, event.bezierPoints ?? [])
          : easing(p, event.easingType, event.easingLeft ?? 0, event.easingRight ?? 1);
    const val = entry.startNum + (entry.endNum - entry.startNum) * e;
    const x = plotLeft + (span > 0.01 ? (val - range.min) / span : 0.5) * plotW;
    const y = startY + (endY - startY) * p;
    if (s === 0) {
      ctx.moveTo(x, y);
    } else {
      ctx.lineTo(x, y);
    }
  }
  ctx.stroke();
  ctx.restore();
}

function drawTrackColumn(
  frame: NoiseDrawFrame,
  panel: NoisePanelLayout,
  col: NoiseTrackColumnLayout,
  track: BlockAreaEventTrackName,
  areaRgb: CanvasRgb,
): void {
  const events = panel.area[track];
  if (!Array.isArray(events) || !events.length || col.barWidth <= 0) {
    return;
  }
  const { ctx, height, verticalAt, palette, preview, selection, hitRects, showCurves } = frame;
  const fieldTop = panel.headerHeight;
  const visible: ProjectedEvent[] = [];
  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    const startVal = ev ? readNoiseBeatValue(ev.startTime) : null;
    const endVal = ev ? readNoiseBeatValue(ev.endTime) : null;
    if (!ev || startVal === null || endVal === null) {
      continue;
    }
    const startBeat = Math.min(startVal, endVal);
    const endBeat = Math.max(startVal, endVal);
    const key = noiseTrackEventKey(panel.areaIndex, track, i);
    const p = applyPreview(startBeat, endBeat, key, preview);
    const endY = verticalAt(p.end);
    const startY = verticalAt(p.start);
    if (Math.max(startY, endY) < fieldTop || Math.min(startY, endY) > height) {
      continue;
    }
    visible.push({
      eventIndex: i,
      key,
      event: ev,
      startBeat,
      endBeat,
      previewStart: p.start,
      previewEnd: p.end,
      startY,
      endY,
      startNum: eventValueNumber(ev.start),
      endNum: eventValueNumber(ev.end),
      selected: selection.has(key),
      chainId: -1,
    });
  }
  if (!visible.length) {
    return;
  }
  const chainMap = fullTrackChainMap(events);
  for (const entry of visible) {
    const span = projectVisibleBarSpan(entry.startY, entry.endY, fieldTop, height);
    if (!span) {
      continue;
    }
    const { y, h } = span;
    const hookedTint =
      entry.event.inst && palette.eventHookedFill
        ? (rgbChannels(palette.eventHookedFill) ?? areaRgb)
        : areaRgb;
    ctx.save();
    ctx.fillStyle = rgba(hookedTint, entry.selected ? 0.5 : 0.34);
    ctx.fillRect(col.barX, y, col.barWidth, h);
    ctx.strokeStyle = rgba(hookedTint, isBlockAreaInverted(panel.area) ? 0.84 : 0.68);
    ctx.lineWidth = 1;
    if (isBlockAreaInverted(panel.area)) {
      ctx.setLineDash([4, 3]);
    }
    ctx.strokeRect(col.barX + 0.5, y + 0.5, Math.max(0, col.barWidth - 1), Math.max(0, h - 1));
    ctx.restore();
    if (showCurves && col.barWidth >= 20 && h >= 8) {
      const chain = chainMap.get(entry.eventIndex);
      const fallbackRange =
        Number.isFinite(entry.startNum) && Number.isFinite(entry.endNum)
          ? {
              min: Math.min(entry.startNum, entry.endNum),
              max: Math.max(entry.startNum, entry.endNum),
            }
          : undefined;
      drawCurve(
        ctx,
        entry,
        chain ?? fallbackRange,
        col.barX,
        col.barWidth,
        fieldTop,
        height,
        entry.selected ? palette.eventSelectedStroke : rgba(areaRgb, 0.9),
      );
    }
    if (entry.selected) {
      drawSelectionBox(ctx, col.barX, y, col.barWidth, h, palette);
    }
    hitRects.push({
      kind: "event",
      key: entry.key,
      areaIndex: panel.areaIndex,
      areaKey: panel.areaKey,
      track,
      eventIndex: entry.eventIndex,
      x: col.barX,
      y,
      width: col.barWidth,
      height: h,
      startBeat: entry.startBeat,
      endBeat: entry.endBeat,
    });
  }
  if (col.barWidth < 18) {
    return;
  }
  const fontPx =
    col.barWidth >= 42 ? frame.baseValueFont : Math.max(9, Math.min(frame.baseValueFont, 10));
  ctx.save();
  ctx.font = `${fontPx}px ${CANVAS_FONT_FAMILY}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  const cx = col.barX + col.barWidth / 2;
  const maxW = Math.max(8, col.barWidth - 4);
  for (const entry of visible) {
    const top = Math.max(fieldTop, entry.endY);
    const spanH = Math.min(height, entry.startY) - top;
    if (spanH < 14 && !entry.selected) {
      continue;
    }
    const drawChip = (text: string, y: number, color: string): void => {
      if (!text) {
        return;
      }
      if (entry.selected) {
        const cw = Math.min(
          col.barWidth + 8,
          Math.max(12, Math.ceil(ctx.measureText(text).width) + 6),
        );
        ctx.fillStyle = palette.surface;
        ctx.fillRect(cx - cw / 2, y - 10, cw, 12);
      }
      ctx.fillStyle = color;
      ctx.fillText(text, cx, y);
    };
    const endTxt = fitValue(ctx, entry.endNum, track, col.isUnitSizeBox, maxW);
    const startTxt = fitValue(ctx, entry.startNum, track, col.isUnitSizeBox, maxW);
    if (spanH > 26) {
      const topY = Math.min(
        Math.min(height, entry.startY) - 14,
        Math.max(fieldTop + 12, entry.endY + 12),
      );
      drawChip(endTxt, topY, entry.endY < fieldTop ? palette.topValue : palette.foreground);
      drawChip(startTxt, entry.startY - 4, palette.foreground);
    } else if (spanH >= 14) {
      drawChip(
        entry.startNum === entry.endNum ? startTxt : endTxt,
        top + spanH / 2 + 4,
        palette.foreground,
      );
    }
  }
  ctx.restore();
}

function drawLightningBolt(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  color: string,
): void {
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(cx + 1.5, cy - 6.5);
  ctx.lineTo(cx - 3.8, cy + 0.6);
  ctx.lineTo(cx - 0.1, cy + 0.6);
  ctx.lineTo(cx - 1.5, cy + 6.5);
  ctx.lineTo(cx + 3.8, cy - 0.6);
  ctx.lineTo(cx + 0.1, cy - 0.6);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function trackLabel(ctx: CanvasRenderingContext2D, col: NoiseTrackColumnLayout): string {
  const maxW = Math.max(4, col.width - 4);
  const pick = (full: string, short: string, minW: number): string =>
    col.width >= minW && ctx.measureText(full).width <= maxW ? full : short;
  if (col.track === "moveXEvents") {
    return "X";
  }
  if (col.track === "moveYEvents") {
    return "Y";
  }
  if (col.track === "rotateEvents") {
    return pick(t("editorPanels.timeline.track.rotation"), "R", 44);
  }
  if (col.track === "scaleXEvents") {
    return col.isUnitSizeBox
      ? pick(t("editorPanels.noiseTimeline.trackWidthPx"), "W", 58)
      : pick(t("editorPanels.noiseTimeline.trackScaleX"), "SX", 58);
  }
  return col.isUnitSizeBox
    ? pick(t("editorPanels.noiseTimeline.trackHeightPx"), "H", 58)
    : pick(t("editorPanels.noiseTimeline.trackScaleY"), "SY", 58);
}

function drawHeaders(
  ctx: CanvasRenderingContext2D,
  panels: readonly NoisePanelLayout[],
  palette: CanvasPalette,
): void {
  const captionFont = canvasFont("caption");
  const microFont = canvasFont("micro");
  const warningRgb = rgbChannels(palette.proposalHighlight) ?? WARNING_RGB;
  for (const panel of panels) {
    const areaRgb = resolveAreaRgb(panel.area, palette);
    const fillLeft = panel.left + 1;
    const fillW = Math.max(0, panel.width - 2);
    if (fillW <= 0) {
      continue;
    }
    ctx.save();
    ctx.fillStyle = palette.headerSurface;
    ctx.fillRect(fillLeft, 0, fillW, panel.headerHeight);
    if (panel.selected) {
      ctx.fillStyle = palette.bottomValue;
      ctx.fillRect(fillLeft, 0, fillW, 2);
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(fillLeft, 0, fillW, HEADER_TOP);
    ctx.clip();
    const rowY = HEADER_TOP / 2 + (panel.selected ? 0.5 : 0);
    const dotX = fillLeft + 10;
    ctx.fillStyle = rgba(areaRgb, 1);
    ctx.beginPath();
    ctx.arc(dotX, rowY, 4, 0, Math.PI * 2);
    ctx.fill();
    let badgeReserved = 6;
    if (isBlockAreaInverted(panel.area) && fillW >= 72) {
      const badge = t("editorPanels.noiseArea.invertBadge");
      ctx.font = microFont;
      const bw = Math.ceil(ctx.measureText(badge).width) + 8;
      const bx = fillLeft + fillW - bw - 6;
      const by = Math.round(rowY - 7);
      ctx.fillStyle = rgba(areaRgb, 0.16);
      ctx.fillRect(bx, by, bw, 14);
      ctx.strokeStyle = rgba(areaRgb, 0.72);
      ctx.lineWidth = 1;
      ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, 13);
      ctx.fillStyle = palette.foreground;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(badge, bx + bw / 2, rowY + 0.5);
      badgeReserved = bw + 12;
    }
    const titleLeft = dotX + 8;
    const titleMaxW = Math.max(0, fillLeft + fillW - titleLeft - badgeReserved);
    if (titleMaxW > 8) {
      const label = formatNoiseAreaLabel(panel.area, panel.areaIndex, {
        fallbackName: t("editorPanels.noiseArea.groupTitle"),
      });
      ctx.font = captionFont;
      ctx.fillStyle = panel.selected ? palette.foreground : palette.bottomValue;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(label, titleLeft, rowY + 0.5, titleMaxW);
    }
    ctx.restore();
    ctx.strokeStyle = palette.gridMinor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(fillLeft, HEADER_TOP + 0.5);
    ctx.lineTo(fillLeft + fillW, HEADER_TOP + 0.5);
    ctx.stroke();
    const botY = HEADER_TOP + HEADER_BOTTOM / 2;
    ctx.font = microFont;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let i = 0; i < panel.columns.length; i += 1) {
      const col = panel.columns[i];
      if (!col) {
        continue;
      }
      if (i > 0) {
        ctx.strokeStyle = palette.gridMinor;
        ctx.beginPath();
        ctx.moveTo(col.left, HEADER_TOP);
        ctx.lineTo(col.left, panel.headerHeight);
        ctx.stroke();
      }
      const cx = col.left + col.width / 2;
      if (col.track === "active") {
        drawLightningBolt(ctx, cx, botY, rgba(warningRgb, 0.96));
      } else {
        ctx.fillStyle = palette.foreground;
        ctx.fillText(trackLabel(ctx, col), cx, botY + 0.5, Math.max(4, col.width - 4));
      }
    }
    ctx.strokeStyle = palette.outline;
    ctx.beginPath();
    ctx.moveTo(fillLeft, panel.headerHeight - 0.5);
    ctx.lineTo(fillLeft + fillW, panel.headerHeight - 0.5);
    ctx.stroke();
    ctx.restore();
  }
}

/**
 * Resolve the target noise panel and track column for two-step placement (`Q`/`R`).
 *
 * Uses the live pointer when available, falling back to an explicit track name
 * on the selected (or first visible) panel for keyboard/programmatic placement.
 */
export function resolveNoisePlacementTarget(
  receiver: NoiseLayoutReceiver,
  canvasWidth: number,
  point?: { readonly x: number; readonly y: number } | null,
  explicitTrack?: string | null,
): { readonly panel: NoisePanelLayout; readonly column: NoiseTrackColumnLayout } | null {
  const layouts = computeNoisePanelLayouts(receiver, canvasWidth);
  if (!layouts.length) {
    return null;
  }
  if (point) {
    const hit = hitTestNoisePanelColumn(layouts, point);
    if (hit?.column) {
      return { panel: hit.panel, column: hit.column };
    }
  }
  if (explicitTrack) {
    const panel = layouts.find((candidate) => candidate.selected) ?? layouts[0];
    const column = panel?.columns.find((candidate) => candidate.track === explicitTrack);
    if (panel && column) {
      return { panel, column };
    }
  }
  return null;
}

/**
 * Paint the live translucent preview bar for a pending two-step (`Q` / `R`)
 * placement inside the hovered noise area and column.
 */
export function drawNoisePendingPlacement(
  receiver: Pick<TimelineEventDrawingReceiver, "cache" | "eventsCanvas" | "getSession"> & {
    readonly gestures: Pick<TimelineEventDrawingReceiver["gestures"], "eventCursor">;
    readonly viewport: NoiseLayoutReceiver["viewport"] &
      Pick<TimelineEventDrawingReceiver["viewport"], "eventBeatAtTriple" | "eventVertical">;
  },
  context: CanvasRenderingContext2D,
  pending: NoisePendingPlacement,
  canvasWidth: number,
): void {
  const height = receiver.eventsCanvas.clientHeight;
  if (canvasWidth <= 0 || height <= 0) {
    return;
  }
  const layouts = computeNoisePanelLayouts(receiver, canvasWidth);
  const panel = layouts.find((candidate) => candidate.areaIndex === pending.areaIndex);
  if (!panel) {
    return;
  }
  const col = panel.columns.find((candidate) => candidate.track === pending.track);
  if (!col || col.barWidth <= 0) {
    return;
  }
  const cursor = receiver.gestures.eventCursor;
  const cursorBeat = cursor ? receiver.viewport.eventBeatAtTriple(cursor.y, "") : pending.beat;
  const startBeat = minBeat(pending.beat, cursorBeat);
  const endBeat = maxBeat(pending.beat, cursorBeat);
  const startY = receiver.viewport.eventVertical(beatValue(startBeat), "");
  const endY = receiver.viewport.eventVertical(beatValue(endBeat), "");
  const span = projectVisibleBarSpan(startY, endY, panel.headerHeight, height);
  if (!span) {
    return;
  }
  const palette = receiver.cache.palette() ?? readCanvasPalette();
  const areaRgb = resolveAreaRgb(panel.area, palette);
  const tint =
    pending.inst && palette.eventHookedFill
      ? (rgbChannels(palette.eventHookedFill) ?? areaRgb)
      : areaRgb;
  context.save();
  context.beginPath();
  context.rect(0, panel.headerHeight, canvasWidth, Math.max(0, height - panel.headerHeight));
  context.clip();
  context.fillStyle = rgba(tint, 0.34);
  context.fillRect(col.barX, span.y, col.barWidth, span.h);
  context.strokeStyle = rgba(tint, 0.94);
  context.lineWidth = 1.5;
  context.setLineDash([4, 3]);
  context.strokeRect(
    col.barX + 0.75,
    span.y + 0.75,
    Math.max(0, col.barWidth - 1.5),
    Math.max(0, span.h - 1.5),
  );
  context.restore();
}

/**
 * Draw the active single-area or multi-area noise timeline into the event
 * canvas stack and record hit rectangles for pointer interaction.
 */
export function drawNoiseTimeline(this: TimelineEventDrawingReceiver, playBeat: number): void {
  const palette = this.cache.palette() ?? readCanvasPalette();
  const measurement = measureCanvas(this.eventsCanvas);
  const { width, height } = measurement;

  // Clear GPU event-bar and overlay layers so no stale regular-event frame bleeds through.
  this.eventOverlayBatch.begin(width, height);
  this.eventBatch.begin(width, height, this.appearance.skin, 1);
  this.eventBatch.finish();
  this.eventOverlayBatch.finish();

  this.viewport.syncMultiLineChrome("events", width);
  const { context: ctx } = prepareCanvas(
    this.eventsCanvas,
    true,
    measurement,
    fallbackCanvasPixelRatio(),
  );
  const backdrop = prepareCanvas(this.eventsBackdrop, true, undefined, fallbackCanvasPixelRatio());
  drawProposalBeatBands(this, ctx, width, height, "events", palette.proposalHighlight);

  const session = this.getSession();
  const panels = computeNoisePanelLayouts(this, width);
  const gridStarted = this.eventsGridBatch.beginRetained
    ? this.eventsGridBatch.beginRetained(width, height, gridBatchKey(this, width, height, "events"))
    : this.eventsGridBatch.begin(width, height);
  if (gridStarted) {
    if (session.noiseMode === "multi" && panels.length > 0) {
      this.drawMultiLineGrid(backdrop.context, width, height, playBeat, "events", BACKGROUND_GRID);
    } else {
      this.grid(backdrop.context, width, height, playBeat, BACKGROUND_GRID, "events");
    }
    this.eventsGridBatch.finish();
  }

  if (session.noiseMode === "multi" && session.targetNoiseIndices.length > 1) {
    const gap = corePanelGap(
      width,
      panelLayoutOf(this.viewport, session.targetNoiseIndices.length, false).layout,
    );
    if (gap > 0) {
      backdrop.context.save();
      backdrop.context.fillStyle = palette.gridMinor;
      backdrop.context.globalAlpha = 0.35;
      for (const panel of panels) {
        if (panel.panelIndex < session.targetNoiseIndices.length - 1) {
          backdrop.context.fillRect(panel.left + panel.width, 0, gap, height);
        }
      }
      backdrop.context.restore();
    }
  }
  backdrop.context.save();
  backdrop.context.strokeStyle = this.appearance.verticalGridColor;
  backdrop.context.lineWidth = 1;
  for (const panel of panels) {
    for (let i = 1; i < panel.columns.length; i += 1) {
      const col = panel.columns[i];
      if (col) {
        strokeVerticalGrid(backdrop.context, col.left, height);
      }
    }
  }
  backdrop.context.restore();

  const hitRects: NoiseTimelineHitRect[] = [];
  hitRectStore.set(this, hitRects);
  if (!panels.length) {
    ctx.save();
    ctx.font = canvasFont("body");
    ctx.fillStyle = palette.foreground;
    ctx.globalAlpha = 0.6;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const hasAnyNoise = (session.chart.blockAreaList?.length ?? 0) > 0;
    ctx.fillText(
      t(
        hasAnyNoise
          ? "editorPanels.noiseTimeline.unselectedCanvasHint"
          : "editorPanels.noiseTimeline.emptyCanvasHint",
      ),
      width / 2,
      height / 2,
      Math.max(40, width - 32),
    );
    ctx.restore();
    this.gestures.eventInteraction.draw(ctx, width);
    return;
  }

  const frame: NoiseDrawFrame = {
    receiver: this,
    ctx,
    height,
    verticalAt: createVerticalAtBeat(this, this.viewport.factor, height),
    palette,
    warningRgb: rgbChannels(palette.proposalHighlight) ?? WARNING_RGB,
    preview: getNoiseDragPreview(this),
    selection: session.noiseSelection,
    hitRects,
    showCurves: this.appearance.eventCurvesEnabled !== false,
    baseValueFont: Math.min(12, this.appearance.eventValueFontSize ?? canvasTypePx("micro")),
  };
  const headerHeight = panels[0]?.headerHeight ?? NOISE_SINGLE_HEADER_HEIGHT;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, headerHeight, width, Math.max(0, height - headerHeight));
  ctx.clip();
  for (const panel of panels) {
    const areaRgb = resolveAreaRgb(panel.area, palette);
    for (const col of panel.columns) {
      if (col.track === "active") {
        drawActiveColumn(frame, panel, col, areaRgb);
      } else {
        drawTrackColumn(frame, panel, col, col.track, areaRgb);
      }
    }
  }
  ctx.restore();
  drawHeaders(ctx, panels, palette);
  this.gestures.eventInteraction.draw(ctx, width);
}
