import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import type { ServerConfig } from "@t3tools/contracts/server";
import { describe, expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as Persistence from "../platform/persistence.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type { RpcSession } from "../rpc/session.ts";
import * as EnvironmentServers from "./environmentServers.ts";
import { createServerEnvironmentAtoms } from "./server.ts";

const CONFIG = {
  availableEditors: [],
  issues: [],
  keybindings: {},
  keybindingsConfigPath: null,
  observability: null,
  providers: [],
  settings: {},
  environment: { capabilities: { environmentThemes: true } },
} as unknown as ServerConfig;

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});

function session(client: WsRpcProtocolClient): RpcSession {
  return {
    client,
    initialConfig: Effect.succeed(CONFIG),
    subscribeServerConfig: (input = {}) => client.subscribeServerConfig(input),
    ready: Effect.void,
    socketOpened: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    awaitingReply: Effect.succeed(false),
    closed: Effect.never,
  };
}

// T4 shortens the machine-load poll from upstream's 15s to 5s for the Collapsible
// Thread Details Machine Load feature; the 4s request timeout stays under the interval.
describe("T4 live host resources cadence", () => {
  it.effect("polls every 5s while mounted and stops immediately on unmount", () =>
    Effect.gen(function* () {
      vi.useFakeTimers();
      try {
        yield* Effect.scoped(
          Effect.gen(function* () {
            let reads = 0;
            const client = {
              [WS_METHODS.serverGetHostResources]: () =>
                Effect.sync(() => ({
                  sampledAt: reads++,
                  cpuUtilization: 0.25,
                  cpuCount: 8,
                  availableMemoryBytes: 8_000,
                  totalMemoryBytes: 16_000,
                })),
            } as unknown as WsRpcProtocolClient;
            const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
              target: TARGET,
              state: yield* SubscriptionRef.make<SupervisorConnectionState>({
                ...AVAILABLE_CONNECTION_STATE,
                phase: "connected",
              }),
              session: yield* SubscriptionRef.make(Option.some(session(client))),
              prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
              connect: Effect.void,
              disconnect: Effect.void,
              retryNow: Effect.void,
            });
            const environments = EnvironmentRegistry.EnvironmentRegistry.of({
              entries: yield* SubscriptionRef.make<
                ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>
              >(new Map()),
              run: (_id, effect) =>
                Effect.provideService(
                  effect,
                  EnvironmentSupervisor.EnvironmentSupervisor,
                  supervisor,
                ),
              followStream: (_id, stream) =>
                Stream.provideService(
                  stream,
                  EnvironmentSupervisor.EnvironmentSupervisor,
                  supervisor,
                ),
            } as EnvironmentRegistry.EnvironmentRegistry["Service"]);
            const baseLayer = Layer.merge(
              Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environments),
              Layer.succeed(Persistence.EnvironmentCacheStore, {
                loadServerConfig: () => Effect.succeedNone,
              } as unknown as Persistence.EnvironmentCacheStore["Service"]),
            );
            const runtime = Atom.runtime(Layer.provideMerge(EnvironmentServers.layer(), baseLayer));
            const atoms = createServerEnvironmentAtoms(runtime, {
              initialConfigValueAtom: () => Atom.make(CONFIG),
            });
            const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (value) =>
              Effect.sync(() => value.dispose()),
            );
            const live = atoms.liveHostResources({
              environmentId: TARGET.environmentId,
              input: {},
            });
            const unmount = registry.mount(live);
            const initial = yield* AtomRegistry.getResult(registry, live, {
              suspendOnWaiting: true,
            });
            expect(initial.sampledAt).toBe(0);
            expect(reads).toBe(1);

            yield* Effect.promise(() => vi.advanceTimersByTimeAsync(4_999));
            expect(reads).toBe(1);

            yield* Effect.promise(() => vi.advanceTimersByTimeAsync(1));
            expect(reads).toBe(2);

            unmount();
            yield* Effect.promise(() => vi.advanceTimersByTimeAsync(15_000));
            expect(reads).toBe(2);
          }),
        );
      } finally {
        vi.useRealTimers();
      }
    }),
  );
});
