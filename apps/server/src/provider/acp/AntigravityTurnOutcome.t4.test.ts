import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import type * as EffectAcpSchema from "effect-acp/compat";
import type { OrchestrationV2ProviderFailure } from "@t3tools/contracts/orchestrationV2";

import { watchAntigravityPromptOutcome } from "./AntigravityTurnOutcome.ts";

const USER_INPUT = 14;
const PLANNER_RESPONSE = 15;
const ERROR_MESSAGE = 17;

// Error-step payloads trimmed from Antigravity 1.4.5 against a local Gemini endpoint.
const errorPayload = (error: string) =>
  Buffer.concat([
    Buffer.from([0x0a, 0x24]),
    Buffer.from(
      `Agent execution terminated due to error.\u0012agent executor error: ${error}: ${error}\n(1) attached stack trace\n  -- stack trace:`,
    ),
  ]);
// 79-byte protobuf string length prefix (0x4f = 'O') matches the real Antigravity 1.5 step bytes.
const LOCATION_UNSUPPORTED_ERROR = Buffer.concat([
  Buffer.from([0x12, 0x4f]),
  Buffer.from(
    'FAILED_PRECONDITION (code 400): User location is not supported for the API use.\u001a\u0080\u0001HTTP 400 Bad Request\n\n{"error":{"code":400,"message":"User location is not supported for the API use.","status":"FAILED_PRECONDITION"}}',
  ),
]);
const OTHER_PRECONDITION_ERROR = Buffer.concat([
  Buffer.from([0x12, 0x3b]),
  Buffer.from(
    'FAILED_PRECONDITION (code 400): Billing account is not active.\u001a\u0080\u0001HTTP 400 Bad Request\n\n{"error":{"code":400,"message":"Billing account is not active.","status":"FAILED_PRECONDITION"}}',
  ),
]);
const TOS_SUSPENSION_ERROR = errorPayload(
  "PERMISSION_DENIED (code 403): Antigravity access is disabled in this account due to a violation of Google's Terms of Service.",
);
const RAW_JSON_TOS_SUSPENSION_ERROR = errorPayload(
  `HTTP 403 Forbidden\n\n${JSON.stringify({
    error: {
      code: 403,
      status: "PERMISSION_DENIED",
      message: "This account has been suspended for a violation of Terms of Service.",
    },
  })}`,
);
// The harness renders a gateway failure with its HTTP status line in place of a gRPC status.
const BAD_GATEWAY_ERROR = Buffer.concat([
  errorPayload(
    "Error 502, Message: Bad Gateway: Failed to connect to backend API, Status: 502 Bad Gateway, Details: []",
  ),
  Buffer.from("\nThe model is currently unreachable."),
]);
const UNAVAILABLE_ERROR = Buffer.concat([
  Buffer.from([0x12, 0x3b]),
  Buffer.from(
    'UNAVAILABLE (code 503): The service is currently unavailable.\u001a\u0080\u0001HTTP 503 Service Unavailable\n\n{"error":{"code":503,"message":"The service is currently unavailable.","status":"UNAVAILABLE"}}',
  ),
]);
const NOT_FOUND_ERROR = errorPayload(
  "Error 404, Message: Requested entity was not found., Status: NOT_FOUND, Details: []",
);
// Antigravity 1.5 with a Google account writes "STATUS (code NNN): message", then the HTTP body.
const STATUS_NOT_FOUND_ERROR = Buffer.concat([
  Buffer.from([0x12, 0x37]),
  Buffer.from(
    'NOT_FOUND (code 404): Requested entity was not found.\u001a\u0080\u0001HTTP 404 Not Found\n\n{"error":{"code":404,"message":"Requested entity was not found.","status":"NOT_FOUND"}}',
  ),
]);
const reusable = (failure: OrchestrationV2ProviderFailure) =>
  ({ failure, threadDisposition: "reusable" }) as const;
const failureOf = <A>(outcome: A | "completed") =>
  outcome === "completed" ? assert.fail("expected no completed outcome") : outcome;

describe("watchAntigravityPromptOutcome", () => {
  it.effect("fails only turns whose own steps end in an upstream error", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const profileDirectory = yield* fs.makeTempDirectoryScoped();
      const sessionId = "e6aba774-5472-4277-b6ee-27b2e05570a7";
      const conversations = path.join(profileDirectory, "antigravity-acp", "conversations");
      yield* fs.makeDirectory(conversations, { recursive: true });
      let nextIndex = 0;
      const appendSteps = (steps: ReadonlyArray<readonly [number, Uint8Array]>) => {
        const database = new NodeSqlite.DatabaseSync(path.join(conversations, `${sessionId}.db`));
        try {
          database.exec(
            "CREATE TABLE IF NOT EXISTS steps (idx INTEGER PRIMARY KEY, step_type INTEGER, step_payload BLOB)",
          );
          const insert = database.prepare("INSERT INTO steps VALUES (?, ?, ?)");
          for (const [type, payload] of steps) insert.run(nextIndex++, type, payload);
        } finally {
          database.close();
        }
      };
      const turn = (
        steps: ReadonlyArray<readonly [number, Uint8Array]>,
        result: EffectAcpSchema.PromptResponse = { stopReason: "end_turn" },
        options?: { readonly retired?: boolean },
        watchOptions?: { readonly allowSessionHistoryForNotFound?: boolean },
      ) =>
        Effect.gen(function* () {
          const check = yield* watchAntigravityPromptOutcome(
            profileDirectory,
            sessionId,
            watchOptions,
          );
          appendSteps(steps);
          return failureOf(yield* check(result, options));
        });
      const input = Buffer.from("Run the fixture.");
      const reply = Buffer.from("FIXTURE_OK");

      // The first prompt creates the session log.
      assert.isUndefined(
        yield* turn([
          [USER_INPUT, input],
          [PLANNER_RESPONSE, reply],
        ]),
      );
      for (const payload of [TOS_SUSPENSION_ERROR, RAW_JSON_TOS_SUSPENSION_ERROR]) {
        assert.deepEqual(
          yield* turn([
            [USER_INPUT, input],
            [ERROR_MESSAGE, payload],
          ]),
          reusable({
            class: "permission_error",
            message:
              "Google has restricted Antigravity access on this account (Terms of Service). Automatic retries are disabled; review Google's Antigravity account status or submit an appeal before retrying.",
            code: "TOS_VIOLATION",
            retryable: false,
          }),
        );
      }
      const badGatewayOutcome = yield* turn([
        [USER_INPUT, input],
        [ERROR_MESSAGE, BAD_GATEWAY_ERROR],
      ]);
      assert.deepInclude(badGatewayOutcome?.failure, {
        class: "provider_error",
        message: "Bad Gateway: Failed to connect to backend API",
        retryable: true,
      });
      assert.equal(badGatewayOutcome?.resumeWith, "continue");
      assert.deepEqual(
        yield* turn([
          [USER_INPUT, input],
          [ERROR_MESSAGE, UNAVAILABLE_ERROR],
        ]),
        {
          ...reusable({
            class: "provider_error",
            message: "The service is currently unavailable.",
            code: "UNAVAILABLE",
            retryable: true,
          }),
          resumeWith: "continue",
        },
      );
      // A 404 right after a mid-turn steer or follow-up prompt on the same model is still
      // transient when the session already reached the model earlier.
      for (const error of [NOT_FOUND_ERROR, STATUS_NOT_FOUND_ERROR]) {
        assert.deepEqual(
          yield* turn(
            [
              [USER_INPUT, input],
              [ERROR_MESSAGE, error],
            ],
            undefined,
            undefined,
            { allowSessionHistoryForNotFound: true },
          ),
          {
            ...reusable({
              class: "provider_error",
              message: "Requested entity was not found.",
              code: "NOT_FOUND",
              retryable: true,
            }),
            resumeWith: "continue",
          },
        );
      }
      // A 404 before the model answered (e.g. after switching models) is unknown or unentitled.
      const unconfirmedNotFound = yield* turn([
        [USER_INPUT, input],
        [ERROR_MESSAGE, STATUS_NOT_FOUND_ERROR],
      ]);
      assert.equal(unconfirmedNotFound?.failure.retryable, false);
      assert.isUndefined(unconfirmedNotFound?.resumeWith);
      // Even with allowSessionHistoryForNotFound, a brand-new session with no prior planner
      // response still fails fast on 404.
      const freshSessionId = "b8b4be41-3d21-4e65-952e-6d8d4c55b001";
      const freshCheck = yield* watchAntigravityPromptOutcome(profileDirectory, freshSessionId, {
        allowSessionHistoryForNotFound: true,
      });
      const freshDatabase = new NodeSqlite.DatabaseSync(
        path.join(conversations, `${freshSessionId}.db`),
      );
      try {
        freshDatabase.exec(
          "CREATE TABLE IF NOT EXISTS steps (idx INTEGER PRIMARY KEY, step_type INTEGER, step_payload BLOB)",
        );
        const insert = freshDatabase.prepare("INSERT INTO steps VALUES (?, ?, ?)");
        insert.run(0, USER_INPUT, input);
        insert.run(1, ERROR_MESSAGE, STATUS_NOT_FOUND_ERROR);
      } finally {
        freshDatabase.close();
      }
      const freshNotFound = failureOf(yield* freshCheck({ stopReason: "end_turn" }));
      assert.equal(freshNotFound?.failure.retryable, false);
      assert.isUndefined(freshNotFound?.resumeWith);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "retries transient location 400 once after recent profile success and backs off when blocked",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profileDirectory = yield* fs.makeTempDirectoryScoped();
        const conversations = path.join(profileDirectory, "antigravity-acp", "conversations");
        yield* fs.makeDirectory(conversations, { recursive: true });
        const append = (sessionId: string, steps: ReadonlyArray<readonly [number, Uint8Array]>) => {
          const database = new NodeSqlite.DatabaseSync(path.join(conversations, `${sessionId}.db`));
          try {
            database.exec(
              "CREATE TABLE IF NOT EXISTS steps (idx INTEGER PRIMARY KEY, step_type INTEGER, step_payload BLOB)",
            );
            const insert = database.prepare(
              "INSERT INTO steps (step_type, step_payload) VALUES (?, ?)",
            );
            for (const [type, payload] of steps) insert.run(type, payload);
          } finally {
            database.close();
          }
        };
        const input = Buffer.from("Run webhook patrol.");
        const reply = Buffer.from("PR reviewed.");

        // Never-connected profile: location 400 fails fast without retrying.
        const coldCheck = yield* watchAntigravityPromptOutcome(profileDirectory, "session-cold");
        append("session-cold", [
          [USER_INPUT, input],
          [ERROR_MESSAGE, LOCATION_UNSUPPORTED_ERROR],
        ]);
        assert.deepEqual(
          yield* coldCheck({ stopReason: "end_turn" }),
          reusable({
            class: "provider_error",
            message: "User location is not supported for the API use.",
            code: "FAILED_PRECONDITION",
            retryable: false,
          }),
        );

        // Once any turn on this profile reaches the model, a fresh session hitting location 400
        // gets one delayed retry (8s) instead of immediately failing.
        const warmCheck = yield* watchAntigravityPromptOutcome(profileDirectory, "session-warm");
        append("session-warm", [
          [USER_INPUT, input],
          [PLANNER_RESPONSE, reply],
        ]);
        assert.isUndefined(yield* warmCheck({ stopReason: "end_turn" }));

        // Non-location 400 FAILED_PRECONDITION still never retries.
        const otherCheck = yield* watchAntigravityPromptOutcome(profileDirectory, "session-other");
        append("session-other", [
          [USER_INPUT, input],
          [ERROR_MESSAGE, OTHER_PRECONDITION_ERROR],
        ]);
        assert.deepEqual(
          yield* otherCheck({ stopReason: "end_turn" }),
          reusable({
            class: "provider_error",
            message: "Billing account is not active.",
            code: "FAILED_PRECONDITION",
            retryable: false,
          }),
        );

        const freshCheck = yield* watchAntigravityPromptOutcome(profileDirectory, "session-fresh");
        append("session-fresh", [
          [USER_INPUT, input],
          [ERROR_MESSAGE, LOCATION_UNSUPPORTED_ERROR],
        ]);
        assert.deepEqual(yield* freshCheck({ stopReason: "end_turn" }), {
          ...reusable({
            class: "provider_error",
            message: "User location is not supported for the API use.",
            code: "FAILED_PRECONDITION",
            retryable: true,
          }),
          resumeWith: "continue",
          maxResumeAttempts: 1,
          resumeDelayMs: 8_000,
          resumeAttemptKey: "antigravity_location_400",
        });

        // A normal mid-turn steer (turnStart set, not an outcome-resume retry) still gets one
        // retry and does not mark the profile blocked.
        const steerCheck = yield* watchAntigravityPromptOutcome(profileDirectory, "session-warm", {
          turnStart: warmCheck,
        });
        append("session-warm", [
          [USER_INPUT, Buffer.from("steer follow-up")],
          [ERROR_MESSAGE, LOCATION_UNSUPPORTED_ERROR],
        ]);
        assert.deepEqual(yield* steerCheck({ stopReason: "end_turn" }), {
          ...reusable({
            class: "provider_error",
            message: "User location is not supported for the API use.",
            code: "FAILED_PRECONDITION",
            retryable: true,
          }),
          resumeWith: "continue",
          maxResumeAttempts: 1,
          resumeDelayMs: 8_000,
          resumeAttemptKey: "antigravity_location_400",
        });

        // A retry triggered by an unrelated 500 that hits its FIRST location 400 still gets its
        // one location retry and does not block the profile.
        const mixed500ThenLocationCheck = yield* watchAntigravityPromptOutcome(
          profileDirectory,
          "session-warm",
          {
            turnStart: warmCheck,
            isOutcomeResume: true,
            previousOutcomeFailure: { code: "INTERNAL", message: "Internal error." },
          },
        );
        append("session-warm", [
          [USER_INPUT, Buffer.from("continue")],
          [ERROR_MESSAGE, LOCATION_UNSUPPORTED_ERROR],
        ]);
        assert.deepEqual(yield* mixed500ThenLocationCheck({ stopReason: "end_turn" }), {
          ...reusable({
            class: "provider_error",
            message: "User location is not supported for the API use.",
            code: "FAILED_PRECONDITION",
            retryable: true,
          }),
          resumeWith: "continue",
          maxResumeAttempts: 1,
          resumeDelayMs: 8_000,
          resumeAttemptKey: "antigravity_location_400",
        });

        // A retired check never sets retryable=true and never mutates profile block state.
        const retiredCheck = yield* watchAntigravityPromptOutcome(
          profileDirectory,
          "session-warm",
          {
            turnStart: freshCheck,
            isOutcomeResume: true,
            previousOutcomeFailure: {
              code: "FAILED_PRECONDITION",
              message: "User location is not supported for the API use.",
            },
          },
        );
        append("session-warm", [
          [USER_INPUT, Buffer.from("continue")],
          [ERROR_MESSAGE, LOCATION_UNSUPPORTED_ERROR],
        ]);
        assert.equal(
          failureOf(yield* retiredCheck({ stopReason: "end_turn" }, { retired: true }))?.failure
            .retryable,
          false,
        );

        // Start a concurrent slow turn BEFORE the profile becomes blocked.
        const earlierSlowTurn = yield* watchAntigravityPromptOutcome(
          profileDirectory,
          "session-concurrent",
        );
        yield* TestClock.adjust("5 seconds");

        // If the location retry also fails with location 400, stop retrying on this turn and
        // subsequent turns until a newer turn actually reaches the model.
        const retryCheck = yield* watchAntigravityPromptOutcome(profileDirectory, "session-fresh", {
          turnStart: freshCheck,
          isOutcomeResume: true,
          previousOutcomeFailure: {
            code: "FAILED_PRECONDITION",
            message: "User location is not supported for the API use.",
          },
        });
        append("session-fresh", [
          [USER_INPUT, Buffer.from("continue")],
          [ERROR_MESSAGE, LOCATION_UNSUPPORTED_ERROR],
        ]);
        assert.deepEqual(
          yield* retryCheck({ stopReason: "end_turn" }),
          reusable({
            class: "provider_error",
            message: "User location is not supported for the API use.",
            code: "FAILED_PRECONDITION",
            retryable: false,
          }),
        );

        // Out-of-order completion: an older turn that started before the block must NOT clear it.
        yield* TestClock.adjust("1 second");
        append("session-concurrent", [
          [USER_INPUT, input],
          [PLANNER_RESPONSE, reply],
        ]);
        assert.isUndefined(yield* earlierSlowTurn({ stopReason: "end_turn" }));

        const blockedExisting = yield* watchAntigravityPromptOutcome(
          profileDirectory,
          "session-warm",
        );
        append("session-warm", [
          [USER_INPUT, input],
          [ERROR_MESSAGE, LOCATION_UNSUPPORTED_ERROR],
        ]);
        assert.equal(
          failureOf(yield* blockedExisting({ stopReason: "end_turn" }))?.failure.retryable,
          false,
        );

        // A newer turn reaching the model clears the blocked state, and after 24h without success
        // the recent-profile window expires.
        const recovered = yield* watchAntigravityPromptOutcome(profileDirectory, "session-warm");
        append("session-warm", [
          [USER_INPUT, input],
          [PLANNER_RESPONSE, reply],
        ]);
        assert.isUndefined(yield* recovered({ stopReason: "end_turn" }));

        yield* TestClock.adjust("25 hours");
        const staleCheck = yield* watchAntigravityPromptOutcome(profileDirectory, "session-stale");
        append("session-stale", [
          [USER_INPUT, input],
          [ERROR_MESSAGE, LOCATION_UNSUPPORTED_ERROR],
        ]);
        assert.equal(
          failureOf(yield* staleCheck({ stopReason: "end_turn" }))?.failure.retryable,
          false,
        );

        // Protobuf 72-byte length varint (0x48 = 'H') immediately before NOT_FOUND normalizes cleanly.
        const varintNotFoundPayload = Buffer.concat([
          Buffer.from([0x12, 0x48]),
          Buffer.from("NOT_FOUND (code 404): Requested entity was not found."),
        ]);
        const varintNotFoundCheck = yield* watchAntigravityPromptOutcome(
          profileDirectory,
          "session-varint-404",
        );
        append("session-varint-404", [
          [USER_INPUT, input],
          [ERROR_MESSAGE, varintNotFoundPayload],
        ]);
        assert.equal(
          failureOf(yield* varintNotFoundCheck({ stopReason: "end_turn" }))?.failure.code,
          "NOT_FOUND",
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
