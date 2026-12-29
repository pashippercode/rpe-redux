/**
 * Pure noise-area selection helpers shared by the multi-line inspector panel.
 *
 * Translates row clicks (plain, Ctrl/Cmd toggle, Shift range), marquee drags,
 * and typed expressions into ordered `#` noise tokens, mode activation flags,
 * and active-area focus keys while keeping judge-line selection untouched and
 * preventing mixed expressions from hijacking a single-line notes/events view.
 */
import type { Chart } from "../../../../../core/global/chart/chart.ts";
import { isBlockAreaInverted } from "../../../../../core/global/chart/noise/blockArea.ts";
import { blockAreaSelectionKey } from "../../../../../core/edit/noise/blockAreaSelection.ts";
import type { MultiLineMode } from "../../../../../core/edit/session/session.ts";
import type { ListSelectionModifiers } from "../../../../../design/patterns/list/listSelection.ts";
import {
  addLineSelection,
  addNoiseSelection,
  formatCombinedExpression,
  formatLineSelectionTokens,
  isNoiseSelectionToken,
  noiseTokensForSelection,
  resolveLineSelection,
  resolveNoiseSelection,
  subtractLineSelection,
  subtractNoiseSelection,
  tokensForSelection,
  tokensFromLines,
  tokensFromNoiseIndices,
  type LineSelectionGroup,
  type LineSelectionToken,
  type NoiseSelectionToken,
} from "../../../../../core/edit/state/lineSelectionTokens.ts";
import type { NoiseSelectionItem } from "../../lineSelection/NoiseSelectionFolder.tsx";
import {
  resolveMarqueeFocusLine,
  type MarqueePreview,
} from "../../toolbar/lineSelectionMarquee.ts";
import type { ListSelectionState } from "../../../../../design/patterns/list/listSelection.ts";

/** Resolved state after clicking one noise row in the multi-line list. */
export interface MultiLineNoiseClickResult {
  readonly indices: number[];
  readonly tokens: NoiseSelectionToken[];
  readonly focusKey: string | null;
  readonly nextAnchor: number | null;
}

/** Resolved state after releasing a marquee drag over noise rows. */
export interface MultiLineNoiseMarqueeResult {
  readonly indices: number[];
  readonly tokens: NoiseSelectionToken[];
  readonly focusKey: string | null;
}

/** Decision plan for applying the noise portion of a typed expression. */
export interface MultiLineInputNoisePlan {
  readonly indices: number[];
  readonly tokens: NoiseSelectionToken[];
  /** Whether the session should enter or stay in multi-line `"noise"` mode. */
  readonly enableNoise: boolean;
  /** Active noise-area key to focus, or `null` to clear single-area focus. */
  readonly focusKey: string | null;
}

/** Build display-ready `#i` noise items from `chart.blockAreaList`. */
export function buildNoiseSelectionItems(
  chart: Chart,
  unnamedLabel: (index: number) => string,
): NoiseSelectionItem[] {
  return (chart.blockAreaList ?? []).map((area, index) => ({
    index,
    key: blockAreaSelectionKey(area, index),
    name: area.Name?.trim() || unnamedLabel(index + 1),
    color: area.color,
    isInvert: isBlockAreaInverted(area),
  }));
}

/** Format the multi-line expression box, including `#...` when noise areas are selected. */
export function formatMultiLineFieldText(options: {
  readonly lineTokens: readonly LineSelectionToken[];
  readonly lineIndices: readonly number[];
  readonly activeLine: number;
  readonly groups: readonly LineSelectionGroup[];
  readonly noiseTokens: readonly NoiseSelectionToken[];
  readonly noiseIndices: readonly number[];
  readonly activeNoiseIndex: number | null;
}): string {
  const {
    lineTokens,
    lineIndices,
    activeLine,
    groups,
    noiseTokens,
    noiseIndices,
    activeNoiseIndex,
  } = options;
  if (noiseIndices.length > 0) {
    return formatCombinedExpression({
      lineTokens,
      lines: lineIndices,
      activeLine: lineIndices.length > 1 ? activeLine : undefined,
      groups,
      noiseTokens,
      noiseIndices,
      activeNoise:
        activeNoiseIndex !== null && noiseIndices.includes(activeNoiseIndex)
          ? activeNoiseIndex
          : null,
      showEmptyNoiseAnnotation: true,
    });
  }
  return formatLineSelectionTokens(lineTokens, groups) || String(activeLine);
}

/**
 * Decide how a parsed expression's noise portion updates multi-line noise mode
 * and single-area focus.
 *
 * - Pure noise input (`!hasLines`, e.g. `#1-2(1)` or `#0`): automatically
 *   activates `"noise"` mode and focuses the annotated/single noise area.
 * - Mixed input while already in `"noise"` mode (e.g. `1-3(1) #2-4()` or
 *   `0 #1-2(1)`): stays in `"noise"` mode and honors the noise annotation.
 * - Mixed input while in `"notes"` or `"events"` mode: stores the noise filter
 *   so the list highlights `#1/#2` and switching to `"noise"` immediately shows
 *   them, but clears `focusKey` so `selectBlockArea` never hijacks a single
 *   notes/events timeline into a single-area noise view.
 */
export function planMultiLineInputNoiseUpdate(options: {
  readonly hasLines: boolean;
  readonly noiseIndices: readonly number[];
  readonly noiseTokens: readonly NoiseSelectionToken[];
  readonly noiseCurrent?: number;
  readonly currentMode: MultiLineMode;
  readonly items: readonly NoiseSelectionItem[];
}): MultiLineInputNoisePlan {
  const { hasLines, noiseIndices, noiseTokens, noiseCurrent, currentMode, items } = options;
  if (noiseIndices.length === 0) {
    return {
      indices: [],
      tokens: [],
      enableNoise: false,
      focusKey: null,
    };
  }
  const enableNoise = !hasLines || currentMode === "noise";
  if (!enableNoise) {
    return {
      indices: [...noiseIndices],
      tokens: noiseTokens.map((token) => ({ ...token })),
      enableNoise: false,
      focusKey: null,
    };
  }
  const focusTarget =
    noiseCurrent !== undefined
      ? items[noiseCurrent]
      : noiseIndices.length === 1
        ? items[noiseIndices[0]]
        : undefined;
  return {
    indices: [...noiseIndices],
    tokens: noiseTokens.map((token) => ({ ...token })),
    enableNoise: true,
    focusKey: focusTarget?.key ?? null,
  };
}

/** Resolve one noise-row click with plain, Ctrl/Cmd, or Shift modifier semantics. */
export function nextMultiLineNoiseAfterClick(options: {
  readonly item: NoiseSelectionItem;
  readonly modifiers: ListSelectionModifiers;
  readonly currentTokens: readonly NoiseSelectionToken[];
  readonly currentSelection: readonly number[];
  readonly availableNoise: readonly number[];
  readonly items: readonly NoiseSelectionItem[];
  readonly anchor: number | null;
  readonly activeNoiseIndex: number | null;
}): MultiLineNoiseClickResult {
  const {
    item,
    modifiers,
    currentTokens,
    currentSelection,
    availableNoise,
    items,
    anchor,
    activeNoiseIndex,
  } = options;
  const isToggle = Boolean(modifiers.ctrlKey || modifiers.metaKey);
  const isRange = Boolean(modifiers.shiftKey);
  const selectedSet = new Set(currentSelection);
  const baseNoiseTokens = noiseTokensForSelection(currentTokens, currentSelection, availableNoise);

  let nextTokens: NoiseSelectionToken[];
  let focusKey: string | null;
  let nextAnchor = anchor;

  if (isRange) {
    const origin = anchor ?? activeNoiseIndex ?? item.index;
    const start = Math.min(origin, item.index);
    const end = Math.max(origin, item.index);
    const range = availableNoise.filter((index) => index >= start && index <= end);
    nextTokens = tokensFromNoiseIndices(range);
    focusKey = range.length === 1 ? (items[range[0]]?.key ?? null) : null;
  } else if (isToggle) {
    nextAnchor = item.index;
    const updated = selectedSet.has(item.index)
      ? subtractNoiseSelection(baseNoiseTokens, [item.index], availableNoise)
      : addNoiseSelection(baseNoiseTokens, [item.index], availableNoise);
    nextTokens = updated.filter(isNoiseSelectionToken);
    const resolved = resolveNoiseSelection(nextTokens, availableNoise);
    focusKey = resolved.length === 1 ? (items[resolved[0]]?.key ?? null) : null;
  } else {
    nextAnchor = item.index;
    if (currentSelection.length === 1 && currentSelection[0] === item.index) {
      nextTokens = [];
      focusKey = null;
    } else {
      nextTokens = [{ kind: "noise", index: item.index }];
      focusKey = item.key;
    }
  }

  return {
    indices: resolveNoiseSelection(nextTokens, availableNoise),
    tokens: nextTokens,
    focusKey,
    nextAnchor,
  };
}

/** Resolve one marquee drag release over noise rows into compact `#` tokens. */
export function nextMultiLineNoiseAfterMarquee(options: {
  readonly preview: MarqueePreview;
  readonly currentTokens: readonly NoiseSelectionToken[];
  readonly currentSelection: readonly number[];
  readonly availableNoise: readonly number[];
  readonly items: readonly NoiseSelectionItem[];
}): MultiLineNoiseMarqueeResult {
  const { preview, currentTokens, currentSelection, availableNoise, items } = options;
  const baseNoiseTokens = noiseTokensForSelection(currentTokens, currentSelection, availableNoise);
  let nextTokens: NoiseSelectionToken[];
  if (preview.mode === "add") {
    nextTokens = addNoiseSelection(baseNoiseTokens, preview.lines, availableNoise).filter(
      isNoiseSelectionToken,
    );
  } else if (preview.mode === "remove") {
    nextTokens = subtractNoiseSelection(baseNoiseTokens, preview.lines, availableNoise).filter(
      isNoiseSelectionToken,
    );
  } else {
    const ordered = availableNoise.filter((index) => preview.selection.has(index));
    nextTokens = tokensFromNoiseIndices(ordered);
  }
  const indices = resolveNoiseSelection(nextTokens, availableNoise);
  const focusKey = indices.length === 1 ? (items[indices[0]]?.key ?? null) : null;
  return { indices, tokens: nextTokens, focusKey };
}

/** Resolve one judge-line marquee release into normalized tokens, selection, and focus. */
export function nextMultiLineLinesAfterMarquee(options: {
  readonly preview: MarqueePreview;
  readonly modifiers: ListSelectionModifiers;
  readonly currentTokens: readonly LineSelectionToken[];
  readonly currentSelection: readonly number[];
  readonly available: readonly number[];
  readonly groups: readonly LineSelectionGroup[];
  readonly currentLine: number;
  readonly state: ListSelectionState<number>;
}): {
  readonly selection: number[];
  readonly tokens: LineSelectionToken[];
  readonly firstLine: number;
  readonly focus: number;
} {
  const {
    preview,
    modifiers,
    currentTokens,
    currentSelection,
    available,
    groups,
    currentLine,
    state,
  } = options;
  const baseTokens = tokensForSelection(currentTokens, currentSelection, available, groups);
  const tokens =
    preview.mode === "add"
      ? addLineSelection(baseTokens, preview.lines, available, groups)
      : preview.mode === "remove"
        ? subtractLineSelection(baseTokens, preview.lines, available, groups)
        : tokensFromLines([...preview.selection]);
  const next = resolveLineSelection(tokens, available, groups);
  const requested = Number.isInteger(preview.focus) ? preview.focus : currentLine;
  const selection = next.length ? next : [requested];
  const safeTokens = next.length ? tokens : tokensFromLines(selection);
  const focus = modifiers.shiftKey
    ? resolveMarqueeFocusLine(currentLine, preview.lines, currentLine)
    : (state.focus ?? currentLine);
  const firstLine = modifiers.shiftKey
    ? focus
    : (selection[0] ?? state.firstLine ?? state.focus ?? currentLine);
  return { selection, tokens: safeTokens, firstLine, focus };
}
