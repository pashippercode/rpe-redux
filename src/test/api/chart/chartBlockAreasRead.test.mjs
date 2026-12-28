/**
 * Verifies detached `blockAreas` reads across the chart API host, public chart
 * facade, cursor paging, beat filtering, and Extension method registry.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createChart } from "../../../core/global/chart/chart.ts";
import { createChartObjectId } from "../../../core/global/chart/identity.ts";
import { createDefaultBlockArea } from "../../../core/global/chart/noise/blockAreaFactory.ts";
import { chart } from "../../../core/api/chart.ts";
import {
  connectChartApi,
  createChartApi,
  readAllChartItems,
} from "../../../core/edit/chart/api.ts";
import {
  assertRegistryComplete,
  EXTENSION_METHODS,
  lookupMethod,
} from "../../../core/extensions/methodRegistry.ts";

/** Build a chart fixture with three distinct top-level noise block areas. */
function blockAreaFixture() {
  const source = createChart();
  const area0 = createDefaultBlockArea({
    name: "Intro Glitch",
    color: "#FF5454",
    appearTime: [0, 0, 1],
    disappearTime: [8, 0, 1],
    activeIntervals: [
      { startTime: [2, 0, 1], endTime: [4, 0, 1], readyFlash: 0.5, customTag: "a" },
    ],
  });
  area0.moveXEvents[0] = {
    ...area0.moveXEvents[0],
    anchor: { x: 12, y: -6 },
    transformStart: 0,
    transformEnd: 120,
    transformStep: true,
  };
  const area1 = createDefaultBlockArea({
    name: "Chorus Cutout",
    color: [40, 180, 255],
    isInvert: true,
    appearTime: [16, 0, 1],
    disappearTime: [32, 0, 1],
    activeIntervals: [{ startTime: [18, 0, 1], endTime: [24, 0, 1], readyFlash: 0.25 }],
  });
  const area2 = createDefaultBlockArea({
    name: "Outro Hold",
    appearTime: [40, 0, 1],
    disappearTime: [1000000, 0, 1],
  });
  source.blockAreaList = [area0, area1, area2];
  return source;
}

test("chart.blockAreas and chart.blockArea return detached deeply frozen snapshots", async () => {
  const source = blockAreaFixture();
  const targetId = source.blockAreaList[0].id;
  const dispose = connectChartApi({ chart: () => source });
  try {
    const all = await chart.blockAreas();
    assert.equal(all.ok, true);
    if (!all.ok) {
      return;
    }
    assert.equal(all.value.length, 3);
    assert.equal(all.value[0].Name, "Intro Glitch");
    assert.equal(all.value[1].isInvert, true);
    assert.notEqual(all.value[0], source.blockAreaList[0]);
    assert.ok(Object.isFrozen(all.value));
    assert.ok(Object.isFrozen(all.value[0]));
    assert.ok(Object.isFrozen(all.value[0].moveXEvents[0]));
    assert.deepEqual(all.value[0].moveXEvents[0].anchor, { x: 12, y: -6 });
    assert.equal(all.value[0].moveXEvents[0].transformStep, true);
    assert.equal(all.value[0].activeIntervals[0].customTag, "a");

    const single = await chart.blockArea(targetId);
    assert.equal(single.ok, true);
    if (!single.ok) {
      return;
    }
    assert.equal(single.value?.id, targetId);
    assert.equal(single.value?.Name, "Intro Glitch");

    const missing = await chart.blockArea(createChartObjectId());
    assert.equal(missing.ok, true);
    if (!missing.ok) {
      return;
    }
    assert.equal(missing.value, null);
  } finally {
    dispose();
  }
});

test("paged blockAreas reads support cursors, beat filtering, and bypass line-only analysis workers", async () => {
  let source = blockAreaFixture();
  let analysisReadPageCalls = 0;
  const api = createChartApi({
    chart: () => source,
    analysis: () => ({
      async readPage() {
        analysisReadPageCalls += 1;
        throw new Error("blockAreas must not dispatch to a line-only analysis worker");
      },
    }),
  });

  const first = await api.read("blockAreas", { limit: 2 });
  assert.equal(first.status, "ok");
  assert.equal(analysisReadPageCalls, 0);
  if (first.status !== "ok") {
    return;
  }
  assert.equal(first.total, 3);
  assert.equal(first.offset, 0);
  assert.equal(first.hasMore, true);
  assert.ok(first.nextCursor);
  assert.deepEqual(
    first.items.map((entry) => entry.Name),
    ["Intro Glitch", "Chorus Cutout"],
  );

  const second = await api.read("blockAreas", { cursor: first.nextCursor });
  assert.equal(second.status, "ok");
  if (second.status !== "ok") {
    return;
  }
  assert.equal(second.offset, 2);
  assert.equal(second.hasMore, false);
  assert.equal(second.nextCursor, null);
  assert.deepEqual(
    second.items.map((entry) => entry.Name),
    ["Outro Hold"],
  );

  const drained = await readAllChartItems(api.read.bind(api), "blockAreas", { limit: 1 });
  assert.equal(drained.status, "ok");
  if (drained.status === "ok") {
    assert.equal(drained.total, 3);
    assert.deepEqual(
      drained.items.map((entry) => entry.Name),
      ["Intro Glitch", "Chorus Cutout", "Outro Hold"],
    );
  }

  const filtered = await api.read("blockAreas", { fromBeat: 10, toBeat: 35 });
  assert.equal(filtered.status, "ok");
  if (filtered.status === "ok") {
    assert.equal(filtered.total, 1);
    assert.deepEqual(
      filtered.items.map((entry) => entry.Name),
      ["Chorus Cutout"],
    );
  }

  // Mutating the chart invalidates an earlier blockAreas cursor.
  source = { ...source, blockAreaList: source.blockAreaList.slice(0, 1) };
  const stale = await api.read("blockAreas", { cursor: first.nextCursor });
  assert.equal(stale.status, "stale_read");
});

test("public chart.read('blockAreas') returns the complete detached list", async () => {
  const source = blockAreaFixture();
  const dispose = connectChartApi({ chart: () => source });
  try {
    const result = await chart.read("blockAreas");
    assert.equal(result.ok, true);
    if (!result.ok) {
      return;
    }
    assert.equal(result.value.length, 3);
    assert.equal(result.value[2].Name, "Outro Hold");
  } finally {
    dispose();
  }
});

test("chart.blockAreas and chart.blockArea are registered in the Extension method registry", () => {
  const listEntry = lookupMethod("chart", "blockAreas");
  const singleEntry = lookupMethod("chart", "blockArea");
  assert.equal(listEntry?.capability, "chart.read");
  assert.equal(listEntry?.risk, "read");
  assert.equal(listEntry?.writesHostState, false);
  assert.equal(singleEntry?.capability, "chart.read");
  assert.equal(singleEntry?.risk, "read");
  assert.equal(singleEntry?.writesHostState, false);

  const facade = {};
  for (const entry of EXTENSION_METHODS) {
    if (!entry.handle) {
      continue;
    }
    const parts = entry.method.split(".");
    let target = (facade[entry.handle] ??= {});
    for (const part of parts.slice(0, -1)) {
      target = target[part] ??= {};
    }
    target[parts.at(-1)] = () => {};
  }
  assert.doesNotThrow(() => assertRegistryComplete(facade));
});
