import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import type * as AcpSessionRuntime from "../AcpSessionRuntime.ts";
import { findModelConfigOption } from "../runtimeModel.ts";
import type * as EffectAcpSchema from "effect-acp/compat";

type TurnModel = { readonly requested: string; readonly resolved: string | undefined };
export interface ModelEvidence {
  turnModel: TurnModel;
  allowSessionHistoryForNotFound: boolean;
}
export const makeModelEvidence = Effect.fnUntraced(function* (
  getRuntime: () => AcpSessionRuntime.AcpSessionRuntime["Service"],
  activeSessionSetup: Ref.Ref<AcpSessionRuntime.AcpSessionRuntimeStartResult | null>,
) {
  const confirmedModelBySessionId = yield* Ref.make<ReadonlyMap<string, TurnModel>>(new Map());
  const confirmSessionModel = Effect.fnUntraced(function* (sessionId: string, model: TurnModel) {
    if (model.requested.length === 0 && model.resolved === undefined) return;
    yield* Ref.update(confirmedModelBySessionId, (current) => {
      const existing = current.get(sessionId);
      if (
        existing !== undefined &&
        existing.requested === model.requested &&
        existing.resolved === model.resolved
      ) {
        return current;
      }
      const next = new Map(current);
      next.set(sessionId, model);
      return next;
    });
  });
  const readCurrentSessionModel = Effect.fnUntraced(function* () {
    const modelOption = findModelConfigOption(yield* getRuntime().getConfigOptions);
    if (modelOption?.type === "select" && modelOption.currentValue.length > 0) {
      return modelOption.currentValue;
    }
    const setup = yield* Ref.get(activeSessionSetup);
    const currentModelId = setup?.sessionSetupResult.models?.currentModelId;
    return currentModelId !== undefined && currentModelId.length > 0 ? currentModelId : undefined;
  });

  const observe = Effect.fnUntraced(function* (
    context: (ModelEvidence & { nativeThreadId: string; finalized: boolean }) | null,
    notification: EffectAcpSchema.SessionNotification,
  ) {
    const { update } = notification;
    if (
      context !== null &&
      !context.finalized &&
      !context.allowSessionHistoryForNotFound &&
      context.nativeThreadId === notification.sessionId &&
      (update.sessionUpdate === "usage_update" ||
        update.sessionUpdate === "tool_call" ||
        update.sessionUpdate === "tool_call_update" ||
        update.sessionUpdate === "agent_thought_chunk" ||
        update.sessionUpdate === "agent_thought" ||
        update.sessionUpdate === "plan" ||
        update.sessionUpdate === "plan_update")
    ) {
      context.allowSessionHistoryForNotFound = true;
      yield* confirmSessionModel(context.nativeThreadId, context.turnModel);
    }
  });
  const evidenceFor = Effect.fnUntraced(function* (
    sessionId: string,
    requested: string,
    hasTurns: boolean | undefined,
    loadedSessionModel: string | undefined,
  ) {
    const confirmedModel = (yield* Ref.get(confirmedModelBySessionId)).get(sessionId);
    const turnModel = {
      requested,
      resolved: yield* readCurrentSessionModel(),
    };
    const allowSessionHistoryForNotFound =
      confirmedModel !== undefined
        ? confirmedModel.requested === turnModel.requested &&
          confirmedModel.resolved === turnModel.resolved
        : hasTurns === true &&
          loadedSessionModel !== undefined &&
          loadedSessionModel === turnModel.resolved;

    return { turnModel, allowSessionHistoryForNotFound };
  });
  return { confirmSessionModel, readCurrentSessionModel, observe, evidenceFor };
});
