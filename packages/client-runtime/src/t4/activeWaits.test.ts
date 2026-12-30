import { PositiveInt, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { T4ActiveWait, T4ActiveWaitEvent } from "@t3tools/contracts/t4/activeWait";
import { T4ExternalWatchId } from "@t3tools/contracts/t4/externalWatch";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "@effect/vitest";

import {
  applyActiveWaitEventForEnvironment,
  EMPTY_THREAD_WAITS_MAP,
  formatActiveWaitBadge,
  formatActiveWaitTitle,
  summarizeThreadActiveWaits,
} from "./activeWaits.ts";

const threadA = ThreadId.make("thread-a");
const threadB = ThreadId.make("thread-b");
const at = "2026-12-01T10:00:00.000Z";

const ci = (
  subscriberThreadId: ThreadId,
  id: string,
  overrides: Partial<T4ActiveWait> = {},
): T4ActiveWait => ({
  kind: "ci_run",
  id: T4ExternalWatchId.make(id),
  subscriberThreadId,
  repository: "acme/app",
  runId: PositiveInt.make(42),
  runUrl: "https://github.com/acme/app/actions/runs/42",
  workflowName: "Release",
  status: "in_progress",
  resumeHint: null,
  createdAt: at,
  updatedAt: at,
  ...overrides,
});

describe("applyActiveWaitEventForEnvironment", () => {
  it("keeps untouched thread arrays and the map itself stable across snapshots", () => {
    const first = applyActiveWaitEventForEnvironment(EMPTY_THREAD_WAITS_MAP, {
      type: "snapshot",
      waits: [ci(threadA, "1"), ci(threadA, "2"), ci(threadB, "3")],
    });
    expect(first.get(threadA)).toHaveLength(2);
    expect(first.get(threadB)).toHaveLength(1);

    const same = applyActiveWaitEventForEnvironment(first, {
      type: "snapshot",
      waits: [ci(threadA, "1"), ci(threadA, "2"), ci(threadB, "3")],
    });
    expect(same).toBe(first);

    const changed = applyActiveWaitEventForEnvironment(first, {
      type: "snapshot",
      waits: [ci(threadA, "1"), ci(threadA, "2"), ci(threadB, "3", { status: "waiting" })],
    });
    expect(changed).not.toBe(first);
    expect(changed.get(threadA)).toBe(first.get(threadA));
    expect(changed.get(threadB)?.[0]).toMatchObject({ status: "waiting" });

    const removed = applyActiveWaitEventForEnvironment(changed, {
      type: "snapshot",
      waits: [ci(threadA, "1"), ci(threadA, "2")],
    });
    expect(removed.has(threadB)).toBe(false);
    expect(removed.get(threadA)).toBe(first.get(threadA));
  });

  it("applies thread updates without disturbing other threads and drops emptied threads", () => {
    const initial = applyActiveWaitEventForEnvironment(EMPTY_THREAD_WAITS_MAP, {
      type: "snapshot",
      waits: [ci(threadA, "1"), ci(threadB, "3")],
    });
    const unchanged = applyActiveWaitEventForEnvironment(initial, {
      type: "thread_updated",
      subscriberThreadId: threadA,
      waits: [ci(threadA, "1")],
    });
    expect(unchanged).toBe(initial);

    const updated = applyActiveWaitEventForEnvironment(initial, {
      type: "thread_updated",
      subscriberThreadId: threadA,
      waits: [ci(threadA, "1", { status: "waiting" })],
    });
    expect(updated.get(threadB)).toBe(initial.get(threadB));
    expect(updated.get(threadA)?.[0]).toMatchObject({ status: "waiting" });

    const cleared = applyActiveWaitEventForEnvironment(updated, {
      type: "thread_updated",
      subscriberThreadId: threadA,
      waits: [],
    });
    expect(cleared.has(threadA)).toBe(false);
    expect(cleared.get(threadB)).toBe(initial.get(threadB));
    expect(
      applyActiveWaitEventForEnvironment(cleared, {
        type: "thread_updated",
        subscriberThreadId: threadA,
        waits: [],
      }),
    ).toBe(cleared);
  });

  it.effect("folds a burst of events through Stream.scan without emitting the empty seed", () =>
    Effect.gen(function* () {
      const events: ReadonlyArray<T4ActiveWaitEvent> = [
        { type: "snapshot", waits: [ci(threadA, "1")] },
        { type: "thread_updated", subscriberThreadId: threadB, waits: [ci(threadB, "2")] },
        { type: "thread_updated", subscriberThreadId: threadA, waits: [] },
      ];
      const states = yield* Stream.fromIterable(events).pipe(
        Stream.scan(() => EMPTY_THREAD_WAITS_MAP, applyActiveWaitEventForEnvironment),
        Stream.drop(1),
        Stream.runCollect,
      );
      expect(states.map((state) => [...state.keys()])).toEqual([
        [threadA],
        [threadA, threadB],
        [threadB],
      ]);
      expect(states[1]!.get(threadA)).toBe(states[0]!.get(threadA));
    }),
  );
});

describe("summarizeThreadActiveWaits", () => {
  it("prioritizes CI approval and counts active CI watches", () => {
    const approval = ci(threadA, "2", { status: "waiting" });
    expect(summarizeThreadActiveWaits([ci(threadA, "0"), approval])).toEqual({
      count: 2,
      ciCount: 2,
      needsAttention: true,
      attentionKind: "ci_approval",
      primary: approval,
    });
    expect(summarizeThreadActiveWaits([])).toEqual({
      count: 0,
      ciCount: 0,
      needsAttention: false,
      attentionKind: null,
      primary: null,
    });
  });
});

describe("active wait copy", () => {
  it("formats CI wait titles", () => {
    expect(formatActiveWaitTitle(ci(threadA, "2", { status: "waiting" }))).toBe(
      "CI waiting for approval: Release",
    );
    expect(
      formatActiveWaitTitle(
        ci(threadA, "2", { status: "discovering", workflowName: null, runId: null }),
      ),
    ).toBe("Looking for CI run: acme/app");
    expect(formatActiveWaitTitle(ci(threadA, "2", { workflowName: null }))).toBe(
      "Waiting on CI: acme/app #42",
    );
  });

  it("formats compact badges", () => {
    const badge = (waits: ReadonlyArray<T4ActiveWait>) =>
      formatActiveWaitBadge(summarizeThreadActiveWaits(waits));
    expect(badge([ci(threadA, "1", { status: "waiting" })])).toBe("CI approval");
    expect(badge([ci(threadA, "1")])).toBe("Waiting on CI");
    expect(badge([ci(threadA, "1"), ci(threadA, "2")])).toBe("Waiting (2)");
  });
});
