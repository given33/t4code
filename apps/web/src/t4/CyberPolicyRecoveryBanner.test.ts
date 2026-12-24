import { CheckpointId, CheckpointScopeId, RunId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";
import { cyberPolicyRecoveryBannerItem } from "./CyberPolicyRecoveryBanner";

describe("cyberPolicyRecoveryBannerItem", () => {
  it("builds a warning banner with revert guidance when conversation rollback is available", () => {
    const item = cyberPolicyRecoveryBannerItem({
      runId: RunId.make("run-61"),
      fallbackOptions: [
        {
          selection: { instanceId: ProviderInstanceId.make("antigravity"), model: "gemini-4-neon" },
          providerLabel: "Antigravity",
          modelLabel: "Gemini 4 Neon",
          driver: ProviderDriverKind.make("antigravity"),
          isCrossProvider: true,
        },
      ],
      revertTarget: {
        targetTurnCount: 59,
        checkpointId: CheckpointId.make("cp-59"),
        scopeId: CheckpointScopeId.make("scope-root"),
        flaggedRunCount: 2,
        restorePrompt: "",
      },
      canSwitchModel: true,
      canRevert: true,
      disabled: false,
      onSwitchAndContinue: async () => undefined,
      onRevertFlaggedTurns: async () => undefined,
      onDismiss: () => undefined,
    });

    expect(item.id).toBe("cyber-policy-recovery:run-61");
    expect(item.variant).toBe("warning");
    expect(item.group).toBe("attention");
    expect(item.title).toBe("Blocked by OpenAI safety policy");
    expect(String(item.description)).toContain("keeps local file edits");
  });

  it("omits revert guidance when conversation rollback is unavailable", () => {
    const item = cyberPolicyRecoveryBannerItem({
      runId: RunId.make("run-62"),
      fallbackOptions: [],
      revertTarget: null,
      canSwitchModel: false,
      canRevert: false,
      disabled: false,
      onSwitchAndContinue: async () => undefined,
      onRevertFlaggedTurns: async () => undefined,
      onDismiss: () => undefined,
    });

    expect(String(item.description)).not.toContain("keeps local file edits");
  });
});
