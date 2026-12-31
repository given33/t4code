import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as TestClock from "effect/testing/TestClock";

import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import * as RpcSession from "../rpc/session.ts";
import { BearerConnectionProfile, type ConnectionCatalogEntry } from "./catalog.ts";
import * as Connectivity from "./connectivity.ts";
import * as ConnectionDriver from "./driver.ts";
import * as ConnectionWakeups from "./wakeups.ts";
import {
  BearerConnectionTarget,
  RelayConnectionTarget,
  ConnectionTransientError,
  SshConnectionTarget,
  type PreparedConnection,
} from "./model.ts";
import * as ConnectionResolver from "./resolver.ts";

const sshTarget = (connectionId: string) =>
  new SshConnectionTarget({
    environmentId: EnvironmentId.make("environment-1"),
    label: "Test environment",
    connectionId,
  });

const ENTRY: ConnectionCatalogEntry = {
  target: sshTarget("ssh-first"),
  profile: Option.none(),
  enabled: true,
  alternateRoutes: [{ target: sshTarget("ssh-second"), profile: Option.none() }],
};

describe("ConnectionDriver", () => {
  it.effect("reports preparing before each route it prepares", () =>
    Effect.gen(function* () {
      const stages = yield* Ref.make<ReadonlyArray<string>>([]);
      const driver = yield* ConnectionDriver.make.pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mock(ConnectionResolver.ConnectionResolver)({
              prepare: (entry) =>
                Effect.succeed({
                  environmentId: entry.target.environmentId,
                  label: entry.target.label,
                  httpBaseUrl: "http://127.0.0.1:1",
                  socketUrl: "ws://127.0.0.1:1/ws",
                  httpAuthorization: null,
                  target: entry.target,
                } satisfies PreparedConnection),
            }),
            Layer.mock(RpcSession.RpcSessionFactory)({
              connect: () =>
                Effect.fail(
                  new ConnectionTransientError({ reason: "transport", detail: "Socket closed." }),
                ),
            }),
            Layer.mock(RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization)({}),
            Layer.succeed(
              Connectivity.Connectivity,
              Connectivity.Connectivity.of({
                status: Effect.succeed("online"),
                changes: Stream.empty,
              }),
            ),
            Layer.succeed(
              ConnectionWakeups.ConnectionWakeups,
              ConnectionWakeups.ConnectionWakeups.of({ changes: Stream.empty }),
            ),
            // SSH routes have no HTTP check, so the driver never sends a request.
            FetchHttpClient.layer,
          ),
        ),
      );

      yield* driver
        .connect(
          ENTRY,
          (progress) => Ref.update(stages, (all) => [...all, progress.stage]),
          () => Effect.void,
        )
        .pipe(Effect.flip);

      expect(yield* Ref.get(stages)).toEqual([
        "preparing",
        "preparing",
        "opening",
        "preparing",
        "opening",
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("gives public direct routes a 1500ms head start before falling back to relay", () =>
    Effect.gen(function* () {
      const environment = { environmentId: EnvironmentId.make("environment-1"), label: "US4" };
      const publicDirect = new BearerConnectionTarget({
        ...environment,
        connectionId: "public-direct",
      });
      const publicProfile = new BearerConnectionProfile({
        connectionId: "public-direct",
        environmentId: environment.environmentId,
        label: environment.label,
        httpBaseUrl: "https://t4-us4.example.com",
        wsBaseUrl: "wss://t4-us4.example.com",
      });
      const relay = new RelayConnectionTarget(environment);
      const connection = {
        prepared: { target: publicDirect } as PreparedConnection,
        session: {} as RpcSession.RpcSession,
      };
      const attempted: Array<string> = [];

      const fiber = yield* ConnectionDriver.connectOverRoutes(
        {
          target: publicDirect,
          profile: Option.some(publicProfile),
          enabled: true,
          alternateRoutes: [{ target: relay, profile: Option.none() }],
        },
        (route) =>
          route.target === relay
            ? Effect.succeed<ConnectionDriver.RouteCheck>("unchecked")
            : Effect.sleep("900 millis").pipe(Effect.as<ConnectionDriver.RouteCheck>("answered")),
        (route) => {
          attempted.push(route.target === relay ? "relay" : "public-direct");
          return Effect.succeed(connection);
        },
        () => Effect.void,
      ).pipe(Effect.scoped, Effect.forkChild);

      yield* TestClock.adjust("1000 millis");

      const exit = fiber.pollUnsafe();
      expect(exit && Exit.isSuccess(exit) ? exit.value.prepared : undefined).toBe(
        connection.prepared,
      );
      expect(attempted).toEqual(["public-direct"]);
    }),
  );
});
