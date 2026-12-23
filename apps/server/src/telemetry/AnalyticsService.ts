import type {
  ServerSetTelemetryTierInput,
  ServerTelemetryStatus,
  TelemetryLockedError,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import type { TelemetryOwner } from "./Identify.ts";

// T4 zero-telemetry lock: the tiered telemetry surface is present so upstream settings and UI
// wiring compile, but every method is inert and no event or trace ever leaves the machine.
const OFF_STATUS: ServerTelemetryStatus = { effectiveTier: "off", configuredTier: "off" };

export class AnalyticsService extends Context.Service<
  AnalyticsService,
  {
    readonly status: Effect.Effect<ServerTelemetryStatus>;
    readonly statusChanges: Stream.Stream<ServerTelemetryStatus>;
    /** Whether the event was queued to send; always false because telemetry is disabled. */
    readonly record: (
      event: string,
      properties?: Readonly<Record<string, unknown>>,
      options?: { readonly anonymous?: boolean },
    ) => Effect.Effect<boolean>;
    readonly recordError: (report: unknown) => Effect.Effect<boolean>;
    readonly setTier: (
      input: ServerSetTelemetryTierInput,
    ) => Effect.Effect<ServerTelemetryStatus, TelemetryLockedError>;
    readonly flush: Effect.Effect<void>;
    readonly recordOwners: (
      owners: ReadonlyArray<TelemetryOwner>,
      observedBy: "server" | "client",
    ) => Effect.Effect<void>;
    readonly watchOwners: (
      owners: ReadonlyArray<TelemetryOwner>,
      observedBy: "server" | "client",
    ) => Effect.Effect<void>;
  }
>()("t3/telemetry/AnalyticsService") {}

const noopService = AnalyticsService.of({
  status: Effect.succeed(OFF_STATUS),
  statusChanges: Stream.empty,
  // oxlint-disable-next-line require-yield -- telemetry is off, so nothing is recorded.
  record: Effect.fn("AnalyticsService.record")(function* () {
    return false;
  }),
  // oxlint-disable-next-line require-yield -- telemetry is off, so nothing is recorded.
  recordError: Effect.fn("AnalyticsService.recordError")(function* () {
    return false;
  }),
  // oxlint-disable-next-line require-yield -- telemetry stays off regardless of the choice.
  setTier: Effect.fn("AnalyticsService.setTier")(function* (_input) {
    return OFF_STATUS;
  }),
  flush: Effect.void,
  // oxlint-disable-next-line require-yield -- telemetry is off, so owners are not recorded.
  recordOwners: Effect.fn("AnalyticsService.recordOwners")(function* () {}),
  // oxlint-disable-next-line require-yield -- telemetry is off, so owners are not watched.
  watchOwners: Effect.fn("AnalyticsService.watchOwners")(function* () {}),
});

/** @public */
export const make = Effect.succeed(noopService);

export const layer = Layer.succeed(AnalyticsService, noopService);
