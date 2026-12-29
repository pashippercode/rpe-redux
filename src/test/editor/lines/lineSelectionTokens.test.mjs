/**
 * The ordered line-selection token model: authored order, in-place subtraction,
 * ordered block additions, folder membership, and formatter round-trips.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  addGroupSelection,
  addLineSelection,
  addNoiseSelection,
  formatCombinedExpression,
  formatLineSelectionExpression,
  formatLineSelectionTokens,
  formatNoiseSelectionTokens,
  isNoiseSelectionToken,
  noiseTokensForSelection,
  normalizeLineSelection,
  normalizeNoiseSelection,
  resolveLineSelection,
  resolveLineSequence,
  resolveNoiseSelection,
  sameLineOrder,
  subtractLineSelection,
  subtractNoiseSelection,
  tokensForSelection,
  tokensFromLines,
  tokensFromNoiseIndices,
} from "../../../core/edit/state/lineSelectionTokens.ts";

const LINES = Array.from({ length: 24 }, (_, index) => index);
const NOISE = Array.from({ length: 8 }, (_, index) => index);
const DRUMS = { index: 1, name: "Drums", indices: [4, 5, 6] };
const LEAD = { index: 2, name: "Lead A", indices: [10, 11] };
const GROUPS = [DRUMS, LEAD];

const line = (value) => ({ kind: "line", line: value });
const all = () => ({ kind: "all" });
const range = (start, end, step = 1) => ({ kind: "range", start, end, step });
const group = (index, name) => ({ kind: "group", group: index, name });
const noise = (index) => ({ kind: "noise", index });
const noiseAll = () => ({ kind: "noiseAll" });
const noiseRange = (start, end, step = 1) => ({ kind: "noiseRange", start, end, step });

test("resolution keeps the written order and drops duplicate lines", () => {
  assert.deepEqual(resolveLineSelection([line(5), line(3), line(1)], LINES), [5, 3, 1]);
  assert.deepEqual(resolveLineSelection([line(5), line(3), line(5)], LINES), [5, 3]);
  assert.deepEqual(resolveLineSelection([range(4, 2)], LINES), [2, 3, 4]);
});

test("the all token resolves and formats as the RPE keyword", () => {
  assert.deepEqual(resolveLineSelection([all()], LINES), LINES);
  assert.equal(formatLineSelectionTokens([all()]), "all");
  assert.deepEqual(subtractLineSelection([all()], [2], LINES), [range(0, 1), range(3, 23)]);
});

test("a step range resolves inclusively and filters unavailable lines", () => {
  const lines = Array.from({ length: 121 }, (_, index) => index);
  assert.deepEqual(
    resolveLineSelection([range(80, 119, 5)], lines),
    [80, 85, 90, 95, 100, 105, 110, 115],
  );
  assert.deepEqual(resolveLineSelection([range(0, 4)], [0, 2, 4]), [0, 2, 4]);
});

test("programmatic lines compact adjacent runs without reordering", () => {
  assert.deepEqual(tokensFromLines([5, 1, 2, 3]), [line(5), range(1, 3)]);
  assert.deepEqual(tokensFromLines([0, 1, 2, 5]), [range(0, 2), line(5)]);
  // Duplicates keep their first position; the repeated 1 cannot bridge 2 to 3.
  assert.deepEqual(tokensFromLines([5, 2, 1, 2, 3]), [line(5), line(2), line(1), line(3)]);
});

test("formatting writes one piece per authored token and never merges", () => {
  assert.equal(formatLineSelectionTokens([line(0), line(1), line(2)]), "0,1,2");
  assert.equal(formatLineSelectionTokens([line(5), line(3), line(1)]), "5,3,1");
  assert.equal(formatLineSelectionTokens([range(0, 3), line(15)]), "0-3,15");
  assert.equal(formatLineSelectionTokens([line(0), range(80, 119, 5)]), "0,80:119/5");
});

test("subtraction splits a range where it stands", () => {
  assert.deepEqual(subtractLineSelection([range(0, 9)], [4], LINES), [range(0, 3), range(5, 9)]);
  assert.deepEqual(subtractLineSelection([range(0, 9)], [0, 1], LINES), [range(2, 9)]);
  assert.deepEqual(subtractLineSelection([range(0, 9)], [8, 9], LINES), [range(0, 7)]);
  assert.deepEqual(subtractLineSelection([range(0, 9)], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], LINES), []);
});

test("subtracting one value from a step range keeps the step on both sides", () => {
  const many = Array.from({ length: 121 }, (_, index) => index);
  assert.deepEqual(subtractLineSelection([range(80, 119, 5)], [90], many), [
    range(80, 85, 5),
    range(95, 115, 5),
  ]);
  assert.deepEqual(subtractLineSelection([range(80, 119, 5)], [85], many), [
    line(80),
    range(90, 115, 5),
  ]);
});

test("a block append removes internal overlap, then stays in line order", () => {
  assert.deepEqual(addLineSelection([range(0, 3)], [2, 3, 4, 5], LINES), [
    range(0, 1),
    range(2, 5),
  ]);
  assert.deepEqual(addLineSelection([line(5), line(1), line(3)], [9], LINES), [
    line(1),
    line(3),
    line(5),
    line(9),
  ]);
  assert.deepEqual(addLineSelection([range(8, 18)], [12, 13, 14, 15, 16], LINES), [
    range(8, 11),
    range(12, 16),
    range(17, 18),
  ]);
  assert.deepEqual(addLineSelection([range(8, 18)], [16, 17, 18, 19, 20, 21], LINES), [
    range(8, 15),
    range(16, 21),
  ]);
});

test("adding a folder strips its members and appends the folder name", () => {
  assert.deepEqual(addGroupSelection([line(0), line(4), range(10, 12)], DRUMS, LINES, GROUPS), [
    line(0),
    range(10, 12),
    group(1, "Drums"),
  ]);
  assert.deepEqual(addGroupSelection([group(1, "Drums"), line(10)], DRUMS, LINES, GROUPS), [
    line(10),
    group(1, "Drums"),
  ]);
});

test("removing a folder strips its members in place", () => {
  assert.deepEqual(subtractLineSelection([group(1, "Drums"), line(10)], [4, 5, 6], LINES, GROUPS), [
    line(10),
  ]);
  assert.deepEqual(subtractLineSelection([group(1, "Drums"), line(10)], [4], LINES, GROUPS), [
    range(5, 6),
    line(10),
  ]);
});

test("a folder keeps its name when its membership is unchanged", () => {
  assert.deepEqual(normalizeLineSelection([group(1, "Drums")], LINES, GROUPS), {
    tokens: [group(1, "Drums")],
    lines: [4, 5, 6],
  });
});

test("an unnamed folder keeps the localized label the caller supplied", () => {
  const fallback = { index: 0, name: "", label: "Default", indices: [0, 1] };
  assert.deepEqual(normalizeLineSelection([group(0, "Default")], LINES, [fallback]), {
    tokens: [group(0, "Default")],
    lines: [0, 1],
  });
});

test("normalization drops missing lines and keeps the rest in order", () => {
  assert.deepEqual(normalizeLineSelection([line(5), line(2), range(3, 4)], [2, 3, 5]), {
    tokens: [line(5), line(2), line(3)],
    lines: [5, 2, 3],
  });
});

test("folder formatting writes a safe name and expands an unwritable one", () => {
  assert.equal(formatLineSelectionTokens([group(1, "Drums")], GROUPS), "Drums");
  assert.equal(formatLineSelectionTokens([group(2, "Lead A")], GROUPS), "Lead A");
  const ambiguous = { index: 3, name: "A,B", indices: [1, 2] };
  assert.equal(formatLineSelectionTokens([group(3, "A,B")], [ambiguous]), "1-2");
  const numeric = { index: 4, name: "3", indices: [12] };
  assert.equal(formatLineSelectionTokens([group(4, "3")], [numeric]), "3");
});

test("tokensForSelection trusts a matching expression and rebuilds a stale one", () => {
  assert.deepEqual(tokensForSelection([line(5), line(4), line(3)], [5, 4, 3], LINES), [
    line(5),
    line(4),
    line(3),
  ]);
  assert.deepEqual(tokensForSelection([range(0, 1)], [5, 3], LINES), [line(5), line(3)]);
});

test("the expression formatter appends the active line only for a union", () => {
  assert.equal(formatLineSelectionExpression([line(5), line(3)], [5, 3], 3), "5,3 (3)");
  assert.equal(formatLineSelectionExpression([line(5)], [5], 5), "5");
  assert.equal(formatLineSelectionExpression([], [], 0), "");
});

test("line order comparison is index-wise", () => {
  assert.equal(sameLineOrder([5, 3, 1], [5, 3, 1]), true);
  assert.equal(sameLineOrder([5, 3, 1], [1, 3, 5]), false);
  assert.equal(sameLineOrder([], []), true);
});

test("noise predicate and resolution stay strictly isolated from judge lines", () => {
  const mixed = [
    line(1),
    noise(0),
    range(2, 3),
    noiseRange(2, 4),
    group(1, "Drums"),
    noiseAll(),
    line(1),
  ];
  assert.equal(isNoiseSelectionToken(noise(0)), true);
  assert.equal(isNoiseSelectionToken(noiseRange(2, 4)), true);
  assert.equal(isNoiseSelectionToken(noiseAll()), true);
  assert.equal(isNoiseSelectionToken(line(1)), false);
  assert.equal(isNoiseSelectionToken(range(2, 3)), false);
  assert.equal(isNoiseSelectionToken(group(1, "Drums")), false);
  assert.equal(isNoiseSelectionToken(all()), false);

  const resolvedLines = resolveLineSelection(mixed, LINES, GROUPS);
  assert.deepEqual(resolvedLines, [1, 2, 3, 4, 5, 6]);
  assert.equal(
    resolvedLines.every((index) => index >= 0),
    true,
  );
  assert.deepEqual(resolveLineSequence(mixed, LINES, GROUPS), [1, 2, 3, 4, 5, 6, 1]);
  assert.deepEqual(resolveLineSelection([noise(0), noiseRange(1, 3), noiseAll()], LINES), []);
  assert.deepEqual(resolveLineSequence([noise(0), noiseRange(1, 3), noiseAll()], LINES), []);

  assert.deepEqual(
    resolveNoiseSelection([all(), line(2), range(0, 4), group(1, "Drums")], NOISE),
    [],
  );
  assert.deepEqual(resolveNoiseSelection(mixed, NOISE), [0, 2, 3, 4, 1, 5, 6, 7]);
});

test("noise resolution preserves written order, handles steps and reverse ranges, and filters unavailable areas", () => {
  assert.deepEqual(
    resolveNoiseSelection([noise(5), noise(2), noise(5), noise(0)], NOISE),
    [5, 2, 0],
  );
  assert.deepEqual(resolveNoiseSelection([noiseRange(4, 2)], NOISE), [2, 3, 4]);
  assert.deepEqual(resolveNoiseSelection([noiseRange(2, 7, 2)], NOISE), [2, 4, 6]);
  assert.deepEqual(resolveNoiseSelection([noiseRange(0, 4)], [0, 2, 4]), [0, 2, 4]);
  assert.deepEqual(resolveNoiseSelection([noiseAll(), noise(2)], NOISE), NOISE);
  assert.deepEqual(resolveNoiseSelection([noiseAll()], []), []);
});

test("programmatic noise indices compact adjacent runs and noiseTokensForSelection trusts or rebuilds", () => {
  assert.deepEqual(tokensFromNoiseIndices([5, 1, 2, 3]), [noise(5), noiseRange(1, 3)]);
  assert.deepEqual(tokensFromNoiseIndices([0, 1, 2, 5]), [noiseRange(0, 2), noise(5)]);
  assert.deepEqual(tokensFromNoiseIndices([5, 2, 1, 2, 3, -1, 1.5]), [
    noise(5),
    noise(2),
    noise(1),
    noise(3),
  ]);

  const authored = [line(1), noise(5), noise(4), noise(3)];
  const trusted = noiseTokensForSelection(authored, [5, 4, 3], NOISE);
  assert.deepEqual(trusted, [noise(5), noise(4), noise(3)]);
  assert.notEqual(trusted[0], authored[1]);
  assert.deepEqual(noiseTokensForSelection([noiseRange(0, 2)], [4, 5, 1], NOISE), [
    noiseRange(4, 5),
    noise(1),
  ]);
});

test("noise normalization drops unavailable areas and line tokens while keeping order", () => {
  assert.deepEqual(
    normalizeNoiseSelection([line(1), noise(5), noise(2), noiseRange(3, 4)], [2, 3, 5]),
    {
      tokens: [noise(5), noise(2), noise(3)],
      noiseIndices: [5, 2, 3],
    },
  );
  assert.deepEqual(normalizeNoiseSelection([noiseAll()], NOISE), {
    tokens: [noiseAll()],
    noiseIndices: NOISE,
  });
  assert.deepEqual(normalizeNoiseSelection([noiseAll(), noise(0)], []), {
    tokens: [],
    noiseIndices: [],
  });
});

test("noise subtraction splits step ranges and noiseAll in place while preserving judge-line tokens", () => {
  assert.deepEqual(subtractNoiseSelection([noiseRange(1, 7, 2)], [5], NOISE), [
    noiseRange(1, 3, 2),
    noise(7),
  ]);
  assert.deepEqual(subtractNoiseSelection([noiseRange(1, 7, 2)], [3], NOISE), [
    noise(1),
    noiseRange(5, 7, 2),
  ]);
  assert.deepEqual(subtractNoiseSelection([noiseRange(1, 7, 2)], [1, 3, 5, 7], NOISE), []);
  assert.deepEqual(
    subtractNoiseSelection([line(1), noiseAll(), group(1, "Drums")], [2, 3], [0, 1, 2, 3, 4, 5]),
    [line(1), noiseRange(0, 1), noiseRange(4, 5), group(1, "Drums")],
  );
  assert.deepEqual(subtractNoiseSelection([range(1, 3), noiseRange(2, 4)], [99, -1], NOISE), [
    range(1, 3),
    noiseRange(2, 4),
  ]);
});

test("noise addition keeps judge-line tokens ahead, strips overlap, and orders noise blocks by first index", () => {
  assert.deepEqual(addNoiseSelection([line(1), noise(2)], [], NOISE), [line(1), noise(2)]);
  assert.deepEqual(
    addNoiseSelection([line(1), noiseRange(0, 3), group(1, "Drums")], [2, 3, 4, 5], NOISE),
    [line(1), group(1, "Drums"), noiseRange(0, 1), noiseRange(2, 5)],
  );
  assert.deepEqual(addNoiseSelection([line(2), noise(5), noise(1)], [0], NOISE), [
    line(2),
    noise(0),
    noise(1),
    noise(5),
  ]);
  assert.deepEqual(addNoiseSelection([noiseRange(0, 5)], [2, 3], NOISE), [
    noiseRange(0, 1),
    noiseRange(2, 3),
    noiseRange(4, 5),
  ]);
});

test("judge-line subtraction and addition preserve embedded noise tokens losslessly", () => {
  assert.deepEqual(
    subtractLineSelection([range(0, 5), noiseRange(2, 4), noiseAll()], [2, 3], LINES, GROUPS),
    [range(0, 1), range(4, 5), noiseRange(2, 4), noiseAll()],
  );
  assert.deepEqual(
    addLineSelection([range(1, 3), noise(2), noiseRange(4, 6)], [0, 1], LINES, GROUPS),
    [range(0, 1), range(2, 3), noise(2), noiseRange(4, 6)],
  );
  assert.deepEqual(addLineSelection([line(5), noise(0), line(1)], [3], LINES, GROUPS), [
    line(1),
    line(3),
    line(5),
    noise(0),
  ]);
});

test("noise and mixed token formatting separates sections and expands hash-prefixed folder names", () => {
  assert.equal(
    formatNoiseSelectionTokens([
      noise(0),
      noiseRange(2, 4),
      noiseRange(2, 6, 2),
      noiseRange(3, 3),
      noiseAll(),
      line(1),
    ]),
    "#0,#2-4,#2:6/2,#3,#all",
  );
  assert.equal(formatLineSelectionTokens([range(1, 3)]), "1-3");
  assert.equal(formatLineSelectionTokens([noiseRange(2, 4)]), "#2-4");
  assert.equal(formatLineSelectionTokens([range(1, 3), noiseRange(2, 4)]), "1-3 #2-4");
  assert.equal(formatLineSelectionTokens([noiseRange(2, 4), range(1, 3)]), "1-3 #2-4");

  const hashGroup = { index: 5, name: "#fx", indices: [10, 11] };
  assert.equal(formatLineSelectionTokens([group(5, "#fx")], [hashGroup]), "10-11");
  assert.equal(
    formatLineSelectionTokens([group(5, "#fx"), noiseRange(2, 4)], [hashGroup]),
    "10-11 #2-4",
  );
});

test("formatCombinedExpression covers judge-line, noise-area, and combined forms", () => {
  assert.equal(
    formatCombinedExpression({
      lineTokens: [range(1, 3)],
      lines: [1, 2, 3],
      activeLine: 1,
      noiseTokens: [noiseRange(2, 4)],
      noiseIndices: [2, 3, 4],
      activeNoise: null,
    }),
    "1-3(1) #2-4()",
  );
  assert.equal(
    formatCombinedExpression({
      lineTokens: [range(1, 3)],
      lines: [1, 2, 3],
      activeLine: 1,
      noiseTokens: [noiseRange(2, 4)],
      noiseIndices: [2, 3, 4],
      activeNoise: 3,
    }),
    "1-3(1) #2-4(3)",
  );
  assert.equal(
    formatCombinedExpression({
      lineTokens: [range(1, 3), noiseRange(2, 4)],
      lines: [1, 2, 3],
      activeLine: 1,
      noiseIndices: [2, 3, 4],
      activeNoise: 3,
    }),
    "1-3(1) #2-4(3)",
  );
  assert.equal(
    formatCombinedExpression({
      lineTokens: [range(1, 3)],
      lines: [1, 2, 3],
      activeLine: 1,
      noiseTokens: [noiseRange(2, 4)],
      noiseIndices: [2, 3, 4],
      activeNoise: 3,
      compactAnnotation: false,
    }),
    "1-3 (1) #2-4 (3)",
  );
  assert.equal(
    formatCombinedExpression({
      lineTokens: [range(1, 3)],
      lines: [1, 2, 3],
      activeLine: 1,
    }),
    "1-3 (1)",
  );
  assert.equal(
    formatCombinedExpression({
      noiseTokens: [noise(0)],
      noiseIndices: [0],
      activeNoise: 0,
    }),
    "#0",
  );
  assert.equal(
    formatCombinedExpression({
      noiseTokens: [noise(0)],
      noiseIndices: [0],
      activeNoise: null,
      showEmptyNoiseAnnotation: true,
    }),
    "#0",
  );
  assert.equal(
    formatCombinedExpression({
      lineTokens: [range(1, 3)],
      lines: [1, 2, 3],
      activeLine: 1,
      noiseTokens: [noise(0)],
      noiseIndices: [0],
      activeNoise: null,
      showEmptyNoiseAnnotation: true,
    }),
    "1-3(1) #0",
  );
  assert.equal(
    formatCombinedExpression({
      noiseTokens: [noiseRange(2, 4)],
      noiseIndices: [2, 3, 4],
      activeNoise: null,
    }),
    "#2-4()",
  );
  assert.equal(
    formatCombinedExpression({
      noiseTokens: [noiseRange(2, 4)],
      noiseIndices: [2, 3, 4],
      activeNoise: 2,
    }),
    "#2-4(2)",
  );
  assert.equal(
    formatCombinedExpression({
      noiseTokens: [noiseAll()],
      noiseIndices: NOISE,
      activeNoise: null,
    }),
    "#all()",
  );
  assert.equal(formatCombinedExpression({}), "");
});
