import { describe, expect, it } from "vite-plus/test";

import {
  moveThreadDetailsBlock,
  resolveThreadDetailsOrder,
  resolveThreadDetailsVisibility,
  setThreadDetailsItem,
  THREAD_DETAILS_ITEMS,
} from "./threadDetailsItems";

const usage = THREAD_DETAILS_ITEMS.find((item) => item.id === "usage")!;
const servers = THREAD_DETAILS_ITEMS.find((item) => item.id === "servers")!;

describe("thread details items", () => {
  it.each([
    {
      legacy: false,
      items: {},
      usage: false,
      context: true,
      connectors: true,
      repositories: true,
    },
    {
      legacy: true,
      items: {},
      usage: true,
      context: true,
      connectors: true,
      repositories: true,
    },
    {
      legacy: true,
      items: { usage: false },
      usage: false,
      context: true,
      connectors: true,
      repositories: true,
    },
    {
      legacy: false,
      items: { usage: true, context: false, retired: false, gitActions: false },
      usage: true,
      context: false,
      connectors: true,
      repositories: false,
    },
  ])(
    "resolves Usage, Context, Connectors, and Repositories from overrides and the retired Labs flag: %o",
    (row) => {
      const visibility = resolveThreadDetailsVisibility({
        threadDetailsItems: row.items,
        threadDetailsUsageEnabled: row.legacy,
      });
      expect(visibility.usage).toBe(row.usage);
      expect(visibility.context).toBe(row.context);
      expect(visibility.connectors).toBe(row.connectors);
      expect(visibility.servers).toBe(true);
      expect(visibility.gitActions).toBe(false);
      expect(visibility.branch).toBe(true);
      expect(visibility.changes).toBe(true);
      expect(visibility.repositories).toBe(row.repositories);
    },
  );

  it.each([
    { items: { repositories: false }, gitActions: false },
    { items: { gitActions: false }, gitActions: false },
  ])("Repositories follows Git actions unless set on its own: %o", (row) => {
    const visibility = resolveThreadDetailsVisibility({
      threadDetailsItems: row.items,
      threadDetailsUsageEnabled: false,
    });
    expect(visibility.gitActions).toBe(row.gitActions);
    expect(visibility.repositories).toBe(false);
  });

  it.each([{}, { gitActions: false }, { gitActions: true, repositories: false }])(
    "keeps Repositories where it was when Git actions changes: %o",
    (items) => {
      const settings = { threadDetailsItems: items, threadDetailsUsageEnabled: false };
      const before = resolveThreadDetailsVisibility(settings);
      const gitActions = THREAD_DETAILS_ITEMS.find((item) => item.id === "gitActions")!;
      const after = resolveThreadDetailsVisibility({
        ...settings,
        threadDetailsItems: setThreadDetailsItem(settings, gitActions, !before.gitActions),
      });
      expect(after.gitActions).toBe(!before.gitActions);
      expect(after.repositories).toBe(before.repositories);
    },
  );

  it("stores only choices that differ from the default", () => {
    const legacyOn = { threadDetailsItems: {}, threadDetailsUsageEnabled: true };
    expect(setThreadDetailsItem(legacyOn, usage, false)).toEqual({ usage: false });
    expect(setThreadDetailsItem(legacyOn, usage, true)).toEqual({});

    const hidden = { threadDetailsItems: { servers: false }, threadDetailsUsageEnabled: false };
    expect(setThreadDetailsItem(hidden, servers, true)).toEqual({});
  });
  it("orders blocks from the saved list, keeping unknown ids out and missing ones near their default neighbor", () => {
    expect(
      resolveThreadDetailsOrder({
        threadDetailsOrder: ["relationships", "retired", "environment", "branch", "relationships"],
      }),
    ).toEqual([
      "relationships",
      "tasks",
      "usage",
      "machineLoad",
      "connectors",
      "context",
      "environment",
      "workspace",
      "openIn",
      "scripts",
      "branch",
      "git",
      "repositories",
      "servers",
      "automations",
    ]);
  });

  it("saves an order equal to the default as empty", () => {
    const order = resolveThreadDetailsOrder({ threadDetailsOrder: [] });
    const moved = moveThreadDetailsBlock(order, "usage", "environment");
    expect(moved[0]).toBe("usage");
    expect(
      moveThreadDetailsBlock(
        resolveThreadDetailsOrder({ threadDetailsOrder: moved }),
        "usage",
        "tasks",
      ),
    ).toEqual([]);
    expect(moveThreadDetailsBlock(order, "environment", "workspace").slice(0, 2)).toEqual([
      "workspace",
      "environment",
    ]);
  });
});
