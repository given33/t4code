import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../test-fixtures";
import {
  isThreadInProjectGroupedCompletedShelf,
  resolveSidebarDropTarget,
  sidebarMarkerId,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
} from "./Sidebar.logic";

const row = (key: string, section: SidebarSection): SidebarListItem => ({
  kind: "thread",
  key,
  section,
});
const marker = (marker: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker });

describe("Sidebar.logic (T4)", () => {
  it("allows Active reordering and group drops when the Working shelf sits above Active", () => {
    const listed: SidebarListItem[] = [
      marker("pinned-header"),
      row("p1", "pinned"),
      marker("pinned-divider"),
      marker("working-header"),
      row("w1", "working"),
      marker("active-placeholder"),
      { kind: "group", key: "heading:G", section: "active", group: "G" },
      { kind: "thread", key: "g1", section: "active", group: "G" },
      { kind: "thread", key: "g2", section: "active", group: "G" },
      { kind: "group", key: "heading:H", section: "active", group: "H" },
      { kind: "thread", key: "h1", section: "active", group: "H" },
      row("a1", "active"),
      marker("settled-header"),
      marker("settled-placeholder"),
    ];
    const joinTop = resolveSidebarDropTarget(listed, "a1", "g1")!;
    expect(joinTop.section).toBe("active");
    expect(joinTop.group).toBe("G");
    expect(joinTop.activeOrder).toEqual(["a1", "g1", "g2", "h1"]);
    expect(joinTop.bounds).toEqual({ before: null, after: "g1" });

    expect(
      resolveSidebarDropTarget(listed, "a1", sidebarMarkerId("active-placeholder")),
    ).toBeNull();
    const groupToTop = resolveSidebarDropTarget(
      listed,
      "heading:H",
      sidebarMarkerId("active-placeholder"),
    )!;
    expect(groupToTop.section).toBe("active");
    expect(groupToTop.activeOrder).toEqual(["h1", "g1", "g2", "a1"]);
    expect(groupToTop.bounds).toEqual({ before: null, after: "g1" });

    const unpinBelowGroups = resolveSidebarDropTarget(listed, "p1", "a1")!;
    expect(unpinBelowGroups.section).toBe("active");
    expect(unpinBelowGroups.group).toBeNull();
    expect(unpinBelowGroups.activeOrder).toEqual(["g1", "g2", "h1", "a1", "p1"]);

    expect(resolveSidebarDropTarget(listed, "a1", sidebarMarkerId("working-header"))).toBeNull();
    expect(resolveSidebarDropTarget(listed, "a1", "w1")).toBeNull();

    const ungrouped: SidebarListItem[] = [
      marker("pinned-header"),
      row("p1", "pinned"),
      marker("pinned-divider"),
      marker("working-header"),
      row("w1", "working"),
      marker("active-placeholder"),
      row("a1", "active"),
      row("a2", "active"),
      marker("settled-header"),
    ];
    const reorder = resolveSidebarDropTarget(ungrouped, "a2", "a1")!;
    expect(reorder.section).toBe("active");
    expect(reorder.activeOrder).toEqual(["a2", "a1"]);
    const unpinTop = resolveSidebarDropTarget(ungrouped, "p1", sidebarMarkerId("pinned-divider"))!;
    expect(unpinTop.section).toBe("active");
    expect(unpinTop.activeOrder).toEqual(["p1", "a1", "a2"]);
    expect(resolveSidebarDropTarget(ungrouped, "a2", "w1")).toBeNull();
  });

  describe("isThreadInProjectGroupedCompletedShelf", () => {
    const now = "2026-03-09T10:10:00.000Z";
    const completedAt = "2026-03-09T10:05:00.000Z";
    const base = makeThreadFixture({
      runtime: null,
      latestRun: {
        runId: "run-1" as never,
        status: "completed",
        requestedAt: "2026-03-09T10:00:00.000Z",
        startedAt: "2026-03-09T10:00:00.000Z",
        completedAt,
        assistantMessageId: null,
      },
      lastVisitedAt: "2026-03-09T10:01:00.000Z",
    });

    it("includes unseen completed runs and moves them out once visited", () => {
      expect(
        isThreadInProjectGroupedCompletedShelf(base, {
          now,
          lastVisitedAt: "2026-03-09T10:01:00.000Z",
        }),
      ).toBe(true);

      expect(
        isThreadInProjectGroupedCompletedShelf(base, {
          now,
          lastVisitedAt: "2026-03-09T10:06:00.000Z",
        }),
      ).toBe(false);
    });

    it("excludes interrupted/cancelled runs and idle/working threads", () => {
      expect(
        isThreadInProjectGroupedCompletedShelf(
          {
            ...base,
            latestRun: { ...base.latestRun!, status: "interrupted" },
          },
          { now, lastVisitedAt: "2026-03-09T10:01:00.000Z" },
        ),
      ).toBe(false);

      expect(
        isThreadInProjectGroupedCompletedShelf(
          {
            ...base,
            runtime: {
              status: "idle",
              activeRunId: null,
              providerInstanceId: "codex" as never,
              providerName: "Codex",
              lastError: null,
              updatedAt: completedAt,
            },
          },
          { now, lastVisitedAt: "2026-03-09T10:01:00.000Z" },
        ),
      ).toBe(false);
    });

    it("includes unseen failures, pending attention, and unvisited snooze wakes", () => {
      const failedThread = {
        ...base,
        runtime: {
          status: "failed" as const,
          activeRunId: null,
          providerInstanceId: "codex" as never,
          providerName: "Codex",
          lastError: "boom",
          updatedAt: completedAt,
        },
        latestRun: { ...base.latestRun!, status: "failed" as const },
      };
      expect(
        isThreadInProjectGroupedCompletedShelf(failedThread, {
          now,
          lastVisitedAt: "2026-03-09T10:01:00.000Z",
        }),
      ).toBe(true);
      expect(
        isThreadInProjectGroupedCompletedShelf(failedThread, {
          now,
          lastVisitedAt: "2026-03-09T10:06:00.000Z",
        }),
      ).toBe(false);

      expect(
        isThreadInProjectGroupedCompletedShelf(
          { ...base, hasPendingApprovals: true },
          { now, lastVisitedAt: "2026-03-09T10:06:00.000Z" },
        ),
      ).toBe(true);

      expect(
        isThreadInProjectGroupedCompletedShelf(
          {
            ...base,
            snoozedAt: "2026-03-09T10:00:00.000Z",
            snoozedUntil: "2026-03-09T10:08:00.000Z",
          },
          { now, lastVisitedAt: "2026-03-09T10:06:00.000Z" },
        ),
      ).toBe(true);
      expect(
        isThreadInProjectGroupedCompletedShelf(
          {
            ...base,
            snoozedAt: "2026-03-09T10:00:00.000Z",
            snoozedUntil: "2026-03-09T10:08:00.000Z",
          },
          { now, lastVisitedAt: "2026-03-09T10:09:00.000Z" },
        ),
      ).toBe(false);
    });
  });
});
