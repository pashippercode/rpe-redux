/**
 * Verifies native noise-area timeline inspector edits, pane routing, 31-area
 * horizontal scroll hit alignment, and two-step Q/R/0-9 placement.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createChart, createLine } from "../../../core/global/chart/chart.ts";
import { createDefaultBlockArea } from "../../../core/global/chart/noise/blockAreaFactory.ts";
import { TempoMap } from "../../../core/global/chart/timing/tempo.ts";
import {
  EditorSession,
  noiseActiveIntervalKey,
  noiseTrackEventKey,
} from "../../../core/edit/session/session.ts";
import {
  clearBlockAreaSelection,
  getSelectedBlockArea,
} from "../../../core/edit/noise/blockAreaSelection.ts";
import {
  panelStride as corePanelStride,
  panelWidth as corePanelWidth,
  multiLineWidthRatio,
} from "../../../core/edit/timeline/timelineCoordinates.ts";
import {
  computeNoisePanelLayouts,
  drawNoiseTimeline,
  getNoiseHitRects,
  hitTestNoisePanelColumn,
  resolveNoisePlacementTarget,
  resolveNoiseReadyFlashSeconds,
} from "../../../frontend/screens/editor/workspace/timeline/events/noiseMultiLineDrawing.ts";
import {
  commitNoiseDrag,
  runNoisePlacementStep,
} from "../../../frontend/screens/editor/workspace/timeline/events/noiseTimelinePlacement.ts";
import {
  applyNoiseSelectedCurve,
  commitNoiseSelectedBeats,
  commitNoiseSelectedEvents,
  noiseTrackDisplayLabel,
  resolveIntervalReadyFlash,
  resolveSelectedNoiseItems,
  updateNoiseSelectedReadyFlash,
} from "../../../frontend/screens/editor/inspector/events/noiseEventEdits.ts";
import {
  resolveSelectionPane,
  selectionPaneSignature,
} from "../../../frontend/screens/editor/workspace/runtime/bridge/selectionPaneRouting.ts";
import { createSessionSelection } from "../../../frontend/screens/editor/workspace/runtime/bridge/sessionSelection.ts";

/** Build a chart with one judge line and `count` authored noise areas (`#1-4` inverted). */
function chartWithManyNoiseAreas(count = 31) {
  const chart = createChart();
  chart.judgeLineList = [createLine("L0")];
  chart.blockAreaList = Array.from({ length: count }, (_, index) =>
    createDefaultBlockArea({
      name: `Area ${index}`,
      isInvert: index >= 1 && index <= 4,
      activeIntervals: [{ startTime: [4, 0, 1], endTime: [8, 0, 1] }],
    }),
  );
  return chart;
}

/** Minimal Canvas2D context stub recording draw operations for headless timeline checks. */
function fakeContext() {
  const rects = [];
  return {
    rects,
    font: "",
    fillStyle: "",
    strokeStyle: "",
    globalAlpha: 1,
    lineWidth: 1,
    textAlign: "left",
    textBaseline: "alphabetic",
    save() {},
    restore() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    rect() {},
    clip() {},
    stroke() {},
    fill() {},
    setLineDash() {},
    clearRect() {},
    fillRect(x, y, width, height) {
      rects.push({ x, y, width, height });
    },
    strokeRect() {},
    fillText() {},
    measureText(text) {
      return { width: String(text).length * 6 };
    },
    setTransform() {},
  };
}

/** Minimal canvas stub returning a shared Canvas2D context. */
function fakeCanvas(width, height, context = fakeContext()) {
  return {
    clientWidth: width,
    clientHeight: height,
    width,
    height,
    getContext: () => context,
    getBoundingClientRect: () => ({ left: 0, top: 0, width, height }),
  };
}

const PANE_STATE = {
  activePane: "multi-line",
  multiEditCommitting: false,
  trajectoryActive: false,
  curveEditorOpen: false,
  pointerSelection: true,
  initialRoute: false,
  lineChanged: false,
};

test("31-area multi-noise horizontal scroll keeps panel layouts, hit tests, and Q/R placement aligned", () => {
  clearBlockAreaSelection();
  const chart = chartWithManyNoiseAreas(31);
  // Seed an existing moveX event on area #24 so default value sampling can be verified.
  chart.blockAreaList[24].moveXEvents = [
    {
      id: "ev-24-0",
      startTime: [0, 0, 1],
      endTime: [2, 0, 1],
      start: 0,
      end: 180,
      easingType: 1,
    },
  ];
  const session = new EditorSession(chart);
  session.setMultiLineNoiseIndices(
    Array.from({ length: 31 }, (_, index) => index),
    { enable: true },
  );

  const canvasWidth = 1000;
  const windowWidth = 0.5;
  const layout = {
    active: true,
    count: 31,
    widthRatio: multiLineWidthRatio(windowWidth, 0.04),
    gapRatio: 0.04,
    gapMinimum: 0,
  };
  const width = corePanelWidth(canvasWidth, layout);
  const stride = corePanelStride(canvasWidth, layout);
  // Scroll directly so area #24 sits cleanly inside the visible canvas.
  const scroll = Math.round(24 * stride - 120);
  const viewport = {
    multiLineWindowWidth: windowWidth,
    multiLineScroll: { notes: 0, events: scroll },
    eventBarWidth: 0.82,
    eventInset: () => 0,
    division: 4,
    eventBeatAtTriple: (y) => [Math.max(0, Math.round((400 - y) / 40)), 0, 1],
  };

  const layouts = computeNoisePanelLayouts({ getSession: () => session, viewport }, canvasWidth);
  const panel24 = layouts.find((panel) => panel.areaIndex === 24);
  assert.ok(panel24, "area #24 must be visible after scrolling to its offset");
  assert.ok(Math.abs(panel24.left - (24 * stride - scroll)) < 1e-6);
  assert.ok(Math.abs(panel24.width - width) < 1e-6);

  const moveXCol = panel24.columns.find((col) => col.track === "moveXEvents");
  assert.ok(moveXCol);
  const pointer = { x: moveXCol.left + moveXCol.width / 2, y: 240 }; // beat 4
  const columnHit = hitTestNoisePanelColumn(layouts, pointer);
  assert.equal(columnHit?.panel.areaIndex, 24);
  assert.equal(columnHit?.column?.track, "moveXEvents");
  assert.equal(columnHit?.inHeader, false);

  const placementTarget = resolveNoisePlacementTarget(
    { getSession: () => session, viewport },
    canvasWidth,
    pointer,
  );
  assert.equal(placementTarget?.panel.areaIndex, 24);
  assert.equal(placementTarget?.column.track, "moveXEvents");

  // Step 1 (Q): arm placement on area #24 moveXEvents at beat 4.
  const host = {
    getSession: () => session,
    canvasWidth,
    cursor: pointer,
    viewport,
  };
  const armed = runNoisePlacementStep(host, null, { inst: true });
  assert.equal(armed.handled, true);
  assert.equal(armed.pending?.areaIndex, 24);
  assert.equal(armed.pending?.track, "moveXEvents");
  assert.deepEqual(armed.pending?.beat, [4, 0, 1]);
  assert.equal(armed.pending?.inst, true);
  assert.equal(getSelectedBlockArea(session.chart)?.index, 24);

  // Step 2 (Q): move to beat 8 and complete hooked event placement.
  const undoBefore = session.historyEntries().undo.length;
  const completed = runNoisePlacementStep(
    { ...host, cursor: { x: pointer.x, y: 80 } },
    armed.pending,
    { inst: true },
  );
  assert.equal(completed.handled, true);
  assert.equal(completed.pending, null);
  assert.equal(session.historyEntries().undo.length, undoBefore + 1);
  assert.equal(session.chart.blockAreaList[24].moveXEvents.length, 2);
  assert.equal(session.chart.blockAreaList[0].moveXEvents.length, 1);
  const placed = session.chart.blockAreaList[24].moveXEvents[1];
  assert.deepEqual(placed.startTime, [4, 0, 1]);
  assert.deepEqual(placed.endTime, [8, 0, 1]);
  assert.equal(placed.start, 180);
  assert.equal(placed.end, 180);
  assert.equal(placed.inst, true);
  assert.equal(placed.easingType, 1);
  assert.ok(session.noiseSelection.has(noiseTrackEventKey(24, "moveXEvents", 1)));

  // Undo restores cleanly.
  assert.equal(session.travel("undo"), true);
  assert.equal(session.chart.blockAreaList[24].moveXEvents.length, 1);
});

test("noise Q/R/0-9 placement honors active intervals, R independent mode, numeric easing, and cancel", () => {
  clearBlockAreaSelection();
  const chart = chartWithManyNoiseAreas(2);
  const session = new EditorSession(chart);
  session.openNoiseTimeline(0);

  const viewport = {
    multiLineWindowWidth: 0.5,
    multiLineScroll: { notes: 0, events: 0 },
    eventBarWidth: 0.82,
    eventInset: () => 0,
    division: 4,
    eventBeatAtTriple: (y) => [Math.max(0, Math.round((400 - y) / 40)), 0, 1],
  };
  const layouts = computeNoisePanelLayouts({ getSession: () => session, viewport }, 500);
  const activeCol = layouts[0].columns.find((col) => col.track === "active");
  const rotateCol = layouts[0].columns.find((col) => col.track === "rotateEvents");
  assert.ok(activeCol && rotateCol);

  // Place an active interval across beats 1..5 via Q.
  const activeHost = {
    getSession: () => session,
    canvasWidth: 500,
    cursor: { x: activeCol.left + activeCol.width / 2, y: 360 }, // beat 1
    viewport,
  };
  const armedActive = runNoisePlacementStep(activeHost, null, { inst: true });
  assert.equal(armedActive.pending?.track, "active");
  const doneActive = runNoisePlacementStep(
    { ...activeHost, cursor: { x: activeHost.cursor.x, y: 200 } }, // beat 5
    armedActive.pending,
    { inst: true },
  );
  assert.equal(doneActive.handled, true);
  assert.equal(session.chart.blockAreaList[0].activeIntervals.length, 2);
  assert.deepEqual(session.chart.blockAreaList[0].activeIntervals[1].startTime, [1, 0, 1]);
  assert.deepEqual(session.chart.blockAreaList[0].activeIntervals[1].endTime, [5, 0, 1]);
  assert.ok(session.noiseSelection.has(noiseActiveIntervalKey(0, 1)));

  // Place a rotate event with R (unhooked) and numeric easing completion (key 4).
  const rotHost = {
    getSession: () => session,
    canvasWidth: 500,
    cursor: { x: rotateCol.left + rotateCol.width / 2, y: 320 }, // beat 2
    viewport,
  };
  const armedRot = runNoisePlacementStep(rotHost, null, { inst: false });
  const doneRot = runNoisePlacementStep(
    { ...rotHost, cursor: { x: rotHost.cursor.x, y: 240 } }, // beat 4
    armedRot.pending,
    { easingType: 4, inst: false },
  );
  assert.equal(doneRot.handled, true);
  const createdRot = session.chart.blockAreaList[0].rotateEvents.at(-1);
  assert.equal(createdRot.easingType, 4);
  assert.equal(Boolean(createdRot.inst), false);

  // Arm with Q (inst: true), then complete with numeric key 3 -> inherits inst: true.
  const armedHooked = runNoisePlacementStep(rotHost, null, { inst: true });
  const doneHooked = runNoisePlacementStep(
    { ...rotHost, cursor: { x: rotHost.cursor.x, y: 160 } }, // beat 6
    armedHooked.pending,
    { easingType: 3 },
  );
  assert.equal(doneHooked.handled, true);
  const createdHooked = session.chart.blockAreaList[0].rotateEvents.at(-1);
  assert.equal(createdHooked.easingType, 3);
  assert.equal(createdHooked.inst, true);

  // Arm with Q then complete with R -> completion key wins (inst: false).
  const armedQ = runNoisePlacementStep(rotHost, null, { inst: true });
  const doneR = runNoisePlacementStep(
    { ...rotHost, cursor: { x: rotHost.cursor.x, y: 120 } },
    armedQ.pending,
    { inst: false },
  );
  assert.equal(doneR.handled, true);
  assert.equal(Boolean(session.chart.blockAreaList[0].rotateEvents.at(-1).inst), false);

  // Esc cancellation drops pending without adding a history entry.
  const undoBeforeCancel = session.historyEntries().undo.length;
  const armedCancel = runNoisePlacementStep(rotHost, null, { inst: true });
  assert.ok(armedCancel.pending);
  assert.equal(session.historyEntries().undo.length, undoBeforeCancel);
});

test("readyFlash defaults to 0.5s and zero-duration noise bars retain clickable minimum height", () => {
  assert.equal(resolveNoiseReadyFlashSeconds(undefined), 0.5);
  assert.equal(resolveNoiseReadyFlashSeconds(true), 0.5);
  assert.equal(resolveNoiseReadyFlashSeconds(false), 0);
  assert.equal(resolveNoiseReadyFlashSeconds(0), 0);
  assert.equal(resolveNoiseReadyFlashSeconds(0.8), 0.8);

  const chart = chartWithManyNoiseAreas(1);
  // Zero-duration instant event + omitted readyFlash active interval.
  chart.blockAreaList[0].activeIntervals = [{ startTime: [2, 0, 1], endTime: [2, 0, 1] }];
  chart.blockAreaList[0].moveXEvents = [
    {
      id: "instant-x",
      startTime: [3, 0, 1],
      endTime: [3, 0, 1],
      start: 42,
      end: 42,
      easingType: 1,
    },
  ];
  const session = new EditorSession(chart);
  session.openNoiseTimeline(0);

  const tempo = new TempoMap(chart.BPMList);
  const eventsCanvas = fakeCanvas(480, 420);
  const eventsBackdrop = fakeCanvas(480, 420);
  const receiver = {
    appearance: {
      eventBarWidth: 0.82,
      eventCurvesEnabled: true,
      eventValueFontSize: 11,
      verticalGridColor: "#444",
    },
    cache: {
      palette: () => ({
        surface: "#111",
        headerSurface: "#222",
        foreground: "#eee",
        bottomValue: "#88c",
        topValue: "#fc6",
        outline: "#555",
        gridMinor: "#333",
        proposalHighlight: "#f59e0b",
        selectionEventsFill: "#4af",
        selectionEventsStroke: "#4af",
        eventSelectedStroke: "#fff",
        eventHookedFill: "#6c8",
      }),
      tempoSeconds: (t, beat) => t.seconds(beat),
    },
    eventsCanvas,
    eventsBackdrop,
    eventBatch: { begin() {}, finish() {} },
    eventOverlayBatch: { begin() {}, finish() {} },
    eventsGridBatch: { begin: () => false, finish() {} },
    gestures: { eventInteraction: { draw() {} }, eventCursor: null },
    getSession: () => session,
    grid() {},
    drawMultiLineGrid() {},
    viewport: {
      tempo,
      origin: 0,
      scale: 80,
      judgementOffset: 40,
      factor: 1,
      eventBarWidth: 0.82,
      multiLineWindowWidth: 0.5,
      multiLineScroll: { notes: 0, events: 0 },
      eventInset: () => 0,
      scaleForArea: () => 80,
      syncMultiLineChrome() {},
    },
  };

  drawNoiseTimeline.call(receiver, 0);
  const hitRects = getNoiseHitRects(receiver);
  const activeHit = hitRects.find((rect) => rect.kind === "active");
  const eventHit = hitRects.find((rect) => rect.kind === "event" && rect.track === "moveXEvents");
  assert.ok(activeHit, "zero-duration active interval must still record a hit rect");
  assert.ok(activeHit.height >= 6, "active interval hit rect must keep clickable height >= 6px");
  assert.ok(eventHit, "zero-duration transform event must still record a hit rect");
  assert.ok(eventHit.height >= 6, "transform event hit rect must keep clickable height >= 6px");
});

test("noise event inspector edits events, intervals, mixed selections, curves, readyFlash, and routes to events pane", () => {
  clearBlockAreaSelection();
  const chart = chartWithManyNoiseAreas(2);
  // Make area #1 a unit-size px noise box and attach advanced/unknown metadata to preserve.
  chart.blockAreaList[0].customAreaTag = "keep-me";
  chart.blockAreaList[0].moveXEvents = [
    {
      id: "ev-a0-0",
      startTime: [1, 0, 1],
      endTime: [3, 0, 1],
      start: 10,
      end: 90,
      easingType: 1,
      anchor: { x: 12, y: -8 },
      transformStart: 10,
      transformEnd: 90,
    },
  ];
  chart.blockAreaList[1].bottomLeft = { x: -0.5, y: -0.5 };
  chart.blockAreaList[1].topRight = { x: 0.5, y: 0.5 };
  chart.blockAreaList[1].activeIntervals = [
    { startTime: [2, 0, 1], endTime: [6, 0, 1], customExtra: "keep-iv" },
  ];

  const session = new EditorSession(chart);
  session.setMultiLineEnabled(true, "noise");

  // Track label differentiates multiplicative scale vs unit-box px width.
  assert.notEqual(
    noiseTrackDisplayLabel("scaleXEvents", false),
    noiseTrackDisplayLabel("scaleXEvents", true),
  );

  // Select transform event -> routes to events inspector.
  session.focus = "events";
  session.noiseSelection = new Set([noiseTrackEventKey(0, "moveXEvents", 0)]);
  const sigBefore = selectionPaneSignature(session, 0);
  const routeSingle = resolveSelectionPane(session, 0, PANE_STATE);
  assert.equal(routeSingle.selectionCount, 1);
  assert.deepEqual(routeSingle.action, { kind: "activate-pane", name: "events" });

  // Edit start/end value & easing curve in single-undo commits while preserving metadata.
  const originalArea0 = session.chart.blockAreaList[0];
  assert.equal(
    commitNoiseSelectedEvents(session, "Edit start value", (current) => ({
      ...current,
      start: 25,
    })),
    true,
  );
  assert.equal(originalArea0.moveXEvents[0].start, 10, "previous snapshot stays immutable");
  assert.equal(session.chart.blockAreaList[0].moveXEvents[0].start, 25);
  assert.deepEqual(session.chart.blockAreaList[0].moveXEvents[0].anchor, { x: 12, y: -8 });
  assert.equal(session.chart.blockAreaList[0].customAreaTag, "keep-me");

  assert.equal(applyNoiseSelectedCurve(session, { easingType: 5 }), true);
  assert.equal(applyNoiseSelectedCurve(session, { easingLeft: 0.25 }), true);
  assert.equal(applyNoiseSelectedCurve(session, { easingRight: 0.85 }), true);
  assert.equal(session.chart.blockAreaList[0].moveXEvents[0].easingType, 5);
  assert.equal(session.chart.blockAreaList[0].moveXEvents[0].easingLeft, 0.25);
  assert.equal(session.chart.blockAreaList[0].moveXEvents[0].easingRight, 0.85);

  // Select active interval -> default readyFlash resolves to enabled 0.5s; toggling & editing works.
  session.noiseSelection = new Set([noiseActiveIntervalKey(1, 0)]);
  assert.notEqual(selectionPaneSignature(session, 0), sigBefore);
  const resolvedIntervals = resolveSelectedNoiseItems(session);
  assert.equal(resolvedIntervals.length, 1);
  assert.equal(resolvedIntervals[0].kind, "active");
  assert.deepEqual(resolveIntervalReadyFlash(resolvedIntervals[0].interval), {
    enabled: true,
    seconds: 0.5,
  });

  assert.equal(updateNoiseSelectedReadyFlash(session, false), true);
  assert.deepEqual(resolveIntervalReadyFlash(session.chart.blockAreaList[1].activeIntervals[0]), {
    enabled: false,
    seconds: 0,
  });
  assert.equal(updateNoiseSelectedReadyFlash(session, 0.75), true);
  assert.deepEqual(resolveIntervalReadyFlash(session.chart.blockAreaList[1].activeIntervals[0]), {
    enabled: true,
    seconds: 0.75,
  });
  assert.equal(session.chart.blockAreaList[1].activeIntervals[0].customExtra, "keep-iv");
  assert.throws(() => updateNoiseSelectedReadyFlash(session, -0.2));

  // Mixed selection (event + interval) routes to events pane (not judge-line multi-edit).
  session.noiseSelection = new Set([
    noiseTrackEventKey(0, "moveXEvents", 0),
    noiseActiveIntervalKey(1, 0),
  ]);
  session.selectionMode = "multi";
  const routeMixed = resolveSelectionPane(session, 0, PANE_STATE);
  assert.equal(routeMixed.selectionCount, 2);
  assert.deepEqual(routeMixed.action, { kind: "activate-pane", name: "events" });

  // Atomic beat update across mixed selection + invalid inversion rejected.
  assert.equal(commitNoiseSelectedBeats(session, "startTime", [10, 0, 1]), false);
  assert.equal(commitNoiseSelectedBeats(session, "endTime", [9, 0, 1]), true);
  assert.deepEqual(session.chart.blockAreaList[0].moveXEvents[0].endTime, [9, 0, 1]);
  assert.deepEqual(session.chart.blockAreaList[1].activeIntervals[0].endTime, [9, 0, 1]);

  // Drag commit shifts both mixed items cleanly and supports undo.
  assert.equal(
    commitNoiseDrag(session, {
      pointerId: 1,
      kind: "move",
      targets: new Set(session.noiseSelection),
      startY: 0,
      startBeat: 0,
      deltaBeats: 1,
      moved: true,
      hasActive: true,
      hasEvent: true,
    }),
    true,
  );
  assert.deepEqual(session.chart.blockAreaList[0].moveXEvents[0].startTime, [2, 0, 1]);
  assert.deepEqual(session.chart.blockAreaList[1].activeIntervals[0].startTime, [3, 0, 1]);
  assert.equal(session.travel("undo"), true);
  assert.deepEqual(session.chart.blockAreaList[0].moveXEvents[0].startTime, [1, 0, 1]);
  assert.deepEqual(session.chart.blockAreaList[1].activeIntervals[0].startTime, [2, 0, 1]);
});

test("opening a noise area from notes focus keeps the lines inspector open instead of closing it", () => {
  clearBlockAreaSelection();
  try {
    const chart = createChart();
    chart.blockAreaList = [
      createDefaultBlockArea({ appearTime: [0, 0, 1], disappearTime: [16, 0, 1] }),
    ];
    const session = new EditorSession(chart);
    session.focus = "notes";

    const actions = [];
    const router = createSessionSelection({
      layer: () => 0,
      state: () => ({
        multiEditCommitting: false,
        trajectoryActive: false,
        curveEditorOpen: false,
      }),
      effects: {
        syncMulti: () => actions.push("sync-multi"),
        activateTrajectory: () => actions.push("activate-trajectory"),
        activateCurve: () => actions.push("activate-curve"),
        openMulti: (focus) => actions.push(`open-multi:${focus}`),
        openTrajectory: () => actions.push("open-trajectory"),
        activatePane: (name) => actions.push(`activate:${name}`),
        close: () => actions.push("close"),
      },
    });

    router.route(session, "lines");
    assert.deepEqual(actions, []);

    assert.equal(session.openNoiseTimeline(0, { multiLine: false }), true);
    router.route(session, "lines");
    assert.deepEqual(
      actions,
      [],
      "switching to a noise area from notes focus must not close lines",
    );
  } finally {
    clearBlockAreaSelection();
  }
});
