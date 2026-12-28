import { BotHome } from "../t4/bots/BotHome";
import { BotActivityCards } from "../t4/bots/BotActivityCard";
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  foldQuietBotTimelineEntries,
  indexBotActivity,
} from "@t3tools/client-runtime/t4/proactive-bots";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, Var } from "gt-react";
import { CheckCircle2Icon, EyeIcon, EyeOffIcon } from "lucide-react";
import { type ComponentProps, useLayoutEffect } from "react";
import { useIncrementalTimelineEntries } from "../../hooks/useIncrementalTimelineEntries";
import type { TimelineEntriesInput, TimelineEntry } from "../../session-logic";
import { useThreadNodes, useTimelineVisibleTurnItems } from "../../state/entities";
import {
  threadBotAtom,
  threadBotQuietChecksAtom,
  threadBotReceivedTasksAtom,
} from "../../state/proactiveBots";
import {
  peekRememberedThreadTimeline,
  rememberReadyThreadTimeline,
  resolveThreadSwitchTimeline,
  timelineHasEphemeralPreviewUrls,
} from "../ChatView.logic";
import { useBotSheetStore } from "../t4/bots/botSheetStore";
import { FileLinkOpenerContext } from "../files/fileLinkOpener";
import { openFileLinkFromChat } from "../files/FilePreviewDialog";
import { MessagesTimeline } from "./MessagesTimeline";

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

/**
 * The timeline with the streamed text. ChatView reads the thread through its quiet
 * atoms, which hold through text deltas; this reads the live turn items, so a
 * reasoning delta re-renders the timeline without re-rendering ChatView. Streamed
 * assistant text reaches only its own row, through useAssistantMessageText.
 */
export function ThreadTimeline({
  threadDetailRef,
  entriesInput,
  draftEntries,
  activeThreadKey,
  syncing,
  detailLoading,
  footer,
  ...timelineProps
}: Omit<ComponentProps<typeof MessagesTimeline>, "timelineEntries"> & {
  /** Null until the thread's detail may load; see resolveThreadDetailRef. */
  threadDetailRef: ScopedThreadRef | null;
  /** Without the nodes: every tool call replaces them, so the timeline reads them itself. */
  entriesInput: Omit<TimelineEntriesInput, "visibleTurnItems" | "nodes">;
  /** A local draft's optimistic rows; null for a server thread. */
  draftEntries: ReadonlyArray<TimelineEntry> | null;
  activeThreadKey: string | null;
  syncing: boolean;
  detailLoading: boolean;
}) {
  const visibleTurnItems = useTimelineVisibleTurnItems(threadDetailRef);
  const quietKey = threadDetailRef ? scopedThreadKey(threadDetailRef) : "";
  const quietChecks = useAtomValue(threadBotQuietChecksAtom(quietKey));
  const bot = useAtomValue(threadBotAtom(quietKey));
  const received = useAtomValue(threadBotReceivedTasksAtom(quietKey));
  const revealQuiet = useBotSheetStore((state) =>
    quietKey !== "" ? state.revealedQuietThreadKeys.has(quietKey) : false,
  );
  const toggleReveal = useBotSheetStore((state) => state.toggleRevealQuietChecks);
  const nodes = useThreadNodes(threadDetailRef);
  const remembered = peekRememberedThreadTimeline<ReadonlyArray<TimelineEntry>>(activeThreadKey);
  const serverEntries = useIncrementalTimelineEntries(
    activeThreadKey,
    {
      ...entriesInput,
      nodes,
      visibleTurnItems,
    },
    remembered,
  );
  const entries = draftEntries ?? serverEntries;
  const displayedEntries = resolveThreadSwitchTimeline({
    loading: entries.length === 0 && syncing,
    activeThreadKey,
    nextEntries: entries,
    rememberedForActive: remembered,
  });

  const nonCompletedRunIds = (() => {
    const ids = new Set<string>();
    if (timelineProps.runningRunId) ids.add(timelineProps.runningRunId);
    if (timelineProps.latestRun && timelineProps.latestRun.status !== "completed") {
      ids.add(timelineProps.latestRun.runId);
    }
    return ids;
  })();

  const foldResult = foldQuietBotTimelineEntries({
    entries: displayedEntries,
    turnItems: visibleTurnItems,
    quietChecks,
    nonCompletedRunIds,
    revealQuiet,
    inspectEntry: inspectWebTimelineEntry,
  });

  const activity = indexBotActivity(foldResult.entries, received);
  const cards = (rows: typeof activity.tail | undefined) => (
    <BotActivityCards
      rows={rows}
      environmentId={timelineProps.activeThreadEnvironmentId}
      source={timelineProps.turnItemSource}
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
    activity.tail.length > 0 || quietTailDivider !== null || footer != null ? (
      <>
        {cards(activity.tail)}
        {quietTailDivider}
        {footer}
      </>
    ) : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stores the committed ready timeline in the module-level cache used during thread switches
  useLayoutEffect(() => {
    if (detailLoading || entries.length === 0 || timelineHasEphemeralPreviewUrls(entries)) {
      return;
    }
    rememberReadyThreadTimeline({ threadKey: activeThreadKey, entries });
  }, [activeThreadKey, detailLoading, entries]);
  return (
    <FileLinkOpenerContext value={openFileLinkFromChat}>
      <MessagesTimeline
        {...timelineProps}
        syncing={syncing}
        introduction={
          bot && !detailLoading && !timelineProps.historyControls ? (
            <BotHome
              bot={bot}
              environmentId={timelineProps.activeThreadEnvironmentId}
              timestampFormat={timelineProps.timestampFormat}
              compact={
                received.length > 0 || foldResult.entries.length > 0 || timelineProps.isWorking
              }
            />
          ) : null
        }
        timelineEntries={foldResult.entries}
        renderBeforeRow={renderBeforeRow}
        footer={mergedFooter}
      />
    </FileLinkOpenerContext>
  );
}
