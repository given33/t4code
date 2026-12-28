import { AuthProvidersManageScope, type AuthEnvironmentScope } from "@t3tools/contracts/auth";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { UsageLimitSourceSnapshot } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider, ServerTailscaleStatus } from "@t3tools/contracts/server";
import { sameUsageLimitCommandCoverage } from "@t3tools/shared/usageLimits";
import * as Effect from "effect/Effect";

// `checkedAt` changes on every read, so it alone is worth a snapshot only now and then.
const tailscaleFacts = (status: ServerTailscaleStatus | undefined) =>
  status === undefined ? "" : JSON.stringify({ ...status, checkedAt: null });

const TAILSCALE_CHECKED_AT_REFRESH_MS = 10 * 60_000;

export const tailscaleReadIsNews = (
  previous: ServerTailscaleStatus | undefined,
  next: ServerTailscaleStatus | undefined,
) =>
  tailscaleFacts(previous) !== tailscaleFacts(next) ||
  (previous !== undefined &&
    next !== undefined &&
    Date.parse(next.checkedAt) - Date.parse(previous.checkedAt) >= TAILSCALE_CHECKED_AT_REFRESH_MS);

/**
 * Deliberately human-only and gated on provider-management scope (never exposed to
 * MCP or scheduled tasks) so opt-in CLI quota probes stay compliant with provider ToS.
 */
export const refreshHumanManagedUsageLimits = Effect.fn("t4.ws.refreshHumanManagedUsageLimits")(
  function* (input: {
    readonly refreshUsageLimits?: boolean | undefined;
    readonly instanceId?: ProviderInstanceId | undefined;
    readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly listInstances: Effect.Effect<
      ReadonlyArray<{
        readonly instanceId: ProviderInstanceId;
        readonly refreshUsageLimits?: (() => Effect.Effect<void, unknown>) | undefined;
      }>
    >;
    readonly getProviders: Effect.Effect<ReadonlyArray<ServerProvider>>;
  }) {
    if (input.refreshUsageLimits !== true || !input.scopes.includes(AuthProvidersManageScope)) {
      return input.providers;
    }
    const instances = yield* input.listInstances;
    const eligible = instances.filter(
      (instance) =>
        instance.refreshUsageLimits !== undefined &&
        (input.instanceId === undefined || input.instanceId === instance.instanceId) &&
        input.providers.some(
          (provider) =>
            provider.instanceId === instance.instanceId && provider.enabled && provider.installed,
        ),
    );
    if (eligible.length === 0) return input.providers;
    yield* Effect.forEach(
      eligible,
      (instance) => instance.refreshUsageLimits!().pipe(Effect.ignoreCause({ log: true })),
      { concurrency: 4, discard: true },
    );
    return yield* input.getProviders;
  },
);

export const sameUsageLimitSourcesForWs = (
  previous: ReadonlyArray<UsageLimitSourceSnapshot>,
  next: ReadonlyArray<UsageLimitSourceSnapshot>,
  usageLimitsCommand: boolean,
): boolean => {
  const prevMagpie = previous.some((source) => source.kind === "magpie");
  const nextMagpie = next.some((source) => source.kind === "magpie");
  if (prevMagpie !== nextMagpie) return false;
  return usageLimitsCommand ? sameUsageLimitCommandCoverage(previous, next) : true;
};
