import type { ScheduledTaskId, ThreadId } from "../baseSchemas.ts";
import type {
  OrchestrationV2Actor,
  OrchestrationV2CreationSource,
  OrchestrationV2LinkedSender,
} from "../orchestrationV2.ts";

const LEADING_COMMAND = /^\s*(?:\/|\p{Sc}[a-zA-Z0-9:_-]*[a-zA-Z])/u;

export interface MessageSenderNoteOptions {
  readonly mode?: "off" | "default" | "custom" | undefined;
  readonly customPrefix?: string | undefined;
}

/**
 * Who sent a message, in a line the model reads before its text, or the text unchanged when a
 * person typed it without connection context (or when agent/tool sender notes are disabled).
 * Providers parse slash commands and skill mentions such as `$deploy` from the start of a prompt.
 */
export function withMessageSenderNote(
  message: {
    readonly createdBy: OrchestrationV2Actor;
    readonly creationSource: OrchestrationV2CreationSource;
    readonly scheduledTaskId?: ScheduledTaskId | undefined;
    readonly senderThreadId?: ThreadId | undefined;
    readonly linkedSender?: OrchestrationV2LinkedSender | undefined;
    readonly sentFrom?: string | undefined;
  },
  text: string,
  options?: MessageSenderNoteOptions,
): string {
  const mode = options?.mode ?? "off";
  const agent = message.createdBy === "agent";
  const isNonUserSource =
    (agent && message.linkedSender !== undefined) ||
    (agent && message.senderThreadId !== undefined) ||
    message.scheduledTaskId !== undefined ||
    (agent && message.creationSource === "mcp");
  const customPrefix = options?.customPrefix?.trim() ?? "";
  const note = isNonUserSource
    ? mode === "off"
      ? undefined
      : mode === "custom"
        ? customPrefix.length > 0
          ? customPrefix
          : undefined
        : agent && message.linkedSender !== undefined
          ? `[T4 Code: the agent in T3 thread ${JSON.stringify(message.linkedSender.threadId)} on another environment ${JSON.stringify(message.linkedSender.environmentId)} sent this message, not the user. You are running on ${message.linkedSender.receiverLabel === undefined ? "the machine it was sent to" : JSON.stringify(message.linkedSender.receiverLabel)}, not on that environment.]`
          : agent && message.senderThreadId !== undefined
            ? `[T4 Code: the agent in T3 thread ${JSON.stringify(message.senderThreadId)} sent this message, not the user.]`
            : message.scheduledTaskId !== undefined
              ? `[T4 Code: scheduled task ${JSON.stringify(message.scheduledTaskId)} sent this prompt, not the user typing in this chat.]`
              : "[T4 Code: this message came through T4 Code's tools, not from the user typing in this chat.]"
    : message.createdBy === "user" && message.sentFrom !== undefined
      ? `[${message.sentFrom}]`
      : undefined;
  if (note === undefined || LEADING_COMMAND.test(text)) return text;
  return text === "" ? note : `${note}\n\n${text}`;
}
