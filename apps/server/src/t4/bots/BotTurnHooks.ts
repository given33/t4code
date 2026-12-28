import type { MessageId, ProviderThreadId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ProviderThread,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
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

const noopPreparedBotTurn: PreparedBotTurn = {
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
  readonly recordSkippedSlot: (input: {
    readonly taskId: string;
    readonly slot: string;
    readonly next: string;
  }) => Effect.Effect<void>;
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
  recordSkippedSlot: () => Effect.void,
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
      recordSkippedSlot: (input) =>
        Ref.get(ref).pipe(Effect.flatMap((impl) => impl.recordSkippedSlot(input))),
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

type TurnTarget = Pick<OrchestrationV2ProviderThread, "id" | "nativeThreadRef">;

export const prepareProviderTurn = Effect.fn("BotTurnHooks.prepareProviderTurn")(function* (
  hooks: BotTurnHooksService,
  input: {
    readonly thread: Pick<OrchestrationV2AppThread, "id" | "tags">;
    readonly userMessageId: MessageId;
    readonly providerThread: TurnTarget;
    readonly policy: ProviderAdapterRuntimePolicy;
  },
) {
  const prepare = (target: TurnTarget, forceRedeliver = false, isCompactionTurn = false) =>
    hooks.prepareBotTurn({
      threadId: input.thread.id,
      userMessageId: input.userMessageId,
      providerThreadId: target.id,
      nativeThreadId: target.nativeThreadRef?.nativeId ?? undefined,
      forceRedeliver,
      isCompactionTurn,
    });
  const initial = yield* prepare(input.providerThread);
  const runtimePolicy =
    initial.forceReadOnlySandbox === true || input.thread.tags?.includes("t4:bot-consult") === true
      ? ProviderAdapterRuntimePolicy.make({
          ...input.policy,
          runtimeMode: "approval-required",
          interactionMode: "default",
          approvalPolicy: "never",
          sandboxPolicy: { type: "readOnly" },
        })
      : initial.clampRuntimeModeToApprovalRequired
        ? ProviderAdapterRuntimePolicy.make({
            ...input.policy,
            runtimeMode: "approval-required",
          })
        : input.policy;

  return {
    runtimePolicy,
    hasPendingContext: (loaded: TurnTarget) =>
      loaded.nativeThreadRef?.nativeId === input.providerThread.nativeThreadRef?.nativeId
        ? Effect.succeed(initial.contextText !== "")
        : prepare(loaded).pipe(Effect.map((turn) => turn.contextText !== "")),
    // A retry may switch native threads. Only acknowledge context accepted on that target.
    prepareDelivery: Effect.fnUntraced(function* (
      target: TurnTarget,
      options: {
        readonly forceRedeliver: boolean;
        readonly compact: boolean;
        readonly slashCommand: boolean;
      },
    ) {
      const turn = yield* prepare(target, options.forceRedeliver, options.compact);
      const context = options.compact || options.slashCommand ? "" : turn.contextText;
      return {
        context,
        accepted: (nativeId: string | undefined) =>
          context === "" ? [] : [turn.markDelivered(nativeId)],
      };
    }),
  };
});

export const prepareScheduledWake = Effect.fn("BotTurnHooks.prepareScheduledWake")(function* (
  hooks: BotTurnHooksService,
  input: {
    readonly threadId: ThreadId | null;
    readonly scheduledTaskId: string;
    readonly messageId: MessageId;
    readonly isWebhook: boolean;
  },
) {
  const { threadId, ...wake } = input;
  const record = (botThreadId: ThreadId) => hooks.recordScheduledWake({ ...wake, botThreadId });
  // Record untrusted lineage before dispatch and never steer a webhook into a trusted turn.
  const queue = input.isWebhook && threadId !== null && (yield* hooks.isOnDutyBot(threadId));
  const recorded = threadId === null || (yield* record(threadId));
  return {
    queue,
    blocked: input.isWebhook && !recorded,
    afterDispatch: (id: ThreadId | null) =>
      threadId === null && id !== null ? record(id) : Effect.void,
  };
});
