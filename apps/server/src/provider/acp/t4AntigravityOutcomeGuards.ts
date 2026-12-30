import type { OrchestrationV2ProviderFailure } from "@t3tools/contracts/orchestrationV2";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type { AcpPromptOutcomeWatchOptions } from "@t3tools/provider-acp/server/adapter";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const decodeForbiddenError = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      error: Schema.Struct({
        code: Schema.Literal(403),
        status: Schema.optional(Schema.String),
        message: Schema.optional(Schema.String),
      }),
    }),
  ),
);
const UNSUPPORTED_LOCATION = /\bUser location is not supported for the API use\b/i;
const KNOWN_GRPC_STATUS_CODES = [
  "FAILED_PRECONDITION",
  "RESOURCE_EXHAUSTED",
  "PERMISSION_DENIED",
  "DEADLINE_EXCEEDED",
  "INVALID_ARGUMENT",
  "UNAUTHENTICATED",
  "UNAVAILABLE",
  "NOT_FOUND",
  "INTERNAL",
  "ABORTED",
] as const;
// A profile that recently reached Google's API is in a supported region; a fresh
// "User location is not supported" 400 is then likely a transient edge GeoIP miss.
const RECENT_PROFILE_SUCCESS_WINDOW_MS = 24 * 60 * 60 * 1_000;
const TRANSIENT_LOCATION_RETRY_DELAY_MS = 8_000;
const TRANSIENT_LOCATION_ATTEMPT_KEY = "antigravity_location_400";
const profileLastReachedModelAtMs = new Map<string, number>();
const profileLocationBlockedAtMs = new Map<string, number>();
const TOS_SUSPENSION =
  /(?:violation of (?:google'?s )?terms of service|terms of service[\s\S]{0,160}(?:disabled|suspended|violation)|antigravity(?: access)? (?:is|has been) disabled in this account|account has been (?:suspended|disabled))/i;
const TOS_SUSPENSION_UNCONDITIONAL =
  /violation of (?:google'?s )?terms of service|antigravity(?: access)? (?:is|has been) disabled in this account/i;

type FailureSummary = { readonly code: string | null; readonly message: string };

// Protobuf length varints for 65-90 byte strings (e.g. 72 = 0x48 = 'H', 79 = 0x4f = 'O')
// are uppercase ASCII and can immediately precede gRPC status names in raw step payloads.
export function normalizeGrpcStatus(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  for (const code of KNOWN_GRPC_STATUS_CODES) {
    if (raw === code || (raw.length === code.length + 1 && raw.endsWith(code))) {
      return code;
    }
  }
  return raw;
}

/** Google's Terms-of-Service account restriction, which no retry can clear. */
export function antigravityAccountSuspension(input: {
  readonly text: string;
  readonly httpStatus: string | undefined;
  readonly status: string | undefined;
  readonly errorJsonObjects: ReadonlyArray<string>;
}) {
  const forbiddenJson = input.errorJsonObjects
    .map((json) => Option.getOrUndefined(decodeForbiddenError(json))?.error)
    .find((error) => error !== undefined);
  const isForbidden =
    input.httpStatus === "403" ||
    input.status === "PERMISSION_DENIED" ||
    forbiddenJson !== undefined;
  const text = forbiddenJson?.message ? `${input.text}\n${forbiddenJson.message}` : input.text;
  if (!(isForbidden && TOS_SUSPENSION.test(text)) && !TOS_SUSPENSION_UNCONDITIONAL.test(text)) {
    return undefined;
  }
  return makeProviderFailure({
    class: "permission_error",
    message:
      "Google has restricted Antigravity access on this account (Terms of Service). Automatic retries are disabled; review Google's Antigravity account status or submit an appeal before retrying.",
    code: "TOS_VIOLATION",
    retryable: false,
  });
}

export function isLocationUnsupported(
  httpStatus: string | undefined,
  status: string | undefined,
  message: string,
) {
  return (
    httpStatus === "400" &&
    (status === undefined || status === "FAILED_PRECONDITION") &&
    UNSUPPORTED_LOCATION.test(message)
  );
}

/** One delayed resume for a likely-transient GeoIP 400, counted in its own retry bucket. */
export function transientLocationResume(failure: OrchestrationV2ProviderFailure) {
  return {
    failure,
    threadDisposition: "reusable" as const,
    resumeWith: "continue",
    maxResumeAttempts: 1,
    resumeDelayMs: TRANSIENT_LOCATION_RETRY_DELAY_MS,
    resumeAttemptKey: TRANSIENT_LOCATION_ATTEMPT_KEY,
  };
}

function isLocationUnsupportedFailure(failure: FailureSummary | undefined): boolean {
  return (
    failure !== undefined &&
    (failure.code === "FAILED_PRECONDITION" || failure.code === null) &&
    UNSUPPORTED_LOCATION.test(failure.message)
  );
}

function hasRecentProfileSuccess(profileRoot: string, nowMs: number): boolean {
  if (profileLocationBlockedAtMs.has(profileRoot)) return false;
  const lastSuccessMs = profileLastReachedModelAtMs.get(profileRoot);
  if (lastSuccessMs === undefined) return false;
  const elapsedMs = nowMs - lastSuccessMs;
  if (elapsedMs < 0 || elapsedMs > RECENT_PROFILE_SUCCESS_WINDOW_MS) {
    profileLastReachedModelAtMs.delete(profileRoot);
    return false;
  }
  return true;
}

/**
 * Per-profile GeoIP bookkeeping: a location 400 may resume once for a profile that recently
 * reached the model, and stays blocked after a failed retry until a newer turn reaches the model.
 */
export function makeLocationRetryGate(input: {
  readonly profileRoot: string;
  readonly watchStartedAtMs: number;
  readonly isOutcomeResume: boolean;
  readonly previousOutcomeFailure: FailureSummary | undefined;
}) {
  const isRetryCheck =
    input.isOutcomeResume && isLocationUnsupportedFailure(input.previousOutcomeFailure);
  return {
    allows: (
      now: DateTime.Utc | undefined,
      evidence: { readonly reachedModel: boolean; readonly sessionRecentlyActive: boolean },
    ) =>
      now !== undefined &&
      !isRetryCheck &&
      !profileLocationBlockedAtMs.has(input.profileRoot) &&
      (evidence.reachedModel ||
        evidence.sessionRecentlyActive ||
        hasRecentProfileSuccess(input.profileRoot, DateTime.toEpochMillis(now))),
    record: (
      now: DateTime.Utc | undefined,
      reachedModel: boolean,
      failure: FailureSummary | undefined,
    ) => {
      if (now === undefined) return;
      const nowMs = DateTime.toEpochMillis(now);
      const root = input.profileRoot;
      if (reachedModel && !isLocationUnsupportedFailure(failure)) {
        const prevSuccess = profileLastReachedModelAtMs.get(root);
        if (prevSuccess === undefined || nowMs > prevSuccess) {
          profileLastReachedModelAtMs.set(root, nowMs);
        }
        const blockedAt = profileLocationBlockedAtMs.get(root);
        if (blockedAt !== undefined && input.watchStartedAtMs >= blockedAt) {
          profileLocationBlockedAtMs.delete(root);
        }
      } else if (isRetryCheck && isLocationUnsupportedFailure(failure)) {
        const prevSuccess = profileLastReachedModelAtMs.get(root);
        if (prevSuccess !== undefined && prevSuccess <= nowMs) {
          profileLastReachedModelAtMs.delete(root);
        }
        const prevBlock = profileLocationBlockedAtMs.get(root);
        if (prevBlock === undefined || nowMs > prevBlock) {
          profileLocationBlockedAtMs.set(root, nowMs);
        }
      }
    },
  };
}

export const makeAntigravityOutcomeGuard = Effect.fnUntraced(function* (
  profileRoot: string,
  before: number | undefined,
  options?: AcpPromptOutcomeWatchOptions & {
    readonly onAccountRestricted?: () => Effect.Effect<void>;
  },
) {
  const gate = makeLocationRetryGate({
    profileRoot,
    watchStartedAtMs: DateTime.toEpochMillis(yield* DateTime.now),
    isOutcomeResume: options?.isOutcomeResume === true,
    previousOutcomeFailure: options?.previousOutcomeFailure,
  });
  return Effect.fnUntraced(function* <T extends { readonly failure: FailureSummary }>(
    now: DateTime.Utc | undefined,
    step: { readonly reachedModel: boolean; readonly sessionReachedModel: boolean } | undefined,
    after: number | undefined,
    classify: (allowLocationRetry: boolean) => T | undefined,
  ) {
    const reachedModel = step?.reachedModel === true;
    const failure = classify(
      gate.allows(now, {
        reachedModel,
        sessionRecentlyActive:
          step?.sessionReachedModel === true && recentSessionActivity(before, after),
      }),
    );
    gate.record(now, reachedModel, failure?.failure);
    if (failure?.failure.code === "TOS_VIOLATION" && options?.onAccountRestricted)
      yield* options.onAccountRestricted();
    return failure;
  });
});

export const RECENT_SESSION_ACTIVITY_WINDOW_MS = RECENT_PROFILE_SUCCESS_WINDOW_MS;

export function antigravityApiFailure(
  httpStatus: string,
  message: string,
  status: string | undefined,
  resetAt: string | null,
  reachedModel: boolean,
  allowTransientLocationRetry: boolean,
) {
  const rateLimited = httpStatus === "429" || status === "RESOURCE_EXHAUSTED";
  // A 404 before the selected model has ever answered is an unknown or unentitled model;
  // after the turn (or this session on the same model) already reached the model, it is a
  // transient edge error that can resume cleanly.
  const transientNotFound = httpStatus === "404" && reachedModel;
  const transientServerError = Number(httpStatus) >= 500;
  const locationUnsupported = isLocationUnsupported(httpStatus, status, message);
  const transientLocationError = allowTransientLocationRetry && locationUnsupported;
  const failure = makeProviderFailure({
    class: rateLimited ? "usage_limit" : "provider_error",
    message: message.trim(),
    code: locationUnsupported ? "FAILED_PRECONDITION" : (status ?? null),
    retryable: rateLimited || transientNotFound || transientServerError || transientLocationError,
    resetAt,
  });
  if (transientLocationError) return transientLocationResume(failure);
  return transientNotFound || transientServerError
    ? { failure, threadDisposition: "reusable" as const, resumeWith: "continue" }
    : { failure, threadDisposition: "reusable" as const };
}

function recentSessionActivity(before: number | undefined, after: number | undefined) {
  return (
    before !== undefined &&
    after !== undefined &&
    after >= before &&
    after - before <= RECENT_SESSION_ACTIVITY_WINDOW_MS
  );
}
