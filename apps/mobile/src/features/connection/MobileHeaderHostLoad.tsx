import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import {
  compressHistoryToEightBars,
  type HeaderLoadDisplayMode,
} from "./MobileHeaderHostLoad.logic";
import type { MobileHostLoadTone, MobileHostLoadView } from "./useMobileHostResources";

const TABULAR_NUMS_STYLE = { fontVariant: ["tabular-nums"] as Array<"tabular-nums"> };
const BAR_SLOT_IDS = ["b0", "b1", "b2", "b3", "b4", "b5", "b6", "b7"] as const;
const MAX_BAR_HEIGHT = 9;
const MIN_BAR_HEIGHT = 1.8;

function barColorClassName(tone: MobileHostLoadTone): string {
  if (tone === "error") return "bg-danger-foreground";
  if (tone === "warning") return "bg-warning-foreground";
  return "bg-foreground-muted";
}

function barOpacity(tone: MobileHostLoadTone): number {
  if (tone === "error") return 0.8;
  if (tone === "warning") return 0.78;
  return 0.56;
}

function percentClassName(tone: MobileHostLoadTone): string {
  if (tone === "error") return "font-t3-semibold text-danger-foreground";
  if (tone === "warning") return "font-t3-medium text-warning-foreground";
  return "text-foreground-muted";
}

function HeaderMiniBars(props: {
  readonly history: ReadonlyArray<number>;
  readonly fallbackPercent: number | null;
  readonly tone: MobileHostLoadTone;
}) {
  const buckets = compressHistoryToEightBars(props.history, props.fallbackPercent);
  const activeClass = barColorClassName(props.tone);
  const activeOpacity = barOpacity(props.tone);

  return (
    <View
      accessible={false}
      className="h-[10.5px] flex-row items-end gap-[1.2px] border-b-[0.5px] border-border pb-[1px]"
      style={{ transform: [{ translateY: -0.5 }] }}
    >
      {BAR_SLOT_IDS.map((slotId, index) => {
        const value = buckets[index];
        if (value === null || value === undefined) {
          return (
            <View key={slotId} className="h-[1.5px] w-[1.6px] rounded-full bg-subtle-strong" />
          );
        }
        const height = Math.max(
          MIN_BAR_HEIGHT,
          Math.round((value / 100) * MAX_BAR_HEIGHT * 10) / 10,
        );
        return (
          <View
            key={slotId}
            className={cn("w-[1.6px] rounded-full", activeClass)}
            style={{ height, opacity: activeOpacity }}
          />
        );
      })}
    </View>
  );
}

export function MobileHeaderHostLoad(props: {
  readonly mode: HeaderLoadDisplayMode;
  readonly hostLoad: MobileHostLoadView;
  readonly showLeadingDot: boolean;
}) {
  if (props.mode === "hidden" || props.hostLoad.cpuPercent === null) {
    return null;
  }

  const cpuPercent = props.hostLoad.cpuPercent;
  const memoryPercent = props.hostLoad.memoryPercent;
  const showBars = props.mode === "bars-both" || props.mode === "bars-cpu";
  const showMemory =
    (props.mode === "bars-both" || props.mode === "pct-both") && memoryPercent !== null;

  return (
    <View className="shrink-0 flex-row items-center">
      {props.showLeadingDot ? (
        <Text
          maxFontSizeMultiplier={1.0}
          className="text-[13px] leading-[17px] text-foreground-muted"
        >
          {" · "}
        </Text>
      ) : null}

      <View className={cn("flex-row items-center", showBars ? "gap-[7px]" : "gap-[5px]")}>
        <View className="flex-row items-center gap-[3.5px]">
          {showBars ? (
            <HeaderMiniBars
              history={props.hostLoad.cpuHistory}
              fallbackPercent={cpuPercent}
              tone={props.hostLoad.cpuTone}
            />
          ) : null}
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.0}
            className={cn(
              "text-[13px] leading-[17px] tabular-nums",
              percentClassName(props.hostLoad.cpuTone),
            )}
            style={TABULAR_NUMS_STYLE}
          >
            {`${cpuPercent}%`}
          </Text>
        </View>

        {showMemory ? (
          <View className="flex-row items-center gap-[3.5px]">
            {showBars ? (
              <HeaderMiniBars
                history={props.hostLoad.memoryHistory}
                fallbackPercent={memoryPercent}
                tone={props.hostLoad.memoryTone}
              />
            ) : null}
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.0}
              className={cn(
                "text-[13px] leading-[17px] tabular-nums",
                percentClassName(props.hostLoad.memoryTone),
              )}
              style={TABULAR_NUMS_STYLE}
            >
              {`${memoryPercent}%`}
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}
