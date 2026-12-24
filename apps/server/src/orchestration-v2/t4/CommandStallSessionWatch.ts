import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import {
  formatCommandStallSteerMessage,
  formatCommandStallSystemNotice,
  makeCommandStallWatchdog,
  type CommandStallEvent,
} from "../CommandStallWatchdog.ts";
import * as EventSink from "../EventSink.ts";
import * as ProjectionStore from "../ProjectionStore.ts";

export interface CommandStallSessionEntry {
  readonly runtime: ProviderAdapter.ProviderAdapterSessionRuntime;
  readonly exposedRuntime: ProviderAdapter.ProviderAdapterSessionRuntime;
}

/**
 * Builds the per-session command stall watch: steers a stalled command's turn when safe,
 * otherwise writes a warning notice. Returns a stream transform for the session's event pump.
 */
export const make = Effect.fn("CommandStallSessionWatch.make")(function* <
  Entry extends CommandStallSessionEntry,
>(deps: {
  readonly shutdownSignal: { readonly received: boolean };
  /** The entry is still the live session and the thread is still attached to it. */
  readonly isAttached: (entry: Entry, threadId: ThreadId) => Effect.Effect<boolean>;
}) {
  const eventSink = yield* EventSink.EventSinkV2;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const projectionStore = yield* ProjectionStore.ProjectionStoreV2;

  const hasPendingUserInteraction = Effect.fn("ProviderSessionManager.hasPendingUserInteraction")(
    function* (threadId: ThreadId) {
      const projection = yield* projectionStore.getThreadRecords(
        threadId,
        ["runtimeRequests", "turnItems"],
        {
          turnItemTypes: ["secret_request", "link_request", "handoff_request", "feedback_request"],
          turnItemStatuses: ["waiting", "pending"],
        },
      );
      return (
        projection.runtimeRequests.some((request) => request.status === "pending") ||
        projection.turnItems.length > 0
      );
    },
  );

  const writeCommandStallNotice = Effect.fn("ProviderSessionManager.writeCommandStallNotice")(
    function* (
      entry: Entry,
      stall: CommandStallEvent,
      runId: RunId,
      nodeId: OrchestrationV2TurnItem["nodeId"],
    ) {
      const { turnItems } = yield* projectionStore.getThreadRecords(stall.threadId, ["turnItems"], {
        runIds: [runId],
      });
      const now = yield* DateTime.now;
      const notice = formatCommandStallSystemNotice(stall);
      yield* eventSink.write({
        events: [
          {
            id: yield* idAllocator.allocate.event({
              threadId: stall.threadId,
              providerSessionId: entry.runtime.providerSessionId,
            }),
            type: "turn-item.updated",
            threadId: stall.threadId,
            runId,
            providerInstanceId: entry.runtime.instanceId,
            occurredAt: now,
            payload: {
              id: idAllocator.derive.runSignalTurnItem({
                runId,
                signal: "command-stall-watchdog",
              }),
              threadId: stall.threadId,
              runId,
              nodeId,
              providerThreadId: stall.providerThreadId,
              providerTurnId: stall.providerTurnId,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: Math.max(0, ...turnItems.map((item) => item.ordinal)) + 1,
              status: "completed",
              title: notice.title,
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "system_notice",
              level: "warning",
              message: notice.message,
            },
          },
        ],
      });
    },
  );

  const handleStalledCommand = Effect.fn("ProviderSessionManager.handleStalledCommand")(
    function* (entry: Entry, stall: CommandStallEvent, isCommandStillActive: () => boolean) {
      if (deps.shutdownSignal.received || !isCommandStillActive()) return;
      if (!(yield* deps.isAttached(entry, stall.threadId))) return;

      const [{ providerThread, run, providerTurn }, runningContext, pendingInteraction] =
        yield* Effect.all([
          projectionStore.getProviderControlContext(stall.threadId, {
            providerThreadId: stall.providerThreadId,
            providerTurnId: stall.providerTurnId,
          }),
          stall.runId === null
            ? projectionStore
                .getRunningTurnContext(stall.threadId)
                .pipe(Effect.orElseSucceed(() => undefined))
            : Effect.undefined,
          hasPendingUserInteraction(stall.threadId).pipe(Effect.orElseSucceed(() => false)),
        ]);

      if (pendingInteraction || !isCommandStillActive()) return;

      const runId = stall.runId ?? run?.id ?? runningContext?.run?.id;
      if (
        providerThread === undefined ||
        runId === undefined ||
        (providerTurn !== undefined &&
          (providerTurn.id !== stall.providerTurnId || providerTurn.status !== "running"))
      ) {
        return;
      }

      const nodeId = providerTurn?.nodeId ?? idAllocator.derive.rootNode({ runId });
      const turnsCaps = entry.runtime.providerSession.capabilities.turns;
      // Mirror Orchestrator system-steer capability gating and avoid Claude steer side effects
      // (backgrounding foreground subagents + priority:"next" queuing behind blocked Bash).
      const canSafelyAutoSteer =
        turnsCaps.supportsActiveSteering &&
        turnsCaps.activeSteeringInterruptsTools !== true &&
        entry.runtime.driver !== "claudeAgent";

      if (!canSafelyAutoSteer) {
        yield* writeCommandStallNotice(entry, stall, runId, nodeId);
        yield* Effect.logInfo("orchestration-v2.command-stall-watchdog.noticed", {
          providerSessionId: entry.runtime.providerSessionId,
          driver: entry.runtime.driver,
          threadId: stall.threadId,
          itemId: stall.itemId,
          reason: stall.reason,
          cause: "steer_capability_ineligible",
        });
        return;
      }

      const messageId = yield* idAllocator.allocate.message({
        threadId: stall.threadId,
        ordinal: (yield* projectionStore.getMessageCount(stall.threadId)) + 1,
      });
      if (!isCommandStillActive()) return;

      const steerOutcome = yield* entry.exposedRuntime
        .steerTurn({
          threadId: stall.threadId,
          runId,
          providerThread,
          providerTurnId: stall.providerTurnId,
          message: {
            messageId,
            text: formatCommandStallSteerMessage(stall),
            attachments: [],
            createdBy: "user",
            creationSource: "server",
          },
        })
        .pipe(
          Effect.as("steered" as const),
          Effect.timeoutOption(Duration.seconds(10)),
          Effect.map(Option.getOrElse(() => "timed_out" as const)),
          Effect.catchTags({
            ProviderAdapterSteerRunUnsupportedError: () => Effect.succeed("unsupported" as const),
            ProviderAdapterSteerDeclinedError: () => Effect.succeed("declined" as const),
          }),
        );

      if (steerOutcome === "steered") {
        yield* Effect.logInfo("orchestration-v2.command-stall-watchdog.steered", {
          providerSessionId: entry.runtime.providerSessionId,
          threadId: stall.threadId,
          itemId: stall.itemId,
          reason: stall.reason,
          ...(stall.detectedPrompt === undefined ? {} : { promptKind: stall.detectedPrompt.kind }),
        });
        return;
      }

      // Re-check before surfacing a user-visible warning so resolved commands or open user
      // cards do not receive a redundant notice.
      if (!isCommandStillActive()) return;
      if (yield* hasPendingUserInteraction(stall.threadId).pipe(Effect.orElseSucceed(() => false)))
        return;
      yield* writeCommandStallNotice(entry, stall, runId, nodeId);
      yield* Effect.logInfo("orchestration-v2.command-stall-watchdog.noticed", {
        providerSessionId: entry.runtime.providerSessionId,
        driver: entry.runtime.driver,
        threadId: stall.threadId,
        itemId: stall.itemId,
        reason: stall.reason,
        cause: steerOutcome,
      });
    },
    (effect, entry, stall) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.command-stall-watchdog.steer-failed", {
            providerSessionId: entry.runtime.providerSessionId,
            threadId: stall.threadId,
            itemId: stall.itemId,
            reason: stall.reason,
            cause,
          }),
        ),
      ),
  );

  return (entry: Entry) =>
    <E, R>(events: Stream.Stream<ProviderAdapter.ProviderAdapterEvent, E, R>) => {
      const commandStalls = makeCommandStallWatchdog({
        hasPendingUserInteraction: (threadId) =>
          hasPendingUserInteraction(threadId).pipe(Effect.orElseSucceed(() => false)),
        onStall: (stall) =>
          handleStalledCommand(entry, stall, () => commandStalls.isCommandActive(stall.itemId)),
      });
      return events.pipe(Stream.tap((event) => commandStalls.observeEvent(event)));
    };
});
