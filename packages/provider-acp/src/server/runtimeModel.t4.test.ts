import { describe, expect, it } from "vite-plus/test";

import { mergeToolCallState, type AcpToolCallState } from "./runtimeModel.ts";
import { parsePermissionRequest } from "./t4/permission.ts";

describe("AcpRuntimeModel (T4)", () => {
  it("extracts CommandLine from rawInput and avoids falling back to past-tense Ran command", () => {
    const withCommandLine = parsePermissionRequest({
      sessionId: "session-1",
      options: [{ optionId: "allow-once", name: "Allow once", kind: "allow_once" }],
      toolCall: {
        toolCallId: "tool-cmd",
        title: "Run command",
        kind: "execute",
        status: "pending",
        rawInput: {
          CommandLine: "curl -s https://api.cloudflare.com/client/v4/zones",
        },
      },
    });
    expect(withCommandLine.kind).toBe("execute");
    expect(withCommandLine.detail).toBe("curl -s https://api.cloudflare.com/client/v4/zones");

    const withoutCommand = parsePermissionRequest({
      sessionId: "session-1",
      options: [{ optionId: "allow-once", name: "Allow once", kind: "allow_once" }],
      toolCall: {
        toolCallId: "tool-no-cmd",
        kind: "execute",
        status: "pending",
      },
    });
    expect(withoutCommand.kind).toBe("execute");
    expect(withoutCommand.detail).toBeUndefined();

    const withNormalizedToolCall = parsePermissionRequest(
      {
        sessionId: "session-1",
        options: [{ optionId: "allow-once", name: "Allow once", kind: "allow_once" }],
        toolCall: {
          toolCallId: "tool-custom",
          kind: "execute",
          status: "pending",
        },
      },
      {
        normalizeToolCall: (toolCall) => ({
          ...toolCall,
          command: "browser.configureCacheRule",
          detail: "browser.configureCacheRule",
        }),
      },
    );
    expect(withNormalizedToolCall.detail).toBe("browser.configureCacheRule");
  });

  it("preserves verbatim approval text even when the flavor rewrites the tool command", () => {
    const command = "  echo hello\r";
    const approval = parsePermissionRequest(
      {
        sessionId: "session-1",
        options: [{ optionId: "allow-once", name: "Allow once", kind: "allow_once" }],
        toolCall: { toolCallId: "tool-1", kind: "execute", rawInput: { command } },
      },
      { normalizeToolCall: (tool) => ({ ...tool, command: "echo hello" }) },
    );
    expect(approval.detail).toBe(command);
    expect(approval.toolCall?.command).toBe("echo hello");
  });

  it("retains the latest replacement detail when equal-length updates merge before completion", () => {
    const toolCall = (detail: string | undefined, status?: AcpToolCallState["status"]) =>
      ({
        toolCallId: "tool-1",
        title: "Grok Tool",
        ...(status ? { status } : {}),
        ...(detail ? { detail } : {}),
        data: {},
      }) satisfies AcpToolCallState;

    let previous: AcpToolCallState = toolCall("frame-a", "inProgress");
    for (const detail of ["frame-b", "frame-c"]) {
      previous = mergeToolCallState(previous, toolCall(detail, "inProgress"));
    }

    const completed = mergeToolCallState(previous, toolCall(undefined, "completed"));
    expect(completed.detail).toBe("frame-c");
    expect(completed.status).toBe("completed");
  });
});
