import { orderPinnedEnvironmentsFirst } from "@t3tools/client-runtime/state/presentation";
import type { EnvironmentId, EnvironmentMachineKind } from "@t3tools/contracts";

import { msg } from "gt-react-native";

import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { m, type MessageResolver } from "../../i18n/messages";
import { sortEnvironmentsWithPreferenceFallback } from "../../state/environmentOrder";
import type { WorkspaceEnvironment } from "../../state/workspaceModel";
import {
  THREAD_LIST_SECTION_PRESETS,
  THREAD_LIST_SORT_OPTIONS,
  sameThreadListSectionOrder,
  type ThreadListSection,
  type ThreadListSortOrder,
} from "../threads/threadListSort";

// Kept pure (no react-native imports) so filter menu tests run in Node.
export function normalizeSelectedEnvironmentIds(
  ids: ReadonlyArray<EnvironmentId>,
): EnvironmentId[] {
  const seen = new Set<EnvironmentId>();
  const result: EnvironmentId[] = [];
  for (const id of ids) {
    if (!seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

export function toggleSelectedEnvironmentIds(
  current: ReadonlyArray<EnvironmentId>,
  environmentId: EnvironmentId,
  availableEnvironmentIds: ReadonlySet<EnvironmentId>,
): EnvironmentId[] {
  if (current.includes(environmentId)) {
    return current.filter((id) => id !== environmentId);
  }
  const next = normalizeSelectedEnvironmentIds([...current, environmentId]);
  if (availableEnvironmentIds.size > 0 && next.length >= availableEnvironmentIds.size) {
    return [];
  }
  return next;
}

export function normalizeSelectedProjectKeys(keys: ReadonlyArray<string>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const key of keys) {
    if (!seen.has(key)) {
      seen.add(key);
      result.push(key);
    }
  }
  return result;
}

export function toggleSelectedProjectKeys(
  current: ReadonlyArray<string>,
  projectKey: string,
  availableProjectKeys: ReadonlySet<string>,
): string[] {
  if (current.includes(projectKey)) {
    return current.filter((key) => key !== projectKey);
  }
  const next = normalizeSelectedProjectKeys([...current, projectKey]);
  if (availableProjectKeys.size > 0 && next.length >= availableProjectKeys.size) {
    return [];
  }
  return next;
}

const MAX_MULTI_FILTER_LABEL_WIDTH = 14;

function visualLabelWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    width += code > 0x2e7f ? 2 : 1;
  }
  return width;
}

export function formatMultiSelectFilterLabel(
  selectedLabels: ReadonlyArray<string>,
  labels: {
    readonly all: string;
    readonly count: (count: number) => string;
  },
): string {
  if (selectedLabels.length === 0) return labels.all;
  if (selectedLabels.length === 1) return selectedLabels[0]!;
  if (selectedLabels.length > 2) return labels.count(selectedLabels.length);
  const joined = selectedLabels.join(", ");
  return visualLabelWidth(joined) <= MAX_MULTI_FILTER_LABEL_WIDTH
    ? joined
    : labels.count(selectedLabels.length);
}

const MACHINE_KIND_MENU_ICON: Record<EnvironmentMachineKind, string> = {
  server: "server.rack",
  cloud: "cloud",
  linux: "terminal",
  desktop: "desktopcomputer",
  laptop: "laptopcomputer",
  "mac-mini": "macmini",
  "mac-studio": "macstudio",
};

export interface HomeListFilterMenuEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly machineKind?: EnvironmentMachineKind | null;
}

export function homeListFilterEnvironments(
  environments: ReadonlyArray<WorkspaceEnvironment>,
  environmentOrder?: readonly string[],
) {
  return orderPinnedEnvironmentsFirst(
    sortEnvironmentsWithPreferenceFallback(
      environments
        .filter((environment) => environment.isEnabled)
        .map((environment) => ({
          environmentId: environment.environmentId,
          label: environment.environmentLabel,
          connectionState: environment.connectionState,
          isPinned: environment.isPinned,
        })),
      environmentOrder,
    ),
    (environment) => environment.isPinned,
  );
}

export interface HomeListFilterMenuProject {
  readonly key: string;
  readonly label: string;
  readonly icon?: string | null;
}

export interface HomeListFilterMenuSort {
  readonly sortOrder: ThreadListSortOrder;
  readonly sectionOrder: readonly ThreadListSection[];
  readonly workingShelfEnabled: boolean;
  readonly onSortOrderChange: (order: ThreadListSortOrder) => void;
  readonly onSectionOrderChange: (order: readonly ThreadListSection[]) => void;
  readonly onOpenSortSettings?: () => void;
}

export function buildHomeListFilterMenuItems(
  props: {
    readonly environments: ReadonlyArray<HomeListFilterMenuEnvironment>;
    readonly projects: ReadonlyArray<HomeListFilterMenuProject>;
    readonly selectedEnvironmentId: EnvironmentId | null;
    readonly selectedEnvironmentIds?: ReadonlyArray<EnvironmentId>;
    readonly selectedProjectKey: string | null;
    readonly selectedProjectKeys?: ReadonlyArray<string>;
    readonly onEnvironmentChange: (environmentId: EnvironmentId | null) => void;
    readonly onToggleEnvironment?: (environmentId: EnvironmentId) => void;
    readonly onClearEnvironments?: () => void;
    readonly onProjectChange: (projectKey: string | null) => void;
    readonly onToggleProject?: (projectKey: string) => void;
    readonly onClearProjects?: () => void;
    readonly sort?: HomeListFilterMenuSort;
  },
  resolve: MessageResolver = m,
): AppBarMenuItem[] {
  const selectedIds =
    props.selectedEnvironmentIds !== undefined
      ? props.selectedEnvironmentIds
      : props.selectedEnvironmentId !== null
        ? [props.selectedEnvironmentId]
        : [];
  const selectedIdSet = new Set(selectedIds);
  const selectedProjectKeys =
    props.selectedProjectKeys !== undefined
      ? props.selectedProjectKeys
      : props.selectedProjectKey !== null
        ? [props.selectedProjectKey]
        : [];
  const selectedProjectKeySet = new Set(selectedProjectKeys);
  const items: AppBarMenuItem[] = [
    {
      id: "environment",
      title: resolve(msg({ context: "filter menu heading" })`Environment`),
      icon: "server.rack",
      items: [
        {
          id: "all-environments",
          title: resolve(msg("All environments")),
          subtitle: resolve(msg("Show threads from every environment")),
          icon: "square.stack",
          selected: selectedIds.length === 0,
          onPress: () =>
            props.onClearEnvironments
              ? props.onClearEnvironments()
              : props.onEnvironmentChange(null),
        },
        ...props.environments.map((environment) => ({
          id: `environment:${environment.environmentId}`,
          title: environment.label,
          icon: environment.machineKind
            ? MACHINE_KIND_MENU_ICON[environment.machineKind]
            : "desktopcomputer",
          selected: selectedIdSet.has(environment.environmentId),
          onPress: () =>
            props.onToggleEnvironment
              ? props.onToggleEnvironment(environment.environmentId)
              : props.onEnvironmentChange(environment.environmentId),
        })),
      ],
    },
  ];

  if (props.projects.length > 0) {
    items.push({
      id: "project",
      title: resolve(msg({ context: "filter menu heading" })`Project`),
      icon: "folder",
      items: [
        {
          id: "project:all",
          title: resolve(msg("All projects")),
          subtitle: resolve(msg("Show threads from every project")),
          icon: "folder",
          selected: selectedProjectKeys.length === 0,
          onPress: () =>
            props.onClearProjects ? props.onClearProjects() : props.onProjectChange(null),
        },
        ...props.projects.map((project) => ({
          id: `project:${project.key}`,
          title: project.label,
          icon: project.icon ?? "folder",
          selected: selectedProjectKeySet.has(project.key),
          onPress: () =>
            props.onToggleProject
              ? props.onToggleProject(project.key)
              : props.onProjectChange(project.key),
        })),
      ],
    });
  }

  if (props.sort) {
    const sort = props.sort;
    items.push({
      id: "sort",
      title: resolve(msg({ context: "chat list sort menu heading" })`Sort by`),
      icon: "arrow.up.arrow.down",
      items: THREAD_LIST_SORT_OPTIONS.map((option) => ({
        id: `sort:${option.order}`,
        title: resolve(option.label),
        selected: sort.sortOrder === option.order,
        onPress: () => sort.onSortOrderChange(option.order),
      })),
    });
    if (sort.workingShelfEnabled && sort.sortOrder !== "manual") {
      items.push({
        id: "section-order",
        title: resolve(msg({ context: "chat list status group order heading" })`Group order`),
        icon: "rectangle.3.group",
        items: [
          ...THREAD_LIST_SECTION_PRESETS.map((preset) => ({
            id: `preset:${preset.id}`,
            title: resolve(preset.label),
            selected: sameThreadListSectionOrder(sort.sectionOrder, preset.order),
            onPress: () => sort.onSectionOrderChange(preset.order),
          })),
          ...(sort.onOpenSortSettings
            ? [
                {
                  id: "sort:settings",
                  title: resolve(msg("Go to Settings")),
                  icon: "gearshape",
                  onPress: sort.onOpenSortSettings,
                },
              ]
            : []),
        ],
      });
    }
  }

  return items;
}
