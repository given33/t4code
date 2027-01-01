import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import { View } from "react-native";

import { cn } from "../../lib/cn";
import { WorkingWaterIcon } from "./t4/WorkingWaterIcon";
import { subagentRowTone, type SubagentRowTone } from "./threadAgentsPresentation";

const TONE_CLASS = {
  working: "bg-adaptive-sky-600-400",
  completed: "bg-adaptive-emerald-600-400",
  failed: "bg-adaptive-rose-600-400",
  stopped: "bg-foreground-muted",
} as const satisfies Record<SubagentRowTone, string>;

export const SUBAGENT_TONE_TEXT_CLASS = {
  working: "text-adaptive-sky-600-400",
  completed: "text-adaptive-emerald-600-400",
  failed: "text-adaptive-rose-600-400",
  stopped: "text-foreground-muted",
} as const satisfies Record<SubagentRowTone, string>;

export function SubagentStatusDot({
  status,
  phaseKey,
  halo = false,
}: {
  readonly status: OrchestrationV2Subagent["status"];
  readonly phaseKey: string;
  readonly halo?: boolean;
}) {
  // Queued and waiting agents share the blue tone but are not executing.
  if (status === "running") return <WorkingWaterIcon phaseKey={phaseKey} />;
  const tone = subagentRowTone(status);
  return (
    <View
      className={cn(
        "size-4 shrink-0 items-center justify-center rounded-full",
        halo && tone === "working" && "bg-adaptive-sky-500-a25-400-a25",
      )}
    >
      <View className={cn("size-2 rounded-full", TONE_CLASS[tone])} />
    </View>
  );
}
