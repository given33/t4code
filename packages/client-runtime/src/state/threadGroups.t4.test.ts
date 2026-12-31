import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  MOBILE_DEFAULT_STORED_LAYOUT,
  moveSidebarRowToken,
  resolveSidebarRowLayout,
} from "../threadRowLayout.ts";
import { threadGroupRowLayout, threadGroupRows } from "./threadGroups.ts";
import type { EnvironmentThreadShell } from "./models.ts";

function makeGroupedThread(input: {
  readonly id: string;
  readonly environmentId?: string;
  readonly projectId?: string;
  readonly model?: string;
  readonly instanceId?: string;
  readonly prNumber?: number;
}): EnvironmentThreadShell {
  return {
    environmentId: EnvironmentId.make(input.environmentId ?? "home"),
    id: input.id,
    projectId: ProjectId.make(input.projectId ?? "app"),
    group: { id: "grp-demo", name: "Demo" },
    modelSelection: {
      provider: "codex",
      instanceId: ProviderInstanceId.make(input.instanceId ?? "codex"),
      model: input.model ?? "gpt-6.2-astra",
    },
    pullRequests:
      input.prNumber !== undefined
        ? [
            {
              host: "github.com",
              repository: "acme/app",
              number: input.prNumber,
              url: `https://github.com/acme/app/pull/${input.prNumber}`,
              source: "manual",
              snapshot: null,
            },
          ]
        : [],
  } as unknown as EnvironmentThreadShell;
}

describe("threadGroupRowLayout", () => {
  it("hides provider icons and collapses grouped rows to a single line when agents is hidden", () => {
    const first = makeGroupedThread({
      id: "t1",
      instanceId: "codex",
      model: "gpt-6.2-astra",
    });
    const second = makeGroupedThread({
      id: "t2",
      instanceId: "antigravity",
      model: "gemini-4-neon",
      prNumber: 42,
    });
    const row = threadGroupRows([first, second]).get(first)!;
    expect(row.differences.model).toBe(true);
    expect(row.differences.pullRequest).toBe(true);
    expect(row.differences.multiline).toBe(true);

    const defaultMobileLayout = resolveSidebarRowLayout({}, MOBILE_DEFAULT_STORED_LAYOUT);
    const defaultGrouped = threadGroupRowLayout(row.differences, defaultMobileLayout);
    expect(defaultGrouped.bottom.map((token) => token.id)).toEqual(["agents"]);
    expect(defaultGrouped.keepLines).toEqual(["middle", "bottom"]);

    const withoutAgents = moveSidebarRowToken(
      defaultMobileLayout,
      "agents",
      "hidden",
      Number.POSITIVE_INFINITY,
    );
    const compactGrouped = threadGroupRowLayout(row.differences, withoutAgents);
    expect(compactGrouped.top.map((token) => token.id)).toEqual(["title", "pullRequest"]);
    expect(compactGrouped.bottom).toEqual([]);
    expect(compactGrouped.keepLines).toEqual([]);
    expect(compactGrouped.hidden.some((token) => token.id === "agents")).toBe(true);
  });

  it("also respects hiding environment, pullRequest, projectIcon, and showing subagents", () => {
    const first = makeGroupedThread({
      id: "t1",
      environmentId: "home",
      projectId: "p1",
      instanceId: "codex",
      model: "gpt-6.2-astra",
    });
    const second = makeGroupedThread({
      id: "t2",
      environmentId: "work",
      projectId: "p2",
      instanceId: "antigravity",
      model: "gemini-4-neon",
      prNumber: 9,
    });
    const row = threadGroupRows([first, second]).get(first)!;

    let customLayout = resolveSidebarRowLayout({}, MOBILE_DEFAULT_STORED_LAYOUT);
    for (const id of ["agents", "environment", "pullRequest", "projectIcon"] as const) {
      customLayout = moveSidebarRowToken(customLayout, id, "hidden", Number.POSITIVE_INFINITY);
    }
    const minimal = threadGroupRowLayout(row.differences, customLayout);
    expect(minimal.top.map((token) => token.id)).toEqual(["title"]);
    expect(minimal.bottom).toEqual([]);
    expect(minimal.keepLines).toEqual([]);

    const withSubagents = moveSidebarRowToken(
      customLayout,
      "subagents",
      "bottom",
      Number.POSITIVE_INFINITY,
    );
    const groupedWithSubagents = threadGroupRowLayout(row.differences, withSubagents);
    expect(groupedWithSubagents.top.map((token) => token.id)).toEqual(["title", "subagents"]);
    expect(groupedWithSubagents.bottom).toEqual([]);
  });
});
