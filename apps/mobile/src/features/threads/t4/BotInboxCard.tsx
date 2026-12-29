import { appAtomRegistry } from "../../../state/atom-registry";
import { pendingBotDutyAtom } from "../../../state/proactiveBots";
import { BotActiveWorkBar, LatestDecision } from "./BotOperations";
import { RadioIndicator } from "../../../components/ui/RadioIndicator";
import { Menu } from "../../../components/ui/Menu";
import * as Clipboard from "expo-clipboard";
import { notifyClipboardWriteStart } from "../../../lib/clipboardWriteObserver";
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
  botDeadline,
  botInboxPage,
  botInboxAnswer,
  botInboxCopyText,
  type BotInboxDraft,
  type BotInboxPager,
  botFollowUpDraft,
  botSummarySpans,
  formatBotInboxLevelLabel,
  botStatusLabel,
  botTaskStatusLabel,
  quietCheckSourceLabel,
  type BotDutyTab,
  type ScopedBotInboxCard,
  type UnifiedBotDispatchedTask,
} from "@t3tools/client-runtime/t4/proactive-bots";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react-native";
import { useState, type ComponentProps } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import Animated from "react-native-reanimated";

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
import { getComposerDraftSnapshot, setComposerDraftText } from "../../../state/use-composer-drafts";
import { useAtomCommand } from "../../../state/use-atom-command";
import { useOpenLinkedThread } from "../useOpenLinkedThread";

export function MobileBotHeader(props: {
  readonly thread: EnvironmentThreadShell;
  readonly bot: T4Bot;
  readonly host: string | null | undefined;
  readonly connectionStatus: string | null;
  readonly onPress: (initialTab?: BotDutyTab) => void;
}) {
  const { bot, thread } = props;
  const gt = useGT();
  const m = useMessages();
  const inbox = useThreadBotOpenInbox(thread.environmentId, thread.id);
  const tasks = useThreadBotDispatchedTasks(thread.environmentId, thread.id);
  const urgentCount = inbox.filter((item) => item.level !== "digest").length;
  const hasActiveTasks = tasks.some(
    (task) => task.status === "working" || task.status === "blocked",
  );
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
      onPress={() => props.onPress(urgentCount === 0 && hasActiveTasks ? "tasks" : undefined)}
      className="max-w-full flex-row items-center gap-2.5 active:opacity-60"
    >
      <MobileBotAvatar
        name={bot.name}
        environmentId={thread.environmentId}
        avatar={bot.avatar}
        avatarText={bot.avatarText}
        avatarColor={bot.avatarColor}
        seed={thread.id}
        size="sm"
        statusTone={status}
      />
      <View className="min-w-0 shrink gap-0.5">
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
  readonly pager?: BotInboxPager;
  readonly heightStyle?: ComponentProps<typeof Animated.View>["style"];
  readonly showEnvironmentLabel?: boolean;
  readonly onOpenThread?: (environmentId: EnvironmentId, threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { card, pager, onOpenThread } = props;
  const { item } = card;
  const bot = useThreadBot(card.environmentId, item.botThreadId);
  const canRespond = useAtomValue(
    proactiveBotsEnvironment.respondInbox.permissionAtom(card.environmentId),
  );
  const canAck = useAtomValue(
    proactiveBotsEnvironment.ackInboxDelivery.permissionAtom(card.environmentId),
  );
  const canSchedule = useAtomValue(
    proactiveBotsEnvironment.schedule.permissionAtom(card.environmentId),
  );
  const respond = useAtomCommand(proactiveBotsEnvironment.respondInbox, { reportFailure: false });
  const ackDelivery = useAtomCommand(proactiveBotsEnvironment.ackInboxDelivery);
  const schedule = useAtomCommand(proactiveBotsEnvironment.schedule);
  const [drafts, setDrafts] = useState<Record<string, BotInboxDraft>>({});
  const [collapsed, setCollapsed] = useState(false);
  const [detailsId, setDetailsId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const draft = drafts[item.id] ?? {};
  const answer = botInboxAnswer(item, draft);
  const selected = item.options.find((opt) => opt.id === draft.choice);
  const retrying = item.deliveryStatus === "failed_retrying";
  const showDetails = detailsId === item.id;
  const name = props.showEnvironmentLabel
    ? `${card.environmentLabel} / ${card.botName}`
    : card.botName;
  const openLabel =
    item.resumeThreadId && item.resumeThreadId !== item.botThreadId ? gt`Open task` : gt`Open Bot`;
  const edit = (patch: BotInboxDraft) => {
    pager?.select(item.id);
    setDrafts((all) => ({ ...all, [item.id]: { ...all[item.id], ...patch } }));
  };
  const snooze = async (delay: "hour" | "morning") => {
    setBusy(true);
    await schedule({
      environmentId: card.environmentId,
      input: { kind: "snooze", inboxId: item.id, until: botDeadline(delay) },
    });
    setBusy(false);
  };
  const submitAnswer = async (acknowledgeDrift = false) => {
    if (busy || !canRespond || !answer) return;
    setBusy(true);
    const result = await respond({
      environmentId: card.environmentId,
      input: { ...answer, ...(acknowledgeDrift ? { acknowledgeDrift: true } : {}) },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const failure = squashAtomCommandFailure(result);
      Dialog.alert(
        gt`Could not submit Bot decision`,
        failure instanceof Error ? failure.message : gt`Try again.`,
      );
      return;
    }
    if (result.value.requiresDriftConfirmation && !acknowledgeDrift) {
      void Dialog.confirm({
        title: gt`The task has changed. Confirm this choice anyway?`,
        message: [
          item.title,
          selected?.label,
          answer.answerNote,
          result.value.currentSnapshotFingerprint,
        ]
          .filter(Boolean)
          .join("\n\n"),
        confirmText: gt`Confirm`,
        destructive: !!selected?.destructive,
        onConfirm: () => void submitAnswer(true),
      });
    }
  };
  const confirmPushReceipt = async () => {
    setBusy(true);
    await ackDelivery({ environmentId: card.environmentId, input: { inboxIds: [item.id] } });
    setBusy(false);
  };
  const copyCard = async () => {
    notifyClipboardWriteStart();
    const copied = await Clipboard.setStringAsync(botInboxCopyText(item)).catch(() => false);
    if (!copied) Dialog.alert(gt`Copy failed`);
  };

  const scrollBody = Platform.OS === "ios" && !!pager;
  const content = (
    <View className="gap-2">
      {item.untrustedOrigin ? (
        <Text className="font-t3-medium text-2xs leading-4 text-warning-foreground">{gt`External trigger`}</Text>
      ) : null}
      <View className="gap-1">
        <Text className="font-t3-semibold text-base text-foreground">{item.title}</Text>
        <Text className="text-sm leading-5 text-foreground-secondary">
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
        {showDetails && item.snapshotFingerprint ? (
          <Text
            selectable
            className="rounded-lg bg-subtle p-2 font-t3-mono text-xs text-foreground-secondary"
          >
            {item.snapshotFingerprint}
          </Text>
        ) : null}
      </View>
      {item.options.map((opt) => (
        <Pressable
          key={opt.id}
          accessibilityRole="radio"
          accessibilityState={{
            checked: draft.choice === opt.id,
            disabled: busy || !canRespond,
          }}
          disabled={busy || !canRespond}
          className={cn(
            "flex-row items-center gap-2 rounded-xl border px-3 py-2.5 active:opacity-70",
            draft.choice !== opt.id
              ? "border-border"
              : opt.destructive
                ? "border-danger-border bg-danger"
                : "border-primary/50 bg-primary/10",
          )}
          onPress={() => edit({ choice: opt.id })}
        >
          <View className="min-w-0 flex-1 gap-0.5">
            <Text
              className={cn(
                "font-t3-medium text-sm",
                opt.destructive ? "text-danger-foreground" : "text-foreground",
              )}
            >
              {opt.label}
            </Text>
            {opt.description ? (
              <Text className="text-xs text-foreground-secondary">{opt.description}</Text>
            ) : null}
          </View>
          <View className="size-6 items-center justify-center">
            <RadioIndicator selected={draft.choice === opt.id} />
          </View>
        </Pressable>
      ))}
    </View>
  );
  return (
    <Animated.View
      style={scrollBody ? props.heightStyle : undefined}
      className={cn(
        "gap-2 overflow-hidden rounded-2xl border bg-card px-3 py-2",
        item.level === "critical" ? "border-danger-border" : "border-border-subtle",
      )}
    >
      <View className="flex-row items-center">
        <View className="min-w-0 flex-1 flex-row items-center gap-2 pe-1">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={collapsed ? item.title : name}
            disabled={!collapsed && !onOpenThread}
            hitSlop={{ top: 6, bottom: 6 }}
            className={cn(
              "min-w-0 shrink flex-row items-center gap-1.5 rounded-full py-1 active:opacity-70",
              !collapsed && "bg-foreground/8 ps-1 pe-2.5",
            )}
            onPress={() =>
              collapsed ? setCollapsed(false) : onOpenThread?.(card.environmentId, item.botThreadId)
            }
          >
            <MobileBotAvatar
              name={card.botName}
              seed={item.botThreadId}
              environmentId={card.environmentId}
              avatar={bot?.avatar}
              avatarText={bot?.avatarText}
              avatarColor={bot?.avatarColor}
              size="inline"
            />
            <Text
              className="min-w-0 shrink font-t3-medium text-2xs leading-4 text-foreground"
              numberOfLines={1}
            >
              {collapsed ? item.title : name}
            </Text>
          </Pressable>
          {!collapsed ? (
            <Text
              numberOfLines={1}
              className={cn(
                "max-w-1/2 font-t3-medium text-2xs leading-4",
                item.level === "critical"
                  ? "text-danger-foreground"
                  : item.level === "decision"
                    ? "text-warning-foreground"
                    : "text-foreground-secondary",
              )}
            >
              {formatBotInboxLevelLabel(item.level, m)}
            </Text>
          ) : null}
        </View>
        {pager && pager.count > 1 ? (
          <View className="flex-row items-center">
            <Pressable
              className="size-8 items-center justify-center active:opacity-60 disabled:opacity-30"
              disabled={busy || !pager.previous}
              accessibilityRole="button"
              accessibilityLabel={gt`Previous`}
              onPress={() => pager.previous && pager.select(pager.previous)}
            >
              <SymbolView
                name="chevron.left"
                size={16}
                tintColorClassName="accent-foreground-secondary"
              />
            </Pressable>
            <Text className="font-t3-medium text-2xs leading-4 tabular-nums text-foreground-secondary">
              {pager.position} / {pager.count}
            </Text>
            <Pressable
              className="size-8 items-center justify-center active:opacity-60 disabled:opacity-30"
              disabled={busy || !pager.next}
              accessibilityRole="button"
              accessibilityLabel={gt`Next`}
              onPress={() => pager.next && pager.select(pager.next)}
            >
              <SymbolView
                name="chevron.right"
                size={16}
                tintColorClassName="accent-foreground-secondary"
              />
            </Pressable>
          </View>
        ) : null}
        <Menu
          {...(retrying ? { title: gt`Push retrying` } : {})}
          actions={[
            ...(onOpenThread ? [{ id: "open", title: openLabel, image: "arrow.up.right" }] : []),
            { id: "copy", title: gt`Copy`, image: "doc.on.doc" },
            ...(item.snapshotFingerprint
              ? [
                  {
                    id: "details",
                    title: showDetails ? gt`Hide details` : gt`Show details`,
                    image: "info.circle",
                  },
                ]
              : []),
            ...(retrying && canAck && !busy
              ? [{ id: "ack", title: gt`Stop retrying this notification`, image: "bell.slash" }]
              : []),
          ]}
          onPressAction={({ nativeEvent }) => {
            if (nativeEvent.event === "open")
              onOpenThread?.(card.environmentId, item.resumeThreadId ?? item.botThreadId);
            if (nativeEvent.event === "copy") void copyCard();
            if (nativeEvent.event === "details") {
              setDetailsId(showDetails ? null : item.id);
              setCollapsed(false);
            }
            if (nativeEvent.event === "ack") void confirmPushReceipt();
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`More actions`}
            className="size-8 items-center justify-center active:opacity-60"
          >
            <SymbolView
              name="ellipsis"
              size={16}
              tintColorClassName="accent-foreground-secondary"
            />
          </Pressable>
        </Menu>
        {pager ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: !collapsed }}
            accessibilityLabel={collapsed ? gt`Expand` : gt`Collapse`}
            className="size-8 items-center justify-center active:opacity-60"
            onPress={() => setCollapsed(!collapsed)}
          >
            <SymbolView
              name={collapsed ? "chevron.up" : "chevron.down"}
              size={16}
              tintColorClassName="accent-foreground-secondary"
            />
          </Pressable>
        ) : null}
      </View>
      {!collapsed ? (
        <>
          {scrollBody ? (
            <ScrollView
              key={item.id}
              style={{ flexGrow: 0, flexShrink: 1 }}
              keyboardShouldPersistTaps="handled"
            >
              {content}
            </ScrollView>
          ) : (
            content
          )}
          {canRespond ? (
            <>
              {draft.showNote ? (
                <TextInput
                  key={item.id}
                  multiline
                  maxLength={1000}
                  editable={!busy}
                  value={draft.note ?? ""}
                  onChangeText={(note) => edit({ note })}
                  accessibilityLabel={gt`Optional note for the Bot`}
                  placeholder={gt`Optional note for the Bot...`}
                  className="min-h-10 max-h-20 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
                />
              ) : null}
              <View className="flex-row flex-wrap items-center gap-1 border-t border-border-subtle pt-2">
                <Button
                  size="compact"
                  tone="text"
                  disabled={busy}
                  label={draft.showNote ? gt`Hide note` : gt`Add note`}
                  onPress={() => edit({ showNote: !draft.showNote })}
                />
                {canSchedule && bot?.pausedUntil !== undefined && item.level !== "digest" ? (
                  <Button
                    size="compact"
                    tone="text"
                    disabled={busy}
                    label={gt`Later`}
                    onPress={() =>
                      void Dialog.choose(gt`Later`, [
                        { text: gt`1 hour`, onPress: () => void snooze("hour") },
                        { text: gt`Tomorrow at 9 AM`, onPress: () => void snooze("morning") },
                      ])
                    }
                  />
                ) : null}
                <View className="ml-auto">
                  <Button
                    size="compact"
                    tone={selected?.destructive ? "danger" : "primary"}
                    disabled={busy || !answer}
                    label={
                      item.options.length
                        ? gt`Confirm choice`
                        : answer?.answerNote
                          ? gt`Send`
                          : gt`Got it`
                    }
                    onPress={() => void submitAnswer()}
                  />
                </View>
              </View>
            </>
          ) : null}
        </>
      ) : null}
    </Animated.View>
  );
}

export function BotInboxThreadCard({
  thread,
  heightStyle,
}: {
  readonly thread: EnvironmentThreadShell;
  readonly heightStyle: ComponentProps<typeof Animated.View>["style"];
}) {
  const bot = useThreadBot(thread.environmentId, thread.id);
  const items = useThreadBotOpenInbox(thread.environmentId, thread.id);
  const openLinkedThread = useOpenLinkedThread();
  const [focus, select] = useState<string | null>(null);
  const page = botInboxPage(items, focus);
  const item = page.item;
  if (!item)
    return bot ? (
      <>
        <BotActiveWorkBar
          environmentId={thread.environmentId}
          threadId={thread.id}
          onOpenTasks={() =>
            appAtomRegistry.set(pendingBotDutyAtom, {
              threadKey: scopedThreadKey({
                environmentId: thread.environmentId,
                threadId: thread.id,
              }),
              tab: "tasks",
            })
          }
        />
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
      </>
    ) : null;

  return (
    <View className="mx-3 mb-2">
      <MobileBotInboxDecisionCard
        key={scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id })}
        pager={{ ...page, select }}
        heightStyle={heightStyle}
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
                  {quietCheckSourceLabel(check.sentinelKey, m)}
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
