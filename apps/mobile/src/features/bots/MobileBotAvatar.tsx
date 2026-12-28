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
import { View } from "react-native";
import { SvgXml } from "react-native-svg";

import { AppText as Text } from "../../components/ui/AppText";
import { AVATAR_SURFACE_CLASSES } from "../../lib/botAvatar";
import { cn } from "../../lib/cn";

const AVATAR_SIZE_SPEC = {
  inline: {
    px: 16,
    boxClass: "size-4 rounded-full",
    textClass: "text-[8px]",
    dotClass: "size-1.5",
  },
  xs: { px: 20, boxClass: "h-5 w-5 rounded-md", textClass: "text-[9px]", dotClass: "h-2 w-2" },
  sm: { px: 28, boxClass: "h-7 w-7 rounded-lg", textClass: "text-3xs", dotClass: "h-2.5 w-2.5" },
  md: { px: 40, boxClass: "h-10 w-10 rounded-xl", textClass: "text-xs", dotClass: "h-3 w-3" },
  lg: { px: 52, boxClass: "h-13 w-13 rounded-2xl", textClass: "text-sm", dotClass: "h-3.5 w-3.5" },
} as const;

export function MobileBotAvatar(props: {
  readonly name: string;
  readonly seed?: string | null | undefined;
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

  const workingDot =
    props.statusTone === "working" ? (
      <View
        className={cn(
          "absolute -right-0.5 -bottom-0.5 rounded-full border-2 border-card bg-primary",
          spec.dotClass,
        )}
      />
    ) : null;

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
                ? "rounded-full"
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
