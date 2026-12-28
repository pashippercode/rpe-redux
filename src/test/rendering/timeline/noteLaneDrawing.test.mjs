/** Merged-note lane rendering keeps vertical guides visible around the pointer. */
import assert from "node:assert/strict";
import test from "node:test";
import { drawNoteLanes } from "../../../frontend/screens/editor/workspace/timeline/notes/noteLaneDrawing.ts";

test("merged note lanes reveal vertical guides around the pointer", () => {
  let strokes = 0;
  const context = {
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {
      strokes += 1;
    },
    lineWidth: 1,
    strokeStyle: "",
  };
  const receiver = {
    notesBackdrop: {},
    cache: { canvasLayer: () => null },
    appearance: {
      hoverGuidesEnabled: true,
      nearbyGuidesOnly: true,
      verticalGridColor: "#111111",
      verticalGridCenterColor: "#222222",
      gridHighlightColor: "#FFFFFF80",
    },
    gestures: { hoverArea: "notes", cursor: { x: 50, y: 50 } },
    getSession: () => ({
      notesMode: "multi_merged",
      lineIndex: 1,
      targetLineIndices: [1, 2],
    }),
    viewport: {
      gridCount: 5,
      cameraX: 0,
      panelWidth: () => 100,
      noteInset: () => 0,
      panelCount: () => 1,
      panelStride: () => 100,
      multiLineViewportOffset: () => 0,
      visiblePanelRange: () => [0, 0],
      lineIndexAt: () => 2,
    },
  };

  drawNoteLanes(receiver, context, 100, 100);

  assert.ok(strokes > 0);
});

test("disabled horizontal grid skips note lane guides", () => {
  let strokes = 0;
  const receiver = {
    notesBackdrop: {},
    cache: { canvasLayer: () => null },
    appearance: {},
    gestures: { hoverArea: "notes", cursor: null },
    getSession: () => ({ notesMode: "notes", lineIndex: 0, targetLineIndices: [0] }),
    viewport: { snapX: false },
  };
  const context = {
    stroke() {
      strokes += 1;
    },
  };

  drawNoteLanes(receiver, context, 100, 100);

  assert.equal(strokes, 0);
});

test("note lanes extend outside the authored range at the same scale", () => {
  const positions = [];
  const styles = [];
  const context = {
    beginPath() {},
    moveTo(x) {
      positions.push(x);
      styles.push(this.strokeStyle);
    },
    lineTo() {},
    stroke() {},
    lineWidth: 1,
    strokeStyle: "",
  };
  const receiver = {
    notesBackdrop: {},
    cache: { canvasLayer: () => null },
    appearance: {
      hoverGuidesEnabled: true,
      nearbyGuidesOnly: false,
      verticalGridColor: "#111111",
      verticalGridCenterColor: "#222222",
      gridHighlightColor: "#FFFFFF80",
    },
    gestures: { hoverArea: "", cursor: null },
    getSession: () => ({
      notesMode: "notes",
      lineIndex: 1,
      targetLineIndices: [1],
    }),
    viewport: {
      gridCount: 5,
      cameraX: 675,
      panelWidth: () => 100,
      noteInset: () => 0,
      panelCount: () => 1,
      panelStride: () => 100,
      multiLineViewportOffset: () => 0,
      visiblePanelRange: () => [0, 0],
      lineIndexAt: () => 0,
    },
  };

  drawNoteLanes(receiver, context, 100, 100);

  // Five lines of 337.5 chart units centred on x = 0; the camera shifts the
  // authored range so the visible window shows three interior lines at
  // quarter-panel steps (the centre and the far edge sit on the panel edges).
  assert.deepEqual(positions, [25, 50, 75]);
  assert.equal(styles[0], "#111111");
});

test("non-finite cameraX falls back to zero instead of dropping or hanging vertical guides", () => {
  for (const badCameraX of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const positions = [];
    const context = {
      beginPath() {},
      moveTo(x) {
        positions.push(x);
      },
      lineTo() {},
      stroke() {},
      lineWidth: 1,
      strokeStyle: "",
    };
    const receiver = {
      notesBackdrop: {},
      cache: { canvasLayer: () => null },
      appearance: {
        hoverGuidesEnabled: false,
        nearbyGuidesOnly: false,
        verticalGridColor: "#111111",
        verticalGridCenterColor: "#222222",
        gridHighlightColor: "#FFFFFF80",
      },
      gestures: { hoverArea: "", cursor: null },
      getSession: () => ({
        notesMode: "notes",
        lineIndex: 0,
        targetLineIndices: [0],
      }),
      viewport: {
        gridCount: 5,
        cameraX: badCameraX,
        panelWidth: () => 100,
        noteInset: () => 0,
        panelCount: () => 1,
        panelStride: () => 100,
        multiLineViewportOffset: () => 0,
        visiblePanelRange: () => [0, 0],
        lineIndexAt: () => 0,
      },
    };

    drawNoteLanes(receiver, context, 100, 100);
    assert.deepEqual(positions, [25, 50, 75]);
  }
});

test("note lane cache key invalidates when notesMode changes", () => {
  const keys = [];
  let notesMode = "multi";
  const receiver = {
    notesBackdrop: {},
    cache: {
      canvasLayer(_owner, key) {
        keys.push(key);
        return null;
      },
    },
    appearance: {
      hoverGuidesEnabled: true,
      nearbyGuidesOnly: false,
      verticalGridColor: "#111111",
      verticalGridCenterColor: "#222222",
      gridHighlightColor: "#FFFFFF80",
    },
    gestures: { hoverArea: "notes", cursor: { x: 50, y: 50 } },
    getSession: () => ({
      notesMode,
      lineIndex: 0,
      targetLineIndices: [0],
    }),
    viewport: {
      gridCount: 5,
      cameraX: 0,
      panelWidth: () => 100,
      noteInset: () => 0,
      panelCount: () => 1,
      panelStride: () => 100,
      multiLineViewportOffset: () => 0,
      visiblePanelRange: () => [0, 0],
      lineIndexAt: () => 0,
    },
  };
  const context = {
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {},
    lineWidth: 1,
    strokeStyle: "",
  };

  drawNoteLanes(receiver, context, 100, 100);
  notesMode = "multi_merged";
  drawNoteLanes(receiver, context, 100, 100);

  assert.equal(keys.length, 2);
  assert.notEqual(keys[0], keys[1]);
});

test("nearbyGuidesOnly requires an explicit true before activating hover when hoverGuidesEnabled is false", () => {
  let lineIndexCalls = 0;
  let strokes = 0;
  const styles = [];
  const context = {
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {
      strokes += 1;
      styles.push(this.strokeStyle);
    },
    lineWidth: 1,
    strokeStyle: "",
  };
  const appearance = {
    hoverGuidesEnabled: false,
    nearbyGuidesOnly: undefined,
    verticalGridColor: "#111111",
    verticalGridCenterColor: "#222222",
    gridHighlightColor: "#FFFFFF80",
  };
  const receiver = {
    notesBackdrop: {},
    cache: { canvasLayer: () => null },
    appearance,
    gestures: { hoverArea: "notes", cursor: { x: 50, y: 50 } },
    getSession: () => ({
      notesMode: "notes",
      lineIndex: 0,
      targetLineIndices: [0],
    }),
    viewport: {
      gridCount: 5,
      cameraX: 0,
      panelWidth: () => 100,
      noteInset: () => 0,
      panelCount: () => 1,
      panelStride: () => 100,
      multiLineViewportOffset: () => 0,
      visiblePanelRange: () => [0, 0],
      lineIndexAt: () => {
        lineIndexCalls += 1;
        return 0;
      },
    },
  };

  drawNoteLanes(receiver, context, 100, 100);
  assert.equal(lineIndexCalls, 0);
  assert.equal(strokes, 3);
  assert.ok(styles.every((style) => style === "#111111" || style === "#222222"));

  strokes = 0;
  styles.length = 0;
  appearance.nearbyGuidesOnly = true;
  drawNoteLanes(receiver, context, 100, 100);
  assert.equal(lineIndexCalls, 1);
  assert.ok(strokes > 3);
  assert.ok(styles.every((style) => style === "#111111" || style === "#222222"));
});
