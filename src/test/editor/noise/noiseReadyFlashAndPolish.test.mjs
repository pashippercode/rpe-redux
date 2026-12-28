/**
 * Verifies the unified ready-flash beat/second control helpers, multi-select
 * cross-BPM commits, status-bar noise event accounting, and Wave 1-3 UI polish.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createChart, createLine } from "../../../core/global/chart/chart.ts";
import { createDefaultBlockArea } from "../../../core/global/chart/noise/blockAreaFactory.ts";
import { TempoMap } from "../../../core/global/chart/timing/tempo.ts";
import { EditorSession, noiseActiveIntervalKey } from "../../../core/edit/session/session.ts";
import { clearBlockAreaSelection } from "../../../core/edit/noise/blockAreaSelection.ts";
import {
  resolveIntervalReadyFlash,
  toggleNoiseSelectedReadyFlash,
  updateNoiseSelectedReadyFlash,
  updateNoiseSelectedReadyFlashBeats,
} from "../../../frontend/screens/editor/inspector/events/noiseEventEdits.ts";
import {
  formatReadyFlashSeconds,
  getReadyFlashUnit,
  previewBeatDraftFooter,
  previewSecondsDraftFooter,
  restingReadyFlashFooter,
  setReadyFlashUnit,
  summarizeReadyFlashEntries,
} from "../../../frontend/screens/editor/inspector/events/noiseReadyFlashModel.ts";
import { noiseAreaSwatchHex } from "../../../core/global/chart/noise/blockAreaTracks.ts";
import {
  EditorChartInfoPresenter,
  getChartInfoRows,
} from "../../../frontend/chrome/statusbar/chartInfoPresenter.ts";

/** Build a chart with a tempo change at beat 8 (120 BPM -> 240 BPM) and two noise areas. */
function chartWithTempoChangeAndNoise() {
  const chart = createChart();
  chart.BPMList = [
    { startTime: [0, 0, 1], bpm: 120 },
    { startTime: [8, 0, 1], bpm: 240 },
  ];
  chart.judgeLineList = [createLine("L0")];
  chart.blockAreaList = [
    createDefaultBlockArea({
      name: "First",
      activeIntervals: [
        { startTime: [4, 0, 1], endTime: [6, 0, 1], readyFlash: 0.5 },
        { startTime: [12, 0, 1], endTime: [14, 0, 1], readyFlash: 0.5 },
      ],
    }),
    createDefaultBlockArea({
      name: "Second",
      activeIntervals: [
        { startTime: [4, 0, 1], endTime: [6, 0, 1], readyFlash: 0.5 },
        { startTime: [12, 0, 1], endTime: [14, 0, 1], readyFlash: 0.25 },
      ],
    }),
  ];
  return chart;
}

test("summarizeReadyFlashEntries handles same-seconds cross-BPM, same-beat diff-seconds, mixed, off, and null tempo", () => {
  const chart = chartWithTempoChangeAndNoise();
  const tempo = new TempoMap(chart.BPMList);

  // Same seconds (0.5s) across 120 BPM (1 beat) and 240 BPM (2 beats) -> sharedSeconds=0.5, beat range [1..2].
  const crossBpmSameSec = summarizeReadyFlashEntries(chart.blockAreaList[0].activeIntervals, tempo);
  assert.equal(crossBpmSameSec.toggleState, "all-on");
  assert.equal(crossBpmSameSec.beatAvailable, true);
  assert.equal(crossBpmSameSec.sharedSeconds, 0.5);
  assert.equal(crossBpmSameSec.sharedBeat, null);
  assert.deepEqual(crossBpmSameSec.minBeat, [1, 0, 1]);
  assert.deepEqual(crossBpmSameSec.maxBeat, [2, 0, 1]);

  // Different seconds (0.5s at 120 BPM, 0.25s at 240 BPM) that both equal 1 beat -> sharedBeat=[1,0,1].
  const sameBeatDiffSec = summarizeReadyFlashEntries(chart.blockAreaList[1].activeIntervals, tempo);
  assert.equal(sameBeatDiffSec.toggleState, "all-on");
  assert.equal(sameBeatDiffSec.sharedSeconds, null);
  assert.deepEqual(sameBeatDiffSec.sharedBeat, [1, 0, 1]);
  assert.equal(sameBeatDiffSec.minSeconds, 0.25);
  assert.equal(sameBeatDiffSec.maxSeconds, 0.5);

  // Mixed enabled + disabled selection -> tri-state mixed.
  const mixed = summarizeReadyFlashEntries(
    [
      { startTime: [4, 0, 1], readyFlash: 0.5 },
      { startTime: [12, 0, 1], readyFlash: false },
    ],
    tempo,
  );
  assert.equal(mixed.toggleState, "mixed");
  assert.equal(mixed.enabledCount, 1);
  assert.equal(mixed.totalCount, 2);
  assert.equal(mixed.sharedSeconds, null);
  assert.equal(mixed.sharedBeat, null);

  // All off selection -> all-off.
  const allOff = summarizeReadyFlashEntries(
    [
      { startTime: [4, 0, 1], readyFlash: false },
      { startTime: [12, 0, 1], readyFlash: 0 },
    ],
    tempo,
  );
  assert.equal(allOff.toggleState, "all-off");
  assert.equal(allOff.enabledCount, 0);

  // Missing tempo degrades cleanly to seconds-only without throwing.
  const noTempo = summarizeReadyFlashEntries(chart.blockAreaList[0].activeIntervals, null);
  assert.equal(noTempo.beatAvailable, false);
  assert.equal(noTempo.sharedSeconds, 0.5);
  assert.equal(noTempo.sharedBeat, null);

  // Interval near beat 0 flags clipsBeforeChartStart.
  const clips = summarizeReadyFlashEntries([{ startTime: [0, 1, 4], readyFlash: 0.5 }], tempo);
  assert.equal(clips.anyClipsBeforeStart, true);

  // Live draft previews & resting footers behave across units and mixed states.
  const secDraft = previewSecondsDraftFooter("0.25", [{ startTime: [4, 0, 1] }], tempo);
  assert.ok(secDraft && secDraft.text.includes("1/2"));
  const beatDraft = previewBeatDraftFooter("1/2", [{ startTime: [4, 0, 1] }], tempo);
  assert.ok(beatDraft && beatDraft.text.includes("0.25"));
  const offFooter = restingReadyFlashFooter(allOff, "seconds");
  assert.ok(offFooter && offFooter.text.length > 0);
  const mixedFooter = restingReadyFlashFooter(mixed, "beats");
  assert.ok(mixedFooter && mixedFooter.text.includes("1/2"));
});

test("formatReadyFlashSeconds and session-shared readyFlash unit state behave cleanly", () => {
  assert.equal(formatReadyFlashSeconds(0), "0");
  assert.equal(formatReadyFlashSeconds(0.5), "0.5");
  assert.equal(formatReadyFlashSeconds(0.00390625), "0.003906");
  assert.equal(formatReadyFlashSeconds(1e-7), String(1e-7));

  const previous = getReadyFlashUnit();
  try {
    setReadyFlashUnit("beats");
    assert.equal(getReadyFlashUnit(), "beats");
    setReadyFlashUnit("seconds");
    assert.equal(getReadyFlashUnit(), "seconds");
  } finally {
    setReadyFlashUnit(previous);
  }
});

test("noiseEventEdits preserves microsecond readyFlash precision, preserves enabled entries on mixed toggle, and converts beats per interval BPM", () => {
  clearBlockAreaSelection();
  const chart = chartWithTempoChangeAndNoise();
  const tempo = new TempoMap(chart.BPMList);
  const session = new EditorSession(chart);

  // High-BPM 1/128 beat seconds (~0.000488s) must not collapse to 0 via round3.
  session.noiseSelection = new Set([noiseActiveIntervalKey(0, 0)]);
  assert.equal(updateNoiseSelectedReadyFlash(session, 0.000488), true);
  assert.deepEqual(resolveIntervalReadyFlash(session.chart.blockAreaList[0].activeIntervals[0]), {
    enabled: true,
    seconds: 0.000488,
  });

  // Multi-select across 120 BPM (beat 4) and 240 BPM (beat 12): setting 1/2 beat writes 0.25s and 0.125s atomically.
  session.noiseSelection = new Set([noiseActiveIntervalKey(0, 0), noiseActiveIntervalKey(0, 1)]);
  assert.equal(updateNoiseSelectedReadyFlashBeats(session, tempo, [0, 1, 2]), true);
  assert.equal(session.chart.blockAreaList[0].activeIntervals[0].readyFlash, 0.25);
  assert.equal(session.chart.blockAreaList[0].activeIntervals[1].readyFlash, 0.125);

  // Single undo restores both intervals together.
  assert.equal(session.travel("undo"), true);
  assert.equal(session.chart.blockAreaList[0].activeIntervals[0].readyFlash, 0.000488);
  assert.equal(session.chart.blockAreaList[0].activeIntervals[1].readyFlash, 0.5);

  // Toggle enable from a mixed selection preserves enabled interval (0.75s) and restores disabled one (0.3s).
  session.noiseSelection = new Set([noiseActiveIntervalKey(0, 0)]);
  assert.equal(updateNoiseSelectedReadyFlash(session, 0.75), true);
  session.noiseSelection = new Set([noiseActiveIntervalKey(0, 1)]);
  assert.equal(updateNoiseSelectedReadyFlash(session, false), true);
  session.noiseSelection = new Set([noiseActiveIntervalKey(0, 0), noiseActiveIntervalKey(0, 1)]);
  assert.equal(toggleNoiseSelectedReadyFlash(session, true, 0.3), true);
  assert.equal(session.chart.blockAreaList[0].activeIntervals[0].readyFlash, 0.75);
  assert.equal(session.chart.blockAreaList[0].activeIntervals[1].readyFlash, 0.3);

  // Toggle disable sets every selected interval to false.
  assert.equal(toggleNoiseSelectedReadyFlash(session, false, 0.3), true);
  assert.equal(session.chart.blockAreaList[0].activeIntervals[0].readyFlash, false);
  assert.equal(session.chart.blockAreaList[0].activeIntervals[1].readyFlash, false);
});

test("EditorChartInfoPresenter counts blockAreaList events in totalEvents and shows noise readouts in noise view", () => {
  clearBlockAreaSelection();
  const chart = chartWithTempoChangeAndNoise();
  // Each default BlockArea carries 5 initial track events + 2 activeIntervals = 7.
  // Adding a second moveX event to area 0 brings area 0 to 8, area 1 to 7, total noise to 15.
  chart.blockAreaList[0].moveXEvents = [
    ...chart.blockAreaList[0].moveXEvents,
    {
      id: "nx-0",
      startTime: [0, 0, 1],
      endTime: [2, 0, 1],
      start: 0,
      end: 100,
      easingType: 1,
    },
  ];
  const session = new EditorSession(chart);
  const presenter = new EditorChartInfoPresenter();
  try {
    // Line view: standard 6 keys; totalEvents = line events + 15 noise events.
    presenter.render(session, "00 h, 00 m, 01 s");
    const lineRow = new Map(getChartInfoRows()[0].items.map((item) => [item.key, item.text]));
    assert.equal(lineRow.has("notes"), true);
    assert.equal(lineRow.has("events"), true);
    const lineEventCount = Number((lineRow.get("events") ?? "").match(/(\d+)$/u)?.[1] ?? "0");
    const totalEventCount = Number((lineRow.get("totalEvents") ?? "").match(/(\d+)$/u)?.[1] ?? "0");
    assert.equal(totalEventCount, lineEventCount + 15);

    // Single-area noise timeline view (area #0): exposes noiseAreas (2) and noiseEvents (8).
    session.openNoiseTimeline(0);
    presenter.render(session, "00 h, 00 m, 01 s");
    const singleNoiseRow = new Map(
      getChartInfoRows()[0].items.map((item) => [item.key, item.text]),
    );
    assert.equal(singleNoiseRow.has("noiseAreas"), true);
    assert.equal(singleNoiseRow.has("noiseEvents"), true);
    assert.match(singleNoiseRow.get("noiseAreas") ?? "", /2$/u);
    assert.match(singleNoiseRow.get("noiseEvents") ?? "", /8$/u);
    assert.equal(
      Number((singleNoiseRow.get("totalEvents") ?? "").match(/(\d+)$/u)?.[1] ?? "0"),
      totalEventCount,
    );

    // Multi-noise view covering both areas -> noiseEvents = 15.
    session.setMultiLineNoiseIndices([0, 1], { enable: true });
    presenter.render(session, "00 h, 00 m, 01 s");
    const multiNoiseRow = new Map(getChartInfoRows()[0].items.map((item) => [item.key, item.text]));
    assert.match(multiNoiseRow.get("noiseEvents") ?? "", /15$/u);
  } finally {
    clearBlockAreaSelection();
    presenter.dispose();
  }
});

test("noise UI polish contracts: uppercase swatch hex, layers icon, drill-down integration, and multi-line mode guard", () => {
  assert.equal(noiseAreaSwatchHex([1, 0, 0.5]), "#FF0080");
  assert.equal(noiseAreaSwatchHex(undefined), "#FF5454");

  const folderSrc = readFileSync(
    "src/frontend/screens/editor/lineSelection/NoiseSelectionFolder.tsx",
    "utf8",
  );
  const sectionSrc = readFileSync(
    "src/frontend/screens/global/sections/lines/NoiseAreaSection.tsx",
    "utf8",
  );
  const multiLineSrc = readFileSync(
    "src/frontend/screens/editor/inspector/multiLine/MultiLinePanel.tsx",
    "utf8",
  );
  const linePanelSrc = readFileSync(
    "src/frontend/screens/global/sections/lines/LinePanel.tsx",
    "utf8",
  );
  const linesPanelSrc = readFileSync(
    "src/frontend/screens/global/sections/lines/LinesPanel.tsx",
    "utf8",
  );
  assert.match(folderSrc, /icon="layers"/u);
  assert.doesNotMatch(folderSrc, /icon="fx"/u);
  assert.match(folderSrc, /noiseAreaSwatchHex/u);
  assert.match(sectionSrc, /icon="layers"/u);
  assert.doesNotMatch(sectionSrc, /icon="fx"/u);
  assert.match(multiLineSrc, /session\.multiLineMode === "notes" \?/u);
  assert.match(linePanelSrc, /editorPanels\.linePanel\.detailNoiseTitle/u);
  assert.match(linePanelSrc, /<NoiseAreaInspector/u);
  assert.match(linesPanelSrc, /openNoiseTimeline\(areaKey,\s*\{\s*multiLine:\s*false\s*\}\)/u);
  assert.match(linesPanelSrc, /setLineView\("properties"\)/u);
});
