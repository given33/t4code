import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";
import { useWindowDimensions } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu } from "../../components/ui/AppBar.types";
import { useNativeColumnLayoutMetrics } from "../../native/native-layout-metrics";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import {
  threadTerminalMenu,
  useThreadGitMenuDefinition,
  type ThreadGitControlsProps,
} from "./ThreadGitControls";
import { buildT4ThreadHeaderControls, resolveT4ThreadHeaderTitle } from "./t4/t4ThreadHeader";
import { useT4ThreadManageItems } from "./t4/useT4ThreadManageItems";
import { useThreadServersMenu } from "./useThreadServersMenu";

export function ThreadHeader(props: {
  readonly thread?: EnvironmentThreadShell;
  readonly title: string;
  readonly subtitle: string;
  readonly hostResourcesTarget?: {
    readonly environmentId: EnvironmentId;
    readonly enabled: boolean;
  };
  readonly subtitleAccent?: boolean;
  readonly gitControls: ThreadGitControlsProps;
  readonly activityMenu?: AppBarMenu | null;
  readonly onReturnToThread?: () => void;
  readonly onRenameThread?: () => void;
  readonly canRenameThread?: boolean;
  readonly draft?: boolean;
  readonly hasThreadCwd: boolean;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const columnMetrics = useNativeColumnLayoutMetrics();
  const { width: windowWidth } = useWindowDimensions();
  const columnWidth = columnMetrics?.width ?? windowWidth;
  const goBack = useWorkspaceBackNavigation();
  const { toggleAuxiliaryPane } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu = threadTerminalMenu(props.gitControls, m);
  const environmentId = EnvironmentId.make(String(props.gitControls.environmentId));
  const serversMenu = useThreadServersMenu(
    {
      environmentId,
      threadId: ThreadId.make(props.gitControls.threadId),
    },
    terminalMenu !== null,
  );
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;
  const renameAction: AppBarAction | null = props.onRenameThread
    ? {
        accessibilityLabel: gt`Rename thread`,
        icon: "pencil",
        disabled: props.canRenameThread === false,
        separateBackground: false,
        onPress: props.onRenameThread,
      }
    : null;
  const filesAction: AppBarAction | null = props.hasThreadCwd
    ? {
        accessibilityLabel: filesVisible ? gt`Close files` : gt`Open files`,
        icon: "folder",
        selected: filesVisible,
        disabled: !props.gitControls.canOpenFiles,
        separateBackground: false,
        onPress: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
      }
    : null;
  const terminalMenuWithServers =
    terminalMenu && serversMenu
      ? { ...terminalMenu, items: [...terminalMenu.items, serversMenu] }
      : terminalMenu;

  const { items, customSnoozeOverlay } = useT4ThreadManageItems(props.thread, environmentId);
  const menus = buildT4ThreadHeaderControls({
    title: gt`More actions`,
    toolsTitle: gt`Developer tools`,
    terminalTitle: gt`Terminal and scripts`,
    gitTitle: gt`Git`,
    manageItems: items,
    activityMenu: props.activityMenu,
    renameAction,
    filesAction,
    terminalMenu: terminalMenuWithServers,
    gitMenu,
  });

  const hostResourcesTarget = props.hostResourcesTarget;
  const headerTitle = resolveT4ThreadHeaderTitle({
    title: props.title,
    subtitle: props.subtitle,
    columnWidth,
    ...(hostResourcesTarget === undefined ? {} : { hostResourcesTarget }),
  });

  const bar = (
    <AppBar
      title={props.title}
      subtitle={props.subtitle}
      headerTitle={headerTitle}
      optionsVersion={
        headerTitle
          ? [
              props.title,
              props.subtitle,
              columnWidth,
              hostResourcesTarget?.environmentId,
              hostResourcesTarget?.enabled,
              props.subtitleAccent,
            ]
          : undefined
      }
      subtitleAccent={props.subtitleAccent}
      onBackToList={goBack}
      backInSplitView={
        props.onReturnToThread
          ? {
              accessibilityLabel: gt`Return to chat`,
              icon: "chevron.left",
              onPress: props.onReturnToThread,
            }
          : undefined
      }
      menus={menus}
      hideBottomBorder
    />
  );
  return (
    <>
      {bar}
      {customSnoozeOverlay}
    </>
  );
}
