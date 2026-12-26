import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  aggregateProactiveBotsAcrossEnvironments,
  collectBotDispatchedTasks,
  createProactiveBotsEnvironmentAtoms,
  EMPTY_BOT_DISPATCHED_TASKS,
  EMPTY_BOT_INBOX,
  EMPTY_BOT_QUIET_CHECKS,
  EMPTY_BOT_SENTINELS,
  EMPTY_PROACTIVE_BOTS_STATE,
  resolveBotReachableEnvironmentIds,
  type AggregatedProactiveBotsSummary,
  type EnvironmentProactiveBotsState,
  type UnifiedBotDispatchedTask,
} from "@t3tools/client-runtime/t4/proactive-bots";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { classifyIdentitiesRealm } from "@t3tools/contracts/t4/realm";
import { isProviderNativeSubagentThread } from "@t3tools/contracts/orchestrationV2";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  T4Bot,
  T4BotDispatchedPeerTask,
  T4BotInboxItem,
  T4BotQuietCheck,
  T4BotSentinel,
} from "@t3tools/contracts/t4/bot";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { useBotSheetStore } from "../components/t4/bots/botSheetStore";
import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readProjects, useProjects, useQuietThreadShells } from "./entities";
import { useEnvironments } from "./environments";
import { environmentServerConfigsAtom } from "./server";
import { environmentSession, sessionHasScope } from "./session";

export const proactiveBotsEnvironment = createProactiveBotsEnvironmentAtoms(connectionAtomRuntime);

export const environmentSupportsProactiveBotsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): boolean => {
    const config = get(environmentServerConfigsAtom).get(environmentId);
    return config?.environment.capabilities.proactiveBots === true;
  }).pipe(Atom.withLabel(`web:supports-proactive-bots:${environmentId}`)),
);

export function useEnvironmentSupportsProactiveBots(environmentId: EnvironmentId): boolean {
  return useAtomValue(environmentSupportsProactiveBotsAtom(environmentId));
}

function readEnvironmentSupportsProactiveBots(environmentId: EnvironmentId): boolean {
  return appAtomRegistry.get(environmentSupportsProactiveBotsAtom(environmentId));
}

export function readThreadBot(environmentId: EnvironmentId, threadId: ThreadId): T4Bot | null {
  return appAtomRegistry.get(threadBotAtom(scopedThreadKey({ environmentId, threadId })));
}

export function canConfigureThreadBot(thread: EnvironmentThreadShell): boolean {
  return (
    thread.lineage === null &&
    !isProviderNativeSubagentThread(thread.source) &&
    readEnvironmentSupportsProactiveBots(thread.environmentId)
  );
}

export function openBotDutySheetForThread(thread: EnvironmentThreadShell): void {
  const project = readProjects().find(
    (candidate) =>
      candidate.environmentId === thread.environmentId && candidate.id === thread.projectId,
  );
  useBotSheetStore.getState().openDutySheet({
    environmentId: thread.environmentId,
    threadId: thread.id,
    projectId: thread.projectId,
    projectHint: project?.repositoryIdentity?.canonicalKey ?? project?.title ?? null,
    threadTitle: thread.title,
  });
}

export const environmentProactiveBotsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): EnvironmentProactiveBotsState => {
    if (!get(environmentSupportsProactiveBotsAtom(environmentId))) {
      return EMPTY_PROACTIVE_BOTS_STATE;
    }
    const connection = AsyncResult.getOrElse(
      get(environmentCatalog.stateAtom(environmentId)),
      () => null,
    );
    if (connection?.phase !== "connected") return EMPTY_PROACTIVE_BOTS_STATE;
    if (
      !sessionHasScope(
        get(environmentSession.sessionStateAtom(environmentId)),
        AuthOrchestrationReadScope,
      )
    ) {
      return EMPTY_PROACTIVE_BOTS_STATE;
    }
    return AsyncResult.getOrElse(
      get(proactiveBotsEnvironment.subscribe({ environmentId, input: undefined })),
      () => EMPTY_PROACTIVE_BOTS_STATE,
    );
  }).pipe(Atom.withLabel(`web:proactive-bots:${environmentId}`)),
);

export const threadBotAtom = Atom.family((scopedKey: string) => {
  const ref = parseScopedThreadKey(scopedKey);
  return Atom.make((get): T4Bot | null => {
    if (ref === null) return null;
    return (
      get(environmentProactiveBotsAtom(ref.environmentId)).botsByThreadId.get(ref.threadId) ?? null
    );
  }).pipe(Atom.withLabel(`web:thread-bot:${scopedKey}`));
});

export const threadBotSentinelsAtom = Atom.family((scopedKey: string) => {
  const ref = parseScopedThreadKey(scopedKey);
  return Atom.make((get): ReadonlyArray<T4BotSentinel> => {
    if (ref === null) return EMPTY_BOT_SENTINELS;
    return (
      get(environmentProactiveBotsAtom(ref.environmentId)).sentinelsByThreadId.get(ref.threadId) ??
      EMPTY_BOT_SENTINELS
    );
  }).pipe(Atom.withLabel(`web:thread-bot-sentinels:${scopedKey}`));
});

export const threadBotOpenInboxAtom = Atom.family((scopedKey: string) => {
  const ref = parseScopedThreadKey(scopedKey);
  return Atom.make((get): ReadonlyArray<T4BotInboxItem> => {
    if (ref === null) return EMPTY_BOT_INBOX;
    return (
      get(environmentProactiveBotsAtom(ref.environmentId)).openInboxByThreadId.get(ref.threadId) ??
      EMPTY_BOT_INBOX
    );
  }).pipe(Atom.withLabel(`web:thread-bot-open-inbox:${scopedKey}`));
});

export const threadBotQuietChecksAtom = Atom.family((scopedKey: string) => {
  const ref = parseScopedThreadKey(scopedKey);
  return Atom.make((get): ReadonlyArray<T4BotQuietCheck> => {
    if (ref === null) return EMPTY_BOT_QUIET_CHECKS;
    return (
      get(environmentProactiveBotsAtom(ref.environmentId)).quietChecksByThreadId.get(
        ref.threadId,
      ) ?? EMPTY_BOT_QUIET_CHECKS
    );
  }).pipe(Atom.withLabel(`web:thread-bot-quiet-checks:${scopedKey}`));
});

export const threadBotDispatchedPeerTasksAtom = Atom.family((scopedKey: string) => {
  const ref = parseScopedThreadKey(scopedKey);
  return Atom.make((get): ReadonlyArray<T4BotDispatchedPeerTask> => {
    if (ref === null) return EMPTY_BOT_DISPATCHED_TASKS;
    return (
      get(environmentProactiveBotsAtom(ref.environmentId)).dispatchedTasksByThreadId.get(
        ref.threadId,
      ) ?? EMPTY_BOT_DISPATCHED_TASKS
    );
  }).pipe(Atom.withLabel(`web:thread-bot-dispatched-tasks:${scopedKey}`));
});

export function useThreadBot(environmentId: EnvironmentId, threadId: ThreadId): T4Bot | null {
  return useAtomValue(threadBotAtom(scopedThreadKey({ environmentId, threadId })));
}

export function useThreadBotSentinels(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): ReadonlyArray<T4BotSentinel> {
  return useAtomValue(threadBotSentinelsAtom(scopedThreadKey({ environmentId, threadId })));
}

export function useThreadBotOpenInbox(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): ReadonlyArray<T4BotInboxItem> {
  return useAtomValue(threadBotOpenInboxAtom(scopedThreadKey({ environmentId, threadId })));
}

export function useThreadBotQuietChecks(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): ReadonlyArray<T4BotQuietCheck> {
  return useAtomValue(threadBotQuietChecksAtom(scopedThreadKey({ environmentId, threadId })));
}

export function useThreadBotDispatchedTasks(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): ReadonlyArray<UnifiedBotDispatchedTask> {
  const peerTasks = useAtomValue(
    threadBotDispatchedPeerTasksAtom(scopedThreadKey({ environmentId, threadId })),
  );
  const allShells = useQuietThreadShells();
  const { environments } = useEnvironments();
  const labelById = new Map(environments.map((env) => [env.environmentId, env.label]));
  return collectBotDispatchedTasks({
    botEnvironmentId: environmentId,
    botThreadId: threadId,
    peerTasks,
    threadShells: allShells,
    resolveEnvironmentLabel: (envId) => labelById.get(envId) ?? envId,
  });
}

const multiEnvironmentProactiveBotsAtom = Atom.family((filterKey: string) =>
  Atom.make((get) => {
    const ids = filterKey === "" ? [] : (filterKey.split("\u0000") as EnvironmentId[]);
    return ids.map((environmentId) => ({
      environmentId,
      state: get(environmentProactiveBotsAtom(environmentId)),
    }));
  }).pipe(Atom.withLabel(`web:multi-env-proactive-bots:${filterKey}`)),
);

export function useAggregatedProactiveBots(
  selectedEnvironmentId: EnvironmentId | null = null,
): AggregatedProactiveBotsSummary {
  const { environments } = useEnvironments();
  const activeEnvironments = environments.filter(
    (env) =>
      env.entry?.enabled !== false &&
      env.entry?.unsupportedReason === undefined &&
      (selectedEnvironmentId === null || env.environmentId === selectedEnvironmentId),
  );
  const filterKey = activeEnvironments.map((env) => env.environmentId).join("\u0000");
  const states = useAtomValue(multiEnvironmentProactiveBotsAtom(filterKey));
  const labelById = new Map(activeEnvironments.map((env) => [env.environmentId, env.label]));

  return aggregateProactiveBotsAcrossEnvironments(
    states.map((entry) => ({
      environmentId: entry.environmentId,
      environmentLabel: labelById.get(entry.environmentId) ?? entry.environmentId,
      state: entry.state,
    })),
  );
}

export interface ScopedBotRecord {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly reachableEnvironmentIds: ReadonlyArray<EnvironmentId>;
  readonly extraEnvironmentLabels: ReadonlyArray<string>;
  readonly repoCanonicalKeys: ReadonlySet<string>;
  readonly threadKey: string;
  readonly bot: T4Bot;
  readonly sentinels: ReadonlyArray<T4BotSentinel>;
  readonly openInbox: ReadonlyArray<T4BotInboxItem>;
  readonly urgentInbox: ReadonlyArray<T4BotInboxItem>;
}

export interface ScopedBotsIndex {
  readonly botsByThreadKey: ReadonlyMap<string, ScopedBotRecord>;
  readonly allBots: ReadonlyArray<ScopedBotRecord>;
  readonly actionableCount: number;
}

export function useScopedBotsIndex(): ScopedBotsIndex {
  const { environments } = useEnvironments();
  const allProjects = useProjects();
  const activeEnvironments = environments.filter(
    (env) => env.entry?.enabled !== false && env.entry?.unsupportedReason === undefined,
  );
  const filterKey = activeEnvironments.map((env) => env.environmentId).join("\u0000");
  const states = useAtomValue(multiEnvironmentProactiveBotsAtom(filterKey));
  const labelById = new Map(activeEnvironments.map((env) => [env.environmentId, env.label]));
  const enabledEnvIds = new Set(activeEnvironments.map((env) => env.environmentId));

  const projectByScopedKey = new Map(
    allProjects.map((project) => [`${project.environmentId}:${project.id}`, project]),
  );
  const envIdsByCanonicalKey = new Map<string, Set<EnvironmentId>>();
  for (const project of allProjects) {
    if (!enabledEnvIds.has(project.environmentId) || project.archivedAt !== null) continue;
    if (classifyIdentitiesRealm([project.repositoryIdentity]) === "company") continue;
    const canonicalKey = project.repositoryIdentity?.canonicalKey;
    if (!canonicalKey) continue;
    const bucket = envIdsByCanonicalKey.get(canonicalKey);
    if (bucket) bucket.add(project.environmentId);
    else envIdsByCanonicalKey.set(canonicalKey, new Set([project.environmentId]));
  }

  const botsByThreadKey = new Map<string, ScopedBotRecord>();
  const allBots: ScopedBotRecord[] = [];
  let actionableCount = 0;

  for (const entry of states) {
    const environmentLabel = labelById.get(entry.environmentId) ?? entry.environmentId;
    for (const bot of entry.state.botsByThreadId.values()) {
      const threadKey = scopedThreadKey({
        environmentId: entry.environmentId,
        threadId: bot.threadId,
      });
      const sentinels = entry.state.sentinelsByThreadId.get(bot.threadId) ?? EMPTY_BOT_SENTINELS;
      const openInbox = entry.state.openInboxByThreadId.get(bot.threadId) ?? EMPTY_BOT_INBOX;
      const urgentInbox = openInbox.filter((item) => item.level !== "digest");
      actionableCount += urgentInbox.length;

      const repoCanonicalKeys = new Set<string>();
      const sameRepoEnvIds: EnvironmentId[] = [];
      let hasCompanyRepo = false;
      for (const projectId of bot.assignedProjectIds) {
        const proj = projectByScopedKey.get(`${entry.environmentId}:${projectId}`);
        if (!proj) continue;
        if (classifyIdentitiesRealm([proj.repositoryIdentity]) === "company") {
          hasCompanyRepo = true;
        }
        const canonical = proj.repositoryIdentity?.canonicalKey;
        if (canonical) {
          repoCanonicalKeys.add(canonical);
          for (const candidateEnvId of envIdsByCanonicalKey.get(canonical) ?? []) {
            sameRepoEnvIds.push(candidateEnvId);
          }
        }
      }

      const reachableEnvironmentIds = hasCompanyRepo
        ? [entry.environmentId]
        : resolveBotReachableEnvironmentIds(
            entry.environmentId,
            {
              peerEnvironmentIds: bot.peerEnvironmentIds.filter((id) => enabledEnvIds.has(id)),
            },
            sameRepoEnvIds,
          );
      const extraEnvironmentLabels = reachableEnvironmentIds
        .filter((id) => id !== entry.environmentId)
        .map((id) => labelById.get(id) ?? id);

      const record: ScopedBotRecord = {
        environmentId: entry.environmentId,
        environmentLabel,
        reachableEnvironmentIds,
        extraEnvironmentLabels,
        repoCanonicalKeys,
        threadKey,
        bot,
        sentinels,
        openInbox,
        urgentInbox,
      };
      botsByThreadKey.set(threadKey, record);
      allBots.push(record);
    }
  }

  allBots.sort((a, b) => {
    const aEnabled = a.bot.enabled ? 0 : 1;
    const bEnabled = b.bot.enabled ? 0 : 1;
    if (aEnabled !== bEnabled) return aEnabled - bEnabled;
    if (a.urgentInbox.length !== b.urgentInbox.length) {
      return b.urgentInbox.length - a.urgentInbox.length;
    }
    return b.bot.updatedAt.localeCompare(a.bot.updatedAt);
  });

  return {
    botsByThreadKey,
    allBots,
    actionableCount,
  };
}
