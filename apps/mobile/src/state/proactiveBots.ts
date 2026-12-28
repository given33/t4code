import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { environmentPresentations } from "./presentation";
import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
import * as Runtime from "../lib/runtime";
import { observeBotRoster, type RosterUpdate, type BotContact } from "../persistence/botRoster";
import type { BotDutyTab } from "@t3tools/client-runtime/t4/proactive-bots";
import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { quietThreadShellList } from "@t3tools/client-runtime/state/threads";
import {
  botDutyStatus,
  indexBotWork,
  type BotDutyStatus,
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
  type ScopedBotInboxCard,
  type UnifiedBotDispatchedTask,
} from "@t3tools/client-runtime/t4/proactive-bots";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { classifyIdentitiesRealm } from "@t3tools/contracts/t4/realm";
import { resolveEnvironmentLabel } from "@t3tools/contracts/server";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  T4Bot,
  T4BotDispatchedPeerTask,
  T4BotInboxItem,
  T4BotQuietCheck,
  T4BotSentinel,
} from "@t3tools/contracts/t4/bot";
import * as Atom from "effect/reactivity/Atom";
import { useSyncExternalStore } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentProjects } from "./projects";
import { environmentServerConfigsAtom } from "./server";
import { environmentSession, sessionHasScope } from "./session";
import { environmentThreadShells } from "./threads";
import { workspaceConnections } from "./workspace";

const quietBotThreadShellsAtom = quietThreadShellList(environmentThreadShells.threadShellsAtom);

export const pendingBotDutyAtom = Atom.make<{
  readonly threadKey: string;
  readonly tab?: BotDutyTab;
} | null>(null).pipe(Atom.withLabel("mobile:pending-bot-duty"));

export const mobileHireBotSheetOpenAtom = Atom.make<boolean>(false).pipe(
  Atom.withLabel("mobile:hire-bot-sheet-open"),
);

export const proactiveBotsEnvironment = createProactiveBotsEnvironmentAtoms(connectionAtomRuntime);

export const environmentSupportsProactiveBotsAtom = Atom.family(
  (environmentId: EnvironmentId | null) =>
    Atom.make((get): boolean => {
      if (environmentId === null) return false;
      const config = get(environmentServerConfigsAtom).get(environmentId);
      return config?.environment.capabilities.proactiveBots === true;
    }).pipe(Atom.withLabel(`mobile:supports-proactive-bots:${environmentId ?? "none"}`)),
);

export function useEnvironmentSupportsProactiveBots(environmentId: EnvironmentId | null): boolean {
  return useAtomValue(environmentSupportsProactiveBotsAtom(environmentId));
}

type RosterSource = "pending" | "clear" | EnvironmentProactiveBotsState;
const rosterSource = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): RosterSource => {
    const host = get(workspaceConnections.environmentsAtom).find(
      (e) => e.environmentId === environmentId,
    );
    // A blocked handshake never produces a new session. The previous session may
    // still grant read access while the transport has already revoked it.
    if (
      !host?.isEnabled ||
      host.awaitingApproval ||
      host.connectionState === "unsupported" ||
      host.connectionState === "error" ||
      get(environmentPresentations.connectionAtom(environmentId))?.signInMissing
    )
      return "clear";
    const session = get(environmentSession.sessionStateAtom(environmentId));
    if (sessionDeniesScope(session, AuthOrchestrationReadScope)) return "clear";
    const connected = host.connectionState === "connected";
    if (!connected && (host.connectionState !== "reconnecting" || host.isExpectedOffline))
      return "pending";
    const config = get(environmentServerConfigsAtom).get(environmentId);
    if (config && config.environment.capabilities.proactiveBots !== true) return "clear";
    const last = Option.getOrNull(get.self<RosterSource>());
    const previous = last && typeof last !== "string" ? last : null;
    const liveAccess = connected && config && sessionHasScope(session, AuthOrchestrationReadScope);
    if (!liveAccess && !previous) return "pending";
    const live = get(proactiveBotsEnvironment.subscribe({ environmentId, input: undefined }));
    if (live._tag === "Failure") return "clear";
    if (liveAccess && live._tag === "Success" && !live.value.retrying) return live.value;
    if (!previous) return "pending";
    return previous.retrying ? previous : { ...previous, retrying: true };
  }),
);

export const environmentProactiveBotsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): EnvironmentProactiveBotsState => {
    const source = get(rosterSource(environmentId));
    return typeof source === "string" ? EMPTY_PROACTIVE_BOTS_STATE : source;
  }).pipe(Atom.withLabel(`mobile:proactive-bots:${environmentId}`)),
);

export const threadBotAtom = Atom.family((scopedKey: string) => {
  const ref = parseScopedThreadKey(scopedKey);
  return Atom.make((get): T4Bot | null => {
    if (ref === null) return null;
    return (
      get(environmentProactiveBotsAtom(ref.environmentId)).botsByThreadId.get(ref.threadId) ?? null
    );
  }).pipe(Atom.withLabel(`mobile:thread-bot:${scopedKey}`));
});

export const threadBotSentinelsAtom = Atom.family((scopedKey: string) => {
  const ref = parseScopedThreadKey(scopedKey);
  return Atom.make((get): ReadonlyArray<T4BotSentinel> => {
    if (ref === null) return EMPTY_BOT_SENTINELS;
    return (
      get(environmentProactiveBotsAtom(ref.environmentId)).sentinelsByThreadId.get(ref.threadId) ??
      EMPTY_BOT_SENTINELS
    );
  }).pipe(Atom.withLabel(`mobile:thread-bot-sentinels:${scopedKey}`));
});

export const threadBotOpenInboxAtom = Atom.family((scopedKey: string) => {
  const ref = parseScopedThreadKey(scopedKey);
  return Atom.make((get): ReadonlyArray<T4BotInboxItem> => {
    if (ref === null) return EMPTY_BOT_INBOX;
    return (
      get(environmentProactiveBotsAtom(ref.environmentId)).openInboxByThreadId.get(ref.threadId) ??
      EMPTY_BOT_INBOX
    );
  }).pipe(Atom.withLabel(`mobile:thread-bot-open-inbox:${scopedKey}`));
});

export const threadBotReceivedTasksAtom = proactiveBotsEnvironment.receivedTasksByThread(
  environmentServerConfigsAtom,
  threadBotAtom,
);

export const threadBotQuietChecksAtom = Atom.family((scopedKey: string) => {
  const ref = parseScopedThreadKey(scopedKey);
  return Atom.make((get): ReadonlyArray<T4BotQuietCheck> => {
    if (ref === null) return EMPTY_BOT_QUIET_CHECKS;
    return (
      get(environmentProactiveBotsAtom(ref.environmentId)).quietChecksByThreadId.get(
        ref.threadId,
      ) ?? EMPTY_BOT_QUIET_CHECKS
    );
  }).pipe(Atom.withLabel(`mobile:thread-bot-quiet-checks:${scopedKey}`));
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
  }).pipe(Atom.withLabel(`mobile:thread-bot-dispatched-tasks:${scopedKey}`));
});

export const botWorkAtom = Atom.make((get) => indexBotWork(get(quietBotThreadShellsAtom)));

export function useBotDutyStatus(environmentId: EnvironmentId, bot: T4Bot | null, pending: number) {
  const key = bot ? scopedThreadKey({ environmentId, threadId: bot.threadId }) : "";
  const activity = useAtomValue(botWorkAtom, (work) => work.get(key));
  const dispatched = useAtomValue(threadBotDispatchedPeerTasksAtom(key));
  return bot ? botDutyStatus(bot, pending, activity, dispatched) : "armed";
}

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
  const allShells = useAtomValue(quietBotThreadShellsAtom);
  const connected = useAtomValue(workspaceConnections.environmentsAtom);
  const configs = useAtomValue(environmentServerConfigsAtom);
  const labelById = new Map(
    connected.map((env) => [
      env.environmentId,
      resolveEnvironmentLabel(configs.get(env.environmentId) ?? null, env.environmentLabel),
    ]),
  );
  return collectBotDispatchedTasks({
    botEnvironmentId: environmentId,
    botThreadId: threadId,
    peerTasks,
    threadShells: allShells,
    resolveEnvironmentLabel: (envId) => labelById.get(envId) ?? envId,
  });
}

let mobileRevealedQuietThreadKeys: ReadonlySet<string> = new Set<string>();
const mobileRevealedQuietListeners = new Set<() => void>();

function subscribeMobileRevealedQuiet(listener: () => void): () => void {
  mobileRevealedQuietListeners.add(listener);
  return () => mobileRevealedQuietListeners.delete(listener);
}

export function toggleMobileRevealQuietBotTurns(threadKey: string): void {
  const next = new Set(mobileRevealedQuietThreadKeys);
  if (next.has(threadKey)) next.delete(threadKey);
  else next.add(threadKey);
  mobileRevealedQuietThreadKeys = next;
  for (const listener of mobileRevealedQuietListeners) listener();
}

export function useIsBotQuietTurnsRevealed(threadKey: string): boolean {
  const set = useSyncExternalStore(
    subscribeMobileRevealedQuiet,
    () => mobileRevealedQuietThreadKeys,
    () => mobileRevealedQuietThreadKeys,
  );
  return threadKey !== "" && set.has(threadKey);
}

const multiEnvironmentProactiveBotsAtom = Atom.family((filterKey: string) =>
  Atom.make((get) => {
    const selectedSet =
      filterKey === "" ? null : new Set(filterKey.split("\u0000") as EnvironmentId[]);
    const configs = get(environmentServerConfigsAtom);
    const connected = get(workspaceConnections.environmentsAtom).filter(
      (environment) =>
        environment.isEnabled &&
        environment.connectionState === "connected" &&
        (selectedSet === null || selectedSet.has(environment.environmentId)),
    );
    return aggregateProactiveBotsAcrossEnvironments(
      connected.map((environment) => {
        const serverConfig = configs.get(environment.environmentId) ?? null;
        return {
          environmentId: environment.environmentId,
          environmentLabel: resolveEnvironmentLabel(serverConfig, environment.environmentLabel),
          state: get(environmentProactiveBotsAtom(environment.environmentId)),
        };
      }),
    );
  }).pipe(Atom.withLabel(`mobile:multi-env-proactive-bots:${filterKey}`)),
);

export function useAggregatedProactiveBots(
  selectedEnvironmentIds: ReadonlyArray<EnvironmentId> = [],
): AggregatedProactiveBotsSummary {
  const filterKey =
    selectedEnvironmentIds.length === 0 ? "" : [...selectedEnvironmentIds].sort().join("\u0000");
  return useAtomValue(multiEnvironmentProactiveBotsAtom(filterKey));
}

export interface MobileScopedBotRecord {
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
  readonly dutyStatus: BotDutyStatus;
}

const rosterRuntime = Atom.runtime(Runtime.layer);
const savedRoster = Atom.family((environmentId: EnvironmentId) =>
  rosterRuntime.atom((get) =>
    observeBotRoster(
      environmentId,
      get.stream(rosterSource(environmentId)).pipe(
        Stream.filter((source) => typeof source === "string" || !source.retrying),
        Stream.map((source): RosterUpdate =>
          typeof source === "string" ? source : [...source.botsByThreadId.values()],
        ),
      ),
    ),
  ),
);

export const mobileRosterAtom = Atom.make((get) => {
  let ready = true;
  const cached: {
    environmentId: EnvironmentId;
    environmentLabel: string;
    card: BotContact;
    offline: boolean;
  }[] = [];
  const pending: string[] = [];
  const configs = get(environmentServerConfigsAtom);
  for (const host of get(workspaceConnections.environmentsAtom)) {
    const { environmentId } = host;
    const source = get(rosterSource(environmentId));
    const saved = get(savedRoster(environmentId));
    if (source !== "pending" || !host.isEnabled) continue;
    if (saved._tag === "Initial") ready = false;
    const environmentLabel = resolveEnvironmentLabel(
      configs.get(environmentId) ?? null,
      host.environmentLabel,
    );
    if (!host.isExpectedOffline) pending.push(environmentLabel);
    if (saved._tag === "Success") {
      for (const card of saved.value)
        cached.push({
          environmentId,
          environmentLabel,
          card,
          offline: host.isExpectedOffline === true,
        });
    }
  }
  return { cached, pending, ready };
}).pipe(Atom.withLabel("mobile:bot-roster"));

const rawConnectedProactiveBotsAtom = Atom.make((get) => {
  const configs = get(environmentServerConfigsAtom);
  const hosts = get(workspaceConnections.environmentsAtom).filter(
    (environment) =>
      environment.isEnabled &&
      (environment.connectionState === "connected" ||
        (environment.connectionState === "reconnecting" &&
          !environment.awaitingApproval &&
          !environment.isExpectedOffline)),
  );
  return hosts.map((environment) => {
    const serverConfig = configs.get(environment.environmentId) ?? null;
    return {
      environmentId: environment.environmentId,
      environmentLabel: resolveEnvironmentLabel(serverConfig, environment.environmentLabel),
      reconnecting:
        environment.connectionState === "reconnecting" ||
        get(environmentProactiveBotsAtom(environment.environmentId)).retrying,
      supportsBots: serverConfig?.environment.capabilities.proactiveBots === true,
      state: get(environmentProactiveBotsAtom(environment.environmentId)),
    };
  });
}).pipe(Atom.withLabel("mobile:raw-connected-proactive-bots"));

export const mobileBotRootsAtom = Atom.make((get) => {
  const roots = new Set<string>();
  for (const { environmentId, card } of get(mobileRosterAtom).cached) {
    roots.add(scopedThreadKey({ environmentId, threadId: card.threadId }));
  }
  for (const { environmentId, state } of get(rawConnectedProactiveBotsAtom)) {
    for (const threadId of state.botsByThreadId.keys()) {
      roots.add(scopedThreadKey({ environmentId, threadId }));
    }
  }
  return roots;
});

export function useMobileScopedBotsIndex() {
  const entries = useAtomValue(rawConnectedProactiveBotsAtom);
  const allProjects = useAtomValue(environmentProjects.projectsAtom);

  const labelById = new Map(entries.map((entry) => [entry.environmentId, entry.environmentLabel]));
  const enabledEnvIds = new Set(entries.map((entry) => entry.environmentId));
  const projectByScopedKey = new Map(
    allProjects.map((project) => [`${project.environmentId}:${project.id}`, project]),
  );
  const envIdsByCanonicalKey = new Map<string, Set<EnvironmentId>>();

  for (const project of allProjects) {
    if (!enabledEnvIds.has(project.environmentId) || project.archivedAt !== null) continue;
    if (classifyIdentitiesRealm([project.repositoryIdentity]) === "company") continue;
    const canonical = project.repositoryIdentity?.canonicalKey;
    if (!canonical) continue;
    const bucket = envIdsByCanonicalKey.get(canonical);
    if (bucket) bucket.add(project.environmentId);
    else envIdsByCanonicalKey.set(canonical, new Set([project.environmentId]));
  }

  const work = useAtomValue(botWorkAtom);
  const botsByThreadKey = new Map<string, MobileScopedBotRecord>();
  const allBots: MobileScopedBotRecord[] = [];
  const actionableInbox: ScopedBotInboxCard[] = [];
  const openDigests: ScopedBotInboxCard[] = [];

  for (const entry of entries) {
    for (const bot of entry.state.botsByThreadId.values()) {
      const threadKey = scopedThreadKey({
        environmentId: entry.environmentId,
        threadId: bot.threadId,
      });
      const sentinels = entry.state.sentinelsByThreadId.get(bot.threadId) ?? EMPTY_BOT_SENTINELS;
      const openInbox = entry.state.openInboxByThreadId.get(bot.threadId) ?? EMPTY_BOT_INBOX;
      const urgentInbox = openInbox.filter((item) => item.level !== "digest");
      const digestInbox = openInbox.filter((item) => item.level === "digest");

      for (const item of urgentInbox) {
        actionableInbox.push({
          environmentId: entry.environmentId,
          environmentLabel: entry.environmentLabel,
          botName: bot.name,
          item,
        });
      }
      for (const item of digestInbox) {
        openDigests.push({
          environmentId: entry.environmentId,
          environmentLabel: entry.environmentLabel,
          botName: bot.name,
          item,
        });
      }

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

      const record: MobileScopedBotRecord = {
        environmentId: entry.environmentId,
        environmentLabel: entry.environmentLabel,
        reachableEnvironmentIds,
        extraEnvironmentLabels,
        repoCanonicalKeys,
        threadKey,
        bot,
        sentinels,
        openInbox,
        urgentInbox,
        dutyStatus: botDutyStatus(
          bot,
          urgentInbox.length,
          work.get(threadKey),
          entry.state.dispatchedTasksByThreadId.get(bot.threadId),
        ),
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
    environments: entries.filter((entry) => entry.supportsBots && !entry.reconnecting),
    retryingEnvironments: entries.filter((entry) => entry.reconnecting || entry.state.retrying),
    botsByThreadKey,
    allBots,
    actionableInbox,
    openDigests,
    actionableCount: actionableInbox.length,
  };
}
