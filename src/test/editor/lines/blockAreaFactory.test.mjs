/** Unit tests for native noise-area factories, cloning, repeating, and interval normalization. */
import assert from "node:assert/strict";
import test from "node:test";
import { BLOCK_AREA_EVENT_TRACKS } from "../../../core/global/chart/noise/blockArea.ts";
import {
  DEFAULT_NOISE_PREVIEW_COLOR_HEX,
  DEFAULT_NOISE_READY_FLASH,
  DEFAULT_NOISE_SIZE,
  createDefaultBlockArea,
  duplicateBlockArea,
  normalizeBlockAreaIntervals,
  repeatActiveIntervals,
} from "../../../core/global/chart/noise/blockAreaFactory.ts";
import { NoiseAreaRuntime } from "../../../core/global/chart/noise/noiseRuntime.ts";
import { isChartObjectId } from "../../../core/global/chart/identity.ts";
import { TempoMap } from "../../../core/global/chart/timing/tempo.ts";

const tempo = new TempoMap([{ startTime: [0, 0, 1], bpm: 120 }]);

test("exported constants match contract defaults", () => {
  assert.equal(DEFAULT_NOISE_SIZE, 300);
  assert.equal(DEFAULT_NOISE_PREVIEW_COLOR_HEX, "#FF5454");
  assert.equal(DEFAULT_NOISE_READY_FLASH, 0.5);
});

test("createDefaultBlockArea builds origin-centred 300x300 area sampling ±150 corners", () => {
  const area = createDefaultBlockArea();

  assert.ok(isChartObjectId(area.id));
  assert.equal(area.Name, "");
  assert.equal("color" in area, false);
  assert.deepEqual(area.bottomLeft, { x: -150, y: -150 });
  assert.deepEqual(area.topRight, { x: 150, y: 150 });
  assert.deepEqual(area.appearTime, [0, 0, 1]);
  assert.deepEqual(area.disappearTime, [1_000_000, 0, 1]);
  assert.deepEqual(area.activeIntervals, []);
  assert.equal(area.isInvert, false);

  const ids = new Set([area.id]);
  const expectedValues = {
    moveXEvents: 0,
    moveYEvents: 0,
    rotateEvents: 0,
    scaleXEvents: 1,
    scaleYEvents: 1,
  };
  for (const trackName of BLOCK_AREA_EVENT_TRACKS) {
    assert.equal(area[trackName].length, 1);
    const ev = area[trackName][0];
    assert.ok(isChartObjectId(ev.id));
    assert.equal(ids.has(ev.id), false);
    ids.add(ev.id);
    assert.deepEqual(ev.startTime, [0, 0, 1]);
    assert.deepEqual(ev.endTime, [1, 0, 1]);
    assert.equal(ev.start, expectedValues[trackName]);
    assert.equal(ev.end, expectedValues[trackName]);
    assert.equal(ev.easingType, 1);
    assert.equal(ev.easingLeft, 0);
    assert.equal(ev.easingRight, 1);
    assert.equal(ev.bezier, 0);
    assert.deepEqual(ev.bezierPoints, [0, 0, 1, 1]);
    assert.equal(ev.linkgroup, 0);
  }

  // Beat arrays must not be shared across events or area boundaries.
  area.appearTime[0] = 99;
  assert.deepEqual(area.moveXEvents[0].startTime, [0, 0, 1]);
  area.moveXEvents[0].startTime[0] = 42;
  assert.deepEqual(area.moveYEvents[0].startTime, [0, 0, 1]);

  // Verify NoiseAreaRuntime samples the exact ±150 corners on a fresh default area.
  const sampled = new NoiseAreaRuntime(createDefaultBlockArea(), tempo).sample(0);
  assert.equal(sampled.state, "disabled");
  assert.equal(sampled.invert, false);
  assert.deepEqual(sampled.points, [
    { x: -150, y: -150 },
    { x: 150, y: -150 },
    { x: 150, y: 150 },
    { x: -150, y: 150 },
  ]);
});

test("createDefaultBlockArea applies custom size, centre, colour, invert, timing, and intervals", () => {
  const inputColor = [255, 84, 84];
  const inputInterval = {
    startTime: [2, 0, 1],
    endTime: [3, 1, 2],
    readyFlash: 0.75,
    meta: { note: "keep" },
  };
  const area = createDefaultBlockArea({
    name: "Hero Noise",
    width: 200,
    height: 100,
    centerX: 40,
    centerY: -25,
    color: inputColor,
    isInvert: true,
    appearTime: [2, 0, 1],
    disappearTime: [2, 1, 2],
    activeIntervals: [inputInterval],
  });

  assert.equal(area.Name, "Hero Noise");
  assert.deepEqual(area.bottomLeft, { x: -100, y: -50 });
  assert.deepEqual(area.topRight, { x: 100, y: 50 });
  assert.equal(area.moveXEvents[0].start, 40);
  assert.equal(area.moveYEvents[0].start, -25);
  assert.equal(area.isInvert, true);
  assert.deepEqual(area.color, [255, 84, 84]);
  assert.deepEqual(area.appearTime, [2, 0, 1]);
  assert.deepEqual(area.disappearTime, [2, 1, 2]);
  assert.deepEqual(area.moveXEvents[0].endTime, [2, 1, 2]);

  // Mutating input objects must not affect the created area.
  inputColor[0] = 0;
  inputInterval.startTime[0] = 99;
  inputInterval.meta.note = "changed";
  assert.deepEqual(area.color, [255, 84, 84]);
  assert.deepEqual(area.activeIntervals[0].startTime, [2, 0, 1]);
  assert.deepEqual(area.activeIntervals[0].meta, { note: "keep" });

  // Custom bottomLeft/topRight override width/height and drive default centre.
  const rect = createDefaultBlockArea({
    bottomLeft: { x: 100, y: 50 },
    topRight: { x: 300, y: 250 },
    appearTime: -3,
    disappearTime: -1,
  });
  assert.deepEqual(rect.bottomLeft, { x: 100, y: 50 });
  assert.deepEqual(rect.topRight, { x: 300, y: 250 });
  assert.equal(rect.moveXEvents[0].start, 200);
  assert.equal(rect.moveYEvents[0].start, 150);
  assert.deepEqual(rect.appearTime, [0, 0, 1]);
  assert.deepEqual(rect.disappearTime, [0, 0, 1]);
  assert.deepEqual(rect.moveXEvents[0].endTime, [0, 0, 1]);
});

test("duplicateBlockArea deep-clones all fields and reassigns area and event IDs", () => {
  const source = createDefaultBlockArea({
    name: "Source",
    color: { r: 10, g: 20, b: 30 },
    isInvert: true,
    activeIntervals: [
      { startTime: [1, 0, 1], endTime: [2, 0, 1], readyFlash: 0.4, customTag: "alpha" },
    ],
  });
  source.unknownTop = { nested: [1, 2, 3] };
  source.moveXEvents[0].anchor = { x: 12, y: -8 };
  source.moveXEvents[0].transformStart = 5;
  source.moveXEvents[0].transformEnd = 15;
  source.moveXEvents[0].transformStep = true;
  source.moveXEvents[0].extraEventField = { keep: true };

  const copy = duplicateBlockArea(source);
  assert.notEqual(copy.id, source.id);
  assert.ok(isChartObjectId(copy.id));
  assert.equal(copy.Name, "Source");
  assert.equal(copy.isInvert, true);
  assert.deepEqual(copy.color, { r: 10, g: 20, b: 30 });
  assert.deepEqual(copy.unknownTop, { nested: [1, 2, 3] });
  assert.deepEqual(copy.activeIntervals, source.activeIntervals);

  for (const trackName of BLOCK_AREA_EVENT_TRACKS) {
    assert.equal(copy[trackName].length, source[trackName].length);
    assert.notEqual(copy[trackName][0].id, source[trackName][0].id);
    assert.ok(isChartObjectId(copy[trackName][0].id));
  }
  assert.deepEqual(copy.moveXEvents[0].anchor, { x: 12, y: -8 });
  assert.equal(copy.moveXEvents[0].transformStart, 5);
  assert.equal(copy.moveXEvents[0].transformEnd, 15);
  assert.equal(copy.moveXEvents[0].transformStep, true);
  assert.deepEqual(copy.moveXEvents[0].extraEventField, { keep: true });

  // Mutating the clone must never touch the source.
  copy.bottomLeft.x = 999;
  copy.color.r = 255;
  copy.unknownTop.nested.push(4);
  copy.activeIntervals[0].startTime[0] = 77;
  copy.moveXEvents[0].anchor.x = 88;
  assert.equal(source.bottomLeft.x, -150);
  assert.equal(source.color.r, 10);
  assert.deepEqual(source.unknownTop.nested, [1, 2, 3]);
  assert.deepEqual(source.activeIntervals[0].startTime, [1, 0, 1]);
  assert.deepEqual(source.moveXEvents[0].anchor, { x: 12, y: -8 });

  // Explicit ID override is honoured.
  const explicitId = createDefaultBlockArea().id;
  const copyWithId = duplicateBlockArea(source, explicitId);
  assert.equal(copyWithId.id, explicitId);
});

test("repeatActiveIntervals shifts exact rational beats and preserves metadata", () => {
  const base = {
    startTime: [1, 1, 3],
    endTime: [2, 1, 6],
    readyFlash: 0.25,
    extra: { label: "pulse" },
  };

  // Whole-beat step with includeBase: true (default)
  const whole = repeatActiveIntervals(base, 3, 2);
  assert.deepEqual(
    whole.map((item) => [item.startTime, item.endTime]),
    [
      [
        [1, 1, 3],
        [2, 1, 6],
      ],
      [
        [3, 1, 3],
        [4, 1, 6],
      ],
      [
        [5, 1, 3],
        [6, 1, 6],
      ],
    ],
  );
  // Deep copy keeps readyFlash and extra fields isolated.
  whole[0].extra.label = "edited";
  assert.equal(base.extra.label, "pulse");
  assert.equal(whole[1].extra.label, "pulse");
  assert.equal(whole[2].readyFlash, 0.25);

  // Fractional step with includeBase: false (offsets 1..count)
  const fractional = repeatActiveIntervals(base, 3, [0, 1, 3], { includeBase: false });
  assert.deepEqual(
    fractional.map((item) => [item.startTime, item.endTime]),
    [
      [
        [1, 2, 3],
        [2, 1, 2],
      ],
      [
        [2, 0, 1],
        [2, 5, 6],
      ],
      [
        [2, 1, 3],
        [3, 1, 6],
      ],
    ],
  );

  // maxEndBeat clamps overlapping tail and skips later intervals.
  const bounded = repeatActiveIntervals(
    { startTime: [0, 0, 1], endTime: [2, 0, 1] },
    5,
    [1, 1, 2],
    { maxEndBeat: [4, 0, 1] },
  );
  assert.deepEqual(
    bounded.map((item) => [item.startTime, item.endTime]),
    [
      [
        [0, 0, 1],
        [2, 0, 1],
      ],
      [
        [1, 1, 2],
        [3, 1, 2],
      ],
      [
        [3, 0, 1],
        [4, 0, 1],
      ],
    ],
  );

  // Negative step drops intervals falling below beat 0.
  const backward = repeatActiveIntervals({ startTime: [3, 0, 1], endTime: [4, 0, 1] }, 4, -2);
  assert.deepEqual(
    backward.map((item) => [item.startTime, item.endTime]),
    [
      [
        [3, 0, 1],
        [4, 0, 1],
      ],
      [
        [1, 0, 1],
        [2, 0, 1],
      ],
    ],
  );

  // Overlapping / duplicate intervals (e.g. step 0) are preserved verbatim.
  const overlapping = repeatActiveIntervals({ startTime: [1, 0, 1], endTime: [3, 0, 1] }, 3, 0);
  assert.equal(overlapping.length, 3);

  // Count 0 returns empty array; invalid arguments throw.
  assert.deepEqual(repeatActiveIntervals(base, 0, 1), []);
  assert.throws(() => repeatActiveIntervals(base, -1, 1));
  assert.throws(() => repeatActiveIntervals(base, 1.5, 1));
  assert.throws(() => repeatActiveIntervals(base, 10_001, 1));
  assert.throws(() => repeatActiveIntervals({ startTime: [3, 0, 1], endTime: [2, 0, 1] }, 2, 1));
});

test("normalizeBlockAreaIntervals filters invalid entries, keeps duplicates by default, and supports dedup/merge", () => {
  const raw = [
    null,
    { startTime: "bad", endTime: [2, 0, 1] },
    { startTime: [-1, 0, 1], endTime: [2, 0, 1] },
    { startTime: [4, 0, 1], endTime: [2, 0, 1] },
    { startTime: [3, 0, 1], endTime: [3, 0, 1], tag: "empty" },
    { startTime: [2, 2, 4], endTime: [4, 0, 1], readyFlash: 0.2, extra: { id: "first" } },
    { startTime: [2, 1, 2], endTime: [4, 0, 1], readyFlash: 0.8, extra: { id: "dup" } },
    { startTime: [1, 0, 1], endTime: [3, 0, 1], readyFlash: -0.5, extra: { id: "neg-rf" } },
    { startTime: [1, 0, 1], endTime: [2, 0, 1], readyFlash: Number.NaN, extra: { id: "nan-rf" } },
    { startTime: [4, 0, 1], endTime: [5, 0, 1], readyFlash: false, extra: { id: "touching" } },
  ];

  // Default: drop invalid/negative/inverted/empty, sort, retain duplicates & overlaps.
  const defaults = normalizeBlockAreaIntervals(raw);
  assert.equal(defaults.length, 5);
  assert.deepEqual(
    defaults.map((item) => [item.startTime, item.endTime]),
    [
      [
        [1, 0, 1],
        [2, 0, 1],
      ],
      [
        [1, 0, 1],
        [3, 0, 1],
      ],
      [
        [2, 1, 2],
        [4, 0, 1],
      ],
      [
        [2, 1, 2],
        [4, 0, 1],
      ],
      [
        [4, 0, 1],
        [5, 0, 1],
      ],
    ],
  );
  assert.equal("readyFlash" in defaults[0], false);
  assert.equal("readyFlash" in defaults[1], false);
  assert.equal(defaults[2].readyFlash, 0.2);
  assert.equal(defaults[3].readyFlash, 0.8);
  assert.equal(defaults[4].readyFlash, false);

  // Immutability check against input objects.
  defaults[2].extra.id = "mutated";
  assert.equal(raw[5].extra.id, "first");

  // allowEmpty keeps zero-length intervals; sort: false retains original order.
  const withEmpty = normalizeBlockAreaIntervals(raw, { allowEmpty: true, sort: false });
  assert.equal(withEmpty.length, 6);
  assert.equal(withEmpty[0].tag, "empty");

  // deduplicate removes exact (startTime, endTime) duplicates while keeping first.
  const deduped = normalizeBlockAreaIntervals(raw, { deduplicate: true });
  assert.equal(deduped.length, 4);
  assert.equal(deduped[2].extra.id, "first");
  assert.equal(deduped[2].readyFlash, 0.2);

  // mergeOverlaps merges strictly overlapping spans and takes max readyFlash for equal startTime.
  const merged = normalizeBlockAreaIntervals(raw, { mergeOverlaps: true });
  assert.deepEqual(
    merged.map((item) => [item.startTime, item.endTime]),
    [
      [
        [1, 0, 1],
        [4, 0, 1],
      ],
      [
        [4, 0, 1],
        [5, 0, 1],
      ],
    ],
  );
  assert.equal(merged[1].readyFlash, false);

  const sameStartMaxFlash = normalizeBlockAreaIntervals(
    [
      { startTime: [1, 0, 1], endTime: [2, 0, 1], readyFlash: 0.3, keep: "a" },
      { startTime: [1, 0, 1], endTime: [3, 0, 1], readyFlash: 0.9, keep: "b" },
    ],
    { mergeOverlaps: true },
  );
  assert.equal(sameStartMaxFlash.length, 1);
  assert.deepEqual(sameStartMaxFlash[0].endTime, [3, 0, 1]);
  assert.equal(sameStartMaxFlash[0].readyFlash, 0.9);
  assert.equal(sameStartMaxFlash[0].keep, "a");
});
