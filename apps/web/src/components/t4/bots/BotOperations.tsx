import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon, XIcon } from "lucide-react";
import { useState } from "react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  T4BotSentinel,
  T4BotTestCheckResult,
  T4BotInboxItem,
} from "@t3tools/contracts/t4/bot";
import {
  botTrialLabel,
  botDeadline,
  botReceiptDetail,
  latestBotReceipt,
  summarizeBotActiveBackgroundTasks,
} from "@t3tools/client-runtime/t4/proactive-bots";
import { useGT, useLocale, useMessages } from "gt-react";
import { cn } from "~/lib/utils";
import { threadActiveWaitsAtom } from "~/state/activeWaits";
import {
  proactiveBotsEnvironment,
  environmentProactiveBotsAtom,
  useThreadBotDispatchedTasks,
} from "~/state/proactiveBots";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "~/components/ui/button";
import { buildThreadRouteParams } from "~/threadRoutes";

export function DutyTimes({
  environmentId,
  threadId,
  onDone,
  onPause,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  onDone: () => void;
  onPause: () => void;
}) {
  const gt = useGT();
  const schedule = useAtomCommand(proactiveBotsEnvironment.schedule);
  const [busy, setBusy] = useState(false);
  const submit = async (delay: "hour" | "morning") => {
    setBusy(true);
    const result = await schedule({
      environmentId,
      input: { kind: "pause", threadId, until: botDeadline(delay) },
    });
    setBusy(false);
    if (result._tag === "Success") onDone();
  };
  return (
    <div className="flex flex-wrap items-center gap-1 rounded-lg bg-muted/60 p-1">
      <Button
        size="xs"
        variant="ghost"
        disabled={busy}
        onClick={() => void submit("hour")}
      >{gt`1 hour`}</Button>
      <Button
        size="xs"
        variant="ghost"
        disabled={busy}
        onClick={() => void submit("morning")}
      >{gt`Tomorrow at 9 AM`}</Button>
      <Button
        size="xs"
        variant="ghost"
        disabled={busy}
        onClick={() => {
          onDone();
          onPause();
        }}
      >{gt`Until I resume`}</Button>
      <Button size="xs" variant="ghost" disabled={busy} onClick={onDone}>{gt`Cancel`}</Button>
    </div>
  );
}

export function CheckTrial({
  environmentId,
  sentinel,
}: {
  environmentId: EnvironmentId;
  sentinel: T4BotSentinel;
}) {
  const gt = useGT();
  const m = useMessages();
  const allowed = useAtomValue(proactiveBotsEnvironment.testCheck.permissionAtom(environmentId));
  const test = useAtomCommand(proactiveBotsEnvironment.testCheck);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<T4BotTestCheckResult | null>(null);
  if (!allowed || sentinel.kind !== "scheduled_gate" || !sentinel.gateCommand) return null;
  const run = async () => {
    setBusy(true);
    setAnswer(null);
    const result = await test({
      environmentId,
      input: {
        botThreadId: sentinel.botThreadId,
        sentinelId: sentinel.id,
        expectedUpdatedAt: sentinel.updatedAt,
      },
    });
    setBusy(false);
    if (result._tag === "Success") setAnswer(result.value);
  };
  return (
    <div className="mt-1.5">
      <Button size="xs" variant="outline" disabled={busy} onClick={() => void run()}>
        {busy ? gt`Running…` : gt`Run once`}
      </Button>
      {answer ? (
        <div role="status" className="mt-2 rounded-md bg-muted/60 px-2 py-1.5">
          <span className={answer.outcome === "failed" ? "text-destructive" : "text-foreground"}>
            {botTrialLabel(answer.outcome, m)}
          </span>
          {answer.output ? (
            <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap font-mono text-2xs text-muted-foreground wrap-anywhere">
              {answer.output}
            </pre>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function BotActiveWorkBar({
  environmentId,
  threadId,
  onOpenTasks,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  onOpenTasks: () => void;
}) {
  const m = useMessages();
  const navigate = useNavigate();
  const tasks = useThreadBotDispatchedTasks(environmentId, threadId);
  const waits = useAtomValue(threadActiveWaitsAtom(scopedThreadKey({ environmentId, threadId })));
  const coveredPeerTargetIds = new Set<ThreadId>();
  for (const wait of waits) {
    if (wait.kind === "peer_thread") coveredPeerTargetIds.add(wait.targetThreadId);
  }
  const summary = summarizeBotActiveBackgroundTasks(
    { botEnvironmentId: environmentId, tasks, coveredPeerTargetIds },
    m,
  );
  if (!summary) return null;
  return (
    <div className="bg-background pb-1">
      <button
        type="button"
        className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-accent/50"
        onClick={() =>
          summary.singleTarget
            ? void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(summary.singleTarget),
              })
            : onOpenTasks()
        }
      >
        <span
          aria-hidden
          className={cn(
            "size-2 shrink-0 rounded-full",
            summary.statusTone === "working" ? "bg-info" : "bg-warning",
          )}
        />
        <span className="shrink-0 font-medium text-foreground">{summary.statusLabel}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{summary.detail}</span>
        <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
    </div>
  );
}

export function LatestDecision({
  environmentId,
  threadId,
  onOpen,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  onOpen: () => void;
}) {
  const locale = useLocale();
  const m = useMessages();
  const gt = useGT();
  const item = useAtomValue(environmentProactiveBotsAtom(environmentId), (state) =>
    latestBotReceipt(state, threadId),
  );
  const [hidden, setHidden] = useState<string | null>(null);
  if (!item) return null;
  const detail = botReceiptDetail(item, m, locale);
  const key = item.id + detail;
  if (hidden === key) return null;
  return (
    <div className="bg-background pb-1">
      <div className="flex min-w-0 items-center gap-1 rounded-lg border border-border bg-card px-2 py-1 text-xs">
        <button
          type="button"
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded px-1 py-1 text-left hover:bg-accent"
          onClick={onOpen}
        >
          <span className="min-w-0 flex-1 truncate">{item.title}</span>
          <span className="max-w-1/2 truncate text-muted-foreground">{detail}</span>
        </button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Dismiss`}
          onClick={() => setHidden(key)}
        >
          <XIcon />
        </Button>
      </div>
    </div>
  );
}

export function DecisionHistory({
  environmentId,
  threadId,
  onOpen,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  onOpen: (id: ThreadId) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const m = useMessages();
  const receipts = useAtomValue(environmentProactiveBotsAtom(environmentId)).receipts.filter(
    (item) => item.botThreadId === threadId,
  );
  const canEdit = useAtomValue(proactiveBotsEnvironment.schedule.permissionAtom(environmentId));
  const schedule = useAtomCommand(proactiveBotsEnvironment.schedule);
  if (!receipts.length) return null;
  const restore = (item: T4BotInboxItem) =>
    schedule({ environmentId, input: { kind: "snooze", inboxId: item.id, until: null } });
  const label = (item: T4BotInboxItem) => botReceiptDetail(item, m, locale);
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-xs font-medium text-muted-foreground">{gt`Recent decisions`}</h3>
      {receipts.map((item) => (
        <div key={item.id} className="flex items-center gap-2 border-b border-border/50 py-1">
          <button
            className="min-w-0 flex-1 cursor-pointer rounded-md p-1 text-left hover:bg-muted"
            type="button"
            onClick={() => onOpen(item.resumeThreadId ?? threadId)}
          >
            <div className="truncate text-xs font-medium">{item.title}</div>
            <div className="text-2xs text-muted-foreground">{label(item)}</div>
          </button>
          {item.snoozedUntil && canEdit ? (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => void restore(item)}
            >{gt`Show now`}</Button>
          ) : null}
        </div>
      ))}
    </section>
  );
}
