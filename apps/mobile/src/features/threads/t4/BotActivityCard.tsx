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
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useState } from "react";
import { useThreadShell } from "../../../state/entities";
import { threadBotAtom, useThreadBot } from "../../../state/proactiveBots";
import { useTurnItemDetail } from "../../../state/queries";
import { useAtomCommand } from "../../../state/use-atom-command";
import { threadEnvironment } from "../../../state/threads";
import { useEnvironmentScope } from "../../../state/session";
import { View, Pressable } from "react-native";
import { MobileBotAvatar } from "../../bots/MobileBotAvatar";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { useOpenLinkedThread } from "../useOpenLinkedThread";
export function BotActivityCards(props: {
  readonly rows: readonly BotActivityRow[] | undefined;
  readonly environmentId: EnvironmentId;
}) {
  return props.rows?.map((row) =>
    "received" in row ? (
      <BotReceivedTasks
        key={row.received[0]!.messageId}
        tasks={row.received}
        environmentId={props.environmentId}
      />
    ) : (
      <BotActivityCard key={row.item.id} row={row} environmentId={props.environmentId} />
    ),
  );
}

function BotActivityCard(props: {
  readonly row: OrchestrationV2ProjectedTurnItem;
  readonly environmentId: EnvironmentId;
}) {
  const { row, environmentId } = props;
  const fetches = row.item.type === "dynamic_tool" && row.item.outputOmitted === true;
  const detail = useTurnItemDetail(fetches ? { environmentId, row } : null);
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
  const open = useOpenLinkedThread();
  return (
    <View className="my-2 flex-row items-center gap-2 rounded-2xl border border-border-subtle bg-card px-3 py-2.5">
      <Pressable
        accessibilityRole="link"
        className="min-w-0 flex-1 flex-row items-center gap-2.5 active:opacity-60"
        onPress={() => open(target)}
      >
        <MobileBotAvatar
          name={result.botName}
          seed={result.botThreadId}
          environmentId={result.environmentId}
          avatar={bot?.avatar}
          avatarText={bot?.avatarText}
          avatarColor={bot?.avatarColor}
          size="row"
        />
        <View className="min-w-0 flex-1 gap-0.5">
          <Text numberOfLines={1} className="font-t3-semibold text-sm text-foreground">
            {result.botName} / {title}
          </Text>
          <Text numberOfLines={1} className="text-xs text-foreground-muted">
            {result.environmentLabel} / {label}
          </Text>
          {detail ? (
            <Text numberOfLines={3} className="text-sm text-foreground">
              {detail}
            </Text>
          ) : null}
        </View>
      </Pressable>
      {canStop && stop ? (
        <Button
          tone="secondary"
          size="compact"
          label={gt`Stop task`}
          disabled={busy}
          onPress={() => void stopTask()}
        />
      ) : null}
    </View>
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
    <View className="my-2 gap-1.5">
      {toggle ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          className="min-h-11 justify-center px-3 active:opacity-60"
          onPress={() => setExpanded(!expanded)}
        >
          <Text className="text-sm text-foreground-muted">{toggle}</Text>
        </Pressable>
      ) : null}
      {visible.map((task) => (
        <ReceivedTask key={task.messageId} task={task} environmentId={environmentId} />
      ))}
    </View>
  );
}

function ReceivedTask({
  task,
  environmentId,
}: {
  readonly task: T4BotReceivedTask;
  readonly environmentId: EnvironmentId;
}) {
  const open = useOpenLinkedThread();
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
    <Pressable
      accessibilityRole="link"
      className="flex-row items-center gap-2.5 rounded-2xl border border-border-subtle bg-card px-3 py-2.5 active:opacity-60"
      onPress={() => open(target)}
    >
      {sender ? (
        <MobileBotAvatar
          name={sender.name}
          seed={sender.threadId}
          environmentId={task.senderEnvironmentId ?? environmentId}
          avatar={sender.avatar}
          avatarText={sender.avatarText}
          avatarColor={sender.avatarColor}
          size="row"
        />
      ) : null}
      <View className="min-w-0 flex-1 gap-1">
        <Text numberOfLines={1} className="font-t3-semibold text-sm text-foreground">
          {title}
        </Text>
        <Text numberOfLines={2} className="text-sm text-foreground">
          {task.preview}
        </Text>
        <Text className="text-xs text-foreground-muted">
          {[label, time].filter(Boolean).join(" / ")}
        </Text>
      </View>
      <SymbolView
        name="arrow.up.right"
        size={14}
        tintColorClassName="accent-foreground-muted"
        type="monochrome"
      />
    </Pressable>
  );
}
