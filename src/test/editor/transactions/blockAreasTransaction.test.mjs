/**
 * Regression tests for noise block-area transactions, field validation, and diffs.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createChart, normalizeChartObjectIds } from "../../../core/global/chart/chart.ts";
import {
  createChartIdentityFactory,
  createChartObjectId,
  isChartObjectId,
} from "../../../core/global/chart/identity.ts";
import { EditorSession } from "../../../core/edit/session/session.ts";
import { computeTransactionDiff } from "../../../core/edit/transaction/diff.ts";
import { applyChartTransaction } from "../../../core/edit/transaction/preview.ts";

const beat = (whole, num = 0, den = 1) => [whole, num, den];

function makeEvent(startBeat, endBeat, start = 0, end = start, extra = {}) {
  return {
    startTime: beat(startBeat),
    endTime: beat(endBeat),
    start,
    end,
    easingType: 1,
    ...extra,
  };
}

function makeArea(overrides = {}) {
  return {
    Name: "Area A",
    bottomLeft: { x: -100, y: -100 },
    topRight: { x: 100, y: 100 },
    appearTime: beat(0),
    disappearTime: beat(16),
    activeIntervals: [],
    moveXEvents: [],
    moveYEvents: [],
    rotateEvents: [],
    scaleXEvents: [],
    scaleYEvents: [],
    ...overrides,
  };
}

test("applyBlockAreas inserts, updates, deletes, normalizes generated ids, and preserves unknown fields", () => {
  const session = new EditorSession(createChart());
  const before = session.chart;
  const explicitId = createChartObjectId();
  const inserted = applyChartTransaction(session, {
    blockAreas: {
      insert: [
        {
          area: makeArea({
            Name: "Noise 1",
            isInvert: true,
            color: "#ff00aa",
            customAreaMeta: { tag: "keep" },
            activeIntervals: [
              { startTime: beat(1), endTime: beat(2), readyFlash: 0, note: "zero" },
              { startTime: beat(2), endTime: beat(3), readyFlash: false },
              { startTime: beat(3), endTime: beat(4), readyFlash: true },
              { startTime: beat(4), endTime: beat(5), readyFlash: 0.25 },
            ],
            moveXEvents: [
              makeEvent(0, 4, -50, 50, {
                easingLeft: 0,
                easingRight: 1,
                bezier: 1,
                bezierPoints: [0.1, 0.2, 0.8, 0.9],
                anchor: { x: 0.5, y: 0.25 },
                transformStart: 0.1,
                transformEnd: 0.9,
                transformStep: true,
                customEventMeta: "keep-evt",
              }),
            ],
          }),
        },
        {
          area: makeArea({
            id: explicitId,
            Name: "Noise 2",
            color: [255, 0, 128],
          }),
        },
        {
          area: makeArea({
            Name: "Noise 3",
            color: { r: 1, g: 0, b: 0.5 },
          }),
        },
        {
          area: makeArea({
            Name: "Noise 4",
            color: null,
          }),
        },
      ],
    },
  });
  assert.equal(inserted.status, "committed");
  assert.equal(session.chart.blockAreaList.length, 4);

  const [first, second] = session.chart.blockAreaList;
  assert.ok(isChartObjectId(first.id));
  assert.equal(second.id, explicitId);
  assert.deepEqual(first.customAreaMeta, { tag: "keep" });
  assert.equal(first.activeIntervals[0].note, "zero");
  assert.equal(first.moveXEvents[0].customEventMeta, "keep-evt");

  // Incremental normalization keeps the generated id assigned by the transaction.
  const copy = { ...session.chart };
  normalizeChartObjectIds(copy, createChartIdentityFactory(), before);
  assert.equal(copy.blockAreaList[0].id, first.id);

  // Update by id and by index, preserving unknown fields.
  const updated = applyChartTransaction(session, {
    blockAreas: {
      update: [
        { id: first.id, patch: { Name: "Noise 1 Renamed", isInvert: false, color: [1, 0, 0.5] } },
        { index: 1, patch: { Name: "Noise 2 Renamed", extraFlag: 42 } },
      ],
    },
  });
  assert.equal(updated.status, "committed");
  assert.equal(session.chart.blockAreaList[0].Name, "Noise 1 Renamed");
  assert.equal(session.chart.blockAreaList[0].isInvert, false);
  assert.deepEqual(session.chart.blockAreaList[0].customAreaMeta, { tag: "keep" });
  assert.equal(session.chart.blockAreaList[1].Name, "Noise 2 Renamed");
  assert.equal(session.chart.blockAreaList[1].extraFlag, 42);

  // Delete by id and by index.
  const deleted = applyChartTransaction(session, {
    blockAreas: {
      delete: [first.id, 2],
    },
  });
  assert.equal(deleted.status, "committed");
  assert.deepEqual(
    session.chart.blockAreaList.map((area) => area.Name),
    ["Noise 2 Renamed", "Noise 4"],
  );
});

test("applyBlockAreas collects all validation issues and leaves chart unchanged on invalid insert or update", () => {
  const session = new EditorSession(createChart());
  const baseId = createChartObjectId();
  const baseline = applyChartTransaction(session, {
    blockAreas: {
      insert: [{ area: makeArea({ id: baseId, customKeep: true }) }],
    },
  });
  assert.equal(baseline.status, "committed");
  const chartBeforeReject = session.chart;

  const badInsert = applyChartTransaction(session, {
    blockAreas: {
      insert: [
        {
          area: makeArea({
            Name: 123,
            isInvert: "yes",
            color: "#123",
            activeIntervals: [
              { startTime: beat(-1), endTime: beat(2), readyFlash: -0.5 },
              { startTime: beat(5), endTime: beat(3), readyFlash: Number.NaN },
              { startTime: beat(1), endTime: beat(2), readyFlash: "fast" },
              { startTime: beat(1), endTime: beat(2), readyFlash: null },
            ],
            moveXEvents: [
              {
                startTime: beat(-2),
                endTime: beat(1),
                start: Number.POSITIVE_INFINITY,
                end: "bad",
                easingType: 1.5,
                easingLeft: Number.NaN,
                easingRight: Number.POSITIVE_INFINITY,
                bezierPoints: [0, 0, 1],
                anchor: { x: 0, y: Number.NaN },
                transformStart: "x",
                transformEnd: Number.NaN,
                transformStep: 1,
              },
            ],
            rotateEvents: [makeEvent(6, 4, 0, 90)],
            scaleXEvents: "not-an-array",
          }),
        },
      ],
    },
  });
  assert.equal(badInsert.status, "rejected");
  assert.equal(session.chart, chartBeforeReject);
  const insertCodes = new Set(badInsert.issues.map((item) => item.code));
  for (const code of [
    "blockArea.name.invalid",
    "blockArea.isInvert.invalid",
    "blockArea.color.invalid",
    "beat.negative",
    "blockArea.interval.range.invalid",
    "blockArea.interval.readyFlash.invalid",
    "blockArea.event.range.invalid",
    "blockArea.event.value.invalid",
    "blockArea.event.easing.invalid",
    "blockArea.event.bezier.invalid",
    "blockArea.event.anchor.invalid",
    "blockArea.event.transform.invalid",
    "blockArea.event.transformStep.invalid",
    "blockArea.track.invalid",
  ]) {
    assert.ok(
      insertCodes.has(code),
      `expected issue code ${code}, got ${[...insertCodes].join(", ")}`,
    );
  }

  // Non-array activeIntervals and invalid colors on update are rejected atomically.
  for (const badPatch of [
    { activeIntervals: "bad" },
    { color: "red" },
    { color: [1, 2] },
    { color: { r: Number.NaN, g: 0, b: 0 } },
    { moveYEvents: [makeEvent(0, 1, 0, 1, { transformStep: "yes" })] },
  ]) {
    const result = applyChartTransaction(session, {
      blockAreas: {
        update: [{ id: baseId, patch: badPatch }],
      },
    });
    assert.equal(result.status, "rejected");
    assert.equal(session.chart, chartBeforeReject);
  }
  assert.equal(session.chart.blockAreaList[0].customKeep, true);
});

test("computeTransactionDiff counts blockAreas and ignores sentinel infinite beats", () => {
  const before = createChart();
  before.blockAreaList = [];

  const withSentinel = {
    ...before,
    blockAreaList: [
      makeArea({
        id: "a1",
        appearTime: beat(0),
        disappearTime: beat(1_000_000),
      }),
    ],
  };
  const sentinelDiff = computeTransactionDiff(before, withSentinel);
  assert.deepEqual(sentinelDiff.blockAreas, { inserted: 1, updated: 0, deleted: 0 });
  assert.deepEqual(sentinelDiff.beatRange, { start: 0, end: 0 });

  const withTracks = {
    ...before,
    blockAreaList: [
      makeArea({
        id: "a1",
        appearTime: beat(2),
        disappearTime: beat(1_000_000),
        activeIntervals: [
          { startTime: beat(4), endTime: beat(8) },
          { startTime: beat(9), endTime: beat(1_000_000) },
        ],
        moveXEvents: [makeEvent(1, 12, 0, 10)],
        scaleYEvents: [makeEvent(3, 1_500_000, 1, 2)],
      }),
    ],
  };
  const trackDiff = computeTransactionDiff(before, withTracks);
  assert.deepEqual(trackDiff.beatRange, { start: 1, end: 12 });

  const withFiniteEnd = {
    ...before,
    blockAreaList: [
      makeArea({
        id: "a1",
        appearTime: beat(3),
        disappearTime: beat(16),
      }),
    ],
  };
  assert.deepEqual(computeTransactionDiff(before, withFiniteEnd).beatRange, { start: 3, end: 16 });

  const onlySentinel = {
    ...before,
    blockAreaList: [
      makeArea({
        id: "a1",
        appearTime: beat(1_000_000),
        disappearTime: beat(1_000_000),
      }),
    ],
  };
  assert.equal(computeTransactionDiff(before, onlySentinel).beatRange, null);

  const updated = {
    ...withFiniteEnd,
    blockAreaList: [{ ...withFiniteEnd.blockAreaList[0], Name: "Renamed" }],
  };
  assert.deepEqual(computeTransactionDiff(withFiniteEnd, updated).blockAreas, {
    inserted: 0,
    updated: 1,
    deleted: 0,
  });
  assert.deepEqual(computeTransactionDiff(withFiniteEnd, before).blockAreas, {
    inserted: 0,
    updated: 0,
    deleted: 1,
  });
});
