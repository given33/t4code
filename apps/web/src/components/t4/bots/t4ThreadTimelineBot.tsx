import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  foldQuietBotTimelineEntries,
  indexBotActivity,
} from "@t3tools/client-runtime/t4/proactive-bots";
import type { EnvironmentId, RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { T, Var } from "gt-react";
import { CheckCircle2Icon, EyeIcon, EyeOffIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { TimelineEntry } from "../../../session-logic";
import {
  threadBotAtom,
  threadBotQuietChecksAtom,
  threadBotReceivedTasksAtom,
} from "../../../state/proactiveBots";
import { BotActivityCards } from "./BotActivityCard";
import { BotHome } from "./BotHome";
import { useBotSheetStore } from "./botSheetStore";
import type { TurnItemSource } from "../../chat/timelineRowContext";

function inspectWebTimelineEntry(entry: TimelineEntry) {
  const attemptRunId = entry.attempt?.runId ?? null;
  if (entry.kind === "message") {
    const msg = entry.message;
    const isWakePrompt =
      msg.role === "user" &&
      (msg.id.startsWith("message:t4-bot-wake:") || msg.scheduledTaskId !== undefined);
    return {
      id: entry.id,
      runId: attemptRunId ?? msg.runId,
      isAnchorRow: msg.role !== "system",
      message: {
        id: msg.id,
        role: msg.role,
        streaming: msg.streaming,
        hasAttachments: (msg.attachments?.length ?? 0) > 0,
        isScheduledOrBotWakePrompt: isWakePrompt,
      },
    };
  }
  if (entry.kind === "work") {
    return {
      id: entry.id,
      runId: attemptRunId ?? entry.entry.runId ?? null,
      isAnchorRow: false,
      isErrorEntry: entry.entry.tone === "error",
    };
  }
  if (entry.kind === "event") {
    return {
      id: entry.id,
      runId: attemptRunId ?? entry.projectedItem.item.runId ?? null,
      isAnchorRow: false,
      isErrorEntry: entry.projectedItem.item.type === "error",
    };
  }
  if (entry.kind === "proposed-plan") {
    return {
      id: entry.id,
      runId: attemptRunId ?? entry.proposedPlan.runId,
      isAnchorRow: true,
    };
  }
  return {
    id: entry.id,
    runId: attemptRunId ?? entry.runId,
    isAnchorRow: true,
  };
}

function BotQuietFoldDivider(props: {
  readonly count: number;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <div className="messages-timeline-row-frame">
      <div className="chat-content-lane py-2">
        <button
          type="button"
          onClick={props.onToggle}
          className="flex w-full cursor-pointer items-center gap-3 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
        >
          <span
            aria-hidden="true"
            className="h-px flex-1 border-t border-dashed border-border/70"
          />
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border/70 bg-card px-2.5 py-0.5 text-2xs font-medium">
            <CheckCircle2Icon className="size-3 text-success-foreground" />
            <span>
              {props.expanded ? (
                <T>
                  Showing <Var>{props.count}</Var> silent checks
                </T>
              ) : (
                <T>
                  <Var>{props.count}</Var> silent checks folded
                </T>
              )}
            </span>
            <span className="inline-flex items-center gap-0.5 text-foreground">
              {props.expanded ? (
                <>
                  <EyeOffIcon className="size-3" />
                  <T>Fold</T>
                </>
              ) : (
                <>
                  <EyeIcon className="size-3" />
                  <T>Expand</T>
                </>
              )}
            </span>
          </span>
          <span
            aria-hidden="true"
            className="h-px flex-1 border-t border-dashed border-border/70"
          />
        </button>
      </div>
    </div>
  );
}

export function useT4ThreadTimelineBot(input: {
  readonly threadDetailRef: ScopedThreadRef | null;
  readonly displayedEntries: ReadonlyArray<TimelineEntry>;
  readonly visibleTurnItems: ReadonlyArray<OrchestrationV2ProjectedTurnItem>;
  readonly runningRunId: RunId | null | undefined;
  readonly latestRun: { readonly runId: RunId; readonly status: string } | null | undefined;
  readonly activeThreadEnvironmentId: EnvironmentId;
  readonly turnItemSource: TurnItemSource | undefined;
  readonly timestampFormat: TimestampFormat;
  readonly detailLoading: boolean;
  readonly hasHistoryControls: boolean;
  readonly isWorking: boolean;
  readonly footer: ReactNode;
}) {
  const quietKey = input.threadDetailRef ? scopedThreadKey(input.threadDetailRef) : "";
  const quietChecks = useAtomValue(threadBotQuietChecksAtom(quietKey));
  const bot = useAtomValue(threadBotAtom(quietKey));
  const received = useAtomValue(threadBotReceivedTasksAtom(quietKey));
  const revealQuiet = useBotSheetStore((state) =>
    quietKey !== "" ? state.revealedQuietThreadKeys.has(quietKey) : false,
  );
  const toggleReveal = useBotSheetStore((state) => state.toggleRevealQuietChecks);

  const nonCompletedRunIds = (() => {
    const ids = new Set<string>();
    if (input.runningRunId) ids.add(input.runningRunId);
    if (input.latestRun && input.latestRun.status !== "completed") {
      ids.add(input.latestRun.runId);
    }
    return ids;
  })();

  const foldResult = foldQuietBotTimelineEntries({
    entries: input.displayedEntries,
    turnItems: input.visibleTurnItems,
    quietChecks,
    nonCompletedRunIds,
    revealQuiet,
    inspectEntry: inspectWebTimelineEntry,
  });

  const activity = indexBotActivity(foldResult.entries, received);
  const cards = (rows: typeof activity.tail | undefined) => (
    <BotActivityCards
      rows={rows}
      environmentId={input.activeThreadEnvironmentId}
      source={input.turnItemSource}
    />
  );

  const renderBeforeRow =
    (activity.before.size > 0 || foldResult.foldedSeamsByBeforeId.size > 0) && quietKey !== ""
      ? (rowId: string) => {
          const count = foldResult.foldedSeamsByBeforeId.get(rowId);
          return (
            <>
              {cards(activity.before.get(rowId))}
              {count ? (
                <BotQuietFoldDivider
                  count={count}
                  expanded={false}
                  onToggle={() => toggleReveal(quietKey)}
                />
              ) : null}
            </>
          );
        }
      : undefined;

  const quietTailDivider =
    quietKey !== "" && !revealQuiet && foldResult.tailFoldedCount > 0 ? (
      <BotQuietFoldDivider
        count={foldResult.tailFoldedCount}
        expanded={false}
        onToggle={() => toggleReveal(quietKey)}
      />
    ) : quietKey !== "" && revealQuiet && foldResult.totalQuietRunCount > 0 ? (
      <BotQuietFoldDivider
        count={foldResult.totalQuietRunCount}
        expanded
        onToggle={() => toggleReveal(quietKey)}
      />
    ) : null;

  const mergedFooter =
    activity.tail.length > 0 || quietTailDivider !== null || input.footer != null ? (
      <>
        {cards(activity.tail)}
        {quietTailDivider}
        {input.footer}
      </>
    ) : null;

  const introduction =
    bot && !input.detailLoading && !input.hasHistoryControls ? (
      <BotHome
        bot={bot}
        environmentId={input.activeThreadEnvironmentId}
        timestampFormat={input.timestampFormat}
        compact={received.length > 0 || foldResult.entries.length > 0 || input.isWorking}
      />
    ) : null;

  return {
    timelineEntries: foldResult.entries,
    renderBeforeRow,
    footer: mergedFooter,
    introduction,
  };
}
