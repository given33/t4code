import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@expo/ui/swift-ui", () => ({
  Circle: "Circle",
  HStack: "HStack",
  Image: "Image",
  Rectangle: "Rectangle",
  RoundedRectangle: "RoundedRectangle",
  Spacer: "Spacer",
  Text: "Text",
  VStack: "VStack",
  ZStack: "ZStack",
}));

vi.mock("@expo/ui/swift-ui/modifiers", () => {
  const named = (name: string) => (value?: unknown) => ({ $modifier: name, value });
  return {
    accessibilityElement: named("accessibilityElement"),
    accessibilityLabel: named("accessibilityLabel"),
    clipped: named("clipped"),
    containerBackground: named("containerBackground"),
    cornerRadius: named("cornerRadius"),
    environment: named("environment"),
    fixedSize: named("fixedSize"),
    font: named("font"),
    foregroundStyle: named("foregroundStyle"),
    frame: named("frame"),
    layoutPriority: named("layoutPriority"),
    lineLimit: named("lineLimit"),
    monospacedDigit: named("monospacedDigit"),
    offset: named("offset"),
    opacity: named("opacity"),
    padding: named("padding"),
    resizable: named("resizable"),
    widgetAccentedRenderingMode: named("widgetAccentedRenderingMode"),
    widgetURL: named("widgetURL"),
  };
});

vi.mock("expo-widgets", () => ({
  createWidget: (_name: string, layout: unknown) => layout,
}));

import { SubscriptionUsage } from "./SubscriptionUsage";
import type { SubscriptionUsageSnapshot } from "./subscriptionUsageSnapshot";

const now = Date.parse("2026-11-27T02:24:00.000Z");

function makeSnapshot(
  providers: SubscriptionUsageSnapshot["providers"],
  checkedAt = now,
): SubscriptionUsageSnapshot {
  return {
    checkedAt,
    providers,
  };
}

function makeProvider(
  driver: string,
  name: string,
  remaining: number,
): SubscriptionUsageSnapshot["providers"][number] {
  return {
    driver,
    name,
    detail: "Subscription remaining",
    expiresAt: now + 60 * 60_000,
    totalWindows: 2,
    windows: [
      {
        id: "weekly",
        kind: "weekly",
        label: "Weekly",
        remaining,
        reset: "Next reset Mon 9:00 AM",
        shortReset: "Mon",
        resetsAt: now + (3 * 24 + 5) * 60 * 60_000,
        pace: "on",
        paceTimeLeft: 50,
      },
      {
        id: "session",
        kind: "session",
        label: "5-hour",
        remaining: Math.min(100, remaining + 10),
        reset: "Next reset 3:00 PM",
        shortReset: "3:00 PM",
        resetsAt: now + (4 * 60 + 13) * 60_000,
        pace: "under",
        paceTimeLeft: 40,
      },
    ],
  };
}

describe("SubscriptionUsage iOS widget", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const coreProviders = [
    makeProvider("codex", "Codex", 60),
    makeProvider("antigravity", "Antigravity", 94),
    makeProvider("cursor", "Cursor", 100),
    makeProvider("claudeAgent", "Claude", 11),
  ];

  it("keeps known balances visible in parity with the app when a window reset or snapshot age has passed", () => {
    const ag = makeProvider("antigravity", "Antigravity", 51);
    ag.expiresAt = now - 60_000;
    ag.windows = ag.windows.map((w) =>
      w.kind === "session"
        ? {
            ...w,
            remaining: 94,
            expiresAt: now - 60_000,
            resetsAt: now - 60_000,
            shortReset: "12:45 AM",
          }
        : { ...w, expiresAt: now - 60_000 },
    );
    const snapshot = makeSnapshot([ag, coreProviders[0]!]);
    const render = (period: "auto" | "session") =>
      JSON.stringify(
        SubscriptionUsage(snapshot, {
          widgetFamily: "systemMedium",
          colorScheme: "light",
          widgetRenderingMode: "fullColor",
          isLuminanceReduced: false,
          date: new Date(now),
          configuration: { period },
        }),
      );
    expect(render("auto")).toContain("51%");
    expect(render("auto")).toContain("94%");
    expect(render("auto")).not.toContain("Open T4 to refresh");
    expect(render("auto")).not.toContain("12:45 AM");
    expect(render("session")).toContain("94%");
    expect(render("session")).not.toContain("Open T4 to refresh");
  });

  it("surfaces 0% weekly exhaustion over non-zero 5h session in single-row auto widgets", () => {
    const exhaustedWeekly = makeProvider("antigravity", "Antigravity", 0);
    exhaustedWeekly.windows = exhaustedWeekly.windows.map((w) =>
      w.kind === "session" ? { ...w, remaining: 10 } : { ...w, remaining: 0 },
    );
    const smallTree = JSON.stringify(
      SubscriptionUsage(makeSnapshot([exhaustedWeekly, coreProviders[0]!]), {
        widgetFamily: "systemSmall",
        colorScheme: "light",
        widgetRenderingMode: "fullColor",
        isLuminanceReduced: false,
        date: new Date(now),
        configuration: { period: "auto" },
      }),
    );
    expect(smallTree).toContain('"0%"');
    expect(smallTree).not.toContain('"10%"');
  });

  it("renders mini provider icons and segmented scales without timestamps in small 4-in-1 layout", () => {
    const tree = SubscriptionUsage(makeSnapshot(coreProviders), {
      widgetFamily: "systemSmall",
      colorScheme: "light",
      widgetRenderingMode: "fullColor",
      isLuminanceReduced: false,
      date: new Date(now),
      configuration: {},
    });
    const serialized = JSON.stringify(tree);

    expect(serialized).toContain('"assetName":"ProviderCodex"');
    expect(serialized).toContain('"assetName":"ProviderAntigravity"');
    expect(serialized).toContain('"assetName":"ProviderCursor"');
    expect(serialized).toContain('"assetName":"ProviderClaude"');
    expect(serialized).toContain('"type":"RoundedRectangle"');
    expect(serialized).toContain('{"$modifier":"widgetAccentedRenderingMode","value":"accented"}');
    expect(serialized).toContain('{"$modifier":"foregroundStyle","value":"#e07855"}');
    expect(serialized).toContain(
      '{"$modifier":"containerBackground","value":{"type":"material","material":"thick"}}',
    );
    expect(serialized).not.toContain('"type":"Circle"');
    expect(serialized).not.toContain("As of");
  });

  it("renders weekly hero + 20-slat comb + 3.2pt 5h capsule line in medium 2x2 and harmonizes other families", () => {
    const families = [
      "systemSmall",
      "systemMedium",
      "systemLarge",
      "accessoryRectangular",
    ] as const;
    for (const widgetFamily of families) {
      const providers = widgetFamily === "systemSmall" ? [coreProviders[3]!] : coreProviders;
      const tree = SubscriptionUsage(makeSnapshot(providers), {
        widgetFamily,
        colorScheme: "dark",
        widgetRenderingMode: "fullColor",
        isLuminanceReduced: false,
        date: new Date(now),
        configuration: {},
      });
      const serialized = JSON.stringify(tree);

      expect(serialized).toContain('"type":"Image"');
      expect(serialized).toContain('"type":"RoundedRectangle"');
      expect(serialized).not.toContain("As of");
      if (widgetFamily === "systemMedium") {
        // Weekly percentage as compact 13pt semibold hero, 5h secondary on the right, 12 rounded square tiles (radius 2.5), and 3.6pt smooth capsule line.
        expect(serialized).toContain('"5h 70%"');
        expect(serialized).toContain('"size":13');
        expect(serialized).toContain('"height":8.6');
        expect(serialized).toContain('"cornerRadius":2.5');
        expect(serialized).toContain('"height":3.6');
        // Default shows weekly countdown (3d 5h) with hourglass icon and hides non-exhausted 5h countdown (4h13m).
        expect(serialized).toContain('"3d 5h"');
        expect(serialized).not.toContain('"4h13m"');
        expect(serialized).toContain('"systemName":"hourglass"');
        expect(serialized).toContain('{"$modifier":"foregroundStyle","value":"#ee8e6b"}');
      }
      if (widgetFamily === "systemSmall") {
        expect(serialized).toContain('{"$modifier":"offset","value":{"x":20,"y":20}}');
        expect(serialized).not.toContain('"4h13m"');
        expect(serialized).toContain('"3d 5h"');
      }
      if (widgetFamily === "systemLarge") {
        expect(serialized).not.toContain('"5-hour · 4h13m"');
        expect(serialized).toContain('"Weekly · 3d 5h"');
      }
    }
  });

  it("supports monoGlass softened monochrome mode, ProviderAntigravityMono, and Porcelain/Graphite solid themes", () => {
    const monoTree = JSON.stringify(
      SubscriptionUsage(
        makeSnapshot([
          makeProvider("claudeAgent", "Claude", 50),
          makeProvider("antigravity", "Antigravity", 60),
          makeProvider("custom", "Custom", 80),
        ]),
        {
          widgetFamily: "systemMedium",
          colorScheme: "dark",
          widgetRenderingMode: "fullColor",
          isLuminanceReduced: false,
          date: new Date(now),
          configuration: { appearance: "monoGlass" },
        },
      ),
    );
    expect(monoTree).toContain('"assetName":"ProviderClaude"');
    expect(monoTree).toContain('"assetName":"ProviderAntigravityMono"');
    expect(monoTree).not.toContain('"assetName":"ProviderAntigravity"');
    expect(monoTree).not.toContain('{"$modifier":"foregroundStyle","value":"#ee8e6b"}');
    expect(monoTree).toContain('{"$modifier":"opacity","value":0.84}');
    expect(monoTree).toContain('{"$modifier":"opacity","value":0.68}');
    expect(monoTree).toContain('"type":"Circle"');

    const lightTree = JSON.stringify(
      SubscriptionUsage(makeSnapshot(coreProviders), {
        widgetFamily: "systemMedium",
        colorScheme: "dark",
        widgetRenderingMode: "fullColor",
        isLuminanceReduced: false,
        date: new Date(now),
        configuration: { appearance: "light" },
      }),
    );
    expect(lightTree).toContain('"#f2f2f6","#ebebf0"');
    expect(lightTree).toContain('{"$modifier":"foregroundStyle","value":"#e07855"}');

    const darkTree = JSON.stringify(
      SubscriptionUsage(makeSnapshot(coreProviders), {
        widgetFamily: "systemMedium",
        colorScheme: "light",
        widgetRenderingMode: "fullColor",
        isLuminanceReduced: false,
        date: new Date(now),
        configuration: { appearance: "dark" },
      }),
    );
    expect(darkTree).toContain('"#26282e","#1c1e23"');
    expect(darkTree).toContain('{"$modifier":"foregroundStyle","value":"#ee8e6b"}');
  });

  it("uses primary foreground in system accented/monochrome mode and falls back to Circle for unknown drivers", () => {
    const tree = SubscriptionUsage(
      makeSnapshot([
        makeProvider("claudeAgent", "Claude", 50),
        makeProvider("antigravity", "Antigravity", 60),
        makeProvider("custom", "Custom", 80),
      ]),
      {
        widgetFamily: "systemSmall",
        colorScheme: "dark",
        widgetRenderingMode: "accented",
        isLuminanceReduced: false,
        date: new Date(now),
        configuration: {},
      },
    );
    const serialized = JSON.stringify(tree);

    expect(serialized).toContain('"assetName":"ProviderClaude"');
    expect(serialized).toContain('"assetName":"ProviderAntigravityMono"');
    expect(serialized).not.toContain('{"$modifier":"foregroundStyle","value":"#ee8e6b"}');
    expect(serialized).toContain('"type":"Circle"');
  });

  it("shows weekly countdown by default, switches to 5h refill countdown only when 5h is exhausted, and uses hourglass glyph", () => {
    const claudeFiveHourExhausted: SubscriptionUsageSnapshot["providers"][number] = {
      driver: "claudeAgent",
      name: "Claude",
      detail: "Subscription remaining",
      expiresAt: now + 60 * 60_000,
      totalWindows: 2,
      windows: [
        {
          id: "five_hour",
          kind: "session",
          label: "Session",
          remaining: 0,
          reset: "Next reset 3:00 PM",
          resetsAt: now + (2 * 60 + 15) * 60_000,
        },
        {
          id: "seven_day",
          kind: "weekly",
          label: "Weekly",
          remaining: 55,
          reset: "Next reset Mon 9:00 AM",
          shortReset: "Mon",
          resetsAt: now + (4 * 24 + 2) * 60 * 60_000,
        },
      ],
    };
    const claudeAllExhausted: SubscriptionUsageSnapshot["providers"][number] = {
      driver: "claudeAgent",
      name: "Claude",
      detail: "Subscription remaining",
      expiresAt: now + 60 * 60_000,
      totalWindows: 2,
      windows: [
        {
          id: "five_hour",
          kind: "session",
          label: "Session",
          remaining: 0,
          reset: "Reset time unavailable",
        },
        {
          id: "seven_day",
          kind: "weekly",
          label: "Weekly",
          remaining: 0,
          reset: "Next reset Mon 9:00 AM",
          shortReset: "Mon",
          resetsAt: now + (3 * 60 + 42) * 60_000,
        },
      ],
    };
    const fiveHourExhaustedTree = JSON.stringify(
      SubscriptionUsage(
        makeSnapshot([claudeFiveHourExhausted, coreProviders[1]!, coreProviders[2]!]),
        {
          widgetFamily: "systemMedium",
          colorScheme: "light",
          widgetRenderingMode: "fullColor",
          isLuminanceReduced: false,
          date: new Date(now),
          configuration: {},
        },
      ),
    );
    expect(fiveHourExhaustedTree).toContain('"2h15m"');
    expect(fiveHourExhaustedTree).not.toContain('"4d 2h"');
    expect(fiveHourExhaustedTree).toContain('"systemName":"hourglass"');
    expect(fiveHourExhaustedTree).not.toContain('"systemName":"clock"');

    const allExhaustedTree = JSON.stringify(
      SubscriptionUsage(makeSnapshot([claudeAllExhausted, coreProviders[1]!, coreProviders[2]!]), {
        widgetFamily: "systemMedium",
        colorScheme: "light",
        widgetRenderingMode: "fullColor",
        isLuminanceReduced: false,
        date: new Date(now),
        configuration: {},
      }),
    );
    expect(allExhaustedTree).toContain('"3h42m"');
    expect(allExhaustedTree).toContain('"systemName":"hourglass"');
    expect(allExhaustedTree).not.toContain('"systemName":"arrow.clockwise"');
    expect(allExhaustedTree).toContain('{"$modifier":"foregroundStyle","value":"#ff3b30"}');
  });

  it("renders 1-line optical 10.8pt rounded tiles with exact overlay pace needle, 3-line split single-hue capsules stripping Weekly prefix, and hides Antigravity 3P windows", () => {
    const claudeThreeLine: SubscriptionUsageSnapshot["providers"][number] = {
      driver: "claudeAgent",
      name: "Claude",
      detail: "Subscription remaining",
      expiresAt: now + 60 * 60_000,
      totalWindows: 3,
      windows: [
        {
          id: "seven_day",
          kind: "weekly",
          label: "Weekly",
          remaining: 62,
          reset: "Next reset Mon 9:00 AM",
          resetsAt: now + 3 * 24 * 60 * 60_000,
          durationMs: 7 * 24 * 60 * 60_000,
        },
        {
          id: "fable_weekly",
          kind: "other",
          label: "Weekly · Fable",
          remaining: 78,
          reset: "Next reset Mon 9:00 AM",
        },
        {
          id: "five_hour",
          kind: "session",
          label: "5-hour",
          remaining: 100,
          reset: "Next reset 3:00 PM",
          resetsAt: now + (3 * 60 + 52) * 60_000,
          durationMs: 5 * 60 * 60_000,
        },
      ],
    };
    const agWith3p: SubscriptionUsageSnapshot["providers"][number] = {
      driver: "antigravity",
      name: "Antigravity",
      detail: "Subscription remaining",
      expiresAt: now + 60 * 60_000,
      totalWindows: 3,
      windows: [
        { id: "gemini-weekly", kind: "weekly", label: "Weekly", remaining: 50, reset: "" },
        { id: "gemini-5h", kind: "session", label: "5-hour", remaining: 97, reset: "" },
        { id: "claude-weekly", kind: "other", label: "Claude Weekly", remaining: 12, reset: "" },
      ],
    };
    const codexSingle: SubscriptionUsageSnapshot["providers"][number] = {
      driver: "codex",
      name: "Codex",
      detail: "Subscription remaining",
      expiresAt: now + 60 * 60_000,
      totalWindows: 1,
      windows: [
        {
          id: "weekly",
          kind: "weekly",
          label: "Weekly",
          remaining: 27,
          reset: "Next reset Mon 9:00 AM",
          resetsAt: now + 5 * 24 * 60 * 60_000,
          durationMs: 7 * 24 * 60 * 60_000,
          pace: "ahead",
          paceTimeLeft: 71,
        },
      ],
    };
    const tree = SubscriptionUsage(makeSnapshot([claudeThreeLine, agWith3p, codexSingle]), {
      widgetFamily: "systemMedium",
      colorScheme: "light",
      widgetRenderingMode: "fullColor",
      isLuminanceReduced: false,
      date: new Date(now),
      configuration: { appearance: "light" },
    });
    const serialized = JSON.stringify(tree);

    // 3-line Claude: "Weekly · Fable" strips prefix cleanly to "Fable 78%" + "5h 100%" + split 0.78 / 0.50 smooth capsules in #e07855 + mini 1.4x5.8 overlay pace needle.
    expect(serialized).toContain('"Fable 78%"');
    expect(serialized).not.toContain('"Weekly · Fable 78%"');
    expect(serialized).toContain('"5h 100%"');
    expect(serialized).toContain('{"$modifier":"opacity","value":0.78}');
    expect(serialized).toContain('{"$modifier":"opacity","value":0.5}');
    expect(serialized).toContain('{"$modifier":"frame","value":{"width":1.4,"height":5.8}}');
    expect(serialized).toContain('{"$modifier":"foregroundStyle","value":"#e07855"}');
    // 1-line Codex: 10.6pt rounded square tiles (radius 2.8) + exact 1%-step overlay pace needle (height 10.6 + 3 = 13.6) with cutout halo.
    expect(serialized).toContain('"height":10.6');
    expect(serialized).toContain('"cornerRadius":2.8');
    expect(serialized).toContain('{"$modifier":"frame","value":{"width":1.8,"height":13.6}}');
    expect(serialized).toContain('{"$modifier":"frame","value":{"width":3.2,"height":14.4}}');
    expect(serialized).toContain('{"$modifier":"foregroundStyle","value":"#2f7fd4"}');
    // Antigravity 3P Claude window must not leak into Antigravity's Medium cell.
    expect(serialized).not.toContain('"Claude 12%"');
  });

  it("renders selected providers in exact user-selected order for independent multi-widget configurations", () => {
    const cursorProvider: SubscriptionUsageSnapshot["providers"][number] = {
      driver: "cursor",
      name: "Cursor",
      detail: "Subscription remaining",
      expiresAt: now + 60 * 60_000,
      totalWindows: 1,
      windows: [{ id: "auto", kind: "monthly", label: "Auto", remaining: 64, reset: "" }],
    };
    const snapshot = makeSnapshot([...coreProviders, cursorProvider]);

    const widgetA = JSON.stringify(
      SubscriptionUsage(snapshot, {
        widgetFamily: "systemMedium",
        colorScheme: "light",
        widgetRenderingMode: "fullColor",
        isLuminanceReduced: false,
        date: new Date(now),
        configuration: { providers: ["cursor", "antigravity", "codex"] },
      }),
    );
    expect(widgetA.indexOf('"Cursor"')).toBeGreaterThan(-1);
    expect(widgetA.indexOf('"Antigravity"')).toBeGreaterThan(widgetA.indexOf('"Cursor"'));
    expect(widgetA.indexOf('"Codex"')).toBeGreaterThan(widgetA.indexOf('"Antigravity"'));
    expect(widgetA).not.toContain('"Claude"');

    const widgetB = JSON.stringify(
      SubscriptionUsage(snapshot, {
        widgetFamily: "systemMedium",
        colorScheme: "light",
        widgetRenderingMode: "fullColor",
        isLuminanceReduced: false,
        date: new Date(now),
        configuration: { providers: ["claudeAgent", "cursor"] },
      }),
    );
    expect(widgetB.indexOf('"Claude"')).toBeGreaterThan(-1);
    expect(widgetB.indexOf('"Cursor"')).toBeGreaterThan(widgetB.indexOf('"Claude"'));
    expect(widgetB).not.toContain('"Codex"');
  });
});
