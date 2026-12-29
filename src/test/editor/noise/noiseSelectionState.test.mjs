/** Regression tests for native noise selection remapping and mode cleanup. */
import assert from "node:assert/strict";
import test from "node:test";
import { EditorSession, noiseActiveIntervalKey } from "../../../core/edit/session/session.ts";
import { restoreSelection, selectionState } from "../../../core/edit/session/selectionHistory.ts";
import {
  clearBlockAreaSelection,
  selectBlockArea,
  selectedBlockAreaId,
} from "../../../core/edit/noise/blockAreaSelection.ts";
import {
  deleteBlockArea,
  duplicateBlockArea,
  removeActiveInterval,
} from "../../../core/edit/noise/blockAreaEdits.ts";
import { leaveMultiLineEditing } from "../../../core/edit/multiLine/multiLineEdit.ts";
import { createChart, createLine } from "../../../core/global/chart/chart.ts";
import { createDefaultBlockArea } from "../../../core/global/chart/noise/blockAreaFactory.ts";

function chartWithAreas(count) {
  const chart = createChart();
  chart.judgeLineList = [createLine("L0")];
  chart.blockAreaList = Array.from({ length: count }, (_, index) =>
    createDefaultBlockArea({
      name: `N${index}`,
      activeIntervals: [{ startTime: [0, 0, 1], endTime: [2, 0, 1] }],
    }),
  );
  return chart;
}

test("deleting, duplicating, and trimming noise areas remaps selections by identity", () => {
  const chart = chartWithAreas(3);
  for (const area of chart.blockAreaList) {
    area.activeIntervals = [
      { startTime: [0, 0, 1], endTime: [2, 0, 1] },
      { startTime: [2, 0, 1], endTime: [4, 0, 1] },
    ];
  }
  const session = new EditorSession(chart);
  clearBlockAreaSelection();
  session.setMultiLineNoiseIndices([1, 2], { enable: true });
  session.noiseSelection = new Set([noiseActiveIntervalKey(1, 0)]);

  assert.equal(deleteBlockArea(session, 0), true);
  assert.deepEqual(session.multiLineNoiseIndices, [0, 1]);
  assert.deepEqual(session.targetNoiseIndices, [0, 1]);
  assert.deepEqual([...session.noiseSelection], [noiseActiveIntervalKey(0, 0)]);

  const duplicateSession = new EditorSession(chartWithAreas(3));
  clearBlockAreaSelection();
  duplicateSession.setMultiLineNoiseIndices([1, 2], { enable: true });
  duplicateSession.noiseSelection = new Set([noiseActiveIntervalKey(1, 0)]);
  assert.equal(duplicateBlockArea(duplicateSession, 0).ok, true);
  assert.deepEqual(duplicateSession.multiLineNoiseIndices, [2, 3]);
  assert.deepEqual([...duplicateSession.noiseSelection], [noiseActiveIntervalKey(2, 0)]);

  const intervalSession = new EditorSession(chartWithAreas(1));
  intervalSession.chart.blockAreaList[0].activeIntervals = [0, 2, 4, 6].map((start) => ({
    startTime: [start, 0, 1],
    endTime: [start + 1, 0, 1],
  }));
  intervalSession.noiseSelection = new Set([noiseActiveIntervalKey(0, 2)]);
  assert.equal(removeActiveInterval(intervalSession, 0, 0).ok, true);
  assert.deepEqual([...intervalSession.noiseSelection], [noiseActiveIntervalKey(0, 1)]);
});

test("leaving noise multi-line clears noise selection and restores ordinary judge-line mode", () => {
  const chart = chartWithAreas(2);
  const session = new EditorSession(chart);
  clearBlockAreaSelection();
  selectBlockArea(session.chart.blockAreaList[0].id);
  session.setMultiLineNoiseIndices([0, 1], { enable: true });
  session.noiseSelection = new Set([noiseActiveIntervalKey(0, 0)]);
  session.setMultiLineSelection([0], { persist: false });
  assert.equal(session.multiLineEnabled, true);
  assert.equal(session.isMultiLineNoise, true);

  session.setMultiLineMode("notes");
  assert.equal(session.noiseSelection.size, 0);
  assert.equal(selectedBlockAreaId.get(), null);
  assert.equal(session.noiseMode, "none");

  selectBlockArea(session.chart.blockAreaList[0].id);
  session.setMultiLineEnabled(true, "noise");
  session.noiseSelection = new Set([noiseActiveIntervalKey(0, 0)]);
  leaveMultiLineEditing(session);
  assert.equal(session.noiseSelection.size, 0);
  assert.equal(selectedBlockAreaId.get(), null);
  assert.equal(session.noiseMode, "none");
});

test("authored noise selection tokens survive selection snapshots and restore", () => {
  const session = new EditorSession(chartWithAreas(5));
  clearBlockAreaSelection();
  session.setMultiLineNoiseIndices([0, 2, 4], {
    tokens: [{ kind: "noiseRange", start: 0, end: 4, step: 2 }],
    enable: true,
  });
  const snapshot = selectionState(session);
  session.setMultiLineNoiseIndices([1], {
    tokens: [{ kind: "noise", index: 1 }],
    enable: true,
  });
  restoreSelection(session, snapshot);
  assert.deepEqual(session.multiLineNoiseIndices, [0, 2, 4]);
  assert.deepEqual(session.multiLineNoiseTokens, [
    { kind: "noiseRange", start: 0, end: 4, step: 2 },
  ]);
});
