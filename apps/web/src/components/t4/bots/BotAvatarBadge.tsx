import {
  deriveBotMonogram,
  type T4BotAvatarColor,
} from "@t3tools/client-runtime/t4/proactive-bots";

import { cn } from "~/lib/utils";

export type BotLiveStatusKind = "decision" | "working" | "armed" | "paused" | "idle";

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
  xs: "size-5 rounded-md text-3xs",
  sm: "size-6 rounded-md text-2xs",
  md: "size-8 rounded-lg text-xs",
  lg: "size-9 rounded-xl text-xs",
} as const;

const DOT_SIZE_CLASSES = {
  xs: "size-1.5 -right-0.5 -bottom-0.5 ring-1",
  sm: "size-2 -right-0.5 -bottom-0.5 ring-2",
  md: "size-2.5 -right-0.5 -bottom-0.5 ring-2",
  lg: "size-2.5 -right-0.5 -bottom-0.5 ring-2",
} as const;

const STATUS_DOT_CLASSES: Record<BotLiveStatusKind, string> = {
  decision: "bg-warning",
  working: "bg-info",
  armed: "bg-success",
  idle: "bg-success/75",
  paused: "bg-muted-foreground/45",
};

export function BotAvatarBadge(props: {
  readonly name: string;
  readonly avatarText?: string | null | undefined;
  readonly avatarColor?: T4BotAvatarColor | undefined;
  readonly status?: BotLiveStatusKind | null | undefined;
  readonly size?: keyof typeof AVATAR_SIZE_CLASSES | undefined;
  readonly className?: string | undefined;
}) {
  const size = props.size ?? "md";
  const color = props.avatarColor ?? "blue";
  const monogram = deriveBotMonogram(props.name, props.avatarText);

  return (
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
      {props.status ? (
        <span
          className={cn(
            "pointer-events-none absolute rounded-full ring-sidebar",
            DOT_SIZE_CLASSES[size],
            STATUS_DOT_CLASSES[props.status],
          )}
        />
      ) : null}
    </span>
  );
}
