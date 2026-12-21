import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  aggregateProactiveBotsAcrossEnvironments,
  createProactiveBotsEnvironmentAtoms,
  EMPTY_BOT_INBOX,
  EMPTY_BOT_SENTINELS,
  EMPTY_PROACTIVE_BOTS_STATE,
  type AggregatedProactiveBotsSummary,
  type EnvironmentProactiveBotsState,
} from "@t3tools/client-runtime/t4/proactive-bots";
import {
  AuthOrchestrationReadScope,
  resolveEnvironmentLabel,
  type EnvironmentId,
  type T4Bot,
  type T4BotInboxItem,
  type T4BotSentinel,
  type ThreadId,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentServerConfigsAtom } from "./server";
import { environmentSession, sessionHasScope } from "./session";
import { workspaceConnections } from "./workspace";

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

export const environmentProactiveBotsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): EnvironmentProactiveBotsState => {
    const connected = get(workspaceConnections.environmentsAtom).some(
      (environment) =>
        environment.environmentId === environmentId &&
        environment.isEnabled &&
        environment.connectionState === "connected",
    );
    if (!connected) return EMPTY_PROACTIVE_BOTS_STATE;
    if (!get(environmentSupportsProactiveBotsAtom(environmentId))) {
      return EMPTY_PROACTIVE_BOTS_STATE;
    }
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
