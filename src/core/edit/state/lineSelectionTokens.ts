/**
 * Owns the authored judge-line and noise-area selection expression and the
 * splice operations that edit it without merging or reordering what the user
 * wrote.
 *
 * One token is one written piece: the RPE all keyword, a line, an inclusive
 * range with an optional step, a folder name, or a `#`-prefixed noise-area
 * selector (`#0`, `#2-4`, `#2:6/2`, `#all`). Judge-line resolution and
 * noise-area resolution stay strictly separate so noise indices are never mixed
 * into `targetLineIndices`.
 * Adding a block removes its members from the existing tokens and inserts the
 * block; removing a block splits each affected token in place. Only the
 * programmatic token builders compact adjacent runs.
 */

import {
  isReservedLineGroupName,
  MULTI_LINE_ALL_KEYWORD,
} from "../../global/chart/line/lineGroups.ts";

/** One authored piece of a line or noise-area selection expression. */
export type LineSelectionToken =
  | { kind: "all" }
  | { kind: "line"; line: number }
  | { kind: "range"; start: number; end: number; step: number }
  | { kind: "group"; group: number; name: string }
  | { kind: "noiseAll" }
  | { kind: "noise"; index: number }
  | { kind: "noiseRange"; start: number; end: number; step: number };

/** Subset of selection tokens that address native noise areas (`#...`). */
export type NoiseSelectionToken = Extract<
  LineSelectionToken,
  { kind: "noiseAll" | "noise" | "noiseRange" }
>;

/** Subset of selection tokens that address judge lines or judge-line folders. */
export type JudgeLineSelectionToken = Exclude<LineSelectionToken, NoiseSelectionToken>;

/** One declared judge-line folder and the lines it owns right now. */
export interface LineSelectionGroup {
  /** Index into the chart's `judgeLineGroup` list. */
  index: number;
  /** Raw chart name; the default folder has an empty name. */
  name: string;
  /** Localized name the user sees; the raw name is the fallback. */
  label?: string;
  /** Member lines in chart order. */
  indices: readonly number[];
}

/** The tokens plus the lines they resolve to after normalization. */
export interface NormalizedLineSelection {
  tokens: LineSelectionToken[];
  lines: number[];
}

/** The noise tokens plus the noise area indices they resolve to after normalization. */
export interface NormalizedNoiseSelection {
  tokens: NoiseSelectionToken[];
  noiseIndices: number[];
}

/** Formatting inputs for a combined judge-line and noise-area expression. */
export interface CombinedExpressionFormatOptions {
  /** Authored judge-line tokens (any embedded noise tokens are used when `noiseTokens` is omitted). */
  readonly lineTokens?: readonly LineSelectionToken[];
  /** Resolved judge-line indices corresponding to `lineTokens`. */
  readonly lines?: readonly number[];
  /** Active judge-line index shown in parentheses; `null` emits `()` for a multi-line union. */
  readonly activeLine?: number | null;
  /** Declared judge-line folder descriptors used when expanding unwritable folder names. */
  readonly groups?: readonly LineSelectionGroup[];
  /** Authored noise-area tokens (`#...`). */
  readonly noiseTokens?: readonly NoiseSelectionToken[];
  /** Resolved noise-area indices corresponding to `noiseTokens`. */
  readonly noiseIndices?: readonly number[];
  /** Active noise-area index shown in parentheses; `null` emits empty `()` for a noise range/union. */
  readonly activeNoise?: number | null;
  /**
   * Append `()` to a multi-area noise segment when no active noise area is set.
   * Defaults to `true` when `activeNoise === null` or when both lines and noise are present.
   */
  readonly showEmptyNoiseAnnotation?: boolean;
  /** Omit the space before `(` (writes `1-3(1)` instead of `1-3 (1)`). Defaults to `true` for combined expressions. */
  readonly compactAnnotation?: boolean;
}

const EMPTY_REMOVE: ReadonlySet<number> = new Set();

/** True when `token` addresses native noise areas rather than judge lines. */
export function isNoiseSelectionToken(token: LineSelectionToken): token is NoiseSelectionToken {
  return token.kind === "noiseAll" || token.kind === "noise" || token.kind === "noiseRange";
}

/** The name a folder token writes and matches: the localized label when set. */
export function lineSelectionGroupName(group: LineSelectionGroup): string {
  return (group.label ?? group.name).trim();
}

/** True when both lists name the same lines in the same order. */
export function sameLineOrder(left: readonly number[], right: readonly number[]): boolean {
  return left.length === right.length && left.every((line, index) => line === right[index]);
}

/** Use one set for every membership test in a resolution pass. */
function availableSetOf(available: ReadonlySet<number> | readonly number[]): ReadonlySet<number> {
  return available instanceof Set ? available : new Set(available);
}

/** Case-insensitive folder lookup key; folder names are unique that way. */
function groupKey(value: string): string {
  return value.trim().toLocaleLowerCase();
}

/** The folder a group token addresses, preferring the written name on a move. */
export function findLineSelectionGroup(
  token: Extract<LineSelectionToken, { kind: "group" }>,
  groups: readonly LineSelectionGroup[],
): LineSelectionGroup | null {
  const wanted = groupKey(token.name);
  const atIndex = groups.find((group) => group.index === token.group) ?? null;
  if (atIndex && groupKey(lineSelectionGroupName(atIndex)) === wanted) {
    return atIndex;
  }
  const byName =
    wanted.length > 0
      ? (groups.find((group) => groupKey(lineSelectionGroupName(group)) === wanted) ?? null)
      : null;
  return byName ?? atIndex;
}

/** Lines one token contributes, in the token's own order. */
function resolveToken(
  token: LineSelectionToken,
  available: ReadonlySet<number>,
  groups: readonly LineSelectionGroup[],
): number[] {
  if (isNoiseSelectionToken(token)) {
    return [];
  }
  if (token.kind === "all") {
    return [...available];
  }
  if (token.kind === "line") {
    return available.has(token.line) ? [token.line] : [];
  }
  if (token.kind === "range") {
    const start = Math.min(token.start, token.end);
    const end = Math.max(token.start, token.end);
    const step = Math.max(1, Math.floor(token.step));
    const lines: number[] = [];
    for (let line = start; line <= end; line += step) {
      if (available.has(line)) {
        lines.push(line);
      }
    }
    return lines;
  }
  const group = findLineSelectionGroup(token, groups);
  return group ? group.indices.filter((line) => available.has(line)) : [];
}

/** Noise area indices one token contributes, in the token's own order. */
function resolveNoiseToken(
  token: LineSelectionToken,
  availableNoise: ReadonlySet<number>,
): number[] {
  if (token.kind === "noiseAll") {
    return [...availableNoise];
  }
  if (token.kind === "noise") {
    return availableNoise.has(token.index) ? [token.index] : [];
  }
  if (token.kind === "noiseRange") {
    const start = Math.min(token.start, token.end);
    const end = Math.max(token.start, token.end);
    const step = Math.max(1, Math.floor(token.step));
    const indices: number[] = [];
    for (let areaIndex = start; areaIndex <= end; areaIndex += step) {
      if (availableNoise.has(areaIndex)) {
        indices.push(areaIndex);
      }
    }
    return indices;
  }
  return [];
}

/** Resolve every noise token as one ordered, duplicate-free noise-area index list. */
export function resolveNoiseSelection(
  tokens: readonly LineSelectionToken[],
  availableNoise: ReadonlySet<number> | readonly number[],
): number[] {
  const known = availableSetOf(availableNoise);
  const indices: number[] = [];
  const seen = new Set<number>();
  for (const token of tokens) {
    for (const areaIndex of resolveNoiseToken(token, known)) {
      if (!seen.has(areaIndex)) {
        seen.add(areaIndex);
        indices.push(areaIndex);
      }
    }
  }
  return indices;
}

/** Resolve every token as one ordered, duplicate-free line list. */
export function resolveLineSelection(
  tokens: readonly LineSelectionToken[],
  available: ReadonlySet<number> | readonly number[],
  groups: readonly LineSelectionGroup[] = [],
): number[] {
  const known = availableSetOf(available);
  const lines: number[] = [];
  const seen = new Set<number>();
  for (const token of tokens) {
    for (const line of resolveToken(token, known, groups)) {
      if (!seen.has(line)) {
        seen.add(line);
        lines.push(line);
      }
    }
  }
  return lines;
}

/**
 * Resolve every token as one ordered sequence, preserving repeated lines.
 *
 * Batch event clones read targets this way: writing one line twice must place
 * two copies on it, and each copy keeps its own sequence index for the time
 * increment and channel distribution. Line selection keeps the union semantics
 * above, where a repeated line names one selected line.
 */
export function resolveLineSequence(
  tokens: readonly LineSelectionToken[],
  available: ReadonlySet<number> | readonly number[],
  groups: readonly LineSelectionGroup[] = [],
): number[] {
  const known = availableSetOf(available);
  return tokens.flatMap((token) => resolveToken(token, known, groups));
}

/**
 * Compact programmatic lines into line and step-1 range tokens.
 *
 * The input order is preserved; only adjacent values become one range. This is
 * the fallback for callers that hold indices instead of an authored expression,
 * never the formatter for text the user typed.
 */
export function tokensFromLines(lines: readonly number[]): LineSelectionToken[] {
  const values = [...new Set(lines.filter((line) => Number.isInteger(line) && line >= 0))];
  const tokens: LineSelectionToken[] = [];
  let index = 0;
  while (index < values.length) {
    let end = index;
    while (end + 1 < values.length && values[end + 1] === values[end] + 1) {
      end += 1;
    }
    tokens.push(
      end === index
        ? { kind: "line", line: values[index] }
        : { kind: "range", start: values[index], end: values[end], step: 1 },
    );
    index = end + 1;
  }
  return tokens;
}

/** Compact programmatic noise area indices into `noise` and step-1 `noiseRange` tokens. */
export function tokensFromNoiseIndices(indices: readonly number[]): NoiseSelectionToken[] {
  const values = [...new Set(indices.filter((index) => Number.isInteger(index) && index >= 0))];
  const tokens: NoiseSelectionToken[] = [];
  let index = 0;
  while (index < values.length) {
    let end = index;
    while (end + 1 < values.length && values[end + 1] === values[end] + 1) {
      end += 1;
    }
    tokens.push(
      end === index
        ? { kind: "noise", index: values[index] }
        : { kind: "noiseRange", start: values[index], end: values[end], step: 1 },
    );
    index = end + 1;
  }
  return tokens;
}

/** The authored noise tokens when they still describe `selection`, else compacted indices. */
export function noiseTokensForSelection(
  tokens: readonly LineSelectionToken[],
  selection: readonly number[],
  availableNoise: ReadonlySet<number> | readonly number[],
): NoiseSelectionToken[] {
  const noiseTokens = tokens.filter(isNoiseSelectionToken);
  return sameLineOrder(resolveNoiseSelection(noiseTokens, availableNoise), selection)
    ? noiseTokens.map((token) => ({ ...token }))
    : tokensFromNoiseIndices(selection);
}

/** The authored tokens when they still describe `selection`, else its lines. */
export function tokensForSelection(
  tokens: readonly LineSelectionToken[],
  selection: readonly number[],
  available: ReadonlySet<number> | readonly number[],
  groups: readonly LineSelectionGroup[] = [],
): LineSelectionToken[] {
  return sameLineOrder(resolveLineSelection(tokens, available, groups), selection)
    ? [...tokens]
    : tokensFromLines(selection);
}

/** Split one range around the removed lines, keeping the original step. */
function splitRange(
  token: Extract<LineSelectionToken, { kind: "range" }>,
  remove: ReadonlySet<number>,
  available: ReadonlySet<number>,
): LineSelectionToken[] {
  const start = Math.min(token.start, token.end);
  const end = Math.max(token.start, token.end);
  const step = Math.max(1, Math.floor(token.step));
  const full: number[] = [];
  const kept: number[] = [];
  let skipped = false;
  for (let line = start; line <= end; line += step) {
    if (!available.has(line)) {
      skipped = true;
      continue;
    }
    full.push(line);
    if (!remove.has(line)) {
      kept.push(line);
    }
  }
  if (!kept.length) {
    return [];
  }
  // No member was touched or missing: keep the written bounds, including a
  // bound that is not itself a step member (`80:119/5` still ends at 115 lines).
  if (!skipped && kept.length === full.length) {
    return [{ kind: "range", start, end, step }];
  }
  const tokens: LineSelectionToken[] = [];
  let runStart = kept[0];
  let previous = kept[0];
  const flush = (): void => {
    tokens.push(
      runStart === previous
        ? { kind: "line", line: runStart }
        : { kind: "range", start: runStart, end: previous, step },
    );
  };
  for (let index = 1; index < kept.length; index += 1) {
    const line = kept[index];
    if (line === previous + step) {
      previous = line;
      continue;
    }
    flush();
    runStart = line;
    previous = line;
  }
  flush();
  return tokens;
}

/** Split one noise range around the removed indices, keeping the original step. */
function splitNoiseRange(
  token: Extract<NoiseSelectionToken, { kind: "noiseRange" }>,
  remove: ReadonlySet<number>,
  availableNoise: ReadonlySet<number>,
): NoiseSelectionToken[] {
  const start = Math.min(token.start, token.end);
  const end = Math.max(token.start, token.end);
  const step = Math.max(1, Math.floor(token.step));
  const full: number[] = [];
  const kept: number[] = [];
  let skipped = false;
  for (let areaIndex = start; areaIndex <= end; areaIndex += step) {
    if (!availableNoise.has(areaIndex)) {
      skipped = true;
      continue;
    }
    full.push(areaIndex);
    if (!remove.has(areaIndex)) {
      kept.push(areaIndex);
    }
  }
  if (!kept.length) {
    return [];
  }
  if (!skipped && kept.length === full.length) {
    return [{ kind: "noiseRange", start, end, step }];
  }
  const tokens: NoiseSelectionToken[] = [];
  let runStart = kept[0];
  let previous = kept[0];
  const flush = (): void => {
    tokens.push(
      runStart === previous
        ? { kind: "noise", index: runStart }
        : { kind: "noiseRange", start: runStart, end: previous, step },
    );
  };
  for (let index = 1; index < kept.length; index += 1) {
    const areaIndex = kept[index];
    if (areaIndex === previous + step) {
      previous = areaIndex;
      continue;
    }
    flush();
    runStart = areaIndex;
    previous = areaIndex;
  }
  flush();
  return tokens;
}

/** Split one noise token around removed and unavailable noise areas. */
function splitNoiseToken(
  token: NoiseSelectionToken,
  remove: ReadonlySet<number>,
  availableNoise: ReadonlySet<number>,
): NoiseSelectionToken[] {
  if (token.kind === "noiseAll") {
    const full = [...availableNoise];
    if (!full.length) {
      return [];
    }
    const kept = full.filter((areaIndex) => !remove.has(areaIndex));
    return kept.length === full.length ? [{ ...token }] : tokensFromNoiseIndices(kept);
  }
  if (token.kind === "noise") {
    return remove.has(token.index) || !availableNoise.has(token.index) ? [] : [{ ...token }];
  }
  return splitNoiseRange(token, remove, availableNoise);
}

/** Split one token around removed and unavailable lines; noise tokens pass through untouched. */
function splitToken(
  token: LineSelectionToken,
  remove: ReadonlySet<number>,
  available: ReadonlySet<number>,
  groups: readonly LineSelectionGroup[],
): LineSelectionToken[] {
  if (isNoiseSelectionToken(token)) {
    return [{ ...token }];
  }
  if (token.kind === "all") {
    const full = [...available];
    if (!full.length) {
      return [];
    }
    const kept = full.filter((line) => !remove.has(line));
    return kept.length === full.length ? [{ ...token }] : tokensFromLines(kept);
  }
  if (token.kind === "line") {
    return remove.has(token.line) || !available.has(token.line) ? [] : [{ ...token }];
  }
  if (token.kind === "range") {
    return splitRange(token, remove, available);
  }
  const group = findLineSelectionGroup(token, groups);
  if (!group) {
    return [];
  }
  const full = group.indices.filter((line) => available.has(line));
  const kept = full.filter((line) => !remove.has(line));
  if (!kept.length) {
    return [];
  }
  if (kept.length === full.length) {
    // A named folder refreshes its written name after a rename. The unnamed
    // default folder keeps the localized label the caller supplied.
    return [
      {
        kind: "group",
        group: group.index,
        name: lineSelectionGroupName(group) || token.name,
      },
    ];
  }
  return tokensFromLines(kept);
}

/** Keep only valid noise tokens and indices against `availableNoise`. */
export function normalizeNoiseSelection(
  tokens: readonly LineSelectionToken[],
  availableNoise: ReadonlySet<number> | readonly number[],
): NormalizedNoiseSelection {
  const known = availableSetOf(availableNoise);
  const normalized = tokens
    .filter(isNoiseSelectionToken)
    .flatMap((token) => splitNoiseToken(token, EMPTY_REMOVE, known));
  return {
    tokens: normalized,
    noiseIndices: resolveNoiseSelection(normalized, known),
  };
}

/** Remove noise-area indices in place, leaving judge-line tokens untouched. */
export function subtractNoiseSelection(
  tokens: readonly LineSelectionToken[],
  removed: readonly number[],
  availableNoise: ReadonlySet<number> | readonly number[],
): LineSelectionToken[] {
  const remove = new Set(removed.filter((index) => Number.isInteger(index) && index >= 0));
  const known = availableSetOf(availableNoise);
  return tokens.flatMap<LineSelectionToken>((token) =>
    isNoiseSelectionToken(token) ? splitNoiseToken(token, remove, known) : [{ ...token }],
  );
}

/**
 * Add a noise-area block after stripping overlapping noise indices, preserving
 * judge-line tokens ahead of the noise tokens.
 */
export function addNoiseSelection(
  tokens: readonly LineSelectionToken[],
  added: readonly number[],
  availableNoise: ReadonlySet<number> | readonly number[],
): LineSelectionToken[] {
  const values = [...new Set(added.filter((index) => Number.isInteger(index) && index >= 0))];
  if (!values.length) {
    return [...tokens];
  }
  const known = availableSetOf(availableNoise);
  const lineTokens = tokens
    .filter((token) => !isNoiseSelectionToken(token))
    .map((token) => ({ ...token }));
  const noiseTokens = [
    ...subtractNoiseSelection(tokens.filter(isNoiseSelectionToken), values, known).filter(
      isNoiseSelectionToken,
    ),
    ...tokensFromNoiseIndices(values),
  ]
    .map((token, index) => ({
      token,
      index,
      firstIndex: resolveNoiseToken(token, known)[0] ?? Number.POSITIVE_INFINITY,
    }))
    .sort((left, right) => left.firstIndex - right.firstIndex || left.index - right.index)
    .map(({ token }) => token);
  return [...lineTokens, ...noiseTokens];
}

/** Keep only valid tokens and lines, refreshing folder names from `groups`. */
export function normalizeLineSelection(
  tokens: readonly LineSelectionToken[],
  available: ReadonlySet<number> | readonly number[],
  groups: readonly LineSelectionGroup[] = [],
): NormalizedLineSelection {
  const known = availableSetOf(available);
  const normalized = tokens.flatMap((token) => splitToken(token, EMPTY_REMOVE, known, groups));
  return {
    tokens: normalized,
    lines: resolveLineSelection(normalized, known, groups),
  };
}

/** Remove a set of lines, splitting every affected token where it stands. */
export function subtractLineSelection(
  tokens: readonly LineSelectionToken[],
  removed: readonly number[],
  available: ReadonlySet<number> | readonly number[],
  groups: readonly LineSelectionGroup[] = [],
): LineSelectionToken[] {
  const remove = new Set(removed.filter((line) => Number.isInteger(line) && line >= 0));
  const known = availableSetOf(available);
  return tokens.flatMap((token) => splitToken(token, remove, known, groups));
}

/**
 * Add a block after removing its lines from the existing tokens.
 *
 * The new block is inserted by its first line, so overlapping block additions
 * keep the written expression in list order while preserving token boundaries.
 */
export function addLineSelection(
  tokens: readonly LineSelectionToken[],
  added: readonly number[],
  available: ReadonlySet<number> | readonly number[],
  groups: readonly LineSelectionGroup[] = [],
): LineSelectionToken[] {
  const values = [...new Set(added.filter((line) => Number.isInteger(line) && line >= 0))];
  if (!values.length) {
    return [...tokens];
  }
  const known = availableSetOf(available);
  const combined = [
    ...subtractLineSelection(tokens, values, known, groups),
    ...tokensFromLines(values),
  ];
  return combined
    .map((token, index) => ({
      token,
      index,
      firstLine: resolveToken(token, known, groups)[0] ?? Number.POSITIVE_INFINITY,
    }))
    .sort((left, right) => left.firstLine - right.firstLine || left.index - right.index)
    .map(({ token }) => token);
}

/**
 * Add one folder: strip its members from the existing tokens, then append the
 * folder token itself at the end. An empty folder adds nothing.
 */
export function addGroupSelection(
  tokens: readonly LineSelectionToken[],
  group: LineSelectionGroup,
  available: ReadonlySet<number> | readonly number[],
  groups: readonly LineSelectionGroup[] = [],
): LineSelectionToken[] {
  const known = availableSetOf(available);
  const members = group.indices.filter((line) => known.has(line));
  if (!members.length) {
    return [...tokens];
  }
  return [
    ...subtractLineSelection(tokens, members, known, groups),
    { kind: "group", group: group.index, name: lineSelectionGroupName(group) },
  ];
}

/**
 * Whether a folder name fits in one comma-delimited token.
 *
 * Numeric and range-looking names are allowed: the parser matches a declared
 * folder before a number or range, so `3` and `0-2` round-trip as folder names.
 * A comma or parenthesis cannot be written because those separate tokens and
 * carry the active-line annotation; folder creation and rename strip them, so
 * only an imported chart can still hold one.
 */
function isWritableGroupName(name: string): boolean {
  return (
    name.length > 0 &&
    name === name.trim() &&
    !name.startsWith("#") &&
    !isReservedLineGroupName(name) &&
    !/[，,()（）\r\n]/u.test(name)
  );
}

/** Write only the noise-area tokens (`#...`) back as comma-delimited text. */
export function formatNoiseSelectionTokens(tokens: readonly LineSelectionToken[]): string {
  const parts: string[] = [];
  for (const token of tokens) {
    if (token.kind === "noiseAll") {
      parts.push(`#${MULTI_LINE_ALL_KEYWORD}`);
      continue;
    }
    if (token.kind === "noise") {
      parts.push(`#${token.index}`);
      continue;
    }
    if (token.kind === "noiseRange") {
      if (token.start === token.end) {
        parts.push(`#${token.start}`);
      } else if (token.step === 1) {
        parts.push(`#${token.start}-${token.end}`);
      } else {
        parts.push(`#${token.start}:${token.end}/${token.step}`);
      }
    }
  }
  return parts.join(",");
}

/**
 * Write tokens back as text, one written piece per token.
 *
 * Adjacent tokens are never merged. A folder whose name contains a comma,
 * parenthesis, or leading `#` is expanded to the lines it currently owns so the
 * result still parses to the same selection. When both judge-line and
 * noise-area tokens are present, the two sections are separated by a single
 * space (`1-3 #2-4`).
 */
export function formatLineSelectionTokens(
  tokens: readonly LineSelectionToken[],
  groups: readonly LineSelectionGroup[] = [],
): string {
  const lineParts: string[] = [];
  const noiseTokens: NoiseSelectionToken[] = [];
  for (const token of tokens) {
    if (isNoiseSelectionToken(token)) {
      noiseTokens.push(token);
      continue;
    }
    if (token.kind === "all") {
      lineParts.push(MULTI_LINE_ALL_KEYWORD);
      continue;
    }
    if (token.kind === "line") {
      lineParts.push(String(token.line));
      continue;
    }
    if (token.kind === "range") {
      if (token.start === token.end) {
        lineParts.push(String(token.start));
      } else if (token.step === 1) {
        lineParts.push(`${token.start}-${token.end}`);
      } else {
        lineParts.push(`${token.start}:${token.end}/${token.step}`);
      }
      continue;
    }
    if (isWritableGroupName(token.name)) {
      lineParts.push(token.name);
      continue;
    }
    const group = findLineSelectionGroup(token, groups);
    if (group) {
      for (const lineToken of tokensFromLines(group.indices)) {
        lineParts.push(formatLineSelectionTokens([lineToken], groups));
      }
    }
  }
  const lineText = lineParts.join(",");
  const noiseText = formatNoiseSelectionTokens(noiseTokens);
  if (lineText && noiseText) {
    const separator = /\s/u.test(lineText) ? ", " : " ";
    return `${lineText}${separator}${noiseText}`;
  }
  return lineText || noiseText;
}

/**
 * The text a field shows: the authored expression plus the active-line
 * annotation while more than one line is selected.
 */
export function formatLineSelectionExpression(
  tokens: readonly LineSelectionToken[],
  lines: readonly number[],
  activeLine: number,
  groups: readonly LineSelectionGroup[] = [],
): string {
  const text = formatLineSelectionTokens(tokens, groups);
  if (!text || lines.length <= 1) {
    return text;
  }
  const active = Number.isInteger(activeLine) && activeLine >= 0 ? activeLine : lines[0];
  return `${text} (${active})`;
}

/**
 * Format a combined judge-line and noise-area expression such as
 * `"1-3(1) #2-4()"`, `"1-3 (1)"`, `"#2-4(3)"`, or `"#0"`.
 */
export function formatCombinedExpression(options: CombinedExpressionFormatOptions): string {
  const rawLineTokens = options.lineTokens ?? [];
  const judgeTokens = rawLineTokens.filter((token) => !isNoiseSelectionToken(token));
  const noiseTokens: readonly NoiseSelectionToken[] =
    options.noiseTokens ?? rawLineTokens.filter(isNoiseSelectionToken);
  const lineBase = formatLineSelectionTokens(judgeTokens, options.groups ?? []);
  const noiseBase = formatNoiseSelectionTokens(noiseTokens);
  const hasBoth = Boolean(lineBase && noiseBase);
  const compact = options.compactAnnotation ?? (hasBoth || Boolean(noiseBase));
  const gap = compact ? "" : " ";

  let lineSegment = lineBase;
  if (lineBase) {
    const lineCount = options.lines?.length ?? 0;
    const activeLine = options.activeLine;
    if (lineCount > 1) {
      if (typeof activeLine === "number" && Number.isInteger(activeLine) && activeLine >= 0) {
        lineSegment = `${lineBase}${gap}(${activeLine})`;
      } else if (activeLine === null) {
        lineSegment = `${lineBase}${gap}()`;
      } else if (options.lines && options.lines.length > 0) {
        lineSegment = `${lineBase}${gap}(${options.lines[0]})`;
      }
    }
  }

  let noiseSegment = noiseBase;
  if (noiseBase) {
    const noiseCount = options.noiseIndices?.length ?? 0;
    const activeNoise = options.activeNoise;
    const emitEmpty =
      options.showEmptyNoiseAnnotation ?? (activeNoise === null || (hasBoth && noiseCount > 1));
    if (typeof activeNoise === "number" && Number.isInteger(activeNoise) && activeNoise >= 0) {
      if (noiseCount > 1) {
        noiseSegment = `${noiseBase}${gap}(${activeNoise})`;
      }
    } else if (emitEmpty && (noiseCount > 1 || activeNoise === null)) {
      noiseSegment = `${noiseBase}${gap}()`;
    }
  }

  if (lineSegment && noiseSegment) {
    const separator = /\s/u.test(lineBase) ? ", " : " ";
    return `${lineSegment}${separator}${noiseSegment}`;
  }
  return lineSegment || noiseSegment;
}
