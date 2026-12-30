import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Schema from "effect/Schema";

const isProviderAdapterTurnStartError = Schema.is(ProviderAdapter.ProviderAdapterTurnStartError);

export function turnStartFailure(
  driver: ProviderDriverKind,
  turnInput: ProviderAdapter.ProviderAdapterTurnInput,
  reason: "nativeLoad" | ((cause: unknown) => boolean),
) {
  return (cause: unknown) => {
    if (reason !== "nativeLoad" && isProviderAdapterTurnStartError(cause)) return cause;
    return new ProviderAdapter.ProviderAdapterTurnStartError({
      driver,
      threadId: turnInput.threadId,
      providerThreadId: turnInput.providerThread.id,
      runId: turnInput.runId,
      cause,
      ...(reason === "nativeLoad"
        ? { nativeSessionLoadFailed: true }
        : reason(cause)
          ? { refusedBeforePrompt: true }
          : {}),
    });
  };
}

export const finalizeInterruptedStart = Effect.fnUntraced(function* <
  E,
  T extends {
    finalized: boolean;
    interrupted: boolean;
    promptForked: boolean;
    promptDispatched: Deferred.Deferred<void>;
  },
>(
  active: Effect.Effect<T | null>,
  promptStillRunsAfterHold: (turn: T) => Effect.Effect<boolean>,
  cancel: Effect.Effect<void, E>,
  finalizeTurn: (turn: T, status: "interrupted") => Effect.Effect<void>,
) {
  const context = yield* active;
  if (context === null || context.finalized) return;
  context.interrupted = true;
  const promptDispatched = yield* Deferred.isDone(context.promptDispatched);
  if (promptDispatched ? yield* promptStillRunsAfterHold(context) : context.promptForked) {
    yield* cancel.pipe(Effect.ignore);
  }
  yield* finalizeTurn(context, "interrupted");
});
