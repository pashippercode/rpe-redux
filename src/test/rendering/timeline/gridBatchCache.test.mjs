/** Verifies grid batch cache invalidation across guide, tempo, DPR, and palette changes. */
import assert from "node:assert/strict";
import test from "node:test";
import { gridBatchKey } from "../../../frontend/screens/editor/workspace/timeline/drawing/gridDrawing.ts";

test("gridBatchKey changes when nearbyGuidesOnly changes", () => {
  const appearance = {
    barWidth: 3,
    barAlpha: 1,
    hoverGuidesEnabled: true,
    nearbyGuidesOnly: false,
    gridHighlightColor: "#ffffff",
    alignHighlight: false,
    subdivisionColors: [],
  };
  const receiver = {
    appearance,
    cache: {
      palette: () => ({
        gridMajor: "#ffffff",
        gridMinor: "#888888",
        gridSubdivisions: [],
        foreground: "#ffffff",
      }),
    },
    getSession: () => ({
      multiLineMode: "notes",
      notesMode: "single",
      eventsMode: "single",
      targetLineIndices: [0],
    }),
    gestures: { cursor: null, eventCursor: null, hoverArea: undefined },
    viewport: {
      origin: 0,
      scale: 120,
      division: 4,
      judgementOffset: 56,
      snapY: true,
      getMultiLineZoom: () => 1,
      panelCount: () => 1,
      panelStride: () => 300,
      multiLineViewportOffset: () => 0,
      panelWidth: () => 300,
      panelGap: () => 0,
    },
  };

  const before = gridBatchKey(receiver, 300, 600, "notes");
  appearance.nearbyGuidesOnly = true;
  const after = gridBatchKey(receiver, 300, 600, "notes");

  assert.notEqual(before, after);
});

test("gridBatchKey invalidates on tempo instance, devicePixelRatio, and palette.alignHighlight changes", () => {
  const previousRatio = globalThis.devicePixelRatio;
  globalThis.devicePixelRatio = 1;
  try {
    const tempoA = { seconds: (beat) => beat, beat: (seconds) => seconds };
    const tempoB = { seconds: (beat) => beat * 0.5, beat: (seconds) => seconds * 2 };
    const palette = {
      gridMajor: "#ffffff",
      gridMinor: "#888888",
      gridSubdivisions: [],
      foreground: "#ffffff",
      alignHighlight: "#ffaa00",
    };
    const viewport = {
      tempo: undefined,
      origin: 0,
      scale: 120,
      division: 4,
      judgementOffset: 56,
      snapY: true,
      getMultiLineZoom: () => 1,
      panelCount: () => 1,
      panelStride: () => 300,
      multiLineViewportOffset: () => 0,
      panelWidth: () => 300,
      panelGap: () => 0,
    };
    const receiver = {
      appearance: {
        barWidth: 3,
        barAlpha: 1,
        hoverGuidesEnabled: true,
        nearbyGuidesOnly: false,
        gridHighlightColor: "#ffffff",
        alignHighlight: true,
        subdivisionColors: [],
      },
      cache: { palette: () => palette },
      getSession: () => ({
        multiLineMode: "notes",
        notesMode: "single",
        eventsMode: "single",
        targetLineIndices: [0],
      }),
      gestures: { cursor: null, eventCursor: null, hoverArea: undefined },
      viewport,
    };

    const withoutTempo = gridBatchKey(receiver, 300, 600, "notes");
    viewport.tempo = tempoA;
    const withTempoA = gridBatchKey(receiver, 300, 600, "notes");
    assert.notEqual(withoutTempo, withTempoA);
    assert.equal(withTempoA, gridBatchKey(receiver, 300, 600, "notes"));

    viewport.tempo = tempoB;
    const withTempoB = gridBatchKey(receiver, 300, 600, "notes");
    assert.notEqual(withTempoA, withTempoB);

    globalThis.devicePixelRatio = 2;
    const atDpr2 = gridBatchKey(receiver, 300, 600, "notes");
    assert.notEqual(withTempoB, atDpr2);
    globalThis.devicePixelRatio = 3;
    assert.equal(atDpr2, gridBatchKey(receiver, 300, 600, "notes"));

    palette.alignHighlight = "#00ffaa";
    const withChangedAlignColor = gridBatchKey(receiver, 300, 600, "notes");
    assert.notEqual(atDpr2, withChangedAlignColor);
  } finally {
    globalThis.devicePixelRatio = previousRatio;
  }
});
