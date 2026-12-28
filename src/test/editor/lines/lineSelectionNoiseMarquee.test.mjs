/**
 * Noise-area marquee selection and multi-line input mode synchronization tests.
 *
 * Covers the dual-channel `createListMarqueeController` (`data-line-index` and
 * `data-noise-index` kept strictly isolated), blank-start and cross-kind drags,
 * Ctrl/Shift noise toggle and empty clear, 31-area edge auto-scroll (`#0-30`),
 * and `planMultiLineInputNoiseUpdate` / `nextMultiLineNoiseAfterMarquee` rules.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createListMarqueeController } from "../../../frontend/screens/editor/lineSelection/useListMarquee.ts";
import {
  nextMultiLineNoiseAfterMarquee,
  planMultiLineInputNoiseUpdate,
} from "../../../frontend/screens/editor/inspector/multiLine/multiLineNoiseSelection.ts";
import { parseLineSelectionInput } from "../../../core/edit/state/lineSelectionInput.ts";

/** Build one deterministic pointer-down event. */
function pointerStart(overrides = {}) {
  return {
    button: 0,
    clientX: 10,
    clientY: 165,
    pointerId: 1,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    prevented: 0,
    preventDefault() {
      this.prevented += 1;
    },
    ...overrides,
  };
}

/** Install deterministic RAF, timer, and window listeners for one marquee test. */
function withMarqueeEnvironment(run) {
  const previousWindow = globalThis.window;
  const previousRequest = globalThis.requestAnimationFrame;
  const previousCancel = globalThis.cancelAnimationFrame;
  let nextFrame = 1;
  let nextTimer = 1;
  const frames = new Map();
  const timers = new Map();
  const listeners = new Map();
  globalThis.window = {
    addEventListener(type, listener) {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    setTimeout(callback, delay) {
      const id = nextTimer++;
      timers.set(id, { callback, delay });
      return id;
    },
  };
  globalThis.requestAnimationFrame = (callback) => {
    const id = nextFrame++;
    frames.set(id, callback);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    frames.delete(id);
  };
  try {
    return run({ frames, timers, listeners });
  } finally {
    if (previousWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = previousWindow;
    }
    if (previousRequest === undefined) {
      delete globalThis.requestAnimationFrame;
    } else {
      globalThis.requestAnimationFrame = previousRequest;
    }
    if (previousCancel === undefined) {
      delete globalThis.cancelAnimationFrame;
    } else {
      globalThis.cancelAnimationFrame = previousCancel;
    }
  }
}

function runNextFrame(env) {
  const next = env.frames.entries().next().value;
  if (!next) {
    return false;
  }
  const [id, callback] = next;
  env.frames.delete(id);
  callback(0);
  return true;
}

function emit(env, type, event) {
  for (const listener of [...(env.listeners.get(type) ?? [])]) {
    listener(event);
  }
}

/** Build a list containing both judge-line rows and noise-area rows. */
function createMixedHarness({
  lineCount = 3,
  noiseCount = 5,
  listHeight = 140,
  rowHeight = 20,
} = {}) {
  const listTop = 100;
  let scrollTop = 0;
  const lineRows = new Map();
  for (let index = 0; index < lineCount; index += 1) {
    const top = index * rowHeight;
    lineRows.set(index, {
      dataset: { lineIndex: String(index) },
      getBoundingClientRect() {
        const viewportTop = listTop + top - scrollTop;
        return {
          left: 5,
          top: viewportTop,
          width: 190,
          height: rowHeight,
          right: 195,
          bottom: viewportTop + rowHeight,
        };
      },
    });
  }
  // Leave a 20px divider gap between judge lines and noise rows.
  const noiseStartTop = lineCount * rowHeight + 20;
  const noiseRows = new Map();
  for (let index = 0; index < noiseCount; index += 1) {
    const top = noiseStartTop + index * rowHeight;
    noiseRows.set(index, {
      dataset: { noiseIndex: String(index) },
      getBoundingClientRect() {
        const viewportTop = listTop + top - scrollTop;
        return {
          left: 5,
          top: viewportTop,
          width: 190,
          height: rowHeight,
          right: 195,
          bottom: viewportTop + rowHeight,
        };
      },
    });
  }
  const scrollHeight = noiseStartTop + noiseCount * rowHeight + 20;
  const list = {
    clientLeft: 0,
    clientTop: 0,
    clientHeight: listHeight,
    scrollHeight,
    get scrollTop() {
      return scrollTop;
    },
    set scrollTop(value) {
      scrollTop = value;
    },
    getBoundingClientRect() {
      return {
        left: 0,
        top: listTop,
        width: 200,
        height: listHeight,
        right: 200,
        bottom: listTop + listHeight,
      };
    },
  };
  const snapshots = [];
  const linePreviews = [];
  const noisePreviews = [];
  const lineClicks = [];
  const noiseClicks = [];
  const controller = createListMarqueeController({
    container: () => list,
    rows: () => lineRows.values(),
    noiseRows: () => noiseRows.values(),
    onChange: (snapshot) => snapshots.push(snapshot),
  });
  const makeHandlers = (committedNoise = new Set()) => ({
    committedNoise,
    onPreview(preview, modifiers, context) {
      linePreviews.push({
        selection: [...preview.selection].sort((a, b) => a - b),
        lines: [...preview.lines],
        mode: preview.mode,
        modifiers: { ...modifiers },
        crossKind: context?.crossKind ?? false,
      });
    },
    onClick(index, modifiers) {
      lineClicks.push({ index, modifiers: { ...modifiers } });
    },
    onNoisePreview(preview, modifiers, context) {
      noisePreviews.push({
        selection: [...preview.selection].sort((a, b) => a - b),
        lines: [...preview.lines],
        mode: preview.mode,
        modifiers: { ...modifiers },
        crossKind: context?.crossKind ?? false,
      });
    },
    onNoiseClick(index, modifiers) {
      noiseClicks.push({ index, modifiers: { ...modifiers } });
    },
  });
  return {
    list,
    controller,
    snapshots,
    linePreviews,
    noisePreviews,
    lineClicks,
    noiseClicks,
    makeHandlers,
    noiseStartTop,
  };
}

test("dragging from a noise row selects noise rows only and leaves judge lines untouched", () => {
  withMarqueeEnvironment((env) => {
    const harness = createMixedHarness({ lineCount: 3, noiseCount: 5 });
    const handlers = harness.makeHandlers(new Set());
    // Noise row #0 sits at content y = 80..100 -> clientY = 180..200.
    harness.controller.beginNoise(
      pointerStart({ clientY: 185 }),
      0,
      new Set(),
      new Set([0, 1]),
      handlers,
    );
    emit(env, "pointermove", { pointerId: 1, clientX: 10, clientY: 225 });
    runNextFrame(env);
    const snap = harness.snapshots.at(-1);
    assert.equal(snap.preview, null);
    assert.deepEqual(
      [...snap.noisePreview].sort((a, b) => a - b),
      [0, 1, 2],
    );
    assert.deepEqual(
      [...snap.noiseTouched].sort((a, b) => a - b),
      [0, 1, 2],
    );

    emit(env, "pointerup", { pointerId: 1, clientX: 10, clientY: 225 });
    assert.deepEqual(harness.linePreviews, []);
    assert.deepEqual(harness.noiseClicks, []);
    assert.deepEqual(harness.noisePreviews, [
      {
        selection: [0, 1, 2],
        lines: [0, 1, 2],
        mode: "replace",
        modifiers: { ctrlKey: false, metaKey: false, shiftKey: false },
        crossKind: false,
      },
    ]);
  });
});

test("a sub-threshold press on a noise row triggers onNoiseClick without committing marquee", () => {
  withMarqueeEnvironment((env) => {
    const harness = createMixedHarness({ lineCount: 2, noiseCount: 4 });
    const handlers = harness.makeHandlers(new Set([1]));
    harness.controller.beginNoise(
      pointerStart({ clientY: 165 }),
      1,
      new Set([1]),
      new Set([0]),
      handlers,
    );
    emit(env, "pointerup", { pointerId: 1, clientX: 11, clientY: 166 });
    assert.deepEqual(harness.noisePreviews, []);
    assert.deepEqual(harness.lineClicks, []);
    assert.deepEqual(harness.noiseClicks, [
      { index: 1, modifiers: { ctrlKey: false, metaKey: false, shiftKey: false } },
    ]);
    assert.equal(harness.controller.consumeSuppressedClick(), true);
  });
});

test("dragging from blank space over noise rows commits only noise selection", () => {
  withMarqueeEnvironment((env) => {
    const harness = createMixedHarness({ lineCount: 2, noiseCount: 4 });
    const handlers = harness.makeHandlers(new Set());
    // Blank divider sits at content y = 40..60 -> clientY = 145.
    harness.controller.begin(pointerStart({ clientY: 145 }), -1, new Set([0]), handlers);
    emit(env, "pointermove", { pointerId: 1, clientX: 10, clientY: 205 });
    runNextFrame(env);
    emit(env, "pointerup", { pointerId: 1, clientX: 10, clientY: 205 });
    assert.deepEqual(harness.linePreviews, []);
    assert.deepEqual(harness.noisePreviews.length, 1);
    assert.deepEqual(harness.noisePreviews[0].selection, [0, 1, 2]);
    assert.equal(harness.noisePreviews[0].crossKind, false);
  });
});

test("a cross-kind marquee commits judge lines and noise areas independently without cross-bleed", () => {
  withMarqueeEnvironment((env) => {
    const harness = createMixedHarness({ lineCount: 3, noiseCount: 4 });
    const handlers = harness.makeHandlers(new Set());
    // Start on judge line 1 (content y = 20..40 -> clientY = 125) and drag to noise #1 (content y = 100..120 -> clientY = 210).
    harness.controller.begin(pointerStart({ clientY: 125 }), 1, new Set([0]), handlers);
    emit(env, "pointermove", { pointerId: 1, clientX: 10, clientY: 210 });
    runNextFrame(env);
    const snap = harness.snapshots.at(-1);
    assert.deepEqual(
      [...snap.preview].sort((a, b) => a - b),
      [1, 2],
    );
    assert.deepEqual(
      [...snap.noisePreview].sort((a, b) => a - b),
      [0, 1],
    );

    emit(env, "pointerup", { pointerId: 1, clientX: 10, clientY: 210 });
    assert.equal(harness.linePreviews.length, 1);
    assert.equal(harness.noisePreviews.length, 1);
    assert.deepEqual(harness.linePreviews[0].selection, [1, 2]);
    assert.deepEqual(harness.noisePreviews[0].selection, [0, 1]);
    assert.equal(harness.linePreviews[0].crossKind, true);
    assert.equal(harness.noisePreviews[0].crossKind, true);
  });
});

test("Ctrl marquee on noise rows can toggle off every selected noise area cleanly", () => {
  withMarqueeEnvironment((env) => {
    const harness = createMixedHarness({ lineCount: 2, noiseCount: 4 });
    const handlers = harness.makeHandlers(new Set([0, 1]));
    harness.controller.beginNoise(
      pointerStart({ clientY: 165, ctrlKey: true }),
      0,
      new Set([0, 1]),
      new Set([0]),
      handlers,
    );
    emit(env, "pointermove", { pointerId: 1, clientX: 10, clientY: 185 });
    runNextFrame(env);
    emit(env, "pointerup", { pointerId: 1, clientX: 10, clientY: 185 });
    assert.equal(harness.noisePreviews.length, 1);
    assert.deepEqual(harness.noisePreviews[0].selection, []);
    assert.equal(harness.noisePreviews[0].mode, "toggle");
  });
});

test("edge auto-scroll reaches all 31 noise areas (#0-30) and compacts to a single noiseRange", () => {
  withMarqueeEnvironment((env) => {
    const harness = createMixedHarness({ lineCount: 1, noiseCount: 31, listHeight: 120 });
    const handlers = harness.makeHandlers(new Set());
    // Line 0 is 0..20, divider 20..40, noise #0 starts at 40 -> clientY = 145.
    harness.controller.beginNoise(
      pointerStart({ clientY: 145 }),
      0,
      new Set(),
      new Set([0]),
      handlers,
    );
    // Hold pointer near bottom edge (list bottom = 220, edge band = 192..220).
    emit(env, "pointermove", { pointerId: 1, clientX: 10, clientY: 215 });
    let guard = 0;
    while (runNextFrame(env) && guard < 80) {
      guard += 1;
    }
    assert.ok(harness.list.scrollTop > 0, "expected list to auto-scroll while dragging near edge");
    emit(env, "pointerup", { pointerId: 1, clientX: 10, clientY: 215 });
    assert.equal(harness.noisePreviews.length, 1);
    const availableNoise = Array.from({ length: 31 }, (_, index) => index);
    const items = availableNoise.map((index) => ({
      index,
      key: `area-${index}`,
      name: `Area ${index}`,
      isInvert: false,
    }));
    const committed = nextMultiLineNoiseAfterMarquee({
      preview: {
        selection: new Set(harness.noisePreviews[0].selection),
        focus: 30,
        mode: harness.noisePreviews[0].mode,
        lines: harness.noisePreviews[0].lines,
      },
      currentTokens: [],
      currentSelection: [],
      availableNoise,
      items,
    });
    assert.deepEqual(committed.indices, availableNoise);
    assert.deepEqual(committed.tokens, [{ kind: "noiseRange", start: 0, end: 30, step: 1 }]);
    assert.equal(committed.focusKey, null);
  });
});

test("planMultiLineInputNoiseUpdate switches to noise for pure noise input and guards notes/events on mixed input", () => {
  const lines = [0, 1, 2];
  const noise = [0, 1, 2, 3];
  const items = noise.map((index) => ({
    index,
    key: `area-${index}`,
    name: `Area ${index}`,
    isInvert: false,
  }));

  // Pure multi-noise input from notes mode activates noise mode and focuses #1.
  const pureMulti = parseLineSelectionInput("#1-2(1)", lines, [], noise);
  assert.ok(pureMulti);
  const purePlan = planMultiLineInputNoiseUpdate({
    hasLines: pureMulti.lines.length > 0,
    noiseIndices: pureMulti.noiseIndices,
    noiseTokens: pureMulti.noiseTokens,
    noiseCurrent: pureMulti.noiseCurrent,
    currentMode: "notes",
    items,
  });
  assert.equal(purePlan.enableNoise, true);
  assert.deepEqual(purePlan.indices, [1, 2]);
  assert.equal(purePlan.focusKey, "area-1");

  // Mixed input `0 #1-2(1)` while in notes mode keeps notes mode and clears focusKey so
  // selectBlockArea never hijacks the canvas into a single-area `#1` view.
  const mixed = parseLineSelectionInput("0 #1-2(1)", lines, [], noise);
  assert.ok(mixed);
  const mixedNotesPlan = planMultiLineInputNoiseUpdate({
    hasLines: mixed.lines.length > 0,
    noiseIndices: mixed.noiseIndices,
    noiseTokens: mixed.noiseTokens,
    noiseCurrent: mixed.noiseCurrent,
    currentMode: "notes",
    items,
  });
  assert.equal(mixedNotesPlan.enableNoise, false);
  assert.deepEqual(mixedNotesPlan.indices, [1, 2]);
  assert.equal(mixedNotesPlan.focusKey, null);

  // Same mixed input `0 #1-2(1)` while already in noise mode stays multi-noise and focuses #1.
  const mixedNoisePlan = planMultiLineInputNoiseUpdate({
    hasLines: mixed.lines.length > 0,
    noiseIndices: mixed.noiseIndices,
    noiseTokens: mixed.noiseTokens,
    noiseCurrent: mixed.noiseCurrent,
    currentMode: "noise",
    items,
  });
  assert.equal(mixedNoisePlan.enableNoise, true);
  assert.deepEqual(mixedNoisePlan.indices, [1, 2]);
  assert.equal(mixedNoisePlan.focusKey, "area-1");

  // Mixed input with empty noise annotation `1-2(1) #1-2()` in noise mode keeps no single focus.
  const mixedEmpty = parseLineSelectionInput("1-2(1) #1-2()", lines, [], noise);
  assert.ok(mixedEmpty);
  const mixedEmptyPlan = planMultiLineInputNoiseUpdate({
    hasLines: mixedEmpty.lines.length > 0,
    noiseIndices: mixedEmpty.noiseIndices,
    noiseTokens: mixedEmpty.noiseTokens,
    noiseCurrent: mixedEmpty.noiseCurrent,
    currentMode: "noise",
    items,
  });
  assert.equal(mixedEmptyPlan.enableNoise, true);
  assert.deepEqual(mixedEmptyPlan.indices, [1, 2]);
  assert.equal(mixedEmptyPlan.focusKey, null);
});
