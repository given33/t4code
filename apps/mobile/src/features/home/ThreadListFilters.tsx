import { GlassView } from "expo-glass-effect";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import type { MenuAction } from "@react-native-menu/menu";
import { withUniwind } from "uniwind";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { Chip } from "../../components/ui/Chip";
import { ENVIRONMENT_MACHINE_SYMBOLS } from "../../components/EnvironmentMachineSymbol";
import { NATIVE_LIQUID_GLASS_SUPPORTED } from "../../native/native-glass";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { ListFilterMenu } from "../layout/workspace/ListFilterMenu";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_THREAD_LIST_SECTION_ORDER,
  DEFAULT_THREAD_LIST_SORT_ORDER,
  THREAD_LIST_SECTION_PRESETS,
  THREAD_LIST_SORT_OPTIONS,
  isThreadListSortOrder,
  sameThreadListSectionOrder,
  type ThreadListSection,
  type ThreadListSortOrder,
} from "../threads/threadListSort";
import {
  formatMultiSelectFilterLabel,
  type HomeListFilterMenuEnvironment,
  type HomeListFilterMenuProject,
} from "./home-list-filter-menu";

const FilterResetGlass = withUniwind(GlassView, {
  style: { fromClassName: "className" },
});

type FilterMenuId = "sort" | "environment" | "project";

interface FrozenFilterBarLayout {
  readonly menuId: FilterMenuId;
  readonly sortLabel: string;
  readonly sortActive: boolean;
  readonly showNeedsDecision: boolean;
  readonly needsDecisionCount: number | undefined;
  readonly needsDecisionOnly: boolean;
  readonly environmentLabel: string;
  readonly environmentIcon: AppSymbolName | undefined;
  readonly environmentActive: boolean;
  readonly projectLabel: string;
  readonly projectActive: boolean;
  readonly showReset: boolean;
}

export function ThreadListFilters(props: {
  readonly environments: ReadonlyArray<HomeListFilterMenuEnvironment>;
  readonly projects: ReadonlyArray<HomeListFilterMenuProject>;
  readonly selectedEnvironmentIds: ReadonlyArray<EnvironmentId>;
  readonly selectedProjectKeys: ReadonlyArray<string>;
  readonly needsDecisionOnly?: boolean;
  readonly needsDecisionCount?: number;
  readonly sortOrder: ThreadListSortOrder;
  readonly sectionOrder: readonly ThreadListSection[];
  readonly workingShelfEnabled: boolean;
  readonly onToggleEnvironment: (environmentId: EnvironmentId) => void;
  readonly onClearEnvironments: () => void;
  readonly onToggleProject: (projectKey: string) => void;
  readonly onClearProjects: () => void;
  readonly onToggleNeedsDecision?: () => void;
  readonly onSortOrderChange: (order: ThreadListSortOrder) => void;
  readonly onSectionOrderChange: (order: readonly ThreadListSection[]) => void;
  readonly onOpenSortSettings?: () => void;
  /** List padding the scroller bleeds through so pills start where row content does. */
  readonly gutter: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const { themeAppearance } = useAppearancePreferences();
  const selectedEnvironmentIdSet = new Set(props.selectedEnvironmentIds);
  const selectedEnvironments = props.environments.filter((environment) =>
    selectedEnvironmentIdSet.has(environment.environmentId),
  );
  const environmentFilterLabel = formatMultiSelectFilterLabel(
    selectedEnvironments.map((environment) => environment.label),
    {
      all: gt`All environments`,
      count: (count) => gt`${{ count }} environments`,
    },
  );
  const selectedProjectKeySet = new Set(props.selectedProjectKeys);
  const selectedProjects = props.projects.filter((project) =>
    selectedProjectKeySet.has(project.key),
  );
  const projectFilterLabel = formatMultiSelectFilterLabel(
    selectedProjects.map((project) => project.label),
    {
      all: gt`All projects`,
      count: (count) => gt`${{ count }} projects`,
    },
  );
  const activeSortOption =
    THREAD_LIST_SORT_OPTIONS.find((option) => option.order === props.sortOrder) ??
    THREAD_LIST_SORT_OPTIONS[0]!;
  const sortCustomized =
    props.sortOrder !== DEFAULT_THREAD_LIST_SORT_ORDER ||
    (props.workingShelfEnabled &&
      props.sortOrder !== "manual" &&
      !sameThreadListSectionOrder(props.sectionOrder, DEFAULT_THREAD_LIST_SECTION_ORDER));
  const sortActions: MenuAction[] = [
    ...THREAD_LIST_SORT_OPTIONS.map((option) => ({
      id: `sort:${option.order}`,
      title: m(option.label),
      state: option.order === props.sortOrder ? ("on" as const) : ("off" as const),
    })),
    ...(props.workingShelfEnabled && props.sortOrder !== "manual"
      ? [
          {
            id: "section-order",
            title: gt({ context: "chat list status group order heading" })`Group order`,
            displayInline: true,
            subactions: THREAD_LIST_SECTION_PRESETS.map((preset) => ({
              id: `preset:${preset.id}`,
              title: m(preset.label),
              state: sameThreadListSectionOrder(props.sectionOrder, preset.order)
                ? ("on" as const)
                : ("off" as const),
            })),
          },
        ]
      : []),
    ...(props.onOpenSortSettings
      ? [
          {
            id: "sort:settings",
            title: gt`Go to Settings`,
            image: Platform.OS === "ios" ? "gearshape" : undefined,
          },
        ]
      : []),
  ];
  const [frozenBar, setFrozenBar] = useState<FrozenFilterBarLayout | null>(null);
  const sortLabel = m(activeSortOption.shortLabel);
  const showNeedsDecision = Boolean(
    props.onToggleNeedsDecision &&
    ((props.needsDecisionCount ?? 0) > 0 || Boolean(props.needsDecisionOnly)),
  );
  const environmentActive = selectedEnvironments.length > 0;
  const environmentIcon: AppSymbolName | undefined =
    selectedEnvironments.length === 1
      ? selectedEnvironments[0]!.machineKind
        ? ENVIRONMENT_MACHINE_SYMBOLS[selectedEnvironments[0]!.machineKind]
        : "desktopcomputer"
      : undefined;
  const projectActive = selectedProjects.length > 0;
  const showReset = environmentActive || projectActive || Boolean(props.needsDecisionOnly);

  const displayedSortLabel = frozenBar?.sortLabel ?? sortLabel;
  const displayedSortActive = frozenBar?.sortActive ?? sortCustomized;
  const displayedShowNeedsDecision = frozenBar?.showNeedsDecision ?? showNeedsDecision;
  const displayedNeedsDecisionCount = frozenBar
    ? frozenBar.needsDecisionCount
    : props.needsDecisionCount;
  const displayedNeedsDecisionOnly =
    frozenBar?.needsDecisionOnly ?? Boolean(props.needsDecisionOnly);
  const displayedEnvironmentLabel = frozenBar?.environmentLabel ?? environmentFilterLabel;
  const displayedEnvironmentIcon = frozenBar ? frozenBar.environmentIcon : environmentIcon;
  const displayedEnvironmentActive = frozenBar?.environmentActive ?? environmentActive;
  const displayedProjectLabel = frozenBar?.projectLabel ?? projectFilterLabel;
  const displayedProjectActive = frozenBar?.projectActive ?? projectActive;
  const displayedShowReset = frozenBar?.showReset ?? showReset;

  const freezeBarForMenu = (menuId: FilterMenuId) => {
    if (Platform.OS !== "ios") return;
    setFrozenBar({
      menuId,
      sortLabel,
      sortActive: sortCustomized,
      showNeedsDecision,
      needsDecisionCount: props.needsDecisionCount,
      needsDecisionOnly: Boolean(props.needsDecisionOnly),
      environmentLabel: environmentFilterLabel,
      environmentIcon,
      environmentActive,
      projectLabel: projectFilterLabel,
      projectActive,
      showReset,
    });
  };
  const unfreezeBarForMenu = (menuId: FilterMenuId) => {
    setFrozenBar((current) => (current?.menuId === menuId ? null : current));
  };

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{ marginHorizontal: -props.gutter, overflow: "visible" }}
      contentContainerStyle={{
        paddingHorizontal: 20,
        paddingTop: 2,
        paddingBottom: 10,
        gap: 8,
        alignItems: "center",
      }}
    >
      <ListFilterMenu
        label={displayedSortLabel}
        accessibilityLabel={gt`Sort threads`}
        active={displayedSortActive}
        actions={sortActions}
        onOpenMenu={() => freezeBarForMenu("sort")}
        onCloseMenu={() => unfreezeBarForMenu("sort")}
        onSelect={(id) => {
          if (id === "sort:settings") {
            props.onOpenSortSettings?.();
            return;
          }
          if (id.startsWith("sort:")) {
            const candidate = id.slice("sort:".length);
            if (isThreadListSortOrder(candidate)) props.onSortOrderChange(candidate);
            return;
          }
          if (id.startsWith("preset:")) {
            const presetId = id.slice("preset:".length);
            const preset = THREAD_LIST_SECTION_PRESETS.find(
              (candidate) => candidate.id === presetId,
            );
            if (preset) props.onSectionOrderChange(preset.order);
          }
        }}
      />
      {displayedShowNeedsDecision && props.onToggleNeedsDecision ? (
        <Chip
          label={gt`Needs decision`}
          accessibilityLabel={gt`Filter threads needing a decision`}
          trailingText={
            (displayedNeedsDecisionCount ?? 0) >= 2
              ? String(displayedNeedsDecisionCount)
              : undefined
          }
          trailingIcon={displayedNeedsDecisionCount === 1 ? "hand.raised" : undefined}
          trailingIconSize={13}
          selected={displayedNeedsDecisionOnly}
          glass
          onPress={props.onToggleNeedsDecision}
        />
      ) : null}
      <ListFilterMenu
        label={displayedEnvironmentLabel}
        selectionIcon={displayedEnvironmentIcon}
        accessibilityLabel={gt`Filter threads by environment`}
        active={displayedEnvironmentActive}
        onOpenMenu={() => freezeBarForMenu("environment")}
        onCloseMenu={() => unfreezeBarForMenu("environment")}
        actions={[
          {
            id: "all",
            title: gt`All environments`,
            image: "square.stack",
            state: selectedEnvironments.length === 0 ? "on" : "off",
          },
          ...props.environments.map((environment) => ({
            id: JSON.stringify(environment.environmentId),
            title: environment.label,
            image: environment.machineKind
              ? ENVIRONMENT_MACHINE_SYMBOLS[environment.machineKind]
              : "desktopcomputer",
            state: selectedEnvironmentIdSet.has(environment.environmentId)
              ? ("on" as const)
              : ("off" as const),
            ...(Platform.OS === "ios" ? { attributes: { keepsMenuPresented: true } } : {}),
          })),
        ]}
        onSelect={(id) => {
          if (id === "all") props.onClearEnvironments();
          else {
            const environment = props.environments.find(
              (candidate) => JSON.stringify(candidate.environmentId) === id,
            );
            if (environment) props.onToggleEnvironment(environment.environmentId);
          }
        }}
      />
      <ListFilterMenu
        label={displayedProjectLabel}
        accessibilityLabel={gt`Filter threads by project`}
        active={displayedProjectActive}
        onOpenMenu={() => freezeBarForMenu("project")}
        onCloseMenu={() => unfreezeBarForMenu("project")}
        actions={[
          {
            id: "all",
            title: gt`All projects`,
            image: "folder",
            state: selectedProjects.length === 0 ? "on" : "off",
          },
          ...props.projects.map((project) => ({
            id: JSON.stringify(project.key),
            title: project.label,
            image: project.icon ?? "folder",
            state: selectedProjectKeySet.has(project.key) ? ("on" as const) : ("off" as const),
            ...(Platform.OS === "ios" ? { attributes: { keepsMenuPresented: true } } : {}),
          })),
        ]}
        onSelect={(id) => {
          if (id === "all") props.onClearProjects();
          else {
            const project = props.projects.find(
              (candidate) => JSON.stringify(candidate.key) === id,
            );
            if (project) props.onToggleProject(project.key);
          }
        }}
      />
      {displayedShowReset ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Reset thread filters`}
          hitSlop={6}
          className="active:opacity-70"
          onPress={() => {
            props.onClearEnvironments();
            props.onClearProjects();
            if (props.needsDecisionOnly) props.onToggleNeedsDecision?.();
          }}
        >
          {NATIVE_LIQUID_GLASS_SUPPORTED ? (
            <FilterResetGlass
              glassEffectStyle="regular"
              isInteractive
              colorScheme={themeAppearance}
              className="size-8 items-center justify-center rounded-full"
              style={{ borderRadius: 9999 }}
            >
              <SymbolView
                name="xmark"
                size={13}
                weight="semibold"
                tintColorClassName="accent-icon-muted"
              />
            </FilterResetGlass>
          ) : (
            <View className="size-8 items-center justify-center rounded-full bg-subtle">
              <SymbolView
                name="xmark"
                size={13}
                weight="semibold"
                tintColorClassName="accent-icon-muted"
              />
            </View>
          )}
        </Pressable>
      ) : null}
    </ScrollView>
  );
}
