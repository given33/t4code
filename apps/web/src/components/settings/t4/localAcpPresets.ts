import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";
import { msg, type M } from "gt-react";

export interface LocalAcpPreset {
  readonly id: string;
  readonly name: string;
  readonly commandPath: string;
  readonly commandArgs: ReadonlyArray<string>;
  readonly commandPreview: string;
  readonly description: Parameters<M>[0];
  readonly keywords: ReadonlyArray<string>;
}

export const DEEPSEEK_HARNESS_LOCAL_ACP_PRESET: LocalAcpPreset = {
  id: "deepseek-harness",
  name: "DeepSeek Harness",
  commandPath: "dsh",
  commandArgs: ["--profile", "acp"],
  commandPreview: "dsh --profile acp",
  description: msg("Pre-fills the local DeepSeek Harness ACP command."),
  keywords: ["deepseek", "deepseek harness", "dsh", "harness", "local acp"],
};

export const LOCAL_ACP_PRESETS: ReadonlyArray<LocalAcpPreset> = [DEEPSEEK_HARNESS_LOCAL_ACP_PRESET];

function normalizeCommandBasename(commandPath: string): string {
  const leaf = commandPath.trim().split(/[\\/]/u).at(-1) ?? "";
  return leaf.replace(/\.(?:cmd|exe|bat)$/iu, "").toLowerCase();
}

export function matchesLocalAcpPreset(preset: LocalAcpPreset, query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) return true;
  const haystacks = [preset.name, preset.commandPath, preset.commandPreview, ...preset.keywords];
  return haystacks.some((value) => value.toLowerCase().includes(normalized));
}

export function matchingLocalAcpPresets(query: string): ReadonlyArray<LocalAcpPreset> {
  return LOCAL_ACP_PRESETS.filter((preset) => matchesLocalAcpPreset(preset, query));
}

export function isConfiguredLocalAcpPreset(
  instances: Readonly<Record<string, Pick<ProviderInstanceConfig, "driver" | "config">>>,
  preset: LocalAcpPreset,
): boolean {
  const expected = normalizeCommandBasename(preset.commandPath);
  return Object.values(instances).some((instance) => {
    if (
      instance.driver !== "acpRegistry" ||
      !instance.config ||
      typeof instance.config !== "object"
    ) {
      return false;
    }
    const config = instance.config as Record<string, unknown>;
    if (config.source !== "local" || typeof config.commandPath !== "string") {
      return false;
    }
    return normalizeCommandBasename(config.commandPath) === expected;
  });
}

export function buildLocalAcpPresetConfig(preset: LocalAcpPreset): Record<string, unknown> {
  return {
    source: "local",
    commandPath: preset.commandPath,
    commandArgs: [...preset.commandArgs],
  };
}
