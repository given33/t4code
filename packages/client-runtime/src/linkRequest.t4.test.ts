import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { RelayEnvironmentStatusResponse } from "@t3tools/contracts/relay";
import type { ServerConfig, ServerDirectEndpoint } from "@t3tools/contracts/server";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import { BearerConnectionProfile } from "./connection/catalog.ts";
import { BearerConnectionTarget, RelayConnectionTarget } from "./connection/model.ts";
import type { EnvironmentPresentation } from "./connection/presentation.ts";
import type { RelayDiscoveredEnvironment } from "./relay/discovery.ts";
import { linkableMachines } from "./linkRequest.ts";

const presentation = (
  id: string,
  label: string,
  options: {
    readonly saved?: ReadonlyArray<string>;
    readonly reported?: ReadonlyArray<string | ServerDirectEndpoint>;
    readonly connected?: boolean;
  } = {},
): EnvironmentPresentation & { readonly environmentId: EnvironmentId } => {
  const environmentId = EnvironmentId.make(id);
  const [first, ...rest] = (options.saved ?? []).map((httpBaseUrl, index) => {
    const connectionId = `${id}-${index}`;
    return {
      target: new BearerConnectionTarget({ environmentId, label, connectionId }),
      profile: Option.some(
        new BearerConnectionProfile({
          connectionId,
          environmentId,
          label,
          httpBaseUrl,
          wsBaseUrl: httpBaseUrl,
        }),
      ),
    };
  });
  return {
    environmentId,
    entry: {
      ...(first ?? {
        target: new RelayConnectionTarget({ environmentId, label }),
        profile: Option.none(),
      }),
      ...(rest.length === 0 ? {} : { alternateRoutes: rest }),
      enabled: true,
    },
    connection: {
      phase: options.connected === false ? "offline" : "connected",
      error: null,
      traceId: null,
    },
    serverConfig:
      options.reported === undefined
        ? null
        : ({
            environment: { platform: { machine: "laptop" } },
            directEndpoints: options.reported.map((endpoint) =>
              typeof endpoint === "string" ? { kind: "tailnet", httpBaseUrl: endpoint } : endpoint,
            ),
          } as unknown as ServerConfig),
    refusedRouteIds: [],
  };
};

const discovered = (
  id: string,
  label: string,
  machine?: "mac-mini",
): RelayDiscoveredEnvironment => ({
  environment: {
    environmentId: EnvironmentId.make(id),
    label,
    endpoint: {
      httpBaseUrl: `https://${id}.t3.example`,
      wsBaseUrl: `wss://${id}.t3.example`,
      providerKind: "cloudflare_tunnel",
    },
    linkedAt: "2026-10-01T00:00:00.000Z",
  },
  availability: "online",
  error: Option.none(),
  status:
    machine === undefined
      ? Option.none()
      : Option.some({
          environmentId: EnvironmentId.make(id),
          endpoint: {
            httpBaseUrl: `https://${id}.t3.example`,
            wsBaseUrl: `wss://${id}.t3.example`,
            providerKind: "cloudflare_tunnel",
          },
          status: "online",
          checkedAt: "2026-10-01T00:00:00.000Z",
          descriptor: {
            environmentId: EnvironmentId.make(id),
            label,
            platform: { os: "darwin", arch: "arm64", machine },
            serverVersion: "1.0.0",
            capabilities: {},
          },
        } as unknown as RelayEnvironmentStatusResponse),
});

describe("linkableMachines (T4)", () => {
  it("prefers custom environmentLabel for saved machines and live descriptor label for Connect machines", () => {
    const here = presentation("environment-here", "Here");
    const savedBase = presentation("environment-work", "Dev-MacBook", {
      reported: ["https://work.ts.net"],
    });
    const savedRenamed = {
      ...savedBase,
      serverConfig: {
        ...savedBase.serverConfig!,
        environment: {
          ...savedBase.serverConfig!.environment,
          label: "Work",
        },
      } as unknown as ServerConfig,
    };
    const connectId = EnvironmentId.make("environment-home");
    const connectRenamed = {
      ...discovered(connectId, "Old-Home-Mac", "mac-mini"),
      status: Option.some({
        environmentId: connectId,
        endpoint: {
          httpBaseUrl: `https://${connectId}.t3.example`,
          wsBaseUrl: `wss://${connectId}.t3.example`,
          providerKind: "cloudflare_tunnel",
        },
        status: "online",
        checkedAt: "2026-10-01T00:00:00.000Z",
        descriptor: {
          environmentId: connectId,
          label: "Home Studio",
          platform: { os: "darwin", arch: "arm64", machine: "mac-mini" },
          serverVersion: "1.0.0",
          capabilities: {},
        },
      } as unknown as RelayEnvironmentStatusResponse),
    };
    const listed = linkableMachines({
      environments: [here, savedRenamed],
      threadEnvironmentId: here.environmentId,
      links: [],
      connect: new Map([[connectId, connectRenamed]]),
    });
    expect(listed.map((machine) => [machine.environmentId, machine.label])).toEqual([
      [savedRenamed.environmentId, "Work"],
      [connectId, "Home Studio"],
    ]);
  });

  it("offers a configured https address first, ahead of the address the machine binds", () => {
    const here = presentation("environment-here", "Here", { saved: ["http://localhost:3773"] });
    const pod = presentation("environment-pod", "Pod", {
      saved: ["http://10.42.0.17:3773/"],
      reported: [
        { kind: "configured", httpBaseUrl: "https://t3.example.test/" },
        { kind: "lan", httpBaseUrl: "http://10.42.0.17:3773/" },
      ],
    });
    const [listed] = linkableMachines({
      environments: [here, pod],
      threadEnvironmentId: here.environmentId,
      links: [],
      connect: new Map(),
    });
    expect(listed?.urls).toEqual(["https://t3.example.test/", "http://10.42.0.17:3773/"]);
  });
});
