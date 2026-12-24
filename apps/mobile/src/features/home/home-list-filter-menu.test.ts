import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";

import { findAppBarMenuItem } from "../../components/ui/menuActionItems";
import type { WorkspaceEnvironment } from "../../state/workspaceModel";
import {
  buildHomeListFilterMenuItems,
  formatMultiSelectFilterLabel,
  homeListFilterEnvironments,
  toggleSelectedEnvironmentIds,
  toggleSelectedProjectKeys,
} from "./home-list-filter-menu";

function environment(
  environmentId: string,
  environmentLabel: string,
  isEnabled: boolean,
): WorkspaceEnvironment {
  return {
    environmentId: environmentId as EnvironmentId,
    environmentLabel,
    displayUrl: "",
    isRelayManaged: false,
    isEnabled,
    isPinned: false,
    connectionState: isEnabled ? "connected" : "available",
    connectionError: null,
    connectionErrorTraceId: null,
  };
}

it("offers only switched-on environments, sorted by label", () => {
  expect(
    homeListFilterEnvironments([
      environment("env-studio", "Studio", true),
      environment("env-laptop", "Laptop", false),
      environment("env-desk", "Desk", true),
    ]),
  ).toEqual([
    { environmentId: "env-desk", label: "Desk", connectionState: "connected", isPinned: false },
    { environmentId: "env-studio", label: "Studio", connectionState: "connected", isPinned: false },
  ]);
});

it("follows the user's saved environment order and falls back alphabetically for unlisted ones", () => {
  expect(
    homeListFilterEnvironments(
      [
        environment("env-work", "Work", true),
        environment("env-us4", "US4", true),
        environment("env-home", "Home", true),
        environment("env-win11", "Win11", true),
        environment("env-off", "Off", false),
      ],
      ["env-us4", "env-work"],
    ).map((entry) => entry.environmentId),
  ).toEqual(["env-us4", "env-work", "env-home", "env-win11"]);
});

it("includes sort order and group order menus when sort options are provided", () => {
  const sortOrders: string[] = [];
  const sectionOrders: readonly (readonly string[])[] = [];
  const items = buildHomeListFilterMenuItems({
    environments: [],
    projects: [],
    selectedEnvironmentId: null,
    selectedProjectKey: null,
    onEnvironmentChange: () => {},
    onProjectChange: () => {},
    sort: {
      sortOrder: "updated_at",
      sectionOrder: ["completed", "working", "idle"],
      workingShelfEnabled: true,
      onSortOrderChange: (order) => {
        sortOrders.push(order);
      },
      onSectionOrderChange: (order) => {
        (sectionOrders as Array<readonly string[]>).push(order);
      },
    },
  });
  expect(items.map((item) => item.id)).toEqual(["environment", "sort", "section-order"]);
  const sortGroup = items.find((item) => item.id === "sort");
  expect(sortGroup && "items" in sortGroup ? sortGroup.items.map((entry) => entry.id) : []).toEqual(
    ["sort:updated_at", "sort:created_at", "sort:manual"],
  );
  if (sortGroup && "items" in sortGroup) {
    const createdItem = sortGroup.items.find((entry) => entry.id === "sort:created_at");
    if (createdItem && "onPress" in createdItem) createdItem.onPress();
  }
  expect(sortOrders).toEqual(["created_at"]);
});

it("filters to an environment whose ID is all instead of resetting on Android", () => {
  const changes: (EnvironmentId | null)[] = [];
  const items = buildHomeListFilterMenuItems({
    environments: [{ environmentId: "all" as EnvironmentId, label: "Alpha" }],
    projects: [],
    selectedEnvironmentId: null,
    selectedProjectKey: null,
    onEnvironmentChange: (environmentId) => changes.push(environmentId),
    onProjectChange: () => {},
  });
  findAppBarMenuItem(items, "environment:all")?.onPress();
  expect(changes).toEqual(["all"]);
});

it("supports multi-select environments with All checked exclusively when empty", () => {
  const home = "env-home" as EnvironmentId;
  const work = "env-work" as EnvironmentId;
  const us4 = "env-us4" as EnvironmentId;
  const available = new Set<EnvironmentId>([home, work, us4]);

  // Empty selection => All checked, none of the devices below checked.
  const allItems = buildHomeListFilterMenuItems({
    environments: [
      { environmentId: home, label: "Home" },
      { environmentId: work, label: "Work" },
      { environmentId: us4, label: "US4" },
    ],
    projects: [],
    selectedEnvironmentId: null,
    selectedEnvironmentIds: [],
    selectedProjectKey: null,
    onEnvironmentChange: () => {},
    onToggleEnvironment: () => {},
    onClearEnvironments: () => {},
    onProjectChange: () => {},
  });
  expect(findAppBarMenuItem(allItems, "all-environments")?.selected).toBe(true);
  expect(findAppBarMenuItem(allItems, `environment:${home}`)?.selected).toBe(false);
  expect(findAppBarMenuItem(allItems, `environment:${work}`)?.selected).toBe(false);
  expect(findAppBarMenuItem(allItems, `environment:${us4}`)?.selected).toBe(false);

  // Toggle 1st, 2nd, 3rd (collapses to All), and untoggle back to All.
  const one = toggleSelectedEnvironmentIds([], home, available);
  expect(one).toEqual([home]);
  const two = toggleSelectedEnvironmentIds(one, us4, available);
  expect(two).toEqual([home, us4]);

  const multiItems = buildHomeListFilterMenuItems({
    environments: [
      { environmentId: home, label: "Home" },
      { environmentId: work, label: "Work" },
      { environmentId: us4, label: "US4" },
    ],
    projects: [],
    selectedEnvironmentId: null,
    selectedEnvironmentIds: two,
    selectedProjectKey: null,
    onEnvironmentChange: () => {},
    onToggleEnvironment: () => {},
    onClearEnvironments: () => {},
    onProjectChange: () => {},
  });
  expect(findAppBarMenuItem(multiItems, "all-environments")?.selected).toBe(false);
  expect(findAppBarMenuItem(multiItems, `environment:${home}`)?.selected).toBe(true);
  expect(findAppBarMenuItem(multiItems, `environment:${work}`)?.selected).toBe(false);
  expect(findAppBarMenuItem(multiItems, `environment:${us4}`)?.selected).toBe(true);

  expect(toggleSelectedEnvironmentIds(two, work, available)).toEqual([]);
  expect(toggleSelectedEnvironmentIds(one, home, available)).toEqual([]);
});

it("supports multi-select projects with All checked exclusively when empty", () => {
  const available = new Set(["repo:t4code", "repo:calends", "repo:notes"]);

  const allItems = buildHomeListFilterMenuItems({
    environments: [],
    projects: [
      { key: "repo:t4code", label: "t4code" },
      { key: "repo:calends", label: "calends" },
      { key: "repo:notes", label: "notes" },
    ],
    selectedEnvironmentId: null,
    selectedProjectKey: null,
    selectedProjectKeys: [],
    onEnvironmentChange: () => {},
    onProjectChange: () => {},
    onToggleProject: () => {},
    onClearProjects: () => {},
  });
  expect(findAppBarMenuItem(allItems, "project:all")?.selected).toBe(true);
  expect(findAppBarMenuItem(allItems, "project:repo:t4code")?.selected).toBe(false);
  expect(findAppBarMenuItem(allItems, "project:repo:calends")?.selected).toBe(false);
  expect(findAppBarMenuItem(allItems, "project:repo:notes")?.selected).toBe(false);

  const one = toggleSelectedProjectKeys([], "repo:t4code", available);
  expect(one).toEqual(["repo:t4code"]);
  const two = toggleSelectedProjectKeys(one, "repo:calends", available);
  expect(two).toEqual(["repo:t4code", "repo:calends"]);

  const toggled: string[] = [];
  let cleared = 0;
  const multiItems = buildHomeListFilterMenuItems({
    environments: [],
    projects: [
      { key: "repo:t4code", label: "t4code" },
      { key: "repo:calends", label: "calends" },
      { key: "repo:notes", label: "notes" },
    ],
    selectedEnvironmentId: null,
    selectedProjectKey: null,
    selectedProjectKeys: two,
    onEnvironmentChange: () => {},
    onProjectChange: () => {},
    onToggleProject: (key) => toggled.push(key),
    onClearProjects: () => {
      cleared += 1;
    },
  });
  expect(findAppBarMenuItem(multiItems, "project:all")?.selected).toBe(false);
  expect(findAppBarMenuItem(multiItems, "project:repo:t4code")?.selected).toBe(true);
  expect(findAppBarMenuItem(multiItems, "project:repo:calends")?.selected).toBe(true);
  expect(findAppBarMenuItem(multiItems, "project:repo:notes")?.selected).toBe(false);

  findAppBarMenuItem(multiItems, "project:repo:notes")?.onPress();
  findAppBarMenuItem(multiItems, "project:all")?.onPress();
  expect(toggled).toEqual(["repo:notes"]);
  expect(cleared).toBe(1);

  expect(toggleSelectedProjectKeys(two, "repo:notes", available)).toEqual([]);
  expect(toggleSelectedProjectKeys(one, "repo:t4code", available)).toEqual([]);
});

it("collapses multi-select filter pill labels to a count when >2 items or too wide", () => {
  const labels = {
    all: "All projects",
    count: (count: number) => `${count} projects`,
  };
  expect(formatMultiSelectFilterLabel([], labels)).toBe("All projects");
  expect(formatMultiSelectFilterLabel(["imetn/t4code"], labels)).toBe("imetn/t4code");
  expect(formatMultiSelectFilterLabel(["Home", "US4"], labels)).toBe("Home, US4");
  expect(formatMultiSelectFilterLabel(["imetn/t4code", "Calends RN"], labels)).toBe("2 projects");
  expect(formatMultiSelectFilterLabel(["Home", "Work", "US4"], labels)).toBe("3 projects");
  expect(formatMultiSelectFilterLabel(["开发机一号", "测试机二号"], labels)).toBe("2 projects");
});
