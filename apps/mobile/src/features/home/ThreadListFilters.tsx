import { useGT } from "gt-react-native";
import { GlassView } from "expo-glass-effect";
import { useState } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import { withUniwind } from "uniwind";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { Chip } from "../../components/ui/Chip";
import { ENVIRONMENT_MACHINE_SYMBOLS } from "../../components/EnvironmentMachineSymbol";
import { NATIVE_LIQUID_GLASS_SUPPORTED } from "../../native/native-glass";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { ListFilterMenu } from "../layout/workspace/ListFilterMenu";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  formatMultiSelectFilterLabel,
  type HomeListFilterMenuEnvironment,
  type HomeListFilterMenuProject,
} from "./home-list-filter-menu";

const FilterResetGlass = withUniwind(GlassView, {
  style: { fromClassName: "className" },
});

type FilterMenuId = "environment" | "project";

interface FrozenFilterBarLayout {
  readonly menuId: FilterMenuId;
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
  readonly selectionActive: boolean;
  readonly onToggleSelectionMode?: (() => void) | undefined;
  readonly onToggleEnvironment: (environmentId: EnvironmentId) => void;
  readonly onClearEnvironments: () => void;
  readonly onToggleProject: (projectKey: string) => void;
  readonly onClearProjects: () => void;
  readonly onToggleNeedsDecision?: () => void;
  /** List padding the scroller bleeds through so pills start where row content does. */
  readonly gutter: number;
}) {
  const gt = useGT();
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
  const [frozenBar, setFrozenBar] = useState<FrozenFilterBarLayout | null>(null);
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
      {props.onToggleSelectionMode ? (
        <Chip
          label={gt({ context: "verb, enters multi-select mode for threads" })`Select`}
          accessibilityLabel={props.selectionActive ? gt`Cancel selection` : gt`Select threads`}
          icon="checkmark.circle"
          selected={props.selectionActive}
          glass
          colorScheme={themeAppearance}
          onPress={props.onToggleSelectionMode}
        />
      ) : null}
    </ScrollView>
  );
}
