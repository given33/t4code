import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import {
  CommandId,
  MessageId,
  type ProjectId,
  type RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import {
  isDelegatedAppThread,
  isListedThreadLineage,
  type OrchestrationV2RunStatus,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { T4_BOT_TASK_THREAD_TAG } from "@t3tools/contracts/t4/bot";
import {
  type T4ThreadDispatchInput,
  type T4ThreadDispatchResult,
  T4ThreadTaskError,
  T4ThreadTaskId,
  type T4ThreadUnwatchInput,
  type T4ThreadWatchListInput,
  type T4ThreadWatchListResult,
} from "@t3tools/contracts/t4/threadTask";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as CommandReceipts from "../../orchestration-v2/CommandReceiptStore.ts";
import {
  DispatchModeLimit,
  exceededDispatchModeLimit,
} from "../../orchestration-v2/DispatchModeLimit.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ActiveWaitBus from "../activeWaits/ActiveWaitBus.ts";
import * as T4Sqlite from "../persistence/T4Sqlite.ts";
import { WITHDRAW_WAKE, WITHDRAWABLE_WAKE } from "../wakes/WakeCancellation.ts";
import * as ThreadTaskReactor from "./ThreadTaskReactor.ts";
import {
  activeStates,
  bindRun,
  DAY_MS,
  getRound,
  isActive,
  isFailureRoundState,
  MAX_CHAIN_DEPTH,
  MAX_CONSECUTIVE_FAILURES,
  type Round,
  storageError,
} from "./ThreadTaskStore.ts";

const invalid = (message: string) => new T4ThreadTaskError({ code: "invalid_request", message });
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));
function canonical(value: Schema.Json): Schema.Json {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonical(v)]),
    );
  return value;
}
export const localPeer = (thread: OrchestrationV2ThreadShell | null) =>
  thread !== null &&
  thread.archivedAt === null &&
  thread.deletedAt === null &&
  isListedThreadLineage(thread.lineage) &&
  !isDelegatedAppThread(thread);

export const isBotTaskThread = (thread: Pick<OrchestrationV2ThreadShell, "tags"> | null) =>
  thread !== null && thread.tags?.includes(T4_BOT_TASK_THREAD_TAG) === true;

export const canParticipateInBotTask = (thread: OrchestrationV2ThreadShell | null) =>
  localPeer(thread) ||
  (thread !== null &&
    thread.archivedAt === null &&
    thread.deletedAt === null &&
    isBotTaskThread(thread));

export interface BotTaskDispatchInput {
  readonly botThreadId: ThreadId;
  readonly targetProjectId: ProjectId;
  readonly message: string;
  readonly threadTaskId?: T4ThreadTaskId | undefined;
  readonly outputSchema?: T4ThreadDispatchInput["outputSchema"];
  readonly notifyOnBlocked?: boolean | undefined;
  readonly resumeHint?: string | undefined;
  readonly clientRequestId?: string | undefined;
  readonly chainDepthFloor?: number | undefined;
  readonly linkFor: (targetThreadId: ThreadId, title?: string) => string;
  readonly mode:
    | {
        readonly type: "isolated_launch";
        readonly launch: (ids: {
          readonly commandId: CommandId;
          readonly targetThreadId: ThreadId;
          readonly messageId: MessageId;
        }) => Effect.Effect<
          {
            readonly runId: RunId;
            readonly status: OrchestrationV2RunStatus;
            readonly delivery: "started" | "queued";
            readonly title?: string | undefined;
          },
          T4ThreadTaskError
        >;
      }
    | {
        readonly type: "existing_thread";
        readonly targetThreadId: ThreadId;
        readonly targetTitle?: string | undefined;
      };
}

const make = Effect.gen(function* () {
  const db = yield* T4Sqlite.T4Sqlite;
  const reactor = yield* ThreadTaskReactor.ThreadTaskReactor;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const receipts = yield* CommandReceipts.CommandReceiptStoreV2;
  const digest = yield* Digest.Digest;
  const bus = yield* ActiveWaitBus.ActiveWaitBus;
  const hash = Effect.fn("ThreadTaskService.fingerprint")(function* (value: Schema.Json) {
    const serialized = yield* encodeJson(value);
    return Hex.encode(yield* digest.digest(Digest.sha256, new TextEncoder().encode(serialized)));
  }, Effect.mapError(storageError));
  const pending = new Map<CommandId, Deferred.Deferred<void>>();
  const dispatch = Effect.fn("ThreadTaskService.dispatch")(function* (
    caller: OrchestrationV2ThreadShell,
    input: T4ThreadDispatchInput,
    link: string,
  ): Effect.fn.Return<T4ThreadDispatchResult, T4ThreadTaskError, SecureRandom.SecureRandom> {
    const target = yield* threads
      .getThreadShell(input.targetThreadId)
      .pipe(Effect.mapError(storageError));
    if (!canParticipateInBotTask(caller) || caller.id === input.targetThreadId)
      return yield* invalid("Choose two different local, active peer threads.");
    const modeLimit = (yield* DispatchModeLimit) ?? caller;
    if (target) {
      const exceeded = exceededDispatchModeLimit(modeLimit, target);
      if (exceeded)
        return yield* new T4ThreadTaskError({
          code:
            exceeded === "runtime"
              ? "runtime_mode_escalation_denied"
              : "interaction_mode_escalation_denied",
          message: "The target exceeds the caller's mode limit.",
        });
    }
    const sql = yield* db.getClient.pipe(Effect.mapError(storageError));
    const random = yield* SecureRandom.SecureRandom;
    const key = input.clientRequestId ?? (yield* random.uuidV4());
    const salt = yield* hash([caller.id, key]);
    const command = CommandId.make("server:t4-thread-dispatch:" + salt);
    const message = MessageId.make("message:t4-thread-dispatch:" + salt);
    const fingerprint = yield* hash([
      input.targetThreadId,
      input.threadTaskId ?? "",
      input.message,
      input.freshContext ?? false,
      canonical(input.outputSchema ?? null),
      input.notifyOnBlocked ?? true,
      input.resumeHint ?? null,
    ]);
    const records = yield* store
      .getThreadRecords(caller.id, ["messages", "runs", "turnItems"], {
        messageRoles: ["user"],
        turnItemTypes: ["user_message"],
      })
      .pipe(Effect.mapError(storageError));
    // Requeuing an unread steer re-stamps its message; its first input item records the client action.
    const clientTimes = new Map<MessageId, number>();
    for (const item of records.turnItems) {
      if (
        item.type === "user_message" &&
        item.startedAt &&
        (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer")
      ) {
        clientTimes.set(
          item.messageId,
          Math.min(
            clientTimes.get(item.messageId) ?? Infinity,
            DateTime.toEpochMillis(item.startedAt),
          ),
        );
      }
    }
    const lastUser = records.messages.reduce(
      (latest, m) =>
        m.createdBy === "user" &&
        (m.creationSource === "web" || m.creationSource === "mobile") &&
        m.scheduledTaskId === undefined
          ? Math.max(
              latest,
              Math.min(DateTime.toEpochMillis(m.createdAt), clientTimes.get(m.id) ?? Infinity),
            )
          : latest,
      -Infinity,
    );
    const since = Number.isFinite(lastUser)
      ? DateTime.formatIso(DateTime.makeUnsafe(lastUser))
      : null;
    const postedAfterUser = records.messages
      .filter(
        (m) =>
          m.role === "user" &&
          since !== null &&
          DateTime.toEpochMillis(m.createdAt) > lastUser &&
          (m.id.startsWith("message:t4-thread-dispatch:") ||
            m.id.startsWith("message:t4-thread-task-wake:")),
      )
      .map((m) => m.id);
    const postedIds = yield* encodeJson(postedAfterUser).pipe(Effect.mapError(storageError));
    const gate = yield* Deferred.make<void>();
    return yield* Effect.gen(function* () {
      const reserved = yield* reactor.lock
        .withLock(
          caller.id,
          sql
            .withTransaction(
              Effect.gen(function* () {
                const [existing] = yield* sql<
                  Round & { target_project_id: OrchestrationV2ThreadShell["projectId"] }
                >`SELECT r.*,t.target_project_id FROM t4_thread_task_rounds r JOIN t4_thread_tasks t ON t.id=r.task_id WHERE r.subscriber_thread_id=${caller.id} AND r.request_key=${key}`;
                if (existing) {
                  if (existing.request_fingerprint !== fingerprint)
                    return yield* invalid(
                      "clientRequestId was already used with different dispatch parameters.",
                    );
                  // A retry after a crash or transient send failure before target_run_id bound must re-attempt idempotent send.
                  const retryDispatch =
                    existing.state === "dispatching" &&
                    existing.target_run_id === null &&
                    !pending.has(existing.target_command_id);
                  return { row: existing, replay: !retryDispatch, withdrawn: [] };
                }
                if (!target || !canParticipateInBotTask(target))
                  return yield* invalid("The target must be a listed, active peer thread.");
                const [count] = yield* sql<{
                  n: number;
                }>`SELECT count(*) n FROM t4_thread_tasks WHERE subscriber_thread_id=${caller.id} AND state IN ${sql.in(activeStates)}`;
                if (count!.n >= 16)
                  return yield* invalid("A thread can watch at most 16 active tasks.");
                // UNION visits each reachable thread once, even if an old graph already contains a cycle.
                const [cycle] =
                  yield* sql`WITH RECURSIVE reachable(id) AS (SELECT ${target.id} UNION SELECT t.target_thread_id FROM t4_thread_tasks t JOIN reachable ON t.subscriber_thread_id=reachable.id WHERE t.state IN ${sql.in(activeStates)})
        SELECT 1 FROM reachable WHERE id=${caller.id} LIMIT 1`;
                if (cycle)
                  return yield* invalid(
                    "This dispatch would create a cycle between waiting threads.",
                  );
                const previous = input.threadTaskId
                  ? yield* getRound(sql, input.threadTaskId)
                  : undefined;
                if (
                  input.threadTaskId &&
                  (!previous ||
                    previous.subscriber_thread_id !== caller.id ||
                    previous.target_thread_id !== target.id ||
                    !["completed", "failed", "redirected"].includes(previous.state))
                )
                  return yield* invalid(
                    "A follow-up requires your finished task on the same target.",
                  );
                if (input.threadTaskId) {
                  const recentRounds = yield* sql<{
                    state: Round["state"];
                  }>`SELECT state FROM t4_thread_task_rounds WHERE task_id=${input.threadTaskId} ORDER BY round DESC LIMIT ${MAX_CONSECUTIVE_FAILURES}`;
                  if (
                    recentRounds.length >= MAX_CONSECUTIVE_FAILURES &&
                    recentRounds.every((entry) => isFailureRoundState(entry.state))
                  )
                    return yield* invalid(
                      `This task tripped its circuit breaker after ${MAX_CONSECUTIVE_FAILURES} consecutive failed rounds. Report the blocker to the user or start a new task once resolved.`,
                    );
                }
                const [ledger] = yield* sql<{
                  depth: number | null;
                }>`SELECT max(chain_depth) depth FROM t4_thread_causal_budget WHERE thread_id=${caller.id} AND (${since} IS NULL OR created_at>${since} OR message_id IN (SELECT value FROM json_each(${postedIds})))`;
                const depth =
                  Math.max(since ? 0 : 1, ledger?.depth ?? 0, previous?.chain_depth ?? 0) + 1;
                if (depth > MAX_CHAIN_DEPTH)
                  return yield* invalid("This handoff exceeds the chain depth limit.");
                const id = input.threadTaskId ?? T4ThreadTaskId.make("task_" + salt);
                const round = (previous?.round ?? 0) + 1;
                const ms = yield* Clock.currentTimeMillis;
                const now = DateTime.formatIso(DateTime.makeUnsafe(ms));
                const expires = DateTime.formatIso(DateTime.makeUnsafe(ms + DAY_MS));
                let withdrawn: readonly ThreadTaskReactor.Wake[] = [];
                if (previous) {
                  withdrawn =
                    yield* sql<ThreadTaskReactor.Wake>`UPDATE t4_thread_task_wakes SET ${sql.literal(WITHDRAW_WAKE)},updated_at=${now} WHERE task_id=${id} AND ${sql.literal(WITHDRAWABLE_WAKE)} RETURNING *`;
                  yield* sql`UPDATE t4_thread_tasks SET state='dispatching',terminal_reason=NULL,current_round=${round},chain_depth=${depth},resume_hint=${input.resumeHint ?? previous.resume_hint},updated_at=${now},expires_at=${expires} WHERE id=${id}`;
                } else {
                  yield* sql`INSERT INTO t4_thread_tasks (id,subscriber_thread_id,subscriber_project_id,target_thread_id,target_project_id,state,current_round,chain_depth,resume_hint,created_at,updated_at,expires_at)
          VALUES (${id},${caller.id},${caller.projectId},${target.id},${target.projectId},'dispatching',1,${depth},${input.resumeHint ?? null},${now},${now},${expires})`;
                }
                const outputSchemaJson = input.outputSchema
                  ? yield* encodeJson(input.outputSchema).pipe(Effect.mapError(storageError))
                  : null;
                yield* sql`INSERT INTO t4_thread_task_rounds(task_id,round,subscriber_thread_id,target_thread_id,request_key,request_fingerprint,target_command_id,target_message_id,chain_depth,expects_output,output_schema_json,notify_on_blocked,state,created_at,updated_at)
        VALUES (${id},${round},${caller.id},${target.id},${key},${fingerprint},${command},${message},${depth},${input.outputSchema ? 1 : 0},${outputSchemaJson},${input.notifyOnBlocked === false ? 0 : 1},'dispatching',${now},${now})`;
                yield* sql`INSERT INTO t4_thread_causal_budget VALUES (${message},${target.id},${id},'outbound_task',${depth},${now})`;
                const row = yield* getRound(sql, id);
                return { row: row!, replay: false, withdrawn };
              }),
            )
            .pipe(
              Effect.tap(({ row, replay, withdrawn }) =>
                Effect.sync(() => {
                  if (!replay) {
                    reactor.invalidate(withdrawn);
                    reactor.track(row, true);
                    reactor.setSending(command, true);
                    pending.set(command, gate);
                  }
                }),
              ),
            ),
        )
        .pipe(Effect.mapError((e) => (e._tag === "T4ThreadTaskError" ? e : storageError(e))));
      const { row, replay } = reserved;
      if (!replay) yield* bus.notify(caller.id);
      yield* reactor.drainWithdrawn(reserved.withdrawn);
      const execute = Effect.gen(function* () {
        if (!replay) {
          const sent = yield* threads
            .sendToThread({
              projectId: row.target_project_id,
              threadId: row.target_thread_id,
              messageId: message,
              commandId: command,
              senderThreadId: caller.id,
              mode: "queue",
              createdBy: "agent",
              creationSource: "mcp",
              text: input.message,
              attachments: [],
              ...(input.freshContext ? { freshContext: true } : {}),
              ...(input.outputSchema ? { outputSchema: input.outputSchema } : {}),
            })
            .pipe(Effect.provideService(DispatchModeLimit, modeLimit), Effect.result);
          const at = DateTime.formatIso(yield* DateTime.now);
          if (sent._tag === "Failure") {
            const e = sent.failure;
            const receipt = yield* receipts
              .getByCommandId(command)
              .pipe(Effect.mapError(storageError));
            const refused =
              (Option.isSome(receipt) && receipt.value.status === "rejected") ||
              [
                "ThreadManagementThreadArchivedError",
                "ThreadManagementThreadNotFoundError",
                "ThreadManagementRunOutputRejectedError",
                "ThreadManagementProviderInstanceDisabledError",
                "ThreadManagementWorktreeRestoreError",
                "OrchestratorThreadAboveModeLimitError",
                "OrchestratorRuntimeModeAboveCeilingError",
                "OrchestratorThreadMovedError",
                "OrchestratorCommandPreviouslyRejectedError",
              ].includes(e._tag);
            if (!refused)
              return yield* new T4ThreadTaskError({
                code: "orchestration_error",
                message: "Dispatch is unconfirmed. Retry with the same clientRequestId.",
              });
            const error = new T4ThreadTaskError({
              code:
                e._tag === "ThreadManagementRunOutputRejectedError"
                  ? "invalid_request"
                  : e._tag === "OrchestratorThreadAboveModeLimitError"
                    ? e.mode === "runtime"
                      ? "runtime_mode_escalation_denied"
                      : "interaction_mode_escalation_denied"
                    : "thread_not_sendable",
              message: e.message,
            });
            yield* reactor.lock
              .withLock(
                caller.id,
                sql
                  .withTransaction(
                    Effect.gen(function* () {
                      yield* sql`UPDATE t4_thread_task_rounds SET state='dispatch_refused',refusal_code=${error.code},refusal_message=${error.message},updated_at=${at} WHERE task_id=${row.task_id} AND round=${row.round} AND target_run_id IS NULL`;
                      yield* sql`UPDATE t4_thread_tasks SET state='failed',terminal_reason='dispatch_refused',updated_at=${at} WHERE id=${row.task_id} AND current_round=${row.round} AND state='dispatching'`;
                      yield* sql`DELETE FROM t4_thread_causal_budget WHERE message_id=${message}`;
                    }),
                  )
                  .pipe(Effect.tap(() => Effect.sync(() => reactor.track(row, false)))),
              )
              .pipe(Effect.mapError(storageError));
            yield* bus.notify(caller.id);
            return yield* error;
          }
          const sentRun = sent.success.run;
          yield* reactor.lock
            .withLock(
              caller.id,
              sql.withTransaction(
                bindRun(
                  sql,
                  row,
                  sentRun.id,
                  sentRun.status,
                  sent.success.delivery === "queued" ? "queued" : "started",
                  at,
                ),
              ),
            )
            .pipe(Effect.mapError(storageError));
          yield* bus.notify(caller.id);
        } else {
          const active = pending.get(command);
          if (active) yield* Deferred.await(active);
        }
        if (!replay || isActive(row.state)) yield* reactor.reconcileTask(row.task_id);
        const saved = yield* getRound(sql, row.task_id, row.round).pipe(
          Effect.mapError(storageError),
        );
        if (saved?.state === "dispatch_refused" && saved.refusal_code && saved.refusal_message)
          return yield* new T4ThreadTaskError({
            code: saved.refusal_code,
            message: saved.refusal_message,
          });
        if (!saved?.target_run_id || !saved.dispatch_status || !saved.delivery)
          return yield* new T4ThreadTaskError({
            code: "orchestration_error",
            message:
              saved?.terminal_reason ??
              (input.clientRequestId
                ? "Dispatch is unconfirmed. Retry with the same clientRequestId."
                : "Dispatch is unconfirmed."),
          });
        return {
          threadTaskId: row.task_id,
          round: row.round,
          targetThreadId: row.target_thread_id,
          link,
          targetMessageId: row.target_message_id,
          targetRunId: saved.target_run_id,
          status: saved.dispatch_status,
          delivery: saved.delivery,
          chainDepth: row.chain_depth,
          maxChainDepth: MAX_CHAIN_DEPTH,
          next: "End your turn. This thread wakes automatically when the target finishes or needs help. Do not poll t3_thread_wait.",
        };
      });
      return yield* execute;
    }).pipe(
      Effect.ensuring(
        Effect.suspend(() => {
          if (pending.get(command) !== gate) return Effect.void;
          pending.delete(command);
          reactor.setSending(command, false);
          return Deferred.succeed(gate, undefined);
        }),
      ),
    );
  });
  const unwatch = Effect.fn("ThreadTaskService.unwatch")(function* (
    caller: ThreadId,
    input: T4ThreadUnwatchInput,
  ) {
    if (Boolean(input.threadTaskId) === (input.all === true))
      return yield* invalid("Specify exactly one threadTaskId or all: true.");
    return {
      cancelled: yield* reactor
        .cancel(caller, "unwatched", input.threadTaskId)
        .pipe(Effect.mapError(storageError)),
    };
  });
  const list = Effect.fn("ThreadTaskService.list")(function* (
    caller: ThreadId,
    input: T4ThreadWatchListInput,
  ) {
    const sql = yield* db.getClient;
    const limit = input.limit ?? 20;
    const rows = yield* sql<
      T4ThreadWatchListResult["items"][number]
    >`SELECT t.id AS threadTaskId,t.current_round AS round,t.state,t.target_thread_id AS targetThreadId,r.target_run_id AS targetRunId,t.chain_depth AS chainDepth,t.max_chain_depth AS maxChainDepth,t.resume_hint AS resumeHint,t.terminal_reason AS terminalReason,t.updated_at AS updatedAt
      FROM t4_thread_tasks t JOIN t4_thread_task_rounds r ON t.id=r.task_id AND t.current_round=r.round
      WHERE t.subscriber_thread_id=${caller} AND (${input.state === "all" ? 1 : 0} OR t.state IN ${sql.in(activeStates)})
      AND (${input.cursor?.updatedAt ?? null} IS NULL OR (t.updated_at,t.id)<(${input.cursor?.updatedAt ?? null},${input.cursor?.id ?? null}))
      ORDER BY t.updated_at DESC,t.id DESC LIMIT ${limit + 1}`;
    const last = rows[limit - 1];
    return {
      items: rows.slice(0, limit),
      nextCursor:
        rows.length > limit && last ? { id: last.threadTaskId, updatedAt: last.updatedAt } : null,
    };
  }, Effect.mapError(storageError));
  const computeCausalWindow = Effect.fn("ThreadTaskService.computeCausalWindow")(function* (
    callerId: ThreadId,
  ) {
    const records = yield* store.getThreadRecords(callerId, ["messages", "runs", "turnItems"], {
      messageRoles: ["user"],
      turnItemTypes: ["user_message"],
    });
    const clientTimes = new Map<MessageId, number>();
    for (const item of records.turnItems) {
      if (
        item.type === "user_message" &&
        item.startedAt &&
        (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer")
      ) {
        clientTimes.set(
          item.messageId,
          Math.min(
            clientTimes.get(item.messageId) ?? Infinity,
            DateTime.toEpochMillis(item.startedAt),
          ),
        );
      }
    }
    const lastUser = records.messages.reduce(
      (latest, m) =>
        m.createdBy === "user" &&
        (m.creationSource === "web" || m.creationSource === "mobile") &&
        m.scheduledTaskId === undefined
          ? Math.max(
              latest,
              Math.min(DateTime.toEpochMillis(m.createdAt), clientTimes.get(m.id) ?? Infinity),
            )
          : latest,
      -Infinity,
    );
    const since = Number.isFinite(lastUser)
      ? DateTime.formatIso(DateTime.makeUnsafe(lastUser))
      : null;
    const postedAfterUser = records.messages
      .filter(
        (m) =>
          m.role === "user" &&
          since !== null &&
          DateTime.toEpochMillis(m.createdAt) > lastUser &&
          (m.id.startsWith("message:t4-thread-dispatch:") ||
            m.id.startsWith("message:t4-thread-task-wake:")),
      )
      .map((m) => m.id);
    const postedIds = yield* encodeJson(postedAfterUser);
    return { since, postedIds };
  }, Effect.mapError(storageError));

  const dispatchBotTask = Effect.fn("ThreadTaskService.dispatchBotTask")(function* (
    caller: OrchestrationV2ThreadShell,
    input: BotTaskDispatchInput,
  ): Effect.fn.Return<T4ThreadDispatchResult, T4ThreadTaskError, SecureRandom.SecureRandom> {
    if (!canParticipateInBotTask(caller)) {
      return yield* invalid("A Bot task requires a local, active calling thread.");
    }
    const sql = yield* db.getClient.pipe(Effect.mapError(storageError));
    const random = yield* SecureRandom.SecureRandom;
    const modeLimit = (yield* DispatchModeLimit) ?? caller;
    const key = input.clientRequestId ?? (yield* random.uuidV4());
    const salt = yield* hash([caller.id, key]);
    const command = CommandId.make("server:t4-thread-dispatch:" + salt);
    const message = MessageId.make("message:t4-thread-dispatch:" + salt);
    const requestedTarget =
      input.mode.type === "existing_thread" ? input.mode.targetThreadId : input.botThreadId;
    const fingerprint = yield* hash([
      "bot_task",
      input.mode.type,
      input.botThreadId,
      requestedTarget,
      input.threadTaskId ?? "",
      input.message,
      canonical(input.outputSchema ?? null),
      input.notifyOnBlocked ?? true,
      input.resumeHint ?? null,
    ]);
    const { since, postedIds } = yield* computeCausalWindow(caller.id);
    const gate = yield* Deferred.make<void>();
    return yield* Effect.gen(function* () {
      const reserved = yield* reactor.lock
        .withLock(
          caller.id,
          sql
            .withTransaction(
              Effect.gen(function* () {
                const [existing] = yield* sql<
                  Round & { target_project_id: OrchestrationV2ThreadShell["projectId"] }
                >`SELECT r.*,t.target_project_id FROM t4_thread_task_rounds r JOIN t4_thread_tasks t ON t.id=r.task_id WHERE r.subscriber_thread_id=${caller.id} AND r.request_key=${key}`;
                if (existing) {
                  if (existing.request_fingerprint !== fingerprint) {
                    return yield* invalid(
                      "clientRequestId was already used with different dispatch parameters.",
                    );
                  }
                  const retryDispatch =
                    existing.state === "dispatching" &&
                    existing.target_run_id === null &&
                    !pending.has(existing.target_command_id);
                  return {
                    row: existing,
                    replay: !retryDispatch,
                    withdrawn: [] as readonly ThreadTaskReactor.Wake[],
                    isFollowUp: existing.round > 1,
                  };
                }
                const [count] = yield* sql<{
                  n: number;
                }>`SELECT count(*) n FROM t4_thread_tasks WHERE subscriber_thread_id=${caller.id} AND state IN ${sql.in(activeStates)}`;
                if (count!.n >= 16) {
                  return yield* invalid("A thread can watch at most 16 active tasks.");
                }
                const previous = input.threadTaskId
                  ? yield* getRound(sql, input.threadTaskId)
                  : undefined;
                let targetThreadId: ThreadId;
                let targetProjectId: ProjectId = input.targetProjectId;
                if (input.threadTaskId) {
                  if (
                    !previous ||
                    previous.subscriber_thread_id !== caller.id ||
                    !["completed", "failed", "redirected"].includes(previous.state)
                  ) {
                    return yield* invalid(
                      "A follow-up requires your finished task on the same specialist Bot.",
                    );
                  }
                  const previousShell = yield* threads
                    .getThreadShell(previous.target_thread_id)
                    .pipe(Effect.mapError(storageError));
                  const belongsToBot =
                    previousShell !== null &&
                    canParticipateInBotTask(previousShell) &&
                    (previousShell.id === input.botThreadId ||
                      (isBotTaskThread(previousShell) &&
                        previousShell.lineage.parentThreadId === input.botThreadId));
                  if (!belongsToBot) {
                    return yield* invalid(
                      "A follow-up requires your finished task on the same specialist Bot.",
                    );
                  }
                  const recentRounds = yield* sql<{
                    state: Round["state"];
                  }>`SELECT state FROM t4_thread_task_rounds WHERE task_id=${input.threadTaskId} ORDER BY round DESC LIMIT ${MAX_CONSECUTIVE_FAILURES}`;
                  if (
                    recentRounds.length >= MAX_CONSECUTIVE_FAILURES &&
                    recentRounds.every((entry) => isFailureRoundState(entry.state))
                  ) {
                    return yield* invalid(
                      `This task tripped its circuit breaker after ${MAX_CONSECUTIVE_FAILURES} consecutive failed rounds. Report the blocker to the user or start a new task once resolved.`,
                    );
                  }
                  targetThreadId = previousShell.id;
                  targetProjectId = previousShell.projectId;
                } else if (input.mode.type === "isolated_launch") {
                  targetThreadId = ThreadId.make("thread:t4-bot-task:" + salt.slice(0, 24));
                } else {
                  const targetShell = yield* threads
                    .getThreadShell(input.mode.targetThreadId)
                    .pipe(Effect.mapError(storageError));
                  if (!targetShell || !canParticipateInBotTask(targetShell)) {
                    return yield* invalid("The target must be an active Specialist Bot thread.");
                  }
                  if (caller.id === targetShell.id) {
                    return yield* invalid("A Bot cannot dispatch a task to itself.");
                  }
                  const exceeded = exceededDispatchModeLimit(modeLimit, targetShell);
                  if (exceeded) {
                    return yield* new T4ThreadTaskError({
                      code:
                        exceeded === "runtime"
                          ? "runtime_mode_escalation_denied"
                          : "interaction_mode_escalation_denied",
                      message: "The target exceeds the caller's mode limit.",
                    });
                  }
                  targetThreadId = targetShell.id;
                  targetProjectId = targetShell.projectId;
                }
                const [cycle] =
                  yield* sql`WITH RECURSIVE reachable(id) AS (SELECT ${targetThreadId} UNION SELECT t.target_thread_id FROM t4_thread_tasks t JOIN reachable ON t.subscriber_thread_id=reachable.id WHERE t.state IN ${sql.in(activeStates)})
                  SELECT 1 FROM reachable WHERE id=${caller.id} LIMIT 1`;
                if (cycle) {
                  return yield* invalid(
                    "This dispatch would create a cycle between waiting threads.",
                  );
                }
                const [ledger] = yield* sql<{
                  depth: number | null;
                }>`SELECT max(chain_depth) depth FROM t4_thread_causal_budget WHERE thread_id=${caller.id} AND (${since} IS NULL OR created_at>${since} OR message_id IN (SELECT value FROM json_each(${postedIds})))`;
                const depth =
                  Math.max(
                    since ? 0 : 1,
                    input.chainDepthFloor ?? 0,
                    ledger?.depth ?? 0,
                    previous?.chain_depth ?? 0,
                  ) + 1;
                if (depth > MAX_CHAIN_DEPTH) {
                  return yield* invalid("This handoff exceeds the chain depth limit.");
                }
                const id = input.threadTaskId ?? T4ThreadTaskId.make("task_" + salt);
                const round = (previous?.round ?? 0) + 1;
                const ms = yield* Clock.currentTimeMillis;
                const now = DateTime.formatIso(DateTime.makeUnsafe(ms));
                const expires = DateTime.formatIso(DateTime.makeUnsafe(ms + DAY_MS));
                let withdrawn: readonly ThreadTaskReactor.Wake[] = [];
                if (previous) {
                  withdrawn =
                    yield* sql<ThreadTaskReactor.Wake>`UPDATE t4_thread_task_wakes SET ${sql.literal(WITHDRAW_WAKE)},updated_at=${now} WHERE task_id=${id} AND ${sql.literal(WITHDRAWABLE_WAKE)} RETURNING *`;
                  yield* sql`UPDATE t4_thread_tasks SET state='dispatching',terminal_reason=NULL,current_round=${round},chain_depth=${depth},resume_hint=${input.resumeHint ?? previous.resume_hint},updated_at=${now},expires_at=${expires} WHERE id=${id}`;
                } else {
                  yield* sql`INSERT INTO t4_thread_tasks (id,subscriber_thread_id,subscriber_project_id,target_thread_id,target_project_id,state,current_round,chain_depth,resume_hint,created_at,updated_at,expires_at)
                  VALUES (${id},${caller.id},${caller.projectId},${targetThreadId},${targetProjectId},'dispatching',1,${depth},${input.resumeHint ?? null},${now},${now},${expires})`;
                }
                const outputSchemaJson = input.outputSchema
                  ? yield* encodeJson(input.outputSchema).pipe(Effect.mapError(storageError))
                  : null;
                yield* sql`INSERT INTO t4_thread_task_rounds(task_id,round,subscriber_thread_id,target_thread_id,request_key,request_fingerprint,target_command_id,target_message_id,chain_depth,expects_output,output_schema_json,notify_on_blocked,state,created_at,updated_at)
                VALUES (${id},${round},${caller.id},${targetThreadId},${key},${fingerprint},${command},${message},${depth},${input.outputSchema ? 1 : 0},${outputSchemaJson},${input.notifyOnBlocked === false ? 0 : 1},'dispatching',${now},${now})`;
                yield* sql`INSERT INTO t4_thread_causal_budget VALUES (${message},${targetThreadId},${id},'outbound_task',${depth},${now})`;
                const row = yield* getRound(sql, id);
                return { row: row!, replay: false, withdrawn, isFollowUp: Boolean(previous) };
              }),
            )
            .pipe(
              Effect.tap(({ row, replay, withdrawn }) =>
                Effect.sync(() => {
                  if (!replay) {
                    reactor.invalidate(withdrawn);
                    reactor.track(row, true);
                    reactor.setSending(command, true);
                    pending.set(command, gate);
                  }
                }),
              ),
            ),
        )
        .pipe(Effect.mapError((e) => (e._tag === "T4ThreadTaskError" ? e : storageError(e))));
      const { row, replay, isFollowUp } = reserved;
      if (!replay) yield* bus.notify(caller.id);
      yield* reactor.drainWithdrawn(reserved.withdrawn);
      let resolvedTitle =
        input.mode.type === "existing_thread" ? input.mode.targetTitle : undefined;
      if (!replay) {
        const at = DateTime.formatIso(yield* DateTime.now);
        const failRefused = (error: T4ThreadTaskError) =>
          reactor.lock
            .withLock(
              caller.id,
              sql
                .withTransaction(
                  Effect.gen(function* () {
                    yield* sql`UPDATE t4_thread_task_rounds SET state='dispatch_refused',refusal_code=${error.code},refusal_message=${error.message},updated_at=${at} WHERE task_id=${row.task_id} AND round=${row.round} AND target_run_id IS NULL`;
                    yield* sql`UPDATE t4_thread_tasks SET state='failed',terminal_reason='dispatch_refused',updated_at=${at} WHERE id=${row.task_id} AND current_round=${row.round} AND state='dispatching'`;
                    yield* sql`DELETE FROM t4_thread_causal_budget WHERE message_id=${message}`;
                  }),
                )
                .pipe(Effect.tap(() => Effect.sync(() => reactor.track(row, false)))),
            )
            .pipe(
              Effect.mapError(storageError),
              Effect.andThen(bus.notify(caller.id)),
              Effect.andThen(Effect.fail(error)),
            );
        if (input.mode.type === "isolated_launch" && !isFollowUp) {
          const launched = yield* input.mode
            .launch({
              commandId: command,
              targetThreadId: row.target_thread_id,
              messageId: message,
            })
            .pipe(Effect.result);
          if (launched._tag === "Failure") {
            return yield* failRefused(launched.failure);
          }
          resolvedTitle = launched.success.title;
          yield* reactor.lock
            .withLock(
              caller.id,
              sql.withTransaction(
                bindRun(
                  sql,
                  row,
                  launched.success.runId,
                  launched.success.status,
                  launched.success.delivery,
                  at,
                ),
              ),
            )
            .pipe(Effect.mapError(storageError));
          yield* bus.notify(caller.id);
        } else {
          const sent = yield* threads
            .sendToThread({
              projectId: row.target_project_id,
              threadId: row.target_thread_id,
              messageId: message,
              commandId: command,
              senderThreadId: caller.id,
              mode: "queue",
              createdBy: "agent",
              creationSource: "mcp",
              text: input.message,
              attachments: [],
              ...(input.outputSchema ? { outputSchema: input.outputSchema } : {}),
            })
            .pipe(Effect.provideService(DispatchModeLimit, modeLimit), Effect.result);
          if (sent._tag === "Failure") {
            const e = sent.failure;
            const receipt = yield* receipts
              .getByCommandId(command)
              .pipe(Effect.mapError(storageError));
            const refused =
              (Option.isSome(receipt) && receipt.value.status === "rejected") ||
              [
                "ThreadManagementThreadArchivedError",
                "ThreadManagementThreadNotFoundError",
                "ThreadManagementRunOutputRejectedError",
                "ThreadManagementProviderInstanceDisabledError",
                "ThreadManagementWorktreeRestoreError",
                "OrchestratorThreadAboveModeLimitError",
                "OrchestratorRuntimeModeAboveCeilingError",
                "OrchestratorThreadMovedError",
                "OrchestratorCommandPreviouslyRejectedError",
              ].includes(e._tag);
            if (!refused) {
              return yield* new T4ThreadTaskError({
                code: "orchestration_error",
                message: "Dispatch is unconfirmed. Retry with the same clientRequestId.",
              });
            }
            return yield* failRefused(
              new T4ThreadTaskError({
                code:
                  e._tag === "ThreadManagementRunOutputRejectedError"
                    ? "invalid_request"
                    : e._tag === "OrchestratorThreadAboveModeLimitError"
                      ? e.mode === "runtime"
                        ? "runtime_mode_escalation_denied"
                        : "interaction_mode_escalation_denied"
                      : "thread_not_sendable",
                message: e.message,
              }),
            );
          }
          const sentRun = sent.success.run;
          yield* reactor.lock
            .withLock(
              caller.id,
              sql.withTransaction(
                bindRun(
                  sql,
                  row,
                  sentRun.id,
                  sentRun.status,
                  sent.success.delivery === "queued" ? "queued" : "started",
                  at,
                ),
              ),
            )
            .pipe(Effect.mapError(storageError));
          yield* bus.notify(caller.id);
        }
      } else {
        const active = pending.get(command);
        if (active) yield* Deferred.await(active);
      }
      if (!replay || isActive(row.state)) yield* reactor.reconcileTask(row.task_id);
      const saved = yield* getRound(sql, row.task_id, row.round).pipe(
        Effect.mapError(storageError),
      );
      if (saved?.state === "dispatch_refused" && saved.refusal_code && saved.refusal_message) {
        return yield* new T4ThreadTaskError({
          code: saved.refusal_code,
          message: saved.refusal_message,
        });
      }
      if (!saved?.target_run_id || !saved.dispatch_status || !saved.delivery) {
        return yield* new T4ThreadTaskError({
          code: "orchestration_error",
          message:
            saved?.terminal_reason ??
            (input.clientRequestId
              ? "Dispatch is unconfirmed. Retry with the same clientRequestId."
              : "Dispatch is unconfirmed."),
        });
      }
      return {
        threadTaskId: row.task_id,
        round: row.round,
        targetThreadId: row.target_thread_id,
        link: input.linkFor(row.target_thread_id, resolvedTitle),
        targetMessageId: row.target_message_id,
        targetRunId: saved.target_run_id,
        status: saved.dispatch_status,
        delivery: saved.delivery,
        chainDepth: row.chain_depth,
        maxChainDepth: MAX_CHAIN_DEPTH,
        next: "End your turn. This thread wakes automatically when the specialist finishes or needs help. Do not poll t3_thread_wait.",
      };
    }).pipe(
      Effect.ensuring(
        Effect.suspend(() => {
          if (pending.get(command) !== gate) return Effect.void;
          pending.delete(command);
          reactor.setSending(command, false);
          return Deferred.succeed(gate, undefined);
        }),
      ),
    );
  });

  return { dispatch, dispatchBotTask, unwatch, list };
});
export class ThreadTaskService extends Context.Service<
  ThreadTaskService,
  Effect.Success<typeof make>
>()("t3/t4/threadTasks/ThreadTaskService") {}
export const layer = Layer.effect(ThreadTaskService, make);
