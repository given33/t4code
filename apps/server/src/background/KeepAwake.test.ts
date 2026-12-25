import {
  EventId,
  MessageId,
  NodeId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as FfiRs from "ffi-rs";

import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { traceSqlRouting } from "../persistence/testkit/SqliteRouting.ts";
import * as KeepAwake from "./KeepAwake.ts";
import {
  ES_CONTINUOUS,
  ES_CONTINUOUS_SYSTEM_REQUIRED,
  NativeBinding,
  holdWindowsSleepInhibitorNative,
} from "./windowsKeepAwake.ts";

const NOW = "2026-11-27T08:00:00.000Z";

const insertThread = (
  sql: SqlClient.SqlClient,
  input: {
    readonly threadId: string;
    readonly activeProviderThreadId?: string | null;
    readonly archivedAt?: string | null;
    readonly deletedAt?: string | null;
  },
) => sql`
  INSERT INTO orchestration_v2_projection_threads (
    thread_id,
    project_id,
    title,
    default_provider,
    runtime_mode,
    interaction_mode,
    active_provider_thread_id,
    created_at,
    updated_at,
    archived_at,
    deleted_at,
    payload_json
  ) VALUES (
    ${input.threadId},
    'project-1',
    'Test thread',
    'claudeAgent',
    'full-access',
    'default',
    ${input.activeProviderThreadId ?? null},
    ${NOW},
    ${NOW},
    ${input.archivedAt ?? null},
    ${input.deletedAt ?? null},
    ${JSON.stringify({ id: input.threadId })}
  )
`;

const insertRun = (
  sql: SqlClient.SqlClient,
  input: {
    readonly runId: string;
    readonly threadId: string;
    readonly ordinal: number;
    readonly status: string;
  },
) => sql`
  INSERT INTO orchestration_v2_projection_runs (
    run_id,
    thread_id,
    ordinal,
    provider,
    provider_thread_id,
    status,
    requested_at,
    completed_at,
    payload_json
  ) VALUES (
    ${input.runId},
    ${input.threadId},
    ${input.ordinal},
    'claudeAgent',
    NULL,
    ${input.status},
    ${NOW},
    NULL,
    ${JSON.stringify({ id: input.runId, status: input.status })}
  )
`;

const insertSubagent = (
  sql: SqlClient.SqlClient,
  input: {
    readonly subagentId: string;
    readonly threadId: string;
    readonly origin: "provider_native" | "app_owned";
    readonly status: string;
  },
) => sql`
  INSERT INTO orchestration_v2_projection_subagents (
    subagent_id,
    thread_id,
    run_id,
    parent_node_id,
    provider,
    provider_thread_id,
    child_thread_id,
    origin,
    status,
    started_at,
    completed_at,
    updated_at,
    payload_json
  ) VALUES (
    ${input.subagentId},
    ${input.threadId},
    NULL,
    'node-root',
    'claudeAgent',
    NULL,
    NULL,
    ${input.origin},
    ${input.status},
    ${NOW},
    NULL,
    ${NOW},
    ${JSON.stringify({ id: input.subagentId, origin: input.origin, status: input.status })}
  )
`;

const insertProviderThread = (
  sql: SqlClient.SqlClient,
  input: {
    readonly providerThreadId: string;
    readonly threadId: string;
    readonly pendingBackgroundTasks: ReadonlyArray<Record<string, unknown>>;
  },
) => sql`
  INSERT INTO orchestration_v2_projection_provider_threads (
    provider_thread_id,
    thread_id,
    owner_node_id,
    provider,
    provider_session_id,
    status,
    first_run_ordinal,
    last_run_ordinal,
    updated_at,
    payload_json
  ) VALUES (
    ${input.providerThreadId},
    ${input.threadId},
    NULL,
    'claudeAgent',
    NULL,
    'idle',
    1,
    1,
    ${NOW},
    ${JSON.stringify({
      id: input.providerThreadId,
      pendingBackgroundTasks: input.pendingBackgroundTasks,
    })}
  )
`;

describe("KeepAwake.holdWhileWanted", () => {
  it.effect("keeps one hold across a gap shorter than the grace and releases after it", () =>
    Effect.gen(function* () {
      const wanted = yield* Queue.unbounded<boolean>();
      const transitions = yield* Queue.unbounded<"held" | "released">();
      const hold = Effect.acquireRelease(Queue.offer(transitions, "held"), () =>
        Queue.offer(transitions, "released"),
      ).pipe(Effect.andThen(Effect.never), Effect.scoped);
      yield* KeepAwake.holdWhileWanted(Stream.fromQueue(wanted), hold, "60 seconds").pipe(
        Effect.forkScoped,
      );

      yield* Queue.offer(wanted, true);
      expect(yield* Queue.take(transitions)).toBe("held");

      yield* Queue.offer(wanted, false);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(wanted, true);
      yield* TestClock.adjust("120 seconds");
      expect(yield* Queue.size(transitions)).toBe(0);

      yield* Queue.offer(wanted, false);
      yield* TestClock.adjust("120 seconds");
      expect(yield* Queue.take(transitions)).toBe("released");
      expect(yield* Queue.size(transitions)).toBe(0);
    }),
  );
});

describe("KeepAwake.hasActiveWork", () => {
  it.effect("holds for running provider-native subagents after the parent run completes", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* insertThread(sql, { threadId: "thread-1" });
      yield* insertRun(sql, {
        runId: "run-1",
        threadId: "thread-1",
        ordinal: 1,
        status: "completed",
      });
      // App-owned children hold through their own runs, or run on another machine.
      yield* insertSubagent(sql, {
        subagentId: "sub-app",
        threadId: "thread-1",
        origin: "app_owned",
        status: "running",
      });
      expect(yield* KeepAwake.hasActiveWork(sql)).toBe(false);

      yield* insertSubagent(sql, {
        subagentId: "sub-native",
        threadId: "thread-1",
        origin: "provider_native",
        status: "running",
      });
      expect(yield* KeepAwake.hasActiveWork(sql)).toBe(true);

      for (const status of ["waiting", "completed", "interrupted"]) {
        yield* sql`UPDATE orchestration_v2_projection_subagents SET status = ${status} WHERE subagent_id = 'sub-native'`;
        expect(yield* KeepAwake.hasActiveWork(sql)).toBe(false);
      }

      yield* sql`UPDATE orchestration_v2_projection_subagents SET status = 'pending' WHERE subagent_id = 'sub-native'`;
      expect(yield* KeepAwake.hasActiveWork(sql)).toBe(true);

      yield* sql`UPDATE orchestration_v2_projection_threads SET archived_at = ${NOW} WHERE thread_id = 'thread-1'`;
      expect(yield* KeepAwake.hasActiveWork(sql)).toBe(false);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("holds for awaited background tasks on the active provider thread only", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* insertThread(sql, { threadId: "thread-1", activeProviderThreadId: "pt-active" });
      yield* insertProviderThread(sql, {
        providerThreadId: "pt-active",
        threadId: "thread-1",
        pendingBackgroundTasks: [
          { taskId: "srv-1", kind: "command", description: "Start dev server" },
          { taskId: "mon-1", kind: "monitor", description: "Tail logs" },
        ],
      });
      // An unawaited command or monitor is as often a dev server, which must not block sleep.
      expect(yield* KeepAwake.hasActiveWork(sql)).toBe(false);

      const setTasks = (tasks: ReadonlyArray<Record<string, unknown>>) => sql`
        UPDATE orchestration_v2_projection_provider_threads
        SET payload_json = ${JSON.stringify({ id: "pt-active", pendingBackgroundTasks: tasks })}
        WHERE provider_thread_id = 'pt-active'
      `;
      yield* setTasks([{ taskId: "cmd-1", kind: "command", awaited: true }]);
      expect(yield* KeepAwake.hasActiveWork(sql)).toBe(true);

      yield* setTasks([{ taskId: "agent-1", kind: "subagent" }]);
      expect(yield* KeepAwake.hasActiveWork(sql)).toBe(true);

      yield* sql`UPDATE orchestration_v2_projection_threads SET active_provider_thread_id = 'pt-newer' WHERE thread_id = 'thread-1'`;
      expect(yield* KeepAwake.hasActiveWork(sql)).toBe(false);

      yield* sql`UPDATE orchestration_v2_projection_threads SET active_provider_thread_id = 'pt-active', deleted_at = ${NOW} WHERE thread_id = 'thread-1'`;
      expect(yield* KeepAwake.hasActiveWork(sql)).toBe(false);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});

describe("holdWindowsSleepInhibitorNative", () => {
  const binding = (calls: Array<number>, result: (flags: number) => number) =>
    ({
      DataType: FfiRs.DataType,
      load: ({ paramsValue }: { readonly paramsValue: ReadonlyArray<number> }) => {
        calls.push(paramsValue[0]!);
        return result(paramsValue[0]!);
      },
    }) as unknown as typeof FfiRs;

  it.effect(
    "holds until interrupted, then clears it; a rejected hold falls back without clearing",
    () =>
      Effect.gen(function* () {
        const calls: Array<number> = [];
        const acquired = yield* Deferred.make<void>();
        const fiber = yield* holdWindowsSleepInhibitorNative().pipe(
          Effect.provideService(HostProcess.Platform, "win32"),
          Effect.provideService(
            NativeBinding,
            binding(calls, () => {
              Deferred.doneUnsafe(acquired, Effect.void);
              return ES_CONTINUOUS;
            }),
          ),
          Effect.forkScoped,
        );
        yield* Deferred.await(acquired);
        yield* Fiber.interrupt(fiber);
        expect(calls).toEqual([ES_CONTINUOUS_SYSTEM_REQUIRED, ES_CONTINUOUS]);

        const rejected: Array<number> = [];
        const held = yield* holdWindowsSleepInhibitorNative().pipe(
          Effect.provideService(HostProcess.Platform, "win32"),
          Effect.provideService(
            NativeBinding,
            binding(rejected, () => 0),
          ),
        );
        expect(held).toBe(false);
        expect(rejected).toEqual([ES_CONTINUOUS_SYSTEM_REQUIRED]);
      }),
  );
});

it.effect(
  "pull request watches keep the machine awake only while checks run on a live thread",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const at = "2026-09-01T00:00:00.000Z";
      const insertThread = (
        id: string,
        watch: object | undefined,
        options: { source?: string; archived?: boolean; deleted?: boolean } = {},
      ) =>
        sql`
          INSERT INTO orchestration_v2_projection_threads (
            thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
            created_at, updated_at, archived_at, deleted_at, payload_json
          ) VALUES (
            ${id}, 'project-1', ${id}, 'codex', 'full-access', 'default', ${at}, ${at},
            ${options.archived ? at : null}, ${options.deleted ? at : null},
            ${JSON.stringify({
              pullRequests: [
                {
                  host: "github.com",
                  repository: "acme/web",
                  number: 7,
                  source: options.source ?? "manual",
                  ...(watch === undefined ? {} : { watch }),
                },
              ],
            })}
          )
        `;

      yield* insertThread("unwatched", undefined);
      yield* insertThread("waiting-on-review", { checksPending: false });
      yield* insertThread("archived", { checksPending: true }, { archived: true });
      yield* insertThread("deleted", { checksPending: true }, { deleted: true });
      yield* insertThread("dismissed", { checksPending: true }, { source: "stack-dismissed" });
      yield* sql`INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, payload_json
      ) VALUES ('not-json', 'project-1', 'not-json', 'codex', 'full-access', 'default',
        ${at}, ${at}, 'not json')`;
      expect(yield* KeepAwake.hasActiveWork(sql)).toBe(false);

      yield* insertThread("checks-unread", {});
      expect(yield* KeepAwake.hasActiveWork(sql)).toBe(true);
      yield* sql`DELETE FROM orchestration_v2_projection_threads WHERE thread_id = 'checks-unread'`;

      yield* insertThread("checks-running", { checksPending: true });
      const { queries, trace } = traceSqlRouting();
      expect(yield* trace(KeepAwake.hasActiveWork(sql))).toBe(true);
      // Idle checks visit only watch candidates, not every linked thread's payload.
      const [check] = queries;
      expect(check).toBeDefined();
      const plan = yield* sql.unsafe<{ readonly detail: string }>(
        `EXPLAIN QUERY PLAN ${check!.query}`,
      );
      expect(plan.map((row) => row.detail).join("\n")).toContain(
        "orchestration_v2_projection_threads_pull_request_watch_idx",
      );
      // A watched pull request runs no provider CLI, so it does not hold back provider updates.
      expect(yield* KeepAwake.hasProviderWork).toBe(false);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a provider thread with background tasks still running keeps the machine awake", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const at = "2026-09-01T00:00:00.000Z";
    const insertProviderThread = (id: string, pendingBackgroundTasks: ReadonlyArray<object>) =>
      sql`
        INSERT INTO orchestration_v2_projection_provider_threads (
          provider_thread_id, thread_id, provider, status, updated_at, payload_json
        ) VALUES (
          ${id}, ${`thread-${id}`}, 'claudeAgent', 'idle', ${at},
          ${JSON.stringify({ status: "idle", pendingBackgroundTasks })}
        )
      `;

    yield* insertProviderThread("finished", []);
    // A background command the agent does not wait on is usually a dev server.
    yield* insertProviderThread("dev-server", [
      { kind: "command", taskId: "task-0", command: "vp run dev" },
    ]);
    expect(yield* KeepAwake.hasActiveWork(sql)).toBe(false);

    yield* insertProviderThread("awaited-command", [
      { kind: "command", taskId: "task-2", command: "sleep 240", awaited: true },
    ]);
    expect(yield* KeepAwake.hasActiveWork(sql)).toBe(true);
    yield* sql`DELETE FROM orchestration_v2_projection_provider_threads WHERE provider_thread_id = 'awaited-command'`;
    expect(yield* KeepAwake.hasActiveWork(sql)).toBe(false);

    // A deleted thread's tasks are never cleared, since restart recovery skips deleted threads.
    yield* sql`INSERT INTO orchestration_v2_projection_threads (
      thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
      created_at, updated_at, deleted_at, payload_json
    ) VALUES ('thread-deleted-owner', 'project-1', 'deleted', 'claudeAgent', 'full-access',
      'default', ${at}, ${at}, ${at}, '{}')`;
    yield* insertProviderThread("deleted-owner", [
      { kind: "subagent", taskId: "task-3", itemId: "item-3", runId: "run-3" },
    ]);
    expect(yield* KeepAwake.hasActiveWork(sql)).toBe(false);

    // The turn has ended (no run), but a Claude background subagent is still running.
    yield* insertProviderThread("background-agent", [
      {
        kind: "subagent",
        taskId: "task-1",
        itemId: "item-1",
        runId: "run-1",
        description: "Background agent",
      },
    ]);
    expect(yield* KeepAwake.hasActiveWork(sql)).toBe(true);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("only preparing, starting, and running runs keep the machine awake", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const at = "2026-09-01T00:00:00.000Z";
    const insertRun = (id: string, ordinal: number, status: string) =>
      sql`
        INSERT INTO orchestration_v2_projection_runs (
          run_id, thread_id, ordinal, provider, status, requested_at, payload_json
        ) VALUES (
          ${id}, 'thread-1', ${ordinal}, 'codex', ${status}, ${at}, '{}'
        )
      `;

    yield* insertRun("run-completed", 1, "completed");
    yield* insertRun("run-queued", 2, "queued");
    yield* insertRun("run-waiting", 3, "waiting");
    expect(yield* KeepAwake.hasActiveWork(sql)).toBe(false);

    for (const [index, status] of (["preparing", "starting", "running"] as const).entries()) {
      const id = `run-${status}`;
      yield* insertRun(id, 4 + index, status);
      expect(yield* KeepAwake.hasActiveWork(sql)).toBe(true);
      yield* sql`DELETE FROM orchestration_v2_projection_runs WHERE run_id = ${id}`;
      expect(yield* KeepAwake.hasActiveWork(sql)).toBe(false);
    }
    expect(yield* KeepAwake.hasProviderWork).toBe(true);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("only preparing, starting, and running runs keep the machine awake", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const at = "2026-09-01T00:00:00.000Z";
    const insertRun = (id: string, ordinal: number, status: string, payload = "{}") =>
      sql`
        INSERT INTO orchestration_v2_projection_runs (
          run_id, thread_id, ordinal, provider, status, requested_at, payload_json
        ) VALUES (
          ${id}, 'thread-1', ${ordinal}, 'codex', ${status}, ${at}, ${payload}
        )
      `;

    yield* insertRun("run-completed", 1, "completed");
    yield* insertRun("run-queued", 2, "queued", '{"queueHeld":true}');
    // A held message can sit for days, so it must not hold back provider updates.
    expect(yield* KeepAwake.hasProviderWork).toBe(false);
    yield* sql`UPDATE orchestration_v2_projection_runs SET payload_json = '{"queueHeld":false}'
      WHERE run_id = 'run-queued'`;
    expect(yield* KeepAwake.hasProviderWork).toBe(true);

    yield* insertRun("run-waiting", 3, "waiting");
    expect(yield* KeepAwake.hasActiveWork(sql)).toBe(false);

    for (const [index, status] of (["preparing", "starting", "running"] as const).entries()) {
      const id = `run-${status}`;
      yield* insertRun(id, 4 + index, status);
      expect(yield* KeepAwake.hasActiveWork(sql)).toBe(true);
      yield* sql`DELETE FROM orchestration_v2_projection_runs WHERE run_id = ${id}`;
      expect(yield* KeepAwake.hasActiveWork(sql)).toBe(false);
    }
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("a large unrelated event between work changes does not overflow the work stream", () =>
  Effect.gen(function* () {
    const store = yield* OrchestrationEventStore.OrchestrationEventStore;
    const sql = yield* SqlClient.SqlClient;
    const now = yield* DateTime.now;
    const at = DateTime.formatIso(now);
    const threadId = ThreadId.make("thread-1");
    const streamFailed = yield* Deferred.make<void>();
    const signals = yield* Queue.unbounded<boolean>();
    yield* (yield* KeepAwake.activeWork(KeepAwake.hasActiveWork(sql))).pipe(
      Stream.runForEach((busy) => Queue.offer(signals, busy)),
      Effect.provide(
        Logger.layer(
          [
            Logger.make(
              ({ logLevel }) =>
                logLevel === "Warn" && Deferred.doneUnsafe(streamFailed, Effect.void),
            ),
          ],
          { mergeWithExisting: false },
        ),
      ),
      Effect.forkScoped,
    );
    expect(yield* Queue.take(signals)).toBe(false);

    // Over the live buffer's byte budget on its own.
    const [streaming] = yield* store.appendAgentEvents({
      events: [
        {
          id: EventId.make("event:large-tool-output"),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: {
            id: TurnItemId.make("tool:large"),
            type: "command_execution",
            threadId,
            runId: null,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "running",
            title: "Large command",
            input: "x".repeat(9 * 1024 * 1024),
            startedAt: now,
            completedAt: null,
            updatedAt: now,
          },
        },
      ],
    });
    const runId = RunId.make("run-1");
    const [runCreated] = yield* store.appendAgentEvents({
      events: [
        {
          id: EventId.make("event:run-created"),
          type: "run.created",
          threadId,
          occurredAt: now,
          payload: {
            id: runId,
            threadId,
            ordinal: 1,
            providerInstanceId: ProviderInstanceId.make("codex"),
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
            providerThreadId: null,
            userMessageId: MessageId.make("message-1"),
            rootNodeId: NodeId.make("node-1"),
            activeAttemptId: RunAttemptId.make("attempt-1"),
            status: "running",
            requestedAt: now,
            startedAt: now,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
          },
        },
      ],
    });
    yield* sql`
      INSERT INTO orchestration_v2_projection_runs (
        run_id, thread_id, ordinal, provider, status, requested_at, payload_json
      ) VALUES (${runId}, ${threadId}, 1, 'codex', 'running', ${at}, '{}')
    `;
    yield* store.publishCommitted([streaming!, runCreated!]);

    const next = yield* Effect.raceFirst(
      Queue.take(signals),
      Deferred.await(streamFailed).pipe(Effect.as("stream failed" as const)),
    );
    expect(next).toBe(true);
  }).pipe(
    Effect.provide(
      OrchestrationEventStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)),
    ),
  ),
);
