import { assert, describe, it } from "@effect/vitest";
import type {
  DesktopTelemetryCancelDesktopUpdate,
  DesktopTelemetryCommitDesktopUpdate,
  DesktopTelemetryRequestDesktopUpdate,
  DesktopUpdateStatusReport,
} from "@t3tools/contracts/resourceTelemetry";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import type * as DesktopState from "../app/DesktopState.ts";
import * as DesktopTelemetryPublisher from "../telemetry/DesktopTelemetryPublisher.ts";
import * as DesktopRemoteUpdates from "./DesktopRemoteUpdates.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";
import { makeHarness } from "./updatesTestHarness.ts";

const settle = Effect.gen(function* () {
  for (let i = 0; i < 20; i += 1) {
    yield* Effect.yieldNow;
    yield* Effect.promise(() => Promise.resolve());
  }
});

const request = (requestId: string): DesktopTelemetryRequestDesktopUpdate => ({
  version: 1,
  type: "requestDesktopUpdate",
  requestId,
});

const terminalReports = (reports: readonly DesktopUpdateStatusReport[]) =>
  reports.filter((report) => report.outcome !== undefined);

function runRemoteUpdatesTest(
  harness: ReturnType<typeof makeHarness>,
  body: (context: {
    readonly reports: DesktopUpdateStatusReport[];
    readonly requests: Queue.Queue<DesktopTelemetryRequestDesktopUpdate>;
  }) => Effect.Effect<void, never, DesktopUpdates.DesktopUpdates | DesktopState.DesktopState>,
) {
  return Effect.scoped(
    Effect.gen(function* () {
      const requests = yield* Queue.unbounded<DesktopTelemetryRequestDesktopUpdate>();
      const commits = yield* Queue.unbounded<DesktopTelemetryCommitDesktopUpdate>();
      const cancellations = yield* Queue.unbounded<DesktopTelemetryCancelDesktopUpdate>();
      const reports: DesktopUpdateStatusReport[] = [];
      const publisher = DesktopTelemetryPublisher.DesktopTelemetryPublisher.of({
        latest: Effect.succeedNone,
        changes: Stream.empty,
        encoded: Stream.empty,
        handleControlForSource: () => Effect.void,
        removeControlSource: () => Effect.void,
        publishUpdateReport: (report) =>
          Effect.sync(() => {
            reports.push(report);
          }),
        updateRequests: Stream.fromQueue(requests),
        updateCommits: Stream.fromQueue(commits),
        updateCancellations: Stream.fromQueue(cancellations),
      });

      const updates = yield* DesktopUpdates.DesktopUpdates;
      yield* updates.configure;
      yield* DesktopRemoteUpdates.listen.pipe(
        Effect.provideService(DesktopTelemetryPublisher.DesktopTelemetryPublisher, publisher),
      );
      yield* settle;
      yield* body({ reports, requests });
    }),
  ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
}

describe("DesktopRemoteUpdates (T4)", () => {
  it.effect(
    "clears the release floor after a same-track target fails so later checks still offer updates",
    () => {
      const harness = makeHarness({ beforeSetUpdateChannel: Effect.void });

      return runRemoteUpdatesTest(harness, ({ reports, requests }) =>
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* Queue.offer(requests, {
            ...request("req-missing-target"),
            channel: "latest",
            targetVersion: "1.2.5",
          });
          yield* settle;
          harness.emit("update-available", { version: "1.2.4" });
          yield* settle;

          assert.deepEqual(
            terminalReports(reports).map((report) => [report.outcome, report.reason]),
            [["failed", "The desktop app found no build of 1.2.5."]],
          );
          assert.isNull((yield* updates.getState).availableVersion);

          yield* Queue.offer(requests, request("req-plain-after-failed-floor"));
          yield* settle;
          harness.emit("update-available", { version: "1.2.4" });
          yield* settle;
          assert.equal((yield* updates.getState).availableVersion, "1.2.4");
        }),
      );
    },
  );

  it.effect(
    "rejects an upstream non-t4 target version on a T4 build without poisoning future update checks",
    () => {
      const harness = makeHarness({
        appVersion: "0.1.12-t4.12",
        beforeSetUpdateChannel: Effect.void,
      });

      return runRemoteUpdatesTest(harness, ({ reports, requests }) =>
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* Queue.offer(requests, {
            ...request("req-upstream-0113"),
            channel: "latest",
            targetVersion: "0.1.13",
          });
          yield* settle;

          assert.deepEqual(
            terminalReports(reports).map((report) => [report.outcome, report.reason]),
            [["failed", "This T4 Code build cannot update to upstream release 0.1.13."]],
          );
          assert.equal(harness.checkCount(), 0);

          yield* updates.check("manual");
          yield* settle;
          harness.emit("update-available", { version: "0.1.12-t4.13" });
          yield* settle;
          assert.equal((yield* updates.getState).availableVersion, "0.1.12-t4.13");
        }),
      );
    },
  );
});
