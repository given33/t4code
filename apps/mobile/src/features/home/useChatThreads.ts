import { useAtomValue } from "@effect/atom-react";
import { withoutBotRoots } from "@t3tools/client-runtime/t4/proactive-bots";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useMemo } from "react";
import { mobileBotRootsAtom } from "../../state/proactiveBots";
import { useEnabledNavigationTabs } from "../layout/workspace/navigation-tabs";

export function useChatThreads(threads: readonly EnvironmentThreadShell[]) {
  const roots = useAtomValue(mobileBotRootsAtom);
  const botsVisible = useEnabledNavigationTabs().includes("bots");
  return useMemo(
    () => (botsVisible ? withoutBotRoots(threads, roots) : threads),
    [threads, roots, botsVisible],
  );
}
