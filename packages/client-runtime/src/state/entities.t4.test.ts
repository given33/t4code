import { RunId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { resolveThreadWaitingStartedAt } from "./models.ts";

describe("V2 client presentation (T4)", () => {
  it("keeps waiting duration anchored to the task start across intermediate wake turns", () => {
    const promptAt = "2026-11-29T00:43:44.000Z";
    const wakeStartedAt = "2026-11-29T01:13:38.000Z";
    const wakeCompletedAt = "2026-11-29T01:15:30.000Z";
    const runId = RunId.make("run-wake-50");

    expect(
      resolveThreadWaitingStartedAt({
        latestRun: {
          runId,
          requestedAt: wakeStartedAt,
          startedAt: wakeStartedAt,
          completedAt: wakeCompletedAt,
        },
        runtime: { activeRunId: null, activityStartedAt: null },
        latestUserAuthoredMessageAt: promptAt,
        latestUserMessageAt: wakeStartedAt,
      }),
    ).toBe(promptAt);

    expect(
      resolveThreadWaitingStartedAt({
        latestRun: {
          runId,
          requestedAt: wakeStartedAt,
          startedAt: wakeStartedAt,
          completedAt: null,
        },
        runtime: { activeRunId: runId, activityStartedAt: promptAt },
        latestUserAuthoredMessageAt: promptAt,
      }),
    ).toBe(promptAt);

    expect(
      resolveThreadWaitingStartedAt({
        latestRun: {
          runId,
          requestedAt: wakeStartedAt,
          startedAt: wakeStartedAt,
          completedAt: wakeCompletedAt,
        },
        runtime: { activeRunId: null, activityStartedAt: null },
        latestUserAuthoredMessageAt: null,
      }),
    ).toBe(wakeStartedAt);
  });
});
