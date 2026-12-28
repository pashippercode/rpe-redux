/**
 * Inspector form for selected native noise-area transform events and active intervals.
 *
 * Supports single selection, multi-selection of events or intervals, and mixed
 * event-plus-interval selections, delegating every mutation to `noiseEventEdits.ts`
 * so prior chart snapshots stay immutable and each gesture records one undo step.
 */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import type { EditorSession } from "../../../../../core/edit/session/session.ts";
import type { TempoGrid } from "../../../../../core/global/chart/editing/editGrid.ts";
import type { BlockAreaEventTrackName } from "../../../../../core/global/chart/noise/blockArea.ts";
import { formatNoiseAreaLabel } from "../../../../../core/global/chart/noise/blockAreaTracks.ts";
import { setEventHooked } from "../../../../../core/global/chart/chart.ts";
import { compareBeats, isBeat, type Beat } from "../../../../../core/global/chart/timing/beat.ts";
import { TempoMap } from "../../../../../core/global/chart/timing/tempo.ts";
import { clamp01, formatFixedNumber } from "../../../../../core/utils/numbers.ts";
import { Button } from "../../../../../design/components/button/Button.tsx";
import {
  EasingCurveEditor,
  type EasingCurvePatch,
} from "../../../../../design/components/easing/EasingCurveEditor.tsx";
import { FieldRow } from "../../../../../design/components/field/FieldRow.tsx";
import { FieldRows } from "../../../../../design/components/field/FieldRows.tsx";
import { Input } from "../../../../../design/components/input/Input.tsx";
import { SliderField } from "../../../../../design/components/slider/SliderField.tsx";
import { numericWheel } from "../../../../../design/controls/numericWheel.ts";
import { writeInputValue } from "../../../../../design/controls/nativeValue.ts";
import { getLanguage, t } from "../../../../../i18n/index.ts";
import { useEditingFeature } from "../../../settings/editingCapabilities.ts";
import { resolveCurveValues } from "../../sampling/samplingCurveModel.ts";
import { BeatField } from "../beat/BeatField.tsx";
import { steppedEventValue } from "./eventFieldModel.ts";
import { NoiseReadyFlashControl } from "./NoiseReadyFlashControl.tsx";
import {
  applyNoiseSelectedCurve,
  commitNoiseSelectedBeats,
  commitNoiseSelectedEvents,
  noiseTrackDisplayLabel,
  toggleNoiseSelectedReadyFlash,
  updateNoiseSelectedReadyFlash,
  updateNoiseSelectedReadyFlashBeats,
  type SelectedNoiseEventItem,
  type SelectedNoiseIntervalItem,
  type SelectedNoiseItem,
} from "./noiseEventEdits.ts";

/** Props passed to {@link NoiseEventInspectorView} from `eventInspector.ts`. */
export interface NoiseEventInspectorViewProps {
  session: EditorSession;
  tempo?: TempoGrid;
  items: readonly SelectedNoiseItem[];
  reportError: (error: unknown) => void;
  notify: (message: string, kind?: string) => void;
  refresh: () => void;
  setLiveEventEdit: (active: boolean) => void;
  onNudge: (value: Beat, direction: number) => Beat | null;
}

const ZERO_BEAT: Beat = [0, 0, 1];

/** Wheel and stepper increment for a noise transform track. */
function noiseValueStep(track: BlockAreaEventTrackName, isUnitSizeBox: boolean): number {
  switch (track) {
    case "moveXEvents":
    case "moveYEvents":
      return 10;
    case "rotateEvents":
      return 5;
    case "scaleXEvents":
    case "scaleYEvents":
      return isUnitSizeBox ? 5 : 0.1;
  }
}

/** Short unit suffix displayed beside start/end value labels when unambiguous. */
function noiseValueUnit(track: BlockAreaEventTrackName, isUnitSizeBox: boolean): string {
  switch (track) {
    case "moveXEvents":
    case "moveYEvents":
      return "px";
    case "rotateEvents":
      return "°";
    case "scaleXEvents":
    case "scaleYEvents":
      return isUnitSizeBox ? "px" : "×";
  }
}

/** Shared unit when every selected noise event uses the same unit; otherwise empty. */
function sharedNoiseEventUnit(events: readonly SelectedNoiseEventItem[]): string {
  if (events.length === 0) {
    return "";
  }
  const first = noiseValueUnit(events[0].track, events[0].isUnitSizeBox);
  return events.every((item) => noiseValueUnit(item.track, item.isUnitSizeBox) === first)
    ? first
    : "";
}

/** Editable numeric start/end field for selected noise transform events. */
function NoiseValueField({
  session,
  field,
  label,
  value,
  step,
  disabled = false,
  reportError,
  refresh,
  setLiveEventEdit,
}: {
  session: EditorSession;
  field: "start" | "end";
  label: string;
  value: number;
  step: number;
  disabled?: boolean;
  reportError: (error: unknown) => void;
  refresh: () => void;
  setLiveEventEdit: (active: boolean) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const focusValueRef = useRef<string | null>(null);
  const formatted = formatFixedNumber(value);
  const [draft, setDraft] = useState<string | null>(null);
  const [optimistic, setOptimistic] = useState<{ base: number; text: string } | null>(null);
  const activeOptimistic = optimistic && optimistic.base === value ? optimistic.text : null;
  const display = draft ?? activeOptimistic ?? formatted;

  const commit = (raw: string, keepDraft: boolean) => {
    const trimmed = raw.trim();
    const parsed = Number(trimmed);
    if (!trimmed || !Number.isFinite(parsed)) {
      setDraft(keepDraft ? formatted : null);
      setOptimistic(null);
      return;
    }
    const nextText = formatFixedNumber(parsed);
    setDraft(keepDraft ? nextText : null);
    setOptimistic(parsed === value ? null : { base: value, text: nextText });
    try {
      commitNoiseSelectedEvents(
        session,
        t("editorPanels.inspector.event.modify", { field: label }),
        (current) => {
          const next = current.inst
            ? { ...current, start: parsed, end: parsed }
            : { ...current, [field]: parsed };
          if (current.start === next.start && current.end === next.end) {
            return current;
          }
          return next;
        },
      );
    } catch (error) {
      setDraft(keepDraft ? formatted : null);
      setOptimistic(null);
      reportError(error);
    }
  };
  const commitRef = useRef(commit);
  useEffect(() => {
    commitRef.current = commit;
  });

  useEffect(() => {
    const input = inputRef.current;
    if (!input) {
      return;
    }
    return numericWheel(input, step, undefined, () => commitRef.current(input.value, false));
  }, [step]);

  const onKeyDown = (keyEvent: ReactKeyboardEvent<HTMLInputElement>) => {
    const input = keyEvent.currentTarget;
    if (keyEvent.key === "Enter") {
      keyEvent.preventDefault();
      commit(input.value, true);
      focusValueRef.current = input.value;
      return;
    }
    if (keyEvent.key === "Escape") {
      keyEvent.preventDefault();
      setDraft(formatted);
      writeInputValue(input, formatted);
      focusValueRef.current = formatted;
      return;
    }
    if (keyEvent.key !== "ArrowUp" && keyEvent.key !== "ArrowDown") {
      return;
    }
    keyEvent.preventDefault();
    const current = Number(input.value);
    if (!Number.isFinite(current)) {
      return;
    }
    const multiplier = keyEvent.shiftKey ? 10 : keyEvent.ctrlKey ? 5 : 1;
    const direction = keyEvent.key === "ArrowUp" ? 1 : -1;
    const next = steppedEventValue(current, step, direction, multiplier);
    const nextText = String(next);
    setDraft(nextText);
    writeInputValue(input, nextText);
    commit(nextText, true);
  };

  const id = `noise-event-field-${field}`;
  return (
    <FieldRow
      layout="inline"
      density="compact"
      htmlFor={id}
      label={label}
      control={
        <Input
          ref={inputRef}
          id={id}
          type="number"
          data-redux-wheel="custom"
          step="any"
          stepper={{
            decrease: step,
            increase: step,
            decreaseOuter: step * 10,
            increaseOuter: step * 10,
          }}
          data-inspector-field={field}
          disabled={disabled}
          value={display}
          onChange={(inputEvent) => setDraft(inputEvent.currentTarget.value)}
          onFocus={(focusEvent) => {
            focusValueRef.current = focusEvent.currentTarget.value;
            setDraft(formatted);
            setLiveEventEdit(true);
          }}
          onKeyDown={onKeyDown}
          onNumericWheel={(next) => commit(next, false)}
          onBlur={(blurEvent) => {
            const raw = blurEvent.currentTarget.value;
            if (raw !== focusValueRef.current) {
              commit(raw, false);
            } else {
              setDraft(null);
            }
            focusValueRef.current = null;
            setLiveEventEdit(false);
            queueMicrotask(() => {
              if (!session.liveEventEdit) {
                refresh();
              }
            });
          }}
        />
      }
    />
  );
}

/** Editable easing range slider (`0..1`) that commits once per drag gesture. */
function NoiseEasingRangeField({
  session,
  field,
  title,
  range,
  onDraft,
  onCommit,
  setLiveEventEdit,
  refresh,
}: {
  session: EditorSession;
  field: "easingLeft" | "easingRight";
  title: string;
  range: number;
  onDraft(value: number): void;
  onCommit(value: number): void;
  setLiveEventEdit: (active: boolean) => void;
  refresh: () => void;
}) {
  const id = `noise-event-field-${field}`;
  return (
    <FieldRow
      layout="inline"
      density="compact"
      htmlFor={id}
      label={title}
      control={
        <SliderField
          id={id}
          min={0}
          max={1}
          step={0.01}
          value={range}
          data-inspector-field={field}
          aria-label={title}
          onChange={(input) => onDraft(Number(input.currentTarget.value))}
          onCommit={onCommit}
          onFocus={() => setLiveEventEdit(true)}
          onBlur={() => {
            setLiveEventEdit(false);
            queueMicrotask(() => {
              if (!session.liveEventEdit) {
                refresh();
              }
            });
          }}
        />
      }
    />
  );
}

/** Renders inspector controls for selected native noise-area timeline entries. */
export function NoiseEventInspectorView({
  session,
  tempo,
  items,
  reportError,
  refresh,
  setLiveEventEdit,
  onNudge,
}: NoiseEventInspectorViewProps) {
  const bezierEnabled = useEditingFeature("bezier");
  const easingRangeEnabled = useEditingFeature("easingRange");
  const [rangeDraft, setRangeDraft] = useState<{
    easingLeft: number | null;
    easingRight: number | null;
  }>({ easingLeft: null, easingRight: null });

  const resolvedTempo = useMemo<TempoGrid | null>(() => {
    if (tempo) {
      return tempo;
    }
    try {
      return new TempoMap(session.chart.BPMList);
    } catch {
      return null;
    }
  }, [session.chart.BPMList, tempo]);

  const primary = items[0];
  if (!primary) {
    return null;
  }
  const events = items.filter((item): item is SelectedNoiseEventItem => item.kind === "event");
  const intervals = items.filter(
    (item): item is SelectedNoiseIntervalItem => item.kind === "active",
  );
  const isMixed = events.length > 0 && intervals.length > 0;
  const isEventsOnly = events.length > 0 && intervals.length === 0;
  const isIntervalsOnly = intervals.length > 0 && events.length === 0;

  const fallbackNoiseName =
    getLanguage() === "zh"
      ? t("editorPanels.noiseArea.groupTitle")
      : t("editorPanels.noiseArea.inspectorTitle");
  const areaLabel = formatNoiseAreaLabel(primary.area, primary.areaIndex, {
    fallbackName: fallbackNoiseName,
  });
  const kindLabel =
    primary.kind === "active"
      ? t("editorPanels.noiseTimeline.trackActive")
      : noiseTrackDisplayLabel(primary.track, primary.isUnitSizeBox);
  const baseTarget = `${areaLabel} · ${kindLabel}`;
  const targetLabel =
    items.length > 1
      ? `${baseTarget} · ${t("editorPanels.noiseTimeline.inspector.selectedCount", { count: items.length })}`
      : baseTarget;

  const primaryStartBeat: Beat =
    primary.kind === "active" ? primary.interval.startTime : primary.event.startTime;
  const primaryEndBeat: Beat =
    primary.kind === "active" ? primary.interval.endTime : primary.event.endTime;

  const safely = (action: () => void) => {
    try {
      action();
    } catch (error) {
      reportError(error);
    }
  };

  const commitBeat = (field: "startTime" | "endTime", beat: Beat): boolean => {
    if (!isBeat(beat) || compareBeats(beat, ZERO_BEAT) < 0) {
      reportError(new Error(t("editorPanels.noiseArea.intervals.invalidRange")));
      return false;
    }
    for (const item of items) {
      const startTime = item.kind === "active" ? item.interval.startTime : item.event.startTime;
      const endTime = item.kind === "active" ? item.interval.endTime : item.event.endTime;
      const nextStart = field === "startTime" ? beat : startTime;
      const nextEnd = field === "endTime" ? beat : endTime;
      if (compareBeats(nextEnd, nextStart) < 0) {
        reportError(new Error(t("editorPanels.noiseArea.intervals.invalidRange")));
        return false;
      }
    }
    commitNoiseSelectedBeats(session, field, beat);
    return true;
  };

  const nudgeBeat = (beat: Beat, direction: number): Beat => onNudge(beat, direction) ?? beat;

  const onBeatFocusChange = (focused: boolean) => {
    setLiveEventEdit(focused);
    if (!focused) {
      queueMicrotask(() => {
        if (!session.liveEventEdit) {
          refresh();
        }
      });
    }
  };

  const deleteButton = (
    <Button
      type="button"
      variant="outlined"
      className="wide-button"
      onClick={() =>
        safely(() => {
          session.deleteNoiseSelection();
        })
      }
    >
      {t("editorPanels.noiseTimeline.inspector.deleteSelected")}
    </Button>
  );

  const beatRows = (
    <>
      <FieldRow
        layout="inline"
        density="compact"
        htmlFor="noise-event-field-startTime"
        label={t("editorPanels.inspector.field.startTime")}
        control={(id) => (
          <BeatField
            id={id}
            value={primaryStartBeat}
            onCommit={(beat) => commitBeat("startTime", beat)}
            onNudge={nudgeBeat}
            preservePartsOnBlur
            commitOnEnter={false}
            commitScope="events"
            onFocusChange={onBeatFocusChange}
            dataField="startTime"
          />
        )}
      />
      <FieldRow
        layout="inline"
        density="compact"
        htmlFor="noise-event-field-endTime"
        label={t("editorPanels.inspector.field.endTime")}
        control={(id) => (
          <BeatField
            id={id}
            value={primaryEndBeat}
            onCommit={(beat) => commitBeat("endTime", beat)}
            onNudge={nudgeBeat}
            preservePartsOnBlur
            commitOnEnter={false}
            commitScope="events"
            onFocusChange={onBeatFocusChange}
            dataField="endTime"
          />
        )}
      />
    </>
  );

  const targetRow = (
    <FieldRow
      layout="inline"
      density="compact"
      label={t("editorPanels.noiseTimeline.inspector.target")}
      control={<span>{targetLabel}</span>}
    />
  );

  if (isMixed) {
    return (
      <>
        <FieldRows>
          {targetRow}
          {beatRows}
        </FieldRows>
        <p className="hint">{t("editorPanels.noiseTimeline.inspector.mixedHint")}</p>
        {deleteButton}
      </>
    );
  }

  if (isIntervalsOnly) {
    const intervalSelectionKey = intervals.map((item) => item.key).join("|");
    return (
      <>
        <FieldRows>
          {targetRow}
          {beatRows}
          <NoiseReadyFlashControl
            key={intervalSelectionKey}
            layout="rows"
            idPrefix="noise-event-field"
            dataInspectorField="readyFlash"
            entries={intervals.map((item) => item.interval)}
            tempo={resolvedTempo}
            division={session.division}
            onToggleEnabled={(enable, fallbackSeconds) => {
              safely(() => {
                toggleNoiseSelectedReadyFlash(session, enable, fallbackSeconds);
              });
            }}
            onCommitSeconds={(nextValue) => {
              safely(() => {
                updateNoiseSelectedReadyFlash(session, nextValue);
              });
            }}
            onCommitBeat={(leadBeat) => {
              if (!resolvedTempo) {
                return false;
              }
              safely(() => {
                updateNoiseSelectedReadyFlashBeats(session, resolvedTempo, leadBeat);
              });
              return true;
            }}
            onError={(message) => reportError(new Error(message))}
            onFocusChange={onBeatFocusChange}
          />
        </FieldRows>
        {deleteButton}
      </>
    );
  }

  if (!isEventsOnly) {
    return null;
  }

  const primaryEventItem = events[0];
  const primaryEvent = primaryEventItem.event;
  const valueStep = noiseValueStep(primaryEventItem.track, primaryEventItem.isUnitSizeBox);
  const unit = sharedNoiseEventUnit(events);
  const startLabel = unit
    ? `${t("editorPanels.inspector.event.startValue")} (${unit})`
    : t("editorPanels.inspector.event.startValue");
  const endLabel = unit
    ? `${t("editorPanels.inspector.event.endValue")} (${unit})`
    : t("editorPanels.inspector.event.endValue");

  const startValue = typeof primaryEvent.start === "number" ? primaryEvent.start : 0;
  const endValue = typeof primaryEvent.end === "number" ? primaryEvent.end : startValue;

  const curveValues = resolveCurveValues({
    bezier: primaryEvent.bezier,
    bezierPoints: primaryEvent.bezierPoints,
    easingLeft: primaryEvent.easingLeft,
    easingRight: primaryEvent.easingRight,
  });

  const setDraftRange = (field: "easingLeft" | "easingRight", value: number | null) =>
    setRangeDraft((current) =>
      current[field] === value ? current : { ...current, [field]: value },
    );

  const liveRange = (field: "easingLeft" | "easingRight") => {
    const stored = clamp01(Number(primaryEvent[field] ?? (field === "easingRight" ? 1 : 0)));
    const draft = rangeDraft[field];
    return draft === null || Math.abs(draft - stored) < 1e-9 ? stored : draft;
  };

  const commitRange = (field: "easingLeft" | "easingRight", next: number) => {
    const stored = clamp01(Number(primaryEvent[field] ?? (field === "easingRight" ? 1 : 0)));
    if (clamp01(next) === stored) {
      setDraftRange(field, null);
      return;
    }
    try {
      applyNoiseSelectedCurve(session, { [field]: clamp01(next) });
    } catch (error) {
      setDraftRange(field, null);
      reportError(error);
    }
  };

  const curveMode = bezierEnabled && curveValues.bezier ? "bezier" : "easing";
  const rangeVisible =
    easingRangeEnabled ||
    Number(primaryEvent.easingLeft ?? 0) !== 0 ||
    Number(primaryEvent.easingRight ?? 1) !== 1;

  return (
    <>
      <FieldRows>
        {targetRow}
        {beatRows}
        <NoiseValueField
          key={`${primaryEventItem.key}:start`}
          session={session}
          field="start"
          label={startLabel}
          value={startValue}
          step={valueStep}
          reportError={reportError}
          refresh={refresh}
          setLiveEventEdit={setLiveEventEdit}
        />
        <NoiseValueField
          key={`${primaryEventItem.key}:end`}
          session={session}
          field="end"
          label={endLabel}
          value={endValue}
          step={valueStep}
          disabled={Boolean(primaryEvent.inst)}
          reportError={reportError}
          refresh={refresh}
          setLiveEventEdit={setLiveEventEdit}
        />
        <FieldRow
          layout="inline"
          density="compact"
          htmlFor="noise-event-field-inst"
          label={t("editorPanels.inspector.event.hook")}
          control={(id) => (
            <Input
              id={id}
              type="checkbox"
              checked={Boolean(primaryEvent.inst)}
              onChange={(input) => {
                const checked = input.currentTarget.checked;
                safely(() => {
                  commitNoiseSelectedEvents(
                    session,
                    t("editorPanels.inspector.event.modifyHook"),
                    (current) => {
                      const hooked = setEventHooked(current, checked);
                      if (
                        Boolean(current.inst) === Boolean(hooked.inst) &&
                        current.start === hooked.start &&
                        current.end === hooked.end
                      ) {
                        return current;
                      }
                      return hooked;
                    },
                  );
                });
              }}
            />
          )}
        />
      </FieldRows>
      <EasingCurveEditor
        mode={curveMode}
        easingType={Number(primaryEvent.easingType ?? 1)}
        bezier={curveValues.bezier}
        bezierPoints={curveValues.bezierPoints}
        easingLeft={liveRange("easingLeft")}
        easingRight={liveRange("easingRight")}
        startValue={startValue}
        endValue={endValue}
        onChange={(patch: EasingCurvePatch) => {
          safely(() => {
            applyNoiseSelectedCurve(session, patch);
          });
        }}
        easingLabel={t("editorPanels.inspector.event.easing")}
        rangeIds={{
          left: "noise-event-field-easingLeft",
          right: "noise-event-field-easingRight",
        }}
        modeClassName="is-block"
        bezierKey={`${primaryEventItem.key}:${events.length}:bezier`}
        showRange={rangeVisible}
        bezierEnabled={() => bezierEnabled}
        easingRangeEnabled={() => easingRangeEnabled}
        renderRangeField={(field, row) => (
          <NoiseEasingRangeField
            session={session}
            field={field}
            title={row.label}
            range={liveRange(field)}
            onDraft={(value) => setDraftRange(field, value)}
            onCommit={(value) => commitRange(field, value)}
            refresh={refresh}
            setLiveEventEdit={setLiveEventEdit}
          />
        )}
      />
      {deleteButton}
    </>
  );
}
