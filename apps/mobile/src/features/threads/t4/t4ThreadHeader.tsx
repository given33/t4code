import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { use, useState, type ReactNode } from "react";
import { Platform, View } from "react-native";

import type { AppBarAction, AppBarMenu, AppBarMenuItem } from "../../../components/ui/AppBar.types";
import { AppText as Text } from "../../../components/ui/AppText";
import { HeaderItemsWidthContext } from "../../../native/header-items-width";
import { MobileHeaderHostLoad } from "../../connection/MobileHeaderHostLoad";
import {
  estimateHeaderSubtitleWidth,
  resolveHeaderLoadDisplayMode,
} from "../../connection/MobileHeaderHostLoad.logic";
import { useMobileHostResources } from "../../connection/useMobileHostResources";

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

export function T4ThreadHeaderTitle(props: {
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

export function buildT4ThreadHeaderControls(input: {
  readonly compactToolsMenu: boolean;
  readonly workspaceMenuTitle: string;
  readonly renameAction: AppBarAction | null;
  readonly filesAction: AppBarAction | null;
  readonly terminalMenu: AppBarMenu | null | undefined;
  readonly threadMenu: AppBarMenu | null | undefined;
}): {
  readonly actions: AppBarAction[];
  readonly menus: AppBarMenu[];
} {
  const { compactToolsMenu, workspaceMenuTitle, renameAction, filesAction, terminalMenu, threadMenu } =
    input;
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
      ...(threadMenu
        ? [
            {
              id: "workspace-git",
              title: "",
              icon: menuIconName(threadMenu.icon),
              inline: true,
              items: threadMenu.items,
            },
          ]
        : []),
    ];
    return {
      actions: [],
      menus:
        unifiedItems.length > 0
          ? [
              {
                title: workspaceMenuTitle,
                icon: "square.grid.2x2",
                separateBackground: true,
                items: unifiedItems,
              },
            ]
          : [],
    };
  }
  return {
    actions: [renameAction, filesAction].filter((action): action is AppBarAction => action !== null),
    menus: [threadMenu, terminalMenu].filter((menu): menu is AppBarMenu => menu != null),
  };
}

export function resolveT4ThreadHeaderTitle(input: {
  readonly title: string;
  readonly subtitle: string;
  readonly botTitle?: ReactNode;
  readonly columnWidth: number;
  readonly hostResourcesTarget?: {
    readonly environmentId: EnvironmentId;
    readonly enabled: boolean;
  };
}): (() => ReactNode) | undefined {
  const { botTitle, hostResourcesTarget, title, subtitle, columnWidth } = input;
  if (botTitle) {
    return () => botTitle;
  }
  if (Platform.OS === "ios" && hostResourcesTarget) {
    return () => (
      <T4ThreadHeaderTitle
        title={title}
        subtitle={subtitle}
        columnWidth={columnWidth}
        environmentId={hostResourcesTarget.environmentId}
        loadEnabled={hostResourcesTarget.enabled}
      />
    );
  }
  return undefined;
}
