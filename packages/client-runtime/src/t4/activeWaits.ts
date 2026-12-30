import type { T4ActiveWait, T4ActiveWaitEvent } from "@t3tools/contracts/t4/activeWait";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Stream from "effect/Stream";
import type * as Atom from "effect/reactivity/Atom";
import { mSource, msg, part, plural } from "gt-i18n";
import type { M } from "gt-i18n";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "../state/runtime.ts";

export type ThreadActiveWaitsMap = ReadonlyMap<ThreadId, ReadonlyArray<T4ActiveWait>>;

export const EMPTY_ACTIVE_WAITS: ReadonlyArray<T4ActiveWait> = [];
export const EMPTY_THREAD_WAITS_MAP: ThreadActiveWaitsMap = new Map();

function sameWait(a: T4ActiveWait, b: T4ActiveWait): boolean {
  if (a === b) return true;
  const keys = Object.keys(a) as Array<keyof T4ActiveWait>;
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => a[key] === b[key]);
}

function sameWaits(a: ReadonlyArray<T4ActiveWait>, b: ReadonlyArray<T4ActiveWait>): boolean {
  if (a === b) return true;
  return a.length === b.length && a.every((wait, index) => sameWait(wait, b[index]!));
}

export function applyActiveWaitEventForEnvironment(
  previous: ThreadActiveWaitsMap,
  event: T4ActiveWaitEvent,
): ThreadActiveWaitsMap {
  if (event.type === "thread_updated") {
    const current = previous.get(event.subscriberThreadId);
    if (event.waits.length === 0) {
      if (current === undefined) return previous;
      const next = new Map(previous);
      next.delete(event.subscriberThreadId);
      return next;
    }
    if (current !== undefined && sameWaits(current, event.waits)) return previous;
    return new Map(previous).set(event.subscriberThreadId, event.waits);
  }

  const grouped = new Map<ThreadId, T4ActiveWait[]>();
  for (const wait of event.waits) {
    const list = grouped.get(wait.subscriberThreadId);
    if (list === undefined) grouped.set(wait.subscriberThreadId, [wait]);
    else list.push(wait);
  }
  let unchanged = grouped.size === previous.size;
  const next = new Map<ThreadId, ReadonlyArray<T4ActiveWait>>();
  for (const [threadId, waits] of grouped) {
    const current = previous.get(threadId);
    if (current !== undefined && sameWaits(current, waits)) {
      next.set(threadId, current);
    } else {
      unchanged = false;
      next.set(threadId, waits);
    }
  }
  return unchanged ? previous : next;
}

export function createActiveWaitsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    subscribe: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-subscription:active-waits",
      tag: WS_METHODS.activeWaitsSubscribe,
      idleTtlMs: 5_000,
      transform: (stream) =>
        stream.pipe(
          Stream.scan(() => EMPTY_THREAD_WAITS_MAP, applyActiveWaitEventForEnvironment),
          // The scan seed is not an authoritative empty server snapshot.
          Stream.drop(1),
        ),
    }),
    unwatch: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:active-waits:unwatch",
      tag: WS_METHODS.activeWaitsUnwatch,
    }),
  };
}

export type ActiveWaitAttentionKind = "ci_approval";

export interface ThreadActiveWaitsSummary {
  readonly count: number;
  readonly ciCount: number;
  readonly needsAttention: boolean;
  readonly attentionKind: ActiveWaitAttentionKind | null;
  readonly primary: T4ActiveWait | null;
}

export function summarizeThreadActiveWaits(
  waits: ReadonlyArray<T4ActiveWait>,
): ThreadActiveWaitsSummary {
  const ciApproval = waits.find((wait) => wait.status === "waiting") ?? null;
  const attentionKind: ActiveWaitAttentionKind | null = ciApproval ? "ci_approval" : null;
  return {
    count: waits.length,
    ciCount: waits.length,
    needsAttention: attentionKind !== null,
    attentionKind,
    primary: ciApproval ?? waits[0] ?? null,
  };
}

function activeWaitCiLabel(wait: T4ActiveWait): string {
  if (wait.workflowName) return wait.workflowName;
  return wait.runId ? `${wait.repository} #${wait.runId}` : wait.repository;
}

export function formatActiveWaitTitle(wait: T4ActiveWait, resolve: M = mSource): string {
  const label = activeWaitCiLabel(wait);
  if (wait.status === "waiting") return resolve(msg`CI waiting for approval: ${{ label }}`);
  if (wait.status === "discovering") return resolve(msg`Looking for CI run: ${{ label }}`);
  return resolve(msg`Waiting on CI: ${{ label }}`);
}

export function formatActiveWaitBadge(
  summary: ThreadActiveWaitsSummary,
  resolve: M = mSource,
): string {
  if (summary.attentionKind === "ci_approval") return resolve(msg("CI approval"));
  if (summary.count === 1 && summary.ciCount === 1) return resolve(msg("Waiting on CI"));
  return resolve(
    msg`${plural({ count: summary.count }, { one: part`Waiting (${{ count: summary.count }})`, other: part`Waiting (${{ count: summary.count }})` })}`,
  );
}
