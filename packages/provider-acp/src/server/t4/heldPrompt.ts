import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { OrchestrationV2ProviderThread } from "@t3tools/contracts/orchestrationV2";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

export const acpHeldPromptTaskId = (nativeSessionId: string) =>
  `acp-held-prompt:${nativeSessionId}`;

export const stopHeldPrompt = Effect.fn("AcpAdapter.stopHeldPrompt")(function* (
  heldSessionId: string,
  turnInput: ProviderAdapter.ProviderAdapterInterruptInput,
  driver: ProviderDriverKind,
  cancel: Effect.Effect<Exit.Exit<Option.Option<unknown>, unknown>>,
  timeoutMs: number,
  requireRuntimeRestart: Effect.Effect<void>,
  release: () => void,
  providerThreadByNativeSessionId: Ref.Ref<Map<string, OrchestrationV2ProviderThread>>,
  emitProviderEvent: (event: ProviderAdapter.ProviderAdapterEvent) => Effect.Effect<void>,
) {
  const cancelled = yield* cancel;
  // Keep the marker and its Stop for a retry; the next prompt restarts the agent.
  if (!Exit.isSuccess(cancelled) || Option.isNone(cancelled.value)) {
    yield* requireRuntimeRestart;
    return yield* Exit.isSuccess(cancelled)
      ? new ProviderAdapter.ProviderAdapterInterruptTimeoutError({
          driver,
          providerThreadId: turnInput.providerThread.id,
          providerTurnId: turnInput.providerTurnId,
          timeoutMs,
        })
      : new ProviderAdapter.ProviderAdapterProtocolError({
          driver,
          detail: "The agent refused to cancel the prompt it still holds",
          cause: Cause.squash(cancelled.cause),
        });
  }
  release();
  const heldThread =
    (yield* Ref.get(providerThreadByNativeSessionId)).get(heldSessionId) ??
    turnInput.providerThread;
  const heldTaskId = acpHeldPromptTaskId(heldSessionId);
  if (heldThread.pendingBackgroundTasks?.some((task) => task.taskId === heldTaskId) === true) {
    const releasedThread: OrchestrationV2ProviderThread = {
      ...heldThread,
      pendingBackgroundTasks: heldThread.pendingBackgroundTasks.filter(
        (task) => task.taskId !== heldTaskId,
      ),
      updatedAt: yield* DateTime.now,
    };
    yield* Ref.update(providerThreadByNativeSessionId, (current) =>
      new Map(current).set(heldSessionId, releasedThread),
    );
    yield* emitProviderEvent({
      type: "provider_thread.updated",
      driver,
      providerThread: releasedThread,
    });
  }
});
