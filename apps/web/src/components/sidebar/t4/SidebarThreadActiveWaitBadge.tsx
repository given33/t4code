import { useAtomValue } from "@effect/atom-react";
import {
  formatActiveWaitBadge,
  summarizeThreadActiveWaits,
} from "@t3tools/client-runtime/t4/active-waits";
import { useMessages } from "gt-react";

import { threadActiveWaitsAtom } from "../../../state/activeWaits";
import { ThreadStatusIcon } from "./ThreadStatusIcon";

export function SidebarThreadActiveWaitBadge({ threadKey }: { readonly threadKey: string }) {
  const messages = useMessages();
  const activeWaits = useAtomValue(threadActiveWaitsAtom(threadKey));
  if (activeWaits.length === 0) return null;
  const summary = summarizeThreadActiveWaits(activeWaits);
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 text-xs font-medium ${summary.needsAttention ? "text-warning-foreground" : "text-info-foreground"}`}
    >
      <ThreadStatusIcon name={summary.needsAttention ? "pressure" : "waits"} />
      {formatActiveWaitBadge(summary, messages)}
    </span>
  );
}
