import { mSource } from "gt-react-native";
import {
  buildProjectGroups,
  memberIconFallbacks,
  pickableProjectGroups,
  projectDisplayNamesByKey,
  resolveScratchProjectScopeKey,
} from "@t3tools/client-runtime/state/project-grouping";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  getThreadSortTimestamp,
  toSortableTimestamp,
} from "@t3tools/client-runtime/state/thread-sort";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type {
  SidebarProjectGroupingMode,
  SidebarProjectSortOrder,
} from "@t3tools/contracts/settings";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";

import type { MessageResolver } from "../../i18n/messages";
import { scopedProjectKey } from "../../lib/scopedEntities";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";

export type HomeProjectSortOrder = Exclude<SidebarProjectSortOrder, "manual">;

export interface HomeProjectScope {
  readonly key: string;
  readonly title: string;
  readonly representative: EnvironmentProject;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly projectRefs: ReadonlyArray<ScopedProjectRef>;
  readonly pinned: boolean;
  readonly archived: boolean;
}

function getProjectSortTimestamp(
  project: EnvironmentProject,
  sortOrder: HomeProjectSortOrder,
): number {
  return sortOrder === "created_at"
    ? (toSortableTimestamp(project.createdAt) ?? Number.NEGATIVE_INFINITY)
    : (toSortableTimestamp(project.updatedAt) ??
        toSortableTimestamp(project.createdAt) ??
        Number.NEGATIVE_INFINITY);
}

export function buildHomeProjectScopes(
  input: {
    readonly projects: ReadonlyArray<EnvironmentProject>;
    readonly environmentId: EnvironmentId | null;
    readonly environmentIds?: ReadonlySet<EnvironmentId> | null;
    readonly projectGroupingMode: SidebarProjectGroupingMode;
  },
  resolve: MessageResolver = mSource,
): ReadonlyArray<HomeProjectScope> {
  const scopedEnvIds =
    input.environmentIds !== undefined &&
    input.environmentIds !== null &&
    input.environmentIds.size > 0
      ? input.environmentIds
      : input.environmentId !== null
        ? new Set([input.environmentId])
        : null;
  const projects = input.projects.filter(
    (project) => scopedEnvIds === null || scopedEnvIds.has(project.environmentId),
  );
  return buildProjectGroups(
    {
      projects,
      groupScratchProjects: true,
      settings: {
        sidebarProjectGroupingMode: input.projectGroupingMode,
        sidebarProjectGroupingOverrides: {},
      },
    },
    resolve,
  ).map((group) => {
    return {
      key: group.key,
      title: group.label,
      representative: group.representative,
      projects: group.members.map((member) => member.project),
      projectRefs: group.memberProjectRefs,
      pinned: group.pinned,
      archived: group.archived,
    };
  });
}

/** For each checkout, the projects in its group whose icons its rows try when it has none. */
export function homeProjectIconFallbacksByKey(scopes: ReadonlyArray<HomeProjectScope>) {
  return new Map(
    scopes.flatMap((scope) =>
      scope.projects.flatMap((project) => {
        const fallbacks = memberIconFallbacks(scope.projects, scope.representative, project);
        return fallbacks.length > 0
          ? [[scopedProjectKey(project.environmentId, project.id), fallbacks] as const]
          : [];
      }),
    ),
  );
}

/** Each checkout's row name: its project group's name, except subfolders which keep their own. */
export function homeProjectDisplayNamesByKey(
  projects: ReadonlyArray<EnvironmentProject>,
  scopes: ReadonlyArray<HomeProjectScope>,
) {
  return projectDisplayNamesByKey(
    projects,
    scopes.map((scope) => ({
      key: scope.key,
      label: scope.title,
      memberProjectRefs: scope.projectRefs,
    })),
  );
}

/** The scope the thread list's project filter shows; an archived or unknown key shows all projects. */
export function resolveHomeProjectFilterScope(
  scopes: ReadonlyArray<HomeProjectScope>,
  projects: ReadonlyArray<EnvironmentProject>,
  options: {
    readonly selectedProjectKey: string | null;
    readonly projectGroupingMode: SidebarProjectGroupingMode;
  },
): HomeProjectScope | null {
  // A legacy per-environment scratch key resolves here; the stored value is only
  // rewritten when the user picks a filter.
  const key = resolveScratchProjectScopeKey(options.selectedProjectKey, projects, {
    sidebarProjectGroupingMode: options.projectGroupingMode,
    sidebarProjectGroupingOverrides: {},
  });
  return pickableProjectGroups(scopes).find((scope) => scope.key === key) ?? null;
}

/**
 * Resolves all active multi-selected project scopes; unknown or archived keys drop out, and
 * selecting every pickable scope collapses back to empty (All projects).
 */
export function resolveHomeProjectFilterScopes(
  scopes: ReadonlyArray<HomeProjectScope>,
  projects: ReadonlyArray<EnvironmentProject>,
  options: {
    readonly selectedProjectKey?: string | null;
    readonly selectedProjectKeys?: ReadonlyArray<string>;
    readonly projectGroupingMode: SidebarProjectGroupingMode;
  },
): ReadonlyArray<HomeProjectScope> {
  const rawKeys =
    options.selectedProjectKeys !== undefined
      ? options.selectedProjectKeys
      : options.selectedProjectKey != null
        ? [options.selectedProjectKey]
        : [];
  if (rawKeys.length === 0) return [];
  const pickable = pickableProjectGroups(scopes);
  const pickableByKey = new Map(pickable.map((scope) => [scope.key, scope]));
  const seen = new Set<string>();
  const resolved: HomeProjectScope[] = [];
  for (const rawKey of rawKeys) {
    const key = resolveScratchProjectScopeKey(rawKey, projects, {
      sidebarProjectGroupingMode: options.projectGroupingMode,
      sidebarProjectGroupingOverrides: {},
    });
    if (key === null || seen.has(key)) continue;
    const scope = pickableByKey.get(key);
    if (!scope) continue;
    seen.add(key);
    resolved.push(scope);
  }
  if (pickable.length > 0 && resolved.length >= pickable.length) {
    return [];
  }
  return resolved;
}

export function findHomeProjectScope(
  scopes: ReadonlyArray<HomeProjectScope>,
  key: string | null,
): HomeProjectScope | null {
  if (key === null) {
    return null;
  }
  return (
    scopes.find((scope) => scope.key === key) ??
    scopes.find((scope) =>
      scope.projectRefs.some(
        (projectRef) => scopedProjectKey(projectRef.environmentId, projectRef.projectId) === key,
      ),
    ) ??
    null
  );
}

export function sortHomeProjectScopes(input: {
  readonly scopes: ReadonlyArray<HomeProjectScope>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly pendingTasks: ReadonlyArray<PendingNewTask>;
  readonly projectSortOrder: HomeProjectSortOrder;
}): ReadonlyArray<HomeProjectScope> {
  const scopeKeyByProjectRef = new Map(
    input.scopes.flatMap((scope) =>
      scope.projectRefs.map(
        (projectRef) =>
          [scopedProjectKey(projectRef.environmentId, projectRef.projectId), scope.key] as const,
      ),
    ),
  );
  const latestActivityByScope = new Map<string, number>();
  const recordActivity = (scopeKey: string | undefined, timestamp: number) => {
    if (!scopeKey || !Number.isFinite(timestamp)) return;
    latestActivityByScope.set(
      scopeKey,
      Math.max(latestActivityByScope.get(scopeKey) ?? Number.NEGATIVE_INFINITY, timestamp),
    );
  };

  for (const thread of input.threads) {
    if (thread.archivedAt !== null) continue;
    recordActivity(
      scopeKeyByProjectRef.get(scopedProjectKey(thread.environmentId, thread.projectId)),
      getThreadSortTimestamp(thread, input.projectSortOrder),
    );
  }
  for (const pendingTask of input.pendingTasks) {
    recordActivity(
      scopeKeyByProjectRef.get(scopedProjectKey(pendingTask.environmentId, pendingTask.projectId)),
      Date.parse(pendingTask.createdAt),
    );
  }

  return Arr.sort(
    input.scopes,
    Order.mapInput(
      Order.Struct({
        timestamp: Order.flip(Order.Number),
        title: Order.String,
        key: Order.String,
      }),
      (scope: HomeProjectScope) => ({
        timestamp:
          latestActivityByScope.get(scope.key) ??
          Math.max(
            ...scope.projects.map((project) =>
              getProjectSortTimestamp(project, input.projectSortOrder),
            ),
          ),
        title: scope.title,
        key: scope.key,
      }),
    ),
  );
}
