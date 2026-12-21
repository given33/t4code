import { describe, expect, it } from "vite-plus/test";

import { buildChart, buildPeriodColumns } from "./UsageProviderChart";

describe("buildPeriodColumns", () => {
  const days = ["2026-08-01", "2026-08-02", "2026-08-03"];
  const byDay = new Map([
    [
      "2026-08-01",
      {
        day: "2026-08-01",
        costUsd: 42,
        totalTokens: 420,
        byProvider: new Map([
          ["codex" as const, { costUsd: 10, totalTokens: 100 }],
          ["claude" as const, { costUsd: 20, totalTokens: 200 }],
          ["pi" as const, { costUsd: 5, totalTokens: 50 }],
          ["muse" as const, { costUsd: 7, totalTokens: 70 }],
        ]),
      },
    ],
    [
      "2026-08-03",
      {
        day: "2026-08-03",
        costUsd: 5,
        totalTokens: 50,
        byProvider: new Map([["claude" as const, { costUsd: 5, totalTokens: 50 }]]),
      },
    ],
  ]);

  it("keeps band values absolute rather than cumulative", () => {
    const [first] = buildPeriodColumns(days, byDay, "cost");

    expect(first?.bands).toEqual([
      { provider: "codex", value: 10 },
      { provider: "claude", value: 20 },
      { provider: "grok", value: 0 },
      { provider: "cursor", value: 0 },
      { provider: "opencode", value: 0 },
      { provider: "antigravity", value: 0 },
      { provider: "pi", value: 5 },
      { provider: "muse", value: 7 },
    ]);
  });

  it("stacks active providers largest-first with scale fitted to the stacked total", () => {
    const chart = buildChart(days, byDay, "cost", ["codex", "claude", "pi", "muse"], new Set());

    // Stacked peak on 2026-08-01 is 10 + 20 + 5 + 7 = 42, so niceScale exceeds 42 (not 20).
    expect(chart.scale.max).toBeGreaterThanOrEqual(42);
    // Largest total sits on the bottom, smallest on top.
    expect(chart.paths.map((entry) => entry.provider)).toEqual(["claude", "codex", "muse", "pi"]);
    expect(chart.paths.map((entry) => entry.topValues[0])).toEqual([20, 30, 37, 42]);
    // Upper ribbons close along the previous layer's reversed curve rather than dropping to VIEW_HEIGHT.
    expect(chart.paths[0]?.area).toContain("L960,260 L0,260 Z");
    expect(chart.paths[1]?.area).not.toContain("L960,260 L0,260 Z");
    expect(chart.paths[1]?.area.endsWith(" Z")).toBe(true);

    // Loading providers with zero data stay in paths so their dimmed placeholder baseline still renders.
    const loadingChart = buildChart(days, byDay, "cost", ["opencode"], new Set(["opencode"]));
    expect(loadingChart.paths.map((entry) => entry.provider)).toEqual(["opencode"]);
    expect(loadingChart.paths[0]?.loading).toBe(true);
    expect(loadingChart.paths[0]?.area).toBe("");
  });
});
