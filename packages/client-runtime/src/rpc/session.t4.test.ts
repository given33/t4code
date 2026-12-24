import { DEFAULT_SERVER_SETTINGS, SERVER_SETTINGS_DEFAULTS_DIGEST, diffServerSettingsWire, encodeSparseServerSettings } from "@t3tools/contracts/settings";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ServerConfig, type ServerConfig as ServerConfigType, ServerConfigStreamEvent, type ServerConfigStreamEvent as ServerConfigStreamEventType, ServerProvider, compactProviderModelCapabilities } from "@t3tools/contracts/server";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import {
  DEFAULT_RESOLVED_KEYBINDINGS,
  KEYBINDINGS_DEFAULTS_DIGEST,
  compileResolvedKeybindingsConfig,
} from "@t3tools/shared/keybindings";
import { DEFAULT_SOCKET_ACK_WINDOW, splitSocketFrame } from "@t3tools/shared/socketFrameParts";
import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Socket from "effect/socket/Socket";
import * as TestClock from "effect/testing/TestClock";

import {
  AVAILABLE_CONNECTION_STATE,
  ConnectionBlockedError,
  ConnectionTransientError,
  PrimaryConnectionTarget,
  RelayConnectionTarget,
  type PreparedConnection,
} from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as Persistence from "../platform/persistence.ts";
import * as RpcSession from "./session.ts";
import { toServerClock } from "../clock.ts";
import { makeEnvironmentServerConfigState } from "../state/server.ts";
import { applyServerConfigProjection } from "../state/serverConfigProjection.ts";

type SocketEventType = "open" | "message" | "close" | "error";
type SocketEvent = {
  readonly code?: number;
  readonly data?: unknown;
  readonly reason?: string;
  readonly type: SocketEventType;
};
type SocketListener = (event: SocketEvent) => void;

class TestWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readyState = TestWebSocket.CONNECTING;
  readonly sent: string[] = [];
  readonly url: string;
  readonly sentChanges: Queue.Queue<void>;
  private readonly listeners = new Map<SocketEventType, Set<SocketListener>>();

  constructor(url: string, sentChanges: Queue.Queue<void>) {
    this.url = url;
    this.sentChanges = sentChanges;
  }

  addEventListener(type: SocketEventType, listener: SocketListener) {
    const listeners = this.listeners.get(type) ?? new Set<SocketListener>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: SocketEventType, listener: SocketListener) {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string) {
    this.sent.push(data);
    Queue.offerUnsafe(this.sentChanges, undefined);
  }

  close(code = 1000, reason = "") {
    if (this.readyState === TestWebSocket.CLOSED) {
      return;
    }
    this.readyState = TestWebSocket.CLOSED;
    this.emit("close", { code, reason, type: "close" });
  }

  open() {
    this.readyState = TestWebSocket.OPEN;
    this.emit("open", { type: "open" });
  }

  serverMessage(data: string) {
    this.emit("message", { data, type: "message" });
  }

  private emit(type: SocketEventType, event: SocketEvent) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});

const PREPARED: PreparedConnection = {
  environmentId: TARGET.environmentId,
  label: TARGET.label,
  httpBaseUrl: TARGET.httpBaseUrl,
  socketUrl: "wss://environment.example.test/ws?wsTicket=test",
  httpAuthorization: null,
  target: TARGET,
};

const SERVER_CONFIG: ServerConfigType = {
  environment: {
    environmentId: TARGET.environmentId,
    label: TARGET.label,
    platform: {
      os: "darwin",
      arch: "arm64",
    },
    serverVersion: "0.0.0-test",
    capabilities: {
      repositoryIdentity: true,
      connectionProbe: true,
    },
  },
  auth: {
    policy: "loopback-browser",
    bootstrapMethods: ["one-time-token"],
    sessionMethods: ["browser-session-cookie", "bearer-access-token"],
    sessionCookieName: "t3_session",
  },
  cwd: "/tmp/workspace",
  keybindingsConfigPath: "/tmp/workspace/keybindings.json",
  keybindings: [],
  issues: [],
  providers: [],
  availableEditors: [],
  observability: {
    logsDirectoryPath: "/tmp/logs",
    localTracingEnabled: false,
    otlpTracesEnabled: false,
    otlpMetricsEnabled: false,
    otlpLogsEnabled: false,
  },
  settings: DEFAULT_SERVER_SETTINGS,
};

const RpcRequest = Schema.TaggedStruct("Request", {
  id: Schema.Union([Schema.String, Schema.Number]),
  payload: Schema.Unknown,
  tag: Schema.String,
});
const RpcAck = Schema.TaggedStruct("Ack", {
  requestId: Schema.Union([Schema.String, Schema.Number]),
});
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const isRpcRequest = Schema.is(RpcRequest);
const isRpcAck = Schema.is(RpcAck);
const sentAcks = (socket: TestWebSocket, requestId: string | number) =>
  socket.sent
    .map((message) => decodeJson(message))
    .filter(isRpcAck)
    .filter((ack) => String(ack.requestId) === String(requestId));
const encodeJson = Schema.encodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeServerConfig = Schema.encodeSync(ServerConfig);
const encodeServerConfigStreamEvent = Schema.encodeSync(ServerConfigStreamEvent);
const encodeDefect = Schema.encodeSync(Schema.Defect());
const ENCODED_SERVER_CONFIG = encodeServerConfig(SERVER_CONFIG);
const THEME_SERVER_CONFIG: ServerConfigType = {
  ...SERVER_CONFIG,
  environment: {
    ...SERVER_CONFIG.environment,
    capabilities: {
      ...SERVER_CONFIG.environment.capabilities,
      environmentThemes: true,
    },
  },
};
const ENCODED_THEME_SERVER_CONFIG = encodeServerConfig(THEME_SERVER_CONFIG);
const SOURCE_SERVER_CONFIG: ServerConfigType = {
  ...THEME_SERVER_CONFIG,
  environment: {
    ...THEME_SERVER_CONFIG.environment,
    capabilities: { ...THEME_SERVER_CONFIG.environment.capabilities, usageLimitSources: true },
  },
};
const PROVIDER = Schema.decodeSync(ServerProvider)({
  instanceId: "codex",
  driver: "codex",
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-04-10T00:00:00.000Z",
  models: [{ slug: "gpt", name: "GPT", isCustom: false, capabilities: null }],
  slashCommands: [{ name: "compact" }],
});
const SOURCE_EVENT: ServerConfigStreamEventType = {
  version: 1,
  type: "usageLimitSourcesUpdated",
  payload: {
    sources: [
      {
        id: UsageLimitSourceId.make("proxy"),
        kind: "cliproxy",
        label: "Proxy",
        checkedAt: "2026-09-04T00:00:00Z",
        accounts: [],
      },
    ],
  },
};

const makeFactory = Effect.fn("TestRpcSessionFactory.make")(function* (
  options: RpcSession.RpcSessionOptions = {},
) {
  const sentChanges = yield* Queue.unbounded<void>();
  const sockets = Object.assign([] as TestWebSocket[], { changes: yield* Queue.unbounded<void>() });
  const layerConstructor = Layer.succeed(Socket.WebSocketConstructor, (url) => {
    const socket = new TestWebSocket(url, sentChanges);
    sockets.push(socket);
    Queue.offerUnsafe(sockets.changes, undefined);
    return socket as unknown as globalThis.WebSocket;
  });
  const layer = RpcSession.layer(options).pipe(Layer.provide(layerConstructor));
  const factory = yield* RpcSession.RpcSessionFactory.pipe(Effect.provide(layer));
  return { factory, sockets };
});

const awaitSocket = Effect.fn("TestRpcSessionFactory.awaitSocket")(function* (
  sockets: ReadonlyArray<TestWebSocket> & { readonly changes: Queue.Queue<void> },
  index = 0,
) {
  for (;;) {
    const socket = sockets[index];
    if (socket) {
      return socket;
    }
    yield* Queue.take(sockets.changes);
  }
});

const awaitRequest = Effect.fn("TestRpcSessionFactory.awaitRequest")(function* (
  socket: TestWebSocket,
  index = 0,
) {
  for (;;) {
    const request = socket.sent.map((message) => decodeJson(message)).filter(isRpcRequest)[index];
    if (request) {
      return request;
    }
    yield* Queue.take(socket.sentChanges);
  }
});

const completeInitialConfig = Effect.fn("TestRpcSessionFactory.completeInitialConfig")(function* (
  socket: TestWebSocket,
  config: unknown = ENCODED_SERVER_CONFIG,
  payload: unknown = {},
) {
  const request = yield* awaitRequest(socket);
  expect(request).toMatchObject({
    _tag: "Request",
    tag: WS_METHODS.subscribeServerConfig,
    payload,
  });
  socket.serverMessage(
    encodeJson({
      _tag: "Chunk",
      requestId: request.id,
      values: [{ version: 1, type: "snapshot", config }],
    }),
  );
});

const publishConfigEvents = Effect.fn("TestRpcSessionFactory.publishConfigEvents")(function* (
  socket: TestWebSocket,
  events: ReadonlyArray<ServerConfigStreamEventType>,
) {
  const request = yield* awaitRequest(socket);
  socket.serverMessage(
    encodeJson({
      _tag: "Chunk",
      requestId: request.id,
      values: events.map((event) => encodeServerConfigStreamEvent(event)),
    }),
  );
});

describe("RpcSessionFactory", () => {
  it.effect("replays theme updates and deletion as authoritative events", () =>
    Effect.gen(function* () {
      const { factory, sockets } = yield* makeFactory({ environmentThemes: true });
      const session = yield* factory.connect(PREPARED);
      const readyFiber = yield* Effect.forkChild(session.ready);
      const socket = yield* awaitSocket(sockets);
      socket.open();
      yield* completeInitialConfig(socket, ENCODED_THEME_SERVER_CONFIG, {
        environmentThemes: true,
      });
      yield* Fiber.join(readyFiber);

      const firstThemes = [
        {
          id: "nightfall",
          name: "Nightfall",
          appearance: "dark" as const,
          canvas: "#1a1b26",
          accent: "#7aa2f7",
        },
      ];
      const replacementThemes = [
        {
          id: "midnight",
          name: "Midnight",
          appearance: "dark" as const,
          canvas: "#000000",
          accent: "#ffffff",
        },
      ];
      const subscriberStarted = yield* Deferred.make<void>();
      const subscriber = yield* session.subscribeServerConfig({ environmentThemes: true }).pipe(
        Stream.mapEffect((event) =>
          Deferred.succeed(subscriberStarted, undefined).pipe(Effect.as(event)),
        ),
        Stream.take(4),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Deferred.await(subscriberStarted);
      yield* publishConfigEvents(socket, [
        {
          version: 1,
          type: "environmentThemesUpdated",
          payload: { themes: firstThemes },
        },
        {
          version: 1,
          type: "environmentThemesUpdated",
          payload: { themes: replacementThemes },
        },
        {
          version: 1,
          type: "environmentThemesUpdated",
          payload: { themes: [] },
        },
      ]);

      const liveEvents = Array.from(yield* Fiber.join(subscriber));
      expect(liveEvents.map((event) => event.type)).toEqual([
        "snapshot",
        "environmentThemesUpdated",
        "environmentThemesUpdated",
        "environmentThemesUpdated",
      ]);
      expect(liveEvents[2]).toMatchObject({ payload: { themes: replacementThemes } });

      const replay = Array.from(
        yield* session
          .subscribeServerConfig({ environmentThemes: true })
          .pipe(Stream.take(2), Stream.runCollect),
      );
      expect(replay.map((event) => event.type)).toEqual(["snapshot", "environmentThemesUpdated"]);
      expect(replay[1]).toMatchObject({ payload: { themes: [] } });

      let projection = applyServerConfigProjection(Option.none(), {
        version: 1,
        type: "snapshot",
        config: THEME_SERVER_CONFIG,
      });
      projection = applyServerConfigProjection(projection, {
        version: 1,
        type: "environmentThemesUpdated",
        payload: { themes: firstThemes },
      });
      for (const event of replay) {
        projection = applyServerConfigProjection(projection, event);
      }
      expect(Option.getOrThrow(projection).config.environmentThemes).toEqual([]);
    }),
  );

  it.effect("recovers a slow subscriber after it misses theme and usage-source deletion", () =>
    Effect.gen(function* () {
      const { factory, sockets } = yield* makeFactory({
        environmentThemes: true,
        usageLimitSources: true,
      });
      const session = yield* factory.connect(PREPARED);
      const readyFiber = yield* Effect.forkChild(session.ready);
      const socket = yield* awaitSocket(sockets);
      socket.open();
      yield* completeInitialConfig(
        socket,
        encodeServerConfig({ ...SOURCE_SERVER_CONFIG, providers: [PROVIDER] }),
        { environmentThemes: true, usageLimitSources: true },
      );
      yield* Fiber.join(readyFiber);

      const slowSubscriberStarted = yield* Deferred.make<void>();
      const releaseSlowSubscriber = yield* Deferred.make<void>();
      let firstEvent = true;
      const slowSubscriber = yield* session
        .subscribeServerConfig({ environmentThemes: true, usageLimitSources: true })
        .pipe(
          Stream.mapEffect((event) => {
            if (!firstEvent) return Effect.succeed(event);
            firstEvent = false;
            return Deferred.succeed(slowSubscriberStarted, undefined).pipe(
              Effect.andThen(Deferred.await(releaseSlowSubscriber)),
              Effect.as(event),
            );
          }),
          Stream.take(4),
          Stream.runCollect,
          Effect.forkChild,
        );
      yield* Deferred.await(slowSubscriberStarted);

      const firstThemes = [
        {
          id: "nightfall",
          name: "Nightfall",
          appearance: "dark" as const,
          canvas: "#1a1b26",
          accent: "#7aa2f7",
        },
      ];
      const themeEvents: ServerConfigStreamEventType[] = [
        {
          version: 1,
          type: "environmentThemesUpdated",
          payload: { themes: firstThemes },
        },
        {
          version: 1,
          type: "environmentThemesUpdated",
          payload: {
            themes: [{ ...firstThemes[0]!, name: "Nightfall 2" }],
          },
        },
        {
          version: 1,
          type: "environmentThemesUpdated",
          payload: { themes: [] },
        },
      ];
      const settingsEvents = Array.from({ length: 65 }, (): ServerConfigStreamEventType => ({
        version: 1,
        type: "settingsUpdated",
        payload: { settings: DEFAULT_SERVER_SETTINGS },
      }));
      const sourceEvents: ServerConfigStreamEventType[] = [
        SOURCE_EVENT,
        { version: 1, type: "usageLimitSourcesUpdated", payload: { sources: [] } },
      ];
      // A delta carries no lists; a subscriber that misses it must still get its result.
      const { models: _models, slashCommands: _commands, skills: _skills, ...status } = PROVIDER;
      const providerEvent: ServerConfigStreamEventType = {
        version: 1,
        type: "providerStatusDeltas",
        payload: {
          providers: [{ ...status, checkedAt: "2026-04-10T00:05:00.000Z", message: "Checked" }],
        },
      };
      const allEvents = [providerEvent, ...themeEvents, ...sourceEvents, ...settingsEvents];
      const observedByFastSubscriber = yield* Queue.unbounded<ServerConfigStreamEventType>();
      yield* session
        .subscribeServerConfig({ environmentThemes: true, usageLimitSources: true })
        .pipe(
          Stream.runForEach((event) => Queue.offer(observedByFastSubscriber, event)),
          Effect.forkChild,
        );
      expect((yield* Queue.take(observedByFastSubscriber)).type).toBe("snapshot");
      for (const event of allEvents) {
        yield* publishConfigEvents(socket, [event]);
        const observed = yield* Queue.take(observedByFastSubscriber);
        // The session expands provider deltas against the snapshot into full statuses.
        if (event.type === "providerStatusDeltas") {
          expect(observed).toEqual({
            version: 1,
            type: "providerStatuses",
            payload: {
              providers: [
                { ...PROVIDER, checkedAt: "2026-04-10T00:05:00.000Z", message: "Checked" },
              ],
            },
          });
        } else {
          expect(observed).toEqual(event);
        }
      }
      yield* Deferred.succeed(releaseSlowSubscriber, undefined);

      const recovered = Array.from(yield* Fiber.join(slowSubscriber));
      expect(recovered.map((event) => event.type)).toEqual([
        "snapshot",
        "snapshot",
        "environmentThemesUpdated",
        "usageLimitSourcesUpdated",
      ]);
      expect(recovered[1]).toMatchObject({
        config: {
          providers: [{ ...PROVIDER, checkedAt: "2026-04-10T00:05:00.000Z", message: "Checked" }],
        },
      });
      expect(recovered[2]).toMatchObject({ payload: { themes: [] } });
      expect(recovered[3]).toMatchObject({ payload: { sources: [] } });

      let projection = applyServerConfigProjection(Option.none(), {
        version: 1,
        type: "snapshot",
        config: SOURCE_SERVER_CONFIG,
      });
      projection = applyServerConfigProjection(projection, themeEvents[0]!);
      projection = applyServerConfigProjection(projection, SOURCE_EVENT);
      for (const event of recovered.slice(1)) {
        projection = applyServerConfigProjection(projection, event);
      }
      expect(Option.getOrThrow(projection).config.environmentThemes).toEqual([]);
      expect(Option.getOrThrow(projection).config.usageLimitSources).toBeUndefined();
    }),
  );

  it.effect("closes the session when the config source dies", () =>
    Effect.gen(function* () {
      const { factory, sockets } = yield* makeFactory();
      const session = yield* factory.connect(PREPARED);
      const readyFiber = yield* Effect.forkChild(session.ready);
      const socket = yield* awaitSocket(sockets);
      socket.open();
      yield* completeInitialConfig(socket);
      yield* Fiber.join(readyFiber);

      const closedFiber = yield* session.closed.pipe(Effect.exit, Effect.forkChild);
      socket.serverMessage(
        encodeJson({
          _tag: "Defect",
          defect: encodeDefect(new Error("config stream died")),
        }),
      );

      const closed = yield* Fiber.join(closedFiber);
      expect(Exit.isFailure(closed)).toBe(true);
      if (Exit.isFailure(closed)) {
        expect(Cause.hasDies(closed.cause)).toBe(true);
      }
    }),
  );

  it.effect("reads the host clock from each connection's config, dropping it when absent", () =>
    Effect.gen(function* () {
      const { factory, sockets } = yield* makeFactory();
      const connectWith = (config: unknown) =>
        Effect.scoped(
          Effect.gen(function* () {
            const socketIndex = sockets.length;
            const session = yield* factory.connect(PREPARED);
            const ready = yield* Effect.forkChild(session.ready);
            const socket = yield* awaitSocket(sockets, socketIndex);
            socket.open();
            yield* completeInitialConfig(socket, config);
            yield* Fiber.join(ready);
          }),
        );

      yield* connectWith({ ...ENCODED_SERVER_CONFIG, serverTime: "1970-01-01T01:00:00.000Z" });
      expect(toServerClock(PREPARED.environmentId, 0)).toBe(3_600_000);
      yield* connectWith(ENCODED_SERVER_CONFIG);
      expect(toServerClock(PREPARED.environmentId, 0)).toBe(0);
    }),
  );

  it.effect("refreshes the host clock when a liveness probe returns serverTime", () =>
    Effect.gen(function* () {
      const { factory, sockets } = yield* makeFactory();
      const session = yield* factory.connect(PREPARED);
      const ready = yield* Effect.forkChild(session.ready);
      const socket = yield* awaitSocket(sockets);
      socket.open();
      yield* completeInitialConfig(socket, {
        ...ENCODED_SERVER_CONFIG,
        serverTime: "1970-01-01T01:00:00.000Z",
      });
      yield* Fiber.join(ready);
      expect(toServerClock(PREPARED.environmentId, 0)).toBe(3_600_000);

      const legacyProbe = yield* Effect.forkChild(session.probe);
      const legacyRequest = yield* awaitRequest(socket, 1);
      socket.serverMessage(
        encodeJson({
          _tag: "Exit",
          requestId: legacyRequest.id,
          exit: { _tag: "Success", value: {} },
        }),
      );
      yield* Fiber.join(legacyProbe);
      expect(toServerClock(PREPARED.environmentId, 0)).toBe(3_600_000);

      const probe = yield* Effect.forkChild(session.probe);
      const probeRequest = yield* awaitRequest(socket, 2);
      socket.serverMessage(
        encodeJson({
          _tag: "Exit",
          requestId: probeRequest.id,
          exit: {
            _tag: "Success",
            value: { serverTime: "1970-01-01T00:00:00.000Z" },
          },
        }),
      );
      yield* Fiber.join(probe);
      expect(toServerClock(PREPARED.environmentId, 0)).toBe(0);
    }),
  );

  const COMPACT_TEST_PROVIDER: ServerConfigType["providers"][number] = {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-04-10T00:00:00.000Z",
    models: [{ slug: "gpt-a", name: "GPT A", isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
  };

  it.effect("keeps the socket alive when an RPC response observer throws synchronously", () =>
    Effect.gen(function* () {
      const { factory, sockets } = yield* makeFactory();
      const session = yield* factory.connect(PREPARED);
      const readyFiber = yield* Effect.forkChild(session.ready);
      const socket = yield* awaitSocket(sockets);
      socket.open();
      yield* completeInitialConfig(socket);
      yield* Fiber.join(readyFiber);

      const closedFiber = yield* Effect.forkChild(Effect.exit(session.closed));
      const failingObserverFiber = yield* Effect.forkChild(
        session.client[WS_METHODS.serverProbe]({}),
      );
      let observerCalled = false;
      failingObserverFiber.addObserver(() => {
        observerCalled = true;
        throw new ReferenceError("synthetic subscriber crash");
      });

      const firstProbe = yield* awaitRequest(socket, 1);
      socket.serverMessage(
        encodeJson({
          _tag: "Exit",
          requestId: firstProbe.id,
          exit: { _tag: "Success", value: { serverTime: "2026-04-10T00:00:00.000Z" } },
        }),
      );
      yield* Fiber.join(failingObserverFiber);
      expect(observerCalled).toBe(true);
      expect(closedFiber.pollUnsafe()).toBeUndefined();

      const secondProbeFiber = yield* Effect.forkChild(session.client[WS_METHODS.serverProbe]({}));
      const secondProbe = yield* awaitRequest(socket, 2);
      socket.serverMessage(
        encodeJson({
          _tag: "Exit",
          requestId: secondProbe.id,
          exit: { _tag: "Success", value: { serverTime: "2026-04-10T00:00:01.000Z" } },
        }),
      );
      const secondResult = yield* Fiber.join(secondProbeFiber);
      expect(secondResult.serverTime).toBe("2026-04-10T00:00:01.000Z");
      expect(closedFiber.pollUnsafe()).toBeUndefined();
      yield* Fiber.interrupt(closedFiber);
    }),
  );
});
