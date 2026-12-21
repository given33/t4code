import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { isPreviousAgentFailureStale, STALE_PREVIOUS_AGENT_FAILURE_MS } from "./sideChatGrouping";

const utc = (iso: string) => DateTime.makeUnsafe(iso);

describe("isPreviousAgentFailureStale", () => {
  const failedAt = utc("2026-12-20T10:00:00.000Z");
  const nowMs = Date.parse("2026-12-20T12:00:00.000Z");

  it("keeps a recent failure active while the parent thread has not moved on", () => {
    expect(
      isPreviousAgentFailureStale({
        status: "failed",
        failedAt,
        parentThread: {
          settledOverride: null,
          latestUserAuthoredMessageAt: utc("2026-12-20T09:55:00.000Z"),
        },
        nowMs,
      }),
    ).toBe(false);
  });

  it("clears a failure once the user sends a newer message in the parent thread", () => {
    expect(
      isPreviousAgentFailureStale({
        status: "failed",
        failedAt,
        parentThread: {
          settledOverride: null,
          latestUserAuthoredMessageAt: utc("2026-12-20T10:05:00.000Z"),
        },
        nowMs,
      }),
    ).toBe(true);
  });

  it("clears a failure when the child thread is archived or deleted", () => {
    expect(
      isPreviousAgentFailureStale({
        status: "failed",
        failedAt,
        childThread: { archivedAt: utc("2026-12-20T10:01:00.000Z"), deletedAt: null },
        nowMs,
      }),
    ).toBe(true);
    expect(
      isPreviousAgentFailureStale({
        status: "error",
        failedAt,
        childThread: { archivedAt: null, deletedAt: utc("2026-12-20T10:01:00.000Z") },
        nowMs,
      }),
    ).toBe(true);
  });

  it("clears a failure when the parent thread is settled or after 24 hours", () => {
    expect(
      isPreviousAgentFailureStale({
        status: "failed",
        failedAt,
        parentThread: { settledOverride: "settled", latestUserAuthoredMessageAt: null },
        nowMs,
      }),
    ).toBe(true);
    expect(
      isPreviousAgentFailureStale({
        status: "failed",
        failedAt,
        parentThread: { settledOverride: null, latestUserAuthoredMessageAt: null },
        nowMs: Date.parse("2026-12-20T10:00:00.000Z") + STALE_PREVIOUS_AGENT_FAILURE_MS,
      }),
    ).toBe(true);
  });

  it("returns false for non-failed statuses", () => {
    expect(
      isPreviousAgentFailureStale({
        status: "completed",
        failedAt,
        parentThread: { settledOverride: "settled", latestUserAuthoredMessageAt: null },
        nowMs,
      }),
    ).toBe(false);
  });
});
