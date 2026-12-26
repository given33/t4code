import type { MessageId, ProviderThreadId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

export interface PreparedBotTurn {
  readonly contextText: string;
  readonly clampRuntimeModeToApprovalRequired: boolean;
  readonly forceReadOnlySandbox?: boolean;
  readonly untrustedIngress: boolean;
  readonly markDelivered: (nativeThreadId: string | undefined) => Effect.Effect<void>;
}

export const noopPreparedBotTurn: PreparedBotTurn = {
  contextText: "",
  clampRuntimeModeToApprovalRequired: false,
  forceReadOnlySandbox: false,
  untrustedIngress: false,
  markDelivered: () => Effect.void,
};

export interface BotTurnHooksImpl {
  readonly isOnDutyBot: (threadId: ThreadId) => Effect.Effect<boolean>;
  readonly prepareBotTurn: (input: {
    readonly threadId: ThreadId;
    readonly userMessageId: MessageId;
    readonly providerThreadId: ProviderThreadId;
    readonly nativeThreadId: string | undefined;
    readonly forceRedeliver: boolean;
    readonly isCompactionTurn?: boolean | undefined;
  }) => Effect.Effect<PreparedBotTurn>;
  readonly recordScheduledGateCheck: (input: {
    readonly botThreadId: ThreadId;
    readonly scheduledTaskId: string;
    readonly outcome: "passed" | "skipped" | { readonly error: string };
  }) => Effect.Effect<void>;
  readonly recordScheduledWake: (input: {
    readonly botThreadId: ThreadId;
    readonly scheduledTaskId: string;
    readonly messageId: MessageId;
    readonly isWebhook: boolean;
  }) => Effect.Effect<boolean>;
  readonly hasOpenBotInboxHold: (input: {
    readonly threadId: ThreadId;
    readonly runIds: ReadonlyArray<RunId>;
    readonly sinceIso: string;
  }) => Effect.Effect<boolean>;
  readonly botStateChanges: Stream.Stream<"updated">;
}

export interface BotTurnHooksService extends BotTurnHooksImpl {
  readonly register: (impl: BotTurnHooksImpl) => Effect.Effect<void>;
}

const noopImpl: BotTurnHooksImpl = {
  isOnDutyBot: () => Effect.succeed(false),
  prepareBotTurn: () => Effect.succeed(noopPreparedBotTurn),
  recordScheduledGateCheck: () => Effect.void,
  recordScheduledWake: (input) =>
    input.isWebhook
      ? Effect.logError("BotTurnHooks.recordScheduledWake invoked before BotService registration", {
          botThreadId: input.botThreadId,
          scheduledTaskId: input.scheduledTaskId,
        }).pipe(Effect.as(true))
      : Effect.succeed(true),
  hasOpenBotInboxHold: () => Effect.succeed(false),
  botStateChanges: Stream.empty,
};

export class BotTurnHooks extends Context.Reference<BotTurnHooksService>(
  "t3/t4/bots/BotTurnHooks",
  {
    defaultValue: () => ({
      ...noopImpl,
      register: () => Effect.void,
    }),
  },
) {}

export const layer = Layer.effect(
  BotTurnHooks,
  Effect.gen(function* () {
    const ref = yield* Ref.make<BotTurnHooksImpl>(noopImpl);
    return {
      isOnDutyBot: (threadId) =>
        Ref.get(ref).pipe(Effect.flatMap((impl) => impl.isOnDutyBot(threadId))),
      prepareBotTurn: (input) =>
        Ref.get(ref).pipe(Effect.flatMap((impl) => impl.prepareBotTurn(input))),
      recordScheduledGateCheck: (input) =>
        Ref.get(ref).pipe(Effect.flatMap((impl) => impl.recordScheduledGateCheck(input))),
      recordScheduledWake: (input) =>
        Ref.get(ref).pipe(Effect.flatMap((impl) => impl.recordScheduledWake(input))),
      hasOpenBotInboxHold: (input) =>
        Ref.get(ref).pipe(Effect.flatMap((impl) => impl.hasOpenBotInboxHold(input))),
      botStateChanges: Stream.unwrap(Ref.get(ref).pipe(Effect.map((impl) => impl.botStateChanges))),
      register: (impl) => Ref.set(ref, impl),
    } satisfies BotTurnHooksService;
  }),
);
