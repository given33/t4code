import { CommandId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Notification } from "@t3tools/contracts/orchestrationV2";
import { type T4BotInboxId, T4BotSentinelId } from "@t3tools/contracts/t4/bot";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { DispatchModeLimit } from "../../orchestration-v2/DispatchModeLimit.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ActiveWaitBus from "../activeWaits/ActiveWaitBus.ts";
import * as T4Sqlite from "../persistence/T4Sqlite.ts";
import * as BotBus from "./BotBus.ts";
import * as BotFollowUps from "./BotFollowUps.ts";
import * as BotInboxDelivery from "./BotInboxDelivery.ts";
import * as BotService from "./BotService.ts";

const PROBE_FAILURE_ALERT_THRESHOLD = 3;
const BUSY_POLL_INTERVAL = "15 seconds";
const IDLE_WAIT_INTERVAL = "1 minute";

const observeError = (error: unknown) =>
  Effect.logWarning("Bot sentinel reactor sweep will retry.", { error });

const quoteAttr = (value: string) =>
  `"${value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}"`;

const make = Effect.gen(function* () {
  const db = yield* T4Sqlite.T4Sqlite;
  const core = yield* SqlClient.SqlClient;
  const botService = yield* BotService.BotService;
  const bus = yield* BotBus.BotBus;
  const delivery = yield* BotInboxDelivery.BotInboxDelivery;
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const orch = yield* Orchestrator.OrchestratorV2;
  const activeWaitBus = yield* Effect.serviceOption(ActiveWaitBus.ActiveWaitBus);
  const sentinelLock = yield* KeyedLock.make<T4BotSentinelId>();
  const scan = yield* BotFollowUps.make;
  const inboxLock = yield* KeyedLock.make<T4BotInboxId>();

  const dispatchBotWake = Effect.fn("BotSentinelReactor.dispatchBotWake")(function* (input: {
    readonly row: Pick<BotService.SentinelRow, "bot_thread_id" | "trust_level" | "id">;
    readonly expectedBot?: BotService.BotRow;
    readonly wakeTag: string;
    readonly payloadText: string;
    readonly summary: string;
  }) {
    const shell = yield* store
      .getThreadShell(input.row.bot_thread_id)
      .pipe(Effect.orElseSucceed(() => null));
    if (shell === null || shell.deletedAt !== null || shell.archivedAt !== null) {
      return { outcome: "unavailable" as const };
    }

    const messageId = MessageId.make(`message:t4-bot-wake:${input.wakeTag}`);
    const commandId = CommandId.make(`server:t4-bot-wake:${input.wakeTag}`);

    const reservation = yield* botService
      .reserveWakeSlot({
        botThreadId: input.row.bot_thread_id,
        messageId,
        sentinelId: input.row.id,
        trustLevel: input.row.trust_level,
        ...(input.expectedBot ? { expectedBot: input.expectedBot } : {}),
      })
      .pipe(
        Effect.orElseSucceed(() => ({
          allowed: false as const,
          retryAtIso: "",
        })),
      );

    if (!reservation.allowed) {
      return {
        outcome: "rate_limited" as const,
        retryAtIso: reservation.retryAtIso,
      };
    }

    const notification: OrchestrationV2Notification = {
      source: { kind: "system" },
      outcome: "updated",
      summary: input.summary,
    };

    const result = yield* orch
      .dispatch({
        type: "message.dispatch",
        threadId: input.row.bot_thread_id,
        commandId,
        messageId,
        dispatchMode: { type: "queue_after_active" },
        text: input.payloadText,
        attachments: [],
        createdBy: "agent",
        creationSource: "server",
        notification,
      })
      .pipe(Effect.provideService(DispatchModeLimit, undefined), Effect.result);

    if (result._tag === "Success") return { outcome: "dispatched" as const };
    // Failed transport can still mean the command committed. Never drop the
    // untrusted guard or refund a slot unless T3 confirms rejection.
    const [receipt] = yield* core<{
      status: string;
    }>`SELECT status FROM orchestration_command_receipts
      WHERE command_id=${commandId} AND aggregate_id=${input.row.bot_thread_id}`.pipe(
      Effect.orElseSucceed(() => []),
    );
    if (receipt?.status === "accepted") return { outcome: "dispatched" as const };
    if (receipt?.status === "rejected")
      yield* reservation.release.pipe(Effect.catchCause(observeError));
    return { outcome: "failed" as const };
  });

  const evaluateDueSentinel = Effect.fn("BotSentinelReactor.evaluateDueSentinel")(function* (
    sentinelId: T4BotSentinelId,
  ) {
    yield* sentinelLock.withLock(
      sentinelId,
      Effect.gen(function* () {
        const sql = yield* db.getClient;
        const nowMs = yield* Clock.currentTimeMillis;
        const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));

        const [row] = yield* sql<BotService.SentinelRow>`
          SELECT s.* FROM t4_bot_sentinels s
          JOIN t4_bots b ON b.thread_id = s.bot_thread_id
          WHERE s.id = ${sentinelId}
            AND s.state = 'active'
            AND b.enabled = 1
            AND s.next_due_at IS NOT NULL
            AND s.next_due_at <= ${nowIso}`;
        if (!row) return;

        if (row.kind === "alarm") {
          const payload = [
            `<t4_bot_alarm_wake key=${quoteAttr(row.sentinel_key)} trust="${row.trust_level}" scheduled_for="${row.next_due_at}">`,
            `Alarm reason: ${row.alarm_reason ?? "(unspecified)"}`,
            ...(row.cursor_value ? [`Baseline cursor: ${row.cursor_value}`] : []),
            "Report a promised reminder, meaningful change or risk. Otherwise call t4_bot_no_update and end silently. Do not rearm to poll tasks that report automatically.",
            `</t4_bot_alarm_wake>`,
          ].join("\n");

          const wake = yield* dispatchBotWake({
            row,
            wakeTag: `${row.id}:due:${row.next_due_at}`,
            payloadText: payload,
            summary: `Bot alarm "${row.sentinel_key}" fired.`,
          });

          if (wake.outcome === "rate_limited") {
            const retryIso =
              wake.retryAtIso || DateTime.formatIso(DateTime.makeUnsafe(nowMs + 60_000));
            yield* sql`UPDATE t4_bot_sentinels SET
              next_due_at = ${retryIso},
              updated_at = ${nowIso}
            WHERE id = ${row.id} AND state = 'active' AND updated_at = ${row.updated_at} AND next_due_at = ${row.next_due_at}`;
          } else if (wake.outcome === "dispatched" || wake.outcome === "unavailable") {
            yield* sql`UPDATE t4_bot_sentinels SET
              state = ${wake.outcome === "dispatched" ? "fired" : "cancelled"},
              last_checked_at = ${nowIso},
              last_triggered_at = ${wake.outcome === "dispatched" ? nowIso : row.last_triggered_at},
              next_due_at = NULL,
              updated_at = ${nowIso}
            WHERE id = ${row.id} AND state = 'active' AND updated_at = ${row.updated_at} AND next_due_at = ${row.next_due_at}`;
          } else {
            const nextFailures = row.consecutive_failures + 1;
            const backoffSec = Math.min(3_600, 60 * Math.pow(2, Math.min(nextFailures, 5)));
            const retryIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs + backoffSec * 1_000));
            yield* sql`UPDATE t4_bot_sentinels SET
              consecutive_failures = ${nextFailures},
              last_error = 'Failed to dispatch alarm wake.',
              next_due_at = ${retryIso},
              updated_at = ${nowIso}
            WHERE id = ${row.id} AND state = 'active' AND updated_at = ${row.updated_at} AND next_due_at = ${row.next_due_at}`;
          }
          yield* bus.notify;
          return;
        }

        if (row.kind === "scheduled_gate" && row.gate_command !== null) {
          const intervalSec = row.interval_seconds ?? 300;
          const [bot] = yield* sql<BotService.BotRow>`
            SELECT * FROM t4_bots WHERE thread_id = ${row.bot_thread_id}`;
          if (!bot) return;
          const check = yield* botService.runCheck(bot, row);
          const checkNowMs = yield* Clock.currentTimeMillis;
          const checkNowIso = DateTime.formatIso(DateTime.makeUnsafe(checkNowMs));
          const checkNextIso = DateTime.formatIso(
            DateTime.makeUnsafe(checkNowMs + intervalSec * 1_000),
          );

          if (check.outcome === "failed") {
            const errDetail = check.output;
            const nextFailures = row.consecutive_failures + 1;
            const backoffSec = Math.min(
              3_600,
              intervalSec * Math.pow(2, Math.min(nextFailures, 5)),
            );
            const backoffNextIso = DateTime.formatIso(
              DateTime.makeUnsafe(checkNowMs + backoffSec * 1_000),
            );

            if (
              nextFailures >= PROBE_FAILURE_ALERT_THRESHOLD &&
              row.active_incident_key !== "probe_failure"
            ) {
              const wake = yield* dispatchBotWake({
                row,
                wakeTag: `${row.id}:probe-fail:${checkNowIso}`,
                payloadText: [
                  `<t4_bot_sentinel_probe_failure key=${quoteAttr(row.sentinel_key)} trust="${row.trust_level}" consecutive_failures="${nextFailures}">`,
                  `Probe error: ${errDetail.slice(0, 500)}`,
                  `Inspect the probe health or clear activeIncidentKey with t4_bot_sentinel_status once resolved.`,
                  `</t4_bot_sentinel_probe_failure>`,
                ].join("\n"),
                summary: `Bot sentinel "${row.sentinel_key}" failed ${nextFailures} times in a row.`,
              });
              yield* sql`UPDATE t4_bot_sentinels SET
                last_checked_at = ${checkNowIso},
                last_triggered_at = ${wake.outcome === "dispatched" ? checkNowIso : row.last_triggered_at},
                consecutive_failures = ${nextFailures},
                active_incident_key = ${wake.outcome === "dispatched" ? "probe_failure" : row.active_incident_key},
                last_error = ${errDetail.slice(0, 500)},
                next_due_at = ${backoffNextIso},
                updated_at = ${checkNowIso}
              WHERE id = ${row.id} AND state = 'active' AND updated_at = ${row.updated_at}`;
            } else {
              yield* sql`UPDATE t4_bot_sentinels SET
                last_checked_at = ${checkNowIso},
                consecutive_failures = ${nextFailures},
                last_error = ${errDetail.slice(0, 500)},
                next_due_at = ${backoffNextIso},
                updated_at = ${checkNowIso}
              WHERE id = ${row.id} AND state = 'active' AND updated_at = ${row.updated_at}`;
            }
            yield* bus.notify;
            return;
          }

          const nextCursor = check.nextCursor;
          const recoverIncident =
            row.active_incident_key === "probe_failure" ? null : row.active_incident_key;

          if (check.outcome === "silent") {
            const savedCursor = nextCursor === "" ? row.cursor_value : nextCursor;
            const stateChanged =
              savedCursor !== row.cursor_value ||
              recoverIncident !== row.active_incident_key ||
              row.consecutive_failures !== 0 ||
              row.last_error !== null;
            yield* sql`UPDATE t4_bot_sentinels SET
              cursor_value = ${savedCursor},
              active_incident_key = ${recoverIncident},
              consecutive_failures = 0,
              last_error = NULL,
              last_checked_at = ${checkNowIso},
              next_due_at = ${checkNextIso},
              updated_at = ${checkNowIso}
            WHERE id = ${row.id} AND state = 'active' AND updated_at = ${row.updated_at}`;
            if (stateChanged) yield* bus.notify;
            else yield* bus.notifySubscribersOnly;
            return;
          }

          const wake = yield* dispatchBotWake({
            row,
            wakeTag: `${row.id}:cursor:${checkNowIso}`,
            payloadText: [
              `<t4_bot_sentinel_wake key=${quoteAttr(row.sentinel_key)} trust="${row.trust_level}">`,
              `Previous cursor: ${row.cursor_value ?? "(none)"}`,
              `Detected cursor: ${nextCursor}`,
              `If nothing requires user attention or action, call t4_bot_no_update with a brief summary to fold this check silently.`,
              `</t4_bot_sentinel_wake>`,
            ].join("\n"),
            summary: `Bot sentinel "${row.sentinel_key}" detected a new state change.`,
          });

          if (wake.outcome === "rate_limited" && wake.retryAtIso) {
            // Keep previous cursor_value so the deferred wake still sees the delta once hourly quota resets.
            yield* sql`UPDATE t4_bot_sentinels SET
              last_checked_at = ${checkNowIso},
              consecutive_failures = 0,
              last_error = NULL,
              next_due_at = ${wake.retryAtIso},
              updated_at = ${checkNowIso}
            WHERE id = ${row.id} AND state = 'active' AND updated_at = ${row.updated_at}`;
          } else if (wake.outcome === "dispatched") {
            yield* sql`UPDATE t4_bot_sentinels SET
              cursor_value = ${nextCursor},
              active_incident_key = ${recoverIncident},
              consecutive_failures = 0,
              last_error = NULL,
              last_checked_at = ${checkNowIso},
              last_triggered_at = ${checkNowIso},
              next_due_at = ${checkNextIso},
              updated_at = ${checkNowIso}
            WHERE id = ${row.id} AND state = 'active' AND updated_at = ${row.updated_at}`;
          } else {
            yield* sql`UPDATE t4_bot_sentinels SET
              consecutive_failures = 0,
              last_error = NULL,
              last_checked_at = ${checkNowIso},
              next_due_at = ${checkNextIso},
              updated_at = ${checkNowIso}
            WHERE id = ${row.id} AND state = 'active' AND updated_at = ${row.updated_at}`;
          }
          yield* bus.notify;
        }
      }),
    );
  });

  const retryDueInboxItem = Effect.fn("BotSentinelReactor.retryDueInboxItem")(function* (
    inboxId: T4BotInboxId,
  ) {
    yield* inboxLock.withLock(
      inboxId,
      Effect.gen(function* () {
        const sql = yield* db.getClient;
        const nowMs = yield* Clock.currentTimeMillis;
        const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));

        const [row] = yield* sql<
          BotService.InboxRow & {
            readonly bot_name: string;
            readonly assigned_project_ids_json: string;
          }
        >`
          SELECT i.*, b.name AS bot_name, b.assigned_project_ids_json AS assigned_project_ids_json
          FROM t4_bot_inbox i
          JOIN t4_bots b ON b.thread_id = i.bot_thread_id
          WHERE i.id = ${inboxId}
            AND b.enabled = 1
            AND i.resolution_status = 'open'
            AND i.snoozed_until IS NULL AND i.delivery_status IN ('pending', 'failed_retrying')
            AND (i.next_delivery_at IS NULL OR i.next_delivery_at <= ${nowIso})`;
        if (!row) return;

        const outcome = yield* delivery.deliver(
          BotService.mapInboxRow(row),
          row.bot_name,
          BotService.decodeAssignedProjectIds(row.assigned_project_ids_json),
        );
        const afterMs = yield* Clock.currentTimeMillis;
        const afterIso = DateTime.formatIso(DateTime.makeUnsafe(afterMs));
        const nextAttempts = row.delivery_attempts + 1;

        if (outcome.delivered) {
          yield* sql`UPDATE t4_bot_inbox SET
            delivery_status = 'delivered',
            delivery_attempts = ${nextAttempts},
            delivery_error = NULL,
            next_delivery_at = NULL,
            delivered_at = ${afterIso},
            updated_at = ${afterIso}
          WHERE id = ${inboxId} AND snoozed_until IS NULL AND resolution_status='open' AND delivery_status IN ('pending', 'failed_retrying')`;
        } else {
          yield* sql`UPDATE t4_bot_inbox SET
            delivery_status = 'failed_retrying',
            delivery_attempts = ${nextAttempts},
            delivery_error = ${outcome.error ?? "Delivery receipt not confirmed."},
            next_delivery_at = ${BotService.nextInboxRetryAt(afterMs, nextAttempts)},
            updated_at = ${afterIso}
          WHERE id = ${inboxId} AND snoozed_until IS NULL AND resolution_status='open' AND delivery_status IN ('pending', 'failed_retrying')`;
        }
        yield* bus.notify;
      }),
    );
  });

  const sweep = Effect.fn("BotSentinelReactor.sweep")(function* () {
    const sql = yield* db.getClient;
    const nowMs = yield* Clock.currentTimeMillis;
    const nowIso = DateTime.formatIso(DateTime.makeUnsafe(nowMs));

    yield* botService.expireStaleInboxCards().pipe(Effect.catchCause(observeError));
    const resumed = yield* sql`UPDATE t4_bots SET paused_until=NULL, enabled=1, updated_at=${nowIso}
      WHERE paused_until<=${nowIso} AND archived_paused=0 RETURNING thread_id`;
    const dueReminders =
      yield* sql`UPDATE t4_bot_inbox SET snoozed_until=NULL, delivery_status='pending',
      next_delivery_at=${nowIso}, delivery_attempts=0, delivery_error=NULL, delivered_at=NULL, updated_at=${nowIso}
      WHERE snoozed_until<=${nowIso} AND resolution_status='open' RETURNING id`;
    if (resumed.length || dueReminders.length) yield* bus.notify;
    yield* botService.recoverPendingInboxResumes().pipe(Effect.catchCause(observeError));

    const dueSentinels = yield* sql<{ readonly id: T4BotSentinelId }>`
      SELECT s.id FROM t4_bot_sentinels s
      JOIN t4_bots b ON b.thread_id = s.bot_thread_id
      WHERE s.state = 'active'
        AND b.enabled = 1
        AND s.next_due_at IS NOT NULL
        AND s.next_due_at <= ${nowIso}
      ORDER BY s.next_due_at ASC LIMIT 20`;

    yield* Effect.forEach(
      dueSentinels,
      ({ id }) => evaluateDueSentinel(id).pipe(Effect.catchCause(observeError)),
      { concurrency: 4, discard: true },
    );

    yield* scan(nowMs, ({ owner, trustLevel, ...wake }) =>
      dispatchBotWake({
        ...wake,
        expectedBot: owner,
        row: {
          id: T4BotSentinelId.make("health"),
          bot_thread_id: owner.thread_id,
          trust_level: trustLevel,
        },
      }),
    ).pipe(Effect.catchCause(observeError));

    const dueInbox = yield* sql<{ readonly id: T4BotInboxId }>`
      SELECT i.id FROM t4_bot_inbox i
      JOIN t4_bots b ON b.thread_id = i.bot_thread_id
      WHERE b.enabled = 1
        AND i.resolution_status = 'open'
        AND i.snoozed_until IS NULL AND i.delivery_status IN ('pending', 'failed_retrying')
        AND (i.next_delivery_at IS NULL OR i.next_delivery_at <= ${nowIso})
      ORDER BY i.next_delivery_at ASC LIMIT 20`;

    yield* Effect.forEach(
      dueInbox,
      ({ id }) => retryDueInboxItem(id).pipe(Effect.catchCause(observeError)),
      { concurrency: 4, discard: true },
    );
  }, Effect.catchCause(observeError));

  // Untraced so an idle server records zero spans.
  const hasPendingWork = Effect.gen(function* () {
    const sql = yield* db.getClient;
    const rows = yield* sql`SELECT 1 WHERE
      EXISTS (SELECT 1 FROM t4_bots WHERE paused_until IS NOT NULL)
      OR EXISTS (SELECT 1 FROM t4_bot_inbox WHERE snoozed_until IS NOT NULL AND resolution_status='open')
      OR
      EXISTS (
        SELECT 1 FROM t4_bot_sentinels s
        JOIN t4_bots b ON b.thread_id = s.bot_thread_id
        WHERE s.state = 'active' AND b.enabled = 1 AND s.next_due_at IS NOT NULL
      )
      OR EXISTS (
        SELECT 1 FROM t4_bot_inbox i
        JOIN t4_bots b ON b.thread_id = i.bot_thread_id
        WHERE b.enabled = 1 AND i.resolution_status = 'open' AND i.snoozed_until IS NULL AND i.delivery_status IN ('pending', 'failed_retrying')
      )
      OR EXISTS (
        SELECT 1 FROM t4_bot_inbox i
        WHERE i.resolution_status = 'answered' AND i.resume_status = 'pending'
      )`;
    return rows.length > 0;
  }).pipe(
    Effect.withTracerEnabled(false),
    Effect.orElseSucceed(() => false),
  );

  const backgroundStep = Effect.gen(function* () {
    bus.workArrived.closeUnsafe();
    if (yield* hasPendingWork) {
      yield* Effect.sleep(BUSY_POLL_INTERVAL);
      yield* sweep();
      return;
    }
    yield* bus.workArrived.await.pipe(Effect.timeoutOption(IDLE_WAIT_INTERVAL));
    const sql = yield* db.getClient;
    if (
      (yield* hasPendingWork) ||
      (yield* sql`SELECT 1 FROM t4_bots WHERE enabled=1 LIMIT 1`).length
    ) {
      yield* sweep();
    }
  }).pipe(Effect.catchCause(observeError));

  const hasBotSubscriber = Effect.fnUntraced(
    function* (threadIds: ReadonlyArray<ThreadId>) {
      if (threadIds.length === 0) return false;
      const sql = yield* db.getClient;
      const rows = yield* sql`
        SELECT 1 FROM t4_bots
        WHERE thread_id IN ${sql.in(threadIds)}
        LIMIT 1`;
      return rows.length > 0;
    },
    Effect.orElseSucceed(() => false),
  );

  const start = Effect.fn("BotSentinelReactor.start")(function* () {
    yield* botService.reconcileArchivedBots().pipe(Effect.ignore);
    const sequence = yield* orch.getLatestEventSequence();
    yield* orch.streamDomainEvents.pipe(
      Stream.provideService(Orchestrator.DomainEventStartSequence, sequence),
      Stream.runForEach((event) => {
        if (
          (event.type === "run.created" || event.type === "run.updated") &&
          event.payload.userMessageId.startsWith("message:t4-bot-inbox-answer:")
        )
          return bus.notifySubscribersOnly;
        if (event.type === "thread.deleted") {
          return botService
            .demoteBot({ threadId: event.threadId, remove: true })
            .pipe(Effect.ignore);
        }
        if (event.type === "thread.archived") {
          return botService
            .setThreadArchiveState({ threadId: event.threadId, archived: true })
            .pipe(Effect.ignore);
        }
        if (event.type === "thread.unarchived") {
          return botService
            .setThreadArchiveState({ threadId: event.threadId, archived: false })
            .pipe(Effect.ignore);
        }
        return Effect.void;
      }),
      Effect.tapError(observeError),
      // oxlint-disable-next-line t3code/no-unbounded-retry -- event subscription must recover across transient drops in the reactor scope.
      Effect.retry(Schedule.spaced("2 minutes")),
      Effect.catchCause(observeError),
      Effect.forkScoped,
    );
    if (Option.isSome(activeWaitBus)) {
      const waitUpdates = yield* activeWaitBus.value.subscribe;
      yield* Stream.fromSubscription(waitUpdates).pipe(
        Stream.chunks,
        Stream.runForEach((chunk) =>
          hasBotSubscriber([...new Set(chunk)]).pipe(
            Effect.flatMap((hasAny) => (hasAny ? bus.notifySubscribersOnly : Effect.void)),
          ),
        ),
        Effect.catchCause(observeError),
        Effect.forkScoped,
      );
    }
    yield* sweep().pipe(Effect.catchCause(observeError), Effect.forkScoped);
    yield* Effect.forever(backgroundStep).pipe(Effect.forkScoped);
  }, Effect.catchCause(observeError));

  return {
    sweep,
    start,
  };
});

export class BotSentinelReactor extends Context.Service<
  BotSentinelReactor,
  {
    readonly sweep: () => Effect.Effect<void>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/t4/bots/BotSentinelReactor") {}

export const layer = Layer.effect(BotSentinelReactor, make);
