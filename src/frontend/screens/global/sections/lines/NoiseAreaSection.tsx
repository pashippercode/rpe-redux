/**
 * Noise-area group rendered inside the judge-line tree.
 *
 * Presents authored `chart.blockAreaList` entries as a collapsible folder on
 * the same visual grid as judge-line folders, with row duplicate/delete actions
 * and a low-frequency playback status indicator sampled from `NoiseAreaRuntime`
 * when the group is expanded.
 */
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import type { Chart } from "../../../../../core/global/chart/chart.ts";
import {
  isBlockAreaInverted,
  type BlockArea,
} from "../../../../../core/global/chart/noise/blockArea.ts";
import {
  formatNoiseAreaLabel,
  noiseAreaSwatchHex,
} from "../../../../../core/global/chart/noise/blockAreaTracks.ts";
import {
  NoiseAreaRuntime,
  type NoiseAreaSample,
} from "../../../../../core/global/chart/noise/noiseRuntime.ts";
import { TempoMap } from "../../../../../core/global/chart/timing/tempo.ts";
import type { EditorSession } from "../../../../../core/edit/session/session.ts";
import { blockAreaSelectionKey } from "../../../../../core/edit/noise/blockAreaSelection.ts";
import {
  deleteBlockArea,
  duplicateBlockArea,
} from "../../../../../core/edit/noise/blockAreaEdits.ts";
import { Button } from "../../../../../design/components/button/Button.tsx";
import { IconButton } from "../../../../../design/components/button/IconButton.tsx";
import { EmptyState } from "../../../../../design/components/empty-state/EmptyState.tsx";
import { ListRow } from "../../../../../design/components/list/ListRow.tsx";
import { TreeFolder } from "../../../../../design/patterns/tree/TreeFolder.tsx";
import { getLanguage, t, type MessageKey } from "../../../../../i18n/index.ts";
import { useEditorRuntime } from "../../../editor/workspace/runtime/composition/EditorRuntime.tsx";

type NoiseAreaState = NoiseAreaSample["state"];

const STATUS_LABEL_KEYS: Record<NoiseAreaState, MessageKey> = {
  active: "editorPanels.noiseArea.status.active",
  ready: "editorPanels.noiseArea.status.ready",
  disabled: "editorPanels.noiseArea.status.disabled",
  hidden: "editorPanels.noiseArea.status.hidden",
};

const STATUS_POLL_INTERVAL_MS = 150;

/** Props supplied by the judge-line tree host for the noise-area group. */
export interface NoiseAreaSectionProps {
  session: EditorSession;
  chart: Chart;
  selectedBlockAreaKey: string | null;
  folded: boolean;
  onToggleFold(): void;
  onSelectArea(areaKey: string): void;
  onNotify(message: string, kind?: string): void;
}

/** Sample current playback states across compiled area runtimes. */
function sampleAreaStates(
  runtimes: readonly NoiseAreaRuntime[],
  seconds: number,
): NoiseAreaState[] {
  return runtimes.map((areaRuntime) => areaRuntime.sampleInto(seconds).state);
}

/** True when two sampled state arrays contain the same states in order. */
function areStatesEqual(
  left: readonly NoiseAreaState[],
  right: readonly NoiseAreaState[],
): boolean {
  if (left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      return false;
    }
  }
  return true;
}

/** Collapsible noise-area group with live playback status dots and row actions. */
export function NoiseAreaSection({
  session,
  chart,
  selectedBlockAreaKey,
  folded,
  onToggleFold,
  onSelectArea,
  onNotify,
}: NoiseAreaSectionProps): React.JSX.Element {
  const runtime = useEditorRuntime();
  const areas = useMemo<readonly BlockArea[]>(
    () => chart.blockAreaList ?? [],
    [chart.blockAreaList],
  );

  // Skip compiling runtimes while collapsed or empty to avoid unnecessary work.
  const runtimes = useMemo<NoiseAreaRuntime[]>(() => {
    if (folded || areas.length === 0) {
      return [];
    }
    try {
      const tempo = new TempoMap(chart.BPMList);
      return areas.map((area) => new NoiseAreaRuntime(area, tempo));
    } catch {
      return [];
    }
  }, [folded, areas, chart.BPMList]);

  const [states, setStates] = useState<readonly NoiseAreaState[]>(() =>
    sampleAreaStates(runtimes, runtime?.providers.playback.chartSeconds() ?? 0),
  );

  useEffect(() => {
    const sampleNow = () => {
      const seconds = runtime?.providers.playback.chartSeconds() ?? 0;
      const next = sampleAreaStates(runtimes, seconds);
      setStates((previous) => (areStatesEqual(previous, next) ? previous : next));
    };
    sampleNow();
    if (folded || runtimes.length === 0 || !runtime) {
      return;
    }
    const timer = window.setInterval(sampleNow, STATUS_POLL_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [folded, runtimes, runtime]);

  const handleDuplicate = (areaKey: string) => {
    const result = duplicateBlockArea(session, areaKey, {
      label: t("editorPanels.noiseArea.undo.duplicate"),
      select: true,
    });
    if (!result.ok) {
      if (result.error) {
        onNotify(result.error, "error");
      }
      return;
    }
    if (result.id) {
      onSelectArea(result.id);
    }
  };

  const handleDelete = (areaKey: string) => {
    deleteBlockArea(session, areaKey, {
      label: t("editorPanels.noiseArea.undo.delete"),
    });
  };

  const groupTitle = t("editorPanels.noiseArea.groupTitle");
  const fallbackNoiseName =
    getLanguage() === "zh" ? groupTitle : t("editorPanels.noiseArea.inspectorTitle");

  return (
    <TreeFolder
      className="line-folder noise-area-folder"
      headerClassName="line-folder-header noise-area-folder-header"
      bodyClassName="line-folder-body"
      rowsClassName="line-folder-rows"
      reserveDragSpace={false}
      icon="layers"
      label={groupTitle}
      count={String(areas.length)}
      folded={folded}
      onToggle={onToggleFold}
      onFolderClick={onToggleFold}
      expandLabel={t("editorPanels.noiseArea.expandGroup")}
      collapseLabel={t("editorPanels.noiseArea.collapseGroup")}
      name={
        <Button
          type="button"
          variant="plain"
          className="redux-tree-folder-name"
          onClick={(event) => {
            // Prevent bubbling into TreeFolder's heading handler, which also calls onFolderClick.
            event.stopPropagation();
            onToggleFold();
          }}
        >
          {groupTitle}
        </Button>
      }
    >
      {areas.length === 0 ? (
        <EmptyState
          variant="inline"
          title={t("editorPanels.noiseArea.empty")}
          className="line-list-group-empty"
        />
      ) : (
        areas.map((area, index) => {
          const key = blockAreaSelectionKey(area, index);
          const isSelected = selectedBlockAreaKey === key;
          const swatchHex = noiseAreaSwatchHex(area.color);
          const displayName = formatNoiseAreaLabel(area, index, {
            fallbackName: fallbackNoiseName,
            includeIndex: false,
          });
          const state: NoiseAreaState = states[index] ?? "disabled";
          const statusLabel = t(STATUS_LABEL_KEYS[state]);
          return (
            <ListRow
              key={key}
              className="line-row noise-area-row"
              role="treeitem"
              selected={isSelected}
              current={isSelected}
              aria-selected={isSelected}
              aria-current={isSelected ? "true" : undefined}
              tabIndex={0}
              data-noise-area-key={key}
              onClick={() => onSelectArea(key)}
              onKeyDown={(event) => {
                if (event.target !== event.currentTarget) {
                  return;
                }
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onSelectArea(key);
                }
              }}
            >
              <span className="line-list-index noise-area-index">{`#${index}`}</span>
              <span
                className="noise-area-swatch"
                style={{ "--noise-area-swatch": swatchHex } as CSSProperties}
                aria-hidden="true"
              />
              <span className="line-list-name noise-area-name">{displayName}</span>
              {isBlockAreaInverted(area) && (
                <span className="noise-area-badge">{t("editorPanels.noiseArea.invertBadge")}</span>
              )}
              <span
                className="noise-status-dot"
                data-state={state}
                title={statusLabel}
                aria-label={statusLabel}
              />
              <span className="noise-row-actions">
                <IconButton
                  icon="copy"
                  size="small"
                  className="noise-row-action"
                  label={t("editorPanels.noiseArea.duplicate")}
                  onClick={(event) => {
                    event.stopPropagation();
                    handleDuplicate(key);
                  }}
                />
                <IconButton
                  icon="trash"
                  size="small"
                  className="noise-row-action noise-row-delete"
                  label={t("editorPanels.noiseArea.delete")}
                  onClick={(event) => {
                    event.stopPropagation();
                    handleDelete(key);
                  }}
                />
              </span>
            </ListRow>
          );
        })
      )}
    </TreeFolder>
  );
}
