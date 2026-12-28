/**
 * Verifies noise-area identity normalization, export stripping, and digest stability.
 *
 * `blockAreaList` and its five transform tracks carry editor-only ids while a
 * chart is open so transactions and undo history stay stable. These tests pin
 * global uniqueness across full, async, and incremental normalization plus pure
 * export projection that strips editor-only fields without mutating the chart.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  HOOK_TAIL_FIELD,
  assertChart,
  createChart,
  normalizeChartObjectIds,
  normalizeChartObjectIdsAsync,
  parseChart,
  stripLegacyTrajectory,
} from "../../../core/global/chart/chart.ts";
import { remapSelection } from "../../../core/edit/session/selectionHistory.ts";
import { noiseActiveIntervalKey, noiseTrackEventKey } from "../../../core/edit/session/session.ts";
import { assertBlockAreaListStructure } from "../../../core/global/chart/chartValidation.ts";
import {
  contentFingerprint,
  headerContentFingerprint,
} from "../../../core/global/chart/chartContentHash.ts";
import {
  projectChartForExport,
  serializeChartForExport,
} from "../../../core/global/chart/exportProjection.ts";
import {
  createChartIdentityFactory,
  createChartObjectId,
  isChartObjectId,
} from "../../../core/global/chart/identity.ts";
import { BLOCK_AREA_EVENT_TRACKS } from "../../../core/global/chart/noise/blockArea.ts";

/** Build one minimal block-area event spanning `[startBeat, endBeat]`. */
function makeBlockEvent(startBeat, endBeat, start = 0, end = start, extra = {}) {
  return {
    startTime: [startBeat, 0, 1],
    endTime: [endBeat, 0, 1],
    start,
    end,
    easingType: 1,
    ...extra,
  };
}

/** Build one noise area with events across all five transform tracks. */
function makeBlockArea(overrides = {}) {
  return {
    Name: "Noise A",
    color: { r: 255, g: 84, b: 84, a: 1 },
    bottomLeft: { x: -150, y: -150 },
    topRight: { x: 150, y: 150 },
    appearTime: [0, 0, 1],
    disappearTime: [16, 0, 1],
    activeIntervals: [
      {
        startTime: [2, 0, 1],
        endTime: [4, 0, 1],
        readyFlash: 0.5,
        customIntervalFlag: "keep-interval",
      },
    ],
    isInvert: true,
    moveXEvents: [makeBlockEvent(0, 4, -50, 50)],
    moveYEvents: [makeBlockEvent(0, 4, 10, 20)],
    rotateEvents: [makeBlockEvent(0, 4, 0, 90)],
    scaleXEvents: [makeBlockEvent(0, 4, 1, 2)],
    scaleYEvents: [makeBlockEvent(0, 4, 1, 1.5)],
    customAreaField: { nested: [1, 2, 3] },
    ...overrides,
  };
}

/** Collect every judge-line, note, event, noise-area, and noise-event object in a chart. */
function collectAllIdBearingObjects(chart) {
  const objects = [];
  for (const line of chart.judgeLineList ?? []) {
    objects.push(line);
    for (const note of line.notes ?? []) {
      objects.push(note);
    }
    for (const layer of [...(line.eventLayers ?? []), line.extended]) {
      if (!layer) {
        continue;
      }
      for (const value of Object.values(layer)) {
        if (Array.isArray(value)) {
          for (const event of value) {
            objects.push(event);
          }
        }
      }
    }
  }
  for (const area of chart.blockAreaList ?? []) {
    objects.push(area);
    for (const track of BLOCK_AREA_EVENT_TRACKS) {
      for (const event of area[track] ?? []) {
        objects.push(event);
      }
    }
  }
  return objects;
}

/** Assert every id-bearing object carries a valid and globally unique ChartObjectId. */
function assertAllIdsUnique(chart) {
  const seen = new Set();
  for (const obj of collectAllIdBearingObjects(chart)) {
    assert.ok(isChartObjectId(obj.id), `expected valid ChartObjectId, got ${String(obj.id)}`);
    assert.equal(seen.has(obj.id), false, `duplicate ChartObjectId detected: ${obj.id}`);
    seen.add(obj.id);
  }
  return seen;
}

test("normalizeChartObjectIds assigns unique ids across block areas and repairs collisions with judge lines", () => {
  const chart = createChart();
  const lineId = chart.judgeLineList[0].id;
  const sharedEventId = createChartObjectId();
  chart.blockAreaList = [
    makeBlockArea({
      id: lineId,
      moveXEvents: [makeBlockEvent(0, 2, 0, 10, { id: sharedEventId })],
      moveYEvents: [makeBlockEvent(0, 2, 0, 10, { id: sharedEventId })],
      rotateEvents: [makeBlockEvent(0, 2, 0, 10, { id: lineId })],
      scaleXEvents: [makeBlockEvent(0, 2, 1, 2)],
      scaleYEvents: [makeBlockEvent(0, 2, 1, 2)],
    }),
    makeBlockArea({
      Name: "Noise B",
      id: lineId,
      moveXEvents: [makeBlockEvent(0, 2, 0, 5, { id: sharedEventId })],
    }),
  ];

  normalizeChartObjectIds(chart);

  assert.equal(chart.judgeLineList[0].id, lineId, "judge line keeps its original id");
  assert.notEqual(chart.blockAreaList[0].id, lineId, "colliding area id is reassigned");
  assert.notEqual(chart.blockAreaList[1].id, lineId, "second colliding area id is reassigned");
  assertAllIdsUnique(chart);
});

test("normalizeChartObjectIdsAsync assigns unique ids across sliced block area events", async () => {
  const chart = createChart();
  const lineId = chart.judgeLineList[0].id;
  const manyEvents = Array.from({ length: 300 }, (_, index) =>
    makeBlockEvent(index, index + 1, index, index + 1, index === 280 ? { id: lineId } : {}),
  );
  const dupId = createChartObjectId();
  manyEvents[5].id = dupId;
  manyEvents[290].id = dupId;
  chart.blockAreaList = [
    makeBlockArea({
      id: lineId,
      moveXEvents: manyEvents,
    }),
  ];

  await normalizeChartObjectIdsAsync(chart);

  assert.equal(chart.judgeLineList[0].id, lineId);
  assert.notEqual(chart.blockAreaList[0].id, lineId);
  assert.notEqual(chart.blockAreaList[0].moveXEvents[280].id, lineId);
  assert.notEqual(
    chart.blockAreaList[0].moveXEvents[5].id,
    chart.blockAreaList[0].moveXEvents[290].id,
  );
  assertAllIdsUnique(chart);
});

test("incremental normalization skips unchanged blockAreaList, preserves COW ids, and repairs duplicates", () => {
  const base = createChart();
  base.blockAreaList = [makeBlockArea({ Name: "Noise 0" }), makeBlockArea({ Name: "Noise 1" })];
  normalizeChartObjectIds(base);
  const baseIds = assertAllIdsUnique(base);

  // Unchanged list reference keeps every area object and id intact.
  const untouched = { ...base, judgeLineList: [...base.judgeLineList] };
  normalizeChartObjectIds(untouched, createChartIdentityFactory(), base);
  assert.equal(untouched.blockAreaList, base.blockAreaList);
  assert.equal(untouched.blockAreaList[0], base.blockAreaList[0]);
  assert.equal(untouched.blockAreaList[1], base.blockAreaList[1]);
  assert.deepEqual([...assertAllIdsUnique(untouched)].sort(), [...baseIds].sort());

  // COW edit on one area preserves existing ids and assigns an id to a new event.
  const editedArea = {
    ...base.blockAreaList[1],
    Name: "Noise 1 edited",
    moveXEvents: [
      { ...base.blockAreaList[1].moveXEvents[0], end: 200 },
      makeBlockEvent(4, 6, 200, 300),
    ],
  };
  const cowChart = {
    ...base,
    blockAreaList: [base.blockAreaList[0], editedArea],
  };
  normalizeChartObjectIds(cowChart, createChartIdentityFactory(), base);
  assert.equal(cowChart.blockAreaList[0], base.blockAreaList[0]);
  assert.equal(cowChart.blockAreaList[1].id, base.blockAreaList[1].id);
  assert.equal(
    cowChart.blockAreaList[1].moveXEvents[0].id,
    base.blockAreaList[1].moveXEvents[0].id,
  );
  assert.equal(
    cowChart.blockAreaList[1].moveYEvents,
    base.blockAreaList[1].moveYEvents,
    "untouched event track stays shared by reference",
  );
  assert.ok(isChartObjectId(cowChart.blockAreaList[1].moveXEvents[1].id));
  assertAllIdsUnique(cowChart);

  // Duplicating an area with its old ids falls back to full repair without touching the original.
  const dupChart = {
    ...base,
    blockAreaList: [...base.blockAreaList, structuredClone(base.blockAreaList[0])],
  };
  normalizeChartObjectIds(dupChart, createChartIdentityFactory(), base);
  assert.equal(dupChart.blockAreaList[0].id, base.blockAreaList[0].id);
  assert.notEqual(dupChart.blockAreaList[2].id, base.blockAreaList[0].id);
  for (const track of BLOCK_AREA_EVENT_TRACKS) {
    assert.notEqual(
      dupChart.blockAreaList[2][track][0].id,
      base.blockAreaList[0][track][0].id,
      `duplicated ${track} event id is reassigned`,
    );
  }
  assertAllIdsUnique(dupChart);

  // Adding a new area carrying a judge line id falls back and repairs without colliding with the line.
  const lineId = base.judgeLineList[0].id;
  const lineCollisionChart = {
    ...base,
    blockAreaList: [...base.blockAreaList, makeBlockArea({ Name: "Collision", id: lineId })],
  };
  normalizeChartObjectIds(lineCollisionChart, createChartIdentityFactory(), base);
  assert.equal(lineCollisionChart.judgeLineList[0].id, lineId);
  assert.notEqual(lineCollisionChart.blockAreaList[2].id, lineId);
  assertAllIdsUnique(lineCollisionChart);
});

test("incremental normalization does not skip an unnormalized blockAreaList reference", () => {
  const base = createChart();
  base.blockAreaList = [makeBlockArea()];
  const derived = { ...base };
  normalizeChartObjectIds(derived, createChartIdentityFactory(), base);
  assertAllIdsUnique(derived);
});

test("missing or null blockAreaList is tolerated by normalization and export projection", async () => {
  for (const value of [undefined, null]) {
    const syncChart = createChart();
    const asyncChart = createChart();
    if (value === undefined) {
      delete syncChart.blockAreaList;
      delete asyncChart.blockAreaList;
    } else {
      syncChart.blockAreaList = null;
      asyncChart.blockAreaList = null;
    }

    normalizeChartObjectIds(syncChart);
    await normalizeChartObjectIdsAsync(asyncChart);
    const derived = { ...syncChart, judgeLineList: [...syncChart.judgeLineList] };
    normalizeChartObjectIds(derived, createChartIdentityFactory(), syncChart);

    const exported = projectChartForExport(syncChart);
    if (value === undefined) {
      assert.equal(Object.hasOwn(exported, "blockAreaList"), false);
    } else {
      assert.equal(exported.blockAreaList, null);
    }
    assert.ok(isChartObjectId(syncChart.judgeLineList[0].id));
  }
});

test("projectChartForExport strips blockArea ids and hook tails without mutating source chart", () => {
  const chart = createChart();
  chart.META.id = "1234567890123456";
  const area = makeBlockArea({
    moveXEvents: [
      makeBlockEvent(0, 4, -50, -50, {
        anchor: { x: 0.25, y: 0.75 },
        transformStart: 0.1,
        transformEnd: 0.9,
        transformStep: true,
        inst: 1,
        [HOOK_TAIL_FIELD]: 120,
        customEventField: "keep-event",
      }),
    ],
    moveYEvents: [makeBlockEvent(0, 4, 1, 2, { [HOOK_TAIL_FIELD]: 99 })],
    rotateEvents: [makeBlockEvent(0, 4, 0, 45, { [HOOK_TAIL_FIELD]: 90 })],
    scaleXEvents: [makeBlockEvent(0, 4, 1, 2, { [HOOK_TAIL_FIELD]: 3 })],
    scaleYEvents: [makeBlockEvent(0, 4, 1, 2, { [HOOK_TAIL_FIELD]: 4 })],
  });
  chart.blockAreaList = [area];
  normalizeChartObjectIds(chart);

  const originalAreaId = area.id;
  const originalEventIds = Object.fromEntries(
    BLOCK_AREA_EVENT_TRACKS.map((track) => [track, area[track][0].id]),
  );

  const exported = projectChartForExport(chart);
  const exportedArea = exported.blockAreaList[0];

  assert.notEqual(exported.blockAreaList, chart.blockAreaList);
  assert.notEqual(exportedArea, area);
  assert.equal(Object.hasOwn(exportedArea, "id"), false);
  assert.deepEqual(exportedArea.color, area.color);
  assert.equal(exportedArea.isInvert, true);
  assert.deepEqual(exportedArea.activeIntervals, area.activeIntervals);
  assert.deepEqual(exportedArea.customAreaField, { nested: [1, 2, 3] });

  for (const track of BLOCK_AREA_EVENT_TRACKS) {
    assert.notEqual(exportedArea[track], area[track]);
    const exportedEvent = exportedArea[track][0];
    assert.notEqual(exportedEvent, area[track][0]);
    assert.equal(Object.hasOwn(exportedEvent, "id"), false, `${track} event id must be stripped`);
    assert.equal(
      Object.hasOwn(exportedEvent, HOOK_TAIL_FIELD),
      false,
      `${track} hook tail cache must be stripped`,
    );
    assert.equal(area[track][0].id, originalEventIds[track], `source ${track} event id untouched`);
    assert.equal(
      Object.hasOwn(area[track][0], HOOK_TAIL_FIELD),
      true,
      `source ${track} hook tail cache untouched`,
    );
  }
  assert.equal(area.id, originalAreaId, "source area id untouched");
  assert.deepEqual(exportedArea.moveXEvents[0].anchor, { x: 0.25, y: 0.75 });
  assert.equal(exportedArea.moveXEvents[0].transformStart, 0.1);
  assert.equal(exportedArea.moveXEvents[0].transformEnd, 0.9);
  assert.equal(exportedArea.moveXEvents[0].transformStep, true);
  assert.equal(exportedArea.moveXEvents[0].customEventField, "keep-event");

  const serialized = JSON.parse(serializeChartForExport(chart));
  assert.equal(Object.hasOwn(serialized.blockAreaList[0], "id"), false);
  assert.equal(Object.hasOwn(serialized.blockAreaList[0].moveXEvents[0], "id"), false);
  assert.equal(Object.hasOwn(serialized.blockAreaList[0].moveXEvents[0], HOOK_TAIL_FIELD), false);
});

test("export fingerprints and serialized text stay stable across parses with fresh random ids", () => {
  const raw = JSON.stringify({
    META: {
      RPEVersion: 170,
      id: "1234567890123456",
      name: "Noise Digest Test",
      composer: "Test",
      charter: "Test",
      illustration: "",
      level: "IN Lv.15",
      song: "",
      background: "",
      offset: 0,
    },
    BPMList: [{ bpm: 120, startTime: [0, 0, 1] }],
    judgeLineGroup: ["Default"],
    judgeLineList: [
      {
        Name: "Line 0",
        Group: 0,
        Texture: "line.png",
        bpmfactor: 1,
        father: -1,
        isCover: 1,
        zOrder: 0,
        anchor: [0.5, 0.5],
        eventLayers: [
          {
            moveXEvents: [makeBlockEvent(0, 1, 0, 0)],
            moveYEvents: [makeBlockEvent(0, 1, 0, 0)],
            rotateEvents: [makeBlockEvent(0, 1, 0, 0)],
            alphaEvents: [makeBlockEvent(0, 1, 255, 255)],
            speedEvents: [makeBlockEvent(0, 1, 10, 10)],
          },
        ],
        notes: [],
        numOfNotes: 0,
      },
    ],
    blockAreaList: [
      makeBlockArea({
        moveXEvents: [
          makeBlockEvent(0, 4, -50, 50, {
            anchor: { x: 0.5, y: 0.5 },
            transformStart: 0.2,
            transformEnd: 0.8,
            transformStep: false,
            customEventField: "event-extra",
          }),
        ],
      }),
    ],
  });

  const first = parseChart(raw);
  const second = parseChart(raw);
  assert.notEqual(first.blockAreaList[0].id, second.blockAreaList[0].id);
  assert.notEqual(
    first.blockAreaList[0].moveXEvents[0].id,
    second.blockAreaList[0].moveXEvents[0].id,
  );

  const exp1 = projectChartForExport(first);
  const exp2 = projectChartForExport(second);
  assert.equal(contentFingerprint(exp1), contentFingerprint(exp2));
  assert.equal(headerContentFingerprint(exp1), headerContentFingerprint(exp2));
  assert.equal(serializeChartForExport(first), serializeChartForExport(second));
});

test("assertBlockAreaListStructure allows missing/null lists and validates structure lightly", () => {
  assert.doesNotThrow(() => assertBlockAreaListStructure(undefined));
  assert.doesNotThrow(() => assertBlockAreaListStructure(null));
  assert.doesNotThrow(() => assertBlockAreaListStructure([]));

  // Allows unknown fields, repeated intervals, negative beats (load-time permissive), and omitted tracks.
  const validArea = makeBlockArea({
    appearTime: [-1, 0, 1],
    activeIntervals: [
      { startTime: [2, 0, 1], endTime: [4, 0, 1], readyFlash: 0.5, tag: "a" },
      { startTime: [2, 0, 1], endTime: [4, 0, 1], readyFlash: false, tag: "dup" },
    ],
    moveXEvents: [
      makeBlockEvent(0, 4, -50, 50, {
        anchor: { x: 10, y: -10 },
        transformStart: 0,
        transformEnd: 1,
        transformStep: true,
      }),
    ],
  });
  delete validArea.scaleYEvents;
  assert.doesNotThrow(() => assertBlockAreaListStructure([validArea]));

  const chartWithNull = createChart();
  chartWithNull.blockAreaList = null;
  assert.doesNotThrow(() => assertChart(chartWithNull));

  // Rejects non-array list, invalid corners, invalid beats, negative readyFlash, and invalid event extensions.
  assert.throws(() => assertBlockAreaListStructure("not-an-array"));
  assert.throws(() => assertBlockAreaListStructure([null]));
  assert.throws(() =>
    assertBlockAreaListStructure([makeBlockArea({ bottomLeft: { x: Number.NaN, y: 0 } })]),
  );
  assert.throws(() =>
    assertBlockAreaListStructure([makeBlockArea({ topRight: { x: 10, y: Infinity } })]),
  );
  assert.throws(() => assertBlockAreaListStructure([makeBlockArea({ appearTime: [0, 0, 0] })]));
  assert.throws(() => assertBlockAreaListStructure([makeBlockArea({ disappearTime: "bad" })]));
  assert.throws(() => assertBlockAreaListStructure([makeBlockArea({ activeIntervals: "bad" })]));
  assert.throws(() =>
    assertBlockAreaListStructure([
      makeBlockArea({
        activeIntervals: [{ startTime: [0, 0, 1], endTime: [1, 0, 1], readyFlash: -0.1 }],
      }),
    ]),
  );
  assert.throws(() =>
    assertBlockAreaListStructure([
      makeBlockArea({
        moveXEvents: [makeBlockEvent(0, 1, 0, 1, { anchor: { x: 0, y: Number.NaN } })],
      }),
    ]),
  );
  assert.throws(() =>
    assertBlockAreaListStructure([
      makeBlockArea({
        moveXEvents: [makeBlockEvent(0, 1, 0, 1, { transformStart: Number.NaN })],
      }),
    ]),
  );
  assert.throws(() =>
    assertBlockAreaListStructure([
      makeBlockArea({
        moveXEvents: [makeBlockEvent(0, 1, 0, 1, { transformEnd: Infinity })],
      }),
    ]),
  );

  // assertChart delegates to assertBlockAreaListStructure.
  const badChart = createChart();
  badChart.blockAreaList = [makeBlockArea({ appearTime: "bad" })];
  assert.throws(() => assertChart(badChart));
});

test("stripLegacyTrajectory cleans trajectory metadata from all five blockArea tracks", () => {
  const chart = createChart();
  chart.blockAreaList = [
    makeBlockArea({
      moveXEvents: [
        makeBlockEvent(0, 2, 0, 1, {
          trajectory: { version: 1, segments: 2 },
          trajectoryAxis: "x",
        }),
      ],
      moveYEvents: [
        makeBlockEvent(0, 2, 0, 1, {
          trajectory: { version: 1, segments: 2 },
          trajectoryAxis: "y",
        }),
      ],
      rotateEvents: [
        makeBlockEvent(0, 2, 0, 45, {
          trajectory: { version: 1, segments: 2 },
          trajectoryAxis: "rotation",
        }),
      ],
      scaleXEvents: [
        makeBlockEvent(0, 2, 1, 2, {
          trajectory: { version: 1, segments: 2 },
          trajectoryAxis: "x",
        }),
      ],
      scaleYEvents: [
        makeBlockEvent(0, 2, 1, 2, {
          trajectory: { version: 1, segments: 2 },
          trajectoryAxis: "y",
        }),
      ],
    }),
  ];

  stripLegacyTrajectory(chart);

  for (const track of BLOCK_AREA_EVENT_TRACKS) {
    const event = chart.blockAreaList[0][track][0];
    assert.equal(Object.hasOwn(event, "trajectory"), false, `${track} trajectory stripped`);
    assert.equal(Object.hasOwn(event, "trajectoryAxis"), false, `${track} trajectoryAxis stripped`);
  }
});

test("projectChartForExport fills native event defaults on blockArea tracks without mutating source", () => {
  const chart = createChart();
  chart.META.id = "1234567890123456";
  const bareEvent = (extra = {}) => ({
    startTime: [0, 0, 1],
    endTime: [2, 0, 1],
    start: 1,
    end: 2,
    [HOOK_TAIL_FIELD]: 99,
    ...extra,
  });
  const area = makeBlockArea({
    activeIntervals: [
      { startTime: [1, 0, 1], endTime: [3, 0, 1], readyFlash: 0.000469, tag: "rf" },
    ],
    moveXEvents: [
      bareEvent({
        anchor: { x: 0.25, y: 0.75 },
        transformStart: 0.1,
        transformEnd: 0.9,
        transformStep: true,
        customEventField: "keep",
      }),
    ],
    moveYEvents: [bareEvent()],
    rotateEvents: [bareEvent()],
    scaleXEvents: [bareEvent()],
    scaleYEvents: [bareEvent()],
  });
  chart.blockAreaList = [area];
  normalizeChartObjectIds(chart);

  const exported = projectChartForExport(chart);
  const exportedArea = exported.blockAreaList[0];

  assert.deepEqual(exportedArea.activeIntervals, area.activeIntervals);
  for (const track of BLOCK_AREA_EVENT_TRACKS) {
    const srcEvent = area[track][0];
    const expEvent = exportedArea[track][0];
    assert.equal(Object.hasOwn(expEvent, "id"), false);
    assert.equal(Object.hasOwn(expEvent, HOOK_TAIL_FIELD), false);
    assert.equal(expEvent.easingLeft, 0);
    assert.equal(expEvent.easingRight, 1);
    assert.equal(expEvent.easingType, 1);
    assert.equal(expEvent.bezier, 0);
    assert.deepEqual(expEvent.bezierPoints, [0, 0, 0, 0]);
    assert.equal(expEvent.linkgroup, 0);

    // Source chart event stays completely untouched.
    assert.equal(Object.hasOwn(srcEvent, "id"), true);
    assert.equal(Object.hasOwn(srcEvent, HOOK_TAIL_FIELD), true);
    assert.equal(Object.hasOwn(srcEvent, "easingLeft"), false);
    assert.equal(Object.hasOwn(srcEvent, "easingRight"), false);
    assert.equal(Object.hasOwn(srcEvent, "easingType"), false);
    assert.equal(Object.hasOwn(srcEvent, "bezier"), false);
    assert.equal(Object.hasOwn(srcEvent, "bezierPoints"), false);
    assert.equal(Object.hasOwn(srcEvent, "linkgroup"), false);
  }
  assert.deepEqual(exportedArea.moveXEvents[0].anchor, { x: 0.25, y: 0.75 });
  assert.equal(exportedArea.moveXEvents[0].transformStart, 0.1);
  assert.equal(exportedArea.moveXEvents[0].transformEnd, 0.9);
  assert.equal(exportedArea.moveXEvents[0].transformStep, true);
  assert.equal(exportedArea.moveXEvents[0].customEventField, "keep");
});

test("remapSelection remaps multiLineNoiseIndices and noiseSelection after deleting area #0", () => {
  const source = createChart();
  source.blockAreaList = [
    makeBlockArea({ Name: "Noise 0" }),
    makeBlockArea({
      Name: "Noise 1",
      activeIntervals: [
        { startTime: [0, 0, 1], endTime: [2, 0, 1], readyFlash: 0.5 },
        { startTime: [2, 0, 1], endTime: [4, 0, 1], readyFlash: 0.5 },
      ],
      moveXEvents: [makeBlockEvent(0, 2, 0, 10), makeBlockEvent(2, 4, 10, 20)],
    }),
    makeBlockArea({ Name: "Noise 2" }),
  ];
  normalizeChartObjectIds(source);

  // Clone area 1 with its second interval and second event promoted to index 0.
  const survivingArea1 = structuredClone(source.blockAreaList[1]);
  survivingArea1.activeIntervals = [survivingArea1.activeIntervals[1]];
  survivingArea1.moveXEvents = [survivingArea1.moveXEvents[1]];
  const target = {
    ...source,
    blockAreaList: [survivingArea1, source.blockAreaList[2]],
  };

  const remapped = remapSelection(source, target, {
    lineIndex: 0,
    eventLayer: 0,
    focus: "events",
    selection: [],
    eventSelection: [],
    multiLineSelection: [],
    multiEventSelection: [],
    multiLineEnabled: true,
    multiLineMode: "noise",
    multiLineMerge: true,
    multiLineIndices: [],
    multiLineNoiseIndices: [0, 1, 2, 1],
    noiseSelection: [
      noiseActiveIntervalKey(0, 0),
      noiseTrackEventKey(0, "moveXEvents", 0),
      noiseActiveIntervalKey(1, 0),
      noiseActiveIntervalKey(1, 1),
      noiseTrackEventKey(1, "moveXEvents", 1),
      noiseTrackEventKey(2, "rotateEvents", 0),
    ],
  });

  assert.deepEqual(remapped.multiLineNoiseIndices, [0, 1]);
  assert.deepEqual(remapped.noiseSelection, [
    noiseActiveIntervalKey(0, 0),
    noiseTrackEventKey(0, "moveXEvents", 0),
    noiseTrackEventKey(1, "rotateEvents", 0),
  ]);

  // Removing every selected area clears both fields without leaking stale entries.
  const cleared = remapSelection(
    source,
    { ...source, blockAreaList: [source.blockAreaList[2]] },
    {
      lineIndex: 0,
      eventLayer: 0,
      focus: "events",
      selection: [],
      eventSelection: [],
      multiLineSelection: [],
      multiEventSelection: [],
      multiLineEnabled: true,
      multiLineMode: "noise",
      multiLineMerge: true,
      multiLineIndices: [],
      multiLineNoiseIndices: [0],
      noiseSelection: [noiseActiveIntervalKey(0, 0)],
    },
  );
  assert.equal(Object.hasOwn(cleared, "multiLineNoiseIndices"), false);
  assert.equal(Object.hasOwn(cleared, "noiseSelection"), false);
});
