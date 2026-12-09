export const HEADER_LOAD_HISTORY_SLOTS = 24;
export const HEADER_LOAD_BAR_COUNT = 8;
const SAMPLES_PER_BAR = HEADER_LOAD_HISTORY_SLOTS / HEADER_LOAD_BAR_COUNT;

export type HeaderLoadDisplayMode = "bars-both" | "bars-cpu" | "pct-both" | "pct-cpu" | "hidden";

// Fixed per-tier width budgets (pt at 13px tabular-nums) avoid layout flicker when
// values fluctuate between 1-digit and 2-digit percentages.
const SEPARATOR_WIDTH = 12;
const BARS_BOTH_WIDTH = 112;
const BARS_CPU_WIDTH = 56;
const PCT_BOTH_WIDTH = 62;
const PCT_CPU_WIDTH = 30;

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

/**
 * Compresses the 2-minute 5s server history (24 samples) into 8 uniform 15s bars.
 * Partial histories stay right-aligned so the window always spans 2 minutes; the
 * rightmost bar anchors to the live percentage so trend and readout never disagree.
 */
export function compressHistoryToEightBars(
  history: ReadonlyArray<number>,
  fallbackPercent: number | null,
): ReadonlyArray<number | null> {
  const padded = new Array<number | null>(HEADER_LOAD_HISTORY_SLOTS).fill(null);
  const recent = history.slice(-HEADER_LOAD_HISTORY_SLOTS);
  const startSlot = HEADER_LOAD_HISTORY_SLOTS - recent.length;
  for (let i = 0; i < recent.length; i += 1) {
    const raw = recent[i];
    if (raw !== undefined && Number.isFinite(raw)) {
      padded[startSlot + i] = clampPercent(raw);
    }
  }

  const bars = new Array<number | null>(HEADER_LOAD_BAR_COUNT).fill(null);
  for (let bucket = 0; bucket < HEADER_LOAD_BAR_COUNT; bucket += 1) {
    const offset = bucket * SAMPLES_PER_BAR;
    const values: Array<number> = [];
    for (let i = 0; i < SAMPLES_PER_BAR; i += 1) {
      const sample = padded[offset + i];
      if (sample !== null && sample !== undefined) {
        values.push(sample);
      }
    }

    if (bucket === HEADER_LOAD_BAR_COUNT - 1) {
      if (fallbackPercent !== null && Number.isFinite(fallbackPercent)) {
        bars[bucket] = clampPercent(fallbackPercent);
      } else if (values.length > 0) {
        bars[bucket] = values[values.length - 1] ?? null;
      }
      continue;
    }

    if (values.length === 0) {
      bars[bucket] = null;
      continue;
    }

    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    const peak = Math.max(...values);
    bars[bucket] = clampPercent(mean * 0.65 + peak * 0.35);
  }

  return bars;
}

/**
 * Initial 13px SF Pro / PingFang width estimate used on the first render frame before
 * native `onLayout` measures the exact untruncated subtitle glyph width.
 */
export function estimateHeaderSubtitleWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x2e80 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      width += 13;
    } else if (ch === " " || ch === "·" || ch === "." || ch === "i" || ch === "l" || ch === "|") {
      width += 4.5;
    } else if (ch >= "A" && ch <= "Z") {
      width += 8.6;
    } else {
      width += 7.4;
    }
  }
  return Math.ceil(width);
}

/**
 * Picks the richest telemetry representation that fits beside the untruncated subtitle:
 * L1: 8-bar charts + CPU% + Mem% -> L2: CPU% + Mem% -> L3: CPU% only -> L4: hidden (no dot).
 */
export function resolveHeaderLoadDisplayMode(params: {
  readonly maxWidth: number;
  readonly subtitleWidth: number;
  readonly hasSubtitle: boolean;
  readonly hasCpu: boolean;
  readonly hasMemory: boolean;
}): HeaderLoadDisplayMode {
  if (!params.hasCpu || params.maxWidth <= 0) {
    return "hidden";
  }

  const separator = params.hasSubtitle ? SEPARATOR_WIDTH : 0;
  const remaining = params.maxWidth - (params.hasSubtitle ? params.subtitleWidth : 0);

  if (params.hasMemory) {
    if (remaining >= separator + BARS_BOTH_WIDTH) return "bars-both";
    if (remaining >= separator + PCT_BOTH_WIDTH) return "pct-both";
    if (remaining >= separator + PCT_CPU_WIDTH) return "pct-cpu";
    return "hidden";
  }

  if (remaining >= separator + BARS_CPU_WIDTH) return "bars-cpu";
  if (remaining >= separator + PCT_CPU_WIDTH) return "pct-cpu";
  return "hidden";
}
