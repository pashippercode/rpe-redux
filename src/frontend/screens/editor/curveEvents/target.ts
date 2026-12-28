/**
 * Pure target resolution for curve trajectory generation.
 *
 * Keeps one target grammar across judge lines (`0`) and native noise areas
 * (`#0`, `#1-3`, `#all`) by delegating explicit expressions to
 * `parseLineSelectionInput`, while defaulting an empty expression to follow
 * the editor's active judge line or noise selection automatically.
 */
import type { Chart } from "../../../../core/global/chart/chart.ts";
import { formatNoiseAreaLabel } from "../../../../core/global/chart/noise/blockAreaTracks.ts";
import {
  lineSelectionGroups,
  parseLineSelectionInput,
} from "../../../../core/edit/state/lineSelectionInput.ts";
import type { NoiseTimelineMode } from "../../../../core/edit/session/session.ts";
import { getLanguage, hasMessage, tRaw, type MessageParams } from "../../../../i18n/index.ts";

/** Resolved curve authoring target: one judge line, one/many native noise areas, or invalid input. */
export type ResolvedCurveTarget =
  | {
      readonly kind: "line";
      readonly lineIndex: number;
      readonly source: "auto" | "explicit";
      readonly invalid: false;
    }
  | {
      readonly kind: "noise";
      readonly areaIndices: readonly number[];
      readonly source: "auto" | "explicit";
      readonly invalid: false;
    }
  | {
      readonly kind: "invalid";
      readonly source: "auto" | "explicit";
      readonly invalid: true;
      readonly reason:
        | "syntax"
        | "mixed"
        | "missingNoise"
        | "missingLine"
        | "multiLineUnsupported"
        | "unselectedNoise";
    };

/** Inputs used to resolve the active curve target from session and draft state. */
export interface ResolveCurveTargetInput {
  readonly chart: Chart;
  readonly expression: string;
  readonly activeLineIndex: number;
  readonly noiseMode: NoiseTimelineMode;
  readonly selectedNoiseIndex: number | null;
  readonly multiLineNoiseIndices: readonly number[];
}

/**
 * Resolve one localized message key with a bilingual fallback when Wave 4 i18n
 * keys are pending catalog merge.
 */
export function curveLocalizedText(
  key: string,
  fallbackEn: string,
  fallbackZh: string,
  params?: MessageParams,
): string {
  if (hasMessage(key)) {
    return tRaw(key, params);
  }
  const template = getLanguage() === "zh" ? fallbackZh : fallbackEn;
  if (!params) {
    return template;
  }
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
}

/** Resolve the current judge-line or native noise-area target(s) for curve generation. */
export function resolveCurveTarget(input: ResolveCurveTargetInput): ResolvedCurveTarget {
  const lines = input.chart.judgeLineList ?? [];
  const areas = input.chart.blockAreaList ?? [];
  const availableLines = lines.map((unused, index) => index);
  const availableNoise = areas.map((unused, index) => index);
  const trimmed = input.expression.trim();

  if (!trimmed) {
    if (input.noiseMode === "multi" && availableNoise.length > 0) {
      const filtered = input.multiLineNoiseIndices.filter(
        (index) => Number.isInteger(index) && index >= 0 && index < areas.length,
      );
      if (filtered.length > 0) {
        return { kind: "noise", areaIndices: filtered, source: "auto", invalid: false };
      }
      if (
        input.selectedNoiseIndex !== null &&
        input.selectedNoiseIndex >= 0 &&
        input.selectedNoiseIndex < areas.length
      ) {
        return {
          kind: "noise",
          areaIndices: [input.selectedNoiseIndex],
          source: "auto",
          invalid: false,
        };
      }
      return { kind: "invalid", source: "auto", invalid: true, reason: "unselectedNoise" };
    }
    if (
      input.noiseMode === "single" &&
      input.selectedNoiseIndex !== null &&
      input.selectedNoiseIndex >= 0 &&
      input.selectedNoiseIndex < areas.length
    ) {
      return {
        kind: "noise",
        areaIndices: [input.selectedNoiseIndex],
        source: "auto",
        invalid: false,
      };
    }
    const clampedLine =
      lines.length > 0 ? Math.max(0, Math.min(input.activeLineIndex, lines.length - 1)) : 0;
    return { kind: "line", lineIndex: clampedLine, source: "auto", invalid: false };
  }

  const parsed = parseLineSelectionInput(
    trimmed,
    availableLines,
    lineSelectionGroups(input.chart),
    availableNoise,
  );
  if (!parsed) {
    if (trimmed.includes("#") && availableNoise.length === 0) {
      return { kind: "invalid", source: "explicit", invalid: true, reason: "missingNoise" };
    }
    if (!trimmed.includes("#") && availableLines.length === 0) {
      return { kind: "invalid", source: "explicit", invalid: true, reason: "missingLine" };
    }
    return { kind: "invalid", source: "explicit", invalid: true, reason: "syntax" };
  }
  if (parsed.lines.length > 0 && parsed.noiseIndices.length > 0) {
    return { kind: "invalid", source: "explicit", invalid: true, reason: "mixed" };
  }
  if (parsed.noiseIndices.length > 0) {
    return {
      kind: "noise",
      areaIndices: parsed.noiseIndices,
      source: "explicit",
      invalid: false,
    };
  }
  if (parsed.lines.length > 1 && parsed.current === undefined) {
    return { kind: "invalid", source: "explicit", invalid: true, reason: "multiLineUnsupported" };
  }
  const lineIndex = parsed.current ?? parsed.line;
  if (lineIndex < 0 || lineIndex >= lines.length) {
    return { kind: "invalid", source: "explicit", invalid: true, reason: "missingLine" };
  }
  return { kind: "line", lineIndex, source: "explicit", invalid: false };
}

/** Format a compact label describing an auto-resolved target. */
export function formatCurveAutoTargetLabel(chart: Chart, target: ResolvedCurveTarget): string {
  if (target.kind === "line") {
    return curveLocalizedText(
      "editorPanels.curvePreview.target.lineOption",
      "Line {index}",
      "判定线 {index}",
      { index: target.lineIndex },
    );
  }
  if (target.kind === "noise") {
    if (target.areaIndices.length === 1) {
      const index = target.areaIndices[0];
      const fallback = getLanguage() === "zh" ? "噪域" : "Noise";
      return formatNoiseAreaLabel(chart.blockAreaList?.[index], index, { fallbackName: fallback });
    }
    const first = target.areaIndices[0];
    const last = target.areaIndices[target.areaIndices.length - 1];
    const contiguous =
      target.areaIndices.length > 1 &&
      target.areaIndices.every((value, idx) => value === first + idx);
    return contiguous ? `#${first}-${last}` : `#${target.areaIndices.join(",")}`;
  }
  if (target.kind === "invalid" && target.reason === "unselectedNoise") {
    return "";
  }
  return "";
}
