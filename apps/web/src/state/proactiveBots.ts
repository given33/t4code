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
  type EnvironmentId,
  type T4Bot,
  type T4BotInboxItem,
  type T4BotSentinel,
  type ThreadId,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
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
