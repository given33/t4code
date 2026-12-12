import type {
  McpServerStatus as ClaudeMcpServerStatus,
  SDKControlGetContextUsageResponse,
} from "@anthropic-ai/claude-agent-sdk";
import {
  type ProviderContextBreakdown,
  type ProviderContextCategory,
  type ProviderContextCategoryId,
  ProviderMcpControlError,
  type ProviderMcpServerEntry,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type { ClaudeAgentSdkQuerySession } from "../ClaudeAdapterV2.ts";

export const CLAUDE_CONTEXT_CATEGORY_IDS = new Set<ProviderContextCategoryId>([
  "system_prompt",
  "system_tools",
  "mcp_tools",
  "mcp_instructions",
  "mcp_tools_deferred",
  "system_tools_deferred",
  "custom_agents",
  "memory_files",
  "skills",
  "messages",
  "autocompact_buffer",
  "compact_buffer",
  "free_space",
  "other",
]);

function normalizeClaudeCategoryId(id: string | undefined): ProviderContextCategoryId | undefined {
  if (id === undefined) return undefined;
  return CLAUDE_CONTEXT_CATEGORY_IDS.has(id as ProviderContextCategoryId)
    ? (id as ProviderContextCategoryId)
    : "other";
}

function toClaudeNonNegInt(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

function toClaudePositiveIntOrNull(value: number | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : null;
}

export function toClaudeContextBreakdown(
  raw: SDKControlGetContextUsageResponse,
): ProviderContextBreakdown {
  const maxTokens =
    toClaudePositiveIntOrNull(raw.rawMaxTokens) ?? toClaudePositiveIntOrNull(raw.maxTokens);
  const totalTokens = toClaudeNonNegInt(raw.totalTokens);
  const percentage = Number.isFinite(raw.percentage)
    ? Math.round(Math.max(0, raw.percentage) * 10) / 10
    : maxTokens !== null
      ? Math.round((totalTokens / maxTokens) * 1000) / 10
      : null;
  const categories: ProviderContextCategory[] = [];
  for (const cat of raw.categories ?? []) {
    const name = cat.name.trim();
    if (name.length === 0) continue;
    const id = normalizeClaudeCategoryId(cat.id);
    categories.push({
      ...(id === undefined ? {} : { id }),
      name,
      tokens: toClaudeNonNegInt(cat.tokens),
      kind: cat.kind,
    });
  }
  const mcpTools = (raw.mcpTools ?? [])
    .map((tool) => {
      const name = tool.name.trim();
      const serverName = tool.serverName.trim();
      if (name.length === 0 || serverName.length === 0) return null;
      return {
        name,
        serverName,
        tokens: toClaudeNonNegInt(tool.tokens),
        ...(tool.isLoaded === undefined ? {} : { isLoaded: tool.isLoaded }),
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  const memoryFiles = (raw.memoryFiles ?? [])
    .map((file) => {
      const filePath = file.path.trim();
      const type = file.type.trim() || "Project";
      if (filePath.length === 0) return null;
      return {
        path: filePath,
        type,
        tokens: toClaudeNonNegInt(file.tokens),
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  const skills = (raw.skills?.skillFrontmatter ?? [])
    .map((skill) => {
      const name = skill.name.trim();
      const source = skill.source.trim() || "user";
      if (name.length === 0) return null;
      const skillPath = skill.path?.trim();
      const pluginName = skill.pluginName?.trim();
      return {
        name,
        source,
        ...(skillPath ? { path: skillPath } : {}),
        ...(pluginName ? { pluginName } : {}),
        tokens: toClaudeNonNegInt(skill.tokens),
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  const model = raw.model?.trim();
  return {
    source: "provider",
    ...(model ? { model } : {}),
    totalTokens,
    maxTokens,
    percentage,
    autoCompactThreshold: toClaudePositiveIntOrNull(raw.autoCompactThreshold),
    isAutoCompactEnabled: raw.isAutoCompactEnabled,
    categories,
    mcpTools,
    memoryFiles,
    skills,
  };
}

export function toClaudeMcpServerEntries(
  statuses: ReadonlyArray<ClaudeMcpServerStatus>,
): ReadonlyArray<ProviderMcpServerEntry> {
  const entries: ProviderMcpServerEntry[] = [];
  for (const status of statuses) {
    const name = status.name.trim();
    if (name.length === 0) continue;
    // Every claude.ai catalog connector the user never linked reports needs-auth.
    if (status.scope === "claudeai" && status.status === "needs-auth") continue;
    const tools = (status.tools ?? [])
      .map((tool) => {
        const toolName = tool.name.trim();
        if (toolName.length === 0) return null;
        return {
          name: toolName,
          ...(typeof tool.description === "string" && tool.description.trim().length > 0
            ? { description: tool.description.trim().slice(0, 200) }
            : {}),
        };
      })
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
    const scope = status.scope?.trim();
    const source = status.source?.trim();
    const rawError = status.error?.trim();
    const error = rawError
      ? rawError.replace(/Bearer\s+\S+/gi, "Bearer [redacted]").slice(0, 300)
      : undefined;
    entries.push({
      name,
      status: status.status,
      toolCount: tools.length,
      ...(tools.length > 0 ? { tools } : {}),
      ...(scope ? { scope } : {}),
      ...(source ? { source } : {}),
      ...(error ? { error } : {}),
      canReconnect: true,
      canToggle: name !== "t3-code" && source !== "sdk",
      canSignIn: status.status === "needs-auth",
    });
  }
  return entries;
}

const EMPTY_INSPECTION = { context: null, mcpServers: [] };

export const inspectClaudeQuery = Effect.fn("ClaudeThreadInspector.inspect")(function* (
  query: ClaudeAgentSdkQuerySession | null,
) {
  if (query === null) return EMPTY_INSPECTION;
  const [rawContext, statuses] = yield* Effect.all(
    [
      query.getContextUsage
        ? query.getContextUsage.pipe(
            Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.succeed(null) }),
            Effect.orElseSucceed(() => null),
          )
        : Effect.succeed(null),
      query.mcpServerStatus.pipe(
        Effect.timeoutOrElse({
          duration: "4 seconds",
          orElse: () => Effect.succeed<ReadonlyArray<ClaudeMcpServerStatus>>([]),
        }),
        Effect.orElseSucceed((): ReadonlyArray<ClaudeMcpServerStatus> => []),
      ),
    ],
    { concurrency: "unbounded" },
  );
  return {
    context: rawContext === null ? null : toClaudeContextBreakdown(rawContext),
    mcpServers: toClaudeMcpServerEntries(statuses),
  };
});

export const reconnectClaudeMcpServer = (query: ClaudeAgentSdkQuerySession, server: string) =>
  query.reconnectMcpServer(server).pipe(
    Effect.tapError(Effect.logWarning),
    Effect.mapError(
      () => new ProviderMcpControlError({ server, detail: `Claude couldn't reconnect ${server}.` }),
    ),
  );

export const toggleClaudeMcpServer = (
  query: ClaudeAgentSdkQuerySession,
  server: string,
  enabled: boolean,
) =>
  query.toggleMcpServer
    ? query.toggleMcpServer(server, enabled).pipe(
        Effect.tapError(Effect.logWarning),
        Effect.mapError(
          () =>
            new ProviderMcpControlError({
              server,
              detail: enabled
                ? `Claude couldn't enable ${server}.`
                : `Claude couldn't disable ${server}.`,
            }),
        ),
      )
    : Effect.fail(
        new ProviderMcpControlError({
          server,
          detail: `This Claude session doesn't support toggling ${server}.`,
        }),
      );
