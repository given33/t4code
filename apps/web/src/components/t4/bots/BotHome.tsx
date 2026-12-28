import type { TimestampFormat } from "@t3tools/contracts/settings";
import type { T4Bot } from "@t3tools/contracts/t4/bot";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  botHomeRows,
  botHomeSubtitle,
  type BotDutyTab,
} from "@t3tools/client-runtime/t4/proactive-bots";
import { useMessages } from "gt-react";
import {
  ChevronRightIcon,
  Clock3Icon,
  ListChecksIcon,
  NotebookTextIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useQuietThreadShell } from "~/state/entities";
import {
  openBotDutySheetForThread,
  useThreadBotDispatchedTasks,
  useThreadBotQuietChecks,
  useThreadBotSentinels,
} from "~/state/proactiveBots";
import { formatUpcomingTimestamp } from "~/timestampFormat";
import { cn } from "~/lib/utils";
import { BotAvatarBadge } from "./BotAvatarBadge";

export function BotHome(props: {
  bot: T4Bot;
  environmentId: EnvironmentId;
  timestampFormat: TimestampFormat;
  compact: boolean;
}) {
  const { bot, environmentId, compact } = props;
  const m = useMessages();
  const thread = useQuietThreadShell({ environmentId, threadId: bot.threadId });
  const tasks = useThreadBotDispatchedTasks(environmentId, bot.threadId);
  const checks = useThreadBotQuietChecks(environmentId, bot.threadId);
  const sentinels = useThreadBotSentinels(environmentId, bot.threadId);
  const rows = botHomeRows({ bot, tasks, checks, sentinels, compact }, m);
  const open = (tab: BotDutyTab) => {
    if (thread) openBotDutySheetForThread(thread, tab);
  };
  return (
    <div
      className={cn(
        "mx-auto flex w-full min-w-0 flex-col px-4",
        compact ? "max-w-3xl pb-3" : "max-w-md gap-4 py-5",
      )}
    >
      {!compact ? (
        <button
          type="button"
          className="group flex min-w-0 cursor-pointer items-center gap-3 rounded-xl text-start"
          onClick={() => open("instructions")}
          disabled={!thread}
        >
          <BotAvatarBadge
            name={bot.name}
            environmentId={environmentId}
            avatar={bot.avatar}
            avatarText={bot.avatarText}
            avatarColor={bot.avatarColor}
            seed={bot.threadId}
            size="xl"
          />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="truncate text-lg font-semibold tracking-tight group-hover:text-primary">
              {bot.name}
            </span>
            <span className="line-clamp-2 text-sm text-muted-foreground wrap-anywhere">
              {botHomeSubtitle(bot, m)}
            </span>
          </span>
          <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground/60 group-hover:text-foreground" />
        </button>
      ) : null}
      <div
        className={cn(
          "min-w-0 overflow-hidden rounded-xl",
          !compact && "divide-y divide-border/60 border border-border/70 bg-card",
        )}
      >
        {rows.map((row) => {
          const Icon = row.attention
            ? TriangleAlertIcon
            : row.tab === "tasks"
              ? ListChecksIcon
              : row.tab === "checks"
                ? Clock3Icon
                : NotebookTextIcon;
          return (
            <button
              key={row.label}
              type="button"
              onClick={() => open(row.tab)}
              disabled={!thread}
              className={cn(
                "flex w-full min-w-0 cursor-pointer items-center gap-2.5 text-start text-sm transition-colors hover:bg-muted/60",
                compact ? "px-2 py-1.5" : "px-3 py-2.5",
              )}
            >
              <Icon
                className={cn(
                  "size-4 shrink-0",
                  row.attention ? "text-warning" : "text-muted-foreground",
                )}
              />
              <span
                className={cn(
                  "flex min-w-0 flex-1",
                  compact ? "items-center gap-2" : "flex-col gap-0.5",
                )}
              >
                <span className="flex min-w-0 items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className={cn("truncate", row.attention && "text-warning")}>
                    {row.label}
                  </span>
                  {row.timestamp && !compact ? (
                    <time dateTime={row.timestamp} className="shrink-0 text-2xs tabular-nums">
                      {formatUpcomingTimestamp(
                        row.timestamp,
                        props.timestampFormat,
                        undefined,
                        undefined,
                        m,
                      )}
                    </time>
                  ) : null}
                </span>
                <span dir="auto" className={cn("min-w-0 truncate", compact && "flex-1 text-xs")}>
                  {row.detail}
                </span>
              </span>
              <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground/60" />
            </button>
          );
        })}
      </div>
    </div>
  );
}
