/**
 * Noise-mode switching and legacy-noise conversion helpers for the judge-line panel.
 *
 * Keeps destructive conflict confirmations and `_reduxNoiseLine` -> `blockAreaList`
 * migration logic beside the line panel without pushing `LinePanel.tsx` past the
 * file-size limit.
 */
import type { Chart } from "../../../../../core/global/chart/chart.ts";
import { lineNoiseConflicts } from "../../../../../core/global/chart/noise/lineNoiseConflicts.ts";
import {
  noiseAreaForLine,
  noiseLineSettings,
  setNoiseLineMode,
} from "../../../../../core/global/chart/noise/noiseLine.ts";
import { TempoMap } from "../../../../../core/global/chart/timing/tempo.ts";
import type { EditorSession } from "../../../../../core/edit/session/session.ts";
import { convertNoiseLineToBlockArea } from "../../../../../core/edit/noise/blockAreaEdits.ts";
import { t } from "../../../../../i18n/index.ts";
import { requestConfirm } from "../../../../overlays/modals/prompts.ts";

/** Switches the active judge line between standard and legacy noise-line rendering. */
export async function changeLineNoiseMode(
  session: EditorSession,
  mode: "normal" | "inverted",
  checked: boolean,
  onCommit: (label: string, chart: Chart, index?: number) => void,
  notify: (message: string, kind?: string) => void,
): Promise<void> {
  const source = session.chart;
  const index = session.lineIndex;
  const line = source.judgeLineList?.[index];
  if (!line) {
    return;
  }
  let clear = false;
  if (checked) {
    const conflicts = lineNoiseConflicts(line);
    const existing = noiseLineSettings(line);
    const textureConflict = !existing && conflicts.textures > 0;
    if (conflicts.notes || conflicts.alphaEvents || conflicts.speedEvents || textureConflict) {
      const details = [
        conflicts.notes || conflicts.alphaEvents || conflicts.speedEvents
          ? t("editorPanels.linePanel.noiseConflictDescription", { ...conflicts })
          : "",
        textureConflict
          ? t("editorPanels.linePanel.noiseConflictTexture", { textures: conflicts.textures })
          : "",
      ].filter(Boolean);
      clear = await requestConfirm({
        title: t("editorPanels.linePanel.noiseConflictTitle"),
        description: details.join(" "),
        label: t("editorPanels.linePanel.noiseClear"),
        cancelLabel: t("editorPanels.linePanel.noiseCancel"),
        destructive: true,
      });
      if (!clear) {
        return;
      }
    }
  }
  if (session.chart !== source || session.lineIndex !== index) {
    notify(t("editorPanels.linePanel.noiseChanged"), "warning");
    return;
  }
  try {
    const next = setNoiseLineMode(line, checked ? mode : "off", clear);
    let exportSupported = true;
    if (checked) {
      try {
        noiseAreaForLine(next, new TempoMap(source.BPMList), source);
      } catch {
        exportSupported = false;
      }
    }
    const lines = [...(source.judgeLineList ?? [])];
    lines[index] = next;
    onCommit(t("editorPanels.linePanel.noiseChange"), { ...source, judgeLineList: lines }, index);
    if (!exportSupported) {
      notify(t("editorPanels.linePanel.noiseUnsupported"), "warning");
    }
  } catch {
    notify(t("editorPanels.linePanel.noiseUnsupported"), "warning");
  }
}

/** Converts the active legacy `_reduxNoiseLine` into a top-level `blockAreaList` entry. */
export function convertSelectedNoiseLine(
  session: EditorSession,
  notify: (message: string, kind?: string) => void,
  onSelectBlockArea?: (areaKey: string) => void,
): void {
  const result = convertNoiseLineToBlockArea(session, session.lineIndex, {
    label: t("editorPanels.linePanel.convertNoiseLine"),
    select: true,
  });
  if (!result.ok) {
    notify(
      t("editorPanels.linePanel.convertNoiseLineFailed", {
        reason: result.error ?? "",
      }),
      "warning",
    );
    return;
  }
  if (result.id) {
    onSelectBlockArea?.(result.id);
  }
  notify(t("editorPanels.linePanel.convertNoiseLineDone"), "info");
}
