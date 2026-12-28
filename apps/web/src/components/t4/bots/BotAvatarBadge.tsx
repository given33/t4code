import {
  renderBotWinkfoldDataUri,
  resolveBotAvatarDisplay,
  type T4BotAvatar,
} from "@t3tools/client-runtime/t4/bot-avatar";
import {
  deriveBotMonogram,
  type BotDutyStatus,
  type T4BotAvatarColor,
} from "@t3tools/client-runtime/t4/proactive-bots";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { lazy, Suspense } from "react";

import { cn } from "~/lib/utils";

// Lazy-load project/icon renderers so pure UI surfaces (e.g. ComposerCommandMenu) do not pull
// environment state atoms into import graphs unless a Bot actually renders a project/icon avatar.
const LazyBotProjectAvatarContent = lazy(() =>
  import("./BotAvatarRichContent").then((mod) => ({ default: mod.BotProjectAvatarContent })),
);
const LazyBotIconAvatarContent = lazy(() =>
  import("./BotAvatarRichContent").then((mod) => ({ default: mod.BotIconAvatarContent })),
);

export type BotLiveStatusKind = BotDutyStatus | "idle";

const AVATAR_COLOR_CLASSES: Record<T4BotAvatarColor, string> = {
  blue: "border-primary/25 bg-primary/12 text-primary",
  amber: "border-warning/35 bg-warning/15 text-warning-foreground",
  rose: "border-destructive/25 bg-destructive/12 text-destructive",
  emerald: "border-success/30 bg-success/15 text-success-foreground",
  violet: "border-accent-foreground/20 bg-accent text-accent-foreground",
  cyan: "border-info/30 bg-info/15 text-info",
  slate: "border-border bg-secondary text-secondary-foreground",
};

const AVATAR_SIZE_CLASSES = {
  inline: "size-4 rounded-[4px] text-[8px]",
  xs: "size-5 rounded-md text-3xs",
  sm: "size-6 rounded-md text-2xs",
  md: "size-8 rounded-lg text-xs",
  lg: "size-9 rounded-xl text-xs",
  xl: "size-12 rounded-xl text-sm",
} as const;

const AVATAR_IMAGE_RADIUS_CLASSES = {
  inline: "rounded-[4px]",
  xs: "rounded-md",
  sm: "rounded-md",
  md: "rounded-lg",
  lg: "rounded-xl",
  xl: "rounded-xl",
} as const;

const AVATAR_PIXEL_SIZES = {
  inline: 16,
  xs: 20,
  sm: 24,
  md: 32,
  lg: 36,
  xl: 48,
} as const;

const DOT_SIZE_CLASSES = {
  inline: "size-1.5 -right-0.5 -bottom-0.5 ring-1",
  xs: "size-1.5 -right-0.5 -bottom-0.5 ring-1",
  sm: "size-2 -right-0.5 -bottom-0.5 ring-2",
  md: "size-2.5 -right-0.5 -bottom-0.5 ring-2",
  lg: "size-2.5 -right-0.5 -bottom-0.5 ring-2",
  xl: "size-3 -right-0.5 -bottom-0.5 ring-2",
} as const;

export function BotAvatarBadge(props: {
  readonly name: string;
  readonly seed?: string | null | undefined;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly avatar?: T4BotAvatar | null | undefined;
  readonly avatarText?: string | null | undefined;
  readonly avatarColor?: T4BotAvatarColor | undefined;
  readonly status?: BotLiveStatusKind | null | undefined;
  readonly size?: keyof typeof AVATAR_SIZE_CLASSES | undefined;
  readonly className?: string | undefined;
}) {
  const size = props.size ?? "md";
  const color = props.avatarColor ?? "blue";
  const display = resolveBotAvatarDisplay({
    name: props.name,
    seed: props.seed,
    avatar: props.avatar,
    avatarText: props.avatarText,
  });
  const workingDot =
    props.status === "working" ? (
      <span
        className={cn(
          "pointer-events-none absolute rounded-full bg-info ring-sidebar",
          DOT_SIZE_CLASSES[size],
        )}
      />
    ) : null;

  const monogram = deriveBotMonogram(props.name, props.avatarText);
  const monogramNode = (
    <span
      aria-hidden
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center border font-bold tracking-tight select-none",
        AVATAR_SIZE_CLASSES[size],
        AVATAR_COLOR_CLASSES[color],
        props.className,
      )}
    >
      <span className="leading-none">{monogram}</span>
      {workingDot}
    </span>
  );

  if (display.kind === "project" && props.environmentId) {
    return (
      <Suspense fallback={monogramNode}>
        <LazyBotProjectAvatarContent
          environmentId={props.environmentId}
          projectId={display.projectId}
          sizeClassName={AVATAR_SIZE_CLASSES[size]}
          imageRadiusClassName={AVATAR_IMAGE_RADIUS_CLASSES[size]}
          isInline={size === "inline"}
          className={props.className}
          workingDot={workingDot}
          fallback={monogramNode}
        />
      </Suspense>
    );
  }

  if (display.kind === "icon") {
    return (
      <Suspense fallback={monogramNode}>
        <LazyBotIconAvatarContent
          icon={display.icon}
          sizeClassName={AVATAR_SIZE_CLASSES[size]}
          imageRadiusClassName={AVATAR_IMAGE_RADIUS_CLASSES[size]}
          isInline={size === "inline"}
          className={props.className}
          workingDot={workingDot}
        />
      </Suspense>
    );
  }

  if (display.kind === "winkfold") {
    const uri = renderBotWinkfoldDataUri({
      avatarId: display.avatarId,
      bgColor: display.bgColor,
      size: AVATAR_PIXEL_SIZES[size],
    });
    const isStamp = display.pack === "stamps";
    return (
      <span
        aria-hidden
        className={cn(
          "relative inline-flex shrink-0 items-center justify-center select-none",
          AVATAR_SIZE_CLASSES[size],
          props.className,
        )}
      >
        <img
          src={uri}
          alt=""
          draggable={false}
          className={cn(
            "size-full object-cover",
            isStamp
              ? "rounded-none"
              : cn(
                  AVATAR_IMAGE_RADIUS_CLASSES[size],
                  "ring-1 ring-inset ring-black/6 dark:ring-white/10",
                ),
          )}
        />
        {workingDot}
      </span>
    );
  }

  return monogramNode;
}
