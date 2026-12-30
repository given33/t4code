import { PositiveInt, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { T4ActiveWait } from "@t3tools/contracts/t4/activeWait";
import { T4ExternalWatchId } from "@t3tools/contracts/t4/externalWatch";
import { isValidElement, type ReactElement } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { mSource as m } from "gt-react";
import { activeWaitsBannerItem, type ActiveWaitsBannerInput } from "./ActiveWaitsBanner";

const subscriberThreadId = ThreadId.make("subscriber");
const at = "2026-12-01T10:00:00.000Z";

const ci = (
  id: string,
  status: T4ActiveWait["status"] = "waiting",
  runUrl: string | null = null,
  resumeHint: string | null = null,
): T4ActiveWait => ({
  kind: "ci_run",
  id: T4ExternalWatchId.make(id),
  subscriberThreadId,
  repository: "acme/app",
  runId: PositiveInt.make(42),
  runUrl,
  workflowName: "Release",
  status,
  resumeHint,
  createdAt: at,
  updatedAt: at,
});

function input(
  waits: ReadonlyArray<T4ActiveWait>,
  overrides: Partial<ActiveWaitsBannerInput> = {},
): ActiveWaitsBannerInput {
  return {
    subscriberThreadId,
    waits,
    canUnwatch: true,
    busy: false,
    renderTitle: (wait) => `title:${wait.id}`,
    onOpen: vi.fn(),
    onUnwatch: vi.fn(),
    onUnwatchAll: vi.fn(async () => {}),
    ...overrides,
  };
}

type ActionsProps = { readonly wait: T4ActiveWait; readonly input: ActiveWaitsBannerInput };

describe("activeWaitsBannerItem", () => {
  it("renders nothing without waits", () => {
    expect(activeWaitsBannerItem(input([]), m)).toBeNull();
  });

  it("shows a single in-progress CI wait as an info banner with its hint and actions", () => {
    const wait = ci("1", "in_progress", null, "Resumes when CI finishes");
    const item = activeWaitsBannerItem(input([wait]), m);
    expect(item).toMatchObject({
      id: `active-waits:${subscriberThreadId}`,
      group: "attention",
      variant: "info",
      title: "title:1",
      description: "Resumes when CI finishes",
    });
    const actions = item?.actions;
    expect(isValidElement(actions)).toBe(true);
    expect((actions as ReactElement<ActionsProps>).props.wait).toBe(wait);
  });

  it("warns when a CI run waits for approval and omits an empty hint", () => {
    const item = activeWaitsBannerItem(
      input([ci("2", "waiting", "https://github.com/acme/app/actions/runs/42")]),
      m,
    );
    expect(item?.variant).toBe("warning");
    expect(item).not.toHaveProperty("description");
  });

  it("collapses several waits into a count title with Details and Unwatch all", () => {
    const item = activeWaitsBannerItem(input([ci("1", "in_progress"), ci("2", "waiting")]), m);
    expect(item).toMatchObject({ variant: "warning", title: "Waiting on 2 tasks" });
    const actions = item?.actions as ReactElement<{ children: ReadonlyArray<unknown> }>;
    expect(actions.props.children.filter(Boolean)).toHaveLength(2);
  });

  it("keeps Details but hides Unwatch all without operate permission", () => {
    const item = activeWaitsBannerItem(
      input([ci("1", "in_progress"), ci("2", "waiting")], { canUnwatch: false }),
      m,
    );
    const actions = item?.actions as ReactElement<{ children: ReadonlyArray<unknown> }>;
    expect(actions.props.children.filter(Boolean)).toHaveLength(1);
  });
});
