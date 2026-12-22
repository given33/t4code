import {
  Circle,
  HStack,
  Image,
  Rectangle,
  RoundedRectangle,
  Spacer,
  Text,
  VStack,
  ZStack,
} from "@expo/ui/swift-ui";
import {
  accessibilityElement,
  accessibilityLabel,
  clipped,
  containerBackground,
  cornerRadius,
  environment,
  fixedSize,
  font,
  foregroundStyle,
  frame,
  layoutPriority,
  lineLimit,
  monospacedDigit,
  offset,
  opacity,
  padding,
  resizable,
  widgetAccentedRenderingMode,
  widgetURL,
} from "@expo/ui/swift-ui/modifiers";
import { createWidget, type WidgetEnvironment } from "expo-widgets";

import type { SubscriptionUsageSnapshot as SubscriptionUsageProps } from "./subscriptionUsageSnapshot";

type UsageAppearance = "glass" | "monoGlass" | "auto" | "light" | "dark";

type UsageConfiguration = {
  providers?: readonly string[];
  provider?: string;
  period?: "auto" | "weekly" | "session" | "both";
  appearance?: UsageAppearance;
};

export function SubscriptionUsage(
  props: SubscriptionUsageProps,
  widgetEnvironment: WidgetEnvironment<UsageConfiguration> & {
    showsContainerBackground?: boolean;
  },
) {
  "widget";
  // The extension evaluates this function without the app's module scope.
  const family = widgetEnvironment.widgetFamily;
  // Gallery snapshots can render an old timeline entry after it has expired.
  const now = Math.max(widgetEnvironment.date?.getTime() ?? 0, Date.now());
  const accessory = family === "accessoryRectangular";
  const small = family === "systemSmall";
  const medium = family === "systemMedium";
  const large = family === "systemLarge" || family === "systemExtraLarge";
  const simplified = widgetEnvironment.levelOfDetail === "simplified";
  const monochrome =
    (widgetEnvironment.widgetRenderingMode !== undefined &&
      widgetEnvironment.widgetRenderingMode !== "fullColor") ||
    widgetEnvironment.isLuminanceReduced === true;
  const systemScheme: "light" | "dark" =
    widgetEnvironment.colorScheme === "dark" ? "dark" : "light";
  const rawAppearance = widgetEnvironment.configuration?.appearance;
  const appearancePref: UsageAppearance =
    rawAppearance === "glass" ||
    rawAppearance === "monoGlass" ||
    rawAppearance === "auto" ||
    rawAppearance === "light" ||
    rawAppearance === "dark"
      ? rawAppearance
      : "glass";
  const canPaintBackground =
    !accessory && !monochrome && widgetEnvironment.showsContainerBackground !== false;
  const isGlassSurface =
    canPaintBackground && (appearancePref === "glass" || appearancePref === "monoGlass");
  const isSolidSurface =
    canPaintBackground &&
    (appearancePref === "auto" || appearancePref === "light" || appearancePref === "dark");
  const appearance: "light" | "dark" =
    appearancePref === "light" ? "light" : appearancePref === "dark" ? "dark" : systemScheme;
  const isDarkPalette = appearance === "dark";
  const useMonochromeBars = monochrome || appearancePref === "monoGlass";

  const solidLightBg = {
    type: "linearGradient" as const,
    colors: ["#f2f2f6", "#ebebf0"],
    startPoint: { x: 0.5, y: 0 },
    endPoint: { x: 0.5, y: 1 },
  };
  const solidDarkBg = {
    type: "linearGradient" as const,
    colors: ["#26282e", "#1c1e23"],
    startPoint: { x: 0.5, y: 0 },
    endPoint: { x: 0.5, y: 1 },
  };

  // StandBy / iOS Clear mode can remove or own the card; semantic primary/secondary follow host contrast.
  const primary = isSolidSurface ? (isDarkPalette ? "#f2f2f7" : "#1d1d1f") : "primary";
  const secondary = isSolidSurface ? (isDarkPalette ? "#98989f" : "#6e6e73") : "secondary";
  const tertiary = isSolidSurface ? (isDarkPalette ? "#8e8e93" : "#86868b") : "secondary";
  const tertiaryOpacity = useMonochromeBars ? 0.48 : isSolidSurface ? 1 : 0.76;
  const heroTextOpacity = useMonochromeBars ? 0.84 : isSolidSurface ? 1 : 0.88;
  const nameTextOpacity = useMonochromeBars ? 0.72 : isSolidSurface ? 1 : 0.88;
  const dividerColor = isDarkPalette ? "#32343b" : "#e2e4ea";
  const dangerColor = isDarkPalette ? "#ff453a" : "#ff3b30";

  // English until the app publishes its first snapshot in the UI language.
  const text = props.text ?? {
    refresh: "Open T4 to refresh",
    noSessionLimit: "No session limit reported",
    noWeeklyLimit: "No weekly limit reported",
    subscriptionRemaining: "Subscription remaining",
    percentLeft: "{remaining}% left",
    windowPercentLeft: "{window} · {remaining}% left",
    left: "left",
    notApplicable: "N/A",
    openApp: "Open T4",
    noLimits: "No subscription limits available.",
    asOf: "As of {time}",
    tapToConnect: "Tap to connect in T4",
    shortWeekly: "W",
    shortSession: "5h",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- widget fallback until the app publishes translated text
    weeklyLabel: "Weekly",
    sessionLabel: "5-hour",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- widget fallback until the app publishes translated text
    weeklyQuotaLabel: "Weekly",
    unitDay: "d",
    unitDayHour: "h",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- widget fallback until the app publishes translated text
    paceTitle: "Pace",
    paceAhead: "Fast",
    paceOn: "Steady",
    paceUnder: "Slow",
    providerAccessibility: "{provider}. {detail}.",
    windowAccessibility: "{provider}, {window}, {remaining} percent remaining. {reset}. {detail}.",
    moreInApp: {} as Record<string, string>,
  };

  const rawProviders = props.providers ?? [
    {
      driver: "codex",
      name: "Codex",
      // oxlint-disable-next-line t3code/no-untranslated-copy -- widget fallback until the app publishes translated text
      detail: "Open T4 to connect",
      windows: [],
      expiresAt: 0,
      totalWindows: 0,
    },
    {
      driver: "claudeAgent",
      name: "Claude",
      // oxlint-disable-next-line t3code/no-untranslated-copy -- widget fallback until the app publishes translated text
      detail: "Open T4 to connect",
      windows: [],
      expiresAt: 0,
      totalWindows: 0,
    },
    {
      driver: "antigravity",
      name: "Antigravity",
      // oxlint-disable-next-line t3code/no-untranslated-copy -- widget fallback until the app publishes translated text
      detail: "Open T4 to connect",
      windows: [],
      expiresAt: 0,
      totalWindows: 0,
    },
    {
      driver: "cursor",
      name: "Grok Build",
      // oxlint-disable-next-line t3code/no-untranslated-copy -- widget fallback until the app publishes translated text
      detail: "Open T4 to connect",
      windows: [],
      expiresAt: 0,
      totalWindows: 0,
    },
  ];

  const rawSelectedProviders = widgetEnvironment.configuration?.providers;
  const selectedProviders = Array.isArray(rawSelectedProviders)
    ? rawSelectedProviders.filter(
        (id): id is string => typeof id === "string" && id.length > 0 && id !== "all",
      )
    : [];
  const selectedProviderFilter = widgetEnvironment.configuration?.provider ?? "all";
  const period = widgetEnvironment.configuration?.period ?? "auto";

  // Legacy widget configs that picked retired `grok` seamlessly resolve to `cursor` (Grok Build).
  const normalizeSelectedDriver = (id: string) => (id === "grok" ? "cursor" : id);
  const normalizedSelectedFilter =
    selectedProviderFilter === "all" ? "all" : normalizeSelectedDriver(selectedProviderFilter);

  const filteredProviders =
    selectedProviders.length > 0
      ? (() => {
          const seen: Record<string, boolean> = {};
          const ordered: typeof rawProviders = [];
          for (const rawId of selectedProviders) {
            const id = normalizeSelectedDriver(rawId);
            if (seen[id]) continue;
            seen[id] = true;
            const match = rawProviders.find((p) => p.driver === id || p.driver === rawId);
            if (match) ordered.push(match);
          }
          return ordered;
        })()
      : normalizedSelectedFilter === "all"
        ? rawProviders
        : rawProviders.filter(
            (p) => p.driver === normalizedSelectedFilter || p.driver === selectedProviderFilter,
          );

  const maxProviders = accessory ? 2 : small || medium ? 4 : family === "systemExtraLarge" ? 6 : 4;
  const visibleProviders = filteredProviders.slice(0, maxProviders);

  type SnapshotProvider = (typeof rawProviders)[number];
  type SnapshotWindow = SnapshotProvider["windows"][number];

  const providerBarColor = (provider: SnapshotProvider) => {
    switch (provider.driver) {
      case "claudeAgent":
        return isDarkPalette ? "#ee8e6b" : "#e07855";
      case "antigravity":
        return isDarkPalette ? "#9b91e6" : "#6e63d2";
      case "codex":
        return isDarkPalette ? "#5ca4e6" : "#2f7fd4";
      case "cursor":
        return isDarkPalette ? "#4cc099" : "#239972";
      case "grok":
        return isDarkPalette ? "#a1a1aa" : "#52525b";
      case "opencode":
        return isDarkPalette ? "#5cb8f0" : "#2b8fd6";
      case "pi":
        return isDarkPalette ? "#f0ae4a" : "#d98a1f";
      case "muse":
        return isDarkPalette ? "#4d9ff5" : "#1a7be8";
      default:
        return provider.colors?.[appearance] ?? (isDarkPalette ? "#5ca4e6" : "#2f7fd4");
    }
  };

  // Pre-blended opaque softer brand tones so secondary capsules stay gentle while cleanly masking the behind-bar pace needle.
  const providerCapsuleColor = (provider: SnapshotProvider) => {
    switch (provider.driver) {
      case "claudeAgent":
        return isDarkPalette ? "#c97a5e" : "#e89477";
      case "antigravity":
        return isDarkPalette ? "#827ac0" : "#8c83dc";
      case "codex":
        return isDarkPalette ? "#4e89bf" : "#5b9be0";
      case "cursor":
        return isDarkPalette ? "#41a182" : "#52b091";
      case "grok":
        return isDarkPalette ? "#868690" : "#767680";
      case "opencode":
        return isDarkPalette ? "#4e98c7" : "#58a7e0";
      case "pi":
        return isDarkPalette ? "#c79240" : "#e2a34f";
      case "muse":
        return isDarkPalette ? "#4385cc" : "#4c97ee";
      default:
        return providerBarColor(provider);
    }
  };

  const providerIconAsset = (driver: string) => {
    const neutralTint = useMonochromeBars ? secondary : primary;
    switch (driver) {
      case "codex":
        return { assetName: "ProviderCodex", original: false, tintColor: neutralTint };
      case "claudeAgent":
        return {
          assetName: "ProviderClaude",
          original: false,
          tintColor: useMonochromeBars ? secondary : isDarkPalette ? "#ee8e6b" : "#e07855",
        };
      case "antigravity":
        return useMonochromeBars
          ? { assetName: "ProviderAntigravityMono", original: false, tintColor: secondary }
          : { assetName: "ProviderAntigravity", original: true, tintColor: secondary };
      case "cursor":
        return { assetName: "ProviderCursor", original: false, tintColor: neutralTint };
      case "grok":
        return { assetName: "ProviderGrok", original: false, tintColor: neutralTint };
      case "opencode":
        return { assetName: "ProviderOpenCode", original: false, tintColor: neutralTint };
      case "pi":
        return { assetName: "ProviderPi", original: false, tintColor: neutralTint };
      case "muse":
        return {
          assetName: "ProviderMuse",
          original: false,
          tintColor: useMonochromeBars ? secondary : isDarkPalette ? "#4d9ff5" : "#1a7be8",
        };
      default:
        return null;
    }
  };

  // Image views ignore frame/foregroundStyle directly, so size and tint via a square HStack container.
  const renderProviderIcon = (provider: SnapshotProvider, size: number) => {
    const icon = providerIconAsset(provider.driver);
    if (!icon) {
      const dotSize = Math.max(5, Math.round(size * 0.5));
      return (
        <Circle
          modifiers={[
            foregroundStyle(useMonochromeBars ? secondary : providerBarColor(provider)),
            opacity(useMonochromeBars ? 0.72 : 1),
            frame({ width: dotSize, height: dotSize }),
          ]}
        />
      );
    }
    const iconOpacity = useMonochromeBars ? 0.76 : icon.original || isSolidSurface ? 1 : 0.88;
    return (
      <HStack
        modifiers={[
          frame({ width: size, height: size }),
          ...(icon.original ? [] : [foregroundStyle(icon.tintColor)]),
          ...(iconOpacity < 1 ? [opacity(iconOpacity)] : []),
        ]}
      >
        <Image
          assetName={icon.assetName}
          modifiers={
            icon.original ? [resizable(), widgetAccentedRenderingMode("accented")] : [resizable()]
          }
        />
      </HStack>
    );
  };

  const renderWatermark = (provider: SnapshotProvider) => {
    const icon = providerIconAsset(provider.driver);
    if (!icon) return null;
    return (
      <HStack
        modifiers={[
          frame({ width: 112, height: 112 }),
          ...(icon.original ? [] : [foregroundStyle(icon.tintColor)]),
          opacity(icon.original ? 0.065 : 0.045),
          offset({ x: 20, y: 20 }),
        ]}
      >
        <Image assetName={icon.assetName} modifiers={[resizable()]} />
      </HStack>
    );
  };

  const renderResetChip = (label: string, size = 8.5) => (
    <HStack spacing={2} alignment="center">
      <Image
        systemName="hourglass"
        modifiers={[
          font({ size: Math.max(7.2, size - 1), weight: "medium" }),
          foregroundStyle(tertiary),
          opacity(useMonochromeBars ? 0.44 : tertiaryOpacity * 0.85),
        ]}
      />
      <Text
        modifiers={[
          font({ size }),
          monospacedDigit(),
          lineLimit(1),
          layoutPriority(1),
          foregroundStyle(tertiary),
          opacity(tertiaryOpacity),
        ]}
      >
        {label}
      </Text>
    </HStack>
  );

  const paceRemainingFor = (win: SnapshotWindow): number | undefined => {
    const durationMs =
      win.durationMs && win.durationMs > 0
        ? win.durationMs
        : win.kind === "session"
          ? 5 * 60 * 60_000
          : win.kind === "weekly"
            ? 7 * 24 * 60 * 60_000
            : undefined;
    if (win.resetsAt !== undefined && durationMs !== undefined) {
      const leftMs = win.resetsAt - now;
      if (leftMs <= 0) return 0;
      return Math.max(0, Math.min(100, (leftMs / durationMs) * 100));
    }
    return win.paceTimeLeft;
  };

  // Exact 1%-step brand-colored pace needle placed over tiles/capsules without displacing layout.
  const renderExactPaceOverlay = (
    paceLeft: number,
    fillColor: string,
    tickHeight: number,
    isMono: boolean,
    needleWidth = 1.8,
  ) => {
    const clampedPace = Math.max(1, Math.min(99, Math.round(paceLeft)));
    const tens = Math.floor(clampedPace / 10);
    const ones = clampedPace % 10;
    const needleColor = isMono ? primary : fillColor;
    const needleOpacity = isMono ? 0.72 : 0.95;
    const needleRadius = needleWidth / 2;

    return (
      <HStack
        spacing={0}
        alignment="center"
        modifiers={[frame({ maxWidth: Infinity }), frame({ height: tickHeight })]}
      >
        {Array.from({ length: 10 }, (_, t) => {
          if (t !== tens) {
            return (
              <Rectangle
                key={t}
                modifiers={[
                  opacity(0),
                  frame({ maxWidth: Infinity }),
                  frame({ height: tickHeight }),
                ]}
              />
            );
          }
          return (
            <HStack
              key={t}
              spacing={0}
              alignment="center"
              modifiers={[frame({ maxWidth: Infinity }), frame({ height: tickHeight })]}
            >
              {Array.from({ length: 10 }, (_, o) => {
                if (o !== ones) {
                  return (
                    <Rectangle
                      key={o}
                      modifiers={[
                        opacity(0),
                        frame({ maxWidth: Infinity }),
                        frame({ height: tickHeight }),
                      ]}
                    />
                  );
                }
                return (
                  <ZStack
                    key={o}
                    alignment="center"
                    modifiers={[frame({ maxWidth: Infinity }), frame({ height: tickHeight })]}
                  >
                    <RoundedRectangle
                      cornerRadius={needleRadius}
                      modifiers={[
                        foregroundStyle(needleColor),
                        opacity(needleOpacity),
                        frame({ width: needleWidth, height: tickHeight }),
                      ]}
                    />
                  </ZStack>
                );
              })}
            </HStack>
          );
        })}
      </HStack>
    );
  };

  const renderSegmentedScale = (
    remaining: number,
    barColor: string,
    segments: number,
    height: number,
    spacing = 2.2,
    slatRadius = 2.5,
    forceMono = false,
    paceLeft?: number,
    barOpacity?: number,
  ) => {
    const clamped = Math.max(0, Math.min(100, remaining));
    const isMono = forceMono || useMonochromeBars;
    const fillColor = isMono ? primary : clamped <= 0 ? dangerColor : barColor;
    const filled = (clamped / 100) * segments;
    const showPaceTick = !forceMono && paceLeft !== undefined && paceLeft >= 0 && paceLeft <= 100;
    const tickHeight = height + 3;
    const containerHeight = forceMono ? height : tickHeight;
    const fillAlpha = barOpacity ?? (isMono ? 0.68 : 1);
    const opaqueTrackColor = isDarkPalette ? "#383a42" : "#dcdce2";
    const trackStyle = isMono
      ? [foregroundStyle(primary), opacity(0.14)]
      : [foregroundStyle(opaqueTrackColor)];
    return (
      <ZStack
        alignment="center"
        modifiers={[frame({ maxWidth: Infinity }), frame({ height: containerHeight })]}
      >
        <HStack
          spacing={spacing}
          alignment="center"
          modifiers={[frame({ maxWidth: Infinity }), frame({ height })]}
        >
          {Array.from({ length: segments }, (_, index) => {
            const lit = Math.max(0, Math.min(1, filled - index));
            return (
              <ZStack key={index} modifiers={[frame({ maxWidth: Infinity }), frame({ height })]}>
                <RoundedRectangle
                  cornerRadius={slatRadius}
                  modifiers={[...trackStyle, frame({ maxWidth: Infinity }), frame({ height })]}
                />
                {lit > 0 ? (
                  <RoundedRectangle
                    cornerRadius={slatRadius}
                    modifiers={[
                      foregroundStyle(fillColor),
                      opacity(lit * fillAlpha),
                      frame({ maxWidth: Infinity }),
                      frame({ height }),
                    ]}
                  />
                ) : null}
              </ZStack>
            );
          })}
        </HStack>
        {showPaceTick && paceLeft !== undefined
          ? renderExactPaceOverlay(paceLeft, fillColor, tickHeight, isMono)
          : null}
      </ZStack>
    );
  };

  // Pure uninterrupted 3.6pt opaque capsule line with exact 1%-step fill and overlay mini pace needle.
  const renderSlimCapsuleLine = (
    remaining: number,
    capsuleColor: string,
    needleColor: string,
    fillOpacity: number,
    paceLeft?: number,
  ) => {
    const clamped = Math.max(0, Math.min(100, Math.round(remaining)));
    const fillColor = useMonochromeBars ? primary : clamped <= 0 ? dangerColor : capsuleColor;
    const paceColor = useMonochromeBars ? primary : clamped <= 0 ? dangerColor : needleColor;
    const opaqueTrackColor = isDarkPalette ? "#383a42" : "#dcdce2";
    const trackStyle = useMonochromeBars
      ? [foregroundStyle(primary), opacity(0.14)]
      : [foregroundStyle(opaqueTrackColor)];
    const tens = Math.floor(clamped / 10);
    const ones = clamped % 10;
    const showPace = paceLeft !== undefined && paceLeft >= 0 && paceLeft <= 100;
    const miniTickHeight = 6.2;
    return (
      <ZStack
        alignment="center"
        modifiers={[frame({ maxWidth: Infinity }), frame({ height: miniTickHeight })]}
      >
        <ZStack
          alignment="leading"
          modifiers={[
            frame({ maxWidth: Infinity }),
            frame({ height: 3.6 }),
            cornerRadius(10),
            clipped(),
          ]}
        >
          <Rectangle
            modifiers={[...trackStyle, frame({ maxWidth: Infinity }), frame({ height: 3.6 })]}
          />
          {clamped >= 100 ? (
            <Rectangle
              modifiers={[
                foregroundStyle(fillColor),
                opacity(fillOpacity),
                frame({ maxWidth: Infinity }),
                frame({ height: 3.6 }),
              ]}
            />
          ) : clamped > 0 ? (
            <HStack
              spacing={0}
              alignment="center"
              modifiers={[frame({ maxWidth: Infinity }), frame({ height: 3.6 })]}
            >
              {Array.from({ length: 10 }, (_, t) => {
                if (t < tens) {
                  return (
                    <Rectangle
                      key={t}
                      modifiers={[
                        foregroundStyle(fillColor),
                        opacity(fillOpacity),
                        frame({ maxWidth: Infinity }),
                        frame({ height: 3.6 }),
                      ]}
                    />
                  );
                }
                if (t > tens) {
                  return (
                    <Rectangle
                      key={t}
                      modifiers={[
                        opacity(0),
                        frame({ maxWidth: Infinity }),
                        frame({ height: 3.6 }),
                      ]}
                    />
                  );
                }
                return (
                  <HStack
                    key={t}
                    spacing={0}
                    alignment="center"
                    modifiers={[frame({ maxWidth: Infinity }), frame({ height: 3.6 })]}
                  >
                    {Array.from({ length: 10 }, (_, o) => (
                      <Rectangle
                        key={o}
                        modifiers={[
                          foregroundStyle(fillColor),
                          opacity(o < ones ? fillOpacity : 0),
                          frame({ maxWidth: Infinity }),
                          frame({ height: 3.6 }),
                        ]}
                      />
                    ))}
                  </HStack>
                );
              })}
            </HStack>
          ) : null}
        </ZStack>
        {showPace && paceLeft !== undefined
          ? renderExactPaceOverlay(paceLeft, paceColor, miniTickHeight, useMonochromeBars, 1.6)
          : null}
      </ZStack>
    );
  };

  const formatCountdown = (win: SnapshotWindow): string | undefined => {
    if (win.resetsAt !== undefined) {
      const remainingMs = win.resetsAt - now;
      if (remainingMs <= 0) return undefined;
      const totalMinutes = Math.max(1, Math.round(remainingMs / 60_000));
      const days = Math.floor(totalMinutes / (24 * 60));
      const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
      const minutes = totalMinutes % 60;
      if (days > 0) {
        const dayUnit = text.unitDay ?? "d";
        const hourUnit = text.unitDayHour ?? "h";
        const sep = dayUnit === "d" ? " " : "";
        return hours > 0 ? `${days}${dayUnit}${sep}${hours}${hourUnit}` : `${days}${dayUnit}`;
      }
      if (hours > 0) {
        return minutes > 0 ? `${hours}h${minutes}m` : `${hours}h`;
      }
      return `${minutes}m`;
    }
    return win.shortReset;
  };

  const windowDisplayLabel = (provider: SnapshotProvider, win: SnapshotWindow) => {
    if (provider.driver === "antigravity") {
      // oxlint-disable-next-line t3code/no-untranslated-copy -- brand name + localized short badge
      if (win.kind === "session") return `Gemini · ${text.shortSession}`;
      // oxlint-disable-next-line t3code/no-untranslated-copy -- brand name + localized short badge
      if (win.kind === "weekly") return `Gemini · ${text.shortWeekly}`;
    }
    if (win.kind === "session") return text.sessionLabel;
    if (win.kind === "weekly") return text.weeklyLabel;
    return win.label;
  };

  const visibleCountdownFor = (win: SnapshotWindow): string | undefined => {
    if (win.kind === "session" && win.remaining > 0) return undefined;
    return formatCountdown(win);
  };

  const paceDisplayText = (pace: SnapshotWindow["pace"]) => {
    if (pace === "ahead") return text.paceAhead;
    if (pace === "on") return text.paceOn;
    if (pace === "under") return text.paceUnder;
    return undefined;
  };

  const percentColor = (remaining: number) =>
    remaining <= 0 && !useMonochromeBars ? dangerColor : primary;

  const compactBucketLabel = (provider: SnapshotProvider, win: SnapshotWindow) => {
    if (win.kind === "session") return text.shortSession;
    const trimmed = win.label
      .replace(/^(?:weekly|周(?:额度)?)\s*[·•:\-–—]\s*/iu, "")
      .replace(/\s+(?:weekly|models|quota|limit)$/i, "")
      .replace(/额度$/u, "")
      .trim();
    const withoutProvider = trimmed.startsWith(`${provider.name} `)
      ? trimmed.slice(provider.name.length + 1).trim()
      : trimmed;
    return withoutProvider || win.label;
  };

  const singleWindowQuietLabel = (provider: SnapshotProvider, win: SnapshotWindow) => {
    if (win.kind === "weekly") return text.weeklyQuotaLabel ?? text.weeklyLabel;
    if (win.kind === "session") return text.sessionLabel;
    if (win.label.startsWith(`${provider.name} `)) {
      const stripped = win.label.slice(provider.name.length + 1).trim();
      if (stripped) return stripped;
    }
    return win.label;
  };

  const shortKindTag = (win: SnapshotWindow) => (win.kind === "session" ? text.shortSession : "");

  const pickWindows = (provider: SnapshotProvider) => {
    // Keep every known window visible so the widget always matches the in-app Limits view
    // instead of blanking out readings after a reset or age deadline.
    const windows = provider.windows;
    const isOwnGemini = (w: SnapshotWindow) =>
      provider.driver !== "antigravity" || !w.id || /^gemini-/i.test(w.id);
    const weekly =
      windows.find(
        (w) =>
          w.kind === "weekly" && (provider.driver !== "antigravity" || w.id === "gemini-weekly"),
      ) ??
      windows.find((w) => w.kind === "weekly" && isOwnGemini(w)) ??
      windows.find((w) => w.kind === "weekly");
    const session =
      windows.find(
        (w) => w.kind === "session" && (provider.driver !== "antigravity" || w.id === "gemini-5h"),
      ) ??
      windows.find((w) => w.kind === "session" && isOwnGemini(w)) ??
      windows.find((w) => w.kind === "session");
    const fallback = windows.find((w) => isOwnGemini(w)) ?? windows[0];
    const nonSessionFallback =
      windows.find((w) => w.kind !== "session" && isOwnGemini(w)) ??
      windows.find((w) => w.kind !== "session");
    if (period === "weekly") {
      // Monthly/custom-cycle providers (e.g. Grok Build) have no weekly bucket; show their primary non-session quota.
      const primaryLongCycle = weekly ?? nonSessionFallback;
      return {
        stale: false,
        weekly: primaryLongCycle,
        session: undefined,
        shown: primaryLongCycle ? [primaryLongCycle] : [],
      };
    }
    if (period === "session") {
      // Providers without either a 5h or weekly bucket (e.g. monthly-only Grok Build) still show their primary quota.
      const primaryShortCycle = session ?? (!weekly ? fallback : undefined);
      return {
        stale: false,
        weekly: undefined,
        session: primaryShortCycle,
        shown: primaryShortCycle ? [primaryShortCycle] : [],
      };
    }
    // Both / Auto: keep 5h session first, then weekly, plus own extra buckets (never Antigravity 3P windows).
    const pair = [session, weekly].filter((w): w is SnapshotWindow => w !== undefined);
    const extras = windows.filter((w) => !pair.includes(w) && isOwnGemini(w));
    return {
      stale: false,
      weekly,
      session,
      shown: pair.length > 0 ? [...pair, ...extras] : fallback ? [fallback] : [],
    };
  };

  const primaryAutoWindow = (picked: ReturnType<typeof pickWindows>) => {
    if (period === "session") return picked.session ?? picked.shown[0];
    if (period === "weekly") return picked.weekly ?? picked.shown[0];
    // Default to weekly quota; only escalate to 5h session when weekly still has quota
    // and 5h is exhausted or critically low (<= 5%) so the user spots an imminent block.
    if (picked.weekly) {
      if (picked.weekly.remaining > 0 && picked.session && picked.session.remaining <= 5) {
        return picked.session;
      }
      return picked.weekly;
    }
    return picked.session ?? picked.shown[0];
  };

  // Lock Screen (accessoryRectangular) — Crisp monochrome 2-row segmented scale
  if (accessory) {
    return (
      <VStack alignment="leading" spacing={6} modifiers={props.url ? [widgetURL(props.url)] : []}>
        {visibleProviders.length === 0 ? (
          <Text modifiers={[font({ textStyle: "caption" }), foregroundStyle(secondary)]}>
            {text.noLimits}
          </Text>
        ) : (
          visibleProviders.map((provider) => {
            const picked = pickWindows(provider);
            const target = primaryAutoWindow(picked);
            const kindTag = target ? shortKindTag(target) : "";
            return (
              <VStack key={provider.driver} alignment="leading" spacing={3}>
                <HStack spacing={4} alignment="center">
                  {renderProviderIcon(provider, 11)}
                  <Text
                    modifiers={[
                      font({ size: 11, weight: "semibold" }),
                      lineLimit(1),
                      foregroundStyle(primary),
                    ]}
                  >
                    {kindTag ? `${provider.name} · ${kindTag}` : provider.name}
                  </Text>
                  <Spacer minLength={2} />
                  <Text
                    modifiers={[
                      font({ size: 11, weight: "bold" }),
                      monospacedDigit(),
                      lineLimit(1),
                      layoutPriority(1),
                      foregroundStyle(primary),
                    ]}
                  >
                    {target
                      ? `${target.remaining}%`
                      : picked.stale
                        ? text.openApp
                        : text.notApplicable}
                  </Text>
                </HStack>
                {target
                  ? renderSegmentedScale(target.remaining, primary, 14, 4.5, 1.5, 1, true)
                  : null}
              </VStack>
            );
          })
        )}
      </VStack>
    );
  }

  const rootModifiers = [
    ...(props.url ? [widgetURL(props.url)] : []),
    ...(isGlassSurface
      ? [containerBackground({ type: "material", material: "thick" }, "widget")]
      : isSolidSurface
        ? [
            containerBackground(isDarkPalette ? solidDarkBg : solidLightBg, "widget"),
            environment("colorScheme", appearance),
          ]
        : []),
  ];

  const disconnectedFooter = !props.checkedAt ? (
    <Text modifiers={[font({ size: 9.5 }), foregroundStyle(secondary), lineLimit(1)]}>
      {text.tapToConnect}
    </Text>
  ) : null;

  // Small Widget — Single Provider Hero Card (Nowdex Segmented Style + Subtle Corner Watermark)
  if (small && visibleProviders.length === 1) {
    const provider = visibleProviders[0]!;
    const color = providerBarColor(provider);
    const picked = pickWindows(provider);
    const isCursorMulti = provider.driver === "cursor" && picked.shown.length > 1;
    const shown = isCursorMulti ? picked.shown.slice(0, 3) : picked.shown.slice(0, 2);
    const soloWindow = shown.length === 1 ? shown[0] : undefined;
    const soloPace = soloWindow ? paceDisplayText(soloWindow.pace) : undefined;

    return (
      <ZStack
        alignment="bottomTrailing"
        modifiers={[
          ...rootModifiers,
          frame({ maxWidth: Infinity, maxHeight: Infinity }),
          clipped(),
        ]}
      >
        {renderWatermark(provider)}
        <VStack
          alignment="leading"
          spacing={0}
          modifiers={[frame({ maxWidth: Infinity, maxHeight: Infinity, alignment: "topLeading" })]}
        >
          <HStack spacing={5} alignment="center">
            {renderProviderIcon(provider, 14)}
            <Text
              modifiers={[
                font({ size: 12, weight: "semibold" }),
                foregroundStyle(primary),
                lineLimit(1),
              ]}
            >
              {provider.name}
            </Text>
            <Spacer minLength={0} />
          </HStack>

          {shown.length === 0 ? (
            <VStack alignment="leading" spacing={4}>
              <Spacer minLength={0} />
              <Text modifiers={[font({ size: 11 }), foregroundStyle(secondary), lineLimit(2)]}>
                {picked.stale
                  ? text.refresh
                  : period === "session" && provider.windows.length > 0
                    ? text.noSessionLimit
                    : provider.detail}
              </Text>
              <Spacer minLength={0} />
              {disconnectedFooter}
            </VStack>
          ) : isCursorMulti ? (
            <VStack alignment="leading" spacing={0}>
              {(() => {
                const lead = shown[0]!;
                const subRows = shown.slice(1, 3);
                const leadCountdown = visibleCountdownFor(lead);
                return (
                  <>
                    <Spacer minLength={6} />
                    <HStack alignment="bottom" spacing={4}>
                      <VStack alignment="leading" spacing={2}>
                        <Text
                          modifiers={[
                            font({ size: 10, weight: "semibold" }),
                            foregroundStyle(primary),
                            opacity(0.85),
                            lineLimit(1),
                          ]}
                        >
                          {lead.label}
                        </Text>
                        {leadCountdown ? renderResetChip(leadCountdown, 8.5) : null}
                      </VStack>
                      <Spacer minLength={2} />
                      <HStack alignment="bottom" spacing={1}>
                        <Text
                          modifiers={[
                            font({ size: 26, weight: "regular" }),
                            monospacedDigit(),
                            lineLimit(1),
                            layoutPriority(1),
                            foregroundStyle(percentColor(lead.remaining)),
                          ]}
                        >
                          {String(lead.remaining)}
                        </Text>
                        <Text
                          modifiers={[
                            font({ size: 9.5, weight: "medium" }),
                            foregroundStyle(secondary),
                            padding({ bottom: 3 }),
                          ]}
                        >
                          %
                        </Text>
                      </HStack>
                    </HStack>
                    <Spacer minLength={5} />
                    {renderSegmentedScale(
                      lead.remaining,
                      color,
                      12,
                      10,
                      2.2,
                      2.6,
                      false,
                      paceRemainingFor(lead),
                    )}
                    <Spacer minLength={8} />
                    <VStack alignment="leading" spacing={5}>
                      {subRows.map((sub) => (
                        <HStack key={sub.id ?? sub.label} spacing={5} alignment="center">
                          <Text
                            modifiers={[
                              font({ size: 9, weight: "medium" }),
                              foregroundStyle(secondary),
                              lineLimit(1),
                              frame({ width: 36, alignment: "leading" }),
                            ]}
                          >
                            {sub.label.replace(/ Models$/i, "")}
                          </Text>
                          {renderSegmentedScale(
                            sub.remaining,
                            color,
                            10,
                            5.5,
                            1.8,
                            1.8,
                            false,
                            paceRemainingFor(sub),
                          )}
                          <Text
                            modifiers={[
                              font({ size: 10, weight: "semibold" }),
                              monospacedDigit(),
                              lineLimit(1),
                              fixedSize({ horizontal: true, vertical: false }),
                              layoutPriority(1),
                              frame({ minWidth: 34, alignment: "trailing" }),
                              foregroundStyle(percentColor(sub.remaining)),
                            ]}
                          >
                            {`${sub.remaining}%`}
                          </Text>
                        </HStack>
                      ))}
                    </VStack>
                  </>
                );
              })()}
            </VStack>
          ) : soloWindow ? (
            <VStack
              alignment="leading"
              spacing={0}
              modifiers={[
                frame({ maxWidth: Infinity, maxHeight: Infinity, alignment: "topLeading" }),
                accessibilityElement("ignore"),
                accessibilityLabel(
                  text.windowAccessibility
                    .replace("{provider}", provider.name)
                    .replace("{window}", soloWindow.label)
                    .replace("{remaining}", String(soloWindow.remaining))
                    .replace("{reset}", soloWindow.reset)
                    .replace("{detail}", provider.detail),
                ),
              ]}
            >
              <Spacer minLength={8} />
              <HStack alignment="bottom" spacing={4}>
                <VStack alignment="leading" spacing={2}>
                  <Text
                    modifiers={[
                      font({ size: 10, weight: "semibold" }),
                      foregroundStyle(primary),
                      opacity(0.85),
                      lineLimit(1),
                    ]}
                  >
                    {windowDisplayLabel(provider, soloWindow)}
                  </Text>
                  {(() => {
                    const countdown = visibleCountdownFor(soloWindow);
                    return countdown ? renderResetChip(countdown, 8.5) : null;
                  })()}
                </VStack>
                <Spacer minLength={2} />
                <HStack alignment="bottom" spacing={1}>
                  <Text
                    modifiers={[
                      font({ size: 36, weight: "regular" }),
                      monospacedDigit(),
                      lineLimit(1),
                      layoutPriority(1),
                      foregroundStyle(percentColor(soloWindow.remaining)),
                    ]}
                  >
                    {String(soloWindow.remaining)}
                  </Text>
                  <Text
                    modifiers={[
                      font({ size: 10, weight: "medium" }),
                      foregroundStyle(secondary),
                      padding({ bottom: 5 }),
                    ]}
                  >
                    %
                  </Text>
                </HStack>
              </HStack>
              <Spacer minLength={10} />
              {renderSegmentedScale(
                soloWindow.remaining,
                color,
                12,
                11,
                2.2,
                2.8,
                false,
                paceRemainingFor(soloWindow),
              )}
              <Spacer minLength={0} />
              {soloPace ? (
                <VStack alignment="leading" spacing={6}>
                  <Rectangle
                    modifiers={[
                      foregroundStyle(dividerColor),
                      frame({ maxWidth: Infinity }),
                      frame({ height: 1 }),
                    ]}
                  />
                  <HStack alignment="center">
                    <Text modifiers={[font({ size: 9.5 }), foregroundStyle(secondary)]}>
                      {text.paceTitle}
                    </Text>
                    <Spacer minLength={2} />
                    <Text
                      modifiers={[
                        font({ size: 9.5, weight: "semibold" }),
                        foregroundStyle(primary),
                      ]}
                    >
                      {soloPace}
                    </Text>
                  </HStack>
                </VStack>
              ) : null}
            </VStack>
          ) : (
            <VStack alignment="leading" spacing={0}>
              <Spacer minLength={4} />
              <VStack alignment="leading" spacing={10}>
                {shown.map((win) => {
                  const countdown = visibleCountdownFor(win);
                  return (
                    <VStack
                      key={`${win.kind}:${win.label}`}
                      alignment="leading"
                      spacing={4}
                      modifiers={[
                        accessibilityElement("ignore"),
                        accessibilityLabel(
                          text.windowAccessibility
                            .replace("{provider}", provider.name)
                            .replace("{window}", win.label)
                            .replace("{remaining}", String(win.remaining))
                            .replace("{reset}", win.reset)
                            .replace("{detail}", provider.detail),
                        ),
                      ]}
                    >
                      <HStack alignment="bottom" spacing={4}>
                        <VStack alignment="leading" spacing={1.5}>
                          <Text
                            modifiers={[
                              font({ size: 10, weight: "semibold" }),
                              foregroundStyle(primary),
                              opacity(0.85),
                              lineLimit(1),
                            ]}
                          >
                            {windowDisplayLabel(provider, win)}
                          </Text>
                          {countdown ? renderResetChip(countdown, 8.5) : null}
                        </VStack>
                        <Spacer minLength={2} />
                        <HStack alignment="bottom" spacing={1}>
                          <Text
                            modifiers={[
                              font({ size: 25, weight: "regular" }),
                              monospacedDigit(),
                              lineLimit(1),
                              layoutPriority(1),
                              foregroundStyle(percentColor(win.remaining)),
                            ]}
                          >
                            {String(win.remaining)}
                          </Text>
                          <Text
                            modifiers={[
                              font({ size: 9, weight: "medium" }),
                              foregroundStyle(secondary),
                              padding({ bottom: 3 }),
                            ]}
                          >
                            %
                          </Text>
                        </HStack>
                      </HStack>
                      {renderSegmentedScale(
                        win.remaining,
                        color,
                        12,
                        10,
                        2.2,
                        2.6,
                        false,
                        paceRemainingFor(win),
                      )}
                    </VStack>
                  );
                })}
              </VStack>
              <Spacer minLength={0} />
            </VStack>
          )}
        </VStack>
      </ZStack>
    );
  }

  // Small Widget — Compact 4-in-1 Multi-Provider Stack (Nowdex Mini Segmented Scale)
  if (small || simplified) {
    const renderSmallRow = (provider: SnapshotProvider) => {
      const color = providerBarColor(provider);
      const picked = pickWindows(provider);
      const target = primaryAutoWindow(picked);
      const kindTag = target ? shortKindTag(target) : "";
      return (
        <VStack
          key={provider.driver}
          alignment="leading"
          spacing={3}
          modifiers={[
            frame({ maxWidth: Infinity, alignment: "leading" }),
            accessibilityElement("ignore"),
            accessibilityLabel(
              target
                ? text.windowAccessibility
                    .replace("{provider}", provider.name)
                    .replace("{window}", target.label)
                    .replace("{remaining}", String(target.remaining))
                    .replace("{reset}", target.reset)
                    .replace("{detail}", provider.detail)
                : text.providerAccessibility
                    .replace("{provider}", provider.name)
                    .replace("{detail}", picked.stale ? text.refresh : provider.detail),
            ),
          ]}
        >
          <HStack spacing={4} alignment="center">
            {renderProviderIcon(provider, 11.5)}
            <Text
              modifiers={[
                font({ size: 11, weight: "semibold" }),
                foregroundStyle(primary),
                lineLimit(1),
              ]}
            >
              {provider.name}
            </Text>
            {kindTag ? (
              <Text
                modifiers={[
                  font({ size: 9, weight: "medium" }),
                  foregroundStyle(secondary),
                  lineLimit(1),
                ]}
              >
                {kindTag}
              </Text>
            ) : null}
            <Spacer minLength={2} />
            <Text
              modifiers={[
                font({ size: 11, weight: "bold" }),
                monospacedDigit(),
                layoutPriority(1),
                foregroundStyle(target ? percentColor(target.remaining) : secondary),
              ]}
            >
              {target ? `${target.remaining}%` : "-"}
            </Text>
          </HStack>
          {renderSegmentedScale(
            target ? target.remaining : 0,
            color,
            12,
            6,
            2,
            1.8,
            false,
            target ? paceRemainingFor(target) : undefined,
          )}
        </VStack>
      );
    };

    const evenlyDistribute = visibleProviders.length >= 4;
    return (
      <VStack alignment="leading" spacing={0} modifiers={rootModifiers}>
        {visibleProviders.length === 0 ? (
          <VStack alignment="leading" spacing={4}>
            <Spacer minLength={0} />
            <Text modifiers={[font({ textStyle: "caption" }), foregroundStyle(secondary)]}>
              {text.noLimits}
            </Text>
            <Spacer minLength={0} />
          </VStack>
        ) : evenlyDistribute ? (
          visibleProviders.flatMap((provider, index) => [
            index > 0 ? <Spacer key={`gap-${provider.driver}`} minLength={2} /> : null,
            renderSmallRow(provider),
          ])
        ) : (
          <VStack alignment="leading" spacing={0}>
            <Spacer minLength={0} />
            <VStack alignment="leading" spacing={visibleProviders.length === 3 ? 10 : 12}>
              {visibleProviders.map(renderSmallRow)}
            </VStack>
            <Spacer minLength={0} />
          </VStack>
        )}
        {!props.checkedAt && visibleProviders.every((p) => p.windows.length === 0) ? (
          <VStack alignment="leading" spacing={0}>
            <Spacer minLength={4} />
            {disconnectedFooter}
          </VStack>
        ) : null}
      </VStack>
    );
  }

  // Medium Widget — Borderless 2x2 Matrix for 3-4 Providers (Weekly Hero + 20-slat Comb + Slim 3.2pt Secondary Line)
  const renderMediumCell = (provider: SnapshotProvider) => {
    const color = providerBarColor(provider);
    const capsuleColor = providerCapsuleColor(provider);
    const picked = pickWindows(provider);
    const primaryWin =
      period === "session"
        ? (picked.session ?? picked.shown[0])
        : period === "weekly"
          ? (picked.weekly ?? picked.shown[0])
          : (picked.weekly ?? picked.shown[0]);
    const sessionWin =
      period === "auto" || period === "both"
        ? picked.session && picked.session !== primaryWin
          ? picked.session
          : undefined
        : undefined;
    const extraWin =
      period === "auto" || period === "both"
        ? picked.shown.find((w) => w !== primaryWin && w !== sessionWin)
        : undefined;
    const isThreeLine = Boolean(primaryWin && extraWin && sessionWin);
    const soloSecondary = !isThreeLine ? (sessionWin ?? extraWin) : undefined;
    const isTwoLine = Boolean(primaryWin && soloSecondary);

    const primaryCountdown = primaryWin ? visibleCountdownFor(primaryWin) : undefined;
    const sessionExhaustedCountdown =
      sessionWin && sessionWin.remaining <= 0 ? formatCountdown(sessionWin) : undefined;
    const extraCountdown = extraWin ? visibleCountdownFor(extraWin) : undefined;
    const headerCountdown = !primaryWin
      ? undefined
      : primaryWin.remaining > 0 && sessionExhaustedCountdown
        ? sessionExhaustedCountdown
        : primaryWin.remaining <= 0
          ? (primaryCountdown ?? sessionExhaustedCountdown ?? extraCountdown)
          : (primaryCountdown ?? extraCountdown);

    const capsuleOpacity = useMonochromeBars ? 0.54 : 1;

    return (
      <VStack
        key={provider.driver}
        alignment="leading"
        spacing={2.5}
        modifiers={[
          frame({ maxWidth: Infinity, alignment: "leading" }),
          fixedSize({ horizontal: false, vertical: true }),
        ]}
      >
        <HStack spacing={4.5} alignment="center">
          {renderProviderIcon(provider, 12.5)}
          <Text
            modifiers={[
              font({ size: 11.5, weight: "semibold" }),
              foregroundStyle(primary),
              opacity(nameTextOpacity),
              lineLimit(1),
            ]}
          >
            {provider.name}
          </Text>
          <Spacer minLength={2} />
          {headerCountdown ? renderResetChip(headerCountdown, 8.5) : null}
        </HStack>

        {!primaryWin ? (
          <VStack
            alignment="leading"
            spacing={0}
            modifiers={[frame({ height: 40, alignment: "leading" })]}
          >
            <Spacer minLength={0} />
            <Text modifiers={[font({ size: 10 }), foregroundStyle(secondary), lineLimit(2)]}>
              {picked.stale
                ? text.refresh
                : period === "session" && provider.windows.length > 0
                  ? text.noSessionLimit
                  : period === "weekly" && provider.windows.length > 0
                    ? text.noWeeklyLimit
                    : provider.detail}
            </Text>
            <Spacer minLength={0} />
          </VStack>
        ) : (
          <VStack
            alignment="leading"
            spacing={3}
            modifiers={[
              accessibilityElement("ignore"),
              accessibilityLabel(
                text.windowAccessibility
                  .replace("{provider}", provider.name)
                  .replace("{window}", primaryWin.label)
                  .replace("{remaining}", String(primaryWin.remaining))
                  .replace("{reset}", primaryWin.reset)
                  .replace("{detail}", provider.detail),
              ),
            ]}
          >
            <HStack
              alignment="lastTextBaseline"
              spacing={4}
              modifiers={[frame({ minHeight: 18, alignment: "bottom" })]}
            >
              <HStack alignment="lastTextBaseline" spacing={1}>
                <Text
                  modifiers={[
                    font({ size: 13, weight: "semibold" }),
                    monospacedDigit(),
                    lineLimit(1),
                    layoutPriority(1),
                    foregroundStyle(percentColor(primaryWin.remaining)),
                    opacity(heroTextOpacity),
                  ]}
                >
                  {String(primaryWin.remaining)}
                </Text>
                <Text
                  modifiers={[
                    font({ size: 8.5, weight: "medium" }),
                    foregroundStyle(tertiary),
                    opacity(tertiaryOpacity),
                  ]}
                >
                  %
                </Text>
              </HStack>
              <Spacer minLength={2} />
              {isThreeLine && extraWin && sessionWin ? (
                <VStack alignment="trailing" spacing={1}>
                  <Text
                    modifiers={[
                      font({ size: 8.5, weight: "medium" }),
                      monospacedDigit(),
                      lineLimit(1),
                      foregroundStyle(tertiary),
                      opacity(tertiaryOpacity),
                    ]}
                  >
                    {`${compactBucketLabel(provider, extraWin)} ${extraWin.remaining}%`}
                  </Text>
                  <Text
                    modifiers={[
                      font({ size: 8.5, weight: "medium" }),
                      monospacedDigit(),
                      lineLimit(1),
                      foregroundStyle(tertiary),
                      opacity(tertiaryOpacity),
                    ]}
                  >
                    {`${text.shortSession} ${sessionWin.remaining}%`}
                  </Text>
                </VStack>
              ) : isTwoLine && soloSecondary ? (
                <Text
                  modifiers={[
                    font({ size: 8.5, weight: "medium" }),
                    monospacedDigit(),
                    lineLimit(1),
                    foregroundStyle(tertiary),
                    opacity(tertiaryOpacity),
                  ]}
                >
                  {`${compactBucketLabel(provider, soloSecondary)} ${soloSecondary.remaining}%`}
                </Text>
              ) : (
                <Text
                  modifiers={[
                    font({ size: 8.5, weight: "medium" }),
                    lineLimit(1),
                    foregroundStyle(tertiary),
                    opacity(tertiaryOpacity),
                  ]}
                >
                  {singleWindowQuietLabel(provider, primaryWin)}
                </Text>
              )}
            </HStack>

            <VStack
              alignment="leading"
              spacing={0}
              modifiers={[frame({ height: 20, alignment: "bottom" })]}
            >
              {isThreeLine && extraWin && sessionWin ? (
                <VStack alignment="leading" spacing={2}>
                  {renderSegmentedScale(
                    primaryWin.remaining,
                    color,
                    12,
                    8.6,
                    2.2,
                    2.5,
                    false,
                    paceRemainingFor(primaryWin),
                  )}
                  <HStack spacing={5} alignment="center">
                    {renderSlimCapsuleLine(
                      extraWin.remaining,
                      capsuleColor,
                      color,
                      capsuleOpacity,
                      paceRemainingFor(extraWin),
                    )}
                    {renderSlimCapsuleLine(
                      sessionWin.remaining,
                      capsuleColor,
                      color,
                      capsuleOpacity,
                      paceRemainingFor(sessionWin),
                    )}
                  </HStack>
                </VStack>
              ) : isTwoLine && soloSecondary ? (
                <VStack alignment="leading" spacing={2}>
                  {renderSegmentedScale(
                    primaryWin.remaining,
                    color,
                    12,
                    8.6,
                    2.2,
                    2.5,
                    false,
                    paceRemainingFor(primaryWin),
                  )}
                  {renderSlimCapsuleLine(
                    soloSecondary.remaining,
                    capsuleColor,
                    color,
                    capsuleOpacity,
                    paceRemainingFor(soloSecondary),
                  )}
                </VStack>
              ) : (
                renderSegmentedScale(
                  primaryWin.remaining,
                  color,
                  12,
                  10.6,
                  2.2,
                  2.8,
                  false,
                  paceRemainingFor(primaryWin),
                )
              )}
            </VStack>
          </VStack>
        )}
      </VStack>
    );
  };

  if (medium && visibleProviders.length >= 3) {
    const topRow = visibleProviders.slice(0, 2);
    const bottomRow = visibleProviders.slice(2, 4);
    return (
      <VStack
        alignment="leading"
        spacing={15}
        modifiers={[
          ...rootModifiers,
          frame({ maxWidth: Infinity, maxHeight: Infinity, alignment: "center" }),
        ]}
      >
        <HStack alignment="top" spacing={15}>
          {topRow.map(renderMediumCell)}
        </HStack>
        <HStack alignment="top" spacing={15}>
          {bottomRow.map(renderMediumCell)}
          {bottomRow.length === 1 ? (
            <VStack modifiers={[frame({ maxWidth: Infinity })]}>
              <Spacer minLength={0} />
            </VStack>
          ) : null}
        </HStack>
      </VStack>
    );
  }

  // Large Widget — 4-Provider Detailed Card (Side-by-side 5h / Weekly for 2-window providers)
  const renderLargeProvider = (provider: SnapshotProvider, index: number) => {
    const color = providerBarColor(provider);
    const picked = pickWindows(provider);
    const shown = picked.shown.slice(0, 2);
    const paceLabel = paceDisplayText(shown[0]?.pace ?? shown[1]?.pace);
    return (
      <VStack
        key={provider.driver}
        alignment="leading"
        spacing={6}
        modifiers={[
          frame({ maxWidth: Infinity, alignment: "leading" }),
          fixedSize({ horizontal: false, vertical: true }),
        ]}
      >
        {index > 0 ? (
          <Rectangle
            modifiers={[
              foregroundStyle(dividerColor),
              frame({ maxWidth: Infinity }),
              frame({ height: 1 }),
            ]}
          />
        ) : null}
        <HStack spacing={6} alignment="center">
          {renderProviderIcon(provider, 14)}
          <Text
            modifiers={[
              font({ size: 12.5, weight: "bold" }),
              foregroundStyle(primary),
              lineLimit(1),
            ]}
          >
            {provider.name}
          </Text>
          <Spacer minLength={4} />
          {paceLabel ? (
            <Text modifiers={[font({ size: 10 }), foregroundStyle(secondary), lineLimit(1)]}>
              {paceLabel}
            </Text>
          ) : null}
        </HStack>
        {shown.length === 0 ? (
          <Text modifiers={[font({ size: 11 }), foregroundStyle(secondary), lineLimit(1)]}>
            {picked.stale
              ? text.refresh
              : period === "session" && provider.windows.length > 0
                ? text.noSessionLimit
                : period === "weekly" && provider.windows.length > 0
                  ? text.noWeeklyLimit
                  : provider.detail}
          </Text>
        ) : shown.length === 2 ? (
          <HStack alignment="top" spacing={12}>
            {shown.map((win) => {
              const countdown = visibleCountdownFor(win);
              const label =
                win.kind === "session"
                  ? (text.sessionLabel ?? win.label)
                  : win.kind === "weekly"
                    ? (text.weeklyLabel ?? win.label)
                    : win.label;
              return (
                <VStack
                  key={`${win.kind}:${win.label}`}
                  alignment="leading"
                  spacing={4}
                  modifiers={[
                    frame({ maxWidth: Infinity, alignment: "leading" }),
                    accessibilityElement("ignore"),
                    accessibilityLabel(
                      text.windowAccessibility
                        .replace("{provider}", provider.name)
                        .replace("{window}", win.label)
                        .replace("{remaining}", String(win.remaining))
                        .replace("{reset}", win.reset)
                        .replace("{detail}", provider.detail),
                    ),
                  ]}
                >
                  <HStack spacing={4} alignment="center">
                    <Text
                      modifiers={[
                        font({ size: 10, weight: "medium" }),
                        foregroundStyle(secondary),
                        lineLimit(1),
                      ]}
                    >
                      {countdown ? `${label} · ${countdown}` : label}
                    </Text>
                    <Spacer minLength={2} />
                    <Text
                      modifiers={[
                        font({ size: 11.5, weight: "bold" }),
                        monospacedDigit(),
                        layoutPriority(1),
                        foregroundStyle(percentColor(win.remaining)),
                      ]}
                    >
                      {`${win.remaining}%`}
                    </Text>
                  </HStack>
                  {renderSegmentedScale(
                    win.remaining,
                    color,
                    12,
                    8.5,
                    2.2,
                    2.5,
                    false,
                    paceRemainingFor(win),
                  )}
                </VStack>
              );
            })}
          </HStack>
        ) : (
          (() => {
            const win = shown[0]!;
            const countdown = visibleCountdownFor(win);
            return (
              <VStack
                alignment="leading"
                spacing={4}
                modifiers={[
                  frame({ maxWidth: Infinity, alignment: "leading" }),
                  accessibilityElement("ignore"),
                  accessibilityLabel(
                    text.windowAccessibility
                      .replace("{provider}", provider.name)
                      .replace("{window}", win.label)
                      .replace("{remaining}", String(win.remaining))
                      .replace("{reset}", win.reset)
                      .replace("{detail}", provider.detail),
                  ),
                ]}
              >
                <HStack spacing={6} alignment="center">
                  <Text
                    modifiers={[
                      font({ size: 10, weight: "medium" }),
                      foregroundStyle(secondary),
                      lineLimit(1),
                    ]}
                  >
                    {win.kind === "weekly" ? (text.weeklyQuotaLabel ?? win.label) : win.label}
                  </Text>
                  <Spacer minLength={2} />
                  {countdown ? renderResetChip(countdown, 9) : null}
                  <Text
                    modifiers={[
                      font({ size: 11.5, weight: "bold" }),
                      monospacedDigit(),
                      layoutPriority(1),
                      foregroundStyle(percentColor(win.remaining)),
                    ]}
                  >
                    {`${win.remaining}%`}
                  </Text>
                </HStack>
                {renderSegmentedScale(
                  win.remaining,
                  color,
                  20,
                  8.5,
                  2.2,
                  2.5,
                  false,
                  paceRemainingFor(win),
                )}
              </VStack>
            );
          })()
        )}
      </VStack>
    );
  };

  // Medium Widget — 1-2 Providers Detailed Columns
  const renderDetailedMediumProvider = (provider: SnapshotProvider) => {
    const color = providerBarColor(provider);
    const picked = pickWindows(provider);
    const shown = picked.shown.slice(0, 2);
    return (
      <VStack
        key={provider.driver}
        alignment="leading"
        spacing={6}
        modifiers={[
          frame({ maxWidth: Infinity, alignment: "leading" }),
          fixedSize({ horizontal: false, vertical: true }),
        ]}
      >
        <HStack spacing={6} alignment="center">
          {renderProviderIcon(provider, 15)}
          <Text
            modifiers={[
              font({ size: 13.5, weight: "bold" }),
              foregroundStyle(primary),
              lineLimit(1),
            ]}
          >
            {provider.name}
          </Text>
          <Spacer minLength={2} />
        </HStack>
        {shown.length === 0 ? (
          <Text modifiers={[font({ size: 11 }), foregroundStyle(secondary), lineLimit(1)]}>
            {picked.stale ? text.refresh : provider.detail}
          </Text>
        ) : (
          <VStack alignment="leading" spacing={8}>
            {shown.map((win) => {
              const countdown = visibleCountdownFor(win);
              return (
                <VStack key={`${win.kind}:${win.label}`} alignment="leading" spacing={3.5}>
                  <HStack spacing={4} alignment="center">
                    <Text
                      modifiers={[
                        font({ size: 10.5, weight: "medium" }),
                        foregroundStyle(secondary),
                        lineLimit(1),
                      ]}
                    >
                      {windowDisplayLabel(provider, win)}
                    </Text>
                    <Spacer minLength={2} />
                    {countdown ? renderResetChip(countdown, 8.5) : null}
                    <Text
                      modifiers={[
                        font({ size: 11.5, weight: "bold" }),
                        monospacedDigit(),
                        layoutPriority(1),
                        foregroundStyle(percentColor(win.remaining)),
                      ]}
                    >
                      {`${win.remaining}%`}
                    </Text>
                  </HStack>
                  {renderSegmentedScale(
                    win.remaining,
                    color,
                    12,
                    8.5,
                    2.2,
                    2.5,
                    false,
                    paceRemainingFor(win),
                  )}
                </VStack>
              );
            })}
          </VStack>
        )}
      </VStack>
    );
  };

  if (large) {
    return (
      <VStack
        alignment="leading"
        spacing={0}
        modifiers={[
          ...rootModifiers,
          frame({ maxWidth: Infinity, maxHeight: Infinity, alignment: "center" }),
        ]}
      >
        {visibleProviders.length === 0 ? (
          <Text modifiers={[font({ textStyle: "caption" }), foregroundStyle(secondary)]}>
            {text.noLimits}
          </Text>
        ) : (
          visibleProviders.flatMap((provider, index) => [
            index > 0 ? <Spacer key={`lg-gap-${provider.driver}`} minLength={6} /> : null,
            renderLargeProvider(provider, index),
          ])
        )}
        {disconnectedFooter}
      </VStack>
    );
  }

  return (
    <VStack
      alignment="leading"
      spacing={6}
      modifiers={[
        ...rootModifiers,
        frame({ maxWidth: Infinity, maxHeight: Infinity, alignment: "center" }),
      ]}
    >
      {visibleProviders.length === 0 ? (
        <Text modifiers={[font({ textStyle: "caption" }), foregroundStyle(secondary)]}>
          {text.noLimits}
        </Text>
      ) : (
        <HStack alignment="top" spacing={16}>
          {visibleProviders.map(renderDetailedMediumProvider)}
        </HStack>
      )}
      {disconnectedFooter}
    </VStack>
  );
}

export default createWidget("SubscriptionUsage", SubscriptionUsage);
