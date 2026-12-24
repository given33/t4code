import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  localAcpBrandIconUrlForCommandPath,
  resolveLocalAcpBrandIcon,
} from "@t3tools/shared/providerBrandIcons";
import { describe, expect, it } from "vite-plus/test";

import {
  buildLocalAcpPresetConfig,
  DEEPSEEK_HARNESS_LOCAL_ACP_PRESET,
  isConfiguredLocalAcpPreset,
  matchesLocalAcpPreset,
  matchingLocalAcpPresets,
} from "./localAcpPresets";

describe("localAcpPresets", () => {
  it("matches DeepSeek Harness for empty, brand, and CLI queries", () => {
    expect(matchesLocalAcpPreset(DEEPSEEK_HARNESS_LOCAL_ACP_PRESET, "")).toBe(true);
    expect(matchesLocalAcpPreset(DEEPSEEK_HARNESS_LOCAL_ACP_PRESET, "deepseek")).toBe(true);
    expect(matchesLocalAcpPreset(DEEPSEEK_HARNESS_LOCAL_ACP_PRESET, "DSH")).toBe(true);
    expect(matchesLocalAcpPreset(DEEPSEEK_HARNESS_LOCAL_ACP_PRESET, "--profile acp")).toBe(true);
    expect(matchesLocalAcpPreset(DEEPSEEK_HARNESS_LOCAL_ACP_PRESET, "gemini")).toBe(false);
    expect(matchingLocalAcpPresets("deepseek")).toEqual([DEEPSEEK_HARNESS_LOCAL_ACP_PRESET]);
    expect(matchingLocalAcpPresets("unrelated")).toEqual([]);
  });

  it("builds a fresh local ACP config for dsh --profile acp", () => {
    const config = buildLocalAcpPresetConfig(DEEPSEEK_HARNESS_LOCAL_ACP_PRESET);
    expect(config).toEqual({
      source: "local",
      commandPath: "dsh",
      commandArgs: ["--profile", "acp"],
    });
    (config.commandArgs as string[]).push("--extra");
    expect(DEEPSEEK_HARNESS_LOCAL_ACP_PRESET.commandArgs).toEqual(["--profile", "acp"]);
  });

  it("detects configured dsh local ACP instances across platform paths", () => {
    const acp = ProviderDriverKind.make("acpRegistry");
    expect(
      isConfiguredLocalAcpPreset(
        {
          one: { driver: acp, config: { source: "local", commandPath: "dsh" } },
        },
        DEEPSEEK_HARNESS_LOCAL_ACP_PRESET,
      ),
    ).toBe(true);
    expect(
      isConfiguredLocalAcpPreset(
        {
          one: { driver: acp, config: { source: "local", commandPath: "/opt/homebrew/bin/dsh" } },
        },
        DEEPSEEK_HARNESS_LOCAL_ACP_PRESET,
      ),
    ).toBe(true);
    expect(
      isConfiguredLocalAcpPreset(
        {
          one: { driver: acp, config: { source: "local", commandPath: "C:\\tools\\DSH.EXE" } },
        },
        DEEPSEEK_HARNESS_LOCAL_ACP_PRESET,
      ),
    ).toBe(true);
    expect(
      isConfiguredLocalAcpPreset(
        {
          one: { driver: acp, config: { agentId: "dsh" } },
          two: { driver: acp, config: { source: "local", commandPath: "other-acp" } },
        },
        DEEPSEEK_HARNESS_LOCAL_ACP_PRESET,
      ),
    ).toBe(false);
  });

  it("resolves the bundled DeepSeek brand icon for dsh local ACP commands and labels", () => {
    expect(localAcpBrandIconUrlForCommandPath("dsh")).toBe("t4-brand:deepseek");
    expect(localAcpBrandIconUrlForCommandPath("/Users/Ethan/.local/bin/dsh")).toBe(
      "t4-brand:deepseek",
    );
    expect(localAcpBrandIconUrlForCommandPath("C:\\tools\\DSH.EXE")).toBe("t4-brand:deepseek");
    expect(localAcpBrandIconUrlForCommandPath("other-acp")).toBeNull();

    expect(resolveLocalAcpBrandIcon({ iconUrl: "t4-brand:deepseek" })?.id).toBe("deepseek");
    expect(resolveLocalAcpBrandIcon({ commandPath: "/opt/homebrew/bin/dsh" })?.id).toBe("deepseek");
    expect(resolveLocalAcpBrandIcon({ displayName: "DeepSeek Harness" })?.id).toBe("deepseek");
    expect(resolveLocalAcpBrandIcon({ displayName: "DSH Work" })?.id).toBe("deepseek");
    expect(
      resolveLocalAcpBrandIcon({
        iconUrl: "https://cdn.agentclientprotocol.com/registry/v1/latest/kilo.svg",
        displayName: "Custom Local ACP",
      }),
    ).toBeNull();
  });
});
