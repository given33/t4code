import { expect, it } from "@effect/vitest";
import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProjectTodoUnavailableError } from "@t3tools/contracts/t4/projectTodo";
import type { T4ActiveWaitEvent } from "@t3tools/contracts/t4/activeWait";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as Registry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import {
  adapter,
  createThread,
  makeController,
  makeDriversLayer,
  makeExternalWatchLayer,
  makeRun,
  sendMessage,
  wakeMessages,
  sqlClient,
  type FakeWorkflowRunsController,
} from "../externalWatches/ExternalWatch.testkit.ts";
import * as ExternalWatchReactor from "../externalWatches/ExternalWatchReactor.ts";
import * as ExternalWatchService from "../externalWatches/ExternalWatchService.ts";
import * as T4Sqlite from "../persistence/T4Sqlite.ts";
import * as T4Services from "../T4Services.ts";
import * as ActiveWaitBus from "./ActiveWaitBus.ts";
import * as ActiveWaitService from "./ActiveWaitService.ts";
import { makeMcpTestBaseLayer } from "../../../testkit/McpToolkitSupport.ts";

const makeControlledDatabase = () => {
  const control = { failNext: 0, beforeRead: Effect.void as Effect.Effect<void> };
  const database = Layer.effect(
    T4Sqlite.T4Sqlite,
    Effect.gen(function* () {
      const inner = yield* T4Sqlite.T4Sqlite;
      return T4Sqlite.T4Sqlite.of({
        getClient: Effect.suspend(() => {
          const hook = control.beforeRead;
          control.beforeRead = Effect.void;
          if (control.failNext > 0) {
            control.failNext -= 1;
            return Effect.fail(new ProjectTodoUnavailableError({ detail: "test outage" }));
          }
          return Effect.andThen(hook, inner.getClient);
        }),
      });
    }),
  ).pipe(Layer.provide(T4Sqlite.layerMemory));
  return { control, database };
};

const makeLayer = (options?: {
  readonly controller?: FakeWorkflowRunsController;
  readonly database?: Layer.Layer<T4Sqlite.T4Sqlite>;
}) => ActiveWaitService.layer.pipe(Layer.provideMerge(makeExternalWatchLayer(options)));

const recordNotifications = Effect.gen(function* () {
  const bus = yield* ActiveWaitBus.ActiveWaitBus;
  const subscription = yield* bus.subscribe;
  return Effect.flatMap(PubSub.remaining(subscription), (count) =>
    count === 0 ? Effect.succeed<ReadonlyArray<ThreadId>>([]) : PubSub.takeAll(subscription),
  );
});

const openStream = Effect.gen(function* () {
  const service = yield* ActiveWaitService.ActiveWaitService;
  const events = yield* Queue.unbounded<T4ActiveWaitEvent>();
  yield* service.subscribe().pipe(
    Stream.runForEach((event) => Queue.offer(events, event)),
    Effect.forkScoped,
  );
  const snapshot = yield* Queue.take(events);
  return { snapshot, next: Queue.take(events) };
});

const setCursorRunUrl = Effect.fn("ActiveWaitTest.setCursorRunUrl")(function* (
  watchId: string,
  runUrl: string,
) {
  const sql = yield* sqlClient;
  const [row] = yield* sql<{ cursor_json: string }>`
    SELECT cursor_json FROM t4_external_watches WHERE id=${watchId}`;
  const cursor = { ...JSON.parse(row!.cursor_json), runUrl };
  yield* sql`UPDATE t4_external_watches SET cursor_json=${JSON.stringify(cursor)} WHERE id=${watchId}`;
});

it.effect("snapshots CI waits with sanitized run URLs", () => {
  const controller = makeController({
    readRunImpl: (input) =>
      Effect.succeed({
        kind: "ok",
        etag: '"e1"',
        run: makeRun({
          id: input.runId,
          htmlUrl: `https://${input.host ?? "github.com"}/acme/app/actions/runs/${input.runId}`,
        }),
      }),
  });
  return Effect.gen(function* () {
    const service = yield* ActiveWaitService.ActiveWaitService;
    const watches = yield* ExternalWatchService.ExternalWatchService;
    const sql = yield* sqlClient;
    const caller = yield* createThread("caller");
    const other = yield* createThread("other");
    expect(yield* service.hasActiveWait(caller.id)).toBe(false);
    const ci = yield* watches.watchCi(caller, { repository: "acme/app", runId: 3001 });
    expect(yield* service.hasActiveWait(caller.id)).toBe(true);
    const unreadable = yield* watches.watchCi(caller, {
      repository: "acme/app",
      runId: 3002,
    });
    yield* sql`UPDATE t4_external_watches SET spec_json='{' WHERE id=${unreadable.watchId!}`;
    yield* watches.watchCi(other, { repository: "acme/app", runId: 3003 });

    const waits = yield* service.listActive(caller.id);
    expect(waits).toHaveLength(1);
    expect(waits[0]).toMatchObject({
      kind: "ci_run",
      repository: "acme/app",
      runId: 3001,
      runUrl: "https://github.com/acme/app/actions/runs/3001",
      workflowName: "Release",
      status: "in_progress",
    });
    expect(yield* service.listActive()).toHaveLength(2);

    const ciRunUrl = () =>
      service.listActive(caller.id).pipe(
        Effect.map((all) => all.find((w) => w.id === ci.watchId)),
        Effect.map((wait) => wait?.runUrl),
      );
    yield* setCursorRunUrl(ci.watchId!, "http://github.com/acme/app/actions/runs/3001");
    expect(yield* ciRunUrl()).toBeNull();
    yield* setCursorRunUrl(ci.watchId!, "https://evil.example/acme/app/actions/runs/3001");
    expect(yield* ciRunUrl()).toBeNull();
    yield* setCursorRunUrl(ci.watchId!, "javascript:alert(1)");
    expect(yield* ciRunUrl()).toBeNull();
  }).pipe(Effect.provide(makeLayer({ controller })));
});

it.effect("notifies on CI status changes but not on 304 or unchanged 200 polls", () => {
  const controller = makeController({
    readRunImpl: (input) =>
      Effect.succeed({
        kind: "ok",
        etag: '"e1"',
        run: makeRun({ id: input.runId, status: "queued" }),
      }),
  });
  return Effect.gen(function* () {
    const drain = yield* recordNotifications;
    const watches = yield* ExternalWatchService.ExternalWatchService;
    const reactor = yield* ExternalWatchReactor.ExternalWatchReactor;
    const service = yield* ActiveWaitService.ActiveWaitService;
    const caller = yield* createThread("caller");
    const watch = yield* watches.watchCi(caller, { repository: "acme/app", runId: 3001 });
    expect(yield* drain).toEqual([caller.id]);

    yield* watches.watchCi(caller, { repository: "acme/app", runId: 3001 });
    expect(yield* drain).toEqual([]);

    yield* reactor.reconcileWatch(watch.watchId!);
    expect(yield* drain).toEqual([]);

    controller.readRunImpl = () => Effect.succeed({ kind: "not_modified", etag: '"e1"' });
    yield* reactor.reconcileWatch(watch.watchId!);
    expect(yield* drain).toEqual([]);

    controller.readRunImpl = (input) =>
      Effect.succeed({ kind: "ok", etag: '"e2"', run: makeRun({ id: input.runId }) });
    yield* reactor.reconcileWatch(watch.watchId!);
    expect(yield* drain).toEqual([caller.id]);
    expect(yield* service.listActive(caller.id)).toMatchObject([{ status: "in_progress" }]);

    controller.readRunImpl = (input) =>
      Effect.succeed({
        kind: "ok",
        etag: '"e2w"',
        run: makeRun({ id: input.runId, status: "waiting" }),
      });
    yield* reactor.reconcileWatch(watch.watchId!);
    expect(yield* drain).toEqual([caller.id]);
    expect(yield* service.listActive(caller.id)).toMatchObject([{ status: "waiting" }]);

    controller.listRunsImpl = () => Effect.succeed([]);
    const discovery = yield* watches.watchCi(caller, {
      repository: "acme/app",
      workflow: "release.yml",
    });
    expect(yield* drain).toEqual([caller.id]);
    expect(yield* service.listActive(caller.id)).toHaveLength(2);

    controller.listRunsImpl = () =>
      Effect.succeed([
        makeRun({
          id: 3001,
          status: "waiting",
          createdAt: "2026-12-01T10:00:00.000Z",
        }),
      ]);
    yield* reactor.reconcileWatch(discovery.watchId!);
    expect(yield* drain).toEqual([caller.id]);
    expect(yield* service.listActive(caller.id)).toHaveLength(1);

    controller.readRunImpl = (input) =>
      Effect.succeed({
        kind: "ok",
        etag: '"e3"',
        run: makeRun({ id: input.runId, status: "completed", conclusion: "success" }),
      });
    yield* reactor.reconcileWatch(watch.watchId!);
    expect(yield* drain).toContain(caller.id);
    expect(yield* service.listActive(caller.id)).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(makeLayer({ controller })));
});

it.effect("notifies when Stop or archive cancels a subscriber's watches", () =>
  Effect.gen(function* () {
    const drain = yield* recordNotifications;
    const watchReactor = yield* ExternalWatchReactor.ExternalWatchReactor;
    const service = yield* ActiveWaitService.ActiveWaitService;
    yield* watchReactor.start();
    const watches = yield* ExternalWatchService.ExternalWatchService;
    const orch = yield* Orchestrator.OrchestratorV2;
    const stopped = yield* createThread("stopped");
    const archived = yield* createThread("archived");
    yield* watches.watchCi(stopped, { repository: "acme/app", runId: 801 });
    yield* watches.watchCi(archived, { repository: "acme/app", runId: 802 });
    expect(yield* service.listActive(stopped.id)).toHaveLength(1);
    expect(yield* service.listActive(archived.id)).toHaveLength(1);
    yield* drain;

    yield* orch.dispatch({
      type: "thread.stop",
      commandId: CommandId.make("stop-subscriber"),
      threadId: stopped.id,
      reason: "user_stop",
    });
    yield* Effect.yieldNow;
    yield* watchReactor.lock.withLock(stopped.id, Effect.void);
    expect((yield* drain).filter((id) => id === stopped.id).length).toBeGreaterThanOrEqual(1);
    expect(yield* service.listActive(stopped.id)).toEqual([]);

    yield* orch.dispatch({
      type: "thread.archive",
      commandId: CommandId.make("archive-subscriber"),
      threadId: archived.id,
    });
    yield* Effect.yieldNow;
    yield* watchReactor.lock.withLock(archived.id, Effect.void);
    expect((yield* drain).filter((id) => id === archived.id).length).toBeGreaterThanOrEqual(1);
    expect(yield* service.listActive(archived.id)).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(makeLayer())),
);

it.effect.each(["stop", "held interrupt"] as const)(
  "%s retires subscriber CI waits without cancelling another thread's watch",
  (action) =>
    Effect.gen(function* () {
      const ci = yield* ExternalWatchReactor.ExternalWatchReactor;
      const watches = yield* ExternalWatchService.ExternalWatchService;
      const service = yield* ActiveWaitService.ActiveWaitService;
      const orch = yield* Orchestrator.OrchestratorV2;
      yield* ci.start();
      const caller = yield* createThread("subscriber");
      const other = yield* createThread("other");
      const run = yield* sendMessage(caller.id, "start", "web");
      const spec = { repository: "acme/app", runId: 901 };
      const mine = yield* watches.watchCi(caller, spec);
      const theirs = yield* watches.watchCi(other, spec);
      const { snapshot, next } = yield* openStream;
      expect(snapshot.type === "snapshot" && snapshot.waits.length).toBe(2);

      const command = { commandId: CommandId.make("stop-waiting"), threadId: caller.id };
      yield* orch.dispatch(
        action === "stop"
          ? { ...command, type: "thread.stop", reason: "user_stop" }
          : { ...command, type: "run.interrupt", runId: run.id, holdQueue: true },
      );
      let event = yield* next;
      while (event.type === "thread_updated" && event.waits.length > 0) event = yield* next;
      expect(event).toEqual({ type: "thread_updated", subscriberThreadId: caller.id, waits: [] });
      yield* ci.reconcileWatch(mine.watchId!);
      expect(yield* service.listActive()).toMatchObject([{ id: theirs.watchId }]);
      expect(yield* wakeMessages(caller.id)).toEqual([]);
      expect(yield* service.unwatch({ subscriberThreadId: other.id, all: true })).toEqual({
        cancelled: 1,
      });
      expect(yield* next).toEqual({
        type: "thread_updated",
        subscriberThreadId: other.id,
        waits: [],
      });
      expect(yield* service.listActive()).toEqual([]);
      expect(yield* wakeMessages(other.id)).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(makeLayer())),
);

it.effect("subscribes before the snapshot read so concurrent mutations are never missed", () => {
  const { control, database } = makeControlledDatabase();
  return Effect.gen(function* () {
    const bus = yield* ActiveWaitBus.ActiveWaitBus;
    const raced = ThreadId.make("raced");
    control.beforeRead = bus.notify(raced);
    const { snapshot, next } = yield* openStream;
    expect(snapshot).toEqual({ type: "snapshot", waits: [] });
    expect(yield* next).toEqual({ type: "thread_updated", subscriberThreadId: raced, waits: [] });
  }).pipe(Effect.scoped, Effect.provide(makeLayer({ database })));
});

it.effect("dedupes notifications within a chunk and isolates per-thread read failures", () => {
  const { control, database } = makeControlledDatabase();
  return Effect.gen(function* () {
    const bus = yield* ActiveWaitBus.ActiveWaitBus;
    const { next } = yield* openStream;
    const [a, b, c] = ["a", "b", "c"].map((id) => ThreadId.make(id));

    const trigger = ThreadId.make("trigger");
    control.beforeRead = Effect.forEach([a!, a!, b!, a!], bus.notify, { discard: true });
    yield* bus.notify(trigger);
    const seen: Array<ThreadId> = [];
    for (let i = 0; i < 3; i++) {
      const event = yield* next;
      if (event.type === "thread_updated") seen.push(event.subscriberThreadId);
    }
    yield* bus.notify(c!);
    const last = yield* next;
    if (last.type === "thread_updated") seen.push(last.subscriberThreadId);
    expect(seen).toEqual([trigger, a, b, c]);

    control.failNext = 1;
    yield* bus.notify(a!);
    yield* bus.notify(b!);
    expect(yield* next).toMatchObject({ type: "thread_updated", subscriberThreadId: b });

    yield* bus.notify(a!);
    expect(yield* next).toMatchObject({ type: "thread_updated", subscriberThreadId: a });
  }).pipe(Effect.scoped, Effect.provide(makeLayer({ database })));
});

it.effect("unwatches a single CI watch or all CI watches at once", () =>
  Effect.gen(function* () {
    const service = yield* ActiveWaitService.ActiveWaitService;
    const watches = yield* ExternalWatchService.ExternalWatchService;
    const caller = yield* createThread("caller");
    const other = yield* createThread("other");
    const ci1 = yield* watches.watchCi(caller, { repository: "acme/app", runId: 901 });
    yield* watches.watchCi(caller, { repository: "acme/app", runId: 902 });
    yield* watches.watchCi(other, { repository: "acme/app", runId: 903 });
    const subscriberThreadId = caller.id;

    for (const input of [
      { subscriberThreadId },
      { subscriberThreadId, all: true, kind: "ci_run" as const, watchId: ci1.watchId! },
    ]) {
      const error = yield* service.unwatch(input).pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "T4ActiveWaitError", code: "invalid_request" });
    }

    const { snapshot, next } = yield* openStream;
    expect(snapshot).toMatchObject({ type: "snapshot" });
    expect(snapshot.type === "snapshot" ? snapshot.waits : []).toHaveLength(3);

    expect(
      yield* service.unwatch({ subscriberThreadId, kind: "ci_run", watchId: ci1.watchId! }),
    ).toEqual({ cancelled: 1 });
    const afterCi = yield* next;
    expect(afterCi).toMatchObject({ type: "thread_updated", subscriberThreadId });
    expect(afterCi.type === "thread_updated" ? afterCi.waits : []).toHaveLength(1);

    expect(yield* service.unwatch({ subscriberThreadId, all: true })).toEqual({ cancelled: 1 });
    const afterAll = yield* next;
    expect(afterAll).toEqual({
      type: "thread_updated",
      subscriberThreadId,
      waits: [],
    });
    expect(yield* service.listActive(subscriberThreadId)).toEqual([]);
    expect(yield* service.listActive(other.id)).toHaveLength(1);
  }).pipe(Effect.scoped, Effect.provide(makeLayer())),
);

it.effect("server T4 services share one bus between producers and the active-waits stream", () => {
  const core = makeMcpTestBaseLayer({
    name: "active-waits-wiring",
    prefix: "t4-active-waits-wiring-",
    adapterRegistry: Registry.layerFromAdapters([
      adapter as ProviderAdapter.ProviderAdapter["Service"],
    ]),
  });
  const layer = T4Services.makeLayer(T4Sqlite.layerMemory).pipe(
    Layer.provideMerge(makeDriversLayer(makeController())),
    Layer.provideMerge(core),
  );
  return Effect.gen(function* () {
    const { next } = yield* openStream;
    const caller = yield* createThread("caller");
    const watches = yield* ExternalWatchService.ExternalWatchService;
    yield* watches.watchCi(caller, { repository: "acme/app", runId: 777 });
    const event = yield* next;
    expect(event).toMatchObject({
      type: "thread_updated",
      subscriberThreadId: caller.id,
      waits: [{ kind: "ci_run", runId: 777 }],
    });
  }).pipe(Effect.scoped, Effect.provide(layer));
});

it.effect(
  "treats a subscriber thread with a pending terminal wake outbox row as having an active wait",
  () => {
    const controller = makeController();
    return Effect.gen(function* () {
      const service = yield* ActiveWaitService.ActiveWaitService;
      const watches = yield* ExternalWatchService.ExternalWatchService;
      const watchReactor = yield* ExternalWatchReactor.ExternalWatchReactor;
      const db = yield* T4Sqlite.T4Sqlite;
      const sql = yield* db.getClient;

      const ciSub = yield* createThread("ci-sub");
      const watch = yield* watches.watchCi(ciSub, { repository: "acme/app", runId: 4001 });
      expect(yield* service.hasActiveWait(ciSub.id)).toBe(true);
      controller.readRunImpl = (input) =>
        Effect.succeed({
          kind: "ok",
          etag: '"e-done"',
          run: makeRun({ id: input.runId, status: "completed", conclusion: "success" }),
        });
      yield* watchReactor.reconcileWatch(watch.watchId!);
      expect(yield* service.listActive(ciSub.id)).toEqual([]);
      yield* sql`UPDATE t4_external_watch_wakes SET delivery_status='pending' WHERE watch_id=${watch.watchId!}`;
      expect(yield* service.hasActiveWait(ciSub.id)).toBe(true);
      yield* sql`UPDATE t4_external_watch_wakes SET delivery_status='committed' WHERE watch_id=${watch.watchId!}`;
      expect(yield* service.hasActiveWait(ciSub.id)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(makeLayer({ controller })));
  },
);
