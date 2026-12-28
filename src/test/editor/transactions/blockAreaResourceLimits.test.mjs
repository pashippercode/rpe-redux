/**
 * Verifies resource limits, prototype-pollution guards, unsupported-field
 * rejection, ready-flash normalization, five-track event id assignment,
 * `_reduxNoiseLine` patch blocking, and preview LRU eviction.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createChart, createLine } from "../../../core/global/chart/chart.ts";
import { createChartObjectId, isChartObjectId } from "../../../core/global/chart/identity.ts";
import { BLOCK_AREA_EVENT_TRACKS } from "../../../core/global/chart/noise/blockArea.ts";
import { EditorSession } from "../../../core/edit/session/session.ts";
import { BLOCK_AREA_RESOURCE_LIMITS } from "../../../core/edit/transaction/advancedOps.ts";
import { withTransactionOwner } from "../../../core/edit/transaction/apply.ts";
import { collectChartObjectIds } from "../../../core/edit/transaction/locations.ts";
import {
  MAX_PREVIEW_PLANS_PER_OWNER,
  MAX_PREVIEW_PLANS_PER_SESSION,
  applyChartTransaction,
  getPreviewTransactionChart,
  previewChartTransaction,
} from "../../../core/edit/transaction/preview.ts";

const beat = (whole, num = 0, den = 1) => [whole, num, den];

function makeEvent(startBeat = 0, endBeat = 1, start = 0, end = start, extra = {}) {
  return {
    startTime: beat(startBeat),
    endTime: beat(endBeat),
    start,
    end,
    easingType: 1,
    ...extra,
  };
}

function makeInterval(startBeat = 0, endBeat = 1, extra = {}) {
  return {
    startTime: beat(startBeat),
    endTime: beat(endBeat),
    ...extra,
  };
}

function makeArea(overrides = {}) {
  return {
    Name: "Area",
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

function makeChartWithAreas(areas) {
  const chart = createChart();
  chart.blockAreaList = areas;
  return chart;
}

function hasIssueCode(result, code) {
  return result.issues.some((entry) => entry.code === code);
}

test("enforces all block-area hard resource limits atomically", () => {
  assert.deepEqual(BLOCK_AREA_RESOURCE_LIMITS, {
    maxAreas: 512,
    maxIntervalsPerArea: 4_096,
    maxTotalIntervals: 32_768,
    maxEventsPerTrack: 8_192,
    maxEventsPerArea: 16_384,
    maxTotalEvents: 65_536,
    maxInsertsPerTransaction: 256,
    maxOperationsPerTransaction: 20_000,
  });

  // 1. maxAreas: 510 existing + 3 inserted = 513 > 512.
  {
    const existing = Array.from({ length: 510 }, (_, index) =>
      makeArea({ id: createChartObjectId(), Name: `Existing ${index}` }),
    );
    const session = new EditorSession(makeChartWithAreas(existing));
    const before = session.chart;
    const result = applyChartTransaction(session, {
      blockAreas: {
        insert: [{ area: makeArea() }, { area: makeArea() }, { area: makeArea() }],
      },
    });
    assert.equal(result.status, "rejected");
    assert.ok(hasIssueCode(result, "blockArea.limit.exceeded"));
    assert.equal(session.chart, before);
    assert.equal(session.chart.blockAreaList.length, 510);
  }

  // Delete + insert keeping final area count at 512 is allowed.
  {
    const existing = Array.from({ length: 512 }, (_, index) =>
      makeArea({ id: createChartObjectId(), Name: `Cap ${index}` }),
    );
    const session = new EditorSession(makeChartWithAreas(existing));
    const result = applyChartTransaction(session, {
      blockAreas: {
        delete: [existing[0].id],
        insert: [{ area: makeArea({ Name: "Replacement" }) }],
      },
    });
    assert.equal(result.status, "committed");
    assert.equal(session.chart.blockAreaList.length, 512);
  }

  // 2. maxIntervalsPerArea: 4097 on insert and update.
  {
    const areaId = createChartObjectId();
    const session = new EditorSession(makeChartWithAreas([makeArea({ id: areaId })]));
    const before = session.chart;
    const tooManyIntervals = Array.from({ length: 4_097 }, () => makeInterval());
    const insertResult = applyChartTransaction(session, {
      blockAreas: { insert: [{ area: makeArea({ activeIntervals: tooManyIntervals }) }] },
    });
    assert.equal(insertResult.status, "rejected");
    assert.ok(hasIssueCode(insertResult, "blockArea.limit.exceeded"));
    assert.equal(session.chart, before);

    const updateResult = applyChartTransaction(session, {
      blockAreas: { update: [{ id: areaId, patch: { activeIntervals: tooManyIntervals } }] },
    });
    assert.equal(updateResult.status, "rejected");
    assert.ok(hasIssueCode(updateResult, "blockArea.limit.exceeded"));
    assert.equal(session.chart, before);
  }

  // 3. maxTotalIntervals: 32768 existing + 1 inserted = 32769 > 32768.
  {
    const existing = Array.from({ length: 8 }, (_, index) =>
      makeArea({
        id: createChartObjectId(),
        Name: `Full intervals ${index}`,
        activeIntervals: Array.from({ length: 4_096 }, () => makeInterval()),
      }),
    );
    const session = new EditorSession(makeChartWithAreas(existing));
    const before = session.chart;
    const result = applyChartTransaction(session, {
      blockAreas: {
        insert: [{ area: makeArea({ activeIntervals: [makeInterval()] }) }],
      },
    });
    assert.equal(result.status, "rejected");
    assert.ok(hasIssueCode(result, "blockArea.limit.exceeded"));
    assert.equal(session.chart, before);
  }

  // 4. maxEventsPerTrack: 8193 on one track.
  {
    const session = new EditorSession(makeChartWithAreas([]));
    const before = session.chart;
    const result = applyChartTransaction(session, {
      blockAreas: {
        insert: [
          {
            area: makeArea({
              moveXEvents: Array.from({ length: 8_193 }, () => makeEvent()),
            }),
          },
        ],
      },
    });
    assert.equal(result.status, "rejected");
    assert.ok(hasIssueCode(result, "blockArea.limit.exceeded"));
    assert.equal(session.chart, before);
  }

  // 5. maxEventsPerArea: 16385 across five tracks (insert and merged update).
  {
    const session = new EditorSession(makeChartWithAreas([]));
    const before = session.chart;
    const insertResult = applyChartTransaction(session, {
      blockAreas: {
        insert: [
          {
            area: makeArea({
              moveXEvents: Array.from({ length: 3_277 }, () => makeEvent()),
              moveYEvents: Array.from({ length: 3_277 }, () => makeEvent()),
              rotateEvents: Array.from({ length: 3_277 }, () => makeEvent()),
              scaleXEvents: Array.from({ length: 3_277 }, () => makeEvent()),
              scaleYEvents: Array.from({ length: 3_277 }, () => makeEvent()),
            }),
          },
        ],
      },
    });
    assert.equal(insertResult.status, "rejected");
    assert.ok(hasIssueCode(insertResult, "blockArea.limit.exceeded"));
    assert.equal(session.chart, before);

    const areaId = createChartObjectId();
    const fullAreaSession = new EditorSession(
      makeChartWithAreas([
        makeArea({
          id: areaId,
          moveXEvents: Array.from({ length: 8_192 }, () => makeEvent()),
          moveYEvents: Array.from({ length: 8_192 }, () => makeEvent()),
        }),
      ]),
    );
    const fullBefore = fullAreaSession.chart;
    const updateResult = applyChartTransaction(fullAreaSession, {
      blockAreas: {
        update: [{ id: areaId, patch: { rotateEvents: [makeEvent()] } }],
      },
    });
    assert.equal(updateResult.status, "rejected");
    assert.ok(hasIssueCode(updateResult, "blockArea.limit.exceeded"));
    assert.equal(fullAreaSession.chart, fullBefore);
  }

  // 6. maxTotalEvents: 65536 existing + 1 inserted = 65537 > 65536.
  {
    const existing = Array.from({ length: 8 }, (_, index) =>
      makeArea({
        id: createChartObjectId(),
        Name: `Full events ${index}`,
        moveXEvents: Array.from({ length: 8_192 }, () => makeEvent()),
      }),
    );
    const session = new EditorSession(makeChartWithAreas(existing));
    const before = session.chart;
    const result = applyChartTransaction(session, {
      blockAreas: {
        insert: [{ area: makeArea({ moveXEvents: [makeEvent()] }) }],
      },
    });
    assert.equal(result.status, "rejected");
    assert.ok(hasIssueCode(result, "blockArea.limit.exceeded"));
    assert.equal(session.chart, before);
  }

  // 7. maxInsertsPerTransaction: 257 inserts rejected.
  {
    const session = new EditorSession(makeChartWithAreas([]));
    const before = session.chart;
    const result = applyChartTransaction(session, {
      blockAreas: {
        insert: Array.from({ length: 257 }, () => ({ area: makeArea() })),
      },
    });
    assert.equal(result.status, "rejected");
    assert.ok(hasIssueCode(result, "blockArea.limit.exceeded"));
    assert.equal(session.chart, before);
  }

  // 8. maxOperationsPerTransaction: 3 inserts + 3 * 6666 events = 20001 > 20000.
  {
    const session = new EditorSession(makeChartWithAreas([]));
    const before = session.chart;
    const track = Array.from({ length: 6_666 }, () => makeEvent());
    const result = applyChartTransaction(session, {
      blockAreas: {
        insert: [
          { area: makeArea({ moveXEvents: track }) },
          { area: makeArea({ moveXEvents: track }) },
          { area: makeArea({ moveXEvents: track }) },
        ],
      },
    });
    assert.equal(result.status, "rejected");
    assert.ok(hasIssueCode(result, "blockArea.limit.exceeded"));
    assert.equal(session.chart, before);
  }
});

test("assigns unique ChartObjectIds across all five tracks and collects them for collision checks", () => {
  const chart = createChart();
  const line = createLine("Base");
  line.id = createChartObjectId();
  chart.judgeLineList = [line];
  const session = new EditorSession(chart);

  const inserted = applyChartTransaction(session, {
    blockAreas: {
      insert: [
        {
          area: makeArea({
            moveXEvents: [makeEvent(0, 1, 0, 10)],
            moveYEvents: [makeEvent(1, 2, 0, 20)],
            rotateEvents: [makeEvent(2, 3, 0, 30)],
            scaleXEvents: [makeEvent(3, 4, 1, 2)],
            scaleYEvents: [makeEvent(4, 5, 1, 3)],
          }),
        },
      ],
    },
  });
  assert.equal(inserted.status, "committed");
  const area = session.chart.blockAreaList[0];
  const collectedIds = collectChartObjectIds(session.chart);
  const trackEventIds = new Set();
  for (const track of BLOCK_AREA_EVENT_TRACKS) {
    assert.equal(area[track].length, 1);
    const eventId = area[track][0].id;
    assert.ok(isChartObjectId(eventId), `expected valid id on ${track}`);
    assert.ok(!trackEventIds.has(eventId), `expected unique id on ${track}`);
    assert.ok(collectedIds.has(eventId), `collectChartObjectIds should include ${track} id`);
    trackEventIds.add(eventId);
  }

  // Colliding with an existing track event id is rejected on insert.
  const collideInsert = applyChartTransaction(session, {
    blockAreas: {
      insert: [
        {
          area: makeArea({
            moveXEvents: [makeEvent(0, 1, 0, 1, { id: area.rotateEvents[0].id })],
          }),
        },
      ],
    },
  });
  assert.equal(collideInsert.status, "rejected");
  assert.ok(hasIssueCode(collideInsert, "object.id.duplicate"));

  // Update rejects duplicate id within the same patch, collision with an unpatched track,
  // and collision with a judge line id.
  const beforeInvalidUpdate = session.chart;
  const dupInPatch = applyChartTransaction(session, {
    blockAreas: {
      update: [
        {
          id: area.id,
          patch: {
            moveXEvents: [
              makeEvent(0, 1, 0, 5, { id: area.moveXEvents[0].id }),
              makeEvent(1, 2, 5, 10, { id: area.moveXEvents[0].id }),
            ],
          },
        },
      ],
    },
  });
  assert.equal(dupInPatch.status, "rejected");
  assert.ok(hasIssueCode(dupInPatch, "object.id.duplicate"));
  assert.equal(session.chart, beforeInvalidUpdate);

  const collideUnpatched = applyChartTransaction(session, {
    blockAreas: {
      update: [
        {
          id: area.id,
          patch: {
            moveXEvents: [makeEvent(0, 1, 0, 5, { id: area.moveYEvents[0].id })],
          },
        },
      ],
    },
  });
  assert.equal(collideUnpatched.status, "rejected");
  assert.ok(hasIssueCode(collideUnpatched, "object.id.duplicate"));
  assert.equal(session.chart, beforeInvalidUpdate);

  const collideLine = applyChartTransaction(session, {
    blockAreas: {
      update: [
        {
          id: area.id,
          patch: {
            moveXEvents: [makeEvent(0, 1, 0, 5, { id: line.id })],
          },
        },
      ],
    },
  });
  assert.equal(collideLine.status, "rejected");
  assert.ok(hasIssueCode(collideLine, "object.id.duplicate"));
  assert.equal(session.chart, beforeInvalidUpdate);

  // Update keeps owned event id, assigns a fresh id to a new event, and leaves inputs untouched.
  const patch = {
    moveXEvents: [makeEvent(0, 1, 0, 50, { id: area.moveXEvents[0].id }), makeEvent(1, 2, 50, 100)],
  };
  const updated = applyChartTransaction(session, {
    blockAreas: { update: [{ id: area.id, patch }] },
  });
  assert.equal(updated.status, "committed");
  const updatedEvents = session.chart.blockAreaList[0].moveXEvents;
  assert.equal(updatedEvents[0].id, area.moveXEvents[0].id);
  assert.ok(isChartObjectId(updatedEvents[1].id));
  assert.notEqual(updatedEvents[1].id, updatedEvents[0].id);
  assert.equal(patch.moveXEvents[1].id, undefined);
  assert.equal(beforeInvalidUpdate.blockAreaList[0].moveXEvents.length, 1);
  assert.ok(collectChartObjectIds(session.chart).has(updatedEvents[1].id));
});

test("rejects isSubtract and own prototype-pollution keys without mutating the chart", () => {
  const areaId = createChartObjectId();
  const legacyArea = makeArea({ id: createChartObjectId(), Name: "Legacy", isSubtract: true });
  const session = new EditorSession(makeChartWithAreas([makeArea({ id: areaId }), legacyArea]));
  const before = session.chart;

  const insertSubtract = applyChartTransaction(session, {
    blockAreas: { insert: [{ area: makeArea({ isSubtract: true }) }] },
  });
  assert.equal(insertSubtract.status, "rejected");
  assert.ok(
    insertSubtract.issues.some(
      (entry) =>
        entry.code === "blockArea.field.unsupported" && entry.path?.endsWith(".isSubtract"),
    ),
  );
  assert.equal(session.chart, before);

  const updateSubtract = applyChartTransaction(session, {
    blockAreas: { update: [{ id: areaId, patch: { isSubtract: false } }] },
  });
  assert.equal(updateSubtract.status, "rejected");
  assert.ok(
    updateSubtract.issues.some(
      (entry) =>
        entry.code === "blockArea.field.unsupported" && entry.path?.endsWith(".isSubtract"),
    ),
  );
  assert.equal(session.chart, before);

  // Updating unrelated metadata on a legacy area that already carried read-only isSubtract still works.
  const renameLegacy = applyChartTransaction(session, {
    blockAreas: { update: [{ id: legacyArea.id, patch: { Name: "Legacy Renamed" } }] },
  });
  assert.equal(renameLegacy.status, "committed");
  const afterRename = session.chart;

  const protoArea = { ...makeArea(), ...JSON.parse('{"__proto__":{"polluted":true}}') };
  const protoInsert = applyChartTransaction(session, {
    blockAreas: { insert: [{ area: protoArea }] },
  });
  assert.equal(protoInsert.status, "rejected");
  assert.ok(hasIssueCode(protoInsert, "blockArea.field.forbidden"));
  assert.equal(session.chart, afterRename);

  const protoPatch = JSON.parse('{"__proto__":{"polluted":true}}');
  const protoUpdate = applyChartTransaction(session, {
    blockAreas: { update: [{ id: areaId, patch: protoPatch }] },
  });
  assert.equal(protoUpdate.status, "rejected");
  assert.ok(hasIssueCode(protoUpdate, "blockArea.field.forbidden"));
  assert.equal(session.chart, afterRename);

  const protoInterval = { ...makeInterval(), ...JSON.parse('{"__proto__":{"polluted":true}}') };
  const protoEvent = { ...makeEvent(), ...JSON.parse('{"__proto__":{"polluted":true}}') };
  const protoNested = applyChartTransaction(session, {
    blockAreas: {
      insert: [
        {
          area: makeArea({
            activeIntervals: [protoInterval],
            moveXEvents: [protoEvent],
          }),
        },
      ],
    },
  });
  assert.equal(protoNested.status, "rejected");
  assert.ok(
    protoNested.issues.filter((entry) => entry.code === "blockArea.field.forbidden").length >= 2,
  );
  assert.equal(session.chart, afterRename);
  assert.equal({}.polluted, undefined);
});

test("normalizes readyFlash precision on insert and update without mutating caller inputs", () => {
  const session = new EditorSession(makeChartWithAreas([]));
  const insertIntervals = [
    makeInterval(0, 1, { readyFlash: 0.1234567 }),
    makeInterval(1, 2, { readyFlash: -0 }),
    makeInterval(2, 3, { readyFlash: 1e-8 }),
  ];
  const inserted = applyChartTransaction(session, {
    blockAreas: { insert: [{ area: makeArea({ activeIntervals: insertIntervals }) }] },
  });
  assert.equal(inserted.status, "committed");
  const savedInsert = session.chart.blockAreaList[0].activeIntervals;
  assert.equal(savedInsert[0].readyFlash, 0.123457);
  assert.equal(Object.is(savedInsert[1].readyFlash, 0), true);
  assert.equal(savedInsert[2].readyFlash, 1e-8);
  assert.equal(insertIntervals[0].readyFlash, 0.1234567);
  assert.equal(Object.is(insertIntervals[1].readyFlash, -0), true);

  const patch = {
    activeIntervals: [
      makeInterval(0, 1, { readyFlash: 0.9876544 }),
      makeInterval(1, 2, { readyFlash: -0 }),
      makeInterval(2, 3, { readyFlash: 5e-9 }),
    ],
  };
  const updated = applyChartTransaction(session, {
    blockAreas: { update: [{ id: session.chart.blockAreaList[0].id, patch }] },
  });
  assert.equal(updated.status, "committed");
  const savedUpdate = session.chart.blockAreaList[0].activeIntervals;
  assert.equal(savedUpdate[0].readyFlash, 0.987654);
  assert.equal(Object.is(savedUpdate[1].readyFlash, 0), true);
  assert.equal(savedUpdate[2].readyFlash, 5e-9);
  assert.equal(patch.activeIntervals[0].readyFlash, 0.9876544);
  assert.equal(Object.is(patch.activeIntervals[1].readyFlash, -0), true);
});

test("blocks lines.update patches from writing _reduxNoiseLine", () => {
  const chart = createChart();
  const line = createLine("Plain");
  line.id = createChartObjectId();
  chart.judgeLineList = [line];
  const session = new EditorSession(chart);
  const before = session.chart;

  const result = applyChartTransaction(session, {
    lines: {
      update: [{ id: line.id, patch: { _reduxNoiseLine: { version: 2 } } }],
    },
  });
  assert.equal(result.status, "rejected");
  assert.ok(
    result.issues.some(
      (entry) =>
        entry.code === "patch.field.immutable" &&
        entry.path === "lines.update[0].patch._reduxNoiseLine",
    ),
  );
  assert.equal(session.chart, before);
  assert.equal(Object.hasOwn(session.chart.judgeLineList[0], "_reduxNoiseLine"), false);
});

test("evicts cached preview plans with per-owner and per-session LRU bounds", () => {
  assert.equal(MAX_PREVIEW_PLANS_PER_OWNER, 4);
  assert.equal(MAX_PREVIEW_PLANS_PER_SESSION, 16);

  // Same owner: 10 sequential previews keep only the newest 4.
  {
    const session = new EditorSession(createChart());
    const owner = "owner-a";
    const ids = [];
    for (let index = 0; index < 10; index += 1) {
      const request = withTransactionOwner({ metadata: { name: `Step ${index}` } }, owner);
      const preview = previewChartTransaction(session, request);
      assert.equal(preview.status, "previewed");
      ids.push(preview.previewId);
    }
    for (const staleId of ids.slice(0, 6)) {
      assert.equal(getPreviewTransactionChart(staleId, { session, owner }), null);
      const rejected = applyChartTransaction(session, staleId);
      assert.equal(rejected.status, "rejected");
      assert.ok(hasIssueCode(rejected, "preview.notFound"));
    }
    for (const liveId of ids.slice(6)) {
      assert.notEqual(getPreviewTransactionChart(liveId, { session, owner }), null);
    }
  }

  // LRU refresh: touching the oldest preview keeps it alive past the 5th preview.
  {
    const session = new EditorSession(createChart());
    const owner = "owner-lru";
    const ids = [];
    for (let index = 0; index < 4; index += 1) {
      const request = withTransactionOwner({ metadata: { name: `LRU ${index}` } }, owner);
      ids.push(previewChartTransaction(session, request).previewId);
    }
    assert.notEqual(getPreviewTransactionChart(ids[0], { session, owner }), null);
    const fifth = previewChartTransaction(
      session,
      withTransactionOwner({ metadata: { name: "LRU 4" } }, owner),
    ).previewId;
    assert.equal(getPreviewTransactionChart(ids[1], { session, owner }), null);
    assert.notEqual(getPreviewTransactionChart(ids[0], { session, owner }), null);
    assert.notEqual(getPreviewTransactionChart(ids[2], { session, owner }), null);
    assert.notEqual(getPreviewTransactionChart(ids[3], { session, owner }), null);
    assert.notEqual(getPreviewTransactionChart(fifth, { session, owner }), null);
  }

  // Across multiple owners: 20 sequential previews keep at most 16.
  {
    const session = new EditorSession(createChart());
    const entries = [];
    for (let index = 0; index < 20; index += 1) {
      const owner = `ext-${index}`;
      const request = withTransactionOwner({ metadata: { name: `Multi ${index}` } }, owner);
      const preview = previewChartTransaction(session, request);
      assert.equal(preview.status, "previewed");
      entries.push({ owner, previewId: preview.previewId });
    }
    for (const stale of entries.slice(0, 4)) {
      assert.equal(
        getPreviewTransactionChart(stale.previewId, { session, owner: stale.owner }),
        null,
      );
    }
    for (const live of entries.slice(4)) {
      assert.notEqual(
        getPreviewTransactionChart(live.previewId, { session, owner: live.owner }),
        null,
      );
    }
  }
});
