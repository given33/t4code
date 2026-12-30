import { assert, describe, it } from "@effect/vitest";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { makeInactivityAutoResumeController } from "./inactivityAutoResume.ts";
import {
  cancelOutcomeResume,
  initialOutcomeResume,
  outcomeWatchOptions,
  planOutcomeResume,
  scheduleOutcomeResume,
} from "./outcomeResume.ts";

const serverError = {
  failure: makeProviderFailure({
    class: "provider_error",
    code: "INTERNAL",
    message: "Server error",
  }),
  threadDisposition: "reusable",
  resumeWith: "continue",
} as const;
const locationError = {
  ...serverError,
  failure: makeProviderFailure({
    class: "provider_error",
    code: "FAILED_PRECONDITION",
    message: "User location is not supported for the API use.",
  }),
  resumeAttemptKey: "antigravity_location_400",
  maxResumeAttempts: 1,
  resumeDelayMs: 8000,
};

describe("ACP prompt retry limits", () => {
  it("keeps the location retry independent of an earlier server failure and observes the turn cap", () => {
    const state = {
      ...initialOutcomeResume(),
      turnOutcomeCheck: undefined,
      allowSessionHistoryForNotFound: true,
    };
    assert.equal(planOutcomeResume(state, serverError, undefined)?.delayMs, 1500);
    assert.equal(planOutcomeResume(state, locationError, undefined)?.delayMs, 8000);
    assert.deepEqual(outcomeWatchOptions(state, true), {
      allowSessionHistoryForNotFound: true,
      isOutcomeResume: true,
      previousOutcomeFailure: {
        code: locationError.failure.code,
        message: locationError.failure.message,
      },
    });
    assert.deepEqual(outcomeWatchOptions(state), { allowSessionHistoryForNotFound: true });
    assert.isUndefined(planOutcomeResume(state, locationError, undefined));
    assert.equal(planOutcomeResume(state, serverError, undefined)?.delayMs, 6000);
    assert.isUndefined(planOutcomeResume(state, serverError, undefined));
  });

  it.effect("drops the sleeping retry and its evidence on a user steer", () =>
    Effect.gen(function* () {
      const state = initialOutcomeResume();
      const plan = planOutcomeResume(state, locationError, undefined)!;
      let sends = 0;
      yield* scheduleOutcomeResume(
        state,
        yield* Effect.scope,
        plan.delayMs,
        () =>
          Effect.sync(() => {
            sends++;
          }),
        Effect.die("unexpected retry failure"),
      );
      yield* cancelOutcomeResume(state, true);
      yield* TestClock.adjust("10 seconds");
      assert.equal(sends, 0);
      assert.deepEqual(state, initialOutcomeResume());
      assert.isDefined(planOutcomeResume(state, locationError, undefined));
    }),
  );

  it.effect(
    "blocks restricted accounts and broken sessions without consuming the inactivity budget",
    () =>
      Effect.gen(function* () {
        const controller = yield* makeInactivityAutoResumeController(1);
        const input = {
          timeoutMillis: 900000,
          harnessName: "Antigravity",
          threadDisposition: "reusable",
          hasContinuationRequests: true,
          continuationClosed: false,
        } as const;
        assert.isUndefined(
          (yield* controller.prepareOnInactivity({ ...input, failureCode: "TOS_VIOLATION" })).plan,
        );
        assert.isUndefined(
          (yield* controller.prepareOnInactivity({ ...input, threadDisposition: "broken" })).plan,
        );
        const { plan } = yield* controller.prepareOnInactivity(input);
        assert.equal(plan?.attempt, 1);
        yield* controller.onTurnStarted({
          isAppOwnedWakeTurn: true,
          messageText: plan!.promptText,
        });
        assert.isUndefined((yield* controller.prepareOnInactivity(input)).plan);
        yield* controller.onTurnCompleted;
        assert.equal((yield* controller.prepareOnInactivity(input)).plan?.attempt, 1);
      }),
  );
});
