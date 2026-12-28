/**
 * Selection state and target resolution for native noise areas (`blockAreaList`).
 *
 * Uses a local observable cell so inspectors, stage overlays, and editing
 * helpers share one selected area identity without coupling to judge-line
 * selection state.
 */
import type { Chart } from "../../global/chart/chart.ts";
import type { BlockArea } from "../../global/chart/noise/blockArea.ts";
import { createValue, type ValueCell } from "../../state/values.ts";

/** Resolved selection snapshot for the currently selected noise area. */
export interface SelectedBlockArea {
  readonly area: BlockArea;
  readonly index: number;
  readonly key: string;
}

const INDEX_KEY_PATTERN = /^index:(\d+)$/;

/** Return the stable selection key for a noise area, preferring its `id`. */
export function blockAreaSelectionKey(area: BlockArea, index: number): string {
  return typeof area.id === "string" && area.id.length > 0 ? area.id : `index:${index}`;
}

/**
 * Resolve a noise-area target (`id`, `"index:<n>"`, or non-negative index) to
 * its slot in `chart.blockAreaList`, returning `-1` when not found.
 */
export function resolveBlockAreaIndex(
  chart: Chart | null | undefined,
  target: string | number | null | undefined,
): number {
  const areas = chart?.blockAreaList;
  if (!Array.isArray(areas) || areas.length === 0 || target === null || target === undefined) {
    return -1;
  }
  if (typeof target === "number") {
    return Number.isInteger(target) && target >= 0 && target < areas.length ? target : -1;
  }
  if (typeof target !== "string" || target.length === 0) {
    return -1;
  }
  for (let index = 0; index < areas.length; index += 1) {
    const area = areas[index];
    if (area && typeof area.id === "string" && area.id === target) {
      return index;
    }
  }
  const match = INDEX_KEY_PATTERN.exec(target);
  if (match) {
    const index = Number.parseInt(match[1], 10);
    if (Number.isSafeInteger(index) && index >= 0 && index < areas.length) {
      return index;
    }
  }
  return -1;
}

/** Observable selection key for the active native noise area, or `null`. */
export const selectedBlockAreaId: ValueCell<string | null> = createValue<string | null>({
  initial: null,
});

/** Select a noise area by its selection key, or clear when `null`. */
export function selectBlockArea(id: string | null): void {
  selectedBlockAreaId.set(id);
}

/** Clear the active noise-area selection. */
export function clearBlockAreaSelection(): void {
  selectedBlockAreaId.set(null);
}

/** Resolve the currently selected noise area against `chart`, or `null`. */
export function getSelectedBlockArea(chart: Chart | null | undefined): SelectedBlockArea | null {
  const key = selectedBlockAreaId.get();
  const index = resolveBlockAreaIndex(chart, key);
  if (index < 0) {
    return null;
  }
  const area = chart?.blockAreaList?.[index];
  if (!area) {
    return null;
  }
  return {
    area,
    index,
    key: blockAreaSelectionKey(area, index),
  };
}
