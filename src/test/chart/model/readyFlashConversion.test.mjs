/**
 * Verifies ready-flash resolution, beat/second conversions, runtime sampling,
 * track merging/clipping, display formatting, and interval edit normalization.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createChart } from "../../../core/global/chart/chart.ts";
import { isChartObjectId } from "../../../core/global/chart/identity.ts";
import {
  isBlockAreaInverted,
  isUnitSizeNoiseArea,
} from "../../../core/global/chart/noise/blockArea.ts";
import {
  DEFAULT_NOISE_PREVIEW_COLOR_HEX,
  DEFAULT_NOISE_READY_FLASH,
  DEFAULT_NOISE_SIZE,
  createDefaultBlockArea,
} from "../../../core/global/chart/noise/blockAreaFactory.ts";
import {
  defaultNoiseTrackValue,
  formatNoiseAreaLabel,
  mergeBlockAreaTrackEvents,
  noiseAreaSwatchHex,
} from "../../../core/global/chart/noise/blockAreaTracks.ts";
import { NoiseAreaRuntime } from "../../../core/global/chart/noise/noiseRuntime.ts";
import {
  BEAT_DURATION_PARTS_RULES,
  READY_FLASH_BEAT_PRECISION,
  formatReadyFlashBeat,
  normalizeReadyFlashSeconds,
  parseReadyFlashBeatInput,
  readyFlashBeatToSeconds,
  readyFlashSecondsToBeat,
  resolveReadyFlashSeconds,
} from "../../../core/global/chart/noise/readyFlash.ts";
import { TempoMap } from "../../../core/global/chart/timing/tempo.ts";
import {
  addActiveInterval,
  duplicateActiveInterval,
  repeatActiveInterval,
  updateActiveInterval,
} from "../../../core/edit/noise/blockAreaIntervalEdits.ts";
import { EditorSession } from "../../../core/edit/session/session.ts";

/** Build a track event tuple with optional easing overrides. */
function makeTrackEvent(startTime, endTime, start, end, extra = {}) {
  return {
    id: `evt-${extra.tag ?? `${startTime.join("_")}-${endTime.join("_")}`}`,
    startTime,
    endTime,
    start,
    end,
    easingType: 1,
    easingLeft: 0,
    easingRight: 1,
    bezier: 0,
    bezierPoints: [0, 0, 1, 1],
    linkgroup: 0,
    ...extra,
  };
}

test("resolveReadyFlashSeconds resolves defaults and keeps sub-millisecond positives verbatim", () => {
  assert.equal(resolveReadyFlashSeconds(undefined), DEFAULT_NOISE_READY_FLASH);
  assert.equal(resolveReadyFlashSeconds(true), DEFAULT_NOISE_READY_FLASH);
  assert.equal(resolveReadyFlashSeconds(false), 0);
  assert.equal(resolveReadyFlashSeconds(0), 0);
  assert.equal(resolveReadyFlashSeconds(-1), 0);
  assert.equal(resolveReadyFlashSeconds(Number.NaN), 0);
  assert.equal(resolveReadyFlashSeconds(Number.POSITIVE_INFINITY), 0);
  assert.equal(resolveReadyFlashSeconds(Number.NEGATIVE_INFINITY), 0);
  assert.equal(resolveReadyFlashSeconds(null), 0);
  assert.equal(resolveReadyFlashSeconds("0.5"), 0);
  assert.equal(resolveReadyFlashSeconds(0.00046875), 0.00046875);
  assert.equal(resolveReadyFlashSeconds(1e-7), 1e-7);
});

test("normalizeReadyFlashSeconds rounds to microseconds, strips -0, preserves tiny positives, and rejects invalid inputs", () => {
  assert.equal(Object.is(normalizeReadyFlashSeconds(0), 0), true);
  assert.equal(Object.is(normalizeReadyFlashSeconds(-0), 0), true);
  assert.equal(normalizeReadyFlashSeconds(0.00046875), 0.000469);
  assert.equal(normalizeReadyFlashSeconds(0.1234564), 0.123456);
  assert.equal(normalizeReadyFlashSeconds(1e-7), 1e-7);
  assert.equal(normalizeReadyFlashSeconds(4e-7), 4e-7);
  assert.throws(() => normalizeReadyFlashSeconds(-0.0001));
  assert.throws(() => normalizeReadyFlashSeconds(Number.NaN));
  assert.throws(() => normalizeReadyFlashSeconds(Number.POSITIVE_INFINITY));
  assert.throws(() => normalizeReadyFlashSeconds(Number.NEGATIVE_INFINITY));
});

test("readyFlashSecondsToBeat and readyFlashBeatToSeconds round-trip across constant, triplet, high-BPM, and piecewise BPM maps", () => {
  assert.equal(READY_FLASH_BEAT_PRECISION, 128);

  // Constant 120 BPM: 0.5s === 1 beat exact.
  const tempo120 = new TempoMap([{ bpm: 120, startTime: [0, 0, 1] }]);
  const conv120 = readyFlashSecondsToBeat(tempo120, [4, 0, 1], 0.5);
  assert.deepEqual(conv120, {
    enabled: true,
    seconds: 0.5,
    rawBeats: 1,
    beat: [1, 0, 1],
    approximate: false,
    clipsBeforeChartStart: false,
  });
  assert.equal(readyFlashBeatToSeconds(tempo120, [4, 0, 1], conv120.beat), 0.5);
  assert.equal(readyFlashBeatToSeconds(tempo120, [4, 0, 1], [0, 0, 1]), 0);

  // Disabled value returns empty beat without clipping.
  const disabled = readyFlashSecondsToBeat(tempo120, [4, 0, 1], false);
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.seconds, 0);
  assert.deepEqual(disabled.beat, [0, 0, 1]);
  assert.equal(disabled.approximate, false);
  assert.equal(disabled.clipsBeforeChartStart, false);

  // 140 BPM: 0.5s is exactly 7/6 === 1:1/6 (exact triplet recognition).
  const tempo140 = new TempoMap([{ bpm: 140, startTime: [0, 0, 1] }]);
  const conv140 = readyFlashSecondsToBeat(tempo140, [4, 0, 1], 0.5);
  assert.deepEqual(conv140.beat, [1, 1, 6]);
  assert.equal(conv140.approximate, false);
  assert.equal(conv140.clipsBeforeChartStart, false);
  assert.equal(readyFlashBeatToSeconds(tempo140, [4, 0, 1], [1, 1, 6]), 0.5);

  // Piecewise-linear multi-segment BPM map crossing two tempo changes.
  const variableTempo = new TempoMap([
    { bpm: 120, startTime: [0, 0, 1] }, // 0.5s / beat
    { bpm: 240, startTime: [4, 0, 1] }, // 0.25s / beat
    { bpm: 60, startTime: [6, 0, 1] }, // 1.0s / beat
  ]);
  const leadBeat = [3, 1, 2]; // [7,0,1] -> [3,1,2] spans 60, 240, and 120 BPM segments.
  const variableSeconds = readyFlashBeatToSeconds(variableTempo, [7, 0, 1], leadBeat);
  assert.equal(variableSeconds, 1.75);
  const backToBeat = readyFlashSecondsToBeat(variableTempo, [7, 0, 1], variableSeconds);
  assert.deepEqual(backToBeat.beat, leadBeat);
  assert.equal(backToBeat.approximate, false);
  assert.equal(backToBeat.clipsBeforeChartStart, false);

  // Window starting before chart t=0s reports clipsBeforeChartStart and extrapolates linearly.
  const clipped = readyFlashSecondsToBeat(tempo120, [0, 1, 2], 0.5);
  assert.equal(clipped.clipsBeforeChartStart, true);
  assert.deepEqual(clipped.beat, [1, 0, 1]);
  assert.equal(clipped.approximate, false);
  assert.equal(readyFlashBeatToSeconds(tempo120, [0, 1, 2], clipped.beat), 0.5);

  // Extreme BPM: 1/128 beat at BPM=1000 is 0.000469s (not truncated to 0 by round3) and triggers ready state.
  const tempo1000 = new TempoMap([{ bpm: 1000, startTime: [0, 0, 1] }]);
  const tinySeconds = readyFlashBeatToSeconds(tempo1000, [4, 0, 1], [0, 1, 128]);
  assert.equal(tinySeconds, 0.000469);
  const tinyBack = readyFlashSecondsToBeat(tempo1000, [4, 0, 1], tinySeconds);
  assert.deepEqual(tinyBack.beat, [0, 1, 128]);
  assert.equal(tinyBack.approximate, false);

  const area = createDefaultBlockArea({
    appearTime: [0, 0, 1],
    disappearTime: [16, 0, 1],
    activeIntervals: [{ startTime: [4, 0, 1], endTime: [8, 0, 1], readyFlash: tinySeconds }],
  });
  const runtime = new NoiseAreaRuntime(area, tempo1000);
  const intervalStartSec = tempo1000.seconds([4, 0, 1]);
  const readySample = runtime.sample(intervalStartSec - 0.0002);
  assert.equal(readySample.state, "ready");
  assert.ok(readySample.activation > 0);
  const beforeReadySample = runtime.sample(intervalStartSec - 0.001);
  assert.equal(beforeReadySample.state, "disabled");

  // 128 BPM: 0.5s === 16/15 beats, which is off both the 1/128 grid and triplet denominators.
  const tempo128 = new TempoMap([{ bpm: 128, startTime: [0, 0, 1] }]);
  const approx = readyFlashSecondsToBeat(tempo128, [4, 0, 1], 0.5);
  assert.equal(approx.approximate, true);
  assert.equal(approx.clipsBeforeChartStart, false);
});

test("BEAT_DURATION_PARTS_RULES and parseReadyFlashBeatInput accept valid durations and reject negatives", () => {
  assert.deepEqual(BEAT_DURATION_PARTS_RULES.reduce(["0", "1", "2"]), [0, 1, 2]);
  assert.deepEqual(BEAT_DURATION_PARTS_RULES.reduce(["1.5", "0", "1"]), [1, 1, 2]);
  assert.deepEqual(BEAT_DURATION_PARTS_RULES.preserve(["1", "2", "4"]), [1, 2, 4]);
  assert.equal(BEAT_DURATION_PARTS_RULES.reduce(["-1", "0", "1"]), null);
  assert.equal(BEAT_DURATION_PARTS_RULES.reduce(["0", "-1", "2"]), null);
  assert.equal(BEAT_DURATION_PARTS_RULES.reduce(["0", "1", "-2"]), null);
  assert.equal(BEAT_DURATION_PARTS_RULES.reduce(["0", "1", "0"]), null);
  assert.equal(BEAT_DURATION_PARTS_RULES.preserve(["-1", "0", "1"]), null);
  assert.equal(BEAT_DURATION_PARTS_RULES.parseShorthand("-1:0/1"), null);
  assert.equal(BEAT_DURATION_PARTS_RULES.parseShorthand("0:-1/2"), null);

  assert.deepEqual(parseReadyFlashBeatInput("1/2"), [0, 1, 2]);
  assert.deepEqual(parseReadyFlashBeatInput("1/128"), [0, 1, 128]);
  assert.deepEqual(parseReadyFlashBeatInput("0.5"), [0, 1, 2]);
  assert.deepEqual(parseReadyFlashBeatInput("1"), [1, 0, 1]);
  assert.deepEqual(parseReadyFlashBeatInput("0:1/4"), [0, 1, 4]);
  assert.deepEqual(parseReadyFlashBeatInput("1:1/2"), [1, 1, 2]);
  assert.deepEqual(parseReadyFlashBeatInput("1,1,4"), [1, 1, 4]);

  for (const invalid of ["-1", "-0.5", "1/0", "", "   ", "abc", "1:-1/2"]) {
    assert.equal(parseReadyFlashBeatInput(invalid), null, `expected null for ${invalid}`);
  }

  assert.equal(formatReadyFlashBeat([0, 0, 1]), "0");
  assert.equal(formatReadyFlashBeat([2, 0, 1]), "2");
  assert.equal(formatReadyFlashBeat([0, 1, 4]), "1/4");
  assert.equal(formatReadyFlashBeat([1, 1, 6]), "1:1/6");
});

test("isUnitSizeNoiseArea, isBlockAreaInverted, and NoiseAreaRuntime handle legacy isSubtract read-only", () => {
  assert.equal(
    isUnitSizeNoiseArea({ bottomLeft: { x: -0.5, y: -0.5 }, topRight: { x: 0.5, y: 0.5 } }),
    true,
  );
  assert.equal(
    isUnitSizeNoiseArea({ bottomLeft: { x: -150, y: -150 }, topRight: { x: 150, y: 150 } }),
    false,
  );
  assert.equal(
    isUnitSizeNoiseArea({ bottomLeft: { x: Number.NaN, y: 0 }, topRight: { x: 0.5, y: 0.5 } }),
    false,
  );
  assert.equal(isUnitSizeNoiseArea(null), false);

  assert.equal(isBlockAreaInverted({ isInvert: true }), true);
  assert.equal(isBlockAreaInverted({ isInvert: false, isSubtract: true }), true);
  assert.equal(isBlockAreaInverted({ isInvert: false }), false);
  assert.equal(isBlockAreaInverted(undefined), false);

  const area = createDefaultBlockArea({
    appearTime: [0, 0, 1],
    disappearTime: [8, 0, 1],
    isInvert: false,
  });
  area.isSubtract = true;
  const tempo = new TempoMap([{ bpm: 120, startTime: [0, 0, 1] }]);
  const runtime = new NoiseAreaRuntime(area, tempo);
  assert.equal(runtime.sample(1).invert, true);
  assert.equal(runtime.sampleInto(1).invert, true);
  assert.equal(area.isInvert, false, "runtime must not rewrite isInvert");
  assert.equal(area.isSubtract, true, "runtime leaves legacy isSubtract untouched");
});

test("defaultNoiseTrackValue, mergeBlockAreaTrackEvents, formatNoiseAreaLabel, and noiseAreaSwatchHex", () => {
  const unitArea = createDefaultBlockArea({
    bottomLeft: { x: -0.5, y: -0.5 },
    topRight: { x: 0.5, y: 0.5 },
  });
  unitArea.scaleXEvents = [];
  unitArea.moveXEvents = [];
  assert.equal(defaultNoiseTrackValue(unitArea, "scaleXEvents", [0, 0, 1]), DEFAULT_NOISE_SIZE);
  assert.equal(defaultNoiseTrackValue(unitArea, "moveXEvents", [0, 0, 1]), 0);

  const nativeArea = createDefaultBlockArea({ width: 300, height: 300 });
  nativeArea.scaleXEvents = [];
  nativeArea.scaleYEvents = [makeTrackEvent([0, 0, 1], [2, 0, 1], 1, 2.5)];
  assert.equal(defaultNoiseTrackValue(nativeArea, "scaleXEvents", [0, 0, 1]), 1);
  assert.equal(defaultNoiseTrackValue(nativeArea, "scaleYEvents", [3, 0, 1]), 2.5);
  nativeArea.moveXEvents = [makeTrackEvent([0, 0, 1], [8, 0, 1], 0, 200)];
  assert.equal(defaultNoiseTrackValue(nativeArea, "moveXEvents", [4, 0, 1]), 100);

  // Append and replaceTrack modes.
  const baseEvent = makeTrackEvent([0, 0, 1], [4, 0, 1], 0, 100, {
    easingType: 2,
    easingLeft: 0.1,
    easingRight: 0.9,
    tag: "base",
  });
  const incomingEvent = makeTrackEvent([1, 0, 1], [3, 0, 1], 50, 80, { tag: "inc" });
  const appended = mergeBlockAreaTrackEvents([baseEvent], [incomingEvent], { mode: "append" });
  assert.equal(appended.length, 2);
  assert.deepEqual(appended[0].startTime, [0, 0, 1]);
  assert.deepEqual(appended[1].startTime, [1, 0, 1]);

  const replaced = mergeBlockAreaTrackEvents([baseEvent], [incomingEvent], {
    mode: "replaceTrack",
  });
  assert.equal(replaced.length, 1);
  assert.deepEqual(replaced[0].startTime, [1, 0, 1]);

  // replaceRange crossing both boundaries preserves easing subranges and reassigns right-half ID.
  const splitBoth = mergeBlockAreaTrackEvents([baseEvent], [incomingEvent], {
    mode: "replaceRange",
  });
  assert.equal(splitBoth.length, 3);
  const [left, middle, right] = splitBoth;
  assert.deepEqual(left.startTime, [0, 0, 1]);
  assert.deepEqual(left.endTime, [1, 0, 1]);
  assert.equal(left.easingLeft, 0.1);
  assert.ok(Math.abs(left.easingRight - 0.3) < 1e-12);
  assert.equal(left.id, baseEvent.id);
  assert.deepEqual(middle.startTime, [1, 0, 1]);
  assert.deepEqual(middle.endTime, [3, 0, 1]);
  assert.deepEqual(right.startTime, [3, 0, 1]);
  assert.deepEqual(right.endTime, [4, 0, 1]);
  assert.ok(Math.abs(right.easingLeft - 0.7) < 1e-12);
  assert.equal(right.easingRight, 0.9);
  assert.notEqual(right.id, baseEvent.id);
  assert.ok(isChartObjectId(right.id));

  // Crossing only the left boundary and only the right boundary.
  const crossLeft = mergeBlockAreaTrackEvents(
    [makeTrackEvent([0, 0, 1], [2, 1, 3], 0, 100, { tag: "l" })],
    [makeTrackEvent([1, 1, 3], [4, 0, 1], 10, 20, { tag: "in-l" })],
    { mode: "replaceRange" },
  );
  assert.equal(crossLeft.length, 2);
  assert.deepEqual(crossLeft[0].endTime, [1, 1, 3]);
  assert.deepEqual(crossLeft[1].startTime, [1, 1, 3]);

  const crossRight = mergeBlockAreaTrackEvents(
    [makeTrackEvent([2, 0, 1], [5, 0, 1], 0, 100, { tag: "r" })],
    [makeTrackEvent([1, 0, 1], [3, 2, 3], 10, 20, { tag: "in-r" })],
    { mode: "replaceRange" },
  );
  assert.equal(crossRight.length, 2);
  assert.deepEqual(crossRight[0].endTime, [3, 2, 3]);
  assert.deepEqual(crossRight[1].startTime, [3, 2, 3]);

  // 0-based labels prevent mixed "#0 噪域 1" and omit duplicate "#0" when includeIndex is false.
  assert.equal(formatNoiseAreaLabel({ Name: "" }, 0, { fallbackName: "噪域" }), "#0 噪域");
  assert.equal(
    formatNoiseAreaLabel({ Name: "" }, 0, { fallbackName: "噪域", includeIndex: false }),
    "噪域",
  );
  assert.equal(formatNoiseAreaLabel({ Name: "Intro" }, 0), "#0 Intro");
  assert.equal(formatNoiseAreaLabel({ Name: "Intro" }, 0, { includeIndex: false }), "Intro");
  assert.equal(formatNoiseAreaLabel(undefined, 2), "#2");

  // Swatch formatting always returns uppercase #RRGGBB.
  assert.equal(noiseAreaSwatchHex("#ab12cd"), "#AB12CD");
  assert.equal(noiseAreaSwatchHex({ r: 16, g: 32, b: 255 }), "#1020FF");
  assert.equal(noiseAreaSwatchHex(undefined), DEFAULT_NOISE_PREVIEW_COLOR_HEX);
  assert.equal(noiseAreaSwatchHex("bad-color", "#00ffaa"), "#00FFAA");
});

test("blockAreaIntervalEdits normalizes numeric readyFlash across add, duplicate, repeat, and update", () => {
  const chart = createChart();
  chart.blockAreaList = [
    createDefaultBlockArea({ appearTime: [0, 0, 1], disappearTime: [32, 0, 1] }),
  ];
  const session = new EditorSession(chart);

  const added = addActiveInterval(session, 0, {
    startTime: [0, 0, 1],
    endTime: [2, 0, 1],
    readyFlash: 0.1234567,
  });
  assert.equal(added.ok, true);
  assert.equal(added.area.activeIntervals[0].readyFlash, 0.123457);

  const addedTiny = addActiveInterval(session, 0, {
    startTime: [2, 0, 1],
    endTime: [4, 0, 1],
    readyFlash: 1e-7,
  });
  assert.equal(addedTiny.ok, true);
  assert.equal(addedTiny.area.activeIntervals[1].readyFlash, 1e-7);

  const addedNegZero = addActiveInterval(session, 0, {
    startTime: [4, 0, 1],
    endTime: [6, 0, 1],
    readyFlash: -0,
  });
  assert.equal(addedNegZero.ok, true);
  assert.equal(Object.is(addedNegZero.area.activeIntervals[2].readyFlash, 0), true);

  // Simulate an external unnormalized numeric readyFlash on disk before duplicating.
  session.chart.blockAreaList[0].activeIntervals[0].readyFlash = 0.00046875;
  const dup = duplicateActiveInterval(session, 0, 0);
  assert.equal(dup.ok, true);
  assert.equal(dup.area.activeIntervals[1].readyFlash, 0.000469);

  const repeated = repeatActiveInterval(session, 0, {
    base: { startTime: [8, 0, 1], endTime: [9, 0, 1], readyFlash: 0.9876546 },
    count: 2,
    stepBeats: 2,
  });
  assert.equal(repeated.ok, true);
  assert.equal(repeated.area.activeIntervals.at(-2).readyFlash, 0.987655);
  assert.equal(repeated.area.activeIntervals.at(-1).readyFlash, 0.987655);

  const updated = updateActiveInterval(session, 0, 0, { readyFlash: 0.00046875 });
  assert.equal(updated.ok, true);
  assert.equal(updated.area.activeIntervals[0].readyFlash, 0.000469);
});
