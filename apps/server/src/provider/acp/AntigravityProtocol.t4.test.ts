import { describe, expect, it } from "vite-plus/test";
import type * as EffectAcpSchema from "effect-acp/compat";
import {
  mergeToolCallState,
  parseSessionUpdateEvent,
} from "@t3tools/provider-acp/server/runtimeModel";
import { normalizeAntigravitySessionUpdate } from "./AntigravityProtocol.ts";
import {
  extractAntigravityElicitationForm,
  normalizeAntigravityToolCall,
} from "./t4/antigravityProtocol.ts";
function parseToolUpdate(notification: EffectAcpSchema.SessionNotification) {
  const result = parseSessionUpdateEvent(normalizeAntigravitySessionUpdate(notification));
  const event = result.events[0];
  if (event?._tag !== "ToolCallUpdated") {
    throw new Error("Expected a tool update.");
  }
  return event;
}

describe("Antigravity native questions and web search", () => {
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
        required: true,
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
        required: true,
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
        required: true,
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
