import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Duration from "effect/Duration";
import * as Cause from "effect/Cause";
import type * as Scope from "effect/Scope";
import type { OrchestrationV2ProviderFailure } from "@t3tools/contracts/orchestrationV2";
import type * as EffectAcpSchema from "effect-acp/compat";
import type { AcpAdapterFlavor } from "../adapter.ts";

export interface AcpPromptOutcomeFailure {
  readonly failure: OrchestrationV2ProviderFailure;
  /** The prompt ended cleanly on a blank answer, which some turns may do. */
  readonly blankReply?: true;
  readonly threadDisposition: "reusable" | "broken";
  /** The native session can carry on: the turn resends this prompt with backoff before failing. */
  readonly resumeWith?: string;
  /** Caps retry attempts for this specific failure below the flavor default. */
  readonly maxResumeAttempts?: number;
  /** Overrides the default retry delay when the flavor sets no explicit retryDelaysMs policy. */
  readonly resumeDelayMs?: number;
  /** Counts this failure's retries in its own bucket so an earlier unrelated retry does not consume it. */
  readonly resumeAttemptKey?: string;
}

export interface AcpPromptOutcomeWatchOptions {
  readonly turnStart?: AcpPromptOutcomeCheck;
  /** True when the prompt is an automatic outcome-resume retry rather than a user turn or steer. */
  readonly isOutcomeResume?: boolean;
  /** Failure that triggered the automatic outcome-resume retry, when `isOutcomeResume` is true. */
  readonly previousOutcomeFailure?: {
    readonly code: string | null;
    readonly message: string;
  };
  /**
   * True when the prompt kept a model already confirmed on this session (same model as prior
   * turns, or a mid-turn steer / retry after the model responded).
   */
  readonly allowSessionHistoryForNotFound?: boolean;
}

export type AcpPromptOutcomeCheck = (
  result: EffectAcpSchema.PromptResponse,
  options?: { readonly retired?: boolean },
) => Effect.Effect<AcpPromptOutcomeFailure | "completed" | undefined>;

const DEFAULT_OUTCOME_RESUME_MAX_ATTEMPTS = 3;
const DEFAULT_OUTCOME_RESUME_DELAYS_MS: ReadonlyArray<number> = [1_500, 3_000, 6_000];

export interface OutcomeResumeState {
  /** Automatic resumes already dispatched after resumable outcome failures in this prompt. */
  outcomeResumeAttempts: number;
  /** Per-key automatic resume counts so an earlier unrelated failure does not consume a keyed cap. */
  outcomeResumeAttemptsByKey: Map<string, number>;
  /** Last failure that scheduled an outcome resume on this turn. */
  lastOutcomeFailure: { readonly code: string | null; readonly message: string } | null;
  /** Sleeping backoff fiber waiting to resend after a resumable outcome failure. */
  outcomeResumeFiber: Fiber.Fiber<void> | undefined;
}
export const initialOutcomeResume = (): OutcomeResumeState => ({
  outcomeResumeAttempts: 0,
  outcomeResumeAttemptsByKey: new Map(),
  lastOutcomeFailure: null,
  outcomeResumeFiber: undefined,
});

export function planOutcomeResume(
  context: OutcomeResumeState,
  hiddenFailure: AcpPromptOutcomeFailure,
  policy: AcpAdapterFlavor["outcomeResumePolicy"],
) {
  const policyMaxAttempts = Math.max(0, policy?.maxAttempts ?? DEFAULT_OUTCOME_RESUME_MAX_ATTEMPTS);
  const resumeAttemptKey = hiddenFailure.resumeAttemptKey;
  const priorBucketAttempts =
    resumeAttemptKey === undefined
      ? context.outcomeResumeAttempts
      : (context.outcomeResumeAttemptsByKey.get(resumeAttemptKey) ?? 0);
  const maxBucketAttempts =
    hiddenFailure.maxResumeAttempts === undefined
      ? policyMaxAttempts
      : Math.min(policyMaxAttempts, Math.max(0, hiddenFailure.maxResumeAttempts));
  const policyDelaysMs = policy?.retryDelaysMs;
  const outcomeResumeDelaysMs = policyDelaysMs ?? DEFAULT_OUTCOME_RESUME_DELAYS_MS;

  if (
    context.outcomeResumeAttempts >= policyMaxAttempts ||
    priorBucketAttempts >= maxBucketAttempts
  )
    return undefined;
  context.outcomeResumeAttempts += 1;
  if (resumeAttemptKey !== undefined) {
    context.outcomeResumeAttemptsByKey.set(resumeAttemptKey, priorBucketAttempts + 1);
  }
  context.lastOutcomeFailure = {
    code: hiddenFailure.failure.code,
    message: hiddenFailure.failure.message,
  };
  const delayIndex = priorBucketAttempts;
  const delayMs = Math.max(
    0,
    policyDelaysMs !== undefined
      ? (policyDelaysMs[delayIndex] ?? policyDelaysMs.at(-1) ?? 0)
      : (hiddenFailure.resumeDelayMs ??
          outcomeResumeDelaysMs[delayIndex] ??
          outcomeResumeDelaysMs.at(-1) ??
          0),
  );

  return { delayMs, maxAttempts: Math.max(context.outcomeResumeAttempts, maxBucketAttempts) };
}

export const cancelOutcomeResume = Effect.fnUntraced(function* (
  context: OutcomeResumeState,
  reset = false,
) {
  const outcomeResumeFiber = context.outcomeResumeFiber;
  context.outcomeResumeFiber = undefined;
  if (outcomeResumeFiber !== undefined) {
    yield* Fiber.interrupt(outcomeResumeFiber).pipe(Effect.forkDetach, Effect.asVoid);
  }

  if (reset) {
    context.outcomeResumeAttempts = 0;
    context.outcomeResumeAttemptsByKey.clear();
    context.lastOutcomeFailure = null;
  }
});

export const scheduleOutcomeResume = Effect.fnUntraced(function* <E>(
  context: OutcomeResumeState,
  sessionScope: Scope.Scope,
  delayMs: number,
  resume: () => Effect.Effect<void, E>,
  onFailure: Effect.Effect<unknown>,
) {
  yield* cancelOutcomeResume(context);
  let resumeFiber: Fiber.Fiber<void> | undefined;
  resumeFiber = yield* (delayMs > 0 ? Effect.sleep(Duration.millis(delayMs)) : Effect.void).pipe(
    Effect.andThen(Effect.suspend(resume)),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause) ? Effect.void : Effect.asVoid(onFailure),
    ),
    Effect.ensuring(
      Effect.sync(() => {
        if (context.outcomeResumeFiber === resumeFiber) {
          context.outcomeResumeFiber = undefined;
        }
      }),
    ),
    Effect.forkIn(sessionScope),
  );
  context.outcomeResumeFiber = resumeFiber;
});

export function outcomeWatchOptions(
  context: OutcomeResumeState & {
    turnOutcomeCheck: AcpPromptOutcomeCheck | undefined;
    allowSessionHistoryForNotFound: boolean;
  },
  isOutcomeResume?: boolean,
): AcpPromptOutcomeWatchOptions {
  return {
    ...(context.turnOutcomeCheck === undefined ? {} : { turnStart: context.turnOutcomeCheck }),
    ...(isOutcomeResume === true ? { isOutcomeResume: true } : {}),
    ...(isOutcomeResume === true && context.lastOutcomeFailure !== null
      ? { previousOutcomeFailure: context.lastOutcomeFailure }
      : {}),
    allowSessionHistoryForNotFound: context.allowSessionHistoryForNotFound,
  };
}
