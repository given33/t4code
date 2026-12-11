import { useAtomValue } from "@effect/atom-react";
import {
  formatActiveWaitBadge,
  summarizeThreadActiveWaits,
} from "@t3tools/client-runtime/t4/active-waits";
import { useMessages } from "gt-react";

import { threadActiveWaitsAtom } from "../../../state/activeWaits";
import { Badge } from "../../ui/badge";

export function SidebarThreadActiveWaitBadge({ threadKey }: { readonly threadKey: string }) {
  const messages = useMessages();
  const activeWaits = useAtomValue(threadActiveWaitsAtom(threadKey));
  if (activeWaits.length === 0) return null;
  const summary = summarizeThreadActiveWaits(activeWaits);
  return (
    <Badge size="sm" variant={summary.needsAttention ? "warning" : "info"}>
      {formatActiveWaitBadge(summary, messages)}
    </Badge>
  );
}
