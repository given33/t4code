import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { HomeListOptionsProvider, useHomeListOptions } from "./home-list-options";

const ENVIRONMENT = "env-1" as EnvironmentId;
const AVAILABLE = new Set([ENVIRONMENT, "env-2" as EnvironmentId]);

it("saves the scope from every update made in one event", async () => {
  const saved: unknown[] = [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  let controls: ReturnType<typeof useHomeListOptions> | undefined;
  function Probe() {
    const result = useHomeListOptions(AVAILABLE);
    useLayoutEffect(() => {
      controls = result;
    });
    return null;
  }

  const root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(
      <HomeListOptionsProvider
        projectGroupingMode="repository"
        saveFilters={(filters) => saved.push(filters)}
      >
        <Probe />
      </HomeListOptionsProvider>,
    ),
  );
  act(() => {
    controls!.setSelectedEnvironmentId(ENVIRONMENT);
    controls!.setSelectedProjectKey("env-1:project-1");
  });

  expect(saved.at(-1)).toEqual({
    environmentId: ENVIRONMENT,
    environmentIds: [ENVIRONMENT],
    projectKey: "env-1:project-1",
    projectKeys: ["env-1:project-1"],
  });
  expect(controls!.options.selectedEnvironmentId).toBe(ENVIRONMENT);
  expect(controls!.options.selectedProjectKey).toBe("env-1:project-1");
  act(() => controls!.setSelectedEnvironmentIds([...AVAILABLE]));
  expect(controls!.options.selectedEnvironmentIds).toEqual([]);
  expect(saved.at(-1)).toMatchObject({ environmentId: null, environmentIds: [] });
  act(() => controls!.setSelectedProjectKey(null));
  expect(saved.at(-1)).toMatchObject({ projectKey: null, projectKeys: [] });
  act(() => root.unmount());
});
