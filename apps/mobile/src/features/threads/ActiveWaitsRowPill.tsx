import { formatActiveWaitBadge } from "@t3tools/client-runtime/t4/active-waits";
import { useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { parseActiveWaitsBadgeKey } from "../../state/activeWaits";
import { ThreadStatusIcon } from "./t4/ThreadStatusIcon";

export function ActiveWaitsRowPill(props: { readonly badgeKey: string }) {
  const m = useMessages();
  const summary = parseActiveWaitsBadgeKey(props.badgeKey);
  const colorClassName = summary.needsAttention
    ? "text-adaptive-amber-700-300"
    : "text-adaptive-sky-600-400";
  return (
    <View className="shrink-0 flex-row items-center gap-1">
      <ThreadStatusIcon
        name={summary.needsAttention ? "pressure" : "waits"}
        colorClassName={colorClassName}
      />
      <Text className={cn("text-xs font-t3-bold", colorClassName)} numberOfLines={1}>
        {formatActiveWaitBadge(summary, m)}
      </Text>
    </View>
  );
}
