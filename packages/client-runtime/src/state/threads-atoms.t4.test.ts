import { EnvironmentId, EventId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ThreadHistoryPage,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadDetailSnapshot,
  type OrchestrationV2ThreadStreamItem,
} from "@t3tools/contracts/orchestrationV2";
import { afterEach, describe, expect, it, vi } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type NetworkStatus,
  type PreparedConnection,
} from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as Persistence from "../platform/persistence.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type { RpcSession } from "../rpc/session.ts";
import * as EnvironmentThreads from "./environmentThreads.ts";
import { createEnvironmentThreadDetailAtoms } from "./threadDetail.ts";
import { v2Projection, v2ThreadId } from "./orchestrationV2TestFixtures.ts";
import * as ThreadHistoryController from "./threadHistoryController.ts";
import { createEnvironmentThreadStateAtoms, type EnvironmentThreadState } from "./threads.ts";
import * as ThreadSnapshotLoader from "./threadSnapshotHttp.ts";

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});
const THREAD_ID = v2ThreadId;
const THREAD: OrchestrationV2ThreadProjection = {
  ...v2Projection,
  thread: { ...v2Projection.thread, title: "Cached thread" },
};
const SNAPSHOT: OrchestrationV2ThreadDetailSnapshot = { snapshotSequence: 7, projection: THREAD };

const makeHarness = Effect.fn("TestThreadAtoms.makeHarness")(function* (options?: {
  readonly snapshot?: OrchestrationV2ThreadDetailSnapshot;
  readonly socketSnapshot?: false;
  readonly gateByEntries?: true;
}) {
  const subscriptions = yield* Queue.unbounded<{
    readonly afterSequence: number | undefined;
    readonly events: Queue.Queue<OrchestrationV2ThreadStreamItem>;
    readonly closed: Deferred.Deferred<void>;
  }>();
  const olderLoads = yield* Queue.unbounded<{
    readonly cursor: string | null;
    readonly response: Deferred.Deferred<OrchestrationV2ThreadHistoryPage>;
    readonly closed: Deferred.Deferred<void>;
  }>();
  const snapshot = options?.snapshot ?? SNAPSHOT;
  let httpLoads = 0;
  let diskLoads = 0;
  let opened = 0;
  let active = 0;
  const client = {
    [ORCHESTRATION_V2_WS_METHODS.subscribeThread]: (input: { readonly afterSequence?: number }) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const events = yield* Queue.unbounded<OrchestrationV2ThreadStreamItem>();
          const closed = yield* Deferred.make<void>();
          yield* Effect.acquireRelease(
            Effect.sync(() => {
              opened += 1;
              active += 1;
            }),
            () =>
              Effect.sync(() => {
                active -= 1;
              }).pipe(Effect.andThen(Deferred.succeed(closed, undefined))),
          );
          yield* Queue.offer(subscriptions, { afterSequence: input.afterSequence, events, closed });
          // Like a paging server, a fresh subscribe opens with the bounded snapshot.
          if (input.afterSequence === undefined && options?.socketSnapshot !== false) {
            yield* Queue.offer(events, { kind: "snapshot", ...snapshot });
          }
          return Stream.fromQueue(events);
        }),
      ),
  } as unknown as WsRpcProtocolClient;
  const session: RpcSession = {
    client,
    initialConfig: Effect.succeed({
      threadResumeCompletionMarker: true,
      threadSnapshotPagination: true,
    } as never),
    subscribeServerConfig: (input = {}) => client.subscribeServerConfig(input),
    ready: Effect.void,
    socketOpened: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    awaitingReply: Effect.succeed(false),
    closed: Effect.never,
  };
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: TARGET,
    state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
    session: yield* SubscriptionRef.make(Option.some(session)),
    prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(
      Option.some({
        environmentId: TARGET.environmentId,
        label: TARGET.label,
        httpBaseUrl: TARGET.httpBaseUrl,
        socketUrl: TARGET.wsBaseUrl,
        httpAuthorization: null,
        target: TARGET,
      }),
    ),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  });
  const entries = yield* SubscriptionRef.make<ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>>(
    new Map(),
  );
  const environmentRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
    entries,
    networkStatus: yield* SubscriptionRef.make<NetworkStatus>("online"),
    dismissedEnvironmentIds: yield* SubscriptionRef.make<ReadonlySet<EnvironmentId>>(new Set()),
    start: Effect.void,
    register: () => Effect.die("Unexpected environment registration"),
    dropUnlisted: () => Effect.void,
    unlisted: Effect.succeed([]),
    relayGeneration: Effect.succeed(0),
    assertKnownAddress: () => Effect.die("Unexpected address check"),
    reconcilePlatform: () => Effect.die("Unexpected environment reconciliation"),
    remove: () => Effect.die("Unexpected environment removal"),
    removeRoute: () => Effect.die("Unexpected route removal"),
    reorderRoutes: () => Effect.die("Unexpected route reorder"),
    followServerLabel: () => Effect.succeedNone,
    removeRelayEnvironments: () => Effect.die("Unexpected environment removal"),
    retryNow: () => Effect.void,
    setEnabled: () => Effect.die("Unexpected environment toggle"),
    setPinned: () => Effect.die("Unexpected environment pin"),
    setCompatibility: () => Effect.die("Unexpected compatibility update"),
    state: () => SubscriptionRef.get(supervisor.state),
    stateChanges: () => SubscriptionRef.changes(supervisor.state),
    run: (_environmentId, effect) =>
      Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    runStream: (_environmentId, stream) =>
      Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    followStream: (envId, stream, streamOptions) =>
      options?.gateByEntries
        ? SubscriptionRef.changes(entries).pipe(
            Stream.map((map) => map.has(envId)),
            Stream.changes,
            Stream.switchMap((present) =>
              present
                ? Stream.provideService(
                    stream,
                    EnvironmentSupervisor.EnvironmentSupervisor,
                    supervisor,
                  )
                : (streamOptions?.onRemoved ?? Stream.empty),
            ),
          )
        : Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
  });
  const historyController = yield* Effect.service(
    ThreadHistoryController.ThreadHistoryController,
  ).pipe(Effect.provide(ThreadHistoryController.layer));
  const historyHttpClient = HttpClient.make((request, url) =>
    Effect.gen(function* () {
      const response = yield* Deferred.make<OrchestrationV2ThreadHistoryPage>();
      const closed = yield* Deferred.make<void>();
      yield* Effect.addFinalizer(() => Deferred.succeed(closed, undefined));
      yield* Queue.offer(olderLoads, { cursor: url.searchParams.get("cursor"), response, closed });
      const page = yield* Deferred.await(response);
      return HttpClientResponse.fromWeb(request, Response.json(page));
    }).pipe(Effect.scoped),
  );
  const baseLayer = Layer.mergeAll(
    Layer.succeed(ThreadHistoryController.ThreadHistoryController, historyController),
    Layer.succeed(HttpClient.HttpClient, historyHttpClient),
    Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
    Layer.succeed(
      Persistence.EnvironmentCacheStore,
      Persistence.EnvironmentCacheStore.of({
        loadShell: () => Effect.succeedNone,
        saveShell: () => Effect.void,
        loadThread: () =>
          Effect.sync(() => {
            diskLoads += 1;
            return Option.none();
          }),
        saveThread: () => Effect.void,
        saveThreadIfNewer: () => Effect.succeed(true),
        removeThread: () => Effect.void,
        loadServerConfig: () => Effect.succeedNone,
        saveServerConfig: () => Effect.void,
        loadVcsRefs: () => Effect.succeedNone,
        saveVcsRefs: () => Effect.void,
        removeVcsRefs: () => Effect.void,
        clearVcsRefs: () => Effect.void,
        clear: () => Effect.void,
      }),
    ),
    Layer.succeed(
      ThreadSnapshotLoader.ThreadSnapshotLoader,
      ThreadSnapshotLoader.ThreadSnapshotLoader.of({
        load: () =>
          Effect.sync(() => {
            httpLoads += 1;
            return {
              _tag: "present" as const,
              snapshot,
              ...(snapshot.historyCursor === undefined
                ? {}
                : {
                    history: {
                      historyCursor: snapshot.historyCursor,
                      hasMoreHistory: snapshot.hasMoreHistory ?? false,
                      latestLocalTurnOrdinal: snapshot.latestLocalTurnOrdinal ?? null,
                    },
                  }),
            };
          }),
      }),
    ),
  );
  const runtime = Atom.runtime(Layer.provideMerge(EnvironmentThreads.layer, baseLayer));
  const raw = createEnvironmentThreadStateAtoms(runtime);
  const details = createEnvironmentThreadDetailAtoms(raw.stateAtom);
  const ref = { environmentId: TARGET.environmentId, threadId: THREAD_ID };
  const stateAtom = details.stateAtom(ref);
  const makeRegistry = Effect.acquireRelease(
    Effect.sync(() => AtomRegistry.make({ defaultIdleTTL: 60_000, timeoutResolution: 1 })),
    (registry) => Effect.sync(() => registry.dispose()),
  );
  const registry = yield* makeRegistry;

  return {
    registry,
    makeRegistry,
    rawAtoms: raw,
    stateAtom,
    details,
    ref,
    subscriptions,
    olderLoads,
    replaceSession: SubscriptionRef.set(supervisor.session, Option.some({ ...session })),
    entries: environmentRegistry.entries,
    loadEarlier: () => historyController.loadEarlier(TARGET.environmentId, THREAD_ID),
    counts: () => ({ httpLoads, diskLoads, opened, active }),
  };
});

function observeState(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<EnvironmentThreadState>,
  predicate: (state: EnvironmentThreadState) => boolean,
) {
  return AtomRegistry.toStream(registry, atom).pipe(
    Stream.filter(predicate),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );
}

function currentThread(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<EnvironmentThreadState>,
) {
  return Option.getOrThrow(registry.get(atom).data);
}

describe("createEnvironmentThreadStateAtoms", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.effect("drops an open thread's detail once its environment is removed", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ gateByEntries: true });
      yield* SubscriptionRef.set(
        h.entries,
        new Map([[TARGET.environmentId, {} as ConnectionCatalogEntry]]),
      );
      const unmount = h.registry.mount(h.stateAtom);
      const first = yield* Queue.take(h.subscriptions);
      yield* Queue.offer(first.events, { kind: "synchronized" });
      yield* observeState(h.registry, h.stateAtom, (state) => state.status === "live");

      yield* SubscriptionRef.set(h.entries, new Map());

      yield* observeState(h.registry, h.stateAtom, (state) => Option.isNone(state.data));
      unmount();
      yield* Deferred.await(first.closed);

      // Remounting after removal must not resurrect the removed environment's cached snapshot.
      const remount = h.registry.mount(h.stateAtom);
      const afterRemount = h.registry.get(h.stateAtom);
      expect(afterRemount.status).toBe("empty");
      expect(Option.isNone(afterRemount.data)).toBe(true);
      expect(h.counts().active).toBe(0);
      remount();
    }),
  );

  it.effect(
    "clears a retained resume snapshot when its environment is removed while unmounted",
    () =>
      Effect.gen(function* () {
        const h = yield* makeHarness({ gateByEntries: true });
        yield* SubscriptionRef.set(
          h.entries,
          new Map([[TARGET.environmentId, {} as ConnectionCatalogEntry]]),
        );
        const unmount = h.registry.mount(h.stateAtom);
        const first = yield* Queue.take(h.subscriptions);
        yield* Queue.offer(first.events, { kind: "synchronized" });
        yield* observeState(h.registry, h.stateAtom, (state) => state.status === "live");
        unmount();
        yield* Deferred.await(first.closed);

        yield* SubscriptionRef.set(h.entries, new Map());

        const remount = h.registry.mount(h.stateAtom);
        const afterRemount = yield* observeState(
          h.registry,
          h.stateAtom,
          (state) => state.status === "empty" && Option.isNone(state.data),
        );
        expect(afterRemount.status).toBe("empty");
        expect(Option.isNone(afterRemount.data)).toBe(true);
        expect(h.counts().active).toBe(0);
        remount();
      }),
  );

  it.effect("reloads a re-imported thread deleted while its view stays open", () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({
        socketSnapshot: false,
        snapshot: { ...SNAPSHOT, snapshotSequence: 9 },
      });
      const unmount = h.registry.mount(h.stateAtom);
      const first = yield* Queue.take(h.subscriptions);
      yield* Queue.offer(first.events, { kind: "snapshot", ...SNAPSHOT });
      yield* Queue.offer(first.events, { kind: "synchronized" });
      yield* observeState(h.registry, h.stateAtom, (state) => state.status === "live");
      yield* Queue.offer(first.events, {
        kind: "event",
        sequence: 8,
        event: {
          id: EventId.make("delete-open-thread"),
          type: "thread.deleted",
          threadId: THREAD_ID,
          occurredAt: THREAD.thread.updatedAt,
          payload: { ...THREAD.thread, deletedAt: THREAD.thread.updatedAt },
        },
      });
      yield* observeState(h.registry, h.stateAtom, (state) => state.status === "deleted");

      yield* h.replaceSession;
      const next = yield* Queue.take(h.subscriptions);
      expect(h.counts().httpLoads).toBe(1);
      yield* Queue.offer(next.events, { kind: "synchronized" });
      yield* observeState(h.registry, h.stateAtom, (state) => state.status === "live");
      expect(currentThread(h.registry, h.stateAtom)).toEqual(THREAD);
      unmount();
    }),
  );
});
