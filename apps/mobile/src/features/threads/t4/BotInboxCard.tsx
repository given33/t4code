import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  formatBotAutonomyLabel,
  formatBotInboxLevelLabel,
  type AggregatedProactiveBotsSummary,
  type ScopedBotHeartbeatSummary,
  type ScopedBotInboxCard,
  type UnifiedBotDispatchedTask,
} from "@t3tools/client-runtime/t4/proactive-bots";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { T4BotInboxLevel } from "@t3tools/contracts/t4/bot";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { RelativeTime } from "../../../components/RelativeTime";
import { SymbolView, type AppSymbolName } from "../../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { Sheet } from "../../../components/ui/Sheet";
import { SheetScrollView } from "../../../components/ui/SheetScrollView";
import { cn } from "../../../lib/cn";
import {
  proactiveBotsEnvironment,
  toggleMobileRevealQuietBotTurns,
  useIsBotQuietTurnsRevealed,
  useThreadBot,
  useThreadBotDispatchedTasks,
  useThreadBotOpenInbox,
  useThreadBotQuietChecks,
} from "../../../state/proactiveBots";
import { useAtomCommand } from "../../../state/use-atom-command";
import { useOpenLinkedThread } from "../useOpenLinkedThread";

function levelSymbol(level: T4BotInboxLevel): AppSymbolName {
  switch (level) {
    case "critical":
      return "exclamationmark.triangle";
    case "decision":
      return "bolt.fill";
    case "question":
      return "questionmark.bubble";
    case "digest":
      return "doc.text";
  }
}

function levelTintClass(level: T4BotInboxLevel): string {
  switch (level) {
    case "critical":
      return "accent-danger";
    case "decision":
      return "accent-adaptive-amber-700-300";
    case "question":
    case "digest":
      return "accent-icon-muted";
  }
}

export function MobileBotInboxDecisionCard(props: {
  readonly card: ScopedBotInboxCard;
  readonly showEnvironmentLabel?: boolean;
  readonly onOpenThread?: (environmentId: EnvironmentId, threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { card } = props;
  const { item } = card;
  const canRespond = useAtomValue(
    proactiveBotsEnvironment.respondInbox.permissionAtom(card.environmentId),
  );
  const respond = useAtomCommand(proactiveBotsEnvironment.respondInbox, { reportFailure: false });
  const ackDelivery = useAtomCommand(proactiveBotsEnvironment.ackInboxDelivery, {
    reportFailure: false,
  });
  const [note, setNote] = useState("");
  const [showNote, setShowNote] = useState(false);
  const [busyOptionId, setBusyOptionId] = useState<string | null>(null);

  const submitAnswer = async (selectedOptionId: string | null, acknowledgeDrift = false) => {
    setBusyOptionId(selectedOptionId ?? "__ack__");
    const trimmedNote = note.trim();
    const result = await respond({
      environmentId: card.environmentId,
      input: {
        inboxId: item.id,
        selectedOptionId,
        ...(trimmedNote.length > 0 ? { answerNote: trimmedNote } : {}),
        ...(acknowledgeDrift ? { acknowledgeDrift: true } : {}),
      },
    });
    setBusyOptionId(null);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const failure = squashAtomCommandFailure(result);
      Dialog.alert(
        gt`Could not submit Bot decision`,
        failure instanceof Error ? failure.message : gt`Try again.`,
      );
      return;
    }
    if (result.value.requiresDriftConfirmation) {
      const currentFp = result.value.currentSnapshotFingerprint ?? "updated";
      void Dialog.confirm({
        title: gt`Snapshot drifted before approval`,
        message: gt`State changed since this card was created (now ${{ currentFp }}). Approve anyway?`,
        confirmText: gt`Confirm despite drift`,
        onConfirm: () => {
          void submitAnswer(selectedOptionId, true);
        },
      });
    }
  };

  const confirmPushReceipt = async () => {
    setBusyOptionId("__receipt__");
    await ackDelivery({
      environmentId: card.environmentId,
      input: { inboxIds: [item.id] },
    });
    setBusyOptionId(null);
  };

  return (
    <View
      className={cn(
        "gap-2.5 rounded-2xl border bg-card p-3.5",
        item.level === "critical" ? "border-danger" : "border-border-subtle",
      )}
    >
      <View className="flex-row items-center justify-between gap-2">
        <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
          <SymbolView
            name={levelSymbol(item.level)}
            size={14}
            tintColorClassName={levelTintClass(item.level)}
            type="monochrome"
          />
          <Text className="text-xs font-t3-bold text-foreground" numberOfLines={1}>
            {formatBotInboxLevelLabel(item.level, m)}
          </Text>
          <Text className="min-w-0 flex-1 text-xs text-foreground-secondary" numberOfLines={1}>
            {props.showEnvironmentLabel
              ? `/ ${card.environmentLabel} / ${card.botName}`
              : `/ ${card.botName}`}
          </Text>
        </View>

        <View className="flex-row items-center gap-1">
          {item.deliveryStatus === "failed_retrying" && canRespond ? (
            <Button
              label={gt`Ack alert`}
              size="compact"
              tone="text"
              disabled={busyOptionId !== null}
              onPress={() => void confirmPushReceipt()}
            />
          ) : null}
          {props.onOpenThread ? (
            <Button
              label={gt`Open Bot`}
              size="compact"
              tone="text"
              onPress={() => props.onOpenThread?.(card.environmentId, item.botThreadId)}
            />
          ) : null}
        </View>
      </View>

      {item.untrustedOrigin || item.snapshotFingerprint ? (
        <View className="flex-row flex-wrap items-center gap-2">
          {item.untrustedOrigin ? (
            <Text className="text-2xs font-t3-medium text-foreground-secondary">
              {gt`External trigger`}
            </Text>
          ) : null}
          {item.snapshotFingerprint ? (
            <Text className="text-2xs text-foreground-muted" numberOfLines={1}>
              {item.snapshotFingerprint}
            </Text>
          ) : null}
        </View>
      ) : null}

      <Pressable
        disabled={!props.onOpenThread}
        className="gap-1 active:opacity-70"
        onPress={() => props.onOpenThread?.(card.environmentId, item.botThreadId)}
      >
        <Text className="text-sm font-t3-bold text-foreground">{item.title}</Text>
        <Text className="text-xs text-foreground-secondary" numberOfLines={4}>
          {item.summaryMd}
        </Text>
      </Pressable>

      {canRespond ? (
        <View className="gap-2">
          {showNote ? (
            <TextInput
              value={note}
              onChangeText={setNote}
              placeholder={gt`Optional note for the Bot...`}
              className="rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
            />
          ) : null}
          <View className="flex-row flex-wrap items-center gap-2">
            {item.options.map((opt, idx) => (
              <Button
                key={opt.id}
                label={opt.label}
                size="compact"
                tone={opt.destructive ? "danger" : idx === 0 ? "primary" : "secondary"}
                loading={busyOptionId === opt.id}
                disabled={busyOptionId !== null}
                onPress={() => void submitAnswer(opt.id)}
              />
            ))}
            {item.options.length === 0 ? (
              <Button
                label={showNote && note.trim().length > 0 ? gt`Send` : gt`Dismiss`}
                size="compact"
                tone="secondary"
                loading={busyOptionId === "__ack__"}
                disabled={busyOptionId !== null}
                onPress={() => void submitAnswer(null)}
              />
            ) : null}
            <Button
              label={showNote ? gt`Hide note` : gt`Add note`}
              size="compact"
              tone="text"
              disabled={busyOptionId !== null}
              onPress={() => setShowNote((current) => !current)}
            />
          </View>
        </View>
      ) : null}
    </View>
  );
}

export function BotInboxThreadCard({ thread }: { readonly thread: EnvironmentThreadShell }) {
  const bot = useThreadBot(thread.environmentId, thread.id);
  const items = useThreadBotOpenInbox(thread.environmentId, thread.id);
  const actionable = items.filter((item) => item.level !== "digest");
  if (actionable.length === 0) return null;

  return (
    <View className="mx-3 mb-2 gap-2">
      {actionable.slice(0, 2).map((item) => (
        <MobileBotInboxDecisionCard
          key={item.id}
          card={{
            environmentId: thread.environmentId,
            environmentLabel: "",
            botName: bot?.name ?? "Bot",
            item,
          }}
        />
      ))}
    </View>
  );
}

function mobileTaskDotClass(status: UnifiedBotDispatchedTask["status"]): string {
  switch (status) {
    case "blocked":
      return "bg-warning";
    case "working":
      return "bg-primary";
    case "failed":
      return "bg-danger";
    case "completed":
      return "bg-success";
    case "cancelled":
      return "bg-foreground-muted";
  }
}

export function MobileBotQuietFoldDivider(props: {
  readonly count: number;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onToggle}
      className="my-2 flex-row items-center gap-2.5 px-2 active:opacity-75"
    >
      <View className="h-px flex-1 bg-border-subtle" />
      <View className="flex-row items-center gap-1.5 rounded-full border border-border-subtle bg-card px-2.5 py-1">
        <SymbolView
          name="checkmark.circle"
          size={12}
          tintColorClassName="accent-success"
          type="monochrome"
        />
        <Text className="text-2xs font-t3-medium text-foreground-muted">
          {props.expanded
            ? gt`Showing ${{ count: props.count }} silent checks`
            : gt`${{ count: props.count }} silent checks folded`}
        </Text>
        <Text className="text-2xs font-t3-semibold text-foreground">
          {props.expanded ? gt`Fold` : gt`Expand`}
        </Text>
      </View>
      <View className="h-px flex-1 bg-border-subtle" />
    </Pressable>
  );
}

export function MobileBotDutyHudBar({ thread }: { readonly thread: EnvironmentThreadShell }) {
  const gt = useGT();
  const bot = useThreadBot(thread.environmentId, thread.id);
  const quietChecks = useThreadBotQuietChecks(thread.environmentId, thread.id);
  const dispatchedTasks = useThreadBotDispatchedTasks(thread.environmentId, thread.id);
  const openLinkedThread = useOpenLinkedThread();
  const [openSheet, setOpenSheet] = useState<"quiet" | "tasks" | null>(null);
  const threadKey = scopedThreadKey({
    environmentId: thread.environmentId,
    threadId: thread.id,
  });
  const revealQuiet = useIsBotQuietTurnsRevealed(threadKey);

  if (!bot || (quietChecks.length === 0 && dispatchedTasks.length === 0)) {
    return null;
  }

  const activeTaskCount = dispatchedTasks.filter(
    (task) => task.status === "working" || task.status === "blocked",
  ).length;
  const latestQuiet = quietChecks[0] ?? null;

  return (
    <>
      <View className="mx-3 mb-2 flex-row flex-wrap items-center justify-between gap-2 rounded-2xl border border-border-subtle bg-card/75 px-3 py-2">
        {latestQuiet ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => setOpenSheet("quiet")}
            className="min-w-0 flex-1 flex-row items-center gap-1.5 active:opacity-75"
          >
            <SymbolView
              name="checkmark.circle"
              size={14}
              tintColorClassName="accent-success"
              type="monochrome"
            />
            <Text className="shrink-0 font-t3-semibold text-xs text-foreground">
              {gt`${{ count: quietChecks.length }} silent checks`}
            </Text>
            <Text numberOfLines={1} className="min-w-0 flex-1 text-xs text-foreground-muted">
              {`/ ${latestQuiet.summary}`}
            </Text>
          </Pressable>
        ) : (
          <View className="flex-1" />
        )}

        {dispatchedTasks.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => setOpenSheet("tasks")}
            className={cn(
              "shrink-0 flex-row items-center gap-1 rounded-full border px-2.5 py-1 active:opacity-75",
              activeTaskCount > 0
                ? "border-primary/35 bg-primary/12"
                : "border-border-subtle bg-subtle",
            )}
          >
            <SymbolView
              name="arrow.triangle.branch"
              size={12}
              tintColorClassName={
                activeTaskCount > 0 ? "accent-prominent-action" : "accent-icon-muted"
              }
              type="monochrome"
            />
            <Text
              className={cn(
                "font-t3-semibold text-2xs",
                activeTaskCount > 0 ? "text-primary" : "text-foreground",
              )}
            >
              {activeTaskCount > 0
                ? gt`${{ active: activeTaskCount }}/${{ total: dispatchedTasks.length }} tasks`
                : gt`${{ count: dispatchedTasks.length }} tasks`}
            </Text>
          </Pressable>
        ) : null}
      </View>

      {openSheet === "quiet" ? (
        <Sheet title={gt`Silent Check Footprints`} onClose={() => setOpenSheet(null)}>
          <SheetScrollView className="flex-1" contentContainerClassName="gap-3 px-4 pt-3 pb-8">
            <View className="flex-row items-center justify-end gap-2">
              <Button
                label={revealQuiet ? gt`Fold in chat` : gt`Show raw turns`}
                size="compact"
                tone="secondary"
                onPress={() => toggleMobileRevealQuietBotTurns(threadKey)}
              />
            </View>

            <View className="gap-2">
              {quietChecks.map((check) => (
                <View
                  key={check.id}
                  className="gap-1 rounded-xl border border-border-subtle bg-card px-3 py-2.5"
                >
                  <View className="flex-row items-center justify-between gap-2">
                    <Text className="font-t3-mono text-2xs text-foreground-muted">
                      {check.sentinelKey ?? "sentinel"}
                    </Text>
                    <Text className="text-2xs text-foreground-muted">
                      <RelativeTime timestamp={check.createdAt} />
                    </Text>
                  </View>
                  <Text className="text-xs text-foreground">{check.summary}</Text>
                </View>
              ))}
            </View>
          </SheetScrollView>
        </Sheet>
      ) : null}

      {openSheet === "tasks" ? (
        <Sheet title={gt`Dispatched Tasks`} onClose={() => setOpenSheet(null)}>
          <SheetScrollView className="flex-1" contentContainerClassName="gap-3 px-4 pt-3 pb-8">
            <Text className="text-xs text-foreground-muted">
              <T>Child and peer work sessions dispatched by this specialist</T>
            </Text>

            <View className="gap-2">
              {dispatchedTasks.map((task) => (
                <Pressable
                  key={task.key}
                  accessibilityRole="button"
                  onPress={() => {
                    setOpenSheet(null);
                    openLinkedThread({
                      environmentId: task.targetEnvironmentId,
                      threadId: task.targetThreadId,
                    });
                  }}
                  className="flex-row items-center justify-between gap-3 rounded-xl border border-border-subtle bg-card px-3.5 py-3 active:opacity-80"
                >
                  <View className="min-w-0 flex-1 flex-row items-start gap-2.5">
                    <View
                      className={cn(
                        "mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full",
                        mobileTaskDotClass(task.status),
                      )}
                    />
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text numberOfLines={1} className="font-t3-semibold text-xs text-foreground">
                        {task.title}
                      </Text>
                      <View className="flex-row flex-wrap items-center gap-1">
                        {task.targetEnvironmentId !== thread.environmentId ? (
                          <Text className="font-t3-medium text-2xs text-foreground-secondary">
                            {`${task.targetEnvironmentLabel} /`}
                          </Text>
                        ) : null}
                        <Text className="text-2xs text-foreground-muted">
                          {task.kind === "remote_delegate"
                            ? gt`Cross-machine delegate`
                            : task.kind === "peer_dispatch"
                              ? gt`Peer task (round ${{ round: task.round ?? 1 }})`
                              : gt`Subagent`}
                        </Text>
                        <Text className="text-2xs text-foreground-muted">/</Text>
                        <Text className="text-2xs text-foreground-muted">
                          <RelativeTime timestamp={task.updatedAt} />
                        </Text>
                      </View>
                    </View>
                  </View>
                </Pressable>
              ))}
            </View>
          </SheetScrollView>
        </Sheet>
      ) : null}
    </>
  );
}

function MobileHeartbeatPill(props: {
  readonly summary: ScopedBotHeartbeatSummary;
  readonly showEnvironmentLabel: boolean;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
}) {
  const m = useMessages();
  const { summary } = props;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => props.onOpenThread(summary.environmentId, summary.bot.threadId)}
      className={cn(
        "flex-row items-center gap-1.5 rounded-full border px-3 py-1.5 active:opacity-70",
        summary.failingSentinelCount > 0 ? "border-danger bg-card" : "border-border-subtle bg-card",
      )}
    >
      <SymbolView
        name="robot"
        size={13}
        tintColorClassName={
          summary.failingSentinelCount > 0 ? "accent-danger" : "accent-prominent-action"
        }
        type="monochrome"
      />
      <Text className="max-w-44 text-xs font-t3-medium text-foreground" numberOfLines={1}>
        {props.showEnvironmentLabel
          ? `${summary.environmentLabel} / ${summary.bot.name}`
          : summary.bot.name}
      </Text>
      <Text className="text-2xs text-foreground-muted">
        {`${formatBotAutonomyLabel(summary.bot.autonomyLevel, m)} / ${summary.bot.wakesLastHour}/${summary.bot.maxWakesPerHour}/h`}
      </Text>
    </Pressable>
  );
}

export function HomeProactiveBotsSection(props: {
  readonly summary: AggregatedProactiveBotsSummary;
  readonly showEnvironmentLabel: boolean;
  readonly onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const [collapsed, setCollapsed] = useState(false);
  const { summary } = props;

  if (
    summary.actionableInbox.length === 0 &&
    summary.botHeartbeats.length === 0 &&
    summary.openDigests.length === 0
  ) {
    return null;
  }

  return (
    <View className="mx-3 mt-1 mb-2.5 gap-2 rounded-2xl border border-border-subtle bg-card/60 p-3">
      <View className="flex-row items-center justify-between gap-2">
        <View className="min-w-0 flex-1 flex-row flex-wrap items-center gap-1.5">
          <SymbolView
            name="robot"
            size={15}
            tintColorClassName="accent-prominent-action"
            type="monochrome"
          />
          <Text className="text-xs font-t3-bold text-foreground">{gt`Proactive Bots`}</Text>
          {summary.actionableInbox.length > 0 ? (
            <Text className="text-xs font-t3-medium text-foreground-secondary">
              {gt`/ ${{ count: summary.actionableInbox.length }} waiting`}
            </Text>
          ) : null}
          {summary.undeliveredAlertCount > 0 ? (
            <Text className="text-xs font-t3-bold text-danger">
              {gt`/ ${{ count: summary.undeliveredAlertCount }} alert retrying`}
            </Text>
          ) : null}
        </View>
        <Button
          label={collapsed ? gt`Show` : gt`Collapse`}
          size="compact"
          tone="text"
          onPress={() => setCollapsed((current) => !current)}
        />
      </View>

      {!collapsed && summary.botHeartbeats.length > 0 ? (
        <View className="flex-row flex-wrap items-center gap-1.5">
          {summary.botHeartbeats.map((hb) => (
            <MobileHeartbeatPill
              key={`${hb.environmentId}:${hb.bot.threadId}`}
              summary={hb}
              showEnvironmentLabel={props.showEnvironmentLabel}
              onOpenThread={props.onOpenThread}
            />
          ))}
        </View>
      ) : null}

      {!collapsed && summary.actionableInbox.length > 0 ? (
        <View className="gap-2">
          {summary.actionableInbox.slice(0, 3).map((card) => (
            <MobileBotInboxDecisionCard
              key={`${card.environmentId}:${card.item.id}`}
              card={card}
              showEnvironmentLabel={props.showEnvironmentLabel}
              onOpenThread={props.onOpenThread}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}
