import type {
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import { EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import * as Schema from "effect/Schema";
import { parseInlineMarkdown } from "../composerEditor/richText.ts";
import { readT3ToolResult } from "../t3ToolSummary.ts";
import {
  deriveBotMonogram,
  isSuccessfulBotTaskNotice,
  T4_BOT_AVATAR_COLORS,
  T4_BOT_CONSULT_THREAD_TAG,
  T4_BOT_TASK_THREAD_TAG,
  T4BotAskResult,
  T4BotConsultResult,
  T4_BOT_DISPATCHED_TASKS_LIMIT,
  type T4Bot,
  type T4BotAutonomyLevel,
  type T4BotAvatar,
  type T4BotAvatarColor,
  type T4BotDispatchedPeerTask,
  type T4BotEvent,
  type T4BotInboxItem,
  type T4BotInboxLevel,
  type T4BotQuietCheck,
  type T4BotReceivedTask,
  type T4BotSentinel,
} from "@t3tools/contracts/t4/bot";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as DateTime from "effect/DateTime";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as Atom from "effect/reactivity/Atom";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { parseScopedThreadKey, scopedThreadKey } from "../environment/scoped.ts";
import type { createEnvironmentServerConfigsAtom } from "../state/shell.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "../state/runtime.ts";
import { isThreadWorking } from "../state/threadInbox.ts";

interface BotHireTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly title: string;
}

export type PendingBotHire = BotHireTarget & { readonly threadId: ThreadId };

export function botHireRetryThread(pending: PendingBotHire | null, target: BotHireTarget) {
  return pending?.environmentId === target.environmentId &&
    pending.projectId === target.projectId &&
    pending.title === target.title
    ? pending.threadId
    : null;
}

export interface EnvironmentProactiveBotsState {
  readonly retrying?: boolean;
  readonly receipts: ReadonlyArray<T4BotInboxItem>;
  readonly botsByThreadId: ReadonlyMap<ThreadId, T4Bot>;
  readonly sentinelsByThreadId: ReadonlyMap<ThreadId, ReadonlyArray<T4BotSentinel>>;
  readonly openInboxByThreadId: ReadonlyMap<ThreadId, ReadonlyArray<T4BotInboxItem>>;
  readonly openInbox: ReadonlyArray<T4BotInboxItem>;
  readonly quietChecksByThreadId: ReadonlyMap<ThreadId, ReadonlyArray<T4BotQuietCheck>>;
  readonly dispatchedTasksByThreadId: ReadonlyMap<ThreadId, ReadonlyArray<T4BotDispatchedPeerTask>>;
}

export const EMPTY_BOT_SENTINELS: ReadonlyArray<T4BotSentinel> = [];
export const EMPTY_BOT_INBOX: ReadonlyArray<T4BotInboxItem> = [];
export const EMPTY_BOT_QUIET_CHECKS: ReadonlyArray<T4BotQuietCheck> = [];
export const EMPTY_BOT_DISPATCHED_TASKS: ReadonlyArray<T4BotDispatchedPeerTask> = [];
export const EMPTY_PROACTIVE_BOTS_STATE: EnvironmentProactiveBotsState = {
  receipts: [],
  botsByThreadId: new Map(),
  sentinelsByThreadId: new Map(),
  openInboxByThreadId: new Map(),
  openInbox: EMPTY_BOT_INBOX,
  quietChecksByThreadId: new Map(),
  dispatchedTasksByThreadId: new Map(),
};

const INBOX_LEVEL_PRIORITY: Record<T4BotInboxLevel, number> = {
  critical: 0,
  decision: 1,
  question: 2,
  digest: 3,
};

function compareBotInboxPriority(a: T4BotInboxItem, b: T4BotInboxItem): number {
  const aRetrying = a.deliveryStatus === "failed_retrying" ? 0 : 1;
  const bRetrying = b.deliveryStatus === "failed_retrying" ? 0 : 1;
  if (aRetrying !== bRetrying) return aRetrying - bRetrying;
  const levelDiff = INBOX_LEVEL_PRIORITY[a.level] - INBOX_LEVEL_PRIORITY[b.level];
  if (levelDiff !== 0) return levelDiff;
  return b.createdAt.localeCompare(a.createdAt);
}

export function applyBotEventForEnvironment(
  _previous: EnvironmentProactiveBotsState,
  event: T4BotEvent,
): EnvironmentProactiveBotsState {
  const { bots, sentinels, inbox } = event.snapshot;
  const quietChecks = event.snapshot.quietChecks ?? EMPTY_BOT_QUIET_CHECKS;
  const dispatchedTasks = event.snapshot.dispatchedTasks ?? EMPTY_BOT_DISPATCHED_TASKS;
  if (
    bots.length === 0 &&
    sentinels.length === 0 &&
    inbox.length === 0 &&
    quietChecks.length === 0 &&
    dispatchedTasks.length === 0
  ) {
    return EMPTY_PROACTIVE_BOTS_STATE;
  }

  const botsByThreadId = new Map<ThreadId, T4Bot>();
  for (const bot of bots) {
    botsByThreadId.set(bot.threadId, bot);
  }

  const sentinelsGrouped = new Map<ThreadId, T4BotSentinel[]>();
  for (const sentinel of sentinels) {
    const list = sentinelsGrouped.get(sentinel.botThreadId);
    if (list) list.push(sentinel);
    else sentinelsGrouped.set(sentinel.botThreadId, [sentinel]);
  }

  const openInbox = inbox
    .filter((item) => item.resolutionStatus === "open" && !item.snoozedUntil)
    .sort(compareBotInboxPriority);
  const inboxGrouped = new Map<ThreadId, T4BotInboxItem[]>();
  for (const item of openInbox) {
    const list = inboxGrouped.get(item.botThreadId);
    if (list) list.push(item);
    else inboxGrouped.set(item.botThreadId, [item]);
  }

  const quietGrouped = new Map<ThreadId, T4BotQuietCheck[]>();
  for (const check of quietChecks) {
    const list = quietGrouped.get(check.botThreadId);
    if (list) list.push(check);
    else quietGrouped.set(check.botThreadId, [check]);
  }

  const dispatchedGrouped = new Map<ThreadId, T4BotDispatchedPeerTask[]>();
  for (const task of dispatchedTasks) {
    const list = dispatchedGrouped.get(task.botThreadId);
    if (list) list.push(task);
    else dispatchedGrouped.set(task.botThreadId, [task]);
  }

  return {
    botsByThreadId,
    sentinelsByThreadId: sentinelsGrouped,
    receipts: inbox
      .filter(
        (item) =>
          (item.snoozedUntil && item.resolutionStatus === "open") ||
          (item.resolutionStatus === "answered" && item.level !== "digest"),
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    openInboxByThreadId: inboxGrouped,
    openInbox,
    quietChecksByThreadId: quietGrouped,
    dispatchedTasksByThreadId: dispatchedGrouped,
  };
}

const isAuthorizationError = Schema.is(EnvironmentAuthorizationError);

export function observeBotRegistry<E, R>(stream: Stream.Stream<T4BotEvent, E, R>) {
  // Transport reconnection belongs to the supervisor. Only retry a failed registry read.
  return stream.pipe(
    Stream.catch((error) =>
      isAuthorizationError(error)
        ? Stream.fail(error)
        : Stream.concat(Stream.succeed(null), Stream.fail(error)),
    ),
    Stream.retry(
      Schedule.spaced("15 seconds").pipe(
        Schedule.while((meta) => !isAuthorizationError(meta.input)),
      ),
    ),
    Stream.scan(
      () => EMPTY_PROACTIVE_BOTS_STATE,
      (previous, event) =>
        event === null
          ? { ...previous, retrying: true }
          : applyBotEventForEnvironment(previous, event),
    ),
    Stream.drop(1),
  );
}

const EMPTY_RECEIVED_TASKS: readonly T4BotReceivedTask[] = [];

export function createProactiveBotsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const receivedTasks = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-subscription:bots:received-tasks",
    tag: WS_METHODS.botsSubscribeReceivedTasks,
    idleTtlMs: 5_000,
  });
  return {
    subscribe: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-subscription:proactive-bots",
      tag: WS_METHODS.botsSubscribe,
      idleTtlMs: 5_000,
      transform: observeBotRegistry,
    }),
    receivedTasksByThread: (
      configs: ReturnType<typeof createEnvironmentServerConfigsAtom>,
      bot: (key: string) => Atom.Atom<T4Bot | null>,
    ) =>
      Atom.family((key: string) => {
        const ref = parseScopedThreadKey(key);
        return Atom.make((get) => {
          if (
            !ref ||
            !get(bot(key)) ||
            !get(configs).get(ref.environmentId)?.environment.capabilities.botReceivedTasks
          ) {
            return EMPTY_RECEIVED_TASKS;
          }
          const result = get(
            receivedTasks({ environmentId: ref.environmentId, input: { threadId: ref.threadId } }),
          );
          return result._tag === "Success" ? result.value : EMPTY_RECEIVED_TASKS;
        }).pipe(Atom.withLabel("bot:received-tasks:" + key));
      }),
    upsert: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bots:upsert",
      tag: WS_METHODS.botsUpsert,
    }),
    demote: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bots:demote",
      tag: WS_METHODS.botsDemote,
    }),
    undoPinboard: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bots:undo-pinboard",
      tag: WS_METHODS.botsUndoPinboard,
    }),
    schedule: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bots:schedule",
      tag: WS_METHODS.botsSchedule,
    }),
    testCheck: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bots:test-check",
      tag: WS_METHODS.botsTestCheck,
    }),
    upsertSentinel: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bots:upsert-sentinel",
      tag: WS_METHODS.botsUpsertSentinel,
    }),
    removeSentinel: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bots:remove-sentinel",
      tag: WS_METHODS.botsRemoveSentinel,
    }),
    respondInbox: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bots:respond-inbox",
      tag: WS_METHODS.botsRespondInbox,
    }),
    ackInboxDelivery: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:bots:ack-inbox-delivery",
      tag: WS_METHODS.botsAckInboxDelivery,
    }),
  };
}

type BotTimelineEntry =
  | {
      readonly kind: string;
      readonly id: string;
      readonly entry?: { readonly projectedItem?: OrchestrationV2ProjectedTurnItem };
      readonly projectedItem?: OrchestrationV2ProjectedTurnItem;
    }
  | {
      readonly type: string;
      readonly id: string;
      readonly activities?: readonly { readonly projectedItem: OrchestrationV2ProjectedTurnItem }[];
    };

export type BotActivityRow =
  | OrchestrationV2ProjectedTurnItem
  | { readonly received: readonly T4BotReceivedTask[] };

// Work groups get different ids when expanded. Anchor their results to the following message instead.
export function indexBotActivity(
  entries: readonly (BotTimelineEntry & { readonly createdAt?: string })[],
  received: readonly T4BotReceivedTask[] = EMPTY_RECEIVED_TASKS,
) {
  const before = new Map<string, BotActivityRow[]>();
  let pending: BotActivityRow[] = [];
  let cursor = 0;
  function includeReceived(through?: string) {
    const start = cursor;
    while (cursor < received.length && (!through || received[cursor]!.createdAt <= through))
      cursor++;
    if (cursor > start) pending.push({ received: received.slice(start, cursor) });
  }
  function collect(row: OrchestrationV2ProjectedTurnItem | undefined) {
    const item = row?.item;
    if (
      !row ||
      item?.type !== "dynamic_tool" ||
      item.outputExpired ||
      !item.toolName?.includes("t4_bot_")
    )
      return;
    const tool = resolveT3McpToolId(item.toolName);
    if (tool === "t4_bot_ask" || tool === "t4_bot_consult") {
      if (cursor < received.length)
        includeReceived(DateTime.formatIso(item.startedAt ?? item.updatedAt));
      pending.push(row);
    }
  }
  for (const entry of entries) {
    if (("kind" in entry ? entry.kind : entry.type) === "message") {
      if (cursor < received.length) includeReceived(entry.createdAt);
      if (pending.length) {
        before.set(entry.id, pending);
        pending = [];
      }
    } else if ("kind" in entry) {
      collect(entry.entry?.projectedItem ?? entry.projectedItem);
    } else if (entry.activities) {
      for (const activity of entry.activities) collect(activity.projectedItem);
    }
  }
  if (cursor < received.length) includeReceived();
  return { before, tail: pending };
}

const parseAsk = Schema.decodeUnknownOption(T4BotAskResult);
const parseConsult = Schema.decodeUnknownOption(T4BotConsultResult);
export function botActivityResult(
  item: Pick<Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }>, "toolName" | "output">,
) {
  const tool = resolveT3McpToolId(item.toolName);
  if (tool !== "t4_bot_ask" && tool !== "t4_bot_consult") return null;
  const result = readT3ToolResult(item.output);
  if (result.failed || !result.data) return null;
  const parsed = tool === "t4_bot_ask" ? parseAsk(result.data) : parseConsult(result.data);
  return parsed._tag === "Some" ? parsed.value : null;
}

export function botActivityTarget(result: T4BotAskResult | T4BotConsultResult) {
  return {
    environmentId: result.environmentId,
    threadId: "targetThreadId" in result ? result.targetThreadId : result.consultThreadId,
  };
}

function isExecutingTaskRun(status: T4BotAskResult["status"] | undefined) {
  return status === "running" || status === "starting" || status === "preparing";
}

function taskIsWaiting(shell: Partial<ThreadShellForDispatchedTasks>) {
  return (
    shell.hasPendingApprovals ||
    shell.hasPendingUserInput ||
    shell.pendingSubagentRequest != null ||
    shell.blockedOnThreadWait ||
    shell.runtime?.status === "idle"
  );
}

type ActivityShell = Pick<
  EnvironmentThreadShell,
  "environmentId" | "id" | "latestRun" | "lineage" | "tags" | "archivedAt"
> &
  Partial<ThreadShellForDispatchedTasks>;

export function receivedTaskSenderKey(task: T4BotReceivedTask, environmentId: EnvironmentId) {
  return task.senderThreadId
    ? scopedThreadKey({
        environmentId: task.senderEnvironmentId ?? environmentId,
        threadId: task.senderThreadId,
      })
    : "";
}

export function receivedTaskState(
  task: T4BotReceivedTask,
  environmentId: EnvironmentId,
  shell: ActivityShell | null,
  m: M = mSource,
  sender = task.senderTitle,
) {
  const current =
    task.status !== "waiting" &&
    task.runId &&
    shell?.environmentId === environmentId &&
    shell.id === task.taskThreadId &&
    shell.latestRun?.runId === task.runId
      ? shell.latestRun
      : null;
  const status =
    current && shell && isExecutingTaskRun(current.status) && taskIsWaiting(shell)
      ? "waiting"
      : (current?.status ?? task.status);
  return {
    title: sender ? m(msg`Task from ${{ sender }}`) : m(msg("Received task")),
    label: status ? botTaskStatusLabel(status, m) : null,
  };
}

export function receivedTaskGroup(rows: readonly T4BotReceivedTask[], expanded: boolean, m: M) {
  const recent = rows.filter(
    (row, i) =>
      i >= rows.length - 3 ||
      isExecutingTaskRun(row.status ?? undefined) ||
      row.status === "queued" ||
      row.status === "waiting",
  );
  return {
    visible: expanded ? rows : recent,
    toggle:
      rows.length > recent.length ? (expanded ? m(msg("Show less")) : m(msg("Show more"))) : null,
  };
}

export function botActivityState(
  result: T4BotAskResult | T4BotConsultResult,
  shell: ActivityShell | null,
  m: M = mSource,
) {
  const ask = "targetThreadId" in result ? result : null;
  const current =
    ask &&
    ask.targetRunId &&
    shell &&
    shell.environmentId === ask.environmentId &&
    shell.id === ask.targetThreadId &&
    shell.latestRun?.runId === ask.targetRunId
      ? shell.latestRun
      : null;
  const stop =
    ask &&
    current &&
    shell &&
    ask.deliveryMode === "isolated_task" &&
    shell.id !== ask.botThreadId &&
    shell.archivedAt === null &&
    shell.lineage.relationshipToParent === "subagent" &&
    shell.lineage.parentThreadId === ask.botThreadId &&
    !shell.lineage.sideChat &&
    (shell.tags?.includes(T4_BOT_TASK_THREAD_TAG) ||
      shell.source?.tags?.includes(T4_BOT_TASK_THREAD_TAG)) &&
    (current.status === "running" || current.status === "waiting" || current.status === "starting")
      ? { threadId: shell.id, runId: current.runId }
      : null;
  const status =
    shell && isExecutingTaskRun(current?.status) && taskIsWaiting(shell)
      ? "waiting"
      : (current?.status ?? result.status);
  return {
    stop,
    label: botTaskStatusLabel(status, m, current !== null),
    title: ask ? m(msg("Task")) : m(msg("Consultation")),
    detail: "reply" in result ? result.reply || result.reason : null,
  };
}

export function botTaskStatusLabel(
  status: BotDispatchedTaskStatus | T4BotAskResult["status"] | T4BotConsultResult["status"],
  m: M,
  live = true,
) {
  switch (status) {
    case "completed":
      return m(msg("Completed"));
    case "timed_out":
      return m(msg("Timed out"));
    case "queued":
      return live ? m(msg("Waiting")) : m(msg("Sent"));
    case "blocked":
    case "waiting":
      return m(msg("Waiting"));
    case "failed":
      return m(msg("Failed"));
    case "interrupted":
    case "cancelled":
    case "rolled_back":
      return m(msg("Stopped"));
    default:
      return live ? m(msg("Working")) : m(msg("Sent"));
  }
}

export function botDeadline(delay: "hour" | "morning", now = DateTime.nowUnsafe()) {
  if (delay === "hour") return DateTime.formatIso(DateTime.add(now, { hours: 1 }));
  const tomorrow = DateTime.add(DateTime.setZone(now, DateTime.zoneMakeLocal()), { days: 1 });
  return DateTime.formatIso(
    DateTime.setParts(tomorrow, { hour: 9, minute: 0, second: 0, millisecond: 0 }),
  );
}

export function botInboxPage(items: readonly T4BotInboxItem[], focus: string | null) {
  const requests = items.filter((item) => item.level !== "digest");
  const index = Math.max(
    0,
    requests.findIndex((item) => item.id === focus),
  );
  return {
    item: requests[index],
    position: index + 1,
    count: requests.length,
    previous: requests[index - 1]?.id,
    next: requests[index + 1]?.id,
  };
}

export type BotInboxPager = ReturnType<typeof botInboxPage> & {
  readonly select: (id: string) => void;
};

export interface BotInboxDraft {
  readonly choice?: string;
  readonly note?: string;
  readonly showNote?: boolean;
}

export function botInboxAnswer(item: T4BotInboxItem, draft: BotInboxDraft) {
  const choice = item.options.find((option) => option.id === draft.choice);
  const note = draft.showNote ? draft.note?.trim() : undefined;
  if (item.options.length && !choice) return null;
  return {
    inboxId: item.id,
    selectedOptionId: choice?.id ?? null,
    ...(note ? { answerNote: note } : {}),
  };
}

export function botInboxCopyText(item: T4BotInboxItem) {
  return [
    item.title,
    item.summaryMd,
    item.options
      .map((option) => "- " + [option.label, option.description].filter(Boolean).join(" / "))
      .join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function botTime(iso: string, locale: string) {
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(Date.parse(iso));
}

export function botTrialLabel(outcome: "silent" | "wake" | "failed", m: M) {
  return outcome === "failed"
    ? m(msg("Check failed"))
    : outcome === "wake"
      ? m(msg("Would wake Bot"))
      : m(msg("No wake needed"));
}

function botReceiptLabel(item: T4BotInboxItem, m: M) {
  if (item.snoozedUntil) return m(msg("Remind me"));
  if (item.resumedRunStatus === "queued" || item.resumedRunStatus === "preparing")
    return m(msg("Waiting to resume"));
  if (item.resumedRunStatus) return botTaskStatusLabel(item.resumedRunStatus, m);
  switch (item.resumeStatus) {
    case "failed":
      return m(msg("Could not resume"));
    case "pending":
      return m(msg("Waiting to resume"));
    case "dispatched":
      return m(msg("Sent"));
    default:
      return m(msg("Answered"));
  }
}

export function botReceiptDetail(item: T4BotInboxItem, m: M, locale: string) {
  return [
    item.options.find((o) => o.id === item.selectedOptionId)?.label,
    botReceiptLabel(item, m),
    item.snoozedUntil ? botTime(item.snoozedUntil, locale) : null,
  ]
    .filter(Boolean)
    .join(" / ");
}

export function latestBotReceipt(state: EnvironmentProactiveBotsState, threadId: ThreadId) {
  return state.receipts.find(
    (item) =>
      item.botThreadId === threadId &&
      item.level !== "digest" &&
      (item.snoozedUntil ||
        (item.resumeStatus && item.resumeStatus !== "none" && item.resumeStatus !== "skipped")),
  );
}

export function botFollowUpDraft(task: UnifiedBotDispatchedTask, previous: string, m: M) {
  const text =
    task.status === "failed"
      ? m(msg("Retry the failed task. Check what already succeeded before continuing."))
      : m(msg("Follow up on this task and report progress and any blockers."));
  const line = task.title + " / " + text;
  return previous.endsWith(line) ? previous : (previous.trim() ? previous + "\n\n" : "") + line;
}

export function botWorkSummary(
  record: {
    bot: T4Bot;
    sentinels: readonly T4BotSentinel[];
    urgentInbox: readonly T4BotInboxItem[];
  },
  tasks: readonly UnifiedBotDispatchedTask[],
  m: M,
) {
  const broken = record.sentinels.find((s) => s.state === "active" && s.consecutiveFailures > 0);
  const active = tasks.filter((task) => task.status === "working" || task.status === "blocked");
  const blocked = active.find((task) => task.status === "blocked");
  const failed = tasks.find((task) => task.status === "failed");
  const alert =
    record.urgentInbox[0]?.title ?? broken?.sentinelKey ?? blocked?.title ?? failed?.title;
  const title = active.find((task) => task.title !== alert)?.title;
  const workload = active.length
    ? [m(msg("Tasks")) + " " + active.length, title].filter(Boolean).join(" / ")
    : null;
  const { bot } = record;
  const state = !bot.enabled
    ? m(msg("Paused"))
    : broken
      ? m(msg("Check failed"))
      : blocked
        ? m(msg("Waiting"))
        : failed && !active.length
          ? m(msg("Failed"))
          : record.urgentInbox.length
            ? m(msg("Needs decision"))
            : m(msg("On duty"));
  return {
    alert,
    state,
    workload,
    budget: m(msg`Used ${{ used: bot.wakesLastHour }} / ${{ cap: bot.maxWakesPerHour }} this hour`),
  };
}

// Daily counts belong to the host that ran the checks, even for Bots spanning several machines.
export function botReportRecords<
  T extends BotDutyRecord & { readonly environmentId: EnvironmentId },
>(bots: readonly T[], environments: readonly { readonly environmentId: EnvironmentId }[]) {
  const hosts = new Set(environments.map((env) => env.environmentId));
  return bots.filter((record) => hosts.has(record.environmentId)).sort(compareBotDuty);
}

export function botDailyStats(bot: T4Bot, index: number, m: M) {
  const day = bot.activity?.[index];
  if (!day) return null;
  return {
    day: day.day,
    highlight: day.highlight,
    cells: [
      [m(msg("Checks")), day.checks],
      [m(msg("Failed")), day.failures],
      [m(msg("Wakes")), day.wakes],
      [m(msg("Received")), day.received],
      [m(msg("Answered")), day.answered],
    ] as const,
  };
}

export function botSummarySpans(summary: string) {
  let offset = 0;
  return parseInlineMarkdown(summary).map((span) => {
    const start = offset;
    offset += span.text.length;
    return { ...span, start };
  });
}

export type BotDutyTab = "instructions" | "checks" | "tasks" | "settings";

export function botHomeSubtitle(bot: T4Bot, m: M) {
  return (
    bot.roleSubtitle.trim() ||
    (bot.charterMd.trim() ? m(msg("View instructions")) : m(msg("Set responsibilities")))
  );
}

export interface BotHomeRow {
  readonly tab: BotDutyTab;
  readonly label: string;
  readonly detail: string;
  readonly timestamp?: string | null;
  readonly attention?: boolean;
}

export function botHomeRows(
  input: {
    readonly bot: T4Bot;
    readonly compact?: boolean;
    readonly tasks: ReadonlyArray<Pick<UnifiedBotDispatchedTask, "status" | "title" | "updatedAt">>;
    readonly checks: ReadonlyArray<Pick<T4BotQuietCheck, "createdAt" | "summary">>;
    readonly sentinels: ReadonlyArray<T4BotSentinel>;
  },
  m: M = mSource,
): readonly BotHomeRow[] {
  const { bot, tasks, checks, sentinels } = input;
  const active = sentinels.filter((s) => s.state === "active");
  const failure = active.find((s) => s.consecutiveFailures > 0);
  let next: T4BotSentinel | undefined;
  let lastProbe: T4BotSentinel | undefined;
  for (const probe of sentinels) {
    if (
      probe.state === "active" &&
      probe.kind !== "webhook" &&
      probe.nextDueAt &&
      (!next?.nextDueAt || Date.parse(probe.nextDueAt) < Date.parse(next.nextDueAt))
    ) {
      next = probe;
    }
    if (
      probe.lastCheckedAt &&
      probe !== failure &&
      (!lastProbe?.lastCheckedAt ||
        Date.parse(probe.lastCheckedAt) > Date.parse(lastProbe.lastCheckedAt))
    ) {
      lastProbe = probe;
    }
  }
  const recentCheck =
    checks[0] &&
    (!lastProbe?.lastCheckedAt ||
      Date.parse(checks[0].createdAt) >= Date.parse(lastProbe.lastCheckedAt))
      ? checks[0]
      : undefined;
  const running = tasks.find((t) => t.status === "blocked" || t.status === "working");
  const task =
    running ??
    tasks.reduce<(typeof tasks)[number] | undefined>(
      (latest, t) =>
        !latest || Date.parse(t.updatedAt) > Date.parse(latest.updatedAt) ? t : latest,
      undefined,
    );
  const checkTime = recentCheck?.createdAt ?? lastProbe?.lastCheckedAt;
  const rows: BotHomeRow[] = [];
  if (task && (running || !checkTime || Date.parse(task.updatedAt) >= Date.parse(checkTime))) {
    rows.push({
      tab: "tasks",
      label: botTaskStatusLabel(task.status, m),
      detail: task.title,
      timestamp: task.updatedAt,
      attention: task.status === "blocked" || task.status === "failed",
    });
  } else if (recentCheck) {
    rows.push({
      tab: "checks",
      label: m(msg("Last check")),
      detail: recentCheck.summary,
      timestamp: recentCheck.createdAt,
    });
  } else if (lastProbe) {
    rows.push({
      tab: "checks",
      label: m(msg("Last check")),
      detail: lastProbe.sentinelKey,
      timestamp: lastProbe.lastCheckedAt,
    });
  } else {
    rows.push({
      tab: "instructions",
      label: m(msg("Autonomy level")),
      detail: formatBotAutonomyLabel(bot.autonomyLevel, m),
    });
  }

  if (!bot.enabled) {
    rows.push({ tab: "checks", label: m(msg("Checks")), detail: m(msg("Paused")) });
  } else if (failure) {
    rows.push({
      tab: "checks",
      label: m(msg("Check failed")),
      detail: failure.sentinelKey,
      timestamp: failure.lastCheckedAt,
      attention: true,
    });
  } else if (next) {
    rows.push({
      tab: "checks",
      label: next.kind === "alarm" ? m(msg("Next reminder")) : m(msg("Next check")),
      detail: next.alarmReason || next.sentinelKey,
      timestamp: next.nextDueAt,
    });
  } else {
    rows.push({
      tab: "checks",
      label: m(msg("Checks")),
      detail: active[0]?.sentinelKey ?? m(msg("No scheduled checks")),
    });
  }
  if (input.compact) {
    const focus =
      rows.find((row) => row.attention) ??
      (rows[0]?.tab === "instructions" && (!bot.enabled || next) ? rows[1] : rows[0]);
    return focus ? [focus] : [];
  }
  return rows;
}

export function isBotRootThread({ lineage }: Pick<EnvironmentThreadShell, "lineage">) {
  return (
    lineage.parentThreadId === null &&
    lineage.relationshipToParent === null &&
    !lineage.sideChat &&
    !lineage.workflowStep
  );
}

export function botRenameInput(bot: Pick<T4Bot, "threadId" | "charterRev">, name: string) {
  return { threadId: bot.threadId, name: name.trim(), expectedCharterRev: bot.charterRev };
}

export type BotDutyStatus = "decision" | "working" | "waiting" | "armed" | "paused";
type LiveDuty = "working" | "waiting";

export function botDutyStatus(
  bot: T4Bot,
  pending: number,
  activity: LiveDuty | boolean | undefined,
  dispatched: readonly T4BotDispatchedPeerTask[] = [],
): BotDutyStatus {
  if (bot.enabled && (activity === true || activity === "working")) return "working";
  if (pending > 0) return "decision";
  if (!bot.enabled) return "paused";
  if (
    activity === "waiting" ||
    dispatched.some(
      (task) =>
        task.botThreadId === bot.threadId &&
        (task.state === "working" || task.state === "blocked" || task.state === "dispatching"),
    )
  )
    return "waiting";
  return "armed";
}

type BotDutyRecord = {
  readonly dutyStatus: BotDutyStatus;
  readonly urgentInbox: readonly T4BotInboxItem[];
};

const dutyPriority = { decision: 0, working: 1, waiting: 2, armed: 3, paused: 4 };

// A decision can be outstanding while another task runs. Keep its alert first.
function dutyRank(record: BotDutyRecord) {
  return record.urgentInbox.length ? dutyPriority.decision : dutyPriority[record.dutyStatus];
}

export function compareBotDuty(a: BotDutyRecord, b: BotDutyRecord) {
  return dutyRank(a) - dutyRank(b);
}

export function botStatusLabel(status: BotDutyStatus, m: M, pending = 0) {
  switch (status) {
    case "decision":
      return m(msg("Needs decision"));
    case "working":
      return pending > 0 ? `${m(msg("Working"))} / ${m(msg("Needs decision"))}` : m(msg("Working"));
    case "waiting":
      return m(msg("Waiting"));
    case "armed":
      return m(msg("On duty"));
    case "paused":
      return m(msg("Paused"));
  }
}

export function matchesBotSearch(
  record: {
    readonly bot: T4Bot;
    readonly environmentId: EnvironmentId;
    readonly environmentLabel: string;
    readonly extraEnvironmentLabels: readonly string[];
  },
  query: string,
  title: (environmentId: EnvironmentId, projectId: ProjectId) => string | null | undefined,
) {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const { bot } = record;
  return [
    bot.name,
    bot.shortName,
    bot.roleSubtitle,
    bot.slug && `@${bot.slug}`,
    record.environmentLabel,
    ...record.extraEnvironmentLabels,
    ...bot.assignedProjectIds.map((id) => title(record.environmentId, id)),
  ]
    .join(" ")
    .toLowerCase()
    .includes(needle);
}

export interface ScopedBotInboxCard {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly botName: string;
  readonly item: T4BotInboxItem;
}

export interface ScopedBotHeartbeatSummary {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly bot: T4Bot;
  readonly activeSentinelCount: number;
  readonly activeAlarmCount: number;
  readonly failingSentinelCount: number;
  readonly latestCheckedAt: string | null;
}

export interface AggregatedProactiveBotsSummary {
  readonly actionableInbox: ReadonlyArray<ScopedBotInboxCard>;
  readonly actionableThreadKeys: ReadonlySet<string>;
  readonly openDigests: ReadonlyArray<ScopedBotInboxCard>;
  readonly undeliveredAlertCount: number;
  readonly botHeartbeats: ReadonlyArray<ScopedBotHeartbeatSummary>;
}

export function summarizeBotHeartbeat(
  environmentId: EnvironmentId,
  environmentLabel: string,
  bot: T4Bot,
  sentinels: ReadonlyArray<T4BotSentinel>,
): ScopedBotHeartbeatSummary {
  let activeSentinelCount = 0;
  let activeAlarmCount = 0;
  let failingSentinelCount = 0;
  let latestCheckedAt: string | null = null;

  for (const sentinel of sentinels) {
    if (sentinel.state === "active") {
      if (sentinel.kind === "alarm") activeAlarmCount += 1;
      else activeSentinelCount += 1;
      if (sentinel.consecutiveFailures > 0) failingSentinelCount += 1;
    }
    if (
      sentinel.lastCheckedAt !== null &&
      (latestCheckedAt === null || sentinel.lastCheckedAt > latestCheckedAt)
    ) {
      latestCheckedAt = sentinel.lastCheckedAt;
    }
  }

  return {
    environmentId,
    environmentLabel,
    bot,
    activeSentinelCount,
    activeAlarmCount,
    failingSentinelCount,
    latestCheckedAt,
  };
}

export function aggregateProactiveBotsAcrossEnvironments(
  entries: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly environmentLabel: string;
    readonly state: EnvironmentProactiveBotsState;
  }>,
): AggregatedProactiveBotsSummary {
  const actionableInbox: ScopedBotInboxCard[] = [];
  const actionableThreadKeys = new Set<string>();
  const openDigests: ScopedBotInboxCard[] = [];
  const botHeartbeats: ScopedBotHeartbeatSummary[] = [];
  let undeliveredAlertCount = 0;

  for (const entry of entries) {
    const { environmentId, environmentLabel, state } = entry;
    for (const bot of state.botsByThreadId.values()) {
      if (!bot.enabled) continue;
      const sentinels = state.sentinelsByThreadId.get(bot.threadId) ?? EMPTY_BOT_SENTINELS;
      botHeartbeats.push(summarizeBotHeartbeat(environmentId, environmentLabel, bot, sentinels));
    }

    for (const item of state.openInbox) {
      const botName = state.botsByThreadId.get(item.botThreadId)?.name ?? "Bot";
      const card: ScopedBotInboxCard = {
        environmentId,
        environmentLabel,
        botName,
        item,
      };
      if (item.deliveryStatus === "failed_retrying") {
        undeliveredAlertCount += 1;
      }
      if (item.level === "digest") {
        openDigests.push(card);
      } else {
        actionableInbox.push(card);
        actionableThreadKeys.add(scopedThreadKey({ environmentId, threadId: item.botThreadId }));
      }
    }
  }

  actionableInbox.sort((a, b) => compareBotInboxPriority(a.item, b.item));
  openDigests.sort((a, b) => b.item.createdAt.localeCompare(a.item.createdAt));
  botHeartbeats.sort(
    (a, b) =>
      b.failingSentinelCount - a.failingSentinelCount ||
      b.bot.updatedAt.localeCompare(a.bot.updatedAt),
  );

  return {
    actionableInbox,
    actionableThreadKeys,
    openDigests,
    undeliveredAlertCount,
    botHeartbeats,
  };
}

export { deriveBotMonogram, T4_BOT_AVATAR_COLORS, type T4BotAvatar, type T4BotAvatarColor };

/**
 * Checks whether a Bot should be visible when filtering by a set of scoped project IDs.
 * Global Bots (0 assigned projects) stay visible alongside matching single/multi-project Bots.
 */
export interface BotActiveBackgroundWorkSummary {
  readonly statusTone: "working" | "blocked";
  readonly statusLabel: string;
  readonly detail: string;
  readonly singleTarget: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  } | null;
}

export function quietCheckSourceLabel(
  sentinelKey: string | null | undefined,
  m: M = mSource,
): string {
  const trimmed = sentinelKey?.trim();
  return trimmed ? trimmed : m(msg("Task"));
}

export function summarizeBotActiveBackgroundTasks(
  input: {
    readonly botEnvironmentId: EnvironmentId;
    readonly tasks: ReadonlyArray<UnifiedBotDispatchedTask>;
    readonly coveredPeerTargetIds?: ReadonlySet<ThreadId> | undefined;
  },
  m: M = mSource,
): BotActiveBackgroundWorkSummary | null {
  const active = input.tasks.filter(
    (task) =>
      (task.status === "working" || task.status === "blocked") &&
      !(
        task.targetEnvironmentId === input.botEnvironmentId &&
        input.coveredPeerTargetIds?.has(task.targetThreadId)
      ),
  );
  if (active.length === 0) return null;
  const statusTone: "working" | "blocked" = active.some((task) => task.status === "working")
    ? "working"
    : "blocked";
  const statusLabel =
    active.length === 1
      ? botTaskStatusLabel(active[0]!.status, m)
      : `${botTaskStatusLabel(statusTone, m)} (${active.length})`;
  const detail = active
    .map((task) =>
      task.targetEnvironmentId !== input.botEnvironmentId
        ? `${task.targetEnvironmentLabel} / ${task.title}`
        : task.title,
    )
    .join(" / ");
  const singleTarget =
    active.length === 1
      ? {
          environmentId: active[0]!.targetEnvironmentId,
          threadId: active[0]!.targetThreadId,
        }
      : null;
  return { statusTone, statusLabel, detail, singleTarget };
}

export function botMatchesScopedProjectFilter(
  bot: Pick<T4Bot, "assignedProjectIds">,
  scopedProjectIds: ReadonlySet<ProjectId> | null,
  options?: { readonly includeGlobal?: boolean },
): boolean {
  if (scopedProjectIds === null || scopedProjectIds.size === 0) return true;
  if (bot.assignedProjectIds.length === 0) {
    return options?.includeGlobal !== false;
  }
  return bot.assignedProjectIds.some((projectId) => scopedProjectIds.has(projectId));
}

export function botContextRelevanceRank(
  bot: Pick<T4Bot, "assignedProjectIds">,
  currentProjectId: ProjectId | null | undefined,
  options?: {
    readonly currentCanonicalKey?: string | null | undefined;
    readonly botCanonicalKeys?: ReadonlySet<string> | undefined;
  },
): 0 | 1 | 2 {
  if (currentProjectId && bot.assignedProjectIds.includes(currentProjectId)) {
    return 0;
  }
  if (options?.currentCanonicalKey && options.botCanonicalKeys?.has(options.currentCanonicalKey)) {
    return 0;
  }
  if (bot.assignedProjectIds.length === 0) {
    return 1;
  }
  return 2;
}

export function resolveBotReachableEnvironmentIds(
  primaryEnvironmentId: EnvironmentId,
  bot: Pick<T4Bot, "peerEnvironmentIds">,
  sameRepoEnvironmentIds: ReadonlyArray<EnvironmentId> = [],
): ReadonlyArray<EnvironmentId> {
  return [
    ...new Set<EnvironmentId>([
      primaryEnvironmentId,
      ...bot.peerEnvironmentIds,
      ...sameRepoEnvironmentIds,
    ]),
  ];
}

export function formatBotMachineBadge(
  primaryLabel: string,
  extraLabels: ReadonlyArray<string>,
): string {
  const uniqueExtras = extraLabels.filter(
    (label, index) => label && label !== primaryLabel && extraLabels.indexOf(label) === index,
  );
  if (uniqueExtras.length === 0) return primaryLabel;
  if (uniqueExtras.length === 1) return `${primaryLabel} + ${uniqueExtras[0]}`;
  return `${primaryLabel} +${uniqueExtras.length}`;
}

export function formatBotScopeSummary(
  bot: Pick<T4Bot, "assignedProjectIds">,
  resolveProjectTitle: (projectId: ProjectId) => string | null | undefined,
  resolve: M = mSource,
): string {
  const titles = bot.assignedProjectIds
    .map((id) => resolveProjectTitle(id)?.trim() || "")
    .filter((title) => title.length > 0);
  if (bot.assignedProjectIds.length === 0) return resolve(msg("Global"));
  if (titles.length === 0) return resolve(msg("Project"));
  if (titles.length === 1) {
    return titles[0]!;
  }
  return `${titles[0]} +${titles.length - 1}`;
}

export function formatBotAutonomyLabel(level: T4BotAutonomyLevel, resolve: M = mSource): string {
  switch (level) {
    case "observe":
      return resolve(msg("Observe only"));
    case "bounded":
      return resolve(msg("Bounded"));
    case "autonomous":
      return resolve(msg("Autonomous"));
  }
}

export function formatBotInboxLevelLabel(level: T4BotInboxLevel, resolve: M = mSource): string {
  switch (level) {
    case "critical":
      return resolve(msg("Critical"));
    case "decision":
      return resolve(msg("Needs decision"));
    case "question":
      return resolve(msg("Question"));
    case "digest":
      return resolve(msg("Digest"));
  }
}

export interface QuietBotTimelineFilter {
  readonly quietRunIds: ReadonlySet<string>;
  readonly quietUserMessageIds: ReadonlySet<string>;
}

export function collectQuietBotRunAndMessageIds(
  quietChecks: ReadonlyArray<T4BotQuietCheck>,
): QuietBotTimelineFilter {
  const quietRunIds = new Set<string>();
  const quietUserMessageIds = new Set<string>();
  for (const check of quietChecks) {
    if (check.runId) quietRunIds.add(check.runId);
    if (check.userMessageId) quietUserMessageIds.add(check.userMessageId);
  }
  return { quietRunIds, quietUserMessageIds };
}

function isBotNoUpdateToolName(toolName: string | null | undefined): boolean {
  if (!toolName) return false;
  const trimmed = toolName.trim().toLowerCase();
  return (
    trimmed === "t4_bot_no_update" ||
    (trimmed.length > 16 &&
      trimmed.endsWith("t4_bot_no_update") &&
      "_-.:/ ".includes(trimmed[trimmed.length - 17]!))
  );
}

function isVisibleReplyToolName(toolName: string | null | undefined): boolean {
  if (!toolName) return false;
  const trimmed = toolName.trim().toLowerCase();
  for (const suffix of [
    "send_to_user",
    "html_render",
    "t4_bot_submit_inbox",
    "delegate_task",
    "t4_bot_ask",
    "t4_thread_dispatch",
  ]) {
    if (trimmed === suffix) return true;
    if (
      trimmed.length > suffix.length &&
      trimmed.endsWith(suffix) &&
      "_-.:/ ".includes(trimmed[trimmed.length - suffix.length - 1]!)
    ) {
      return true;
    }
  }
  return false;
}

function isBotWakeTurnItemId(id: string | undefined): boolean {
  return (
    id !== undefined &&
    (id.includes("message:t4-bot-wake:") || id.includes("message%3At4-bot-wake%3A"))
  );
}

export interface QuietTimelineTurnItemView {
  readonly id?: string | undefined;
  readonly runId?: string | null | undefined;
  readonly type: string;
  readonly messageId?: string | undefined;
  readonly scheduledTaskId?: string | undefined;
  readonly source?: unknown;
  readonly outcome?: unknown;
  readonly status?: string | undefined;
  readonly toolName?: string | null | undefined;
  readonly output?: unknown;
  readonly outputIndicatesFailure?: boolean | undefined;
  readonly exitCode?: number | null | undefined;
}

export interface QuietTimelineInspectedEntry {
  readonly id: string;
  readonly runId: string | null;
  readonly isAnchorRow: boolean;
  readonly isErrorEntry?: boolean | undefined;
  readonly message?:
    | {
        readonly id: string;
        readonly role: "user" | "assistant" | "system";
        readonly streaming?: boolean | undefined;
        readonly hasAttachments?: boolean | undefined;
        readonly isScheduledOrBotWakePrompt: boolean;
      }
    | undefined;
}

export interface QuietBotTimelineFoldResult<TEntry> {
  readonly entries: ReadonlyArray<TEntry>;
  readonly foldedSeamsByBeforeId: ReadonlyMap<string, number>;
  readonly tailFoldedCount: number;
  readonly totalQuietRunCount: number;
}

const EMPTY_FOLD_SEAMS: ReadonlyMap<string, number> = new Map();

/**
 * Projection-driven quiet Bot wake folding shared by Web and Mobile timelines.
 * Resolves quiet runs from projected turn items (so folding never resurrects past
 * the 50-row quietChecks history cap) while refusing to fold direct user prompts,
 * user-steered runs, streaming/failed runs, attachments, or visible tool replies.
 */
export function foldQuietBotTimelineEntries<TEntry>(input: {
  readonly entries: ReadonlyArray<TEntry>;
  readonly turnItems: ReadonlyArray<{ readonly item: QuietTimelineTurnItemView }>;
  readonly quietChecks: ReadonlyArray<T4BotQuietCheck>;
  readonly nonCompletedRunIds?: ReadonlySet<string> | undefined;
  readonly revealQuiet: boolean;
  readonly inspectEntry: (entry: TEntry) => QuietTimelineInspectedEntry;
}): QuietBotTimelineFoldResult<TEntry> {
  if (input.entries.length === 0) {
    return {
      entries: input.entries,
      foldedSeamsByBeforeId: EMPTY_FOLD_SEAMS,
      tailFoldedCount: 0,
      totalQuietRunCount: 0,
    };
  }

  const projectedNoUpdateRunIds = new Set<string>();
  const disqualifiedRunIds = new Set<string>(input.nonCompletedRunIds ?? []);
  const wakePromptRunIds = new Set<string>();
  const { quietRunIds: checkRunIds } = collectQuietBotRunAndMessageIds(input.quietChecks);
  const sentinelRunIds = new Set<string>();
  for (const check of input.quietChecks) {
    if (check.runId && check.userMessageId?.startsWith("message:t4-bot-wake:")) {
      sentinelRunIds.add(check.runId);
    }
  }

  for (const projected of input.turnItems) {
    const { item } = projected;
    if (!item.runId) continue;
    // Queued receipts project as notification events, without a user message row.
    if (item.type === "notification") {
      if (isSuccessfulBotTaskNotice(item)) {
        wakePromptRunIds.add(item.runId);
      } else if (
        item.outcome === "updated" &&
        (sentinelRunIds.has(item.runId) || isBotWakeTurnItemId(item.id))
      )
        wakePromptRunIds.add(item.runId);
      else disqualifiedRunIds.add(item.runId);
      continue;
    }
    if (
      item.type === "user_message" &&
      !item.scheduledTaskId &&
      !item.messageId?.startsWith("message:t4-bot-wake:")
    ) {
      disqualifiedRunIds.add(item.runId);
      continue;
    }
    if (item.type === "error") {
      disqualifiedRunIds.add(item.runId);
      continue;
    }
    if (item.type === "command_execution") {
      if (
        item.status === "failed" ||
        item.outputIndicatesFailure === true ||
        (typeof item.exitCode === "number" && item.exitCode !== 0)
      ) {
        disqualifiedRunIds.add(item.runId);
      }
      continue;
    }
    if (item.type === "dynamic_tool") {
      const isError =
        item.status === "failed" ||
        (typeof item.output === "object" &&
          item.output !== null &&
          "isError" in item.output &&
          (item.output as { readonly isError?: unknown }).isError === true);
      if (isError) {
        disqualifiedRunIds.add(item.runId);
        continue;
      }
      if (item.status === "completed" && isBotNoUpdateToolName(item.toolName)) {
        projectedNoUpdateRunIds.add(item.runId);
      }
      if (isVisibleReplyToolName(item.toolName)) {
        disqualifiedRunIds.add(item.runId);
      }
    }
  }

  if (projectedNoUpdateRunIds.size === 0 && checkRunIds.size === 0) {
    return {
      entries: input.entries,
      foldedSeamsByBeforeId: EMPTY_FOLD_SEAMS,
      tailFoldedCount: 0,
      totalQuietRunCount: 0,
    };
  }

  const inspected = input.entries.map((entry) => ({
    entry,
    info: input.inspectEntry(entry),
  }));

  for (const { info } of inspected) {
    if (!info.runId) continue;
    if (info.isErrorEntry) {
      disqualifiedRunIds.add(info.runId);
    }
    if (info.message) {
      if (info.message.streaming || info.message.hasAttachments) {
        disqualifiedRunIds.add(info.runId);
      }
      if (info.message.role === "user") {
        if (info.message.isScheduledOrBotWakePrompt) {
          wakePromptRunIds.add(info.runId);
        } else {
          disqualifiedRunIds.add(info.runId);
        }
      }
    }
  }

  const verifiedQuietRunIds = new Set<string>();
  for (const runId of wakePromptRunIds) {
    if (disqualifiedRunIds.has(runId)) continue;
    if (projectedNoUpdateRunIds.has(runId) || checkRunIds.has(runId)) {
      verifiedQuietRunIds.add(runId);
    }
  }

  const totalQuietRunCount = verifiedQuietRunIds.size;
  if (totalQuietRunCount === 0 || input.revealQuiet) {
    return {
      entries: input.entries,
      foldedSeamsByBeforeId: EMPTY_FOLD_SEAMS,
      tailFoldedCount: 0,
      totalQuietRunCount,
    };
  }

  const visibleEntries: TEntry[] = [];
  const foldedSeamsByBeforeId = new Map<string, number>();
  const pendingFoldedRuns = new Set<string>();

  for (const { entry, info } of inspected) {
    if (info.runId !== null && verifiedQuietRunIds.has(info.runId)) {
      pendingFoldedRuns.add(info.runId);
      continue;
    }
    if (pendingFoldedRuns.size > 0 && info.isAnchorRow) {
      foldedSeamsByBeforeId.set(
        info.id,
        (foldedSeamsByBeforeId.get(info.id) ?? 0) + pendingFoldedRuns.size,
      );
      pendingFoldedRuns.clear();
    }
    visibleEntries.push(entry);
  }

  return {
    entries: visibleEntries,
    foldedSeamsByBeforeId,
    tailFoldedCount: pendingFoldedRuns.size,
    totalQuietRunCount,
  };
}

export type BotDispatchedTaskKind = "subagent" | "remote_delegate" | "peer_dispatch";
export type BotDispatchedTaskStatus = "working" | "blocked" | "completed" | "failed" | "cancelled";

export interface UnifiedBotDispatchedTask {
  readonly key: string;
  readonly targetEnvironmentId: EnvironmentId;
  readonly targetEnvironmentLabel: string;
  readonly targetThreadId: ThreadId;
  readonly title: string;
  readonly kind: BotDispatchedTaskKind;
  readonly status: BotDispatchedTaskStatus;
  readonly round: number | null;
  readonly resumeHint: string | null;
  readonly updatedAt: string;
}

type ThreadShellForDispatchedTasks = Pick<
  EnvironmentThreadShell,
  | "id"
  | "environmentId"
  | "title"
  | "lineage"
  | "archivedAt"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
  | "runtime"
  | "remoteWorking"
  | "latestRun"
  | "updatedAt"
> & {
  readonly blockedOnThreadWait?: boolean | undefined;
  readonly delegatedFrom?: EnvironmentThreadShell["delegatedFrom"] | undefined;
  readonly interactionMode?: EnvironmentThreadShell["interactionMode"] | undefined;
  readonly hasActionableProposedPlan?: boolean | undefined;
  readonly pendingGuestMessageCount?: number | undefined;
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly source?: { readonly tags?: ReadonlyArray<string> | undefined } | undefined;
};

function parentOfTask(shell: ThreadShellForDispatchedTasks) {
  if (
    shell.archivedAt !== null ||
    shell.lineage.relationshipToParent !== "subagent" ||
    shell.lineage.sideChat ||
    shell.tags?.includes(T4_BOT_CONSULT_THREAD_TAG) ||
    shell.source?.tags?.includes(T4_BOT_CONSULT_THREAD_TAG)
  )
    return null;
  return shell.lineage.parentThreadId;
}

// Credit local descendants to the receiving Bot. A remote caller owns only its wait.
export function indexBotWork(shells: readonly ThreadShellForDispatchedTasks[]) {
  const work = new Map<string, LiveDuty>();
  const byKey = new Map(
    shells.map((shell) => [
      scopedThreadKey({ environmentId: shell.environmentId, threadId: shell.id }),
      shell,
    ]),
  );
  for (const shell of shells) {
    if (
      shell.archivedAt !== null ||
      shell.tags?.includes(T4_BOT_CONSULT_THREAD_TAG) ||
      shell.source?.tags?.includes(T4_BOT_CONSULT_THREAD_TAG)
    )
      continue;
    const status = deriveShellTaskStatus(shell);
    if (status !== "blocked" && status !== "working") continue;
    const activity = status === "working" ? "working" : "waiting";
    const mark = (threadId: ThreadId) => {
      const key = scopedThreadKey({ environmentId: shell.environmentId, threadId });
      if (activity === "working" || !work.has(key)) work.set(key, activity);
      return key;
    };
    mark(shell.id);
    let parentId = parentOfTask(shell);
    for (let hop = 0; hop < 8 && parentId; hop++) {
      const parent = byKey.get(mark(parentId));
      parentId = parent ? parentOfTask(parent) : null;
    }
  }
  return work;
}

export function withoutBotRoots<T extends { environmentId: EnvironmentId; id: ThreadId }>(
  threads: readonly T[],
  roots: ReadonlySet<string>,
): readonly T[] {
  return roots.size
    ? threads.filter(
        ({ environmentId, id }) => !roots.has(scopedThreadKey({ environmentId, threadId: id })),
      )
    : threads;
}

function deriveShellTaskStatus(shell: ThreadShellForDispatchedTasks): BotDispatchedTaskStatus {
  if (taskIsWaiting(shell) || shell.latestRun?.status === "waiting") return "blocked";
  if (
    shell.latestRun?.status === "queued" &&
    !(shell.runtime?.activeRunId && shell.runtime.activeRunId !== shell.latestRun.runId)
  )
    return "blocked";
  if (isExecutingTaskRun(shell.latestRun?.status)) return "working";
  if (
    isThreadWorking({
      ...shell,
      interactionMode: shell.interactionMode ?? "default",
      hasActionableProposedPlan: shell.hasActionableProposedPlan ?? false,
      pendingGuestMessageCount: shell.pendingGuestMessageCount ?? 0,
    })
  ) {
    return "working";
  }
  if (shell.runtime?.status === "failed" || shell.latestRun?.status === "failed") {
    return "failed";
  }
  if (shell.latestRun?.status === "cancelled" || shell.latestRun?.status === "interrupted") {
    return "cancelled";
  }
  return "completed";
}

function mapPeerTaskState(state: T4BotDispatchedPeerTask["state"]): BotDispatchedTaskStatus {
  switch (state) {
    case "dispatching":
    case "working":
      return "working";
    case "blocked":
      return "blocked";
    case "completed":
      return "completed";
    case "failed":
    case "dispatch_refused":
    case "expired":
      return "failed";
    case "cancelled":
    case "redirected":
      return "cancelled";
  }
}

function statusSortRank(status: BotDispatchedTaskStatus): number {
  switch (status) {
    case "blocked":
      return 0;
    case "working":
      return 1;
    case "failed":
      return 2;
    case "completed":
      return 3;
    case "cancelled":
      return 4;
  }
}

function isSubagentDescendantOfBot(
  shell: ThreadShellForDispatchedTasks,
  botThreadId: ThreadId,
  localShellsById: ReadonlyMap<ThreadId, ThreadShellForDispatchedTasks>,
): boolean {
  let current: ThreadShellForDispatchedTasks | undefined = shell;
  for (let hop = 0; hop < 8 && current !== undefined; hop++) {
    const parentId = parentOfTask(current);
    if (!parentId) return false;
    if (parentId === botThreadId) return true;
    current = localShellsById.get(parentId);
  }
  return false;
}

export function collectBotDispatchedTasks(input: {
  readonly botEnvironmentId: EnvironmentId;
  readonly botThreadId: ThreadId;
  readonly peerTasks: ReadonlyArray<T4BotDispatchedPeerTask>;
  readonly threadShells: Iterable<ThreadShellForDispatchedTasks>;
  readonly resolveEnvironmentLabel: (environmentId: EnvironmentId) => string;
}): ReadonlyArray<UnifiedBotDispatchedTask> {
  const allShells = [...input.threadShells];
  const localShellsById = new Map<ThreadId, ThreadShellForDispatchedTasks>();
  for (const shell of allShells) {
    if (shell.environmentId === input.botEnvironmentId) {
      localShellsById.set(shell.id, shell);
    }
  }

  const byScopedTarget = new Map<string, UnifiedBotDispatchedTask>();

  for (const shell of allShells) {
    if (shell.archivedAt !== null) continue;
    if (
      shell.tags?.includes(T4_BOT_CONSULT_THREAD_TAG) ||
      shell.source?.tags?.includes(T4_BOT_CONSULT_THREAD_TAG)
    ) {
      continue;
    }
    if (shell.environmentId === input.botEnvironmentId && shell.id === input.botThreadId) {
      continue;
    }
    const isLocalChild =
      shell.environmentId === input.botEnvironmentId &&
      isSubagentDescendantOfBot(shell, input.botThreadId, localShellsById);
    const isRemoteChild =
      shell.delegatedFrom != null &&
      shell.delegatedFrom.environmentId === input.botEnvironmentId &&
      shell.delegatedFrom.threadId === input.botThreadId;
    if (!isLocalChild && !isRemoteChild) continue;

    const key = scopedThreadKey({ environmentId: shell.environmentId, threadId: shell.id });
    byScopedTarget.set(key, {
      key,
      targetEnvironmentId: shell.environmentId,
      targetEnvironmentLabel: input.resolveEnvironmentLabel(shell.environmentId),
      targetThreadId: shell.id,
      title: shell.title,
      kind:
        isRemoteChild && shell.environmentId !== input.botEnvironmentId
          ? "remote_delegate"
          : "subagent",
      status: deriveShellTaskStatus(shell),
      round: null,
      resumeHint: null,
      updatedAt: shell.latestRun?.completedAt ?? shell.updatedAt,
    });
  }

  for (const task of input.peerTasks) {
    if (task.botThreadId !== input.botThreadId) continue;
    const key = scopedThreadKey({
      environmentId: input.botEnvironmentId,
      threadId: task.targetThreadId,
    });
    const existing = byScopedTarget.get(key);
    const peerStatus = mapPeerTaskState(task.state);
    const mergedStatus =
      existing && statusSortRank(existing.status) < statusSortRank(peerStatus)
        ? existing.status
        : peerStatus;
    byScopedTarget.set(key, {
      key,
      targetEnvironmentId: input.botEnvironmentId,
      targetEnvironmentLabel: input.resolveEnvironmentLabel(input.botEnvironmentId),
      targetThreadId: task.targetThreadId,
      title: task.targetTitle ?? existing?.title ?? task.targetThreadId,
      kind: "peer_dispatch",
      status: mergedStatus,
      round: task.round,
      resumeHint: task.resumeHint,
      updatedAt:
        existing && existing.updatedAt > task.updatedAt ? existing.updatedAt : task.updatedAt,
    });
  }

  return [...byScopedTarget.values()]
    .sort((left, right) => {
      const rankDiff = statusSortRank(left.status) - statusSortRank(right.status);
      if (rankDiff !== 0) return rankDiff;
      return right.updatedAt.localeCompare(left.updatedAt);
    })
    .slice(0, T4_BOT_DISPATCHED_TASKS_LIMIT);
}
