/**
 * Single source of truth for noise-area `readyFlash` resolution and beat/second conversion.
 *
 * `BlockAreaInterval.readyFlash` is always persisted as seconds (`number`) or
 * `boolean` (never as a private beat field). Beat conversions integrate backward
 * from each interval's own `startTime` against the chart's piecewise-linear
 * `TempoGrid`, quantizing display values to the 1/128 beat grid while recognizing
 * exact triplet denominators (`{3, 6, 12, 24}`).
 */
import type { TempoGrid } from "../editing/editGrid.ts";
import {
  beatFromBigFraction,
  beatFromFraction,
  beatValue,
  compareBeats,
  isDenseBeat,
  subtractBeats,
  type Beat,
} from "../timing/beat.ts";
import { partsFromText, partsOf, type BeatPartsRules, type Parts } from "../timing/beatParts.ts";
import { DEFAULT_NOISE_READY_FLASH } from "./blockAreaFactory.ts";

/** Canonical beat quantization grid denominator for ready-flash duration display. */
export const READY_FLASH_BEAT_PRECISION = 128;

/** Triplet denominators recognized as exact before falling back to the 1/128 grid. */
const DEFAULT_EXACT_DENOMINATORS: readonly number[] = Object.freeze([3, 6, 12, 24]);

/** Default beat tolerance under which a quantized beat is treated as exact. */
const DEFAULT_QUANTIZE_TOLERANCE = 1e-5;

/** Zero-duration beat sentinel. */
const ZERO_BEAT: Beat = [0, 0, 1];

/** Microsecond rounding scale for stored ready-flash seconds. */
const SECONDS_ROUND_SCALE = 1_000_000;

/** Result of converting a stored `readyFlash` value to a beat duration at `startTime`. */
export interface ReadyFlashBeatConversion {
  readonly enabled: boolean;
  readonly seconds: number;
  readonly rawBeats: number;
  readonly beat: Beat;
  readonly approximate: boolean;
  readonly clipsBeforeChartStart: boolean;
}

/** Optional quantization controls for {@link readyFlashSecondsToBeat}. */
export interface ReadyFlashBeatOptions {
  /** Primary grid denominator; defaults to {@link READY_FLASH_BEAT_PRECISION} (128). */
  readonly precision?: number;
  /** Exact denominators checked when off the primary grid; defaults to `[3, 6, 12, 24]`. */
  readonly exactDenominators?: readonly number[];
  /** Maximum beat discrepancy considered exact; defaults to `1e-5`. */
  readonly tolerance?: number;
}

/** Exact rational parsed from one numeric text token. */
interface TextFraction {
  readonly numerator: bigint;
  readonly denominator: bigint;
}

/** Parse one numeric token (`3`, `0.5`, `.25`, `3.`) into an exact BigInt fraction. */
function parseUnsignedFraction(text: string): TextFraction | null {
  const match = /^(\d*)(?:\.(\d*))?$/.exec(text.trim());
  if (!match) {
    return null;
  }
  const [, digits = "", fraction = ""] = match;
  if (!digits && !fraction) {
    return null;
  }
  const denominator = 10n ** BigInt(fraction.length);
  const numerator =
    (digits ? BigInt(digits) : 0n) * denominator + (fraction ? BigInt(fraction) : 0n);
  return { numerator, denominator };
}

/**
 * Resolve any raw `readyFlash` value to its effective lead duration in seconds.
 *
 * `true` and `undefined` resolve to `DEFAULT_NOISE_READY_FLASH` (`0.5`);
 * `false`, non-positive numbers, and non-finite or malformed values resolve to `0`.
 * Positive finite numbers are returned verbatim without `round3` truncation.
 */
export function resolveReadyFlashSeconds(raw: unknown): number {
  if (raw === undefined || raw === true) {
    return DEFAULT_NOISE_READY_FLASH;
  }
  if (raw === false) {
    return 0;
  }
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw;
  }
  return 0;
}

/**
 * Validate and normalize a ready-flash duration in seconds to microsecond (`round6`) precision.
 *
 * Strips `-0` and preserves sub-microsecond positive inputs verbatim so a positive
 * beat duration at extreme BPM never collapses silently to `0`.
 */
export function normalizeReadyFlashSeconds(seconds: number): number {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) {
    throw new Error("Ready flash seconds must be a finite non-negative number.");
  }
  if (seconds === 0) {
    return 0;
  }
  const rounded = Math.round(seconds * SECONDS_ROUND_SCALE) / SECONDS_ROUND_SCALE;
  if (rounded === 0) {
    return seconds;
  }
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Quantize a non-negative beat duration onto the 1/128 grid with exact triplet recognition. */
function quantizeReadyFlashBeat(
  rawBeats: number,
  precision: number,
  exactDenominators: readonly number[],
  tolerance: number,
): { readonly beat: Beat; readonly approximate: boolean } {
  if (rawBeats <= 0) {
    return { beat: [0, 0, 1], approximate: false };
  }
  const gridTicks = Math.round(rawBeats * precision);
  const gridError = Math.abs(rawBeats - gridTicks / precision);
  if (gridError <= tolerance) {
    return {
      beat: beatFromFraction(gridTicks, precision),
      approximate: false,
    };
  }
  for (const denominator of exactDenominators) {
    if (!Number.isSafeInteger(denominator) || denominator <= 0) {
      continue;
    }
    const ticks = Math.round(rawBeats * denominator);
    if (ticks > 0 && Math.abs(rawBeats - ticks / denominator) <= tolerance) {
      return {
        beat: beatFromFraction(ticks, denominator),
        approximate: false,
      };
    }
  }
  return {
    beat: beatFromFraction(gridTicks, precision),
    approximate: gridError > tolerance,
  };
}

/**
 * Convert a stored `readyFlash` value to its equivalent beat lead before `startTime`.
 *
 * Integrates strictly backward from `startTime` through `tempo`, so BPM changes
 * inside the flash lead window match the timeline's amber ready strip exactly.
 * Does not mutate chart state or introduce any persisted beat field.
 */
export function readyFlashSecondsToBeat(
  tempo: TempoGrid,
  startTime: Beat,
  raw: unknown,
  options?: ReadyFlashBeatOptions,
): ReadyFlashBeatConversion {
  if (!isDenseBeat(startTime)) {
    throw new Error("Invalid interval startTime: expected a valid beat tuple.");
  }
  const seconds = resolveReadyFlashSeconds(raw);
  if (seconds <= 0) {
    return {
      enabled: false,
      seconds: 0,
      rawBeats: 0,
      beat: [0, 0, 1],
      approximate: false,
      clipsBeforeChartStart: false,
    };
  }
  const precision =
    options?.precision !== undefined &&
    Number.isSafeInteger(options.precision) &&
    options.precision > 0
      ? options.precision
      : READY_FLASH_BEAT_PRECISION;
  const exactDenominators = options?.exactDenominators ?? DEFAULT_EXACT_DENOMINATORS;
  const tolerance =
    options?.tolerance !== undefined && Number.isFinite(options.tolerance) && options.tolerance >= 0
      ? options.tolerance
      : DEFAULT_QUANTIZE_TOLERANCE;

  const startBeat = beatValue(startTime);
  const startSeconds = tempo.seconds(startTime);
  const flashStartSeconds = startSeconds - seconds;
  const clipsBeforeChartStart = flashStartSeconds < -1e-9;
  const flashStartBeat = tempo.beat(flashStartSeconds);
  const rawBeats = Math.max(0, startBeat - flashStartBeat);
  const { beat, approximate } = quantizeReadyFlashBeat(
    rawBeats,
    precision,
    exactDenominators,
    tolerance,
  );
  return {
    enabled: true,
    seconds,
    rawBeats,
    beat,
    approximate,
    clipsBeforeChartStart,
  };
}

/**
 * Convert a non-negative beat lead duration before `startTime` into normalized seconds.
 *
 * Returns `0` for a zero beat lead. For positive beats, integrates backward from
 * `startTime` using exact BigInt beat subtraction (`startTime - leadBeat`) and
 * normalizes with {@link normalizeReadyFlashSeconds}.
 */
export function readyFlashBeatToSeconds(tempo: TempoGrid, startTime: Beat, leadBeat: Beat): number {
  if (!isDenseBeat(startTime)) {
    throw new Error("Invalid interval startTime: expected a valid beat tuple.");
  }
  if (!isDenseBeat(leadBeat) || compareBeats(leadBeat, ZERO_BEAT) < 0) {
    throw new Error("Invalid ready-flash lead beat: expected a non-negative beat tuple.");
  }
  if (compareBeats(leadBeat, ZERO_BEAT) === 0) {
    return 0;
  }
  const flashStartBeat = subtractBeats(startTime, leadBeat);
  const startSeconds = tempo.seconds(startTime);
  const flashStartSeconds = tempo.seconds(flashStartBeat);
  const delta = startSeconds - flashStartSeconds;
  if (!Number.isFinite(delta) || delta <= 0) {
    throw new Error("Ready-flash lead beat produced a non-positive duration.");
  }
  return normalizeReadyFlashSeconds(delta);
}

/** Reduce non-negative duration box parts without clamping negative values to zero. */
function reduceDurationParts(parts: Parts): Beat | null {
  const wholeText = parts[0].trim();
  const numText = parts[1].trim();
  const denText = parts[2].trim();
  if (wholeText.startsWith("-") || numText.startsWith("-") || denText.startsWith("-")) {
    return null;
  }
  const whole = parseUnsignedFraction(wholeText);
  if (!whole) {
    return null;
  }
  try {
    if (wholeText.includes(".")) {
      return beatFromBigFraction(whole.numerator, whole.denominator);
    }
    const numerator = parseUnsignedFraction(numText);
    const denominator = parseUnsignedFraction(denText);
    if (!numerator || !denominator || denominator.numerator <= 0n) {
      return null;
    }
    return beatFromBigFraction(
      whole.numerator * numerator.denominator * denominator.numerator +
        numerator.numerator * denominator.denominator * whole.denominator,
      whole.denominator * numerator.denominator * denominator.numerator,
    );
  } catch {
    return null;
  }
}

/** Read non-negative integer duration box parts without reducing, rejecting negatives. */
function preserveDurationParts(parts: Parts): Beat | null {
  const wholeText = parts[0].trim();
  const numText = parts[1].trim();
  const denText = parts[2].trim();
  if (wholeText.startsWith("-") || numText.startsWith("-") || denText.startsWith("-")) {
    return null;
  }
  const whole = parseUnsignedFraction(wholeText);
  const numerator = parseUnsignedFraction(numText);
  const denominator = parseUnsignedFraction(denText);
  if (
    !whole ||
    !numerator ||
    !denominator ||
    whole.denominator !== 1n ||
    numerator.denominator !== 1n ||
    denominator.denominator !== 1n ||
    denominator.numerator <= 0n
  ) {
    return reduceDurationParts(parts);
  }
  const raw: Beat = [
    Number(whole.numerator),
    Number(numerator.numerator),
    Number(denominator.numerator),
  ];
  return raw.every(Number.isSafeInteger) ? raw : null;
}

/**
 * Duration-safe `BeatField` box rules that reject negative inputs (`null`) instead
 * of clamping them silently to `0:0/1`.
 */
export const BEAT_DURATION_PARTS_RULES: BeatPartsRules = {
  partsOf,
  reduce: reduceDurationParts,
  preserve: preserveDurationParts,
  parseShorthand(text: string): Parts | null {
    const parsed = partsFromText(text);
    if (!parsed || parsed.some((token) => token.trim().startsWith("-"))) {
      return null;
    }
    return parsed;
  },
};

/**
 * Parse a user-entered ready-flash beat duration string into a reduced non-negative `Beat`.
 *
 * Accepts fractions (`1/2`, `1/128`), integers and decimals (`0`, `1`, `0.5`),
 * and full beat triples (`0:1/4`, `1:1/2`, `1,1,4`, `1 1 4`). Rejects negative
 * values, zero/negative denominators, and malformed text by returning `null`.
 */
export function parseReadyFlashBeatInput(text: string): Beat | null {
  if (typeof text !== "string") {
    return null;
  }
  const trimmed = text.trim();
  if (!trimmed || trimmed.includes("-")) {
    return null;
  }
  const shorthand = BEAT_DURATION_PARTS_RULES.parseShorthand(trimmed);
  if (shorthand) {
    return reduceDurationParts(shorthand);
  }
  const slashMatch = /^(\d*(?:\.\d*)?)\s*\/\s*(\d*(?:\.\d*)?)$/.exec(trimmed);
  if (slashMatch) {
    return reduceDurationParts(["0", slashMatch[1], slashMatch[2]]);
  }
  const scalar = parseUnsignedFraction(trimmed);
  if (!scalar) {
    return null;
  }
  try {
    return beatFromBigFraction(scalar.numerator, scalar.denominator);
  } catch {
    return null;
  }
}

/** Format a non-negative beat duration concisely (`0`, `1`, `1/2`, `1:1/4`). */
export function formatReadyFlashBeat(beat: readonly number[]): string {
  if (!isDenseBeat(beat)) {
    return "0";
  }
  const [whole, numerator, denominator] = beat;
  if (numerator === 0) {
    return String(whole);
  }
  if (whole === 0) {
    return `${numerator}/${denominator}`;
  }
  return `${whole}:${numerator}/${denominator}`;
}
