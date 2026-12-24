import type { MessageId } from "@t3tools/contracts/baseSchemas";
import {
  latestProviderTurnForAttempt,
  withMessageSenderNote,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type { ProviderAdapterSessionRuntime } from "@t3tools/provider-core/server/ProviderAdapter";

export function delegatedCompletionText(taskIds: ReadonlyArray<string>): string {
  return taskIds.length === 1
    ? `Delegated task finished. Read the result with task_status ${JSON.stringify({ taskId: taskIds[0] })}`
    : `Delegated tasks finished. Call task_status once per taskId in ${JSON.stringify(taskIds)}`;
}

type PromptMessage =
  | OrchestrationV2ConversationMessage
  | Extract<OrchestrationV2TurnItem, { type: "user_message" }>;

function threadMessageReference(message: PromptMessage): string {
  const read = {
    threadId: message.threadId,
    itemId:
      "messageId" in message
        ? message.id
        : IdAllocator.derive.userTurnItem({ messageId: message.id }),
    maxCharsPerItem: 20_000,
  };
  return `Read the message with t3_thread_read ${JSON.stringify(read)}`;
}

/**
 * Another thread's message, unless it opens this thread: that one is the thread's task. Commands
 * and skill mentions get no sender note and must reach the provider as sent.
 */
function isThreadMessage(message: PromptMessage, opensThread: boolean) {
  return (
    !opensThread &&
    // t3_thread_read returns the stored text without attached composer records.
    !message.context?.records.length &&
    message.createdBy === "agent" &&
    (message.senderThreadId !== undefined || message.linkedSender !== undefined) &&
    withMessageSenderNote(message, message.text) !== message.text
  );
}

export function withMessageReferences<Message extends PromptMessage>(
  message: Message,
  session: ProviderAdapterSessionRuntime,
  opensThread: boolean,
): Message {
  if (session.prefersMessageReferences !== true) return message;
  if ("delegatedCompletion" in message && message.delegatedCompletion !== undefined) {
    return { ...message, text: delegatedCompletionText(message.delegatedCompletion.taskIds) };
  }
  if (!isThreadMessage(message, opensThread)) return message;
  const text = threadMessageReference(message);
  return text.length < message.text.length ? { ...message, text } : message;
}

export function isLaunchCompletion(
  message: Pick<OrchestrationV2ConversationMessage, "creationSource" | "notification">,
) {
  return (
    message.creationSource === "server" &&
    message.notification?.source.kind === "system" &&
    message.notification.source.launchedThreadId !== undefined
  );
}

export function isLaunchNoticeItem(item: OrchestrationV2TurnItem) {
  return (
    item.type === "notification" &&
    item.source.kind === "system" &&
    item.source.launchedThreadId !== undefined
  );
}

export function isUnreadSteer(item: OrchestrationV2TurnItem) {
  if (item.type === "notification") {
    return isLaunchNoticeItem(item) && item.status === "pending";
  }
  return (
    item.type === "user_message" &&
    item.status === "pending" &&
    (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer")
  );
}

export function isBufferedProviderNotification(
  message: Pick<
    OrchestrationV2ConversationMessage,
    "createdBy" | "creationSource" | "notification" | "delegatedCompletion"
  >,
): boolean {
  return (
    message.createdBy === "agent" &&
    message.creationSource === "provider" &&
    message.notification !== undefined &&
    message.delegatedCompletion === undefined
  );
}

/** Acceptance and receipts cannot commit atomically; reuse message ids for at-least-once delivery. */
export function isUndeliveredMailboxSteer(
  projection: Pick<OrchestrationV2ThreadProjection, "messages" | "runs" | "providerTurns">,
  messageId: MessageId,
): boolean {
  const message = projection.messages.find((candidate) => candidate.id === messageId);
  if (message?.delegatedCompletion === undefined) return false;
  const run = projection.runs.find((candidate) => candidate.id === message.runId);
  return (
    run !== undefined &&
    run.userMessageId !== message.id &&
    (["completed", "failed", "interrupted", "cancelled", "rolled_back"].includes(run.status) ||
      latestProviderTurnForAttempt(projection.providerTurns, run.activeAttemptId)?.status ===
        "completed")
  );
}

type DelegatedCompletionRecords = Pick<
  OrchestrationV2ThreadProjection,
  "messages" | "runs" | "providerTurns"
>;

/** The run's claimed delegated completion still owes a wake: none dispatched, or its steer went unread. */
export function pendingDelegatedCompletionWake(
  projection: DelegatedCompletionRecords,
  run: Pick<OrchestrationV2Run, "delegatedCompletion">,
) {
  const delivery = run.delegatedCompletion?.delivery;
  if (run.delegatedCompletion?.disposition !== "open" || delivery == null) return undefined;
  const dispatched = projection.messages.some((message) => message.id === delivery.messageId);
  return dispatched && !isUndeliveredMailboxSteer(projection, delivery.messageId)
    ? undefined
    : delivery;
}

const TERMINAL_TASK_STATUSES: ReadonlyArray<OrchestrationV2Subagent["status"]> = [
  "completed",
  "failed",
  "cancelled",
  "interrupted",
];

/**
 * Finished delegated task items whose completion wake has not started its run: claimed into a
 * pending wake, or left pending behind a running wake, whose end reserves them a successor. A run
 * without its provider thread is never offered a wake, so its tasks hold nothing.
 */
export function delegatedTaskItemsAwaitingWake<Item extends OrchestrationV2TurnItem>(
  projection: DelegatedCompletionRecords & {
    readonly providerThreads: ReadonlyArray<{ readonly id: string }>;
    readonly subagents: ReadonlyArray<
      Pick<
        OrchestrationV2Subagent,
        "id" | "runId" | "origin" | "status" | "completionWake" | "completionDelivery"
      >
    >;
    readonly turnItems: ReadonlyArray<Item>;
  },
): ReadonlyArray<Item> {
  const taskIds = new Set<string>();
  for (const run of projection.runs) {
    if (
      run.status === "rolled_back" ||
      run.providerThreadId === null ||
      !projection.providerThreads.some((thread) => thread.id === run.providerThreadId)
    ) {
      continue;
    }
    for (const taskId of pendingDelegatedCompletionWake(projection, run)?.taskIds ?? []) {
      taskIds.add(taskId);
    }
    if (run.delegatedCompletion?.disposition !== "open" || run.delegatedCompletion.delivery == null)
      continue;
    // Mirrors the successor reservation: a live run's blocking wait takes settled_only results.
    const runIsLive = ["preparing", "starting", "running"].includes(run.status);
    for (const task of projection.subagents) {
      if (
        task.runId === run.id &&
        task.origin === "app_owned" &&
        task.completionDelivery?.state === "pending" &&
        TERMINAL_TASK_STATUSES.includes(task.status) &&
        (!runIsLive || task.completionWake === "always")
      ) {
        taskIds.add(task.id);
      }
    }
  }
  if (taskIds.size === 0) return [];
  return projection.turnItems.filter(
    (item) =>
      item.type === "subagent" && item.origin === "app_owned" && taskIds.has(item.subagentId),
  );
}
