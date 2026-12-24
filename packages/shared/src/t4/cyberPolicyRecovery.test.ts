import { CheckpointId, CheckpointScopeId, IsoDateTime, MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";
import {
  findCyberPolicyRevertTarget,
  isCyberPolicyFailure,
  pickCyberPolicyFallbackModels,
} from "./cyberPolicyRecovery.ts";

const NOW_ISO = IsoDateTime.make("2026-12-15T07:20:00.000Z");
const SCOPE_ID = CheckpointScopeId.make("scope-root");

function makeProvider(
  overrides: Partial<ServerProvider> & {
    readonly instanceId: ProviderInstanceId;
    readonly driver: ServerProvider["driver"];
    readonly models: ServerProvider["models"];
  },
): ServerProvider {
  return {
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: NOW_ISO,
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

describe("cyberPolicyRecovery", () => {
  it("detects cyberPolicy by structured errorCode and legacy message fallback", () => {
    expect(isCyberPolicyFailure({ errorCode: "cyberPolicy", errorMessage: "blocked" })).toBe(true);
    expect(
      isCyberPolicyFailure({
        errorCode: null,
        errorMessage:
          "This content was flagged for possible cybersecurity risk. Apply for Daybreak access before retrying.",
      }),
    ).toBe(true);
    expect(
      isCyberPolicyFailure({
        errorCode: "usageLimitExceeded",
        errorMessage: "flagged for possible cybersecurity risk",
      }),
    ).toBe(false);
    expect(isCyberPolicyFailure({ errorCode: "other", errorMessage: "network error" })).toBe(false);
  });

  it("only offers ready cross-provider models, skips unauthenticated/uninstalled/blocked entries", () => {
    const providers: ReadonlyArray<ServerProvider> = [
      makeProvider({
        instanceId: ProviderInstanceId.make("codex"),
        driver: ProviderDriverKind.make("codex"),
        displayName: "Codex",
        models: [
          {
            slug: "gpt-6.3-astra",
            name: "GPT-6.3 Astra",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
          {
            slug: "gpt-6.2-astra",
            name: "GPT-6.2 Astra",
            isCustom: false,
            capabilities: null,
          },
        ],
      }),
      makeProvider({
        instanceId: ProviderInstanceId.make("claudeAgent"),
        driver: ProviderDriverKind.make("claudeAgent"),
        displayName: "Claude",
        models: [
          {
            slug: "claude-opus-5-5",
            name: "Claude Opus 5.5",
            shortName: "Opus 5.5",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
          {
            slug: "claude-sonnet-5-5",
            name: "Claude Sonnet 5.5",
            shortName: "Sonnet 5.5",
            isCustom: false,
            capabilities: null,
          },
        ],
      }),
      makeProvider({
        instanceId: ProviderInstanceId.make("antigravity"),
        driver: ProviderDriverKind.make("antigravity"),
        displayName: "Antigravity",
        models: [
          {
            slug: "gemini-4-neon",
            name: "Gemini 4 Neon",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
        ],
      }),
      makeProvider({
        instanceId: ProviderInstanceId.make("cursor"),
        driver: ProviderDriverKind.make("cursor"),
        auth: { status: "unauthenticated" },
        models: [{ slug: "cursor-model", name: "Cursor", isCustom: false, capabilities: null }],
      }),
      makeProvider({
        instanceId: ProviderInstanceId.make("pi"),
        driver: ProviderDriverKind.make("pi"),
        installed: false,
        models: [{ slug: "pi-model", name: "Pi", isCustom: false, capabilities: null }],
      }),
      makeProvider({
        instanceId: ProviderInstanceId.make("opencode"),
        driver: ProviderDriverKind.make("opencode"),
        unavailableReason: "maintenance",
        models: [{ slug: "oc-model", name: "OpenCode", isCustom: false, capabilities: null }],
      }),
    ];

    const options = pickCyberPolicyFallbackModels({
      providers,
      currentSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-6.3-astra",
      },
      isModelAllowed: (selection) => selection.model !== "claude-opus-5-5",
    });

    expect(options.map((o) => `${o.selection.instanceId}:${o.selection.model}`)).toEqual([
      "antigravity:gemini-4-neon",
      "claudeAgent:claude-sonnet-5-5",
    ]);
    expect(options.every((o) => o.isCrossProvider)).toBe(true);
    expect(options[1]?.modelLabel).toBe("Sonnet 5.5");
  });

  it("walks back across a trailing streak of cyberPolicy-blocked runs to the last clean checkpoint", () => {
    const run59 = RunId.make("run-59");
    const run60 = RunId.make("run-60");
    const run61 = RunId.make("run-61");

    const target = findCyberPolicyRevertTarget({
      runs: [
        { id: run59, ordinal: 59, status: "completed" },
        { id: run60, ordinal: 60, status: "failed" },
        { id: run61, ordinal: 61, status: "failed" },
      ],
      turnItems: [
        {
          runId: run60,
          type: "error",
          failure: {
            code: "cyberPolicy",
            message: "This content was flagged for possible cybersecurity risk.",
          },
        },
        {
          runId: run61,
          type: "user_message",
          messageId: MessageId.make("msg-61"),
          text: "什么情况",
        },
        {
          runId: run61,
          type: "error",
          failure: {
            code: "cyberPolicy",
            message: "This content was flagged for possible cybersecurity risk.",
          },
        },
      ],
      checkpointScopes: [{ id: SCOPE_ID }],
      checkpoints: [
        {
          id: CheckpointId.make("cp-59"),
          scopeId: SCOPE_ID,
          ordinalWithinScope: 59,
          appRunOrdinal: 59,
          status: "ready",
        },
        {
          id: CheckpointId.make("cp-60"),
          scopeId: SCOPE_ID,
          ordinalWithinScope: 60,
          appRunOrdinal: 60,
          status: "ready",
        },
      ],
    });
    expect(target).toEqual({
      targetTurnCount: 59,
      checkpointId: CheckpointId.make("cp-59"),
      scopeId: SCOPE_ID,
      flaggedRunCount: 2,
      restorePrompt: "",
    });
  });

  it("restores the user prompt via projection messages when structure items omit text", () => {
    const run1 = RunId.make("run-1");
    const run2 = RunId.make("run-2");
    const msg2 = MessageId.make("msg-2");
    const target = findCyberPolicyRevertTarget({
      runs: [
        { id: run1, ordinal: 1, status: "completed" },
        { id: run2, ordinal: 2, status: "failed" },
      ],
      turnItems: [
        {
          runId: run2,
          type: "user_message",
          messageId: msg2,
        },
        {
          runId: run2,
          type: "error",
          failure: {
            code: "cyberPolicy",
            message: "This content was flagged for possible cybersecurity risk.",
          },
        },
      ],
      messages: [
        {
          id: msg2,
          role: "user",
          text: "Review the spoofed approval bypass path",
        },
      ],
      checkpointScopes: [{ id: SCOPE_ID }],
      checkpoints: [
        {
          id: CheckpointId.make("cp-1"),
          scopeId: SCOPE_ID,
          ordinalWithinScope: 1,
          appRunOrdinal: 1,
          status: "ready",
        },
      ],
    });
    expect(target?.targetTurnCount).toBe(1);
    expect(target?.flaggedRunCount).toBe(1);
    expect(target?.restorePrompt).toBe("Review the spoofed approval bypass path");
  });

  it("targets the preceding active run when earlier rolled-back runs leave an ordinal gap", () => {
    const run1 = RunId.make("run-1");
    const run2 = RunId.make("run-2");
    const run3 = RunId.make("run-3");

    const target = findCyberPolicyRevertTarget({
      runs: [
        { id: run1, ordinal: 1, status: "completed" },
        { id: run2, ordinal: 2, status: "rolled_back" },
        { id: run3, ordinal: 3, status: "failed" },
      ],
      turnItems: [
        {
          runId: run3,
          type: "user_message",
          messageId: MessageId.make("msg-3"),
          text: "Continue checking the bypass path",
        },
        {
          runId: run3,
          type: "error",
          failure: {
            code: "cyberPolicy",
            message: "This content was flagged for possible cybersecurity risk.",
          },
        },
      ],
      checkpointScopes: [{ id: SCOPE_ID }],
      checkpoints: [
        {
          id: CheckpointId.make("cp-1"),
          scopeId: SCOPE_ID,
          ordinalWithinScope: 1,
          appRunOrdinal: 1,
          status: "ready",
        },
        {
          id: CheckpointId.make("cp-2-stale"),
          scopeId: SCOPE_ID,
          ordinalWithinScope: 2,
          appRunOrdinal: 2,
          status: "stale",
        },
      ],
    });

    expect(target).toEqual({
      targetTurnCount: 1,
      checkpointId: CheckpointId.make("cp-1"),
      scopeId: SCOPE_ID,
      flaggedRunCount: 1,
      restorePrompt: "Continue checking the bypass path",
    });
  });
});
