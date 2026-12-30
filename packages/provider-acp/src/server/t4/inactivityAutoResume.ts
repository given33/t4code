import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ProviderThreadId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

export interface InactivityAutoResumePlan {
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly minutes: number;
  readonly minutesLabel: string;
  readonly harnessName: string;
  readonly promptText: string;
  readonly providerErrorMessage: string;
}

export interface InactivityAutoResumeController {
  readonly clearPending: Effect.Effect<void>;
  readonly onTurnCompleted: Effect.Effect<void>;
  readonly onTurnStarted: (input: {
    readonly isAppOwnedWakeTurn: boolean;
    readonly messageText: string;
  }) => Effect.Effect<void>;
  readonly prepareOnInactivity: (input: {
    readonly timeoutMillis: number;
    readonly harnessName: string;
    readonly failureCode?: string | null | undefined;
    readonly threadDisposition: "reusable" | "broken";
    readonly hasContinuationRequests: boolean;
    readonly continuationClosed: boolean;
  }) => Effect.Effect<{
    readonly providerErrorMessage: string;
    readonly plan: InactivityAutoResumePlan | undefined;
  }>;
  readonly offerIfPlanned: (input: {
    readonly plan: InactivityAutoResumePlan | undefined;
    readonly threadId: ThreadId;
    readonly providerThreadId: ProviderThreadId;
    readonly driver: ProviderDriverKind;
    readonly continuationRequests:
      | {
          readonly offer: (
            request: ProviderContinuationRequests.ProviderContinuationRequest,
          ) => Effect.Effect<void>;
        }
      | undefined;
    readonly isStoppedOrClosed: Effect.Effect<boolean>;
  }) => Effect.Effect<void>;
}

/**
 * Isolated T4 policy controller for bounded automatic continuation after an ACP inactivity
 * restart. Keeps upstream `adapter.ts` hooks minimal so upstream syncs stay conflict-free.
 */
export const makeInactivityAutoResumeController = Effect.fn("T4InactivityAutoResume.make")(
  function* (maxAttemptsInput: number | undefined) {
    const maxAttempts = Math.max(0, maxAttemptsInput ?? 0);
    const consecutiveCount = yield* Ref.make(0);
    const pending = yield* Ref.make<{ readonly promptText: string } | null>(null);

    const clearPending = Ref.set(pending, null);
    const onTurnCompleted = Ref.set(consecutiveCount, 0);

    const onTurnStarted = Effect.fn("T4InactivityAutoResume.onTurnStarted")(function* (input: {
      readonly isAppOwnedWakeTurn: boolean;
      readonly messageText: string;
    }) {
      const isThisAutoResume =
        input.isAppOwnedWakeTurn &&
        (yield* Ref.modify(pending, (current) =>
          current?.promptText === input.messageText
            ? ([true, null] as const)
            : ([false, current] as const),
        ));
      if (!input.isAppOwnedWakeTurn) {
        yield* Ref.set(pending, null);
        yield* Ref.set(consecutiveCount, 0);
      } else if (!isThisAutoResume) {
        yield* Ref.set(pending, null);
      }
    });

    const prepareOnInactivity = Effect.fn("T4InactivityAutoResume.prepareOnInactivity")(
      function* (input: {
        readonly timeoutMillis: number;
        readonly harnessName: string;
        readonly failureCode?: string | null | undefined;
        readonly threadDisposition: "reusable" | "broken";
        readonly hasContinuationRequests: boolean;
        readonly continuationClosed: boolean;
      }) {
        const minutes = Math.max(1, Math.round(input.timeoutMillis / 60_000));
        const minutesLabel = `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
        const priorAttempts = yield* Ref.get(consecutiveCount);
        const canAutoResume =
          input.threadDisposition !== "broken" &&
          input.failureCode !== "TOS_VIOLATION" &&
          priorAttempts < maxAttempts &&
          input.hasContinuationRequests &&
          !input.continuationClosed;

        if (!canAutoResume) {
          return {
            providerErrorMessage: `${input.harnessName} sent nothing for ${minutesLabel}, so T4 Code stopped the turn and restarted the agent. Send a message to continue.`,
            plan: undefined,
          };
        }

        const attempt = priorAttempts + 1;
        const promptText = `The previous turn stalled with no output from ${input.harnessName} for ${minutesLabel}, so T4 Code stopped the turn, restarted the agent process, and reloaded this session. Review the prior conversation context and tool outputs, verify what has already been completed, and continue finishing the user's request without duplicating completed work.`;
        const providerErrorMessage = `${input.harnessName} sent nothing for ${minutesLabel}, so T4 Code stopped the turn and restarted the agent. Automatically resuming once (${attempt}/${maxAttempts}) with the existing session context.`;

        yield* Ref.set(consecutiveCount, attempt);
        yield* Ref.set(pending, { promptText });

        return {
          providerErrorMessage,
          plan: {
            attempt,
            maxAttempts,
            minutes,
            minutesLabel,
            harnessName: input.harnessName,
            promptText,
            providerErrorMessage,
          },
        };
      },
    );

    const offerIfPlanned = Effect.fn("T4InactivityAutoResume.offerIfPlanned")(function* (input: {
      readonly plan: InactivityAutoResumePlan | undefined;
      readonly threadId: ThreadId;
      readonly providerThreadId: ProviderThreadId;
      readonly driver: ProviderDriverKind;
      readonly continuationRequests:
        | {
            readonly offer: (
              request: ProviderContinuationRequests.ProviderContinuationRequest,
            ) => Effect.Effect<void>;
          }
        | undefined;
      readonly isStoppedOrClosed: Effect.Effect<boolean>;
    }) {
      const plan = input.plan;
      if (plan === undefined || input.continuationRequests === undefined) return;
      const clearIfMatching = () =>
        Ref.update(pending, (current) =>
          current?.promptText === plan.promptText ? null : current,
        );
      yield* input.continuationRequests.offer({
        threadId: input.threadId,
        providerThreadId: input.providerThreadId,
        driver: input.driver,
        delivery: "message_text",
        detail: plan.promptText,
        notification: {
          source: { kind: "system" },
          outcome: "updated",
          summary: `Auto-resumed ${plan.harnessName} after ${plan.minutes}m inactivity restart (${plan.attempt}/${plan.maxAttempts})`,
          detail: `${plan.harnessName} sent nothing for ${plan.minutesLabel}. T4 Code restarted the agent process, reloaded the same session context, and automatically sent a continuation prompt.`,
        },
        dispatchIfCurrent: Effect.fn("T4InactivityAutoResume.dispatchIfCurrent")(function* <
          A,
          E,
          R,
        >(effect: Effect.Effect<A, E, R>) {
          const current = yield* Ref.get(pending);
          if (current?.promptText !== plan.promptText || (yield* input.isStoppedOrClosed)) {
            return Option.none();
          }
          return Option.some(yield* effect);
        }),
        clearIfCurrent: clearIfMatching,
        onRunEndedWithoutStarting: clearIfMatching,
      });
    });

    return {
      clearPending,
      onTurnCompleted,
      onTurnStarted,
      prepareOnInactivity,
      offerIfPlanned,
    } satisfies InactivityAutoResumeController;
  },
);
