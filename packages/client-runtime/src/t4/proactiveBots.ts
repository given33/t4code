import {
  deriveBotMonogram,
  type EnvironmentId,
  pickDefaultBotAvatarColor,
  type ProjectId,
  T4_BOT_AVATAR_COLORS,
  type T4Bot,
  type T4BotAutonomyLevel,
  type T4BotAvatarColor,
  type T4BotEvent,
  type T4BotInboxItem,
  type T4BotInboxLevel,
  type T4BotSentinel,
  type ThreadId,
  WS_METHODS,
} from "@t3tools/contracts";
import * as Stream from "effect/Stream";
import type { Atom } from "effect/reactivity";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { scopedThreadKey } from "../environment/scoped.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "../state/runtime.ts";

export interface EnvironmentProactiveBotsState {
  readonly botsByThreadId: ReadonlyMap<ThreadId, T4Bot>;
  readonly sentinelsByThreadId: ReadonlyMap<ThreadId, ReadonlyArray<T4BotSentinel>>;
  readonly openInboxByThreadId: ReadonlyMap<ThreadId, ReadonlyArray<T4BotInboxItem>>;
  readonly openInbox: ReadonlyArray<T4BotInboxItem>;
}

export const EMPTY_BOT_SENTINELS: ReadonlyArray<T4BotSentinel> = [];
export const EMPTY_BOT_INBOX: ReadonlyArray<T4BotInboxItem> = [];
export const EMPTY_PROACTIVE_BOTS_STATE: EnvironmentProactiveBotsState = {
  botsByThreadId: new Map(),
  sentinelsByThreadId: new Map(),
  openInboxByThreadId: new Map(),
  openInbox: EMPTY_BOT_INBOX,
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
  if (bots.length === 0 && sentinels.length === 0 && inbox.length === 0) {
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

  return {
    botsByThreadId,
    sentinelsByThreadId: sentinelsGrouped,
    openInboxByThreadId: inboxGrouped,
    openInbox,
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
