import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type SidebarProjectGroupingMode,
  DEFAULT_SIDEBAR_PROJECT_SORT_ORDER,
} from "@t3tools/contracts/settings";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { createContext, createElement, useContext, useState, type PropsWithChildren } from "react";

import type { ThreadListFilters } from "../../persistence/mobile-preferences";
import { saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  normalizeSelectedEnvironmentIds,
  normalizeSelectedProjectKeys,
  toggleSelectedEnvironmentIds,
  toggleSelectedProjectKeys,
} from "./home-list-filter-menu";
import type { HomeProjectSortOrder } from "./homeThreadList";

export { toggleSelectedEnvironmentIds, toggleSelectedProjectKeys };

export interface HomeListOptions {
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly selectedEnvironmentIds: ReadonlyArray<EnvironmentId>;
  readonly selectedProjectKey: string | null;
  readonly selectedProjectKeys: ReadonlyArray<string>;
  readonly projectSortOrder: HomeProjectSortOrder;
}

export interface ResolvedHomeListOptions extends HomeListOptions {
  readonly projectGroupingMode: SidebarProjectGroupingMode;
}

function sameStringArray<T extends string>(
  left: ReadonlyArray<T>,
  right: ReadonlyArray<T>,
): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function defaultHomeListOptions(filters?: ThreadListFilters): HomeListOptions {
  const initialIds =
    filters?.environmentIds !== undefined
      ? normalizeSelectedEnvironmentIds(filters.environmentIds)
      : filters?.environmentId != null
        ? [filters.environmentId]
        : [];
  const initialProjectKeys =
    filters?.projectKeys !== undefined
      ? normalizeSelectedProjectKeys(filters.projectKeys)
      : filters?.projectKey != null
        ? [filters.projectKey]
        : [];
  return {
    selectedEnvironmentId: initialIds.length === 1 ? initialIds[0]! : null,
    selectedEnvironmentIds: initialIds,
    selectedProjectKey: initialProjectKeys.length === 1 ? initialProjectKeys[0]! : null,
    selectedProjectKeys: initialProjectKeys,
    projectSortOrder:
      DEFAULT_SIDEBAR_PROJECT_SORT_ORDER === "manual"
        ? "updated_at"
        : DEFAULT_SIDEBAR_PROJECT_SORT_ORDER,
  };
}

function applyHomeListOptionsPatch(
  current: HomeListOptions,
  patch: Partial<HomeListOptions>,
): HomeListOptions {
  const nextIds =
    patch.selectedEnvironmentIds !== undefined
      ? normalizeSelectedEnvironmentIds(patch.selectedEnvironmentIds)
      : patch.selectedEnvironmentId !== undefined
        ? patch.selectedEnvironmentId === null
          ? []
          : [patch.selectedEnvironmentId]
        : current.selectedEnvironmentIds;
  const nextProjectKeys =
    patch.selectedProjectKeys !== undefined
      ? normalizeSelectedProjectKeys(patch.selectedProjectKeys)
      : patch.selectedProjectKey !== undefined
        ? patch.selectedProjectKey === null
          ? []
          : [patch.selectedProjectKey]
        : current.selectedProjectKeys;
  return {
    ...current,
    ...patch,
    selectedEnvironmentIds: nextIds,
    selectedEnvironmentId: nextIds.length === 1 ? nextIds[0]! : null,
    selectedProjectKeys: nextProjectKeys,
    selectedProjectKey: nextProjectKeys.length === 1 ? nextProjectKeys[0]! : null,
  };
}

interface HomeListOptionsContextValue {
  readonly options: HomeListOptions;
  readonly updateOptions: (patch: Partial<HomeListOptions>) => void;
  readonly projectGroupingMode: SidebarProjectGroupingMode;
}

const HomeListOptionsContext = createContext<HomeListOptionsContextValue | null>(null);

export function HomeListOptionsProvider({
  children,
  projectGroupingMode,
  savedFilters,
}: PropsWithChildren<{
  readonly projectGroupingMode: SidebarProjectGroupingMode;
  readonly savedFilters?: ThreadListFilters | undefined;
}>) {
  const registry = useContext(RegistryContext);
  const [optionsAtom] = useState(() => Atom.make(defaultHomeListOptions(savedFilters)));
  const options = useAtomValue(optionsAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  // Only the scope persists; the sort order is per session. Updates read the
  // registry, so several in one event each build on the last and save it.
  const updateOptions = (patch: Partial<HomeListOptions>) => {
    const current = registry.get(optionsAtom);
    const next = applyHomeListOptionsPatch(current, patch);
    registry.set(optionsAtom, next);
    if (
      !sameStringArray(next.selectedEnvironmentIds, current.selectedEnvironmentIds) ||
      !sameStringArray(next.selectedProjectKeys, current.selectedProjectKeys)
    ) {
      void savePreferences({
        threadListFilters: {
          environmentId: next.selectedEnvironmentId,
          environmentIds: next.selectedEnvironmentIds,
          projectKey: next.selectedProjectKey,
          projectKeys: next.selectedProjectKeys,
        },
      });
    }
  };
  const value = { options, updateOptions, projectGroupingMode };
  return createElement(HomeListOptionsContext, { value }, children);
}

export function useHomeListOptions(availableEnvironmentIds: ReadonlySet<EnvironmentId>) {
  const shared = useContext(HomeListOptionsContext);
  const [localOptions, setLocalOptions] = useState<HomeListOptions>(defaultHomeListOptions);
  const options = shared?.options ?? localOptions;
  const updateOptions =
    shared?.updateOptions ??
    ((patch: Partial<HomeListOptions>) =>
      setLocalOptions((current) => applyHomeListOptionsPatch(current, patch)));
  const filteredIds = options.selectedEnvironmentIds.filter((id) =>
    availableEnvironmentIds.has(id),
  );
  const selectedEnvironmentIds =
    availableEnvironmentIds.size > 0 && filteredIds.length >= availableEnvironmentIds.size
      ? []
      : filteredIds;
  const selectedEnvironmentId =
    selectedEnvironmentIds.length === 1 ? selectedEnvironmentIds[0]! : null;
  const availableOptions =
    sameStringArray(selectedEnvironmentIds, options.selectedEnvironmentIds) &&
    selectedEnvironmentId === options.selectedEnvironmentId
      ? options
      : { ...options, selectedEnvironmentIds, selectedEnvironmentId };
  const resolvedOptions: ResolvedHomeListOptions = {
    ...availableOptions,
    projectGroupingMode: shared?.projectGroupingMode ?? "repository",
  };

  const setSelectedEnvironmentIds = (value: ReadonlyArray<EnvironmentId>) => {
    const next = normalizeSelectedEnvironmentIds(value);
    updateOptions({
      selectedEnvironmentIds:
        availableEnvironmentIds.size > 0 && next.length >= availableEnvironmentIds.size ? [] : next,
    });
  };
  const toggleSelectedEnvironmentId = (environmentId: EnvironmentId) => {
    updateOptions({
      selectedEnvironmentIds: toggleSelectedEnvironmentIds(
        selectedEnvironmentIds,
        environmentId,
        availableEnvironmentIds,
      ),
    });
  };
  const setSelectedEnvironmentId = (value: EnvironmentId | null) => {
    updateOptions({ selectedEnvironmentIds: value === null ? [] : [value] });
  };
  const setSelectedProjectKeys = (
    value: ReadonlyArray<string>,
    availableProjectKeys?: ReadonlySet<string>,
  ) => {
    const next = normalizeSelectedProjectKeys(value);
    updateOptions({
      selectedProjectKeys:
        availableProjectKeys &&
        availableProjectKeys.size > 0 &&
        next.length >= availableProjectKeys.size
          ? []
          : next,
    });
  };
  const toggleSelectedProjectKey = (
    projectKey: string,
    availableProjectKeys: ReadonlySet<string>,
    currentProjectKeys?: ReadonlyArray<string>,
  ) => {
    const activeProjectKeys = currentProjectKeys ?? resolvedOptions.selectedProjectKeys;
    updateOptions({
      selectedProjectKeys: toggleSelectedProjectKeys(
        activeProjectKeys,
        projectKey,
        availableProjectKeys,
      ),
    });
  };
  const setSelectedProjectKey = (value: string | null) => {
    updateOptions({ selectedProjectKeys: value === null ? [] : [value] });
  };
  const setProjectSortOrder = (value: HomeProjectSortOrder) => {
    updateOptions({ projectSortOrder: value });
  };
  return {
    options: resolvedOptions,
    setSelectedEnvironmentId,
    setSelectedEnvironmentIds,
    toggleSelectedEnvironmentId,
    setSelectedProjectKey,
    setSelectedProjectKeys,
    toggleSelectedProjectKey,
    setProjectSortOrder,
  } as const;
}
