import { useGT } from "gt-react-native";
import { useAdaptiveWorkspaceLayout } from "../adaptive-workspace-context";
import { useWorkspaceTabs } from "./WorkspaceTabsContext";

/** What the compose button starts on the selected tab; null where the tab has nothing to start. */
export function useWorkspaceCompose() {
  const gt = useGT();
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
  return null;
}
