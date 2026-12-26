import type { OrchestrationV2ProviderThread } from "@t3tools/contracts/orchestrationV2";
import type {
  ProviderContextBreakdown,
  ProviderContextMcpTool,
  ProviderContextMemoryFile,
  ProviderMcpServerConnectionStatus,
  ProviderMcpServerEntry,
} from "@t3tools/contracts/provider";

function mapCodexMcpServerStatus(
  runtimeStatus: string | null | undefined,
): ProviderMcpServerConnectionStatus {
  switch (runtimeStatus) {
    case "connected":
      return "connected";
    case "authenticationRequired":
      return "needs-auth";
    case "disabled":
      return "disabled";
    case "starting":
    case "notStarted":
      return "pending";
    default:
      return "failed";
  }
}

export interface CodexMcpServerStatusEntry {
  readonly name: string;
  readonly runtimeStatus?: string | null | undefined;
  readonly tools?:
    | Readonly<Record<string, { readonly name: string; readonly description?: unknown }>>
    | null
    | undefined;
}

export function codexThreadInspection(input: {
  readonly servers: ReadonlyArray<CodexMcpServerStatusEntry>;
  readonly cwd: string | undefined;
  readonly instructionSources: ReadonlyArray<string>;
  readonly usage: OrchestrationV2ProviderThread["contextUsage"];
}) {
  const { cwd, usage } = input;
  const mcpServers: ProviderMcpServerEntry[] = [];
  const mcpTools: ProviderContextMcpTool[] = [];
  for (const entry of input.servers) {
    const name = entry.name.trim();
    if (name.length === 0) continue;
    const status = mapCodexMcpServerStatus(entry.runtimeStatus);
    const toolEntries = Object.values(entry.tools ?? {});
    const tools = toolEntries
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
      .filter((tool): tool is NonNullable<typeof tool> => tool !== null);
    for (const tool of tools) {
      mcpTools.push({
        name: tool.name,
        serverName: name,
        isLoaded: status === "connected",
      });
    }
    mcpServers.push({
      name,
      status,
      toolCount: tools.length,
      ...(tools.length > 0 ? { tools } : {}),
      canReconnect: false,
      canToggle: false,
      canSignIn: status === "needs-auth",
    });
  }
  const memoryFiles: ProviderContextMemoryFile[] = input.instructionSources
    .map((filePath) => filePath.trim())
    .filter((filePath) => filePath.length > 0)
    .map((filePath) => ({
      path: filePath,
      type: cwd && filePath.startsWith(cwd) ? "Project" : "User",
    }));
  const context: ProviderContextBreakdown | null =
    mcpTools.length > 0 || memoryFiles.length > 0 || usage !== null
      ? {
          source: "estimated",
          totalTokens: usage?.usedTokens ?? 0,
          maxTokens: usage?.maxTokens ?? null,
          percentage:
            usage?.maxTokens && usage.maxTokens > 0
              ? Math.round((usage.usedTokens / usage.maxTokens) * 1000) / 10
              : null,
          autoCompactThreshold: usage?.autoCompactThreshold ?? null,
          ...(usage?.compactsAutomatically !== undefined
            ? { isAutoCompactEnabled: usage.compactsAutomatically }
            : {}),
          categories: [],
          mcpTools,
          memoryFiles,
          skills: [],
        }
      : null;
  return { context, mcpServers };
}
