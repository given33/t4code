import { useAtomValue } from "@effect/atom-react";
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
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useThreadActiveWaits } from "../../../state/activeWaits";
import {
  proactiveBotsEnvironment,
  environmentProactiveBotsAtom,
  useThreadBotDispatchedTasks,
} from "../../../state/proactiveBots";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Button } from "../../../components/ui/Button";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { View, Pressable } from "react-native";
import { AppText as Text } from "../../../components/ui/AppText";
import { cn } from "../../../lib/cn";
import { useOpenLinkedThread } from "../useOpenLinkedThread";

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
    <View className="flex-row flex-wrap gap-1">
      <Button
        size="compact"
        tone="secondary"
        disabled={busy}
        onPress={() => void submit("hour")}
        label={gt`1 hour`}
      />
      <Button
        size="compact"
        tone="secondary"
        disabled={busy}
        onPress={() => void submit("morning")}
        label={gt`Tomorrow at 9 AM`}
      />
      <Button
        size="compact"
        tone="secondary"
        disabled={busy}
        onPress={() => {
          onDone();
          onPause();
        }}
        label={gt`Until I resume`}
      />
      <Button size="compact" tone="text" disabled={busy} onPress={onDone} label={gt`Cancel`} />
    </View>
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
    <View className="mt-1.5 items-start gap-1.5">
      <Button
        tone="secondary"
        size="compact"
        loading={busy}
        disabled={busy}
        onPress={() => void run()}
        label={gt`Run once`}
      />
      {answer ? (
        <View className="w-full gap-1 rounded-lg bg-subtle p-2">
          <Text
            className={
              answer.outcome === "failed" ? "text-xs text-destructive" : "text-xs text-foreground"
            }
          >
            {botTrialLabel(answer.outcome, m)}
          </Text>
          {answer.output ? (
            <Text selectable className="font-t3-mono text-2xs text-foreground-secondary">
              {answer.output}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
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
  const openLinkedThread = useOpenLinkedThread();
  const tasks = useThreadBotDispatchedTasks(environmentId, threadId);
  const waits = useThreadActiveWaits(environmentId, threadId);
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
    <Pressable
      accessibilityRole="button"
      onPress={() =>
        summary.singleTarget ? openLinkedThread(summary.singleTarget) : onOpenTasks()
      }
      className="mx-3 mb-1.5 flex-row items-center gap-2 rounded-xl border border-border-subtle bg-card px-3 py-2 active:opacity-75"
    >
      <View
        className={cn(
          "h-2 w-2 shrink-0 rounded-full",
          summary.statusTone === "working" ? "bg-primary" : "bg-warning",
        )}
      />
      <Text className="shrink-0 font-t3-medium text-xs text-foreground">{summary.statusLabel}</Text>
      <Text numberOfLines={1} className="min-w-0 flex-1 text-xs text-foreground-muted">
        {summary.detail}
      </Text>
      <SymbolView
        name="chevron.right"
        size={12}
        tintColorClassName="accent-foreground-muted"
        type="monochrome"
      />
    </Pressable>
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
    <View className="mx-3 mb-1 flex-row items-center gap-2 rounded-xl bg-subtle px-3">
      <Pressable
        accessibilityRole="button"
        onPress={onOpen}
        className="min-w-0 flex-1 gap-0.5 py-2 active:opacity-70"
      >
        <Text className="font-t3-medium text-xs text-foreground" numberOfLines={1}>
          {item.title}
        </Text>
        <Text className="text-xs text-foreground-muted" numberOfLines={1}>
          {detail}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`Dismiss`}
        onPress={() => setHidden(key)}
        hitSlop={8}
        className="size-8 items-center justify-center"
      >
        <Text className="text-lg text-foreground-muted">×</Text>
      </Pressable>
    </View>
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
    <View className="gap-2">
      <Text className="font-t3-semibold text-xs text-foreground-muted">{gt`Recent decisions`}</Text>
      {receipts.map((item) => (
        <View
          key={item.id}
          className="flex-row items-center gap-2 border-b border-border-subtle py-1"
        >
          <Pressable
            accessibilityRole="button"
            className="min-w-0 flex-1 gap-1 py-1.5 active:opacity-70"
            onPress={() => onOpen(item.resumeThreadId ?? threadId)}
          >
            <Text numberOfLines={2} className="font-t3-medium text-sm text-foreground">
              {item.title}
            </Text>
            <Text className="text-xs text-foreground-muted">{label(item)}</Text>
          </Pressable>
          {item.snoozedUntil && canEdit ? (
            <Button
              tone="text"
              size="compact"
              onPress={() => void restore(item)}
              label={gt`Show now`}
            />
          ) : null}
        </View>
      ))}
    </View>
  );
}
