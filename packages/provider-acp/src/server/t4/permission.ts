import {
  parsePermissionRequest as parse,
  type AcpPermissionRequest,
  type AcpToolCallState,
} from "../runtimeModel.ts";

const GENERIC_PERMISSION_DETAILS = new Set([
  "Ran command",
  "Run command",
  "Command",
  "Read file",
  "Changed files",
  "Tool",
]);

export function parsePermissionRequest(
  params: Parameters<typeof parse>[0],
  options?: {
    readonly normalizeToolCall?: ((tool: AcpToolCallState) => AcpToolCallState) | undefined;
  },
): AcpPermissionRequest {
  const parsed = parse(params);
  const toolCall =
    parsed.toolCall && (options?.normalizeToolCall?.(parsed.toolCall) ?? parsed.toolCall);
  const { detail, ...rest } = parsed;
  // Keep the exact command and read/edit details captured before flavor normalization.
  const specific = (value?: string) =>
    value?.trim() && !GENERIC_PERMISSION_DETAILS.has(value.trim()) ? value : undefined;
  const primary = detail === `Session ${params.sessionId}` ? undefined : specific(detail);
  const display =
    params.subject?.type === "command" || parsed.toolCall?.command !== undefined
      ? detail
      : (toolCall?.approvalCommand ??
        toolCall?.command ??
        primary ??
        specific(toolCall?.detail) ??
        specific(toolCall?.title));
  return { ...rest, ...(toolCall ? { toolCall } : {}), ...(display ? { detail: display } : {}) };
}
