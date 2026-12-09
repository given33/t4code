import { describe, expect, it } from "vite-plus/test";

import {
  compressHistoryToEightBars,
  estimateHeaderSubtitleWidth,
  resolveHeaderLoadDisplayMode,
} from "./MobileHeaderHostLoad.logic";

describe("compressHistoryToEightBars", () => {
  it("compresses 24 five-second samples into 8 fifteen-second bars with latest bar anchored to live percent", () => {
    const history = [
      10,
      10,
      10, // bucket 0 -> 10
      10,
      40,
      10, // bucket 1 -> mean 20, peak 40 -> 0.65*20 + 0.35*40 = 27
      20,
      20,
      20, // bucket 2 -> 20
      30,
      30,
      30, // bucket 3 -> 30
      40,
      40,
      40, // bucket 4 -> 40
      50,
      50,
      50, // bucket 5 -> 50
      60,
      60,
      60, // bucket 6 -> 60
      70,
      80,
      90, // bucket 7 -> anchored to fallbackPercent 12
    ];

    expect(compressHistoryToEightBars(history, 12)).toEqual([10, 27, 20, 30, 40, 50, 60, 12]);
  });

  it("right-aligns partial histories so empty early slots remain null over the 2-minute window", () => {
    const history = [20, 40, 60, 80];
    expect(compressHistoryToEightBars(history, 82)).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
      20,
      82,
    ]);
  });

  it("keeps the latest bucket from history when fallbackPercent is null", () => {
    expect(compressHistoryToEightBars([15, 25], null)).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      25,
    ]);
  });
});

describe("resolveHeaderLoadDisplayMode", () => {
  it("steps cleanly through all 4 adaptive levels as subtitle width grows", () => {
    const maxWidth = 254;
    expect(
      resolveHeaderLoadDisplayMode({
        maxWidth,
        subtitleWidth: 92, // "Work · T4 Code"
        hasSubtitle: true,
        hasCpu: true,
        hasMemory: true,
      }),
    ).toBe("bars-both");

    expect(
      resolveHeaderLoadDisplayMode({
        maxWidth,
        subtitleWidth: 150, // "Work · Calends-iOS-App"
        hasSubtitle: true,
        hasCpu: true,
        hasMemory: true,
      }),
    ).toBe("pct-both");

    expect(
      resolveHeaderLoadDisplayMode({
        maxWidth,
        subtitleWidth: 195, // "Work · Enterprise-Payment-Svc"
        hasSubtitle: true,
        hasCpu: true,
        hasMemory: true,
      }),
    ).toBe("pct-cpu");

    expect(
      resolveHeaderLoadDisplayMode({
        maxWidth,
        subtitleWidth: 230, // "MacBook Pro · Enterprise-Payment-Gateway"
        hasSubtitle: true,
        hasCpu: true,
        hasMemory: true,
      }),
    ).toBe("hidden");
  });

  it("omits separator width when subtitle is empty and handles CPU-only snapshots", () => {
    expect(
      resolveHeaderLoadDisplayMode({
        maxWidth: 112,
        subtitleWidth: 0,
        hasSubtitle: false,
        hasCpu: true,
        hasMemory: true,
      }),
    ).toBe("bars-both");

    expect(
      resolveHeaderLoadDisplayMode({
        maxWidth: 180,
        subtitleWidth: 100,
        hasSubtitle: true,
        hasCpu: true,
        hasMemory: false,
      }),
    ).toBe("bars-cpu");
  });

  it("estimates wider widths for CJK than narrow Latin characters", () => {
    expect(estimateHeaderSubtitleWidth("工作电脑 · 移动端")).toBeGreaterThan(
      estimateHeaderSubtitleWidth("Work · iOS"),
    );
  });
});
