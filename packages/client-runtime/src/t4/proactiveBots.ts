import {
  deriveBotMonogram,
  pickDefaultBotAvatarColor,
  T4_BOT_AVATAR_COLORS,
  T4_BOT_CONSULT_THREAD_TAG,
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
  type T4BotSentinel,
} from "@t3tools/contracts/t4/bot";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Stream from "effect/Stream";
import type * as Atom from "effect/reactivity/Atom";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { scopedThreadKey } from "../environment/scoped.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "../state/runtime.ts";
import { isThreadWorking } from "../state/threadInbox.ts";

export interface EnvironmentProactiveBotsState {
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

export function compareBotInboxPriority(a: T4BotInboxItem, b: T4BotInboxItem): number {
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
    .filter((item) => item.resolutionStatus === "open")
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
    openInboxByThreadId: inboxGrouped,
    openInbox,
    quietChecksByThreadId: quietGrouped,
    dispatchedTasksByThreadId: dispatchedGrouped,
  };
}

export function createProactiveBotsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    subscribe: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-subscription:proactive-bots",
      tag: WS_METHODS.botsSubscribe,
      idleTtlMs: 5_000,
      transform: (stream) =>
        stream.pipe(
          Stream.scan(() => EMPTY_PROACTIVE_BOTS_STATE, applyBotEventForEnvironment),
          Stream.drop(1),
        ),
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

export {
  deriveBotMonogram,
  pickDefaultBotAvatarColor,
  T4_BOT_AVATAR_COLORS,
  type T4BotAvatar,
  type T4BotAvatarColor,
};

export function isBotGlobalScope(bot: Pick<T4Bot, "assignedProjectIds">): boolean {
  return bot.assignedProjectIds.length === 0;
}

export function botGovernsProject(
  bot: Pick<T4Bot, "assignedProjectIds">,
  projectId: ProjectId,
): boolean {
  return bot.assignedProjectIds.includes(projectId);
}

/**
 * Checks whether a Bot should be visible when filtering by a set of scoped project IDs.
 * Global Bots (0 assigned projects) stay visible alongside matching single/multi-project Bots.
 */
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
  if (bot.assignedProjectIds.length === 0 || titles.length === 0) {
    return resolve(msg("Global"));
  }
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

export function isBotNoUpdateToolName(toolName: string | null | undefined): boolean {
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

export interface QuietTimelineTurnItemView {
  readonly runId?: string | null | undefined;
  readonly type: string;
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

  for (const projected of input.turnItems) {
    const { item } = projected;
    if (!item.runId) continue;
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

  const { quietRunIds: checkRunIds } = collectQuietBotRunAndMessageIds(input.quietChecks);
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

  const wakePromptRunIds = new Set<string>();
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
  readonly delegatedFrom?: EnvironmentThreadShell["delegatedFrom"] | undefined;
  readonly interactionMode?: EnvironmentThreadShell["interactionMode"] | undefined;
  readonly hasActionableProposedPlan?: boolean | undefined;
  readonly pendingGuestMessageCount?: number | undefined;
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly source?: { readonly tags?: ReadonlyArray<string> | undefined } | undefined;
};

function deriveShellTaskStatus(shell: ThreadShellForDispatchedTasks): BotDispatchedTaskStatus {
  if (
    shell.hasPendingApprovals ||
    shell.hasPendingUserInput ||
    shell.pendingSubagentRequest !== null
  ) {
    return "blocked";
  }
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
    if (
      current.lineage.relationshipToParent !== "subagent" ||
      current.lineage.parentThreadId === null ||
      current.lineage.sideChat === true
    ) {
      return false;
    }
    if (current.lineage.parentThreadId === botThreadId) {
      return true;
    }
    current = localShellsById.get(current.lineage.parentThreadId);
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
