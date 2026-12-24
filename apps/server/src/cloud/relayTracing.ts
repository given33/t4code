import { ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import { TelemetryTier } from "@t3tools/contracts/settings";
import * as RelayTracing from "@t3tools/shared/relayTracing";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

// T4 zero-telemetry lock: outbound relay tracing is permanently disabled. The tier-aware
// signature is accepted so upstream call sites compile, but no real tracer is ever built.
export const allowedFor = (
  _env: Readonly<Record<string, string | undefined>>,
  _policy: ManagedPolicySummary | undefined,
  _configuredTier?: TelemetryTier,
) => false;

type SavedTierReader = (
  set: (tier: TelemetryTier) => void,
) => Effect.Effect<unknown, unknown, unknown>;

export const relayLayer = (
  _resource: Omit<RelayTracing.RelayClientTracingResource, "serviceInstanceId">,
  _savedTierOrConfig?: SavedTierReader | RelayTracing.RelayClientTracingConfig | null,
  _tracingConfig?: RelayTracing.RelayClientTracingConfig | null,
) => Layer.succeed(RelayTracing.RelayClientTracer, Option.none());

export const layerHeadlessRelayClient = Layer.succeed(
  RelayTracing.RelayClientTracer,
  Option.none(),
);

export const layerServerRelayBroker = Layer.succeed(RelayTracing.RelayClientTracer, Option.none());
