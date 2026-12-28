import { resolveBotAvatarDisplay } from "@t3tools/client-runtime/t4/bot-avatar";
import { deriveBotMonogram, type T4Bot, type T4BotAvatarColor } from "@t3tools/contracts/t4/bot";

export const AVATAR_SURFACE_CLASSES: Record<T4BotAvatarColor, { surface: string; text: string }> = {
  blue: { surface: "bg-primary/15 border-primary/25", text: "text-primary" },
  amber: { surface: "bg-warning/20 border-warning/35", text: "text-warning-foreground" },
  rose: { surface: "bg-danger/15 border-danger/25", text: "text-danger-foreground" },
  emerald: { surface: "bg-success/15 border-success/30", text: "text-success-foreground" },
  violet: { surface: "bg-subtle-strong border-border", text: "text-foreground" },
  cyan: { surface: "bg-primary/12 border-primary/20", text: "text-primary" },
  slate: { surface: "bg-subtle-strong border-border", text: "text-foreground-secondary" },
};

export function botChipGlyph(
  bot: Pick<T4Bot, "threadId" | "name" | "avatar" | "avatarText" | "avatarColor">,
) {
  const display = resolveBotAvatarDisplay({
    name: bot.name,
    seed: bot.threadId,
    avatar: bot.avatar,
    avatarText: bot.avatarText,
  });
  return display.kind === "winkfold"
    ? display
    : {
        kind: "bot-monogram" as const,
        text: deriveBotMonogram(bot.name, bot.avatarText),
        color: bot.avatarColor,
      };
}
