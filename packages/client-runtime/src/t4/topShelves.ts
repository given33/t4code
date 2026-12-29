import type { SidebarWorkingShelfPosition } from "@t3tools/contracts/settings";

import { scopeThreadRef, scopedThreadKey } from "../environment/scoped.ts";
import type { EnvironmentThreadShell } from "../state/models.ts";
import { sortInboxThreadsByReturn } from "../state/threadInbox.ts";
import { threadWokeAt } from "../state/threadSettled.ts";
import { hasUnseenCompletion, resolveThreadListRowStatus } from "../state/threadStatus.ts";

export function resolveTopShelfBucket(
  thread: EnvironmentThreadShell,
  options: {
    readonly now: string;
    readonly hasDraft?: boolean;
    readonly lastVisitedAt?: string | undefined;
  },
): "attention" | "completed" | "draft" | null {
  const effective =
    options.lastVisitedAt === undefined
      ? thread
      : { ...thread, lastVisitedAt: options.lastVisitedAt };
  const status = resolveThreadListRowStatus(effective);
  if (
    status === "approval" ||
    status === "action" ||
    status === "input" ||
    status === "request" ||
    status === "failed" ||
    status === "limited"
  )
    return "attention";
  if (status === "working" || status === "waiting" || status === "preparing") return null;
  if (hasUnseenCompletion(effective)) return "completed";
  const wokeAt = threadWokeAt(effective, { now: options.now });
  if (wokeAt !== null && effective.settledOverride !== "settled") {
    const visited = Date.parse(effective.lastVisitedAt ?? "");
    if (Date.parse(wokeAt) > (Number.isNaN(visited) ? -Infinity : visited)) return "completed";
  }
  return options.hasDraft ? "draft" : null;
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
  readonly projectGrouped: boolean;
  readonly localLastVisitedAtById?: Readonly<Record<string, string>>;
  readonly completedShelfExpanded: boolean;
  readonly selectedThreadKey: string | null;
}): {
  readonly completedThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly visibleCompletedThreads: ReadonlyArray<EnvironmentThreadShell>;
  readonly remainingActiveThreads: ReadonlyArray<EnvironmentThreadShell>;
} {
  const attention: EnvironmentThreadShell[] = [];
  const completed: EnvironmentThreadShell[] = [];
  const draft: EnvironmentThreadShell[] = [];
  const buckets = { attention, completed, draft };
  const remainingActiveThreads: EnvironmentThreadShell[] = [];
  for (const thread of input.activeThreads) {
    // A visible manual group moves as a unit. Project folders do not render manual groups.
    if (!input.projectGrouped && thread.group) {
      remainingActiveThreads.push(thread);
      continue;
    }
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const bucket = resolveTopShelfBucket(thread, {
      now: input.now,
      hasDraft: input.promotedDraftThreadKeys?.has(key) === true && !input.isWorking(thread),
      lastVisitedAt:
        thread.lastVisitedAt === undefined ? input.localLastVisitedAtById?.[key] : undefined,
    });
    if (bucket === null) remainingActiveThreads.push(thread);
    else buckets[bucket].push(thread);
  }
  const ordered = (rows: EnvironmentThreadShell[]) =>
    input.projectGrouped && rows.length > 1
      ? sortInboxThreadsByReturn(rows, input.inboxReturnAt, input.visibleThreads)
      : rows;
  const completedThreads = [...ordered(attention), ...ordered(completed), ...ordered(draft)];
  const visibleCompletedThreads = input.completedShelfExpanded
    ? completedThreads
    : routeThreadOnly(completedThreads, input.selectedThreadKey);
  return {
    completedThreads,
    visibleCompletedThreads,
    remainingActiveThreads: completedThreads.length ? remainingActiveThreads : input.activeThreads,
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
