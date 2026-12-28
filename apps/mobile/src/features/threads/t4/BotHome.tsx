import {
  botHomeRows,
  botHomeSubtitle,
  type BotDutyTab,
} from "@t3tools/client-runtime/t4/proactive-bots";
import type { T4Bot } from "@t3tools/contracts/t4/bot";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useLocale, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";
import { AppText as Text } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { cn } from "../../../lib/cn";
import { scopedThreadKey } from "../../../lib/scopedEntities";
import { appAtomRegistry } from "../../../state/atom-registry";
import {
  pendingBotDutyAtom,
  useThreadBotDispatchedTasks,
  useThreadBotQuietChecks,
  useThreadBotSentinels,
} from "../../../state/proactiveBots";
import { MobileBotAvatar } from "../../bots/MobileBotAvatar";

export function BotHome(props: { bot: T4Bot; environmentId: EnvironmentId; compact: boolean }) {
  const { bot, environmentId, compact } = props;
  const m = useMessages();
  const locale = useLocale();
  const tasks = useThreadBotDispatchedTasks(environmentId, bot.threadId);
  const checks = useThreadBotQuietChecks(environmentId, bot.threadId);
  const sentinels = useThreadBotSentinels(environmentId, bot.threadId);
  const rows = botHomeRows({ bot, tasks, checks, sentinels, compact }, m);
  const open = (tab: BotDutyTab) => {
    appAtomRegistry.set(pendingBotDutyAtom, {
      threadKey: scopedThreadKey(environmentId, bot.threadId),
      tab,
    });
  };
  return (
    <View className={cn("w-full max-w-md self-center", compact ? "pb-2" : "gap-4 py-5")}>
      {!compact ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => open("instructions")}
          className="flex-row items-center gap-3 active:opacity-60"
        >
          <MobileBotAvatar
            name={bot.name}
            environmentId={environmentId}
            avatar={bot.avatar}
            avatarText={bot.avatarText}
            avatarColor={bot.avatarColor}
            seed={bot.threadId}
            size="md"
          />
          <View className="min-w-0 flex-1 gap-0.5">
            <Text numberOfLines={1} className="font-t3-semibold text-lg text-foreground">
              {bot.name}
            </Text>
            <Text numberOfLines={2} className="text-sm text-foreground-secondary">
              {botHomeSubtitle(bot, m)}
            </Text>
          </View>
          <SymbolView
            name="chevron.right"
            size={13}
            tintColorClassName="accent-foreground-muted"
            type="monochrome"
          />
        </Pressable>
      ) : null}
      <View
        className={cn(
          "overflow-hidden rounded-2xl",
          !compact && "border border-border-subtle bg-card",
        )}
      >
        {rows.map((row, i) => (
          <Pressable
            key={row.label}
            accessibilityRole="button"
            onPress={() => open(row.tab)}
            className={cn(
              "min-h-11 flex-row items-center gap-2.5 active:opacity-60",
              !compact && "px-3 py-2.5",
              i > 0 && "border-t border-border-subtle",
            )}
          >
            <SymbolView
              name={
                row.attention
                  ? "exclamationmark.triangle"
                  : row.tab === "tasks"
                    ? "checkmark.circle"
                    : row.tab === "checks"
                      ? "clock"
                      : "doc.text"
              }
              size={16}
              tintColorClassName={row.attention ? "accent-warning" : "accent-foreground-muted"}
              type="monochrome"
            />
            <View
              className={cn("min-w-0 flex-1", compact ? "flex-row items-center gap-2" : "gap-0.5")}
            >
              <View className="flex-row items-center justify-between gap-2">
                <Text
                  numberOfLines={1}
                  className={cn(
                    "shrink text-xs",
                    row.attention ? "text-warning" : "text-foreground-muted",
                  )}
                >
                  {row.label}
                </Text>
                {row.timestamp && !compact ? (
                  <Text className="text-2xs text-foreground-muted">
                    {new Date(row.timestamp).toLocaleString(locale, {
                      month: "short",
                      day: "numeric",
                      hour: "numeric",
                      minute: "2-digit",
                    })}
                  </Text>
                ) : null}
              </View>
              <Text
                numberOfLines={1}
                className={cn("text-foreground", compact ? "flex-1 text-xs" : "text-sm")}
              >
                {row.detail}
              </Text>
            </View>
            <SymbolView
              name="chevron.right"
              size={12}
              tintColorClassName="accent-foreground-muted"
              type="monochrome"
            />
          </Pressable>
        ))}
      </View>
    </View>
  );
}
