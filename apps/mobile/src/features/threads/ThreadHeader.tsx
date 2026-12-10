import type { EnvironmentId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { use, useState } from "react";
import { Platform, useWindowDimensions, View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import { AppText as Text } from "../../components/ui/AppText";
import { HeaderItemsWidthContext } from "../../native/header-items-width";
import { useDeviceType, useNativeColumnLayoutMetrics } from "../../native/native-layout-metrics";
import { MobileHeaderHostLoad } from "../connection/MobileHeaderHostLoad";
import {
  estimateHeaderSubtitleWidth,
  resolveHeaderLoadDisplayMode,
} from "../connection/MobileHeaderHostLoad.logic";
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

const SUBTITLE_MEASURE_CONTAINER_STYLE = {
  position: "absolute",
  opacity: 0,
  left: 0,
  top: 0,
  width: 2000,
  flexDirection: "row",
} as const;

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
  const [measuredSubtitle, setMeasuredSubtitle] = useState<{
    readonly text: string;
    readonly width: number;
  } | null>(null);

  const hasSubtitle = props.subtitle.length > 0;
  const subtitleWidth = !hasSubtitle
    ? 0
    : measuredSubtitle?.text === props.subtitle
      ? measuredSubtitle.width
      : estimateHeaderSubtitleWidth(props.subtitle);

  const loadDisplayMode =
    hostLoad !== null
      ? resolveHeaderLoadDisplayMode({
          maxWidth,
          subtitleWidth,
          hasSubtitle,
          hasCpu: hostLoad.cpuPercent !== null,
          hasMemory: hostLoad.memoryPercent !== null,
        })
      : "hidden";
  const showLoad = hostLoad !== null && loadDisplayMode !== "hidden";

  return (
    <View style={{ width: maxWidth, justifyContent: "center", overflow: "hidden" }}>
      {hasSubtitle && hostLoad !== null ? (
        <View pointerEvents="none" accessible={false} style={SUBTITLE_MEASURE_CONTAINER_STYLE}>
          <Text
            maxFontSizeMultiplier={1.0}
            className="text-[13px] leading-[17px]"
            onLayout={(event) => {
              const nextWidth = Math.ceil(event.nativeEvent.layout.width);
              setMeasuredSubtitle((prev) =>
                prev?.text === props.subtitle && Math.abs(prev.width - nextWidth) < 1
                  ? prev
                  : { text: props.subtitle, width: nextWidth },
              );
            }}
          >
            {props.subtitle}
          </Text>
        </View>
      ) : null}

      <Text
        numberOfLines={1}
        ellipsizeMode="tail"
        maxFontSizeMultiplier={1.0}
        className="text-[17px] leading-[21px] font-t3-semibold text-foreground"
      >
        {props.title}
      </Text>
      {hasSubtitle || showLoad ? (
        <View className="flex-row items-center">
          {hasSubtitle ? (
            <Text
              numberOfLines={1}
              ellipsizeMode="tail"
              maxFontSizeMultiplier={1.0}
              className="shrink text-[13px] leading-[17px] text-foreground-muted"
            >
              {props.subtitle}
            </Text>
          ) : null}
          {showLoad ? (
            <MobileHeaderHostLoad
              mode={loadDisplayMode}
              hostLoad={hostLoad}
              showLeadingDot={hasSubtitle}
            />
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
  readonly subtitleAccent?: boolean;
  readonly gitControls: ThreadGitControlsProps;
  readonly onReturnToThread?: () => void;
  readonly onRenameThread?: () => void;
  readonly canRenameThread?: boolean;
  readonly draft?: boolean;
  readonly hasThreadCwd: boolean;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
  readonly hasSubagents?: boolean;
  readonly onOpenAgentsInspector?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const deviceType = useDeviceType();
  const columnMetrics = useNativeColumnLayoutMetrics();
  const { width: windowWidth } = useWindowDimensions();
  const columnWidth = columnMetrics?.width ?? windowWidth;
  const goBack = useWorkspaceBackNavigation();
  const { toggleAuxiliaryPane } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu = threadTerminalMenu(props.gitControls, m);
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;
  const agentsVisible = props.inspectorMode === "agents" && panes.auxiliaryPaneVisible;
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
  const agentsAction: AppBarAction | null =
    props.hasSubagents && props.onOpenAgentsInspector
      ? {
          accessibilityLabel: gt`Agents`,
          icon: "person.2",
          selected: agentsVisible,
          separateBackground: false,
          onPress: agentsVisible ? toggleAuxiliaryPane : props.onOpenAgentsInspector,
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
      ...(agentsAction
        ? [
            {
              id: "workspace-agents",
              title: agentsAction.accessibilityLabel,
              icon: "person.2",
              selected: agentsAction.selected,
              onPress: agentsAction.onPress,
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
    actions = [renameAction, agentsAction, filesAction].filter(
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
      actions={actions}
      menus={menus}
      hideBottomBorder
    />
  );
}
