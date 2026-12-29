import type { SidebarWorkingShelfPosition } from "@t3tools/contracts/settings";

import { scopeThreadRef, scopedThreadKey } from "../environment/scoped.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import { sortInboxThreadsByReturn } from "../state/threadInbox.ts";
import { threadWokeAt } from "../state/threadSettled.ts";
import { hasUnseenCompletion, resolveThreadListRowStatus } from "../state/threadStatus.ts";
import { promoteDraftThreadsFirst } from "./syncedDrafts.ts";

export interface TopCompletedShelfOptions {
  readonly now: string;
  readonly hasDraft?: boolean;
}

/**
 * Mirrors desktop's top Completed shelf rule: threads awaiting review, approval, input, guest
 * requests, errors, unread completions, unread snooze wakes, or promoted unsent drafts surface
 * above Working and return to Recent/Project folders once visited and draft-free.
 */
export function isThreadInCompletedShelf(
  thread: EnvironmentThreadShell,
  options: TopCompletedShelfOptions,
): boolean {
  const status = resolveThreadListRowStatus(thread);
  if (
    status === "approval" ||
    status === "action" ||
    status === "input" ||
    status === "request" ||
    status === "failed" ||
    status === "limited"
  ) {
    return true;
  }
  if (status === "working" || status === "waiting" || status === "preparing") {
    return false;
  }
  if (options.hasDraft === true) {
    return true;
  }
  if (status === "ready" && hasUnseenCompletion(thread)) {
    return true;
  }
  const wokeAt = threadWokeAt(thread, { now: options.now });
  if (wokeAt !== null && thread.settledOverride !== "settled") {
    const wokeAtMs = Date.parse(wokeAt);
    const lastVisitedMs =
      thread.lastVisitedAt == null ? Number.NaN : Date.parse(thread.lastVisitedAt);
    if (!Number.isNaN(wokeAtMs) && (Number.isNaN(lastVisitedMs) || lastVisitedMs < wokeAtMs)) {
      return true;
    }
  }
  return false;
}

function routeThreadOnly(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  routeThreadKey: string | null,
): ReadonlyArray<EnvironmentThreadShell> {
  if (routeThreadKey === null) return [];
  const routeThread = threads.find(
    (thread) => scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === routeThreadKey,
  );
  return routeThread === undefined ? [] : [routeThread];
}

export function splitTopCompletedThreads(input: {
  readonly activeThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly visibleThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly now: string;
  readonly promotedDraftThreadKeys?: ReadonlySet<string> | undefined;
  readonly isWorking: (thread: EnvironmentThreadShell) => boolean;
  readonly inboxReturnAt?: ((thread: EnvironmentThreadShell) => number | undefined) | undefined;
  readonly sortCompletedByInboxReturn: boolean;
  readonly completedShelfExpanded: boolean;
  readonly selectedThreadKey: string | null;
}): {
  readonly completedThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly visibleCompletedThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly remainingActiveThreads: ReadonlyArray<EnvironmentThreadShell>;
} {
  const completedRaw: EnvironmentThreadShell[] = [];
  const remainingActiveThreads: EnvironmentThreadShell[] = [];
  for (const thread of input.activeThreads) {
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const hasDraft = input.promotedDraftThreadKeys?.has(key) === true && !input.isWorking(thread);
    if (isThreadInCompletedShelf(thread, { now: input.now, hasDraft })) {
      completedRaw.push(thread);
    } else {
      remainingActiveThreads.push(thread);
    }
  }
  if (completedRaw.length === 0) {
    return {
      completedThreads: [],
      visibleCompletedThreads: [],
      remainingActiveThreads: input.activeThreads,
    };
  }
  const completedThreads = input.sortCompletedByInboxReturn
    ? promoteDraftThreadsFirst(
        sortInboxThreadsByReturn(completedRaw, input.inboxReturnAt, input.visibleThreads),
        input.promotedDraftThreadKeys,
      )
    : completedRaw;
  const visibleCompletedThreads = input.completedShelfExpanded
    ? completedThreads
    : routeThreadOnly(completedThreads, input.selectedThreadKey);
  return {
    completedThreads,
    visibleCompletedThreads,
    remainingActiveThreads,
  };
}

export function resolveWorkingShelfPosition(
  position: SidebarWorkingShelfPosition | undefined,
): SidebarWorkingShelfPosition {
  return position === "bottom" ? "bottom" : "top";
}

export function resolveWorkingShelfExpanded(prefs: {
  readonly workingShelfPosition?: SidebarWorkingShelfPosition | undefined;
  readonly threadListWorkingShelfExpanded?: boolean | undefined;
}): boolean {
  const position = resolveWorkingShelfPosition(prefs.workingShelfPosition);
  if (position === "top") {
    // Upgrading from an older build that only stored bottom-shelf collapse starts expanded on top.
    if (prefs.workingShelfPosition === undefined) return true;
    return prefs.threadListWorkingShelfExpanded !== false;
  }
  return prefs.threadListWorkingShelfExpanded === true;
}

export function resolveCompletedShelfExpanded(prefs: {
  readonly threadListCompletedShelfExpanded?: boolean | undefined;
}): boolean {
  return prefs.threadListCompletedShelfExpanded !== false;
}
