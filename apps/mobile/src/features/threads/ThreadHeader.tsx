import type { EnvironmentId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { use } from "react";
import { Platform, useWindowDimensions, View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import { AppText as Text } from "../../components/ui/AppText";
import { HeaderItemsWidthContext } from "../../native/header-items-width";
import { useDeviceType, useNativeColumnLayoutMetrics } from "../../native/native-layout-metrics";
import { useMobileHostResources } from "../connection/useMobileHostResources";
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

function menuIconName(icon: AppBarMenu["icon"]): string {
  return typeof icon === "string" ? icon : icon.ios;
}

const TABULAR_NUMS_STYLE = { fontVariant: ["tabular-nums"] as Array<"tabular-nums"> };

function formatHeaderPercent(value: number): string {
  return `${Math.min(99, Math.max(0, Math.round(value)))}%`;
}

function ThreadHeaderTitle(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly columnWidth: number;
  readonly environmentId: EnvironmentId;
  readonly loadEnabled: boolean;
}) {
  const itemsWidth = use(HeaderItemsWidthContext) ?? 120;
  const maxWidth = Math.max(0, props.columnWidth - itemsWidth - 16);
  const hostLoad = useMobileHostResources(props.environmentId, props.loadEnabled);
  const hasLoad =
    hostLoad !== null && hostLoad.cpuPercent !== null && hostLoad.memoryPercent !== null;

  return (
    <View style={{ width: maxWidth, justifyContent: "center" }}>
      <Text
        numberOfLines={1}
        ellipsizeMode="tail"
        maxFontSizeMultiplier={1.0}
        className="text-[17px] leading-[21px] font-t3-semibold text-foreground"
      >
        {props.title}
      </Text>
      {props.subtitle || hasLoad ? (
        <View className="flex-row items-center">
          {props.subtitle ? (
            <Text
              numberOfLines={1}
              ellipsizeMode="tail"
              maxFontSizeMultiplier={1.0}
              className="shrink text-[13px] leading-[17px] text-foreground-muted"
            >
              {props.subtitle}
            </Text>
          ) : null}
          {hasLoad ? (
            <View className="shrink-0 flex-row items-center">
              {props.subtitle ? (
                <Text
                  maxFontSizeMultiplier={1.0}
                  className="mr-[3px] text-[13px] leading-[17px] text-foreground-muted"
                >
                  {" ·"}
                </Text>
              ) : null}
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.0}
                className="w-[29px] text-right text-[13px] leading-[17px] tabular-nums text-foreground-muted"
                style={TABULAR_NUMS_STYLE}
              >
                {formatHeaderPercent(hostLoad.cpuPercent)}
              </Text>
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.0}
                className="ml-[5px] w-[29px] text-left text-[13px] leading-[17px] tabular-nums text-foreground-muted"
                style={TABULAR_NUMS_STYLE}
              >
                {formatHeaderPercent(hostLoad.memoryPercent)}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export function ThreadHeader(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly hostResourcesTarget?: {
    readonly environmentId: EnvironmentId;
    readonly enabled: boolean;
  };
  readonly gitControls: ThreadGitControlsProps;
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
  const deviceType = useDeviceType();
  const columnMetrics = useNativeColumnLayoutMetrics();
  const { width: windowWidth } = useWindowDimensions();
  const columnWidth = columnMetrics?.width ?? windowWidth;
  const goBack = useWorkspaceBackNavigation();
  const { toggleAuxiliaryPane, startNewTask } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu = threadTerminalMenu(props.gitControls, m);
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;
  const compactToolsMenu = deviceType !== "pad";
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

  let actions: AppBarAction[];
  let menus: AppBarMenu[];
  if (compactToolsMenu) {
    const unifiedItems: AppBarMenuItem[] = [
      ...(renameAction
        ? [
            {
              id: "workspace-rename",
              title: renameAction.accessibilityLabel,
              icon: "pencil",
              disabled: renameAction.disabled,
              onPress: renameAction.onPress,
            },
          ]
        : []),
      ...(filesAction
        ? [
            {
              id: "workspace-files",
              title: filesAction.accessibilityLabel,
              icon: "folder",
              selected: filesAction.selected,
              disabled: filesAction.disabled,
              onPress: filesAction.onPress,
            },
          ]
        : []),
      ...(terminalMenu
        ? [
            {
              id: "workspace-terminal",
              title: terminalMenu.items.length > 1 ? terminalMenu.title : "",
              icon: menuIconName(terminalMenu.icon),
              inline: terminalMenu.items.length <= 3,
              items: terminalMenu.items,
            },
          ]
        : []),
      ...(gitMenu
        ? [
            {
              id: "workspace-git",
              title: "",
              icon: menuIconName(gitMenu.icon),
              inline: true,
              items: gitMenu.items,
            },
          ]
        : []),
    ];
    actions = [];
    menus =
      unifiedItems.length > 0
        ? [
            {
              title: gt`Workspace`,
              icon: "square.grid.2x2",
              separateBackground: true,
              items: unifiedItems,
            },
          ]
        : [];
  } else {
    actions = [renameAction, filesAction].filter(
      (action): action is AppBarAction => action !== null,
    );
    menus = [gitMenu, terminalMenu].filter((menu): menu is AppBarMenu => menu !== null);
  }

  const hostResourcesTarget = props.hostResourcesTarget;
  const headerTitle =
    Platform.OS === "ios" && hostResourcesTarget
      ? () => (
          <ThreadHeaderTitle
            title={props.title}
            subtitle={props.subtitle}
            columnWidth={columnWidth}
            environmentId={hostResourcesTarget.environmentId}
            loadEnabled={hostResourcesTarget.enabled}
          />
        )
      : undefined;

  return (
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
            ]
          : undefined
      }
      onBackToList={goBack}
      onCompose={props.draft ? undefined : startNewTask}
      backInSplitView={
        props.onReturnToThread
          ? {
              accessibilityLabel: gt`Return to chat`,
              icon: "chevron.left",
              onPress: props.onReturnToThread,
            }
          : undefined
      }
      actions={actions}
      menus={menus}
      hideBottomBorder
    />
  );
}
