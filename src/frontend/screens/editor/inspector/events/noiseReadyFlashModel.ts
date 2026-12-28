/**
 * Pure presentation model and session-local unit preference for `NoiseReadyFlashControl`.
 *
 * Kept React-free so Node tests can exercise cross-BPM multi-selection summaries,
 * draft preview equivalence, and bilingual formatting directly while the paired
 * `.tsx` component owns DOM focus, keyboard, and wheel gestures.
 */
import type { TempoGrid } from "../../../../../core/global/chart/editing/editGrid.ts";
import {
  compareBeats,
  isDenseBeat,
  type Beat,
} from "../../../../../core/global/chart/timing/beat.ts";
import {
  formatReadyFlashBeat,
  normalizeReadyFlashSeconds,
  parseReadyFlashBeatInput,
  readyFlashBeatToSeconds,
  readyFlashSecondsToBeat,
  resolveReadyFlashSeconds,
  type ReadyFlashBeatConversion,
} from "../../../../../core/global/chart/noise/readyFlash.ts";
import { createValue } from "../../../../../core/state/values.ts";
import { getLanguage, tRaw, type MessageParams } from "../../../../../i18n/index.ts";

/** Active display/input unit for the ready-flash duration control. */
export type ReadyFlashUnit = "seconds" | "beats";

/** One interval or legacy noise-active event edited by `NoiseReadyFlashControl`. */
export interface ReadyFlashEntry {
  readonly startTime: Beat;
  readonly readyFlash?: number | boolean | undefined;
}

/** Tri-state summary across one or more selected ready-flash entries. */
export interface ReadyFlashSummary {
  readonly toggleState: "all-on" | "all-off" | "mixed";
  readonly enabledCount: number;
  readonly totalCount: number;
  readonly beatAvailable: boolean;
  readonly sharedSeconds: number | null;
  readonly minSeconds: number | null;
  readonly maxSeconds: number | null;
  readonly sharedBeat: Beat | null;
  readonly sharedBeatApproximate: boolean;
  readonly minBeat: Beat | null;
  readonly maxBeat: Beat | null;
  readonly anyClipsBeforeStart: boolean;
  readonly representativePositiveSeconds: number | null;
}

/** Formatted equivalence text shown inside `FieldRow.footer`. */
export interface ReadyFlashFooterHint {
  readonly text: string;
  readonly warning: boolean;
}

const ZERO_BEAT: Beat = [0, 0, 1];
const SECONDS_EPSILON = 1e-9;

const readyFlashUnitCell = createValue<ReadyFlashUnit>({ initial: "seconds" });

/** Read the session-shared ready-flash input unit preference (`"seconds" | "beats"`). */
export function getReadyFlashUnit(): ReadyFlashUnit {
  return readyFlashUnitCell.get();
}

/** Set the session-shared ready-flash input unit preference without mutating chart data. */
export function setReadyFlashUnit(unit: ReadyFlashUnit): void {
  readyFlashUnitCell.set(unit);
}

/** Subscribe to changes of the session-shared ready-flash input unit preference. */
export function subscribeReadyFlashUnit(listener: () => void): () => void {
  return readyFlashUnitCell.subscribe(listener);
}

/** Pending i18n keys queued for `@i18n-wave2`; resolved from catalog when merged. */
export const READY_FLASH_PENDING_I18N_KEYS = {
  durationLabel: "editorPanels.noiseTimeline.inspector.readyFlashDuration",
  unitAria: "editorPanels.noiseTimeline.inspector.readyFlashUnit",
  unitSeconds: "editorPanels.noiseTimeline.inspector.readyFlashUnitSeconds",
  unitBeats: "editorPanels.noiseTimeline.inspector.readyFlashUnitBeats",
  eqBeats: "editorPanels.noiseTimeline.inspector.readyFlashEqBeats",
  approxBeats: "editorPanels.noiseTimeline.inspector.readyFlashApproxBeats",
  eqSeconds: "editorPanels.noiseTimeline.inspector.readyFlashEqSeconds",
  approxSeconds: "editorPanels.noiseTimeline.inspector.readyFlashApproxSeconds",
  beatRange: "editorPanels.noiseTimeline.inspector.readyFlashBeatRange",
  secondsRange: "editorPanels.noiseTimeline.inspector.readyFlashSecondsRange",
  sameBeatDiffSeconds: "editorPanels.noiseTimeline.inspector.readyFlashSameBeatDiffSeconds",
  perIntervalBpmHint: "editorPanels.noiseTimeline.inspector.readyFlashPerIntervalBpmHint",
  mixedEnabledCount: "editorPanels.noiseTimeline.inspector.readyFlashMixedEnabledCount",
  offState: "editorPanels.noiseTimeline.inspector.readyFlashOff",
  clipsBeforeStart: "editorPanels.noiseTimeline.inspector.readyFlashClipsStart",
  beatTip: "editorPanels.noiseTimeline.inspector.readyFlashBeatTip",
  invalidSeconds: "editorPanels.noiseTimeline.inspector.readyFlashInvalidSeconds",
  invalidBeat: "editorPanels.noiseTimeline.inspector.readyFlashInvalidBeat",
} as const;

/** Identifier for one ready-flash copy entry in {@link READY_FLASH_PENDING_I18N_KEYS}. */
export type ReadyFlashCopyId = keyof typeof READY_FLASH_PENDING_I18N_KEYS;

const FALLBACK_COPY: Record<ReadyFlashCopyId, { readonly en: string; readonly zh: string }> = {
  durationLabel: { en: "Flash lead", zh: "预闪时长" },
  unitAria: { en: "Flash lead unit", zh: "预闪时长单位" },
  unitSeconds: { en: "s", zh: "秒" },
  unitBeats: { en: "beat", zh: "拍" },
  eqBeats: { en: "= {value} beat", zh: "= {value} 拍" },
  approxBeats: { en: "≈ {value} beat", zh: "≈ {value} 拍" },
  eqSeconds: { en: "= {value} s", zh: "= {value} 秒" },
  approxSeconds: { en: "≈ {value} s", zh: "≈ {value} 秒" },
  beatRange: { en: "≈ {min}–{max} beat", zh: "≈ {min} ～ {max} 拍" },
  secondsRange: { en: "{min}–{max} s", zh: "{min} ～ {max} 秒" },
  sameBeatDiffSeconds: { en: "Varies (s) · all {value} beat", zh: "秒数不同 · 均为 {value} 拍" },
  perIntervalBpmHint: {
    en: "Converted per interval BPM",
    zh: "按各段开头 BPM 换算为秒",
  },
  mixedEnabledCount: { en: "{enabled}/{total} enabled", zh: "{enabled}/{total} 段已开启" },
  offState: { en: "Off", zh: "已关闭" },
  clipsBeforeStart: { en: "Starts before beat 0", zh: "早于 0 拍" },
  beatTip: {
    en: "Converted by BPM at interval start (e.g. 1/4, 1:1/2, up to 1/128 beat). Saved as seconds.",
    zh: "按这段区间开头的 BPM 换算，可输分数（如 1/4、1:1/2），最细 1/128 拍；实际仍存为秒。",
  },
  invalidSeconds: {
    en: "Enter 0 or a positive number of seconds.",
    zh: "请输入 0 或更大的秒数。",
  },
  invalidBeat: {
    en: "Enter a valid beat duration, e.g. 1/2, 0.5, or 1:1/4.",
    zh: "请输入有效拍数，例如 1/2、0.5 或 1:1/4。",
  },
};

/** Resolve a ready-flash UI string via the active catalog, falling back to bilingual copy. */
export function readyFlashText(id: ReadyFlashCopyId, params?: MessageParams): string {
  const key = READY_FLASH_PENDING_I18N_KEYS[id];
  const translated = tRaw(key, params);
  if (translated !== key) {
    return translated;
  }
  const template = getLanguage() === "zh" ? FALLBACK_COPY[id].zh : FALLBACK_COPY[id].en;
  if (!params) {
    return template;
  }
  return template.replace(/\{(\w+)\}/gu, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
}

/** Format a non-negative seconds value cleanly up to 6 decimals without trailing zeros. */
export function formatReadyFlashSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return "0";
  }
  const normalized = normalizeReadyFlashSeconds(seconds);
  if (normalized < 1e-6) {
    return String(normalized);
  }
  return normalized.toFixed(6).replace(/\.?0+$/u, "");
}

/** Safely convert one entry's seconds to beat lead; returns `null` when tempo/beat is unusable. */
export function safeConvertReadyFlashToBeat(
  tempo: TempoGrid | null,
  startTime: Beat,
  raw: unknown,
): ReadyFlashBeatConversion | null {
  if (!tempo || !isDenseBeat(startTime)) {
    return null;
  }
  try {
    return readyFlashSecondsToBeat(tempo, startTime, raw);
  } catch {
    return null;
  }
}

/**
 * Aggregate ready-flash states across one or more selected intervals.
 *
 * Handles cross-BPM multi-selection cleanly: equal seconds across different BPMs
 * produce a beat range (`sharedBeat = null`, `minBeat..maxBeat`), while different
 * seconds that correspond to the same beat still expose `sharedBeat`.
 */
export function summarizeReadyFlashEntries(
  entries: readonly ReadyFlashEntry[],
  tempo: TempoGrid | null,
): ReadyFlashSummary {
  const totalCount = entries.length;
  if (totalCount === 0) {
    return {
      toggleState: "all-off",
      enabledCount: 0,
      totalCount: 0,
      beatAvailable: false,
      sharedSeconds: null,
      minSeconds: null,
      maxSeconds: null,
      sharedBeat: null,
      sharedBeatApproximate: false,
      minBeat: null,
      maxBeat: null,
      anyClipsBeforeStart: false,
      representativePositiveSeconds: null,
    };
  }

  let enabledCount = 0;
  let beatAvailable = Boolean(tempo);
  let sharedSeconds: number | null = null;
  let secondsMismatch = false;
  let minSeconds: number | null = null;
  let maxSeconds: number | null = null;
  let sharedBeat: Beat | null = null;
  let beatMismatch = false;
  let sharedBeatApproximate = false;
  let minBeat: Beat | null = null;
  let maxBeat: Beat | null = null;
  let anyClipsBeforeStart = false;
  let representativePositiveSeconds: number | null = null;

  for (const entry of entries) {
    const seconds = resolveReadyFlashSeconds(entry.readyFlash);
    const enabled = seconds > 0;
    if (beatAvailable) {
      const probe = safeConvertReadyFlashToBeat(tempo, entry.startTime, enabled ? seconds : 0.5);
      if (!probe) {
        beatAvailable = false;
      } else if (enabled) {
        if (probe.clipsBeforeChartStart) {
          anyClipsBeforeStart = true;
        }
        if (probe.approximate) {
          sharedBeatApproximate = true;
        }
        if (sharedBeat === null && !beatMismatch) {
          sharedBeat = probe.beat;
        } else if (sharedBeat !== null && compareBeats(sharedBeat, probe.beat) !== 0) {
          sharedBeat = null;
          beatMismatch = true;
        }
        if (minBeat === null || compareBeats(probe.beat, minBeat) < 0) {
          minBeat = probe.beat;
        }
        if (maxBeat === null || compareBeats(probe.beat, maxBeat) > 0) {
          maxBeat = probe.beat;
        }
      }
    }
    if (!enabled) {
      continue;
    }
    enabledCount += 1;
    if (representativePositiveSeconds === null) {
      representativePositiveSeconds = seconds;
    }
    if (sharedSeconds === null && !secondsMismatch) {
      sharedSeconds = seconds;
    } else if (sharedSeconds !== null && Math.abs(sharedSeconds - seconds) > SECONDS_EPSILON) {
      sharedSeconds = null;
      secondsMismatch = true;
    }
    if (minSeconds === null || seconds < minSeconds) {
      minSeconds = seconds;
    }
    if (maxSeconds === null || seconds > maxSeconds) {
      maxSeconds = seconds;
    }
  }

  if (!beatAvailable) {
    sharedBeat = null;
    sharedBeatApproximate = false;
    minBeat = null;
    maxBeat = null;
    anyClipsBeforeStart = false;
  }

  const toggleState =
    enabledCount === 0 ? "all-off" : enabledCount === totalCount ? "all-on" : "mixed";

  return {
    toggleState,
    enabledCount,
    totalCount,
    beatAvailable,
    sharedSeconds: toggleState === "all-on" ? sharedSeconds : null,
    minSeconds,
    maxSeconds,
    sharedBeat: toggleState === "all-on" ? sharedBeat : null,
    sharedBeatApproximate: toggleState === "all-on" && sharedBeat !== null && sharedBeatApproximate,
    minBeat,
    maxBeat,
    anyClipsBeforeStart: toggleState !== "all-off" && anyClipsBeforeStart,
    representativePositiveSeconds,
  };
}

/** Preview a draft seconds value across all entries to render live beat equivalence. */
export function previewSecondsDraftFooter(
  rawDraft: string,
  entries: readonly ReadyFlashEntry[],
  tempo: TempoGrid | null,
): ReadyFlashFooterHint | null {
  const trimmed = rawDraft.trim();
  if (!trimmed || !tempo) {
    return null;
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return null;
  }
  if (parsed === 0) {
    return { text: readyFlashText("offState"), warning: false };
  }
  const normalized = normalizeReadyFlashSeconds(parsed);
  let sharedBeat: Beat | null = null;
  let mismatch = false;
  let anyApprox = false;
  let minBeat: Beat | null = null;
  let maxBeat: Beat | null = null;
  let anyClips = false;

  for (const entry of entries) {
    const conv = safeConvertReadyFlashToBeat(tempo, entry.startTime, normalized);
    if (!conv) {
      return null;
    }
    if (conv.approximate) {
      anyApprox = true;
    }
    if (conv.clipsBeforeChartStart) {
      anyClips = true;
    }
    if (sharedBeat === null && !mismatch) {
      sharedBeat = conv.beat;
    } else if (sharedBeat !== null && compareBeats(sharedBeat, conv.beat) !== 0) {
      sharedBeat = null;
      mismatch = true;
    }
    if (minBeat === null || compareBeats(conv.beat, minBeat) < 0) {
      minBeat = conv.beat;
    }
    if (maxBeat === null || compareBeats(conv.beat, maxBeat) > 0) {
      maxBeat = conv.beat;
    }
  }

  let text = "";
  if (sharedBeat !== null) {
    text = readyFlashText(anyApprox ? "approxBeats" : "eqBeats", {
      value: formatReadyFlashBeat(sharedBeat),
    });
  } else if (minBeat !== null && maxBeat !== null) {
    text = readyFlashText("beatRange", {
      min: formatReadyFlashBeat(minBeat),
      max: formatReadyFlashBeat(maxBeat),
    });
  }
  if (!text) {
    return null;
  }
  return {
    text: anyClips ? `${text} · ${readyFlashText("clipsBeforeStart")}` : text,
    warning: anyClips,
  };
}

/** Preview a draft beat string across all entries to render live seconds equivalence. */
export function previewBeatDraftFooter(
  rawDraft: string,
  entries: readonly ReadyFlashEntry[],
  tempo: TempoGrid | null,
): ReadyFlashFooterHint | null {
  const trimmed = rawDraft.trim();
  if (!trimmed || !tempo) {
    return null;
  }
  const parsed = parseReadyFlashBeatInput(trimmed);
  if (!parsed) {
    return null;
  }
  if (compareBeats(parsed, ZERO_BEAT) === 0) {
    return { text: readyFlashText("offState"), warning: false };
  }
  let minSec: number | null = null;
  let maxSec: number | null = null;
  let anyClips = false;
  for (const entry of entries) {
    try {
      const sec = readyFlashBeatToSeconds(tempo, entry.startTime, parsed);
      const startSec = tempo.seconds(entry.startTime);
      if (startSec - sec < -1e-9) {
        anyClips = true;
      }
      if (minSec === null || sec < minSec) {
        minSec = sec;
      }
      if (maxSec === null || sec > maxSec) {
        maxSec = sec;
      }
    } catch {
      return null;
    }
  }
  if (minSec === null || maxSec === null) {
    return null;
  }
  const same = Math.abs(maxSec - minSec) <= SECONDS_EPSILON;
  const text = same
    ? readyFlashText("eqSeconds", { value: formatReadyFlashSeconds(minSec) })
    : readyFlashText("secondsRange", {
        min: formatReadyFlashSeconds(minSec),
        max: formatReadyFlashSeconds(maxSec),
      });
  return {
    text: anyClips ? `${text} · ${readyFlashText("clipsBeforeStart")}` : text,
    warning: anyClips,
  };
}

/** Compute the resting equivalence hint shown in `FieldRow.footer`. */
export function restingReadyFlashFooter(
  summary: ReadyFlashSummary,
  unit: ReadyFlashUnit,
): ReadyFlashFooterHint | null {
  if (summary.toggleState === "all-off") {
    return { text: readyFlashText("offState"), warning: false };
  }
  if (summary.toggleState === "mixed") {
    return {
      text: readyFlashText("mixedEnabledCount", {
        enabled: summary.enabledCount,
        total: summary.totalCount,
      }),
      warning: false,
    };
  }
  if (unit === "seconds") {
    if (!summary.beatAvailable) {
      if (
        summary.sharedSeconds === null &&
        summary.minSeconds !== null &&
        summary.maxSeconds !== null
      ) {
        return {
          text: readyFlashText("secondsRange", {
            min: formatReadyFlashSeconds(summary.minSeconds),
            max: formatReadyFlashSeconds(summary.maxSeconds),
          }),
          warning: false,
        };
      }
      return null;
    }
    let text = "";
    if (summary.sharedSeconds !== null && summary.sharedBeat !== null) {
      text = readyFlashText(summary.sharedBeatApproximate ? "approxBeats" : "eqBeats", {
        value: formatReadyFlashBeat(summary.sharedBeat),
      });
    } else if (summary.sharedSeconds === null && summary.sharedBeat !== null) {
      text = readyFlashText("sameBeatDiffSeconds", {
        value: formatReadyFlashBeat(summary.sharedBeat),
      });
    } else if (summary.minBeat !== null && summary.maxBeat !== null) {
      text = readyFlashText("beatRange", {
        min: formatReadyFlashBeat(summary.minBeat),
        max: formatReadyFlashBeat(summary.maxBeat),
      });
    } else if (summary.minSeconds !== null && summary.maxSeconds !== null) {
      text = readyFlashText("secondsRange", {
        min: formatReadyFlashSeconds(summary.minSeconds),
        max: formatReadyFlashSeconds(summary.maxSeconds),
      });
    }
    if (!text) {
      return null;
    }
    return {
      text: summary.anyClipsBeforeStart ? `${text} · ${readyFlashText("clipsBeforeStart")}` : text,
      warning: summary.anyClipsBeforeStart,
    };
  }

  let beatFooter: string;
  if (summary.sharedSeconds !== null) {
    beatFooter = readyFlashText(summary.sharedBeatApproximate ? "approxSeconds" : "eqSeconds", {
      value: formatReadyFlashSeconds(summary.sharedSeconds),
    });
  } else if (summary.minSeconds !== null && summary.maxSeconds !== null) {
    beatFooter =
      summary.sharedBeat !== null
        ? readyFlashText("secondsRange", {
            min: formatReadyFlashSeconds(summary.minSeconds),
            max: formatReadyFlashSeconds(summary.maxSeconds),
          })
        : readyFlashText("perIntervalBpmHint");
  } else {
    beatFooter = readyFlashText("perIntervalBpmHint");
  }
  return {
    text: summary.anyClipsBeforeStart
      ? `${beatFooter} · ${readyFlashText("clipsBeforeStart")}`
      : beatFooter,
    warning: summary.anyClipsBeforeStart,
  };
}
