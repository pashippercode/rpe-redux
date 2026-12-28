/**
 * Shared pointer-marquee lifecycle for the judge-line selector and multi-line
 * line list, supporting strictly separated judge-line (`data-line-index`) and
 * noise-area (`data-noise-index`) row hit testing.
 *
 * The controller converts pointer positions into list content coordinates,
 * hit-tests row elements for each channel independently (never encoding noise
 * indices as negative numbers), owns the animation-frame auto-scroll loop, and
 * suppresses the click synthesized after release. Preview rules and committed
 * selection updates stay with each surface; the React binding exposes the
 * painted snapshot and controller operations to a component.
 */
import { useEffect, useState, type RefObject } from "react";
import type { ListSelectionModifiers } from "../../../../design/patterns/list/listSelection.ts";
import {
  createMarqueeDrag,
  listContentX,
  listContentY,
  marqueeBox,
  type MarqueeBox,
  type MarqueeDrag,
  type MarqueePoint,
  type MarqueePreview,
} from "../toolbar/lineSelectionMarquee.ts";

const MARQUEE_EDGE = 28;
const MARQUEE_SCROLL_STEP = 14;
const MARQUEE_DRAG_THRESHOLD = 4;
const MARQUEE_CLICK_SUPPRESS_MS = 80;

type MarqueeOrigin = "line" | "noise" | "blank";

/** Context passed to preview commit handlers on release. */
export interface ListMarqueeCommitContext {
  /** True when the same drag touched both judge-line and noise-area rows. */
  readonly crossKind: boolean;
}

/** Painted marquee rectangle and preview sets for the current drag. */
export interface ListMarqueeSnapshot {
  readonly rect: MarqueeBox | null;
  readonly preview: ReadonlySet<number> | null;
  readonly touched: ReadonlySet<number> | null;
  readonly noisePreview: ReadonlySet<number> | null;
  readonly noiseTouched: ReadonlySet<number> | null;
}

/** Pointer-down fields consumed by the shared marquee controller. */
export interface ListMarqueePointerStart {
  readonly button: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly pointerId: number;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  preventDefault(): void;
}

/** Selection callbacks that stay owned by each list surface. */
export interface ListMarqueeHandlers {
  /** Publish the drag's final judge-line preview once on release. */
  readonly onPreview: (
    preview: MarqueePreview,
    modifiers: ListSelectionModifiers,
    context?: ListMarqueeCommitContext,
  ) => void;
  /** Apply the ordinary judge-line click for a press released without crossing the drag threshold. */
  readonly onClick: (index: number, modifiers: ListSelectionModifiers) => void;
  /** Baseline noise-area selection used when a blank or cross-kind drag touches noise rows. */
  readonly committedNoise?: ReadonlySet<number>;
  /** Publish the drag's final noise-area preview once on release. */
  readonly onNoisePreview?: (
    preview: MarqueePreview,
    modifiers: ListSelectionModifiers,
    context?: ListMarqueeCommitContext,
  ) => void;
  /** Apply the ordinary noise-area click for a press released without crossing the drag threshold. */
  readonly onNoiseClick?: (index: number, modifiers: ListSelectionModifiers) => void;
}

/** Source of the list geometry and row elements for one live marquee. */
export interface ListMarqueeControllerOptions {
  /** Current scrolling list element, or null while the surface is unmounted. */
  readonly container: () => HTMLDivElement | null;
  /** Judge-line row elements addressed by `data-line-index`, in any iteration order. */
  readonly rows: () => Iterable<HTMLElement>;
  /** Optional noise-area row elements addressed by `data-noise-index`, in any iteration order. */
  readonly noiseRows?: () => Iterable<HTMLElement>;
  /** Receives every painted snapshot, including the cleared snapshot after stop. */
  readonly onChange: (snapshot: ListMarqueeSnapshot) => void;
}

/** Imperative lifecycle bound to one scrolling list. */
export interface ListMarqueeController {
  /** Start a left-button drag from a judge-line row (`index >= 0`) or blank space (`index < 0`). */
  begin(
    event: ListMarqueePointerStart,
    index: number,
    committed: ReadonlySet<number>,
    handlers: ListMarqueeHandlers,
  ): boolean;
  /** Start a left-button drag from a noise-area row (`noiseIndex >= 0`). */
  beginNoise(
    event: ListMarqueePointerStart,
    noiseIndex: number,
    committedNoise: ReadonlySet<number>,
    committedLines: ReadonlySet<number>,
    handlers: ListMarqueeHandlers,
  ): boolean;
  /** Cancel frame work, release listeners, and clear the painted snapshot. */
  stop(): void;
  /** Whether the synthetic click after the latest release is still suppressed. */
  isClickSuppressed(): boolean;
  /** Read and clear the release-click suppression for one click event. */
  consumeSuppressedClick(): boolean;
}

const IDLE_SNAPSHOT: ListMarqueeSnapshot = Object.freeze({
  rect: null,
  preview: null,
  touched: null,
  noisePreview: null,
  noiseTouched: null,
});

/** Collect indices of row elements whose boxes intersect the marquee rectangle. */
function hitRowsInMarquee(
  list: HTMLDivElement,
  elements: Iterable<HTMLElement>,
  datasetKey: "lineIndex" | "noiseIndex",
  from: MarqueePoint,
  to: MarqueePoint,
): number[] {
  const listRect = list.getBoundingClientRect();
  // The rectangle is absolutely positioned in the list's padding box, so row
  // hit testing starts from the same origin rather than the border box.
  const originX = listRect.left + list.clientLeft;
  const originY = listRect.top + list.clientTop;
  const left = Math.min(from.x, to.x);
  const right = Math.max(from.x, to.x);
  const top = Math.min(from.y, to.y);
  const bottom = Math.max(from.y, to.y);
  const hits: { index: number; top: number }[] = [];
  for (const row of elements) {
    const raw = row.dataset[datasetKey];
    if (raw === undefined) {
      continue;
    }
    const index = Number(raw);
    const rect = row.getBoundingClientRect();
    const rowLeft = rect.left - originX;
    const rowTop = rect.top - originY + list.scrollTop;
    const rowRight = rowLeft + rect.width;
    const rowBottom = rowTop + rect.height;
    if (
      Number.isInteger(index) &&
      index >= 0 &&
      rowRight >= left &&
      rowLeft <= right &&
      rowBottom >= top &&
      rowTop <= bottom
    ) {
      hits.push({ index, top: rowTop });
    }
  }
  return hits.sort((leftRow, rightRow) => leftRow.top - rightRow.top).map((row) => row.index);
}

/**
 * Create one marquee lifecycle over a scrolling list.
 *
 * `begin` / `beginNoise` snapshot the pressed set(s), track only the starting
 * pointer id, and schedule at most one layout frame. Edge scrolling advances in
 * fixed steps on frames while the pointer stays in an edge band; release
 * performs one final non-scrolling update before committing each engaged channel
 * independently or invoking the ordinary click for a sub-threshold press.
 */
export function createListMarqueeController({
  container,
  rows,
  noiseRows,
  onChange,
}: ListMarqueeControllerOptions): ListMarqueeController {
  let cleanup: (() => void) | null = null;
  let active = false;
  let origin: MarqueeOrigin = "blank";
  let pointer = { x: 0, y: 0 };
  let startContent: MarqueePoint = { x: 0, y: 0 };
  let lineDrag: MarqueeDrag | null = null;
  let noiseDrag: MarqueeDrag | null = null;
  let lastTouchedLines: number[] = [];
  let lastTouchedNoise: number[] = [];
  let frame: number | null = null;
  let moved = false;
  let suppressClick = false;

  /**
   * Paint the marquee at the pointer's current content position.
   *
   * `allowScroll` advances edge auto-scroll before measuring. Returns whether
   * the list moved, so the frame loop keeps ticking only while it can still do
   * useful work.
   */
  const update = (allowScroll: boolean): boolean => {
    const list = container();
    if (!list || (!lineDrag && !noiseDrag) || !active) {
      return false;
    }
    const rect = list.getBoundingClientRect();
    let delta = 0;
    if (allowScroll) {
      if (pointer.y < rect.top + MARQUEE_EDGE) {
        delta = -MARQUEE_SCROLL_STEP;
      } else if (pointer.y > rect.bottom - MARQUEE_EDGE) {
        delta = MARQUEE_SCROLL_STEP;
      }
    }
    let scrolling = false;
    if (delta) {
      const before = list.scrollTop;
      list.scrollTop = Math.max(0, Math.min(list.scrollHeight - list.clientHeight, before + delta));
      scrolling = list.scrollTop !== before;
    }
    const contentY = listContentY(pointer.y, rect.top, list.clientTop, list.scrollTop);
    const contentX = listContentX(pointer.x, rect.left, list.clientLeft);
    const start = startContent;
    const end = { x: contentX, y: contentY };
    const forward = contentY >= start.y;

    const touchedLines = lineDrag ? hitRowsInMarquee(list, rows(), "lineIndex", start, end) : [];
    const touchedNoise =
      noiseDrag && noiseRows ? hitRowsInMarquee(list, noiseRows(), "noiseIndex", start, end) : [];
    lastTouchedLines = touchedLines;
    lastTouchedNoise = touchedNoise;

    const lineActive = Boolean(lineDrag && (origin === "line" || touchedLines.length > 0));
    const noiseActive = Boolean(noiseDrag && (origin === "noise" || touchedNoise.length > 0));
    const linePreview = lineActive && lineDrag ? lineDrag.update(touchedLines, forward) : null;
    const noisePreview = noiseActive && noiseDrag ? noiseDrag.update(touchedNoise, forward) : null;

    onChange({
      rect: marqueeBox(start, end),
      preview: linePreview ? new Set(linePreview.selection) : null,
      touched: lineActive ? new Set(touchedLines) : null,
      noisePreview: noisePreview ? new Set(noisePreview.selection) : null,
      noiseTouched: noiseActive ? new Set(touchedNoise) : null,
    });
    return scrolling;
  };

  /** One drag frame: repaint, then keep scrolling while the pointer is at an edge. */
  const runFrame = () => {
    frame = null;
    if (!active) {
      return;
    }
    if (update(true)) {
      frame = requestAnimationFrame(runFrame);
    }
  };

  /** Coalesce pointer moves and auto-scroll into one repaint per frame. */
  const scheduleFrame = () => {
    if (frame === null) {
      frame = requestAnimationFrame(runFrame);
    }
  };

  /** Cancel the frame loop, remove window listeners, and clear the preview. */
  const stop = () => {
    if (frame !== null) {
      cancelAnimationFrame(frame);
      frame = null;
    }
    cleanup?.();
    cleanup = null;
    lineDrag?.cancel();
    lineDrag = null;
    noiseDrag?.cancel();
    noiseDrag = null;
    lastTouchedLines = [];
    lastTouchedNoise = [];
    active = false;
    onChange(IDLE_SNAPSHOT);
  };

  /** Start a left-button drag from a judge-line row, noise row, or blank space. */
  const startGesture = (
    event: ListMarqueePointerStart,
    nextOrigin: MarqueeOrigin,
    pressedIndex: number,
    committedLines: ReadonlySet<number>,
    committedNoise: ReadonlySet<number> | undefined,
    handlers: ListMarqueeHandlers,
  ): boolean => {
    if (event.button !== 0) {
      return false;
    }
    stop();
    event.preventDefault();
    const list = container();
    if (!list) {
      return true;
    }
    const rect = list.getBoundingClientRect();
    const modifiers: ListSelectionModifiers = {
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
    };
    const commitContext = { crossKind: false };
    const lineAnchor = nextOrigin === "line" ? pressedIndex : -1;
    const noiseAnchor = nextOrigin === "noise" ? pressedIndex : -1;

    const currentLineDrag = createMarqueeDrag(
      committedLines,
      lineAnchor,
      (preview) => {
        handlers.onPreview(preview, modifiers, { crossKind: commitContext.crossKind });
      },
      modifiers,
      { keepNonEmpty: true },
    );

    const hasNoiseChannel = Boolean(noiseRows && handlers.onNoisePreview);
    const currentNoiseDrag = hasNoiseChannel
      ? createMarqueeDrag(
          committedNoise ?? new Set<number>(),
          noiseAnchor,
          (preview) => {
            handlers.onNoisePreview?.(preview, modifiers, { crossKind: commitContext.crossKind });
          },
          modifiers,
          { keepNonEmpty: false },
        )
      : null;

    active = true;
    origin = nextOrigin;
    lineDrag = currentLineDrag;
    noiseDrag = currentNoiseDrag;
    lastTouchedLines = nextOrigin === "line" ? [pressedIndex] : [];
    lastTouchedNoise = nextOrigin === "noise" ? [pressedIndex] : [];
    moved = false;
    const start = {
      x: listContentX(event.clientX, rect.left, list.clientLeft),
      y: listContentY(event.clientY, rect.top, list.clientTop, list.scrollTop),
    };
    startContent = start;
    pointer = { x: event.clientX, y: event.clientY };
    suppressClick = true;
    onChange({
      rect: marqueeBox(start, start),
      preview: nextOrigin === "line" ? new Set(currentLineDrag.preview().selection) : null,
      touched: nextOrigin === "line" ? new Set([pressedIndex]) : null,
      noisePreview:
        nextOrigin === "noise" && currentNoiseDrag
          ? new Set(currentNoiseDrag.preview().selection)
          : null,
      noiseTouched: nextOrigin === "noise" ? new Set([pressedIndex]) : null,
    });

    const pointerId = event.pointerId;
    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) {
        return;
      }
      if (
        Math.hypot(moveEvent.clientX - event.clientX, moveEvent.clientY - event.clientY) >=
        MARQUEE_DRAG_THRESHOLD
      ) {
        moved = true;
      }
      pointer = { x: moveEvent.clientX, y: moveEvent.clientY };
      scheduleFrame();
    };
    const finish = (finishEvent: PointerEvent) => {
      if (finishEvent.pointerId !== pointerId) {
        return;
      }
      const releasedLineDrag = lineDrag;
      const releasedNoiseDrag = noiseDrag;
      if (releasedLineDrag || releasedNoiseDrag) {
        pointer = { x: finishEvent.clientX, y: finishEvent.clientY };
        if (moved) {
          update(false);
          const commitLines = Boolean(
            releasedLineDrag && (origin === "line" || lastTouchedLines.length > 0),
          );
          const commitNoise = Boolean(
            releasedNoiseDrag && (origin === "noise" || lastTouchedNoise.length > 0),
          );
          commitContext.crossKind = commitLines && commitNoise;
          if (commitLines) {
            releasedLineDrag?.finish();
          } else {
            releasedLineDrag?.cancel();
          }
          if (commitNoise) {
            releasedNoiseDrag?.finish();
          } else {
            releasedNoiseDrag?.cancel();
          }
        } else {
          releasedLineDrag?.cancel();
          releasedNoiseDrag?.cancel();
          if (origin === "noise") {
            handlers.onNoiseClick?.(pressedIndex, modifiers);
          } else {
            handlers.onClick(pressedIndex, modifiers);
          }
        }
        suppressClick = true;
        window.setTimeout(() => {
          suppressClick = false;
        }, MARQUEE_CLICK_SUPPRESS_MS);
      }
      stop();
    };
    const cancel = () => {
      stop();
    };
    cleanup = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
    if (update(true)) {
      scheduleFrame();
    }
    return true;
  };

  /** Start a left-button drag from a judge-line row (`index >= 0`) or blank space (`index < 0`). */
  const begin = (
    event: ListMarqueePointerStart,
    index: number,
    committed: ReadonlySet<number>,
    handlers: ListMarqueeHandlers,
  ): boolean =>
    startGesture(
      event,
      index >= 0 ? "line" : "blank",
      index,
      committed,
      handlers.committedNoise,
      handlers,
    );

  /** Start a left-button drag from a noise-area row (`noiseIndex >= 0`). */
  const beginNoise = (
    event: ListMarqueePointerStart,
    noiseIndex: number,
    committedNoise: ReadonlySet<number>,
    committedLines: ReadonlySet<number>,
    handlers: ListMarqueeHandlers,
  ): boolean => startGesture(event, "noise", noiseIndex, committedLines, committedNoise, handlers);

  const isClickSuppressed = () => suppressClick;
  const consumeSuppressedClick = () => {
    if (!suppressClick) {
      return false;
    }
    suppressClick = false;
    return true;
  };

  return { begin, beginNoise, stop, isClickSuppressed, consumeSuppressedClick };
}

/** Geometry refs supplied by a list surface to its shared marquee lifecycle. */
export interface UseListMarqueeOptions {
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly rowRefs: RefObject<Map<number, HTMLElement>>;
  readonly noiseRowRefs?: RefObject<Map<number, HTMLElement>>;
}

/** Painted snapshot plus imperative marquee operations for one React list. */
export interface ListMarquee extends ListMarqueeSnapshot, ListMarqueeController {}

/** Bind the shared marquee lifecycle to a list element and its row-element maps. */
export function useListMarquee({
  containerRef,
  rowRefs,
  noiseRowRefs,
}: UseListMarqueeOptions): ListMarquee {
  const [snapshot, setSnapshot] = useState<ListMarqueeSnapshot>(IDLE_SNAPSHOT);
  const [controller] = useState(() =>
    createListMarqueeController({
      container: () => containerRef.current,
      rows: () => rowRefs.current.values(),
      noiseRows: noiseRowRefs ? () => noiseRowRefs.current.values() : undefined,
      onChange: setSnapshot,
    }),
  );
  useEffect(
    () => () => {
      controller.stop();
    },
    [controller],
  );
  return {
    rect: snapshot.rect,
    preview: snapshot.preview,
    touched: snapshot.touched,
    noisePreview: snapshot.noisePreview,
    noiseTouched: snapshot.noiseTouched,
    begin: controller.begin,
    beginNoise: controller.beginNoise,
    stop: controller.stop,
    isClickSuppressed: controller.isClickSuppressed,
    consumeSuppressedClick: controller.consumeSuppressedClick,
  };
}
