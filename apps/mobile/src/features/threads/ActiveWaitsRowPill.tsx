import { formatActiveWaitBadge } from "@t3tools/client-runtime/t4/active-waits";
import { useMessages } from "gt-react-native";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { parseActiveWaitsBadgeKey } from "../../state/activeWaits";
import { selectedThreadRowColors } from "./thread-list-row-appearance";

export function ActiveWaitsRowPill(props: {
  readonly badgeKey: string;
  readonly selected: boolean;
}) {
  const m = useMessages();
  const summary = parseActiveWaitsBadgeKey(props.badgeKey);
  return (
    <View className="shrink-0 flex-row items-center gap-1">
      <SymbolView
        name={summary.needsAttention ? "exclamationmark.triangle" : "clock"}
        size={12}
        tintColorClassName={
          props.selected
            ? selectedThreadRowColors.iconTintClassName
            : summary.needsAttention
              ? "accent-adaptive-amber-700-300"
              : "accent-adaptive-sky-600-400"
        }
        type="monochrome"
        weight="semibold"
      />
      <Text
        className={cn(
          "text-xs font-t3-bold",
          props.selected
            ? selectedThreadRowColors.foregroundClassName
            : summary.needsAttention
              ? "text-adaptive-amber-700-300"
              : "text-adaptive-sky-600-400",
        )}
        numberOfLines={1}
      >
        {formatActiveWaitBadge(summary, m)}
      </Text>
    </View>
  );
}
