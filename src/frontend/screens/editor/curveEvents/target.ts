/**
 * Presents resolved curve targets as localized labels for the inspector.
 *
 * Target grammar and auto-follow resolution live in
 * `core/edit/events/curveTarget.ts` so they stay independent of the UI layer.
 */
import type { Chart } from "../../../../core/global/chart/chart.ts";
import { formatNoiseAreaLabel } from "../../../../core/global/chart/noise/blockAreaTracks.ts";
import type { ResolvedCurveTarget } from "../../../../core/edit/events/curveTarget.ts";
import { t } from "../../../../i18n/index.ts";

/** Format a compact label describing an auto-resolved target. */
export function formatCurveAutoTargetLabel(chart: Chart, target: ResolvedCurveTarget): string {
  if (target.kind === "line") {
    return t("editorPanels.curvePreview.target.lineOption", { index: target.lineIndex });
  }
  if (target.kind === "noise") {
    if (target.areaIndices.length === 1) {
      const index = target.areaIndices[0];
      return formatNoiseAreaLabel(chart.blockAreaList?.[index], index, {
        fallbackName: t("editorPanels.noiseArea.groupTitle"),
      });
    }
    const first = target.areaIndices[0];
    const last = target.areaIndices[target.areaIndices.length - 1];
    const contiguous =
      target.areaIndices.length > 1 &&
      target.areaIndices.every((value, idx) => value === first + idx);
    return contiguous ? `#${first}-${last}` : `#${target.areaIndices.join(",")}`;
  }
  return "";
}
