import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { isSuccessfulBotTaskNotice } from "@t3tools/contracts/t4/bot";
import { htmlRenderFromToolItem, sentMessageFromToolItem } from "@t3tools/shared/toolOutput";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

function matchesMcpToolSuffix(toolName: string | null | undefined, suffix: string): boolean {
  if (!toolName) return false;
  const trimmed = toolName.trim().toLowerCase();
  return (
    trimmed === suffix ||
    (trimmed.length > suffix.length &&
      trimmed.endsWith(suffix) &&
      "_-.:/ ".includes(trimmed[trimmed.length - suffix.length - 1]!))
  );
}

function isBotNoUpdateToolName(toolName: string | null | undefined): boolean {
  return matchesMcpToolSuffix(toolName, "t4_bot_no_update");
}

export type BotWakeInput = Pick<
  OrchestrationV2ConversationMessage,
  "createdBy" | "creationSource" | "delegatedCompletion" | "notification"
> & { readonly id?: string; readonly messageId?: string };

export function isBotCheck(message: BotWakeInput) {
  return (
    message.createdBy === "agent" &&
    message.creationSource === "server" &&
    (message.id ?? message.messageId)?.startsWith("message:t4-bot-wake:") === true
  );
}

export function isTaskReturn(message: BotWakeInput) {
  return (
    message.createdBy === "agent" &&
    message.creationSource === "server" &&
    (message.delegatedCompletion !== undefined ||
      (message.notification?.source.kind === "system" &&
        message.notification.source.threadTask?.outcome === "completed" &&
        message.notification.outcome === "completed"))
  );
}

export function canEndQuietly(message: BotWakeInput) {
  return isBotCheck(message) || isTaskReturn(message);
}

export function isSuccessfulBotTaskReturn(
  prompt: OrchestrationV2ConversationMessage,
  items: ReadonlyArray<OrchestrationV2TurnItem>,
) {
  if (!isTaskReturn(prompt) || prompt.runId === null || prompt.attachments.length > 0) return false;
  let found = false;
  for (const item of items) {
    if (item.runId !== prompt.runId || item.type !== "notification") continue;
    if (!isSuccessfulBotTaskNotice(item)) return false;
    found = true;
  }
  return found;
}

export function blocksQuietBotReply(item: OrchestrationV2TurnItem, untrusted = false): boolean {
  if (item.type === "error") return true;
  if (item.type === "command_execution") {
    return (
      item.status === "failed" ||
      item.outputIndicatesFailure === true ||
      (typeof item.exitCode === "number" && item.exitCode !== 0)
    );
  }
  if (item.type !== "dynamic_tool") return false;
  if (item.status === "failed") return true;
  if (
    typeof item.output === "object" &&
    item.output !== null &&
    "isError" in item.output &&
    (item.output as { readonly isError?: unknown }).isError === true
  ) {
    return true;
  }
  return (
    sentMessageFromToolItem(item) !== undefined ||
    htmlRenderFromToolItem(item) !== undefined ||
    (untrusted && matchesMcpToolSuffix(item.toolName, "t4_bot_set_alarm")) ||
    matchesMcpToolSuffix(item.toolName, "t4_bot_submit_inbox") ||
    matchesMcpToolSuffix(item.toolName, "delegate_task") ||
    matchesMcpToolSuffix(item.toolName, "t4_bot_ask") ||
    matchesMcpToolSuffix(item.toolName, "t4_thread_dispatch")
  );
}

function isBotNoUpdateToolItem(item: {
  readonly toolName: string | null;
  readonly output?: unknown;
}): boolean {
  if (!isBotNoUpdateToolName(item.toolName)) return false;
  if (typeof item.output === "object" && item.output !== null && "isError" in item.output) {
    return (item.output as { readonly isError?: unknown }).isError !== true;
  }
  return true;
}

/**
 * In-memory quiet-wake classifier: must stay strictly in lockstep with `quietShellRunToolsSql`
 * below so live thread shells and cold SQLite reloads agree on silent Bot wakes.
 */
export function isQuietRunForShellWithBotWake(
  run: OrchestrationV2ThreadProjection["runs"][number],
  projection: Pick<OrchestrationV2ThreadProjection, "messages" | "turnItems">,
  isToolReply: (item: { readonly toolName: string | null; readonly output?: unknown }) => boolean,
): boolean {
  if (run.status !== "completed" || run.output !== undefined) return false;
  const prompt = projection.messages.find((message) => message.id === run.userMessageId);
  if (!prompt) return false;
  const check = prompt.scheduledTaskId !== undefined || isBotCheck(prompt);
  if (
    !check &&
    !(prompt.runId === run.id && isSuccessfulBotTaskReturn(prompt, projection.turnItems))
  )
    return false;
  const hasUserSteer = projection.messages.some(
    (message) =>
      message.runId === run.id &&
      message.id !== run.userMessageId &&
      (message.role === "user" || message.createdBy === "user"),
  );
  if (hasUserSteer) return false;
  const hasAttachments = projection.messages.some(
    (message) =>
      message.runId === run.id &&
      message.id !== run.userMessageId &&
      message.attachments.length > 0,
  );
  if (hasAttachments) return false;
  const hasExplicitBotNoUpdate = projection.turnItems.some(
    (item) =>
      item.runId === run.id &&
      item.type === "dynamic_tool" &&
      item.status === "completed" &&
      isBotNoUpdateToolItem(item),
  );
  if (projection.turnItems.some((item) => item.runId === run.id && blocksQuietBotReply(item))) {
    return false;
  }
  if (!hasExplicitBotNoUpdate) {
    if (!check) return false;
    const hasNonEmptyReply = projection.messages.some(
      (message) =>
        message.runId === run.id && message.id !== run.userMessageId && message.text.trim() !== "",
    );
    if (hasNonEmptyReply) return false;
  }
  return !projection.turnItems.some(
    (item) =>
      item.runId === run.id &&
      item.type === "dynamic_tool" &&
      item.status === "completed" &&
      isToolReply(item),
  );
}

/**
 * SQL counterpart of `isQuietRunForShellWithBotWake`.
 */
export function quietShellRunToolsSql(
  sql: SqlClient.SqlClient,
  alias: string,
  trimmedMessageText: (tableAlias: string) => Statement.Fragment,
): Statement.Fragment {
  const run = sql.literal(alias);
  const check = sql`json_extract(prompt.payload_json, '$.scheduledTaskId') IS NOT NULL
    OR (prompt.message_id GLOB 'message:t4-bot-wake:*'
      AND json_extract(prompt.payload_json, '$.createdBy') = 'agent'
      AND json_extract(prompt.payload_json, '$.creationSource') = 'server')`;
  const scheduled = sql`EXISTS (
    SELECT 1 FROM orchestration_v2_projection_messages prompt
    WHERE prompt.message_id = json_extract(${run}.payload_json, '$.userMessageId')
      AND (${check})
  )`;
  const hasText = sql`EXISTS (
    SELECT 1 FROM orchestration_v2_projection_messages said
    WHERE said.run_id = ${run}.run_id
      AND said.message_id <> json_extract(${run}.payload_json, '$.userMessageId')
      AND ${trimmedMessageText("said")} <> ''
  )`;
  return sql`CASE
        WHEN NOT (
          ${run}.status = 'completed'
          AND json_extract(${run}.payload_json, '$.output') IS NULL
          AND EXISTS (
            SELECT 1 FROM orchestration_v2_projection_messages prompt
            WHERE prompt.message_id = json_extract(${run}.payload_json, '$.userMessageId')
              AND (${check} OR (
                prompt.run_id = ${run}.run_id
                AND json_extract(prompt.payload_json, '$.createdBy') = 'agent'
                AND json_extract(prompt.payload_json, '$.creationSource') = 'server'
                AND coalesce(json_array_length(prompt.payload_json, '$.attachments'), 0) = 0
                AND (
                  json_extract(prompt.payload_json, '$.delegatedCompletion') IS NOT NULL
                  OR (json_extract(prompt.payload_json, '$.notification.source.kind') = 'system'
                    AND json_extract(prompt.payload_json, '$.notification.source.threadTask.outcome') = 'completed'
                    AND json_extract(prompt.payload_json, '$.notification.outcome') = 'completed')
                )
                AND (
                  SELECT min(CASE WHEN json_extract(n.payload_json, '$.outcome') = 'completed'
                    AND (json_extract(n.payload_json, '$.source.kind') = 'delegated_task'
                      OR (json_extract(n.payload_json, '$.source.kind') = 'system'
                        AND json_extract(n.payload_json, '$.source.threadTask.outcome') = 'completed'))
                    THEN 1 ELSE 0 END)
                  FROM orchestration_v2_projection_turn_items n
                  WHERE n.run_id = ${run}.run_id AND n.type = 'notification'
                ) = 1
              ))
          )
        ) THEN NULL
        WHEN EXISTS (
          SELECT 1 FROM orchestration_v2_projection_messages steered
          WHERE steered.run_id = ${run}.run_id
            AND steered.message_id <> json_extract(${run}.payload_json, '$.userMessageId')
            AND (
              json_extract(steered.payload_json, '$.role') = 'user'
              OR json_extract(steered.payload_json, '$.createdBy') = 'user'
            )
        ) THEN NULL
        WHEN EXISTS (
          SELECT 1 FROM orchestration_v2_projection_messages said
          WHERE said.run_id = ${run}.run_id
            AND said.message_id <> json_extract(${run}.payload_json, '$.userMessageId')
            AND coalesce(json_array_length(said.payload_json, '$.attachments'), 0) > 0
        ) THEN NULL
        WHEN NOT (
          EXISTS (
            SELECT 1 FROM orchestration_v2_projection_turn_items q
            WHERE q.run_id = ${run}.run_id
              AND q.type = 'dynamic_tool'
              AND q.status = 'completed'
              AND (
                lower(trim(coalesce(json_extract(q.payload_json, '$.toolName'), ''))) = 't4_bot_no_update'
                OR (
                  length(trim(coalesce(json_extract(q.payload_json, '$.toolName'), ''))) > 16
                  AND lower(substr(trim(json_extract(q.payload_json, '$.toolName')), -16)) = 't4_bot_no_update'
                  AND substr(trim(json_extract(q.payload_json, '$.toolName')), -17, 1) IN ('_', '-', '.', ':', '/', ' ')
                )
              )
              AND coalesce(json_extract(q.payload_json, '$.output.isError'), 0) != 1
          )
        ) AND (NOT ${scheduled} OR ${hasText}) THEN NULL
        WHEN EXISTS (
          SELECT 1 FROM orchestration_v2_projection_turn_items dq
          WHERE dq.run_id = ${run}.run_id
            AND (
              dq.type = 'error'
              OR (
                dq.type = 'command_execution'
                AND (
                  dq.status = 'failed'
                  OR coalesce(json_extract(dq.payload_json, '$.outputIndicatesFailure'), 0) = 1
                  OR (
                    json_type(dq.payload_json, '$.exitCode') IN ('integer', 'real')
                    AND json_extract(dq.payload_json, '$.exitCode') != 0
                  )
                )
              )
              OR (
                dq.type = 'dynamic_tool'
                AND (
                  dq.status = 'failed'
                  OR coalesce(json_extract(dq.payload_json, '$.output.isError'), 0) = 1
                  OR lower(trim(coalesce(json_extract(dq.payload_json, '$.toolName'), ''))) IN ('t4_bot_submit_inbox', 'delegate_task', 't4_bot_ask', 't4_thread_dispatch')
                  OR (
                    length(trim(coalesce(json_extract(dq.payload_json, '$.toolName'), ''))) > 19
                    AND lower(substr(trim(json_extract(dq.payload_json, '$.toolName')), -19)) = 't4_bot_submit_inbox'
                    AND substr(trim(json_extract(dq.payload_json, '$.toolName')), -20, 1) IN ('_', '-', '.', ':', '/', ' ')
                  )
                  OR (
                    length(trim(coalesce(json_extract(dq.payload_json, '$.toolName'), ''))) > 13
                    AND lower(substr(trim(json_extract(dq.payload_json, '$.toolName')), -13)) = 'delegate_task'
                    AND substr(trim(json_extract(dq.payload_json, '$.toolName')), -14, 1) IN ('_', '-', '.', ':', '/', ' ')
                  )
                  OR (
                    length(trim(coalesce(json_extract(dq.payload_json, '$.toolName'), ''))) > 10
                    AND lower(substr(trim(json_extract(dq.payload_json, '$.toolName')), -10)) = 't4_bot_ask'
                    AND substr(trim(json_extract(dq.payload_json, '$.toolName')), -11, 1) IN ('_', '-', '.', ':', '/', ' ')
                  )
                  OR (
                    length(trim(coalesce(json_extract(dq.payload_json, '$.toolName'), ''))) > 18
                    AND lower(substr(trim(json_extract(dq.payload_json, '$.toolName')), -18)) = 't4_thread_dispatch'
                    AND substr(trim(json_extract(dq.payload_json, '$.toolName')), -19, 1) IN ('_', '-', '.', ':', '/', ' ')
                  )
                )
              )
            )
        ) THEN NULL
        ELSE (
          SELECT json_group_array(json_object(
            'toolName', json_extract(shown.payload_json, '$.toolName'),
            'output', json(shown.payload_json -> '$.output')
          ))
          FROM orchestration_v2_projection_turn_items shown
          WHERE shown.run_id = ${run}.run_id
            AND shown.inline_work_output = 1
            AND shown.type = 'dynamic_tool'
            AND shown.status = 'completed'
            AND (shown.payload_json LIKE '%sentMessage%' OR shown.payload_json LIKE '%htmlRender%')
        )
      END`;
}
