import type { ServerSelfUpdateOutcome } from "@t3tools/contracts/server";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

// T4 zero-telemetry lock: the tiered health reporter is kept as an inert service so upstream
// startup wiring compiles, but update/crash/slow-op events never leave the machine.
export class HealthTelemetry extends Context.Service<
  HealthTelemetry,
  {
    readonly updateSettled: (outcome: ServerSelfUpdateOutcome) => Effect.Effect<void>;
  }
>()("t3/telemetry/HealthTelemetry") {}

const noopService = HealthTelemetry.of({
  updateSettled: Effect.fn("HealthTelemetry.updateSettled")(function* (_outcome) {}),
});

export const layer = Layer.succeed(HealthTelemetry, noopService);
