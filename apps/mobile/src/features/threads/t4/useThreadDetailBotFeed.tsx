import { useAtomValue } from "@effect/atom-react";
import type { ComponentProps, ReactNode } from "react";
import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/models";
import {
  foldQuietBotTimelineEntries,
  indexBotActivity,
} from "@t3tools/client-runtime/t4/proactive-bots";

import {
  toggleMobileRevealQuietBotTurns,
  threadBotReceivedTasksAtom,
  useIsBotQuietTurnsRevealed,
  useThreadBot,
  useThreadBotQuietChecks,
} from "../../../state/proactiveBots";
import type { ThreadFeed } from "../ThreadFeed";
import { BotActivityCards } from "./BotActivityCard";
import { BotHome } from "./BotHome";
import { MobileBotQuietFoldDivider } from "./BotInboxCard";

type ThreadFeedProps = ComponentProps<typeof ThreadFeed>;

export function useThreadDetailBotFeed(input: {
  readonly feedProps: Omit<ThreadFeedProps, "feed">;
  readonly threadKey: string;
  readonly feed: ThreadFeedProps["feed"];
  readonly timelineVisibleTurnItems: readonly ThreadStructureVisibleTurnItem[];
}): {
  readonly introduction: ReactNode;
  readonly feed: ThreadFeedProps["feed"];
  readonly renderBeforeRow: ThreadFeedProps["renderBeforeRow"];
  readonly footer: ThreadFeedProps["footer"];
} {
  const { feedProps, threadKey, feed, timelineVisibleTurnItems } = input;
  const bot = useThreadBot(feedProps.environmentId, feedProps.threadId);
  const received = useAtomValue(threadBotReceivedTasksAtom(threadKey));
  const quietChecks = useThreadBotQuietChecks(feedProps.environmentId, feedProps.threadId);
  const revealQuiet = useIsBotQuietTurnsRevealed(threadKey);
  const nonCompletedRunIds = (() => {
    const ids = new Set<string>();
    if (feedProps.latestRun && feedProps.latestRun.status !== "completed") {
      ids.add(feedProps.latestRun.runId);
    }
    return ids;
  })();
  const foldResult = foldQuietBotTimelineEntries({
    entries: feed,
    turnItems: timelineVisibleTurnItems,
    quietChecks,
    nonCompletedRunIds,
    revealQuiet,
    inspectEntry: (entry) => {
      if (entry.type === "message") {
        const msg = entry.message;
        const isWakePrompt =
          msg.role === "user" &&
          (msg.id.startsWith("message:t4-bot-wake:") || msg.scheduledTaskId !== undefined);
        return {
          id: entry.id,
          runId: msg.runId,
          isAnchorRow: true,
          message: {
            id: msg.id,
            role: msg.role,
            streaming: msg.streaming,
            hasAttachments: msg.attachments.length > 0,
            isScheduledOrBotWakePrompt: isWakePrompt,
          },
        };
      }
      if (entry.type === "activity-group") {
        return {
          id: entry.id,
          runId: entry.runId,
          isAnchorRow: false,
          isErrorEntry: entry.activities.some((act) => {
            const item = act.projectedItem.item;
            return (
              item.type === "error" ||
              (item.type === "command_execution" &&
                (item.status === "failed" ||
                  item.outputIndicatesFailure === true ||
                  (typeof item.exitCode === "number" && item.exitCode !== 0)))
            );
          }),
        };
      }
      return {
        id: entry.id,
        runId: entry.runId,
        isAnchorRow: true,
      };
    },
  });
  const activity = indexBotActivity(foldResult.entries, received);
  const cards = (rows: typeof activity.tail | undefined) => (
    <BotActivityCards rows={rows} environmentId={feedProps.environmentId} />
  );
  const renderBeforeRow =
    activity.before.size > 0 || foldResult.foldedSeamsByBeforeId.size > 0
      ? (rowId: string) => {
          const count = foldResult.foldedSeamsByBeforeId.get(rowId);
          return (
            <>
              {cards(activity.before.get(rowId))}
              {count ? (
                <MobileBotQuietFoldDivider
                  count={count}
                  expanded={false}
                  onToggle={() => toggleMobileRevealQuietBotTurns(threadKey)}
                />
              ) : null}
            </>
          );
        }
      : undefined;
  const quietTailDivider =
    !revealQuiet && foldResult.tailFoldedCount > 0 ? (
      <MobileBotQuietFoldDivider
        count={foldResult.tailFoldedCount}
        expanded={false}
        onToggle={() => toggleMobileRevealQuietBotTurns(threadKey)}
      />
    ) : revealQuiet && foldResult.totalQuietRunCount > 0 ? (
      <MobileBotQuietFoldDivider
        count={foldResult.totalQuietRunCount}
        expanded
        onToggle={() => toggleMobileRevealQuietBotTurns(threadKey)}
      />
    ) : null;
  const footer =
    activity.tail.length > 0 || quietTailDivider !== null || feedProps.footer != null ? (
      <>
        {cards(activity.tail)}
        {quietTailDivider}
        {feedProps.footer}
      </>
    ) : undefined;
  const introduction =
    bot && feedProps.contentPresentation.kind === "ready" && !feedProps.historyControls ? (
      <BotHome
        bot={bot}
        environmentId={feedProps.environmentId}
        compact={
          received.length > 0 ||
          foldResult.entries.length > 0 ||
          feedProps.activeWorkStartedAt !== null
        }
      />
    ) : null;
  return {
    introduction,
    feed: foldResult.entries,
    renderBeforeRow,
    footer,
  };
}
