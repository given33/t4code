import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import {
  renderBotWinkfoldSvg,
  resolveBotAvatarDisplay,
  type T4BotAvatar,
} from "@t3tools/client-runtime/t4/bot-avatar";
import {
  deriveBotMonogram,
  type BotDutyStatus,
  type T4BotAvatarColor,
} from "@t3tools/client-runtime/t4/proactive-bots";
import { groupIconSvg } from "@t3tools/client-runtime/thread-group-editor";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { View } from "react-native";
import { SvgXml } from "react-native-svg";

import {
  DashboardProjectFavicon,
  ProjectFavicon,
  ProjectIconGlyphView,
} from "../../components/ProjectFavicon";
import { AppText as Text } from "../../components/ui/AppText";
import { AVATAR_SURFACE_CLASSES } from "../../lib/botAvatar";
import { cn } from "../../lib/cn";
import { environmentProjects } from "../../state/projects";

const EMPTY_PROJECT_ATOM = Atom.make<EnvironmentProject | null>(null);

const AVATAR_SIZE_SPEC = {
  inline: {
    px: 16,
    boxClass: "size-4 rounded-[4px]",
    textClass: "text-[8px]",
    dotClass: "size-1.5",
  },
  xs: { px: 20, boxClass: "h-5 w-5 rounded-md", textClass: "text-[9px]", dotClass: "h-2 w-2" },
  sm: { px: 28, boxClass: "h-7 w-7 rounded-lg", textClass: "text-3xs", dotClass: "h-2.5 w-2.5" },
  row: {
    px: 32,
    boxClass: "h-8 w-8 rounded-[9px]",
    textClass: "text-2xs",
    dotClass: "h-2.5 w-2.5",
  },
  md: { px: 40, boxClass: "h-10 w-10 rounded-xl", textClass: "text-xs", dotClass: "h-3 w-3" },
  lg: { px: 52, boxClass: "h-13 w-13 rounded-2xl", textClass: "text-sm", dotClass: "h-3.5 w-3.5" },
} as const;

export function MobileBotAvatar(props: {
  readonly name: string;
  readonly seed?: string | null | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly avatar?: T4BotAvatar | null | undefined;
  readonly avatarText?: string | null | undefined;
  readonly avatarColor?: T4BotAvatarColor | undefined;
  readonly statusTone?: BotDutyStatus | null | undefined;
  readonly size?: keyof typeof AVATAR_SIZE_SPEC | undefined;
}) {
  const sizeKey = props.size ?? "md";
  const spec = AVATAR_SIZE_SPEC[sizeKey];
  const display = resolveBotAvatarDisplay({
    name: props.name,
    seed: props.seed,
    avatar: props.avatar,
    avatarText: props.avatarText,
  });
  const linkedProject = useAtomValue(
    display.kind === "project" && props.environmentId
      ? environmentProjects.projectAtom({
          environmentId: props.environmentId,
          projectId: display.projectId,
        })
      : EMPTY_PROJECT_ATOM,
  );

  const workingDot =
    props.statusTone === "working" ? (
      <View
        className={cn(
          "absolute -right-0.5 -bottom-0.5 rounded-full border-2 border-card bg-primary",
          spec.dotClass,
        )}
      />
    ) : null;

  if (display.kind === "project" && linkedProject !== null) {
    const usesGlyphSurface =
      linkedProject.projectIcon?.kind === "lucide" || linkedProject.projectIcon?.kind === "emoji";
    const innerSize = usesGlyphSurface ? Math.round(spec.px * 0.68) : spec.px;
    return (
      <View className={cn("relative shrink-0 items-center justify-center", spec.boxClass)}>
        <View
          className={cn(
            "items-center justify-center overflow-hidden border border-border/50",
            spec.boxClass,
            usesGlyphSurface && "bg-card",
          )}
          style={{ width: spec.px, height: spec.px }}
        >
          <ProjectFavicon
            environmentId={linkedProject.environmentId}
            workspaceRoot={linkedProject.workspaceRoot}
            faviconPath={linkedProject.faviconPath}
            projectIcon={linkedProject.projectIcon}
            projectTitle={linkedProject.title}
            size={innerSize}
          />
        </View>
        {workingDot}
      </View>
    );
  }

  if (display.kind === "icon") {
    const icon = display.icon;
    const usesGlyphSurface = icon.kind === "lucide" || icon.kind === "emoji";
    return (
      <View className={cn("relative shrink-0 items-center justify-center", spec.boxClass)}>
        <View
          className={cn(
            "items-center justify-center overflow-hidden border border-border/50",
            spec.boxClass,
            usesGlyphSurface && "bg-card",
          )}
          style={{ width: spec.px, height: spec.px }}
        >
          {icon.kind === "dashboard-icon" ? (
            <DashboardProjectFavicon icon={icon} projectTitle={icon.name} size={spec.px} />
          ) : icon.kind === "lucide" ? (
            <SvgXml
              xml={groupIconSvg(icon)}
              width={Math.round(spec.px * 0.62)}
              height={Math.round(spec.px * 0.62)}
            />
          ) : (
            <ProjectIconGlyphView
              glyph={icon}
              size={icon.kind === "emoji" ? Math.round(spec.px * 0.72) : spec.px}
            />
          )}
        </View>
        {workingDot}
      </View>
    );
  }

  if (display.kind === "winkfold") {
    const xml = renderBotWinkfoldSvg({
      avatarId: display.avatarId,
      bgColor: display.bgColor,
      size: spec.px,
    });
    const isStamp = display.pack === "stamps";
    return (
      <View className={cn("relative shrink-0 items-center justify-center", spec.boxClass)}>
        <View
          className={cn(
            "items-center justify-center overflow-hidden",
            isStamp
              ? sizeKey === "inline"
                ? "rounded-[4px]"
                : "rounded-none"
              : cn(spec.boxClass, "border border-border/50"),
          )}
          style={{ width: spec.px, height: spec.px }}
        >
          <SvgXml xml={xml} width={spec.px} height={spec.px} />
        </View>
        {workingDot}
      </View>
    );
  }

  const palette = AVATAR_SURFACE_CLASSES[props.avatarColor ?? "blue"];
  const monogram = deriveBotMonogram(props.name, props.avatarText);

  return (
    <View
      className={cn(
        "relative shrink-0 items-center justify-center border",
        spec.boxClass,
        palette.surface,
      )}
    >
      <Text className={cn("font-t3-bold", spec.textClass, palette.text)}>{monogram}</Text>
      {workingDot}
    </View>
  );
}
