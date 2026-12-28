import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import type * as EffectAcpSchema from "effect-acp/compat";
import { acpChangedPathsOfToolCall } from "@t3tools/provider-acp/server/clientPolicy";
import * as AcpWireSchema from "effect-acp/schema-v1";

import {
  extractAntigravityCommand,
  extractAntigravityElicitationForm,
  extractAntigravityUserInputQuestion,
  antigravityApprovalOptions,
  antigravityApprovalPresentation,
  antigravitySubagentOutput,
  antigravityToolOutlivesPrompt,
  classifyAntigravitySubagentToolCall,
  createAntigravityPromptSteerBoundary,
  isAntigravityForwardedChildToolUpdate,
  isAntigravityUserInputRequest,
  makeAntigravityUpdateStepsPlans,
  makeAntigravityUserInputResponse,
  normalizeAntigravitySessionUpdate,
  normalizeAntigravityToolCall,
  sanitizeAntigravityToolPayload,
  makeAntigravityReadRepair,
} from "./AntigravityProtocol.ts";
import {
  mergeToolCallState,
  parsePermissionRequest,
  parseSessionUpdateEvent,
  withTrackedPermissionToolCall,
} from "@t3tools/provider-acp/server/runtimeModel";
import { acpToolCallDiffPatch } from "@t3tools/provider-acp/server/adapter";
import { MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH, toolOutputImages } from "@t3tools/shared/toolOutput";

const isSessionNotification = Schema.is(AcpWireSchema.SessionNotification);

describe("native Antigravity subagent tools", () => {
  it("recognizes only native invocation titles and excludes MCP tools", () => {
    const toolCall = { toolCallId: "trajectory:4", kind: "other", data: {} };
    for (const title of [
      "Running start_subagent",
      "Run start_subagent?",
      "Running invoke_subagent",
      "Run invoke_subagent?",
    ]) {
      expect(classifyAntigravitySubagentToolCall({ ...toolCall, title }, {})).toBe("subagent");
      expect(
        classifyAntigravitySubagentToolCall(
          { ...toolCall, title },
          { update: { _meta: { is_mcp_tool_call: true } } },
        ),
      ).toBe("mcp");
    }
    for (const title of [
      "Running subagent",
      "start_subagent",
      "Run command",
      "Running manage_task",
    ]) {
      expect(classifyAntigravitySubagentToolCall({ ...toolCall, title }, {})).toBeUndefined();
    }
    expect(
      classifyAntigravitySubagentToolCall(
        { ...toolCall, title: "Running start_subagent", kind: "execute" },
        {},
      ),
    ).toBeUndefined();
  });

  it("recognizes history starts and bounds the launch output", () => {
    expect(
      antigravitySubagentOutput({
        toolCallId: "trajectory:4",
        data: { rawOutput: "  Finished review.  " },
      }),
    ).toBe("Finished review.");
    const result = antigravitySubagentOutput({
      toolCallId: "trajectory:4",
      data: { rawOutput: `${"x".repeat(16_000)}The result.` },
    });
    expect(result?.length).toBeLessThan(8_100);
    expect(result?.endsWith("The result.")).toBe(true);
    expect(
      antigravitySubagentOutput({ toolCallId: "trajectory:4", data: { rawOutput: {} } }),
    ).toBeUndefined();
  });
});

const questionRequest = {
  sessionId: "session-1",
  toolCall: {
    toolCallId: "interaction_9960062f",
    status: "pending",
    title: "Which result label should be used for the verification?",
    rawInput: {},
  },
  options: [
    { optionId: "1", name: "Verified", kind: "allow_once" },
    { optionId: "2", name: "Needs review", kind: "allow_once" },
  ],
} satisfies EffectAcpSchema.RequestPermissionRequest;

const commandStarted = {
  sessionId: "session-1",
  update: {
    sessionUpdate: "tool_call",
    toolCallId: "fc28d0af6ad14be8bbba20f4258d4d3e",
    title: "run_command",
    kind: "execute",
    status: "in_progress",
    rawInput: { CommandLine: "cat probe.txt", Cwd: "/workspace" },
  },
} satisfies EffectAcpSchema.SessionNotification;

const commandCompleted = {
  sessionId: "session-1",
  update: {
    toolCallId: commandStarted.update.toolCallId,
    status: "completed",
    rawOutput: {
      commandLine: "cat probe.txt",
      workingDir: "/workspace",
      exitCode: 0,
      exit_code: 0,
      combinedOutput: "after\n",
      formatted_output: "after\n",
    },
    sessionUpdate: "tool_call_update",
  },
} satisfies EffectAcpSchema.SessionNotification;

function parseToolUpdate(notification: EffectAcpSchema.SessionNotification) {
  const result = parseSessionUpdateEvent(normalizeAntigravitySessionUpdate(notification));
  const event = result.events[0];
  if (event?._tag !== "ToolCallUpdated") {
    throw new Error("Expected a tool update.");
  }
  return event;
}

describe("Antigravity permissions and questions", () => {
  const permissionRequest = {
    sessionId: "session-1",
    toolCall: { toolCallId: "command-1", kind: "execute", title: "Run command" },
    options: [
      { optionId: "remember-this-command", name: "Allow always", kind: "allow_always" },
      { optionId: "run-this-time", name: "Allow", kind: "allow_once" },
      { optionId: "stop-this-command", name: "Deny", kind: "reject_once" },
    ],
  } satisfies EffectAcpSchema.RequestPermissionRequest;

  it("surfaces the agent's prompt injection warning on the remembered approval", () => {
    const risky = {
      ...permissionRequest,
      options: [
        {
          optionId: "remember-this-command",
          name: "Allow Always (risky)",
          kind: "allow_always",
          _meta: {
            "agy.security.warning": {
              severity: "high",
              risk: "prompt_injection",
              title: "Allowing always can be risky",
              message: "Untrusted files could re-run this action without asking.",
            },
          },
        },
        { optionId: "run-this-time", name: "Allow", kind: "allow_once" },
        { optionId: "stop-this-command", name: "Deny", kind: "reject_once" },
      ],
    } satisfies EffectAcpSchema.RequestPermissionRequest;
    expect(antigravityApprovalOptions(risky)).toEqual([
      { decision: "accept", label: "Allow once" },
      {
        decision: "acceptForSession",
        label: "Allow for this thread",
        warning: "Untrusted files could re-run this action without asking.",
      },
      { decision: "decline", label: "Deny" },
      { decision: "cancel", label: "Cancel" },
    ]);
    expect(antigravityApprovalOptions(permissionRequest)[1]).not.toHaveProperty("warning");
  });

  it("extracts Antigravity native command and file-path approval prompts verbatim", () => {
    const longCommand = `echo start\n${"# padding\n".repeat(1_000)}echo end`;
    const present = (toolCall: EffectAcpSchema.ToolCallUpdate) => {
      const request = {
        ...permissionRequest,
        toolCall,
      } satisfies EffectAcpSchema.RequestPermissionRequest;
      return antigravityApprovalPresentation(request, parsePermissionRequest(request));
    };

    expect(
      present({
        toolCallId: "cmd-1",
        kind: "execute",
        title: "Run command",
        rawInput: { CommandLine: " ", command_line: "git status --short\r", cwd: null },
      }),
    ).toEqual({ prompt: "git status --short\r" });

    expect(
      present({
        toolCallId: "cmd-long",
        kind: "execute",
        title: "Run command",
        rawInput: { CommandLine: longCommand },
      }),
    ).toEqual({ prompt: longCommand });

    expect(
      present({
        toolCallId: "edit-native",
        kind: "edit",
        title: "Run write_to_file?",
        rawInput: { TargetFile: "/repo/src/app.ts", CodeContent: "x".repeat(20_000) },
      }),
    ).toEqual({ prompt: "/repo/src/app.ts" });

    expect(
      present({
        toolCallId: "edit-standard",
        kind: "edit",
        title: "Run edit_file?",
        locations: [{ path: "/repo/src/a.ts" }],
        rawInput: { TargetFile: "/repo/src/a.ts" },
      }),
    ).toBeUndefined();

    expect(
      present({
        toolCallId: "read-native",
        kind: "read",
        title: "Run view_file?",
        rawInput: { AbsolutePath: "/repo/README.md" },
      }),
    ).toEqual({ prompt: "Read /repo/README.md" });

    expect(
      present({
        toolCallId: "read-native-edges",
        kind: "read",
        title: "Run view_file?",
        rawInput: { AbsolutePath: "/repo/README.md \r" },
      }),
    ).toEqual({ prompt: "Read /repo/README.md \r" });

    const trackedLong = normalizeAntigravityToolCall(
      parseToolUpdate(
        normalizeAntigravitySessionUpdate({
          sessionId: "session-1",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "cmd-long-id-only",
            kind: "execute",
            status: "pending",
            title: "Run command",
            rawInput: { CommandLine: longCommand },
          },
        }),
      ).toolCall,
    );
    expect((trackedLong.data.rawInput as { CommandLine: string }).CommandLine).toContain(
      "[Command truncated]",
    );
    const idOnlyLongRequest = withTrackedPermissionToolCall(
      {
        ...permissionRequest,
        toolCall: { toolCallId: "cmd-long-id-only" },
      },
      trackedLong,
    );
    expect(
      antigravityApprovalPresentation(
        idOnlyLongRequest,
        parsePermissionRequest(idOnlyLongRequest),
        trackedLong,
      ),
    ).toEqual({ prompt: longCommand });

    const trackedLongUpdated = normalizeAntigravityToolCall(
      mergeToolCallState(
        trackedLong,
        parseToolUpdate({
          sessionId: "session-1",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "cmd-long-id-only",
            status: "in_progress",
          },
        }).toolCall,
      ),
    );
    const idOnlyLongUpdatedRequest = withTrackedPermissionToolCall(
      {
        ...permissionRequest,
        toolCall: { toolCallId: "cmd-long-id-only" },
      },
      trackedLongUpdated,
    );
    expect(
      antigravityApprovalPresentation(
        idOnlyLongUpdatedRequest,
        parsePermissionRequest(idOnlyLongUpdatedRequest),
        trackedLongUpdated,
      ),
    ).toEqual({ prompt: longCommand });

    const trackedClearedInitial = normalizeAntigravityToolCall(
      parseToolUpdate({
        sessionId: "session-1",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "cmd-cleared-id-only",
          kind: "execute",
          status: "pending",
          title: "Run command",
          rawInput: { CommandLine: "git status" },
        },
      }).toolCall,
    );
    const trackedCleared = normalizeAntigravityToolCall(
      mergeToolCallState(
        trackedClearedInitial,
        parseToolUpdate({
          sessionId: "session-1",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "cmd-cleared-id-only",
            rawInput: null,
          },
        }).toolCall,
      ),
    );
    expect(trackedCleared.command).toBe("git status");
    expect(trackedCleared.approvalCommand).toBeUndefined();
    const idOnlyClearedRequest = withTrackedPermissionToolCall(
      {
        ...permissionRequest,
        toolCall: { toolCallId: "cmd-cleared-id-only", title: "Approve operation" },
      },
      trackedCleared,
    );
    const parsedClearedRequest = parsePermissionRequest(idOnlyClearedRequest);
    expect(
      antigravityApprovalPresentation(idOnlyClearedRequest, parsedClearedRequest, trackedCleared),
    ).toBeUndefined();
    expect(parsedClearedRequest.detail).toBe("Approve operation");

    // An intervening tool_call_update that replaces rawInput without a command must clear approvalCommand.
    const trackedReplacedInput = normalizeAntigravityToolCall(
      mergeToolCallState(
        trackedClearedInitial,
        parseToolUpdate({
          sessionId: "session-1",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "cmd-cleared-id-only",
            kind: "edit",
            rawInput: { TargetFile: "/repo/src/replaced.ts" },
          },
        }).toolCall,
      ),
    );
    expect(trackedReplacedInput.approvalCommand).toBeUndefined();
    const idOnlyReplacedRequest = withTrackedPermissionToolCall(
      {
        ...permissionRequest,
        toolCall: { toolCallId: "cmd-cleared-id-only" },
      },
      trackedReplacedInput,
    );
    expect(
      antigravityApprovalPresentation(
        idOnlyReplacedRequest,
        parsePermissionRequest(idOnlyReplacedRequest),
        trackedReplacedInput,
      ),
    ).toEqual({ prompt: "/repo/src/replaced.ts" });

    // Explicit non-null rawInput on the permission request must not fall back to stale tracked.approvalCommand.
    const explicitNonCommandRequest = withTrackedPermissionToolCall(
      {
        ...permissionRequest,
        toolCall: {
          toolCallId: "cmd-cleared-id-only",
          kind: "edit",
          title: "Run write_to_file?",
          rawInput: { TargetFile: "/repo/src/explicit.ts" },
        },
      },
      trackedClearedInitial,
    );
    expect(
      antigravityApprovalPresentation(
        explicitNonCommandRequest,
        parsePermissionRequest(explicitNonCommandRequest),
        trackedClearedInitial,
      ),
    ).toEqual({ prompt: "/repo/src/explicit.ts" });

    // Non-blank ACP v2 subject.command takes precedence over tracked.approvalCommand and native rawInput.
    const subjectCommandRequest: EffectAcpSchema.RequestPermissionRequest = {
      ...permissionRequest,
      subject: { type: "command", command: "git diff --stat", cwd: "/repo" },
      toolCall: {
        toolCallId: "cmd-cleared-id-only",
        kind: "execute",
        rawInput: { CommandLine: "git status" },
      },
    };
    const parsedSubjectCommand = parsePermissionRequest(subjectCommandRequest);
    expect(
      antigravityApprovalPresentation(
        subjectCommandRequest,
        parsedSubjectCommand,
        trackedClearedInitial,
      ),
    ).toBeUndefined();
    expect(parsedSubjectCommand.detail).toBe("git diff --stat");

    expect(
      extractAntigravityCommand({
        data: { rawInput: { CommandLine: "  ", commandLine: "ls -la" } },
      }),
    ).toBe("ls -la");
  });

  it("routes the captured native question to single-choice input, not approval", () => {
    expect(isAntigravityUserInputRequest(questionRequest)).toBe(true);
    expect(extractAntigravityUserInputQuestion(questionRequest)).toEqual({
      id: "interaction_9960062f",
      header: "Question",
      question: "Which result label should be used for the verification?",
      multiSelect: false,
      allowCustomAnswer: false,
      options: [
        { value: "1", label: "Verified", description: "Verified" },
        { value: "2", label: "Needs review", description: "Needs review" },
      ],
    });
    expect(extractAntigravityUserInputQuestion(permissionRequest)).toBeUndefined();
  });

  it("returns exact opaque IDs and accepts a unique label from an older client", () => {
    for (const answer of ["1", ["1"], "Verified"]) {
      expect(
        makeAntigravityUserInputResponse(questionRequest, { interaction_9960062f: answer }),
      ).toEqual({ outcome: { outcome: "selected", optionId: "1" } });
    }
    const request = {
      ...questionRequest,
      options: [{ optionId: " choice: opaque ", name: "Keep", kind: "allow_once" as const }],
    };
    expect(
      makeAntigravityUserInputResponse(request, { interaction_9960062f: " choice: opaque " }),
    ).toEqual({ outcome: { outcome: "selected", optionId: " choice: opaque " } });
  });

  it.each([undefined, null, "", "arbitrary answer", [], ["1", "2"], { answer: "1" }, 1])(
    "keeps the question open for an unsupported answer: %j",
    (answer) => {
      expect(
        makeAntigravityUserInputResponse(questionRequest, { interaction_9960062f: answer }),
      ).toBeUndefined();
    },
  );

  const elicitationRequest = (
    properties: Record<string, unknown>,
    required?: ReadonlyArray<string>,
  ) =>
    ({
      sessionId: "session-1",
      mode: "form",
      message: "The agent has 2 questions.",
      requestedSchema: {
        type: "object",
        properties,
        ...(required === undefined ? {} : { required }),
      },
    }) as EffectAcpSchema.CreateElicitationRequest;

  const singleChoiceField = {
    type: "string",
    title: "For Layer 2 of the pipeline, which LLM backend should we default to?",
    oneOf: [
      { const: "1", title: "OpenAI-compatible adapter", description: "Local and cloud via config" },
      { const: "2", title: "Local-only server" },
    ],
  };
  const multiChoiceField = {
    type: "array",
    title: "Which verification stages should run automatically?",
    items: {
      anyOf: [
        { const: "1", title: "Type checking" },
        { const: "2", title: "Unit tests" },
        { const: "3", title: "Fuzzing" },
      ],
    },
  };
  const otherField = (question: string) => ({
    type: "string",
    title: "Other",
    description: `Optional free-form answer to: ${question}`,
  });

  it("folds ask_question single- and multi-select choices with their Other field and orders numerically", () => {
    const form = extractAntigravityElicitationForm(
      elicitationRequest({
        q1: singleChoiceField,
        q1_other: otherField(singleChoiceField.title),
        q10: {
          type: "string",
          title: "Final confirmation?",
          oneOf: [{ const: "1", title: "Yes" }],
        },
        q10_other: otherField("Final confirmation?"),
        q2: multiChoiceField,
        q2_other: otherField(multiChoiceField.title),
      }),
    );

    expect(form?.questions).toEqual([
      {
        id: "q1",
        header: "Question 1",
        question: singleChoiceField.title,
        options: [
          {
            label: "OpenAI-compatible adapter",
            value: "1",
            description: "Local and cloud via config",
          },
          { label: "Local-only server", value: "2", description: "Local-only server" },
        ],
      },
      {
        id: "q2",
        header: "Question 2",
        question: multiChoiceField.title,
        options: [
          { label: "Type checking", value: "1", description: "Type checking" },
          { label: "Unit tests", value: "2", description: "Unit tests" },
          { label: "Fuzzing", value: "3", description: "Fuzzing" },
        ],
        multiSelect: true,
      },
      {
        id: "q10",
        header: "Question 3",
        question: "Final confirmation?",
        options: [{ label: "Yes", value: "1", description: "Yes" }],
      },
    ]);

    expect(
      form?.respond({
        q1: "Local-only server",
        q2: ["Type checking", "Fuzzing", "Type checking"],
        q10: "Yes",
      }),
    ).toEqual({
      action: "accept",
      content: { q1: "2", q2: ["1", "3"], q10: "1" },
    });

    expect(
      form?.respond({ q1: "Use Gemini Flash", q2: "Only integration checks", q10: "Wait" }),
    ).toEqual({
      action: "accept",
      content: {
        q1_other: "Use Gemini Flash",
        q2_other: "Only integration checks",
        q10_other: "Wait",
      },
    });
  });

  it("splits attachment references onto qN_other while keeping selected choices on qN", () => {
    const form = extractAntigravityElicitationForm(
      elicitationRequest({
        q1: singleChoiceField,
        q1_other: otherField(singleChoiceField.title),
        q2: multiChoiceField,
        q2_other: otherField(multiChoiceField.title),
      }),
    );
    const imageRef = 'Attached image "shot.png": "/tmp/shot.png"';
    const fileRef = 'Attached file "spec.txt": "/tmp/spec.txt"';

    expect(
      form?.respond({
        q1: `Local-only server\n\n${imageRef}`,
        q2: ["Type checking", "Fuzzing", fileRef],
      }),
    ).toEqual({
      action: "accept",
      content: {
        q1: "2",
        q1_other: imageRef,
        q2: ["1", "3"],
        q2_other: fileRef,
      },
    });

    expect(form?.respond({ q1: imageRef, q2: fileRef })).toEqual({
      action: "accept",
      content: { q1_other: imageRef, q2_other: fileRef },
    });

    expect(
      form?.respond({
        q1: "1\n\nKeep a hidden toggle in Settings",
        q2: ["1", "3\n\nPrioritize lint first"],
      }),
    ).toEqual({
      action: "accept",
      content: {
        q1: "1",
        q1_other: "Keep a hidden toggle in Settings",
        q2: ["1", "3"],
        q2_other: "Prioritize lint first",
      },
    });
  });

  it.each([
    ["missing answer", { q2: ["1"] }],
    ["array answer for single-select", { q1: ["1"], q2: ["1"] }],
    ["unknown option in multi-select array", { q1: "1", q2: ["1", "unknown"] }],
  ])("cancels ask_question elicitation on %s", (_, answers) => {
    const form = extractAntigravityElicitationForm(
      elicitationRequest({
        q1: singleChoiceField,
        q1_other: otherField(singleChoiceField.title),
        q2: multiChoiceField,
        q2_other: otherField(multiChoiceField.title),
      }),
    );
    expect(form?.respond(answers)).toEqual({ action: "cancel" });
  });

  it.each([
    [
      "extra unrelated field",
      elicitationRequest({
        q1: singleChoiceField,
        q1_other: otherField(singleChoiceField.title),
        note: { type: "string", title: "Note" },
      }),
    ],
    ["orphan companion", elicitationRequest({ q1_other: otherField("orphan") })],
    [
      "required field",
      elicitationRequest({ q1: singleChoiceField, q1_other: otherField(singleChoiceField.title) }, [
        "q1",
      ]),
    ],
    [
      "multi-select with item count constraints",
      elicitationRequest({
        q1: { ...multiChoiceField, minItems: 1 },
        q1_other: otherField(multiChoiceField.title),
      }),
    ],
    [
      "duplicate option values",
      elicitationRequest({
        q1: {
          type: "string",
          title: "Pick one",
          oneOf: [
            { const: "1", title: "First" },
            { const: "1", title: "Second" },
          ],
        },
        q1_other: otherField("Pick one"),
      }),
    ],
  ])("leaves %s to the generic ACP form parser", (_, request) => {
    expect(extractAntigravityElicitationForm(request)).toBeUndefined();
  });
});

describe("Antigravity tool results", () => {
  it("normalizes the captured command and completed output for the existing clients", () => {
    const initial = parseToolUpdate(commandStarted).toolCall;
    const completed = parseToolUpdate(commandCompleted).toolCall;
    const toolCall = normalizeAntigravityToolCall(mergeToolCallState(initial, completed));

    expect(toolCall).toMatchObject({
      kind: "execute",
      status: "completed",
      command: "cat probe.txt",
      detail: "cat probe.txt",
      data: {
        command: "cat probe.txt",
        cwd: "/workspace",
        item: {
          command: "cat probe.txt",
          cwd: "/workspace",
          aggregatedOutput: "after\n",
          exitCode: 0,
        },
      },
    });
    expect(toolCall.data.rawOutput).not.toHaveProperty("formatted_output");
    expect(commandCompleted.update.rawOutput.formatted_output).toBe("after\n");
  });

  it("keeps the captured edit location through approval and completion", () => {
    const path = "/workspace/app.ts";
    const replace = {
      TargetContent: "const target = 10;",
      ReplacementContent: "const target = 100;",
      TargetFile: path,
    };
    const frame = (rawInput: Record<string, unknown>, line?: number) =>
      ({
        sessionId: "session-1",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "edit-1",
          title: "Run edit_file?",
          kind: "edit",
          status: "pending",
          content: [
            {
              type: "diff",
              path,
              oldText: replace.TargetContent,
              newText: replace.ReplacementContent,
            },
          ],
          locations: [line === undefined ? { path } : { path, line }],
          rawInput,
        },
      }) satisfies EffectAcpSchema.SessionNotification;
    const running = parseToolUpdate({
      sessionId: "session-1",
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "edit-1",
        kind: "edit",
        status: "in_progress",
        title: "Running edit_file",
        locations: [{ path }],
        rawInput: { file_path: path },
      },
    }).toolCall;
    const completed = parseToolUpdate({
      sessionId: "session-1",
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "edit-1",
        status: "completed",
        rawOutput: "Tool execution",
      },
    }).toolCall;
    const preEdit = Array.from({ length: 12 }, (_, i) =>
      i === 9 ? replace.TargetContent : `line ${i + 1}`,
    ).join("\n");
    const postEdit = preEdit.replace(replace.TargetContent, replace.ReplacementContent);
    for (const [pending, readFile] of [
      [frame({ ...replace, StartLine: 5, EndLine: 12 }, 5), () => preEdit],
      [frame(replace), () => preEdit],
    ] as const) {
      let toolCall = normalizeAntigravityToolCall(parseToolUpdate(pending).toolCall, readFile);
      for (const next of [running, completed]) {
        toolCall = normalizeAntigravityToolCall(mergeToolCallState(toolCall, next), () => postEdit);
      }
      expect(toolCall.status).toBe("completed");
      expect(acpToolCallDiffPatch(toolCall.data.content)).toBe(
        `--- ${path}\n+++ ${path}\n@@ -10,1 +10,1 @@\n-const target = 10;\n+const target = 100;\n`,
      );
    }
    // Full-access edits arrive path-only; no hunk is offered instead of the tool's status text.
    let pathOnly = normalizeAntigravityToolCall(
      parseToolUpdate({
        sessionId: "session-1",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "edit-2",
          kind: "edit",
          status: "in_progress",
          title: "Running edit_file",
          locations: [{ path }],
          rawInput: { file_path: path },
        },
      }).toolCall,
    );
    pathOnly = normalizeAntigravityToolCall(mergeToolCallState(pathOnly, completed));
    expect(pathOnly.data.content).toEqual([{ type: "diff", patch: { format: "omitted" } }]);
    expect(acpToolCallDiffPatch(pathOnly.data.content)).toBeUndefined();
    // A captured patch that a later update's shared text budget cut or dropped is omitted.
    for (const patch of [{ text: "[Earlier output truncated]\n\n@@ -80,1 +80,1 @@" }, {}]) {
      const kept = normalizeAntigravityToolCall({
        toolCallId: "edit-cut",
        kind: "edit",
        status: "completed",
        data: { content: [{ type: "diff", path, patch }] },
      });
      expect(kept.data.content).toEqual([{ type: "diff", path, patch: { format: "omitted" } }]);
    }
    // A whole-file write whose old text was cut to its tail must not show the cut as deletions.
    const overwrite = normalizeAntigravityToolCall({
      toolCallId: "edit-overwrite",
      kind: "edit",
      status: "completed",
      data: {
        rawInput: { TargetFile: path, CodeContent: "one line\n" },
        content: [
          {
            type: "diff",
            path,
            oldText: "[Earlier output truncated]\n\nrow 999\n",
            newText: "one line\n",
          },
        ],
      },
    });
    expect(acpToolCallDiffPatch(overwrite.data.content)).toBeUndefined();
    // A patch too long to keep, or input cut to its tail, must not fall back to line-1 snippets.
    for (const width of [60, 120]) {
      const block = (value: string) =>
        Array.from({ length: 120 }, (_, i) => `${value} ${i} `.padEnd(width, "x")).join("\n");
      const long = {
        TargetContent: block("old"),
        ReplacementContent: block("new"),
        TargetFile: path,
      };
      const toolCall = normalizeAntigravityToolCall(
        parseToolUpdate(frame({ ...long, StartLine: 80, EndLine: 199 }, 80)).toolCall,
      );
      expect(toolCall.data.content).toMatchObject([{ patch: { format: "omitted" } }]);
      expect(acpToolCallDiffPatch(toolCall.data.content)).toBeUndefined();
    }
  });

  it.each([
    { CommandLine: "pwd", Cwd: "/one" },
    { CommandLine: "pwd", WorkingDirectory: "/one" },
    { command_line: "pwd", working_dir: "/one" },
    { commandLine: "pwd", workingDir: "/one" },
    { command: "pwd", cwd: "/one" },
  ])("handles native command input aliases: %j", (rawInput) => {
    const event = parseToolUpdate({
      ...commandStarted,
      update: { ...commandStarted.update, rawInput },
    });
    expect(normalizeAntigravityToolCall(event.toolCall)).toMatchObject({
      command: "pwd",
      detail: "pwd",
      data: { item: { command: "pwd", cwd: "/one" } },
    });
  });

  it.each([
    { field: "exit_code", code: 1 },
    { field: "exitCode", code: 2 },
  ])(
    "recovers command fields from history and marks nonzero $field as failed",
    ({ field, code }) => {
      const event = parseToolUpdate({
        ...commandCompleted,
        update: {
          ...commandCompleted.update,
          rawOutput: {
            command_line: "test -f missing.txt",
            working_dir: "/workspace",
            combined_output: "",
            [field]: code,
          },
        },
      });
      const failed = normalizeAntigravityToolCall(event.toolCall);
      expect(failed).toMatchObject({
        kind: "execute",
        status: "failed",
        command: "test -f missing.txt",
        data: { item: { cwd: "/workspace", aggregatedOutput: "", exitCode: code } },
      });
      const followUp = parseToolUpdate({
        sessionId: "session-1",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: commandCompleted.update.toolCallId,
        },
      });
      expect(
        normalizeAntigravityToolCall(mergeToolCallState(failed, followUp.toolCall)),
      ).toMatchObject({ status: "failed", data: { item: { exitCode: code } } });
    },
  );

  it("keeps zero, missing, in-progress, and non-execute exit codes from failing", () => {
    const noExitCode = parseToolUpdate({
      ...commandCompleted,
      update: {
        ...commandCompleted.update,
        rawOutput: { combined_output: "done" },
      },
    });
    expect(normalizeAntigravityToolCall(noExitCode.toolCall).status).toBe("completed");

    const inProgressNonZero = parseToolUpdate({
      ...commandStarted,
      update: {
        ...commandStarted.update,
        rawOutput: { exit_code: 1 },
      },
    });
    expect(normalizeAntigravityToolCall(inProgressNonZero.toolCall).status).toBe("inProgress");

    const nonExecuteNonZero = parseToolUpdate({
      sessionId: "session-1",
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "tool-other-1",
        kind: "other",
        status: "completed",
        rawOutput: { exit_code: 1 },
      },
    });
    expect(normalizeAntigravityToolCall(nonExecuteNonZero.toolCall).status).toBe("completed");
  });

  it.each([
    { name: "ASCII", boundary: "x", kept: "x", field: "combinedOutput" },
    { name: "split emoji", boundary: "🚀", kept: "", field: "combinedOutput" },
    { name: "split emoji (snake case)", boundary: "🚀", kept: "", field: "combined_output" },
  ])("bounds both canonical and retained raw output at $name", ({ boundary, kept, field }) => {
    const tail = `${"x".repeat(7_989)}last line\n`;
    const output = `${"output line\n".repeat(20_000)}${boundary}${tail}`;
    const expected = `[Earlier output truncated]\n\n${kept}${tail}`;
    const { combinedOutput: _combinedOutput, ...rawOutput } = commandCompleted.update.rawOutput;
    const event = parseToolUpdate({
      ...commandCompleted,
      update: {
        ...commandCompleted.update,
        rawOutput: {
          ...rawOutput,
          [field]: output,
          formatted_output: output,
        },
      },
    });
    const toolCall = normalizeAntigravityToolCall(event.toolCall);
    expect(toolCall.data).toMatchObject({
      item: { aggregatedOutput: expected },
      rawOutput: { [field]: expected },
    });
    expect(event.toolCall.data.rawOutput).toMatchObject({ [field]: expected });
    expect(JSON.stringify(toolCall).length).toBeLessThan(20_000);
    expect(JSON.stringify(event.rawPayload).length).toBeLessThan(10_000);
    expect(JSON.stringify(event.rawPayload)).not.toContain("formatted_output");
  });

  it.each([
    { name: "a command", update: commandStarted.update, outlives: true },
    {
      name: "a daemon",
      update: { ...commandStarted.update, rawInput: { CommandLine: "serve", IsDaemon: true } },
      outlives: false,
    },
    // agy 1.5.13 keeps this call in progress until the wake fires.
    {
      name: "a scheduled wake",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "call_4902666363527503248",
        status: "in_progress",
        kind: "other",
        title: "Run schedule",
        rawInput: { DurationSeconds: 30, Prompt: "Reply only with the word DONE." },
      },
      outlives: true,
    },
    {
      name: "another native tool",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "call_other",
        status: "in_progress",
        kind: "other",
        title: "Run list_dir",
        rawInput: { DirectoryPath: "/workspace" },
      },
      outlives: false,
    },
  ] satisfies ReadonlyArray<{
    name: string;
    update: EffectAcpSchema.SessionNotification["update"];
    outlives: boolean;
  }>)("knows whether $name outlives the prompt", ({ update, outlives }) => {
    const event = parseToolUpdate({ sessionId: "session-1", update });
    expect(antigravityToolOutlivesPrompt(normalizeAntigravityToolCall(event.toolCall))).toBe(
      outlives,
    );
  });

  it("removes inline images while preserving valid tool content and the local image path", () => {
    const inlineImage = "inline-image-bytes".repeat(50_000);
    const notification = {
      sessionId: "session-1",
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "image-1",
        status: "completed",
        rawOutput: { imageName: "result", imagePath: "file:///workspace/brain/result%20image.png" },
        content: [
          { type: "content", content: { type: "image", mimeType: "image/png", data: inlineImage } },
          { type: "content", content: { type: "text", text: "Saved the image." } },
          { type: "diff", path: "/workspace/note.txt", oldText: "old", newText: "new" },
        ],
      },
    } satisfies EffectAcpSchema.SessionNotification;
    const normalized = normalizeAntigravitySessionUpdate(notification);
    expect(isSessionNotification(normalized)).toBe(true);
    expect(JSON.stringify(normalized)).not.toContain("inline-image-bytes");
    expect(normalized.update).toMatchObject({
      content: [
        { type: "content", content: { type: "text", text: "Saved the image." } },
        { type: "diff", path: "/workspace/note.txt", oldText: "old", newText: "new" },
      ],
    });
    expect(normalizeAntigravityToolCall(parseToolUpdate(normalized).toolCall).data.imagePath).toBe(
      "/workspace/brain/result image.png",
    );
  });

  it("keeps bounded screenshot bytes from T3 MCP tool results", () => {
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
    const tooLarge = "A".repeat(MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH + 4);
    const notification = {
      sessionId: "session-1",
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId: "shot-1",
        status: "completed",
        rawOutput: {
          content: [
            { type: "image", mimeType: "image/png", data: png },
            { type: "image", mimeType: "image/png", data: tooLarge },
            { type: "text", text: JSON.stringify({ url: "https://example.test/" }) },
          ],
        },
        content: [
          { type: "content", content: { type: "image", mimeType: "image/png", data: png } },
        ],
      },
    } satisfies EffectAcpSchema.SessionNotification;
    const normalized = normalizeAntigravitySessionUpdate(notification);
    expect(isSessionNotification(normalized)).toBe(true);
    const update = parseToolUpdate(normalized).toolCall.data;
    expect(toolOutputImages(update.rawOutput)).toEqual([
      { mimeType: "image/png", data: png },
      { mimeType: "image/png" },
    ]);
    expect(normalized.update).toMatchObject({
      content: [{ type: "content", content: { type: "image", mimeType: "image/png", data: png } }],
    });
  });
  it.each([
    ["/workspace/result.png", "/workspace/result.png"],
    ["C:\\work\\result.png", "C:\\work\\result.png"],
    ["file:///C:/work/result.png", "C:/work/result.png"],
    ["https://example.com/result.png", undefined],
    ["file://another-host/result.png", undefined],
    ["data:image/png;base64,AAAA", undefined],
  ])("only promotes local image references: %s", (imagePath, expected) => {
    const toolCall = normalizeAntigravityToolCall({
      toolCallId: "image-1",
      data: { rawOutput: { imagePath } },
    });
    expect(toolCall.data.imagePath).toBe(expected);
  });

  const changesBeyondSizeLimits: ReadonlyArray<{
    readonly part: string;
    readonly update: Pick<EffectAcpSchema.ToolCallUpdate, "content" | "rawInput">;
  }> = [
    {
      part: "a diff after others whose text uses up the size limit",
      update: {
        content: [
          ...Array.from({ length: 5 }, (_, index) => ({
            type: "diff" as const,
            path: `/workspace/a${index}.ts`,
            newText: "a".repeat(9_000),
          })),
          { type: "diff", path: "/elsewhere/b.ts", newText: "b" },
        ],
      },
    },
    {
      part: "a raw input path after text that uses up the size limit",
      update: {
        rawInput: {
          first: "a".repeat(8_000),
          parts: Array.from({ length: 8 }, () => "a".repeat(8_000)),
          file_path: "/elsewhere/b.ts",
        },
      },
    },
  ];
  it.each(changesBeyondSizeLimits)(
    "keeps every path a file change names, or none: $part",
    ({ update }) => {
      const notification: EffectAcpSchema.SessionNotification = {
        sessionId: "session-1",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "edit-1",
          title: "Edit files",
          kind: "edit",
          status: "pending",
          ...update,
        },
      };
      const sent = acpChangedPathsOfToolCall(update);
      const normalized = normalizeAntigravitySessionUpdate(notification).update;
      if (normalized.sessionUpdate !== "tool_call_update") {
        return expect.unreachable("a tool call update stays one");
      }
      const kept = acpChangedPathsOfToolCall(normalized);
      expect(sent).not.toBe("unknown");
      if (kept !== "unknown") expect(kept).toEqual(sent);
    },
  );

  it("bounds nested tool data and drops image blobs and data URLs", () => {
    const payload = sanitizeAntigravityToolPayload({
      rawOutput: {
        text: "a".repeat(100_000),
        result: { mimeType: "image/png", blob: "image-blob".repeat(100_000) },
        image: { type: "image", data: "inline-image".repeat(100_000) },
        uri: "data:image/png;base64,inline-data-url",
      },
    });
    const serialized = JSON.stringify(payload);
    expect(serialized.length).toBeLessThan(9_000);
    expect(serialized).not.toContain("image-blob");
    expect(serialized).not.toContain("inline-image");
    expect(serialized).not.toContain("inline-data-url");

    // Leave three UTF-16 units for the retained output.
    const padding = Object.fromEntries(
      Array.from({ length: 7 }, (_, index) => [index, "x".repeat(8_000)]),
    );
    expect(
      sanitizeAntigravityToolPayload({
        rawOutput: { ...padding, tail: "x".repeat(7_997) },
        item: { aggregatedOutput: "🚀ok" },
      }),
    ).toMatchObject({ item: { aggregatedOutput: "[Earlier output truncated]\n\nok" } });
  });

  it("normalizes Antigravity's bare Searched web search calls without reclassifying file searches", () => {
    const queryOnly = normalizeAntigravityToolCall(
      parseToolUpdate({
        sessionId: "session-1",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "web-1",
          title: "Searched",
          kind: "search",
          status: "completed",
          rawInput: { query: '"poteto" verification CLI headless browser agent' },
        },
      }).toolCall,
    );
    expect(queryOnly.title).toBe("Web search");
    expect(queryOnly.data.title).toBe("Web search");

    const withDomain = normalizeAntigravityToolCall(
      parseToolUpdate({
        sessionId: "session-1",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "web-2",
          title: "Searched",
          kind: "search",
          status: "completed",
          rawInput: { domain: "x.com", query: "poteto status 2094457600259842065" },
        },
      }).toolCall,
    );
    expect(withDomain.title).toBe("Web search");
    expect(withDomain.data.title).toBe("Web search");

    const started = normalizeAntigravityToolCall(
      parseToolUpdate({
        sessionId: "session-1",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "web-3",
          title: "Running search_web",
          kind: "search",
          status: "in_progress",
          rawInput: { query: "top story on Hacker News" },
        },
      }).toolCall,
    );
    const completed = normalizeAntigravityToolCall(
      mergeToolCallState(
        started,
        parseToolUpdate({
          sessionId: "session-1",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "web-3",
            title: "Searched",
            status: "completed",
          },
        }).toolCall,
      ),
    );
    expect(completed.title).toBe("Web search");
    expect(completed.data.title).toBe("Web search");

    const withPath = normalizeAntigravityToolCall(
      parseToolUpdate({
        sessionId: "session-1",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "file-1",
          title: "Searched",
          kind: "search",
          status: "completed",
          rawInput: { query: "TODO", path: "apps/web" },
        },
      }).toolCall,
    );
    expect(withPath.data.title).toBe("Searched");

    const withLocation = normalizeAntigravityToolCall(
      parseToolUpdate({
        sessionId: "session-1",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "file-2",
          title: "Searched",
          kind: "search",
          status: "completed",
          rawInput: { query: "README.md" },
          locations: [{ path: "README.md" }],
        },
      }).toolCall,
    );
    expect(withLocation.data.title).toBe("Searched");

    const grepQueryOnly = normalizeAntigravityToolCall(
      parseToolUpdate({
        sessionId: "session-1",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "file-3",
          title: "Grep",
          kind: "search",
          status: "completed",
          rawInput: { query: "TODO" },
        },
      }).toolCall,
    );
    expect(grepQueryOnly.data.title).toBe("Grep");

    const invalidDomain = normalizeAntigravityToolCall(
      parseToolUpdate({
        sessionId: "session-1",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "file-4",
          title: "Searched",
          kind: "search",
          status: "completed",
          rawInput: { query: "news", domain: 42 },
        },
      }).toolCall,
    );
    expect(invalidDomain.data.title).toBe("Searched");

    const blankQuery = normalizeAntigravityToolCall(
      parseToolUpdate({
        sessionId: "session-1",
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "file-5",
          title: "Searched",
          kind: "search",
          status: "completed",
          rawInput: { query: "   " },
        },
      }).toolCall,
    );
    expect(blankQuery.data.title).toBe("Searched");
  });
});

describe("Antigravity served reads", () => {
  const flush = (reads: ReturnType<typeof makeAntigravityReadRepair>, toolCallId: string) =>
    reads.repair({
      sessionId: "session-1",
      update: {
        sessionUpdate: "tool_call_update",
        toolCallId,
        status: "failed",
        rawOutput: "Tool execution failed",
      },
    }).update;

  it("credits a read T3 served before the agent announced it", () => {
    const reads = makeAntigravityReadRepair();
    reads.attempted("/repo/a.ts", true);
    const announced = reads.repair({
      sessionId: "session-1",
      update: {
        sessionUpdate: "tool_call",
        toolCallId: "call_late",
        title: "Running client_view_file",
        kind: "read",
        status: "in_progress",
        locations: [{ path: "/repo/a.ts" }],
      },
    });
    expect(announced.update).toMatchObject({ status: "completed" });
    expect(flush(reads, "call_late")).toEqual({
      sessionUpdate: "tool_call_update",
      toolCallId: "call_late",
      status: "completed",
    });
  });

  it("drops agy's toolSummary from T3 MCP call arguments only", () => {
    const t3Call = normalizeAntigravityToolCall(
      parseToolUpdate(
        normalizeAntigravitySessionUpdate({
          sessionId: "session-1",
          update: {
            sessionUpdate: "tool_call",
            toolCallId: "call_t3_send",
            title: "Run mcp_t3-code_send_to_user",
            kind: "other",
            status: "in_progress",
            rawInput: { message: "Hello", toolSummary: "Send greeting" },
          },
        }),
      ).toolCall,
    );
    expect(t3Call.data.rawInput).toEqual({ message: "Hello" });

    const foreignCall = normalizeAntigravityToolCall(
      parseToolUpdate({
        sessionId: "session-1",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "call_other",
          title: "Run mcp_other_send_to_user",
          kind: "other",
          status: "in_progress",
          rawInput: { message: "Hello", toolSummary: "Send greeting" },
        },
      }).toolCall,
    );
    expect(foreignCall.data.rawInput).toEqual({ message: "Hello", toolSummary: "Send greeting" });
  });
});

describe("Antigravity forwarded child tool updates", () => {
  it("classifies forwarded child tool updates and ignores them in plans and steer boundaries", () => {
    const root = "11111111-2222-4333-8444-555555555555";
    const child = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const nested = "ffffffff-0000-4111-8222-333333333333";

    expect(
      isAntigravityForwardedChildToolUpdate({
        sessionId: root,
        update: { sessionUpdate: "tool_call", toolCallId: `${child}:call_1`, title: "Read" },
      }),
    ).toBe(true);
    expect(
      isAntigravityForwardedChildToolUpdate({
        sessionId: root,
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: `${child}:${nested}:call_2`,
          status: "completed",
        },
      }),
    ).toBe(true);
    expect(
      isAntigravityForwardedChildToolUpdate({
        sessionId: root,
        update: {
          sessionUpdate: "tool_call_content_chunk",
          toolCallId: `${child}:call_1`,
          content: { type: "content", content: { type: "text", text: "chunk" } },
        },
      }),
    ).toBe(true);

    for (const toolCallId of [
      `${root}:call_1`,
      `${root.toUpperCase()}:call_1`,
      "call_1",
      "trajectory:4",
      `${child}:`,
      `${child}:   `,
    ]) {
      expect(
        isAntigravityForwardedChildToolUpdate({
          sessionId: root,
          update: { sessionUpdate: "tool_call", toolCallId, title: "Run" },
        }),
      ).toBe(false);
    }
    expect(
      isAntigravityForwardedChildToolUpdate({
        sessionId: root,
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "hello" },
        },
      }),
    ).toBe(false);

    const plans = makeAntigravityUpdateStepsPlans();
    const childSteps: EffectAcpSchema.SessionNotification = {
      sessionId: root,
      update: {
        sessionUpdate: "tool_call",
        toolCallId: `${child}:steps_1`,
        title: "Run update_steps",
        kind: "other",
        rawInput: { steps: [{ title: "Child step", status: "in_progress" }] },
      },
    };
    expect(plans(childSteps)).toEqual(childSteps);

    const boundary = createAntigravityPromptSteerBoundary();
    expect(
      boundary.onPermissionRequest?.({
        request: {
          sessionId: root,
          toolCall: { toolCallId: `${child}:perm_1`, title: "Run cmd", kind: "execute" },
          options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
        },
        hasPendingSteers: true,
        hasCompletedPreSteerReply: true,
        isKnownToolCall: false,
      }),
    ).toBe("none");
    expect(
      boundary.onSteerQueued({
        previousPromptSettled: true,
        hasPendingSteers: false,
        hasAssistantReply: true,
      }),
    ).toBe("finalize_prior_reply");
  });
});
