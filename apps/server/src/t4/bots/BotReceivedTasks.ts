import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { T4_BOT_TASK_THREAD_TAG, type T4BotReceivedTask } from "@t3tools/contracts/t4/bot";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

function taskPreview(text: string) {
  const firstLine = text.indexOf("\n");
  if (firstLine < 0 || !text.slice(0, firstLine).endsWith(' delivery="isolated_task">'))
    return null;
  const task = text
    .slice(firstLine + 1)
    .split(/\n(?:<context>|<\/t4_bot_task_request>)/u, 1)[0]!
    .trim()
    .replace(/\s+/gu, " ");
  return task.length > 160 ? task.slice(0, 159) + "…" : task;
}

// A follow-up reuses its task thread. The received message, unlike the transient wait,
// identifies one assignment even after the run and its delivery receipt have been retired.
export const readBotReceivedTasks = Effect.fn("BotService.readReceivedTasks")(function* (
  sql: SqlClient.SqlClient,
  botSql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  const rows = yield* sql<T4BotReceivedTask>`
    WITH RECURSIVE requests AS MATERIALIZED (
      SELECT m.message_id, m.thread_id, m.created_at, m.run_id, m.payload_json
      FROM orchestration_v2_projection_threads t
      CROSS JOIN orchestration_v2_projection_messages m ON m.thread_id=t.thread_id
      WHERE CASE WHEN json_valid(t.payload_json) THEN json_extract(t.payload_json,'$.lineage.rootThreadId') END = (
        SELECT json_extract(payload_json,'$.lineage.rootThreadId')
        FROM orchestration_v2_projection_threads WHERE thread_id=${threadId} AND deleted_at IS NULL
      )
        AND t.deleted_at IS NULL AND t.thread_id GLOB 'thread:t4-bot-task:*'
        AND json_extract(t.payload_json,'$.lineage.parentThreadId')=${threadId}
        AND json_extract(t.payload_json,'$.lineage.relationshipToParent')='subagent'
        AND NOT coalesce(json_extract(t.payload_json,'$.lineage.sideChat'),0)
        AND EXISTS (SELECT 1 FROM json_each(t.payload_json,'$.tags') WHERE value=${T4_BOT_TASK_THREAD_TAG})
        AND m.role='user'
        AND (m.message_id GLOB 'message:t4-thread-dispatch:*' OR m.message_id GLOB 'message:t4-bot-ask:*')
        AND json_extract(m.payload_json,'$.createdBy')='agent'
        AND json_extract(m.payload_json,'$.creationSource')='mcp'
        AND json_extract(m.payload_json,'$.text') GLOB '<t4_bot_task_request *'
      ORDER BY m.created_at DESC, m.message_id DESC LIMIT 40
    ), runs(request_id, thread_id, run_id, ordinal) AS MATERIALIZED (
      SELECT m.message_id, m.thread_id, r.run_id, r.ordinal
      FROM requests m
      JOIN orchestration_v2_projection_runs r ON r.run_id=m.run_id AND r.thread_id=m.thread_id
        AND json_extract(r.payload_json,'$.userMessageId')=m.message_id
      UNION ALL
      SELECT prev.request_id, prev.thread_id, r.run_id, r.ordinal
      FROM runs prev
      CROSS JOIN orchestration_v2_projection_messages next ON next.thread_id=prev.thread_id
      CROSS JOIN orchestration_v2_projection_runs r ON r.run_id=next.run_id AND r.thread_id=prev.thread_id
      WHERE (next.message_id GLOB 'message:t4-bot-inbox-answer:*' OR next.message_id GLOB 'message:restart-continuation:*')
        AND r.ordinal>prev.ordinal AND json_extract(r.payload_json,'$.userMessageId')=next.message_id
        AND ((next.message_id GLOB 'message:t4-bot-inbox-answer:*'
              AND json_extract(next.payload_json,'$.notification.sourceRunId')=prev.run_id)
          OR (next.message_id='message:restart-continuation:' || prev.run_id
              AND json_extract(r.payload_json,'$.restartContinuationOfRunId')=prev.run_id))
    )
    SELECT m.message_id AS messageId, m.thread_id AS taskThreadId, m.created_at AS createdAt,
      r.run_id AS runId, r.status,
      json_extract(m.payload_json,'$.linkedSender.environmentId') AS senderEnvironmentId,
      coalesce(json_extract(m.payload_json,'$.linkedSender.threadId'),
        CASE WHEN s.thread_id GLOB 'thread:t4-bot-task:*' THEN json_extract(s.payload_json,'$.lineage.parentThreadId') END,
        s.thread_id) AS senderThreadId,
      coalesce(json_extract(m.payload_json,'$.linkedSender.title'),s.title) AS senderTitle,
      substr(json_extract(m.payload_json,'$.text'),1,1024) AS preview
    FROM requests m
    LEFT JOIN orchestration_v2_projection_threads s ON s.thread_id=json_extract(m.payload_json,'$.senderThreadId')
      AND s.deleted_at IS NULL AND json_extract(m.payload_json,'$.linkedSender') IS NULL
    LEFT JOIN orchestration_v2_projection_runs r ON r.run_id=(
      SELECT run_id FROM runs WHERE request_id=m.message_id ORDER BY ordinal DESC LIMIT 1
    )
    ORDER BY m.created_at, m.message_id`;
  if (!rows.length) return [];
  // A completed model turn can still be waiting for the owner to answer a Bot card.
  const pending = yield* botSql<{ readonly origin_run_id: string }>`
    SELECT origin_run_id FROM t4_bot_inbox
    WHERE bot_thread_id=${threadId} AND origin_run_id IS NOT NULL
      AND ((resolution_status='open' AND level IN ('decision','question'))
        OR (resolution_status='answered' AND resume_status='pending'))`;
  const holds = new Set(pending.map((card) => card.origin_run_id));
  return rows.flatMap((row): T4BotReceivedTask[] => {
    const preview = taskPreview(row.preview);
    if (preview === null) return [];
    const status =
      row.status === "completed" && row.runId && holds.has(row.runId) ? "waiting" : row.status;
    return [{ ...row, preview, status }];
  });
});
