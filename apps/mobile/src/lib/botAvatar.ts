import { resolveBotAvatarDisplay } from "@t3tools/client-runtime/t4/bot-avatar";
import type { ProjectIconOverride } from "@t3tools/contracts/project";
import { deriveBotMonogram, type T4Bot, type T4BotAvatarColor } from "@t3tools/contracts/t4/bot";
import { dashboardIconUrl } from "@t3tools/shared/dashboardIcons";

export const AVATAR_SURFACE_CLASSES: Record<T4BotAvatarColor, { surface: string; text: string }> = {
  blue: { surface: "bg-primary/15 border-primary/25", text: "text-primary" },
  amber: { surface: "bg-warning/20 border-warning/35", text: "text-warning-foreground" },
  rose: { surface: "bg-danger/15 border-danger/25", text: "text-danger-foreground" },
  emerald: { surface: "bg-success/15 border-success/30", text: "text-success-foreground" },
  violet: { surface: "bg-subtle-strong border-border", text: "text-foreground" },
  cyan: { surface: "bg-primary/12 border-primary/20", text: "text-primary" },
  slate: { surface: "bg-subtle-strong border-border", text: "text-foreground-secondary" },
};

export type BotChipIcon =
  | { readonly kind: "favicon"; readonly uri: string }
  | {
      readonly kind: "winkfold";
      readonly avatarId: string;
      readonly bgColor: string | null;
    }
  | {
      readonly kind: "lucide-icon";
      readonly icon: Extract<ProjectIconOverride, { kind: "lucide" }>;
    }
  | { readonly kind: "emoji"; readonly emoji: string }
  | {
      readonly kind: "monogram";
      readonly text: string;
      readonly color: Extract<ProjectIconOverride, { kind: "monogram" }>["color"];
    }
  | {
      readonly kind: "bot-monogram";
      readonly text: string;
      readonly color: T4BotAvatarColor;
    };

export function botChipGlyph(
  bot: Pick<T4Bot, "threadId" | "name" | "avatar" | "avatarText" | "avatarColor">,
): BotChipIcon {
  const display = resolveBotAvatarDisplay({
    name: bot.name,
    seed: bot.threadId,
    avatar: bot.avatar,
    avatarText: bot.avatarText,
  });
  if (display.kind === "winkfold") {
    return {
      kind: "winkfold",
      avatarId: display.avatarId,
      bgColor: display.bgColor,
    };
  }
  if (display.kind === "icon") {
    switch (display.icon.kind) {
      case "dashboard-icon":
        return { kind: "favicon", uri: dashboardIconUrl(display.icon, "light") };
      case "lucide":
        return { kind: "lucide-icon", icon: display.icon };
      case "emoji":
        return { kind: "emoji", emoji: display.icon.emoji };
      case "monogram":
        return { kind: "monogram", text: display.icon.text, color: display.icon.color };
    }
  }
  return {
    kind: "bot-monogram",
    text: deriveBotMonogram(bot.name, bot.avatarText),
    color: bot.avatarColor,
  };
}
