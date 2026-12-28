import { appAtomRegistry } from "../../../state/atom-registry";
import { pendingBotDutyAtom } from "../../../state/proactiveBots";
import { LatestDecision } from "./BotOperations";
import { botDeadline } from "@t3tools/client-runtime/t4/proactive-bots";
import type { T4Bot } from "@t3tools/contracts/t4/bot";
import { MobileBotAvatar } from "../../bots/MobileBotAvatar";
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  botSummarySpans,
  formatBotInboxLevelLabel,
  botStatusLabel,
  botTaskStatusLabel,
  type ScopedBotInboxCard,
  type UnifiedBotDispatchedTask,
} from "@t3tools/client-runtime/t4/proactive-bots";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { RelativeTime } from "../../../components/RelativeTime";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput as TextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { cn } from "../../../lib/cn";
import {
  proactiveBotsEnvironment,
  toggleMobileRevealQuietBotTurns,
  useIsBotQuietTurnsRevealed,
  useThreadBot,
  useBotDutyStatus,
  useThreadBotDispatchedTasks,
  useThreadBotOpenInbox,
  useThreadBotQuietChecks,
} from "../../../state/proactiveBots";
import { botFollowUpDraft } from "@t3tools/client-runtime/t4/proactive-bots";
import { getComposerDraftSnapshot, setComposerDraftText } from "../../../state/use-composer-drafts";
import { useAtomCommand } from "../../../state/use-atom-command";
import { useOpenLinkedThread } from "../useOpenLinkedThread";

export function MobileBotHeader(props: {
  readonly thread: EnvironmentThreadShell;
  readonly bot: T4Bot;
  readonly host: string | null | undefined;
  readonly connectionStatus: string | null;
  readonly onPress: () => void;
}) {
  const { bot, thread } = props;
  const gt = useGT();
  const m = useMessages();
  const inbox = useThreadBotOpenInbox(thread.environmentId, thread.id);
  const urgentCount = inbox.filter((item) => item.level !== "digest").length;
  const status = useBotDutyStatus(thread.environmentId, bot, urgentCount);
  const detail = [
    bot.slug ? `@${bot.slug}` : null,
    props.host,
    props.connectionStatus ?? botStatusLabel(status, m, urgentCount),
  ]
    .filter(Boolean)
    .join(" / ");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${bot.name}, ${detail}, ${gt`Bot Settings`}`}
      onPress={props.onPress}
      className="max-w-full flex-row items-center gap-2 active:opacity-60"
    >
      <MobileBotAvatar
        name={bot.name}
        avatar={bot.avatar}
        avatarText={bot.avatarText}
        avatarColor={bot.avatarColor}
        seed={thread.id}
        size="xs"
        statusTone={status}
      />
      <View className="min-w-0 shrink">
        <Text numberOfLines={1} className="font-t3-semibold text-sm text-foreground">
          {bot.name}
        </Text>
        <Text numberOfLines={1} ellipsizeMode="head" className="text-2xs text-foreground-muted">
          {detail}
        </Text>
      </View>
    </Pressable>
  );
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
  const bot = useThreadBot(card.environmentId, item.botThreadId);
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

  const schedule = useAtomCommand(proactiveBotsEnvironment.schedule);
  const [later, setLater] = useState(false);
  const snooze = async (delay: "hour" | "morning") => {
    setBusyOptionId("__snooze__");
    await schedule({
      environmentId: card.environmentId,
      input: { kind: "snooze", inboxId: item.id, until: botDeadline(delay) },
    });
    setBusyOptionId(null);
  };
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
          <MobileBotAvatar
            name={card.botName}
            seed={item.botThreadId}
            avatar={bot?.avatar}
            avatarText={bot?.avatarText}
            avatarColor={bot?.avatarColor}
            size="sm"
          />
          <Text className="text-xs font-t3-bold text-foreground" numberOfLines={1}>
            {formatBotInboxLevelLabel(item.level, m)}
          </Text>
          {props.onOpenThread ? (
            <Pressable
              accessibilityRole="button"
              className="min-w-0 flex-1 active:opacity-70"
              onPress={() => props.onOpenThread?.(card.environmentId, item.botThreadId)}
            >
              <Text className="text-xs text-foreground-secondary" numberOfLines={1}>
                {props.showEnvironmentLabel
                  ? `/ ${card.environmentLabel} / ${card.botName}`
                  : `/ ${card.botName}`}
              </Text>
            </Pressable>
          ) : (
            <Text className="min-w-0 flex-1 text-xs text-foreground-secondary" numberOfLines={1}>
              {props.showEnvironmentLabel
                ? `/ ${card.environmentLabel} / ${card.botName}`
                : `/ ${card.botName}`}
            </Text>
          )}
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
              label={
                item.resumeThreadId && item.resumeThreadId !== item.botThreadId
                  ? gt`Open task`
                  : gt`Open Bot`
              }
              size="compact"
              tone="text"
              onPress={() =>
                props.onOpenThread?.(card.environmentId, item.resumeThreadId ?? item.botThreadId)
              }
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
        onPress={() =>
          props.onOpenThread?.(card.environmentId, item.resumeThreadId ?? item.botThreadId)
        }
      >
        <Text className="text-sm font-t3-bold text-foreground">{item.title}</Text>
        <Text className="text-xs text-foreground-secondary" numberOfLines={4}>
          {botSummarySpans(item.summaryMd).map(({ text, marks, start }) =>
            marks.length === 0 ? (
              text
            ) : (
              <Text
                key={start}
                className={cn(
                  marks.includes("bold") && "font-t3-semibold text-foreground",
                  marks.includes("code") && "font-t3-mono",
                  marks.includes("strike") && "line-through",
                  marks.includes("italic") && "italic",
                )}
              >
                {text}
              </Text>
            ),
          )}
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
            {bot?.pausedUntil !== undefined && item.level !== "digest" ? (
              <>
                <Button
                  size="compact"
                  tone="text"
                  disabled={busyOptionId !== null}
                  label={later ? gt`Cancel` : gt`Later`}
                  onPress={() => setLater(!later)}
                />
                {later ? (
                  <>
                    <Button
                      size="compact"
                      tone="secondary"
                      disabled={busyOptionId !== null}
                      label={gt`1 hour`}
                      onPress={() => void snooze("hour")}
                    />
                    <Button
                      size="compact"
                      tone="secondary"
                      disabled={busyOptionId !== null}
                      label={gt`Tomorrow at 9 AM`}
                      onPress={() => void snooze("morning")}
                    />
                  </>
                ) : null}
              </>
            ) : null}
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
  const gt = useGT();
  const bot = useThreadBot(thread.environmentId, thread.id);
  const items = useThreadBotOpenInbox(thread.environmentId, thread.id);
  const openLinkedThread = useOpenLinkedThread();
  const [showAll, setShowAll] = useState(false);
  const actionable = items.filter((item) => item.level !== "digest");
  if (actionable.length === 0)
    return bot ? (
      <LatestDecision
        environmentId={thread.environmentId}
        threadId={thread.id}
        onOpen={() =>
          appAtomRegistry.set(pendingBotDutyAtom, {
            threadKey: scopedThreadKey({
              environmentId: thread.environmentId,
              threadId: thread.id,
            }),
            tab: "tasks",
          })
        }
      />
    ) : null;

  return (
    <View className="mx-3 mb-2 gap-2">
      {(showAll ? actionable : actionable.slice(0, 2)).map((item) => (
        <MobileBotInboxDecisionCard
          key={item.id}
          card={{
            environmentId: thread.environmentId,
            environmentLabel: "",
            botName: bot?.name ?? "Bot",
            item,
          }}
          {...(item.resumeThreadId && item.resumeThreadId !== thread.id
            ? {
                onOpenThread: (environmentId: EnvironmentId, threadId: ThreadId) =>
                  openLinkedThread({ environmentId, threadId }),
              }
            : {})}
        />
      ))}
      {actionable.length > 2 ? (
        <Button
          label={showAll ? gt`Show fewer` : gt`Show all (${{ count: actionable.length }})`}
          size="compact"
          tone="text"
          onPress={() => setShowAll((current) => !current)}
        />
      ) : null}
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

export function MobileBotHistory({
  thread,
  section,
  onClose,
}: {
  readonly thread: { environmentId: EnvironmentId; id: ThreadId };
  readonly section: "quiet" | "tasks";
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const quietChecks = useThreadBotQuietChecks(thread.environmentId, thread.id);
  const digests = useThreadBotOpenInbox(thread.environmentId, thread.id).filter(
    (item) => item.level === "digest",
  );
  const canRespond = useAtomValue(
    proactiveBotsEnvironment.respondInbox.permissionAtom(thread.environmentId),
  );
  const respond = useAtomCommand(proactiveBotsEnvironment.respondInbox);
  const dispatchedTasks = useThreadBotDispatchedTasks(thread.environmentId, thread.id);
  const openLinkedThread = useOpenLinkedThread();
  const threadKey = scopedThreadKey({
    environmentId: thread.environmentId,
    threadId: thread.id,
  });
  const revealQuiet = useIsBotQuietTurnsRevealed(threadKey);

  if (section === "quiet")
    return !quietChecks.length && !digests.length ? null : (
      <View className="gap-2">
        {digests.map((item) => (
          <View key={item.id} className="flex-row items-center gap-2">
            <Text className="min-w-0 flex-1 text-sm text-foreground">{item.title}</Text>
            {canRespond ? (
              <Button
                size="compact"
                tone="text"
                label={gt`Dismiss`}
                onPress={() =>
                  void respond({
                    environmentId: thread.environmentId,
                    input: { inboxId: item.id, wakeBot: false },
                  })
                }
              />
            ) : null}
          </View>
        ))}
        {quietChecks.length > 0 ? (
          <View className="flex-row items-center justify-between gap-2">
            <Text className="font-t3-semibold text-sm text-foreground">{gt`Silent checks`}</Text>
            <Button
              label={revealQuiet ? gt`Fold in chat` : gt`Show raw turns`}
              size="compact"
              tone="secondary"
              onPress={() => toggleMobileRevealQuietBotTurns(threadKey)}
            />
          </View>
        ) : null}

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
      </View>
    );
  if (!dispatchedTasks.length)
    return (
      <Text className="py-6 text-center text-sm text-foreground-muted">{gt`No dispatched tasks`}</Text>
    );
  return (
    <View className="gap-2">
      {dispatchedTasks.map((task) => (
        <View key={task.key} className="gap-1">
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              onClose();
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
                    {botTaskStatusLabel(task.status, m)} /{" "}
                    <RelativeTime timestamp={task.updatedAt} />
                  </Text>
                </View>
              </View>
            </View>
          </Pressable>
          <View className="flex-row justify-end">
            <Button
              size="compact"
              tone="text"
              label={task.status === "failed" ? gt`Draft retry` : gt`Follow up`}
              onPress={() => {
                const target = {
                  environmentId: task.targetEnvironmentId,
                  threadId: task.targetThreadId,
                };
                const key = scopedThreadKey(target);
                setComposerDraftText(
                  key,
                  botFollowUpDraft(task, getComposerDraftSnapshot(key).text, m),
                );
                onClose();
                openLinkedThread(target);
              }}
            />
          </View>
        </View>
      ))}
    </View>
  );
}
