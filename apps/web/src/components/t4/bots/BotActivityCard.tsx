import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import type {
  T4BotAskResult,
  T4BotConsultResult,
  T4BotReceivedTask,
} from "@t3tools/contracts/t4/bot";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  type BotActivityRow,
  botActivityResult,
  botActivityState,
  botActivityTarget,
  botTime,
  receivedTaskGroup,
  receivedTaskSenderKey,
  receivedTaskState,
} from "@t3tools/client-runtime/t4/proactive-bots";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useLocale, useMessages } from "gt-react";
import { useState } from "react";
import { useThreadShell } from "~/state/entities";
import { threadBotAtom, useThreadBot } from "~/state/proactiveBots";
import { useTurnItemDetail } from "~/state/queries";
import { useAtomCommand } from "~/state/use-atom-command";
import { threadEnvironment } from "~/state/threads";
import { useEnvironmentScope } from "~/state/session";
import { turnItemDetailRevision } from "@t3tools/client-runtime/work-log/item-detail";
import { useNavigate } from "@tanstack/react-router";
import { ArrowDownLeftIcon, ArrowUpRightIcon } from "lucide-react";
import { Button } from "~/components/ui/button";
import { buildThreadRouteParams } from "~/threadRoutes";
import { BotAvatarBadge } from "./BotAvatarBadge";
import type { TurnItemSource } from "../../chat/timelineRowContext";
export function BotActivityCards(props: {
  readonly rows: readonly BotActivityRow[] | undefined;
  readonly environmentId: EnvironmentId;
  readonly source: TurnItemSource | undefined;
}) {
  return props.rows?.map((row) =>
    "received" in row ? (
      <BotReceivedTasks
        key={row.received[0]!.messageId}
        tasks={row.received}
        environmentId={props.environmentId}
      />
    ) : (
      <BotActivityCard
        key={row.item.id}
        row={row}
        environmentId={props.environmentId}
        source={props.source}
      />
    ),
  );
}

function BotActivityCard(props: {
  readonly row: OrchestrationV2ProjectedTurnItem;
  readonly environmentId: EnvironmentId;
  readonly source: TurnItemSource | undefined;
}) {
  const { row, environmentId } = props;
  const fetches = row.item.type === "dynamic_tool" && row.item.outputOmitted === true;
  const detail = useTurnItemDetail(
    fetches
      ? {
          environmentId,
          threadId: row.sourceThreadId,
          itemId: row.sourceItemId,
          revision: turnItemDetailRevision(row.item),
        }
      : null,
    props.source?.detail,
  );
  const item = detail.data?.item ?? row.item;
  const result = item.type === "dynamic_tool" ? botActivityResult(item) : null;
  return result ? <ActivityContent result={result} /> : null;
}

function ActivityContent({ result }: { readonly result: T4BotAskResult | T4BotConsultResult }) {
  const m = useMessages();
  const gt = useGT();
  const target = botActivityTarget(result);
  const bot = useThreadBot(result.environmentId, result.botThreadId);
  const shell = useThreadShell(target);
  const canStop = useEnvironmentScope(result.environmentId, AuthOrchestrationOperateScope);
  const interrupt = useAtomCommand(threadEnvironment.interruptTurn);
  const [busy, setBusy] = useState(false);
  const { title, label, detail, stop } = botActivityState(result, shell, m);
  const stopTask = async () => {
    if (!canStop || !stop || busy) return;
    setBusy(true);
    await interrupt({ environmentId: result.environmentId, input: stop });
    setBusy(false);
  };
  const navigate = useNavigate();
  return (
    <div className="messages-timeline-row-frame">
      <div className="chat-content-lane py-1.5">
        <div className="flex items-center gap-2 rounded-xl border border-border/70 bg-card px-3 py-2">
          <button
            type="button"
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left hover:text-primary"
            onClick={() =>
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(target),
              })
            }
          >
            <BotAvatarBadge
              name={result.botName}
              environmentId={result.environmentId}
              avatar={bot?.avatar}
              avatarText={bot?.avatarText}
              avatarColor={bot?.avatarColor}
              seed={result.botThreadId}
              size="md"
            />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                <span className="truncate text-sm font-medium text-foreground">
                  {result.botName}
                </span>
                <span>{title}</span>
                <span className="truncate">{result.environmentLabel}</span>
                <span className="ml-auto">{label}</span>
                <ArrowUpRightIcon className="size-3.5" />
              </span>
              {detail ? <span className="line-clamp-3 text-sm wrap-anywhere">{detail}</span> : null}
            </span>
          </button>
          {canStop && stop ? (
            <Button
              variant="outline"
              size="xs"
              disabled={busy}
              onClick={() => void stopTask()}
            >{gt`Stop task`}</Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function BotReceivedTasks({
  tasks,
  environmentId,
}: {
  readonly tasks: readonly T4BotReceivedTask[];
  readonly environmentId: EnvironmentId;
}) {
  const [expanded, setExpanded] = useState(false);
  const { visible, toggle } = receivedTaskGroup(tasks, expanded, useMessages());
  return (
    <div className="messages-timeline-row-frame">
      <div className="chat-content-lane py-1.5">
        {toggle ? (
          <button
            type="button"
            aria-expanded={expanded}
            className="mb-1 cursor-pointer px-3 py-1 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => setExpanded(!expanded)}
          >
            {toggle}
          </button>
        ) : null}
        <div className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/70 bg-card">
          {visible.map((task) => (
            <ReceivedTask key={task.messageId} task={task} environmentId={environmentId} />
          ))}
        </div>
      </div>
    </div>
  );
}

function ReceivedTask({
  task,
  environmentId,
}: {
  readonly task: T4BotReceivedTask;
  readonly environmentId: EnvironmentId;
}) {
  const navigate = useNavigate();
  const target = { environmentId, threadId: task.taskThreadId };
  const sender = useAtomValue(threadBotAtom(receivedTaskSenderKey(task, environmentId)));
  const { title, label } = receivedTaskState(
    task,
    environmentId,
    useThreadShell(target),
    useMessages(),
    sender?.name ?? task.senderTitle,
  );
  const time = botTime(task.createdAt, useLocale());
  return (
    <button
      type="button"
      className="flex w-full cursor-pointer items-center gap-2.5 px-3 py-2 text-left hover:bg-muted/50"
      onClick={() =>
        void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(target) })
      }
    >
      {sender ? (
        <BotAvatarBadge
          name={sender.name}
          environmentId={task.senderEnvironmentId ?? environmentId}
          avatar={sender.avatar}
          avatarText={sender.avatarText}
          avatarColor={sender.avatarColor}
          seed={sender.threadId}
          size="sm"
        />
      ) : (
        <ArrowDownLeftIcon className="size-4 shrink-0 text-muted-foreground" />
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          <span className="min-w-0 truncate font-medium text-foreground">{title}</span>
          <span className="ml-auto flex gap-2">
            {label}
            <time dateTime={task.createdAt}>{time}</time>
          </span>
        </span>
        <span className="line-clamp-2 text-sm wrap-anywhere">{task.preview}</span>
      </span>
      <ArrowUpRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
    </button>
  );
}
