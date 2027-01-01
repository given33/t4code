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

// Keep commands available without exposing script bodies or disabled status rows.
function availableTools(items: readonly AppBarMenuItem[], gitTitle: string): AppBarMenuItem[] {
  return items.flatMap((item): AppBarMenuItem[] => {
    if ("items" in item) {
      const children = availableTools(item.items, gitTitle);
      return children.length ? [{ ...item, items: children }] : [];
    }
    if (item.disabled || item.id === "git-status") return [];
    const { subtitle: _subtitle, ...tool } = item;
    return item.id === "git-more"
      ? [{ ...tool, title: gitTitle, icon: "arrow.triangle.branch" }]
      : [tool];
  });
}

export function buildT4ThreadHeaderControls(input: {
  readonly title: string;
  readonly toolsTitle: string;
  readonly gitTitle: string;
  readonly terminalTitle: string;
  readonly renameAction: AppBarAction | null;
  readonly filesAction: AppBarAction | null;
  readonly manageItems: readonly AppBarMenuItem[];
  readonly activityMenu?: AppBarMenu | null | undefined;
  readonly terminalMenu: AppBarMenu | null;
  readonly gitMenu: AppBarMenu | null;
}): AppBarMenu[] {
  const { renameAction, filesAction } = input;
  const manage = [...input.manageItems];
  if (renameAction && !renameAction.disabled) {
    manage.unshift({
      id: "workspace-rename",
      title: renameAction.accessibilityLabel,
      icon: "pencil",
      onPress: renameAction.onPress,
    });
  }
  const git = availableTools(input.gitMenu?.items ?? [], input.gitTitle);
  const tools = git.filter((item) => item.id === "git-review");
  if (filesAction && !filesAction.disabled) {
    tools.push({
      id: "workspace-files",
      title: filesAction.accessibilityLabel,
      icon: "folder",
      onPress: filesAction.onPress,
    });
  }
  tools.push(...git.filter((item) => item.id !== "git-continue-on" && item.id !== "git-review"));
  const terminals = availableTools(input.terminalMenu?.items ?? [], input.gitTitle);
  if (terminals.length) {
    tools.push({
      id: "workspace-terminal",
      title: input.terminalTitle,
      icon: "terminal",
      items: terminals,
    });
  }
  const other = git.filter((item) => item.id === "git-continue-on");
  if (tools.length) {
    other.push({
      id: "workspace-tools",
      title: input.toolsTitle,
      icon: "wrench.and.screwdriver",
      items: tools,
    });
  }
  const items = [
    { id: "thread-manage", inline: true, items: manage },
    { id: "thread-activity", inline: true, items: input.activityMenu?.items ?? [] },
    { id: "thread-other", inline: true, items: other },
  ].filter((group) => group.items.length > 0);
  return items.length ? [{ title: input.title, icon: "ellipsis", items }] : [];
}

export function resolveT4ThreadHeaderTitle(input: {
  readonly title: string;
  readonly subtitle: string;
  readonly columnWidth: number;
  readonly hostResourcesTarget?: {
    readonly environmentId: EnvironmentId;
    readonly enabled: boolean;
  };
}): (() => ReactNode) | undefined {
  const { hostResourcesTarget, title, subtitle, columnWidth } = input;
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
