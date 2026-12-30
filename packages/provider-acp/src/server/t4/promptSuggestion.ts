import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import {
  isDelegatedAppThread,
  type OrchestrationV2ConversationMessage,
} from "@t3tools/contracts/orchestrationV2";
import { causeErrorTag } from "@t3tools/shared/observability";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { AcpAdapterFlavor, AcpPromptSuggestionMessage } from "../adapter.ts";

export const makePromptSuggestions = Effect.fnUntraced(function* (
  flavor: AcpAdapterFlavor,
  snapshot: Effect.Effect<{
    readonly order: Array<string>;
    readonly messages: Map<string, OrchestrationV2ConversationMessage>;
    /** Messages loaded from thought chunks; `messages` stores them as assistant text. */
    readonly reasoningIds: ReadonlySet<OrchestrationV2ConversationMessage["id"]>;
  }>,
  activeTurn: Effect.Effect<unknown>,
  continuationRequested: Effect.Effect<false | "worker" | "provider">,
  promptSuggestionsEnabled: Effect.Effect<boolean>,
  acpIsProviderContinuationMessage: (message: {
    createdBy: string;
    creationSource: string;
  }) => boolean,
  isCompactCommand: (message: ProviderAdapter.ProviderAdapterTurnMessage) => boolean,
  emitProviderEvent: (event: ProviderAdapter.ProviderAdapterEvent) => Effect.Effect<void>,
) {
  const driver = flavor.driver;
  const promptSuggestionHandle = yield* FiberHandle.make();
  let promptSuggestionGeneration = 0;
  const cancelPromptSuggestion = Effect.fnUntraced(function* () {
    promptSuggestionGeneration += 1;
    yield* FiberHandle.clear(promptSuggestionHandle);
  });
  const samplePromptSuggestion = Effect.fn("AcpAdapter.samplePromptSuggestion")(
    function* (context: { input: ProviderAdapter.ProviderAdapterTurnInput }) {
      const sampler = flavor.samplePromptSuggestion;
      if (
        sampler === undefined ||
        isDelegatedAppThread(context.input.appThread) ||
        acpIsProviderContinuationMessage(context.input.message) ||
        isCompactCommand(context.input.message) ||
        (yield* continuationRequested) ||
        !(yield* promptSuggestionsEnabled)
      ) {
        return;
      }
      const state = yield* snapshot;
      const messages: Array<AcpPromptSuggestionMessage> = [];
      for (const key of state.order) {
        const message = state.messages.get(key);
        if (
          message === undefined ||
          state.reasoningIds.has(message.id) ||
          (message.role !== "user" && message.role !== "assistant") ||
          (message.role === "user" && acpIsProviderContinuationMessage(message))
        ) {
          continue;
        }
        const rawText =
          message.id === context.input.message.messageId &&
          context.input.inlineContextLength !== undefined
            ? message.text.slice(context.input.inlineContextLength)
            : message.text;
        const text = rawText.trim();
        if (text.length === 0) continue;
        messages.push({ role: message.role, text });
      }
      if (!messages.some((message) => message.role === "assistant")) {
        return;
      }
      const generation = ++promptSuggestionGeneration;
      yield* FiberHandle.run(
        promptSuggestionHandle,
        sampler({
          modelSelection: context.input.modelSelection,
          messages,
        }).pipe(
          Effect.flatMap((raw) => {
            const suggestion = raw?.trim() ?? "";
            // Delegated completion wakes arrive as user input, so samples can imitate one.
            if (suggestion.length === 0 || suggestion.startsWith("Delegated task")) {
              return Effect.void;
            }
            return Effect.gen(function* () {
              if (
                (yield* activeTurn) !== null ||
                (yield* continuationRequested) ||
                promptSuggestionGeneration !== generation
              ) {
                return;
              }
              yield* emitProviderEvent({
                type: "prompt_suggestion.updated",
                driver,
                threadId: context.input.threadId,
                runId: context.input.runId,
                text: suggestion,
              });
            });
          }),
          Effect.catchCause((cause) =>
            Effect.logDebug("orchestration-v2.acp-prompt-suggestion-failed", {
              driver,
              errorTag: causeErrorTag(cause),
            }),
          ),
        ),
      );
    },
  );

  return { cancelPromptSuggestion, samplePromptSuggestion };
});
