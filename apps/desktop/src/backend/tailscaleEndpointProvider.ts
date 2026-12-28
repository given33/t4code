import { createAdvertisedEndpoint } from "@t3tools/shared/advertisedEndpoint";
import type {
  AdvertisedEndpoint,
  AdvertisedEndpointProvider,
} from "@t3tools/contracts/remoteAccess";
import {
  DEFAULT_TAILSCALE_SERVE_PORT,
  buildTailscaleHttpsBaseUrl,
  isTailscaleIpv4Address,
  parseTailscaleStatus,
  probeTailscaleHttpsEndpoint,
  readT3EnvironmentId,
  readTailscaleStatus,
  type TailscaleHttpsProbeResult,
  type TailscaleStatus,
} from "@t3tools/tailscale";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as HttpClient from "effect/http/HttpClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import type { NetworkInterfaces } from "./DesktopNetworkInterfaces.ts";

const TAILSCALE_ENDPOINT_PROVIDER: AdvertisedEndpointProvider = {
  id: "tailscale",
  label: "Tailscale",
  kind: "private-network",
  isAddon: true,
};

function resolveTailscaleIpAdvertisedEndpoints(input: {
  readonly port: number;
  readonly networkInterfaces: NetworkInterfaces;
  readonly status: TailscaleStatus | null;
  readonly httpsOwnsPort: boolean;
}): readonly AdvertisedEndpoint[] {
  const seen = new Set<string>();
  const endpoints: AdvertisedEndpoint[] = [];

  for (const [interfaceName, interfaceAddresses] of Object.entries(input.networkInterfaces)) {
    if (!interfaceAddresses) continue;

    // CGNAT is shared with other VPNs; adapter identity works without current CLI status.
    const isTailscaleInterface =
      /^tailscale(?:\d+|ipv[46])?$/iu.test(interfaceName) ||
      interfaceAddresses.some(
        (address) =>
          !address.internal &&
          address.family === "IPv6" &&
          /^fd7a:115c:a1e0:/iu.test(address.address),
      );

    for (const address of interfaceAddresses) {
      if (address.internal) continue;
      if (address.family !== "IPv4") continue;
      if (!isTailscaleIpv4Address(address.address)) continue;
      if (!isTailscaleInterface && !input.status?.tailnetIpv4Addresses.includes(address.address)) {
        continue;
      }
      if (seen.has(address.address)) continue;
      if (input.httpsOwnsPort) continue;
      seen.add(address.address);

      endpoints.push(
        createAdvertisedEndpoint({
          provider: TAILSCALE_ENDPOINT_PROVIDER,
          source: "desktop-addon",
          id: `tailscale-ip:http://${address.address}:${input.port}`,
          label: "Tailscale IP",
          httpBaseUrl: `http://${address.address}:${input.port}`,
          reachability: "private-network",
          status: "available",
          description: "Reachable from devices on the same Tailnet.",
        }),
      );
    }
  }

  return endpoints;
}

const resolveTailscaleMagicDnsAdvertisedEndpoint = Effect.fn(
  "resolveTailscaleMagicDnsAdvertisedEndpoint",
)(function* (input: {
  readonly dnsName: string | null;
  readonly serveEnabled: boolean;
  readonly servePort?: number;
  readonly localHttpUrl: string;
  readonly localEnvironmentId?: Effect.Effect<Option.Option<string>, never, HttpClient.HttpClient>;
  readonly probe?: (
    baseUrl: string,
  ) => Effect.Effect<TailscaleHttpsProbeResult, never, HttpClient.HttpClient>;
}): Effect.fn.Return<
  {
    readonly endpoint: Option.Option<AdvertisedEndpoint>;
    readonly probeResult: TailscaleHttpsProbeResult;
  },
  never,
  HttpClient.HttpClient
> {
  if (!input.dnsName) {
    return { endpoint: Option.none(), probeResult: "unreachable" };
  }

  const httpBaseUrl = buildTailscaleHttpsBaseUrl({
    magicDnsName: input.dnsName,
    ...(input.servePort === undefined ? {} : { servePort: input.servePort }),
  });
  // Serve may front another server on this port, so the URL must answer as this backend.
  const probe =
    input.probe?.(httpBaseUrl) ??
    (input.localEnvironmentId ?? readT3EnvironmentId({ baseUrl: input.localHttpUrl })).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.succeed("unreachable" as const),
          onSome: (environmentId) =>
            probeTailscaleHttpsEndpoint({ baseUrl: httpBaseUrl, environmentId }),
        }),
      ),
    );
  const probeResult: TailscaleHttpsProbeResult = input.serveEnabled ? yield* probe : "unreachable";
  const isReachable = probeResult === "matched";

  return {
    probeResult,
    endpoint: Option.some(
      createAdvertisedEndpoint({
        provider: TAILSCALE_ENDPOINT_PROVIDER,
        source: "desktop-addon",
        id: `tailscale-magicdns:${httpBaseUrl}`,
        label: "Tailscale HTTPS",
        httpBaseUrl,
        reachability: "private-network",
        hostedHttpsCompatibility: isReachable ? "compatible" : "requires-configuration",
        status: isReachable ? "available" : "unavailable",
        description: isReachable
          ? "HTTPS endpoint served by Tailscale Serve."
          : "MagicDNS hostname. Configure Tailscale Serve for HTTPS access.",
      }),
    ),
  };
});

export const resolveTailscaleAdvertisedEndpoints = Effect.fn("resolveTailscaleAdvertisedEndpoints")(
  function* (input: {
    readonly port: number;
    readonly serveEnabled?: boolean;
    readonly servePort?: number;
    /** This desktop's backend, which reports the environment ID the Serve URL must match. */
    readonly localHttpUrl?: string;
    /** That backend's environment ID, when the caller keeps it between calls. */
    readonly localEnvironmentId?: Effect.Effect<
      Option.Option<string>,
      never,
      HttpClient.HttpClient
    >;
    readonly networkInterfaces: NetworkInterfaces;
    readonly statusJson?: string | null;
    readonly readStatus?: Effect.Effect<
      TailscaleStatus | null,
      never,
      ChildProcessSpawner.ChildProcessSpawner
    >;
    readonly probe?: (
      baseUrl: string,
    ) => Effect.Effect<TailscaleHttpsProbeResult, never, HttpClient.HttpClient>;
  }): Effect.fn.Return<
    readonly AdvertisedEndpoint[],
    never,
    ChildProcessSpawner.ChildProcessSpawner | HttpClient.HttpClient
  > {
    const readStatus =
      input.readStatus ?? readTailscaleStatus("passive").pipe(Effect.orElseSucceed(() => null));
    const status =
      input.statusJson === undefined
        ? yield* readStatus
        : input.statusJson
          ? yield* parseTailscaleStatus(input.statusJson).pipe(Effect.orElseSucceed(() => null))
          : null;
    const { endpoint: magicDnsEndpoint, probeResult } =
      yield* resolveTailscaleMagicDnsAdvertisedEndpoint({
        dnsName: status?.magicDnsName ?? null,
        serveEnabled: input.serveEnabled === true,
        localHttpUrl: input.localHttpUrl ?? `http://127.0.0.1:${input.port}`,
        ...(input.localEnvironmentId === undefined
          ? {}
          : { localEnvironmentId: input.localEnvironmentId }),
        ...(input.servePort === undefined ? {} : { servePort: input.servePort }),
        ...(input.probe === undefined ? {} : { probe: input.probe }),
      });
    const ipEndpoints = resolveTailscaleIpAdvertisedEndpoints({
      ...input,
      status,
      // Serve answers plain HTTP on its HTTPS port with a 400, so the IP link cannot pair.
      httpsOwnsPort:
        probeResult !== "unreachable" &&
        (input.servePort ?? DEFAULT_TAILSCALE_SERVE_PORT) === input.port,
    });

    return Option.match(magicDnsEndpoint, {
      onNone: () => ipEndpoints,
      onSome: (endpoint) => [...ipEndpoints, endpoint],
    });
  },
);
