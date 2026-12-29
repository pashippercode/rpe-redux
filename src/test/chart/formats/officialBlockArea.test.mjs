/**
 * Verifies Phigros v4 official `blockAreaList` parsing into RPE `blockAreaList`.
 *
 * Covers format versions 1/3/4, null/empty/malformed lists, coordinate and time
 * conversions, `isSubtract -> isInvert`, anchored move/rotate/scale transforms,
 * all official `easeType` values 0..14 against the official pose reference, and
 * downstream structural validation and export warnings.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { assertChart, normalizeChartObjectIds } from "../../../core/global/chart/chart.ts";
import { assertBlockAreaListStructure } from "../../../core/global/chart/chartValidation.ts";
import { projectChartForExport } from "../../../core/global/chart/exportProjection.ts";
import { parseExternalChartText } from "../../../core/global/chart/formats/external.ts";
import {
  parseOfficialChart,
  serializeOfficialChart,
} from "../../../core/global/chart/formats/official.ts";
import { NoiseAreaRuntime } from "../../../core/global/chart/noise/noiseRuntime.ts";
import { beatValue } from "../../../core/global/chart/timing/beat.ts";
import { TempoMap } from "../../../core/global/chart/timing/tempo.ts";

/** Official 101-point power-curve reference matching `phira-pr901/noise_area_rs.patch`. */
function officialEaseRaw(type, progress) {
  const t = Math.max(0, Math.min(1, progress));
  if (type === 13) {
    return 0;
  }
  if (type === 14) {
    return 1;
  }
  if (type >= 1 && type <= 12) {
    const exp = Math.floor((type - 1) / 3) + 2;
    const kind = (type - 1) % 3;
    if (kind === 0) {
      return t ** exp;
    }
    if (kind === 1) {
      return 1 - (1 - t) ** exp;
    }
    return t < 0.5 ? (2 * t) ** exp / 2 : 1 - (2 - 2 * t) ** exp / 2;
  }
  return t;
}

/** 101-entry table with linear interpolation (`GetEase.GetEaseWithProgress`). */
function officialEase(type, progress) {
  const p = Math.max(0, Math.min(1, progress)) * 100;
  const i = Math.floor(p);
  const a = officialEaseRaw(type, i / 100);
  if (i >= 100) {
    return a;
  }
  return a + (officialEaseRaw(type, (i + 1) / 100) - a) * (p - i);
}

/** Reference pose sampler in screen-aspect physical space matching `BlockArea::pose`. */
function referenceOfficialCorners(area, t, aspect) {
  const world = (p) => ({
    x: (p.x - 0.5) * 10 * aspect,
    y: (p.y - 0.5) * 10,
  });
  const rotateVec = (v, rad) => {
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    return { x: c * v.x - s * v.y, y: s * v.x + c * v.y };
  };
  const ratio = (now, a, b) => (b <= a ? 1 : Math.max(0, Math.min(1, (now - a) / (b - a))));
  const safeDiv = (a, b) => (Math.abs(b) < 1e-38 ? 1 : a / b);

  const lo = world(area.bottomLeftPercentage ?? { x: 0, y: 0 });
  const hi = world(area.topRightPercentage ?? { x: 0, y: 0 });
  const base = { x: (lo.x + hi.x) * 0.5, y: (lo.y + hi.y) * 0.5 };
  let center = { ...base };
  let sx = 1;
  let sy = 1;

  const scaleEvents = [...(area.scaleEvents ?? [])].sort((a, b) => a.time - b.time);
  if (scaleEvents.length && t >= scaleEvents[0].time) {
    sx = scaleEvents[0].scale.x;
    sy = scaleEvents[0].scale.y;
    if (scaleEvents[0].time > (area.appearTime ?? 0)) {
      const anchor = world(scaleEvents[0].anchor);
      center = {
        x: anchor.x + (center.x - anchor.x) * safeDiv(sx, 1),
        y: anchor.y + (center.y - anchor.y) * safeDiv(sy, 1),
      };
    }
    for (let i = 0; i + 1 < scaleEvents.length; i += 1) {
      const e = scaleEvents[i];
      const next = scaleEvents[i + 1];
      const done = t >= next.time;
      const p = ratio(t, e.time, next.time);
      const vx =
        e.scale.x + (next.scale.x - e.scale.x) * (done ? 1 : officialEase(e.easeTypeX ?? 0, p));
      const vy =
        e.scale.y + (next.scale.y - e.scale.y) * (done ? 1 : officialEase(e.easeTypeY ?? 0, p));
      const anchor = world(e.anchor);
      center = {
        x: anchor.x + (center.x - anchor.x) * safeDiv(vx, e.scale.x),
        y: anchor.y + (center.y - anchor.y) * safeDiv(vy, e.scale.y),
      };
      sx = vx;
      sy = vy;
      if (!done) {
        break;
      }
    }
  }

  let angleDeg = 0;
  const rotateEvents = [...(area.rotateEvents ?? [])].sort((a, b) => a.time - b.time);
  if (rotateEvents.length && t >= rotateEvents[0].time) {
    angleDeg = rotateEvents[0].rotation;
    if (rotateEvents[0].time > (area.appearTime ?? 0)) {
      const anchor = world(rotateEvents[0].anchor);
      const rotated = rotateVec(
        { x: center.x - anchor.x, y: center.y - anchor.y },
        (angleDeg * Math.PI) / 180,
      );
      center = { x: anchor.x + rotated.x, y: anchor.y + rotated.y };
    }
    for (let i = 0; i + 1 < rotateEvents.length; i += 1) {
      const e = rotateEvents[i];
      const next = rotateEvents[i + 1];
      const done = t >= next.time;
      const p = ratio(t, e.time, next.time);
      const v =
        e.rotation + (next.rotation - e.rotation) * (done ? 1 : officialEase(e.easeType ?? 0, p));
      const anchor = world(e.anchor);
      const rotated = rotateVec(
        { x: center.x - anchor.x, y: center.y - anchor.y },
        ((v - e.rotation) * Math.PI) / 180,
      );
      center = { x: anchor.x + rotated.x, y: anchor.y + rotated.y };
      angleDeg = v;
      if (!done) {
        break;
      }
    }
  }

  const moveEvents = [...(area.moveEvents ?? [])].sort((a, b) => a.time - b.time);
  const moveDefault = {
    x: ((area.bottomLeftPercentage?.x ?? 0) + (area.topRightPercentage?.x ?? 0)) / 2,
    y: ((area.bottomLeftPercentage?.y ?? 0) + (area.topRightPercentage?.y ?? 0)) / 2,
  };
  let pos = moveDefault;
  if (moveEvents.length && t >= moveEvents[0].time) {
    pos = moveEvents[0].endPosition;
    for (let i = 0; i + 1 < moveEvents.length; i += 1) {
      const e = moveEvents[i];
      const next = moveEvents[i + 1];
      const done = t >= next.time;
      const p = ratio(t, e.time, next.time);
      pos = {
        x:
          e.endPosition.x +
          (next.endPosition.x - e.endPosition.x) * (done ? 1 : officialEase(e.easeTypeX ?? 0, p)),
        y:
          e.endPosition.y +
          (next.endPosition.y - e.endPosition.y) * (done ? 1 : officialEase(e.easeTypeY ?? 0, p)),
      };
      if (!done) {
        break;
      }
    }
  }
  const moved = world(pos);
  center = { x: center.x + moved.x - base.x, y: center.y + moved.y - base.y };

  const sizeX = (hi.x - lo.x) * sx;
  const sizeY = (hi.y - lo.y) * sy;
  const rad = (angleDeg * Math.PI) / 180;
  return [
    { x: -0.5, y: -0.5 },
    { x: 0.5, y: -0.5 },
    { x: 0.5, y: 0.5 },
    { x: -0.5, y: 0.5 },
  ].map((corner) => {
    const offset = rotateVec({ x: corner.x * sizeX, y: corner.y * sizeY }, rad);
    return { x: center.x + offset.x, y: center.y + offset.y };
  });
}

/** Convert RPE sample points into the same world space used by `referenceOfficialCorners`. */
function rpePointsToWorld(points, aspect) {
  return points.map((p) => ({
    x: (p.x / 675) * 5 * aspect,
    y: (p.y / 450) * 5,
  }));
}

/** Build a minimal official chart shell for testing. */
function makeOfficialDoc(overrides = {}) {
  return {
    formatVersion: 3,
    offset: 0,
    judgeLineList: [
      {
        bpm: 120,
        notesAbove: [],
        notesBelow: [],
        speedEvents: [],
        judgeLineMoveEvents: [],
        judgeLineRotateEvents: [],
        judgeLineDisappearEvents: [],
      },
    ],
    ...overrides,
  };
}

/** Compare two 4-corner quads with a tight numeric tolerance. */
function assertQuadsClose(actual, expected, tolerance, label) {
  assert.equal(actual.length, 4, `${label}: corner count`);
  for (let i = 0; i < 4; i += 1) {
    assert.ok(
      Math.abs(actual[i].x - expected[i].x) <= tolerance &&
        Math.abs(actual[i].y - expected[i].y) <= tolerance,
      `${label} corner[${i}]: got (${actual[i].x}, ${actual[i].y}) vs expected (${expected[i].x}, ${expected[i].y})`,
    );
  }
}

test("accepts formatVersion 1, 3, and 4 and handles omitted, null, empty, and non-array blockAreaList", () => {
  for (const formatVersion of [1, 3, 4]) {
    for (const blockAreaList of [undefined, null, []]) {
      const doc = makeOfficialDoc({ formatVersion });
      if (blockAreaList !== undefined) {
        doc.blockAreaList = blockAreaList;
      }
      const result = parseOfficialChart(doc);
      assert.equal(result.warnings.length, 0);
      assert.equal(result.chart.blockAreaList, undefined);
      assert.doesNotThrow(() => assertChart(result.chart));
    }
  }

  for (const badVersion of [0, 2, 5]) {
    assert.throws(
      () => parseOfficialChart(makeOfficialDoc({ formatVersion: badVersion })),
      /Unsupported Phigros formatVersion/,
    );
  }

  const nonArray = parseOfficialChart(makeOfficialDoc({ blockAreaList: "bad" }));
  assert.equal(nonArray.chart.blockAreaList, undefined);
  assert.ok(nonArray.warnings.some((w) => w.includes("not an array")));
});

test("converts coordinates, isSubtract -> isInvert without double-writing, seconds -> beats, and fixed 0.5s readyFlash", () => {
  const doc = makeOfficialDoc({
    formatVersion: 4,
    judgeLineList: [
      {
        bpm: 185.5,
        notesAbove: [],
        notesBelow: [],
        speedEvents: [],
        judgeLineMoveEvents: [],
        judgeLineRotateEvents: [],
        judgeLineDisappearEvents: [],
      },
      {
        bpm: 240,
        notesAbove: [],
        notesBelow: [],
        speedEvents: [],
        judgeLineMoveEvents: [],
        judgeLineRotateEvents: [],
        judgeLineDisappearEvents: [],
      },
    ],
    blockAreaList: [
      {
        bottomLeftPercentage: { x: 0.2, y: 0.25 },
        topRightPercentage: { x: 0.8, y: 0.75 },
        appearTime: 1.0,
        enableTime: 2.0,
        disableTime: 3.5,
        disappearTime: 5.0,
        isSubtract: true,
        moveEvents: [],
        rotateEvents: [],
        scaleEvents: [],
      },
    ],
  });

  const parsed = parseExternalChartText(JSON.stringify(doc), { name: "Official V4" });
  assert.equal(parsed?.format, "official");
  assert.deepEqual(parsed.warnings, []);
  const chart = parsed.chart;
  assert.equal(chart.blockAreaList?.length, 1);

  const area = chart.blockAreaList[0];
  assert.deepEqual(area.bottomLeft, { x: -405, y: -225 });
  assert.deepEqual(area.topRight, { x: 405, y: 225 });
  assert.equal(area.isInvert, true);
  assert.equal(Object.hasOwn(area, "isSubtract"), false, "must never double-write isSubtract");
  assert.equal(area.activeIntervals.length, 1);
  assert.equal(area.activeIntervals[0].readyFlash, 0.5);

  const tempo = new TempoMap(chart.BPMList);
  assert.ok(Math.abs(tempo.seconds(area.appearTime) - 1.0) < 1e-3);
  assert.ok(Math.abs(tempo.seconds(area.activeIntervals[0].startTime) - 2.0) < 1e-3);
  assert.ok(Math.abs(tempo.seconds(area.activeIntervals[0].endTime) - 3.5) < 1e-3);
  assert.ok(Math.abs(tempo.seconds(area.disappearTime) - 5.0) < 1e-3);

  const runtime = new NoiseAreaRuntime(area, tempo, 1);
  assert.equal(runtime.sample(0.5).state, "hidden");
  assert.equal(runtime.sample(1.2).state, "disabled");
  assert.equal(runtime.sample(1.6).state, "ready");
  assert.equal(runtime.sample(2.5).state, "active");
  assert.equal(runtime.sample(2.5).invert, true);
  assert.equal(runtime.sample(4.0).state, "disabled");
  assert.equal(runtime.sample(5.1).state, "hidden");

  assert.doesNotThrow(() => assertBlockAreaListStructure(chart.blockAreaList));
  assert.doesNotThrow(() => assertChart(chart));
});

test("clamps reversed lifecycle times, handles zero/instant windows, negative times, and empty judgeLineList", () => {
  const result = parseOfficialChart({
    formatVersion: 3,
    offset: 0,
    judgeLineList: [],
    blockAreaList: [
      {
        bottomLeftPercentage: { x: 0.1, y: 0.1 },
        topRightPercentage: { x: 0.9, y: 0.9 },
        appearTime: 3,
        enableTime: 1,
        disableTime: 2,
        disappearTime: 0,
      },
      {
        bottomLeftPercentage: { x: 0.2, y: 0.2 },
        topRightPercentage: { x: 0.8, y: 0.8 },
        appearTime: 2,
        enableTime: 2,
        disableTime: 4,
        disappearTime: 5,
      },
      {
        bottomLeftPercentage: { x: 0.3, y: 0.3 },
        topRightPercentage: { x: 0.7, y: 0.7 },
        appearTime: -0.5,
        enableTime: 0.5,
        disableTime: 1.5,
        disappearTime: 2.0,
      },
    ],
  });

  assert.equal(result.warnings.length, 0);
  assert.equal(result.chart.BPMList[0].bpm, 120);
  const [clamped, instant, negative] = result.chart.blockAreaList;
  const tempo = new TempoMap(result.chart.BPMList);

  // Clamped reversed window collapses to t = 3 (beat 6), never active or visible.
  assert.equal(beatValue(clamped.appearTime), 6);
  assert.equal(beatValue(clamped.disappearTime), 6);
  assert.equal(clamped.activeIntervals.length, 0);

  // Instant-active window skips Ready phase and goes directly from Hidden to Active.
  const instantRt = new NoiseAreaRuntime(instant, tempo, 1);
  assert.equal(instantRt.sample(1.8).state, "hidden");
  assert.equal(instantRt.sample(2.0).state, "active");
  assert.equal(instantRt.sample(4.5).state, "disabled");

  // Negative appearTime is preserved as a valid negative Beat triple.
  assert.equal(beatValue(negative.appearTime), -1);
  assert.doesNotThrow(() => assertBlockAreaListStructure(result.chart.blockAreaList));
});

test("drops invalid blockArea entries with warnings without failing valid sibling areas", () => {
  const result = parseOfficialChart(
    makeOfficialDoc({
      blockAreaList: [
        {
          bottomLeftPercentage: { x: 0.2, y: 0.2 },
          topRightPercentage: { x: 0.8, y: 0.8 },
          appearTime: 0,
          enableTime: 1,
          disableTime: 2,
          disappearTime: 3,
          moveEvents: null,
        },
        null,
        {
          bottomLeftPercentage: { x: Number.NaN, y: 0 },
          topRightPercentage: { x: 1, y: 1 },
        },
        {
          bottomLeftPercentage: { x: 0.2, y: 0.2 },
          topRightPercentage: { x: 0.8, y: 0.8 },
          appearTime: 0,
          enableTime: 1,
          disableTime: 2,
          disappearTime: 3,
          moveEvents: [{ time: 0, endPosition: { x: 0.5, y: 0.5 }, easeTypeX: 15 }],
        },
        {
          bottomLeftPercentage: { x: 0.2, y: 0.2 },
          topRightPercentage: { x: 0.8, y: 0.8 },
          appearTime: 0,
          enableTime: 1,
          disableTime: 2,
          disappearTime: 3,
          rotateEvents: [{ time: 0, anchor: { x: 0.5, y: 0.5 }, rotation: 45, easeType: -1 }],
        },
        {
          bottomLeftPercentage: { x: 0.2, y: 0.2 },
          topRightPercentage: { x: 0.8, y: 0.8 },
          appearTime: 0,
          enableTime: 1,
          disableTime: 2,
          disappearTime: 3,
          scaleEvents: [
            { time: 0, anchor: { x: 0.5, y: 0.5 }, scale: { x: 1, y: 1 }, easeTypeY: 1.5 },
          ],
        },
        {
          bottomLeftPercentage: { x: 0.2, y: 0.2 },
          topRightPercentage: { x: 0.8, y: 0.8 },
          isSubtract: "yes",
        },
      ],
    }),
  );

  assert.equal(result.chart.blockAreaList?.length, 1);
  assert.ok(result.warnings.includes("An invalid official blockAreaList entry was skipped."));
});

test("matches official BlockArea::pose across anchored scale, rotate, move, unsorted input, and screen aspects", () => {
  const officialArea = {
    bottomLeftPercentage: { x: 0.3, y: 0.35 },
    topRightPercentage: { x: 0.7, y: 0.65 },
    appearTime: 0,
    enableTime: 0.5,
    disableTime: 6,
    disappearTime: 7,
    isSubtract: false,
    // Deliberately unsorted input to verify stable sort by time.
    scaleEvents: [
      {
        time: 3.0,
        anchor: { x: 0.2, y: 0.8 },
        scale: { x: 1.5, y: 0.5 },
        easeTypeX: 5,
        easeTypeY: 8,
      },
      {
        time: 1.0,
        anchor: { x: 0.3, y: 0.4 },
        scale: { x: 0.8, y: 1.2 },
        easeTypeX: 1,
        easeTypeY: 2,
      },
      {
        time: 5.0,
        anchor: { x: 0.5, y: 0.5 },
        scale: { x: 2.0, y: 1.6 },
        easeTypeX: 0,
        easeTypeY: 0,
      },
    ],
    rotateEvents: [
      { time: 4.0, anchor: { x: 0.75, y: 0.25 }, rotation: -60, easeType: 0 },
      { time: 0.5, anchor: { x: 0.25, y: 0.75 }, rotation: 30, easeType: 4 },
      { time: 2.5, anchor: { x: 0.6, y: 0.6 }, rotation: 120, easeType: 6 },
    ],
    moveEvents: [
      { time: 4.5, endPosition: { x: 0.8, y: 0.2 }, easeTypeX: 0, easeTypeY: 0 },
      { time: 1.5, endPosition: { x: 0.4, y: 0.6 }, easeTypeX: 3, easeTypeY: 9 },
    ],
  };

  const { chart, warnings } = parseOfficialChart(
    makeOfficialDoc({
      judgeLineList: [
        {
          bpm: 160,
          notesAbove: [],
          notesBelow: [],
          speedEvents: [],
          judgeLineMoveEvents: [],
          judgeLineRotateEvents: [],
          judgeLineDisappearEvents: [],
        },
      ],
      blockAreaList: [officialArea],
    }),
  );
  assert.deepEqual(warnings, []);
  const area = chart.blockAreaList[0];
  const tempo = new TempoMap(chart.BPMList);
  assert.doesNotThrow(() => assertBlockAreaListStructure(chart.blockAreaList));

  // Verify exact parity across aspect ratios (1:1, 4:3, 16:9).
  for (const aspect of [1, 4 / 3, 16 / 9]) {
    // rotationAspect = (H / 900) / (W / 1350) = 1.5 / aspect
    const rotationAspect = 1.5 / aspect;
    const runtime = new NoiseAreaRuntime(area, tempo, rotationAspect);
    for (const t of [0.0, 0.4, 0.5, 1.0, 1.25, 2.0, 2.5, 3.0, 3.7, 4.0, 4.5, 5.0, 5.8]) {
      const sample = runtime.sample(t);
      const actualWorld = rpePointsToWorld(sample.points, aspect);
      const expectedWorld = referenceOfficialCorners(officialArea, t, aspect);
      assertQuadsClose(actualWorld, expectedWorld, 0.015, `aspect=${aspect.toFixed(2)} t=${t}`);
    }
  }
});

test("keeps the default pose before the first keyframe, including a first One step", () => {
  const { chart } = parseOfficialChart(
    makeOfficialDoc({
      blockAreaList: [
        {
          bottomLeftPercentage: { x: 0.2, y: 0.4 },
          topRightPercentage: { x: 0.8, y: 0.6 },
          appearTime: 0,
          enableTime: 0,
          disableTime: 4,
          disappearTime: 5,
          isSubtract: false,
          moveEvents: [
            { time: 1, endPosition: { x: 0.2, y: 0.5 }, easeTypeX: 14, easeTypeY: 14 },
            { time: 2, endPosition: { x: 0.8, y: 0.5 }, easeTypeX: 0, easeTypeY: 0 },
          ],
          rotateEvents: [{ time: 1, anchor: { x: 0.5, y: 0.5 }, rotation: 90, easeType: 14 }],
          scaleEvents: [
            {
              time: 1,
              anchor: { x: 0.5, y: 0.5 },
              scale: { x: 2, y: 2 },
              easeTypeX: 14,
              easeTypeY: 14,
            },
          ],
        },
      ],
    }),
  );
  const runtime = new NoiseAreaRuntime(chart.blockAreaList[0], new TempoMap(chart.BPMList), 1);
  assert.deepEqual(runtime.sample(0.5).points[0], { x: -405, y: -90 });
});

test("maps all official easeTypes 0..14 accurately including Quint InOut split and Zero/One steps", () => {
  const expectedSimpleRpe = [1, 5, 4, 7, 9, 8, 12, 11, 10, 13, 15, 14];
  for (let easeType = 0; easeType <= 14; easeType += 1) {
    const officialArea = {
      bottomLeftPercentage: { x: 0.4, y: 0.4 },
      topRightPercentage: { x: 0.6, y: 0.6 },
      appearTime: 0,
      enableTime: 0,
      disableTime: 5,
      disappearTime: 5,
      moveEvents: [
        { time: 1, endPosition: { x: 0.2, y: 0.5 }, easeTypeX: easeType, easeTypeY: 0 },
        { time: 3, endPosition: { x: 0.8, y: 0.5 }, easeTypeX: 0, easeTypeY: 0 },
      ],
      rotateEvents: [
        { time: 1, anchor: { x: 0.25, y: 0.25 }, rotation: 0, easeType },
        { time: 3, anchor: { x: 0.75, y: 0.75 }, rotation: 90, easeType: 0 },
      ],
      scaleEvents: [
        {
          time: 1,
          anchor: { x: 0.3, y: 0.7 },
          scale: { x: 1, y: 1 },
          easeTypeX: easeType,
          easeTypeY: easeType,
        },
        {
          time: 3,
          anchor: { x: 0.6, y: 0.4 },
          scale: { x: 2, y: 1.5 },
          easeTypeX: 0,
          easeTypeY: 0,
        },
      ],
    };
    const { chart, warnings } = parseOfficialChart(
      makeOfficialDoc({ blockAreaList: [officialArea] }),
    );
    assert.deepEqual(warnings, [], `easeType=${easeType} should produce no warnings`);
    const area = chart.blockAreaList[0];

    if (easeType <= 11) {
      // Index 0 is the [0, 1] prelude; index 1 is the [1, 3] transition segment.
      assert.equal(area.moveXEvents[1].easingType, expectedSimpleRpe[easeType]);
      assert.equal(area.rotateEvents[1].easingType, expectedSimpleRpe[easeType]);
      assert.equal(area.scaleXEvents[1].easingType, expectedSimpleRpe[easeType]);
    } else if (easeType === 12) {
      // Quint InOut splits into exact Quint In (15) + Quint Out (14).
      assert.deepEqual(
        area.moveXEvents.slice(1).map((ev) => ev.easingType),
        [15, 14],
      );
      assert.deepEqual(
        area.rotateEvents.slice(1).map((ev) => ev.easingType),
        [15, 14],
      );
    }

    const tempo = new TempoMap(chart.BPMList);
    const runtime = new NoiseAreaRuntime(area, tempo, 1.5);
    for (const t of [0.5, 1.0, 1.25, 1.5, 2.0, 2.5, 2.95, 3.0, 4.0]) {
      const actualWorld = rpePointsToWorld(runtime.sample(t).points, 1);
      const expectedWorld = referenceOfficialCorners(officialArea, t, 1);
      assertQuadsClose(actualWorld, expectedWorld, 0.015, `easeType=${easeType} t=${t}`);
    }
  }
});

test("handles chained Zero (13) and One (14) step transitions with distinct anchors without compaction loss", () => {
  const officialArea = {
    bottomLeftPercentage: { x: 0.4, y: 0.4 },
    topRightPercentage: { x: 0.6, y: 0.6 },
    appearTime: 0,
    enableTime: 0,
    disableTime: 6,
    disappearTime: 6,
    rotateEvents: [
      { time: 0, anchor: { x: 0.2, y: 0.5 }, rotation: 0, easeType: 13 },
      { time: 2, anchor: { x: 0.8, y: 0.5 }, rotation: 90, easeType: 14 },
      { time: 4, anchor: { x: 0.5, y: 0.8 }, rotation: 180, easeType: 13 },
      { time: 5, anchor: { x: 0.5, y: 0.5 }, rotation: 270, easeType: 0 },
    ],
    scaleEvents: [
      { time: 0, anchor: { x: 0.2, y: 0.2 }, scale: { x: 1, y: 1 }, easeTypeX: 13, easeTypeY: 14 },
      {
        time: 2,
        anchor: { x: 0.8, y: 0.8 },
        scale: { x: 2, y: 0.5 },
        easeTypeX: 13,
        easeTypeY: 13,
      },
      {
        time: 4,
        anchor: { x: 0.5, y: 0.5 },
        scale: { x: 1.5, y: 2.0 },
        easeTypeX: 0,
        easeTypeY: 0,
      },
    ],
  };

  const { chart, warnings } = parseOfficialChart(
    makeOfficialDoc({ blockAreaList: [officialArea] }),
  );
  assert.deepEqual(warnings, []);
  const tempo = new TempoMap(chart.BPMList);
  const runtime = new NoiseAreaRuntime(chart.blockAreaList[0], tempo, 1.5);

  for (const t of [0.0, 1.0, 1.99, 2.0, 3.0, 3.99, 4.0, 4.5, 5.0, 5.5]) {
    const actualWorld = rpePointsToWorld(runtime.sample(t).points, 1);
    const expectedWorld = referenceOfficialCorners(officialArea, t, 1);
    assertQuadsClose(actualWorld, expectedWorld, 0.01, `chained steps t=${t}`);
  }
});

test("handles single-keyframe tracks, zero-crossing Quint InOut scale warning, and export compatibility", () => {
  const doc = makeOfficialDoc({
    blockAreaList: [
      {
        bottomLeftPercentage: { x: 0.2, y: 0.3 },
        topRightPercentage: { x: 0.8, y: 0.7 },
        appearTime: 0,
        enableTime: 0,
        disableTime: 2,
        disappearTime: 3,
        rotateEvents: [{ time: 1, anchor: { x: 0.5, y: 0.5 }, rotation: 90, easeType: 0 }],
        scaleEvents: [
          {
            time: 0,
            anchor: { x: 0.5, y: 0.5 },
            scale: { x: -1, y: 1 },
            easeTypeX: 12,
            easeTypeY: 12,
          },
          {
            time: 2,
            anchor: { x: 0.5, y: 0.5 },
            scale: { x: 1, y: 2 },
            easeTypeX: 0,
            easeTypeY: 0,
          },
        ],
      },
    ],
  });

  const { chart, warnings } = parseOfficialChart(doc);
  assert.ok(warnings.some((w) => w.includes("zero-crossing Quint InOut")));
  const area = chart.blockAreaList[0];
  assert.equal(area.rotateEvents.length, 2);
  assert.equal(area.rotateEvents[0].start, 0);
  assert.equal(area.rotateEvents[1].start, -90);
  assert.equal(area.scaleXEvents[0].easingType, 13);
  assert.deepEqual(
    area.scaleYEvents.map((ev) => ev.easingType),
    [15, 14],
  );

  // Full lifecycle: identity normalization -> RPE export projection -> official export warning.
  normalizeChartObjectIds(chart);
  const exportedRpe = projectChartForExport(chart, "official-v4.pez");
  assert.equal(exportedRpe.blockAreaList?.length, 1);
  assert.equal(Object.hasOwn(exportedRpe.blockAreaList[0], "id"), false);
  assert.equal(Object.hasOwn(exportedRpe.blockAreaList[0].rotateEvents[0], "id"), false);

  const exportedOfficial = serializeOfficialChart(chart);
  assert.ok(
    exportedOfficial.warnings.includes(
      "Noise areas (blockAreaList) are not exported to the official format.",
    ),
  );
});
