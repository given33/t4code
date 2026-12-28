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

  it("defaults single-row widgets to weekly without a W tag, and escalates to 5h only when weekly > 0 and 5h <= 5%", () => {
    const normalClaude: SubscriptionUsageSnapshot["providers"][number] = {
      ...makeProvider("claudeAgent", "Claude", 62),
      windows: [
        { id: "weekly", kind: "weekly", label: "Weekly", remaining: 62, reset: "" },
        { id: "session", kind: "session", label: "5-hour", remaining: 100, reset: "" },
      ],
    };
    const low5hAntigravity: SubscriptionUsageSnapshot["providers"][number] = {
      ...makeProvider("antigravity", "Antigravity", 46),
      windows: [
        { id: "gemini-weekly", kind: "weekly", label: "Weekly", remaining: 46, reset: "" },
        { id: "gemini-5h", kind: "session", label: "5-hour", remaining: 5, reset: "" },
      ],
    };
    const exhaustedWeeklyCodex: SubscriptionUsageSnapshot["providers"][number] = {
      ...makeProvider("codex", "Codex", 0),
      windows: [
        { id: "weekly", kind: "weekly", label: "Weekly", remaining: 0, reset: "" },
        { id: "session", kind: "session", label: "5-hour", remaining: 10, reset: "" },
      ],
    };
    const exhausted5hGrok: SubscriptionUsageSnapshot["providers"][number] = {
      ...makeProvider("grok", "Grok", 42),
      windows: [
        { id: "weekly", kind: "weekly", label: "Weekly", remaining: 42, reset: "" },
        { id: "session", kind: "session", label: "5-hour", remaining: 0, reset: "" },
      ],
    };

    const autoSmallTree = JSON.stringify(
      SubscriptionUsage(
        makeSnapshot([normalClaude, low5hAntigravity, exhaustedWeeklyCodex, exhausted5hGrok]),
        {
          widgetFamily: "systemSmall",
          colorScheme: "light",
          widgetRenderingMode: "fullColor",
          isLuminanceReduced: false,
          date: new Date(now),
          configuration: { period: "auto" },
        },
      ),
    );
    // Claude (weekly 62%, 5h 100%) shows weekly 62% without redundant "W" tag.
    expect(autoSmallTree).toContain('"62%"');
    expect(autoSmallTree).not.toContain('"100%"');
    expect(autoSmallTree).not.toContain('"W"');
    // Antigravity (weekly 46%, 5h 5%) and Grok (weekly 42%, 5h 0%) escalate to 5h with "5h" badge.
    expect(autoSmallTree).toContain('"5%"');
    expect(autoSmallTree).not.toContain('"46%"');
    expect(autoSmallTree).not.toContain('"42%"');
    expect(autoSmallTree).toContain('"5h"');
    // Codex (weekly 0%, 5h 10%) keeps weekly 0% rather than misleading 10% 5h.
    expect(autoSmallTree).toContain('"0%"');
    expect(autoSmallTree).not.toContain('"10%"');

    // Explicit weekly mode shows weekly for all rows without "W" or "5h" tags.
    const weeklySmallTree = JSON.stringify(
      SubscriptionUsage(makeSnapshot([normalClaude, low5hAntigravity]), {
        widgetFamily: "systemSmall",
        colorScheme: "light",
        widgetRenderingMode: "fullColor",
        isLuminanceReduced: false,
        date: new Date(now),
        configuration: { period: "weekly" },
      }),
    );
    expect(weeklySmallTree).toContain('"62%"');
    expect(weeklySmallTree).toContain('"46%"');
    expect(weeklySmallTree).not.toContain('"W"');
    expect(weeklySmallTree).not.toContain('"5h"');

    // Lock screen accessoryRectangular follows the exact same weekly-default + no-W-tag rule.
    const lockScreenTree = JSON.stringify(
      SubscriptionUsage(makeSnapshot([normalClaude, low5hAntigravity]), {
        widgetFamily: "accessoryRectangular",
        colorScheme: "dark",
        widgetRenderingMode: "accented",
        isLuminanceReduced: false,
        date: new Date(now),
        configuration: { period: "auto" },
      }),
    );
    expect(lockScreenTree).toContain('"Claude"');
    expect(lockScreenTree).not.toContain('"Claude · W"');
    expect(lockScreenTree).toContain('"62%"');
    expect(lockScreenTree).toContain('"Antigravity · 5h"');
    expect(lockScreenTree).toContain('"5%"');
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
        expect(serialized).not.toContain('"5-hour 4h13m"');
        expect(serialized).toContain('"Weekly 3d 5h"');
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

  const agWith3p: SubscriptionUsageSnapshot["providers"][number] = {
    driver: "antigravity",
    name: "Antigravity",
    detail: "Subscription remaining",
    expiresAt: now + 60 * 60_000,
    totalWindows: 3,
    windows: [
      { id: "gemini-weekly", kind: "weekly", label: "Weekly", remaining: 86, reset: "" },
      { id: "gemini-5h", kind: "session", label: "5-hour", remaining: 81, reset: "" },
      { id: "3p-weekly", kind: "weekly", label: "Claude & GPT Weekly", remaining: 85, reset: "" },
    ],
  };

  it("respects the period filter and updated Antigravity selections without mixing model families", () => {
    const sharedSession = {
      id: "3p-5h",
      kind: "session" as const,
      label: "Claude & GPT 5-hour",
      remaining: 100,
      reset: "",
    };
    const all = [...agWith3p.windows, sharedSession];
    const render = (
      windows: typeof agWith3p.windows,
      period: "auto" | "session" | "weekly" | "both",
      widgetFamily: "systemMedium" | "systemSmall" | "systemLarge" = "systemMedium",
      grid = true,
    ) =>
      JSON.stringify(
        SubscriptionUsage(
          makeSnapshot([
            { ...agWith3p, windows, totalWindows: windows.length },
            ...(grid ? [coreProviders[0]!, coreProviders[3]!] : []),
          ]),
          {
            widgetFamily,
            colorScheme: "light",
            widgetRenderingMode: "fullColor",
            isLuminanceReduced: false,
            date: new Date(now),
            configuration: { period },
          },
        ),
      );
    const weekly = render(all, "weekly");
    expect(weekly).toContain('"86"');
    expect(weekly).toContain('"Claude & GPT W 85%"');
    expect(weekly).not.toContain('"5h 81%"');
    expect(weekly).not.toContain("Claude & GPT 5h");
    const session = render(all, "session");
    expect(session).toContain('"81"');
    expect(session).toContain('"Claude & GPT 5h 100%"');
    expect(session).not.toContain("Claude & GPT W");
    const both = render(all, "both");
    expect(both).toContain('"Claude & GPT 5h 100%"');
    expect(both).toContain('"Claude & GPT W 85%"');
    expect(render(agWith3p.windows.slice(0, 2), "auto")).not.toContain("Claude & GPT");
    expect(render([agWith3p.windows[2]!], "auto")).toContain('"Claude & GPT W"');
    const mixed = render(agWith3p.windows.slice(1), "auto");
    expect(mixed).toContain('"85"');
    expect(mixed).toContain('"Claude & GPT W"');
    expect(mixed).toContain('"5h 81%"');
    for (const family of ["systemSmall", "systemMedium", "systemLarge"] as const) {
      const single = render(agWith3p.windows, "auto", family, false);
      expect(single).toContain('"Claude & GPT W"');
      expect(single).toContain('"85%"');
      expect(single).not.toContain("Claude & GPT 5h");
    }
  });

  it("renders 1-line optical 10.8pt rounded tiles with exact overlay pace needle, 3-line split capsules and selected Antigravity shared quotas", () => {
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

    // 3-line Claude: "Weekly · Fable" strips prefix cleanly to "Fable 78%" + "5h 100%" + opaque pre-blended capsule #e89477 masking behind-bar 1.6x6.2 brand-colored pace needle.
    expect(serialized).toContain('"Fable 78%"');
    expect(serialized).not.toContain('"Weekly · Fable 78%"');
    expect(serialized).toContain('"5h 100%"');
    expect(serialized).toContain('{"$modifier":"foregroundStyle","value":"#e89477"}');
    expect(serialized).toContain('{"$modifier":"frame","value":{"width":1.6,"height":6.2}}');
    expect(serialized).toContain('{"$modifier":"foregroundStyle","value":"#e07855"}');
    // 1-line Codex: 10.6pt rounded square tiles (radius 2.8) + brand-colored overlay pace needle (height 10.6 + 3 = 13.6).
    expect(serialized).toContain('"height":10.6');
    expect(serialized).toContain('"cornerRadius":2.8');
    expect(serialized).toContain('{"$modifier":"frame","value":{"width":1.8,"height":13.6}}');
    expect(serialized).toContain('{"$modifier":"foregroundStyle","value":"#2f7fd4"}');
    // Overlay layering: pace needle appears AFTER the tiles in the ZStack.
    expect(
      serialized.indexOf('{"$modifier":"frame","value":{"width":1.8,"height":13.6}}'),
    ).toBeGreaterThan(serialized.indexOf('"cornerRadius":2.8'));
    expect(serialized).toContain('"86"');
    expect(serialized).toContain('"5h 81%"');
    expect(serialized).toContain('"Claude & GPT W 85%"');

    // Past-reset 0% boundary (e.g. Antigravity 5h "已到重置时间") still renders its behind-bar pace needle at the leading edge.
    const agPastReset: SubscriptionUsageSnapshot["providers"][number] = {
      driver: "antigravity",
      name: "Antigravity",
      detail: "Subscription remaining",
      expiresAt: now + 60 * 60_000,
      totalWindows: 2,
      windows: [
        {
          id: "gemini-weekly",
          kind: "weekly",
          label: "Weekly",
          remaining: 29,
          reset: "",
          resetsAt: now + 2.5 * 24 * 60 * 60_000,
          durationMs: 7 * 24 * 60 * 60_000,
        },
        {
          id: "gemini-5h",
          kind: "session",
          label: "5-hour",
          remaining: 81,
          reset: "",
          resetsAt: now - 60_000,
          durationMs: 5 * 60 * 60_000,
        },
      ],
    };
    const agPastResetTree = JSON.stringify(
      SubscriptionUsage(makeSnapshot([agPastReset, codexSingle, claudeThreeLine]), {
        widgetFamily: "systemMedium",
        colorScheme: "light",
        widgetRenderingMode: "fullColor",
        isLuminanceReduced: false,
        date: new Date(now),
        configuration: {},
      }),
    );
    expect(agPastResetTree).toContain('{"$modifier":"foregroundStyle","value":"#8c83dc"}');
    expect(agPastResetTree).toContain('{"$modifier":"frame","value":{"width":1.6,"height":6.2}}');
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

  it("keeps monthly-only providers like Grok Build visible in weekly and session widget periods", () => {
    const grokBuildMonthly: SubscriptionUsageSnapshot["providers"][number] = {
      driver: "cursor",
      name: "Grok Build",
      detail: "Subscription remaining",
      expiresAt: now + 10 * 24 * 60 * 60_000,
      totalWindows: 1,
      windows: [
        { id: "totalPercentUsed", kind: "monthly", label: "Overall", remaining: 82, reset: "" },
      ],
    };
    const snapshot = makeSnapshot([
      makeProvider("claudeAgent", "Claude", 60),
      makeProvider("antigravity", "Antigravity", 54),
      makeProvider("codex", "Codex", 70),
      grokBuildMonthly,
    ]);

    for (const period of ["weekly", "session", "auto"] as const) {
      const smallTree = JSON.stringify(
        SubscriptionUsage(snapshot, {
          widgetFamily: "systemSmall",
          colorScheme: "light",
          widgetRenderingMode: "fullColor",
          isLuminanceReduced: false,
          date: new Date(now),
          configuration: { period },
        }),
      );
      expect(smallTree).toContain('"Grok Build"');
      expect(smallTree).toContain('"82%"');
      expect(smallTree).not.toContain('"-"');
    }
  });
});
