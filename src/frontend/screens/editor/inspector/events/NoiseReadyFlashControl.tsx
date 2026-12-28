/**
 * Shared ready-flash duration control supporting synchronized seconds and beat editing.
 *
 * Persisted `BlockAreaInterval.readyFlash` values remain seconds (or boolean); the
 * unit switch (`s | beat`) is purely session-local view state so toggling units never
 * mutates the chart, creates undo entries, or introduces round-trip drift. Beat
 * submissions convert each target entry backward from its own `startTime` via
 * `core/global/chart/noise/readyFlash.ts`.
 */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import type { TempoGrid } from "../../../../../core/global/chart/editing/editGrid.ts";
import {
  addBeats,
  beatFromFraction,
  compareBeats,
  subtractBeats,
  type Beat,
} from "../../../../../core/global/chart/timing/beat.ts";
import { DEFAULT_NOISE_READY_FLASH } from "../../../../../core/global/chart/noise/blockAreaFactory.ts";
import {
  READY_FLASH_BEAT_PRECISION,
  formatReadyFlashBeat,
  normalizeReadyFlashSeconds,
  parseReadyFlashBeatInput,
  readyFlashBeatToSeconds,
} from "../../../../../core/global/chart/noise/readyFlash.ts";
import { FieldRow } from "../../../../../design/components/field/FieldRow.tsx";
import { Input } from "../../../../../design/components/input/Input.tsx";
import { Segmented } from "../../../../../design/components/segmented/Segmented.tsx";
import { t } from "../../../../../i18n/index.ts";
import {
  formatReadyFlashSeconds,
  getReadyFlashUnit,
  previewBeatDraftFooter,
  previewSecondsDraftFooter,
  readyFlashText,
  restingReadyFlashFooter,
  safeConvertReadyFlashToBeat,
  setReadyFlashUnit,
  subscribeReadyFlashUnit,
  summarizeReadyFlashEntries,
  type ReadyFlashEntry,
  type ReadyFlashUnit,
} from "./noiseReadyFlashModel.ts";

export type { ReadyFlashEntry, ReadyFlashSummary, ReadyFlashUnit } from "./noiseReadyFlashModel.ts";
export {
  formatReadyFlashSeconds,
  getReadyFlashUnit,
  setReadyFlashUnit,
  summarizeReadyFlashEntries,
} from "./noiseReadyFlashModel.ts";

/** Props for {@link NoiseReadyFlashControl}. */
export interface NoiseReadyFlashControlProps {
  readonly entries: readonly ReadyFlashEntry[];
  readonly tempo: TempoGrid | null;
  /** Current timeline beat subdivision used for beat-mode wheel stepping (defaults to 4). */
  readonly division?: number;
  readonly idPrefix: string;
  /**
   * - `"rows"`: renders the toggle row followed by the duration row (`NoiseEventInspectorView`, legacy `EventInspectorView`).
   * - `"duration-only"`: renders only the duration row (`NoiseIntervalsEditor` card body).
   */
  readonly layout: "rows" | "duration-only";
  /** Optional `data-inspector-field` attribute preserved on the primary input. */
  readonly dataInspectorField?: string;
  /** Commit a uniform ready-flash value in seconds (`>= 0`) or boolean across all entries. */
  onCommitSeconds(value: number | boolean): boolean | void;
  /** Commit a beat lead across all entries (converted per entry from its own `startTime`). */
  onCommitBeat(leadBeat: Beat, secondsPerEntry: readonly number[]): boolean | void;
  /** Toggle handler for `layout="rows"` (supports mixed -> enable all without overwriting enabled items). */
  onToggleEnabled?(enable: boolean, fallbackSeconds: number): boolean | void;
  /** Report validation or commit errors to the host surface. */
  onError(message: string): void;
  /** Notify the host when focus enters or leaves the editable input. */
  onFocusChange?(focused: boolean): void;
}

/** Props for the compact card-header ready-flash toggle used in `NoiseIntervalsEditor`. */
export interface NoiseReadyFlashCardToggleProps {
  readonly id: string;
  readonly enabled: boolean;
  onToggle(enable: boolean): void;
}

const ZERO_BEAT: Beat = [0, 0, 1];
const VALIDATION_FLASH_MS = 520;

/** Compact ready-flash checkbox placed inside an interval card's header bar. */
export function NoiseReadyFlashCardToggle({
  id,
  enabled,
  onToggle,
}: NoiseReadyFlashCardToggleProps) {
  return (
    <label htmlFor={id} className="noise-interval-flash-toggle">
      <Input
        id={id}
        type="checkbox"
        checked={enabled}
        onChange={(event) => onToggle(event.currentTarget.checked)}
      />
      <span className="noise-interval-flash-toggle-label">
        {t("editorPanels.noiseTimeline.inspector.readyFlashEnabled")}
      </span>
    </label>
  );
}

/** Shared single-row ready-flash duration control with synchronized `s | beat` mode switching. */
export function NoiseReadyFlashControl({
  entries,
  tempo,
  division = 4,
  idPrefix,
  layout,
  dataInspectorField,
  onCommitSeconds,
  onCommitBeat,
  onToggleEnabled,
  onError,
  onFocusChange,
}: NoiseReadyFlashControlProps) {
  const preferredUnit = useSyncExternalStore(
    subscribeReadyFlashUnit,
    getReadyFlashUnit,
    getReadyFlashUnit,
  );
  const summary = useMemo(() => summarizeReadyFlashEntries(entries, tempo), [entries, tempo]);
  const unit: ReadyFlashUnit = summary.beatAvailable ? preferredUnit : "seconds";

  const [lastPositiveSeconds, setLastPositiveSeconds] = useState<number>(
    () => summary.representativePositiveSeconds ?? DEFAULT_NOISE_READY_FLASH,
  );
  const effectivePositiveSeconds =
    summary.representativePositiveSeconds !== null && summary.representativePositiveSeconds > 0
      ? summary.representativePositiveSeconds
      : lastPositiveSeconds;

  const inputRef = useRef<HTMLInputElement>(null);
  const focusValueRef = useRef<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [validationFlash, setValidationFlash] = useState(false);
  const flashTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
        flashTimerRef.current = null;
      }
    },
    [],
  );

  const triggerValidationFlash = () => {
    setValidationFlash(false);
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current);
    }
    queueMicrotask(() => setValidationFlash(true));
    flashTimerRef.current = window.setTimeout(() => {
      flashTimerRef.current = null;
      setValidationFlash(false);
    }, VALIDATION_FLASH_MS);
  };

  const disabled = summary.toggleState === "all-off";
  const isMixedDisplay =
    !disabled &&
    (summary.toggleState === "mixed" ||
      (unit === "seconds" ? summary.sharedSeconds === null : summary.sharedBeat === null));

  const rememberedBeatText = useMemo(() => {
    if (!summary.beatAvailable || entries.length === 0) {
      return null;
    }
    const conv = safeConvertReadyFlashToBeat(tempo, entries[0].startTime, effectivePositiveSeconds);
    return conv ? formatReadyFlashBeat(conv.beat) : null;
  }, [effectivePositiveSeconds, entries, summary.beatAvailable, tempo]);

  const restingValue = (() => {
    if (disabled) {
      if (unit === "beats" && rememberedBeatText !== null) {
        return rememberedBeatText;
      }
      return formatReadyFlashSeconds(effectivePositiveSeconds);
    }
    if (isMixedDisplay) {
      return "";
    }
    if (unit === "seconds") {
      return formatReadyFlashSeconds(summary.sharedSeconds ?? 0);
    }
    return formatReadyFlashBeat(summary.sharedBeat ?? ZERO_BEAT);
  })();

  const display = draft ?? restingValue;
  const placeholder = isMixedDisplay ? t("editorPanels.linePanel.mixed") : undefined;

  const commitSeconds = (raw: string, keepDraft: boolean) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      if (isMixedDisplay) {
        setDraft(keepDraft ? "" : null);
        return;
      }
      setDraft(keepDraft ? restingValue : null);
      triggerValidationFlash();
      onError(readyFlashText("invalidSeconds"));
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed) || parsed < 0) {
      setDraft(keepDraft ? restingValue : null);
      triggerValidationFlash();
      onError(readyFlashText("invalidSeconds"));
      return;
    }
    const normalized = normalizeReadyFlashSeconds(parsed);
    if (normalized > 0) {
      setLastPositiveSeconds(normalized);
    }
    setDraft(keepDraft ? formatReadyFlashSeconds(normalized) : null);
    try {
      const accepted = onCommitSeconds(normalized);
      if (accepted === false) {
        setDraft(keepDraft ? restingValue : null);
      }
    } catch (error) {
      setDraft(keepDraft ? restingValue : null);
      onError(error instanceof Error ? error.message : readyFlashText("invalidSeconds"));
    }
  };

  const commitBeat = (raw: string, keepDraft: boolean) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      if (isMixedDisplay) {
        setDraft(keepDraft ? "" : null);
        return;
      }
      setDraft(keepDraft ? restingValue : null);
      triggerValidationFlash();
      onError(readyFlashText("invalidBeat"));
      return;
    }
    const leadBeat = parseReadyFlashBeatInput(trimmed);
    if (!leadBeat || !tempo) {
      setDraft(keepDraft ? restingValue : null);
      triggerValidationFlash();
      onError(readyFlashText("invalidBeat"));
      return;
    }
    const secondsPerEntry: number[] = [];
    try {
      for (const entry of entries) {
        secondsPerEntry.push(readyFlashBeatToSeconds(tempo, entry.startTime, leadBeat));
      }
    } catch (error) {
      setDraft(keepDraft ? restingValue : null);
      triggerValidationFlash();
      onError(error instanceof Error ? error.message : readyFlashText("invalidBeat"));
      return;
    }
    const firstPositive = secondsPerEntry.find((value) => value > 0);
    if (firstPositive !== undefined) {
      setLastPositiveSeconds(firstPositive);
    }
    setDraft(keepDraft ? formatReadyFlashBeat(leadBeat) : null);
    try {
      const accepted = onCommitBeat(leadBeat, secondsPerEntry);
      if (accepted === false) {
        setDraft(keepDraft ? restingValue : null);
      }
    } catch (error) {
      setDraft(keepDraft ? restingValue : null);
      onError(error instanceof Error ? error.message : readyFlashText("invalidBeat"));
    }
  };

  const commit = (raw: string, keepDraft: boolean) => {
    if (unit === "beats") {
      commitBeat(raw, keepDraft);
    } else {
      commitSeconds(raw, keepDraft);
    }
  };

  const beatWheelRef = useRef<(event: WheelEvent) => void>(() => {});
  useEffect(() => {
    beatWheelRef.current = (event: WheelEvent) => {
      if (
        unit !== "beats" ||
        disabled ||
        !tempo ||
        document.activeElement !== inputRef.current ||
        event.defaultPrevented ||
        event.deltaY === 0
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const direction = event.deltaY < 0 ? 1 : -1;
      const safeDivision = Number.isSafeInteger(division) && division > 0 ? division : 4;
      const stepBeat: Beat = event.altKey
        ? beatFromFraction(1, READY_FLASH_BEAT_PRECISION)
        : event.shiftKey
          ? [1, 0, 1]
          : beatFromFraction(1, safeDivision);
      const baseBeat =
        (draft !== null ? parseReadyFlashBeatInput(draft) : null) ??
        summary.sharedBeat ??
        (entries[0]
          ? safeConvertReadyFlashToBeat(tempo, entries[0].startTime, entries[0].readyFlash)?.beat
          : null) ??
        ZERO_BEAT;
      const moved =
        direction > 0 ? addBeats(baseBeat, stepBeat) : subtractBeats(baseBeat, stepBeat);
      const clamped = compareBeats(moved, ZERO_BEAT) < 0 ? ZERO_BEAT : moved;
      const formatted = formatReadyFlashBeat(clamped);
      focusValueRef.current = formatted;
      commitBeat(formatted, true);
    };
  });

  useEffect(() => {
    const input = inputRef.current;
    if (!input || unit !== "beats") {
      return;
    }
    const listener = (event: WheelEvent) => beatWheelRef.current(event);
    input.addEventListener("wheel", listener, { passive: false });
    return () => input.removeEventListener("wheel", listener);
  }, [unit]);

  const footerInfo = useMemo(() => {
    if (draft !== null) {
      const live =
        unit === "seconds"
          ? previewSecondsDraftFooter(draft, entries, tempo)
          : previewBeatDraftFooter(draft, entries, tempo);
      if (live) {
        return live;
      }
    }
    return restingReadyFlashFooter(summary, unit);
  }, [draft, entries, summary, tempo, unit]);

  const toggleId = `${idPrefix}-readyFlashEnabled`;
  const durationId = `${idPrefix}-readyFlashDuration`;

  const handleToggleChange = (nextChecked: boolean) => {
    setDraft(null);
    const enable = summary.toggleState === "mixed" ? true : nextChecked;
    const fallback =
      effectivePositiveSeconds > 0 ? effectivePositiveSeconds : DEFAULT_NOISE_READY_FLASH;
    if (!enable && effectivePositiveSeconds > 0) {
      setLastPositiveSeconds(effectivePositiveSeconds);
    }
    if (onToggleEnabled) {
      onToggleEnabled(enable, fallback);
      return;
    }
    onCommitSeconds(enable ? fallback : false);
  };

  const handleUnitChange = (nextUnit: ReadyFlashUnit) => {
    if (nextUnit === unit || !summary.beatAvailable) {
      return;
    }
    setDraft(null);
    setReadyFlashUnit(nextUnit);
  };

  const durationRow = (
    <FieldRow
      layout="inline"
      density="compact"
      htmlFor={durationId}
      label={readyFlashText("durationLabel")}
      disabled={disabled}
      tipDescription={summary.beatAvailable ? readyFlashText("beatTip") : undefined}
      footer={
        footerInfo ? (
          <span
            className="noise-ready-flash-footer"
            data-tone={footerInfo.warning ? "warning" : undefined}
            data-tip-desc={summary.beatAvailable ? readyFlashText("beatTip") : undefined}
          >
            {footerInfo.text}
          </span>
        ) : undefined
      }
      control={
        <div className="noise-ready-flash-control">
          <Input
            ref={inputRef}
            id={durationId}
            className="noise-ready-flash-input"
            type={unit === "seconds" ? "number" : "text"}
            inputMode="decimal"
            min={unit === "seconds" ? 0 : undefined}
            step={unit === "seconds" ? 0.05 : undefined}
            holdsValue={unit === "beats"}
            textAlign="right"
            spellCheck={false}
            disabled={disabled}
            placeholder={placeholder}
            data-inspector-field={dataInspectorField}
            data-ready-flash-unit={unit}
            data-redux-wheel={unit === "beats" ? "custom" : undefined}
            data-validation-flash={validationFlash ? "true" : undefined}
            tipDescription={unit === "beats" ? readyFlashText("beatTip") : undefined}
            value={display}
            onChange={(event) => setDraft(event.currentTarget.value)}
            onNumericWheel={unit === "seconds" ? (next) => commitSeconds(next, false) : undefined}
            onFocus={(event) => {
              focusValueRef.current = event.currentTarget.value;
              setDraft(restingValue);
              onFocusChange?.(true);
            }}
            onKeyDown={(keyEvent: ReactKeyboardEvent<HTMLInputElement>) => {
              if (keyEvent.key === "Enter") {
                keyEvent.preventDefault();
                commit(keyEvent.currentTarget.value, true);
                focusValueRef.current = keyEvent.currentTarget.value;
              } else if (keyEvent.key === "Escape") {
                keyEvent.preventDefault();
                setDraft(restingValue);
                focusValueRef.current = restingValue;
              }
            }}
            onBlur={(blurEvent) => {
              const raw = blurEvent.currentTarget.value;
              if (raw !== focusValueRef.current) {
                commit(raw, false);
              } else {
                setDraft(null);
              }
              focusValueRef.current = null;
              onFocusChange?.(false);
            }}
          />
          {summary.beatAvailable && (
            <Segmented<ReadyFlashUnit>
              className="noise-ready-flash-unit"
              ariaLabel={readyFlashText("unitAria")}
              disabled={disabled}
              value={unit}
              options={[
                { value: "seconds", label: readyFlashText("unitSeconds") },
                { value: "beats", label: readyFlashText("unitBeats") },
              ]}
              onChange={handleUnitChange}
            />
          )}
        </div>
      }
    />
  );

  if (layout === "duration-only") {
    return durationRow;
  }

  return (
    <>
      <FieldRow
        layout="inline"
        density="compact"
        htmlFor={toggleId}
        label={t("editorPanels.noiseTimeline.inspector.readyFlashEnabled")}
        control={(id) => (
          <Input
            id={id}
            type="checkbox"
            checked={summary.toggleState === "all-on"}
            indeterminate={summary.toggleState === "mixed"}
            onChange={(event) => handleToggleChange(event.currentTarget.checked)}
          />
        )}
      />
      {durationRow}
    </>
  );
}
