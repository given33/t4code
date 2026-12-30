import { NonNegativeInt, PositiveInt, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type T4ActiveWait,
  T4ActiveWaitError,
  type T4ActiveWaitEvent,
  type T4ActiveWaitUnwatchInput,
} from "@t3tools/contracts/t4/activeWait";
import { T4ExternalWatchId } from "@t3tools/contracts/t4/externalWatch";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import {
  decodeCursor,
  decodeSpec,
  type ExternalWatchRow,
  parseWorkflowRunUrl,
} from "../externalWatches/ExternalWatchStore.ts";
import * as ExternalWatchService from "../externalWatches/ExternalWatchService.ts";
import * as T4Sqlite from "../persistence/T4Sqlite.ts";
import * as ActiveWaitBus from "./ActiveWaitBus.ts";

type ExternalWatchWaitRow = Pick<
  ExternalWatchRow,
  | "id"
  | "subscriber_thread_id"
  | "spec_json"
  | "cursor_json"
  | "resume_hint"
  | "created_at"
  | "updated_at"
>;

const storageError = (cause: unknown) =>
  Effect.logWarning("Active waits storage read failed", cause).pipe(
    Effect.andThen(
      Effect.fail(
        new T4ActiveWaitError({
          code: "orchestration_error",
          message: "Active waits storage is unavailable.",
        }),
      ),
    ),
  );

const toWireError = (error: {
  readonly code: T4ActiveWaitError["code"];
  readonly message: string;
}) => new T4ActiveWaitError({ code: error.code, message: error.message });

const compareActiveWaits = (a: T4ActiveWait, b: T4ActiveWait) => {
  const attention = Number(b.status === "waiting") - Number(a.status === "waiting");
  if (attention !== 0) return attention;
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? 1 : -1;
};

const make = Effect.gen(function* () {
  const db = yield* T4Sqlite.T4Sqlite;
  const bus = yield* ActiveWaitBus.ActiveWaitBus;
  const externalWatches = yield* ExternalWatchService.ExternalWatchService;

  const toCiWait = Effect.fn("ActiveWaitService.toCiWait")(function* (row: ExternalWatchWaitRow) {
    const decoded = yield* Effect.all([
      decodeSpec(row.spec_json),
      decodeCursor(row.cursor_json),
    ]).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Skipping unreadable active external watch", {
          watchId: row.id,
          cause,
        }).pipe(Effect.as(null)),
      ),
    );
    if (decoded === null) return null;
    const [spec, cursor] = decoded;
    const rawUrl = cursor.runUrl ?? null;
    const parsedUrl = rawUrl === null ? null : parseWorkflowRunUrl(rawUrl);
    const runUrl =
      parsedUrl !== null && parsedUrl.host === spec.host.trim().toLowerCase() ? rawUrl : null;
    const runId = cursor.runId ?? spec.runId ?? null;
    const wait: T4ActiveWait = {
      kind: "ci_run",
      id: T4ExternalWatchId.make(row.id),
      subscriberThreadId: row.subscriber_thread_id,
      repository: spec.repository,
      runId:
        runId !== null && Number.isSafeInteger(runId) && runId > 0 ? PositiveInt.make(runId) : null,
      runUrl,
      workflowName: cursor.workflowName ?? spec.workflow ?? null,
      status: cursor.lastStatus ?? (runId === null ? "discovering" : "queued"),
      resumeHint: row.resume_hint,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
    return wait;
  });

  const listActive = Effect.fn("ActiveWaitService.listActive")(function* (
    subscriberThreadId?: ThreadId,
  ) {
    const sql = yield* db.getClient.pipe(Effect.catch(storageError));
    const watchRows = yield* (
      subscriberThreadId === undefined
        ? sql<ExternalWatchWaitRow>`SELECT id, subscriber_thread_id, spec_json, cursor_json, resume_hint,
            created_at, updated_at FROM t4_external_watches WHERE state='active'`
        : sql<ExternalWatchWaitRow>`SELECT id, subscriber_thread_id, spec_json, cursor_json, resume_hint,
            created_at, updated_at FROM t4_external_watches
            WHERE subscriber_thread_id=${subscriberThreadId} AND state='active'`
    ).pipe(Effect.catch(storageError));

    const waits: T4ActiveWait[] = [];
    for (const row of watchRows) {
      const wait = yield* toCiWait(row);
      if (wait !== null) waits.push(wait);
    }
    return waits.toSorted(compareActiveWaits);
  });

  const subscribe = (): Stream.Stream<T4ActiveWaitEvent, T4ActiveWaitError> =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading the snapshot so live updates cannot slip through the gap.
        const subscription = yield* bus.subscribe;
        const waits = yield* listActive();
        const live = Stream.fromSubscription(subscription).pipe(
          Stream.chunks,
          Stream.mapEffect(
            Effect.fn("ActiveWaitService.readNotifiedThreads")(function* (chunk) {
              const events: T4ActiveWaitEvent[] = [];
              for (const subscriberThreadId of new Set(chunk)) {
                const threadWaits = yield* listActive(subscriberThreadId).pipe(
                  Effect.catch((error) =>
                    Effect.logWarning("Skipping active waits update", {
                      subscriberThreadId,
                      error,
                    }).pipe(Effect.as(null)),
                  ),
                );
                if (threadWaits !== null) {
                  events.push({ type: "thread_updated", subscriberThreadId, waits: threadWaits });
                }
              }
              return events;
            }),
          ),
          Stream.flattenIterable,
        );
        const snapshot: T4ActiveWaitEvent = { type: "snapshot", waits };
        return Stream.concat(Stream.succeed(snapshot), live);
      }),
    );

  const unwatch = Effect.fn("ActiveWaitService.unwatch")(function* (
    input: T4ActiveWaitUnwatchInput,
  ) {
    const { kind, watchId, subscriberThreadId: subscriber } = input;
    const single = kind !== undefined && watchId !== undefined;
    if ((input.all === true) === single) {
      return yield* new T4ActiveWaitError({
        code: "invalid_request",
        message: "Specify exactly one kind and watchId, or all: true.",
      });
    }
    if (kind === undefined || watchId === undefined) {
      const watches = yield* externalWatches
        .unwatch(subscriber, { all: true })
        .pipe(Effect.mapError(toWireError));
      return { cancelled: NonNegativeInt.make(watches.cancelled) };
    }
    const result = yield* externalWatches
      .unwatch(subscriber, { watchId: T4ExternalWatchId.make(watchId) })
      .pipe(Effect.mapError(toWireError));
    return { cancelled: NonNegativeInt.make(result.cancelled) };
  });

  const hasActiveWait = Effect.fn("ActiveWaitService.hasActiveWait")(function* (
    threadId: ThreadId,
  ) {
    const sql = yield* db.getClient.pipe(Effect.catch(storageError));
    // Include pending wake outbox rows: a completed wait hands off to a pending wake before the
    // subscriber thread acquires its next activeRunId.
    const rows = yield* sql`SELECT 1 WHERE EXISTS (
      SELECT 1 FROM t4_external_watches WHERE subscriber_thread_id=${threadId} AND state='active'
    ) OR EXISTS (
      SELECT 1 FROM t4_external_watch_wakes WHERE subscriber_thread_id=${threadId} AND delivery_status='pending'
    )`.pipe(Effect.catch(storageError));
    return rows.length > 0;
  });

  return { hasActiveWait, listActive, subscribe, unwatch };
});

export class ActiveWaitService extends Context.Service<
  ActiveWaitService,
  Effect.Success<typeof make>
>()("t3/t4/activeWaits/ActiveWaitService") {}

export const layer = Layer.effect(ActiveWaitService, make);
