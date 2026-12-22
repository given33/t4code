import { RegistryContext } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import { use } from "react";

import { mobileHireBotSheetOpenAtom } from "../../../state/proactiveBots";
import { useAdaptiveWorkspaceLayout } from "../adaptive-workspace-context";
import { useWorkspaceTabs } from "./WorkspaceTabsContext";

/** What the compose button starts on the selected tab; null where the tab has nothing to start. */
export function useWorkspaceCompose() {
  const gt = useGT();
  const registry = use(RegistryContext);
  const workspace = useWorkspaceTabs();
  const { startNewTask } = useAdaptiveWorkspaceLayout();
  if (!workspace || workspace.settingsOpen) return null;
  if (workspace.state.selectedTab === "threads") {
    return {
      label: gt`New chat`,
      icon: "square.and.pencil" as const,
      onPress: startNewTask,
    } as const;
  }
  if (workspace.state.selectedTab === "bots") {
    return {
      label: gt`New bot`,
      icon: "plus" as const,
      onPress: () => registry.set(mobileHireBotSheetOpenAtom, true),
    } as const;
  }
  return null;
}
