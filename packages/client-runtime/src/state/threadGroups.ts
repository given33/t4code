import { resolveSidebarRowLayout, type SidebarRowLayout } from "../threadRowLayout.ts";
import type { ThreadGroup } from "@t3tools/contracts";
import {
  legacyThreadPullRequestKey,
  resolveThreadCurrentPullRequestLink,
  threadPullRequestKeyOf,
  visibleThreadPullRequests,
} from "../threadPullRequests.ts";
import type { EnvironmentThreadShell } from "./models.ts";

// A thread renders under the thread it is grouped under: the thread whose
// agent launched it through T3 MCP tools, or one the user grouped it with.
// This is a view over `groupedUnderThreadId`: each thread keeps its own
// section, actions, and order. Web and mobile thread lists share it.

export interface ThreadGroupRow<T, S extends string> {
  readonly thread: T;
  readonly key: string;
  /** The thread's own section. It picks the row look and its actions. */
  readonly section: S;
  /** The group's top thread this row renders under; null for top-level rows. */
  readonly rootKey: string | null;
}

/** One top-level row, or a group's top thread followed by its other threads. */
export interface ThreadGroupBlock<T, S extends string> {
  /** The top thread's key. */
  readonly key: string;
  /** The row whose place in its section orders the block: the top thread,
      or the live thread the group moved to. */
  readonly leadKey: string;
  readonly rows: readonly ThreadGroupRow<T, S>[];
}

export type ThreadGroupLayout<T, S extends string> = Readonly<
  Record<S, readonly ThreadGroupBlock<T, S>[]>
>;

/**
 * Groups each section's threads into blocks under their top thread, moving a
 * parked top thread's group to a live member so live work never hides in a shelf.
 */
export function layoutThreadGroups<T, S extends string>(input: {
  /** Every section, in display order. */
  readonly sections: Readonly<Record<S, readonly T[]>>;
  readonly order: readonly S[];
  /** Sections a group may move to when its top thread is parked. */
  readonly live: ReadonlySet<S>;
  readonly keyOf: (thread: T) => string;
  readonly groupKeyOf: (thread: T) => string | null;
}): ThreadGroupLayout<T, S> {
  const ordered: ThreadGroupRow<T, S>[] = [];
  const rowByKey = new Map<string, ThreadGroupRow<T, S>>();
  for (const section of input.order) {
    for (const thread of input.sections[section]) {
      const row = { thread, key: input.keyOf(thread), section, rootKey: null };
      ordered.push(row);
      rowByKey.set(row.key, row);
    }
  }

  const rootOf = (key: string): string => {
    const seen = new Set([key]);
    let current = key;
    for (;;) {
      const parent = input.groupKeyOf(rowByKey.get(current)!.thread);
      if (parent === null || !rowByKey.has(parent)) return current;
      // A cycle has no top, so its threads stay top-level.
      if (seen.has(parent)) return key;
      seen.add(parent);
      current = parent;
    }
  };

  const childrenByRoot = new Map<string, ThreadGroupRow<T, S>[]>();
  const grouped = new Set<string>();
  for (const row of ordered) {
    const rootKey = rootOf(row.key);
    if (rootKey === row.key) continue;
    grouped.add(row.key);
    const children = childrenByRoot.get(rootKey) ?? [];
    children.push({ ...row, rootKey });
    childrenByRoot.set(rootKey, children);
  }

  // A parked top thread's group anchors to one live thread, picked by
  // section and then by key, never by order. Moving the anchor moves the
  // group; if order picked it, the next live thread would take its place.
  const sectionRank = new Map(input.order.map((section, index) => [section, index]));
  const rootByAnchor = new Map<string, string>();
  for (const [rootKey, children] of childrenByRoot) {
    let anchor = rootKey;
    if (!input.live.has(rowByKey.get(rootKey)!.section)) {
      let best: ThreadGroupRow<T, S> | undefined;
      for (const child of children) {
        if (!input.live.has(child.section)) continue;
        if (
          best === undefined ||
          sectionRank.get(child.section)! < sectionRank.get(best.section)! ||
          (child.section === best.section && child.key < best.key)
        ) {
          best = child;
        }
      }
      anchor = best?.key ?? rootKey;
    }
    rootByAnchor.set(anchor, rootKey);
  }

  const layout = {} as Record<S, ThreadGroupBlock<T, S>[]>;
  for (const section of input.order) layout[section] = [];
  for (const row of ordered) {
    const rootKey = rootByAnchor.get(row.key);
    if (rootKey !== undefined) {
      layout[row.section].push({
        key: rootKey,
        leadKey: row.key,
        rows: [rowByKey.get(rootKey)!, ...childrenByRoot.get(rootKey)!],
      });
    } else if (!grouped.has(row.key) && !childrenByRoot.has(row.key)) {
      layout[row.section].push({ key: row.key, leadKey: row.key, rows: [row] });
    }
  }
  return layout;
}

/** What a collapsed shelf shows: only the open thread's row, on its own. */
export function routeRowOnly<T, S extends string>(
  blocks: readonly ThreadGroupBlock<T, S>[],
  routeKey: string | null,
): ThreadGroupBlock<T, S>[] {
  if (routeKey === null) return [];
  for (const block of blocks) {
    const row = block.rows.find((candidate) => candidate.key === routeKey);
    if (row !== undefined) {
      return [{ key: row.key, leadKey: row.key, rows: [{ ...row, rootKey: null }] }];
    }
  }
  return [];
}

// Named thread groups (`ThreadShell.group`): user-made groups that can span projects and
// machines, shown as one block with a heading. Separate from `groupedUnderThreadId` above.
type Grouped = { readonly group?: ThreadGroup | null | undefined };

export function threadGroups<T extends Grouped>(threads: readonly T[]) {
  const groups = new Map<string, T[]>();
  for (const thread of threads) {
    if (!thread.group) continue;
    const members = groups.get(thread.group.id);
    if (members) members.push(thread);
    else groups.set(thread.group.id, [thread]);
  }
  return groups;
}

// Each block takes its highest member's position in the normal shelf order.
export function adjacentGroupMembers<T extends Grouped>(threads: readonly T[]): readonly T[] {
  const groups = threadGroups(threads);
  if (groups.size === 0) return threads;
  const result: T[] = [];
  for (const thread of threads) {
    if (!thread.group) result.push(thread);
    else {
      const members = groups.get(thread.group.id);
      if (members) result.push(...members);
      groups.delete(thread.group.id);
    }
  }
  return result;
}

// A pinned member keeps the whole group in Pinned. Snoozed and settled members are not passed in:
// those decisions stay per thread.
export function placePinnedGroups<T extends Grouped>(pinned: T[], active: T[]) {
  const pinnedGroups = new Set<string>();
  for (const thread of pinned) if (thread.group) pinnedGroups.add(thread.group.id);
  if (pinnedGroups.size === 0) return;
  const stay: T[] = [];
  for (const thread of active.splice(0)) {
    (thread.group && pinnedGroups.has(thread.group.id) ? pinned : stay).push(thread);
  }
  active.push(...stay);
}

type GroupMember = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "projectId"
  | "modelSelection"
  | "pullRequests"
  | "linkedPullRequest"
  | "branchPullRequest"
>;

function pullRequestIdentity(thread: GroupMember) {
  // Every shown link counts: a row with a second pull request shows a badge its sibling does not.
  if (thread.pullRequests && resolveThreadCurrentPullRequestLink(thread.pullRequests)) {
    return visibleThreadPullRequests(thread.pullRequests)
      .map(threadPullRequestKeyOf)
      .sort()
      .join("\n");
  }
  const legacy = thread.linkedPullRequest ?? thread.branchPullRequest;
  return legacy ? threadPullRequestKeyOf(legacyThreadPullRequestKey(legacy)) : null;
}

/** The traits that differ between the members of a group. Rows show only these. */
export interface GroupDifferences {
  readonly environment: boolean;
  readonly model: boolean;
  readonly pullRequest: boolean;
  readonly project: boolean;
  /** Two or more traits differ, so they take a line under the title. */
  readonly multiline: boolean;
  readonly layout: SidebarRowLayout;
}

// One shared object for each combination, so a row re-renders only when its traits change.
const DIFFERENCES: readonly GroupDifferences[] = Array.from({ length: 16 }, (_, mask) => {
  const [environment, model, pullRequest, project] = [1, 2, 4, 8].map((bit) => (mask & bit) !== 0);
  const multiline = Number(environment) + Number(model) + Number(pullRequest) > 1;
  const top = [
    ...(project ? ["projectIcon"] : []),
    "title",
    ...(pullRequest ? ["pullRequest"] : []),
  ];
  const detail = [...(environment ? ["environment:wide"] : []), ...(model ? ["agents"] : [])];
  return {
    environment: environment!,
    model: model!,
    pullRequest: pullRequest!,
    project: project!,
    multiline,
    // An item takes its first place, so a trait placed above is not hidden.
    layout: resolveSidebarRowLayout({
      top: multiline ? top : [...top, ...detail],
      bottom: multiline ? detail : [],
      keep: multiline ? ["bottom"] : [],
      hidden: [
        "projectIcon",
        "projectName",
        "environment",
        "branch",
        "terminals",
        "subagents",
        "pullRequest",
        "issues",
        "agents",
        "time",
      ],
    }),
  };
});

export function groupDifferences<T extends GroupMember>(
  members: readonly T[],
  projectKey: (thread: T) => string,
): GroupDifferences {
  const first = members[0]!;
  const pullRequest = pullRequestIdentity(first);
  const differs = (same: (thread: T) => boolean) => members.some((thread) => !same(thread));
  return DIFFERENCES[
    (differs((t) => t.environmentId === first.environmentId) ? 1 : 0) |
      (differs(
        (t) =>
          t.modelSelection.model === first.modelSelection.model &&
          t.modelSelection.instanceId === first.modelSelection.instanceId,
      )
        ? 2
        : 0) |
      (differs((t) => pullRequestIdentity(t) === pullRequest) ? 4 : 0) |
      (differs((t) => projectKey(t) === projectKey(first)) ? 8 : 0)
  ]!;
}

export interface ThreadGroupOutline {
  /** The group name and member count, on the first row of the group only. */
  readonly heading: string | null;
  readonly differences: GroupDifferences;
}

export function groupRowsEqual(
  a: ThreadGroupOutline | undefined,
  b: ThreadGroupOutline | undefined,
) {
  return a === b || (a?.heading === b?.heading && a?.differences === b?.differences);
}

// Native virtual lists render a heading with the first row so that shelf offsets
// and swipe targets still refer to individual threads. `loaded` is every loaded thread of the
// shelf when `threads` is one page of it: a group with members below the page counts as "3+".
export function threadGroupRows(
  threads: readonly EnvironmentThreadShell[],
  loaded: readonly EnvironmentThreadShell[] = threads,
) {
  const rows = new Map<EnvironmentThreadShell, ThreadGroupOutline>();
  const loadedGroups = loaded === threads ? null : threadGroups(loaded);
  for (const [id, members] of threadGroups(threads)) {
    const differences = groupDifferences(members, (t) => `${t.environmentId}:${t.projectId}`);
    const more = (loadedGroups?.get(id)?.length ?? 0) > members.length ? "+" : "";
    for (const thread of members) {
      rows.set(thread, {
        heading:
          thread === members[0] ? `${thread.group!.name}  ·  ${members.length}${more}` : null,
        differences,
      });
    }
  }
  return rows;
}
