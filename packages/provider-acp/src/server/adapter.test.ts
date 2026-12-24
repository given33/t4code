import { describe, expect, it } from "vite-plus/test";

import { McpServerName } from "@t3tools/contracts/agentTools";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import {
  acpChunkContinuesUnnamedText,
  acpClassifyUnnamedTextBoundaryForTool,
  acpMcpContext,
} from "./adapter.ts";

describe("acpMcpContext", () => {
  it("reaches gateway-routed servers over the stdio bridge when the agent takes no HTTP", () => {
    const endpoint = "http://127.0.0.1:3773/mcp";
    const context = acpMcpContext(
      {
        environmentId: EnvironmentId.make("environment"),
        threadId: ThreadId.make("thread"),
        providerSessionId: "session",
        providerInstanceId: ProviderInstanceId.make("fx"),
        endpoint,
        authorizationHeader: "Bearer session",
        browserToolsAvailable: false,
        tools: {
          servers: [
            {
              name: McpServerName.make("notes"),
              transport: {
                type: "http",
                url: `${endpoint}/up/notes`,
                headers: [{ name: "Authorization", value: "Bearer session", sensitive: true }],
              },
            },
          ],
          disabledSkills: [],
          fingerprint: "",
        },
      },
      { command: "/usr/bin/t3", entrypoint: undefined },
      true,
      undefined,
      undefined,
    );
    const bridged = context.servers.find((server) => server.name === "notes");
    expect(bridged).toMatchObject({
      command: "/usr/bin/t3",
      env: expect.arrayContaining([
        { name: "T3_ACP_MCP_ENDPOINT", value: `${endpoint}/up/notes` },
        { name: "T3_ACP_MCP_AUTHORIZATION", value: "Bearer session" },
      ]),
    });
    // An agent that takes HTTP gets the gateway address directly.
    expect(context.httpServers.find((server) => server.name === "notes")).toMatchObject({
      type: "http",
      url: `${endpoint}/up/notes`,
    });
  });
});

describe("acpClassifyUnnamedTextBoundaryForTool", () => {
  it("keeps unnamed text open when mid-token, mid-inline-code, or inside unclosed Markdown", () => {
    expect(
      acpClassifyUnnamedTextBoundaryForTool(
        "Permissions (config `umask 027` app `0750` & keyring `0",
      ),
    ).toBe("open");
    expect(acpClassifyUnnamedTextBoundaryForTool("Use ``git status`` and ``npm test")).toBe("open");
    expect(acpClassifyUnnamedTextBoundaryForTool("Look at `foo.")).toBe("open");
    expect(
      acpClassifyUnnamedTextBoundaryForTool("Here is the script:\n```bash\necho 'done.'\n"),
    ).toBe("open");
    expect(acpClassifyUnnamedTextBoundaryForTool("2. **Surface 1 (")).toBe("open");
    expect(acpClassifyUnnamedTextBoundaryForTool("See [the guide](https://example.com")).toBe(
      "open",
    );
    expect(acpClassifyUnnamedTextBoundaryForTool("The script configures ")).toBe("open");
    expect(acpClassifyUnnamedTextBoundaryForTool("Step 1 finished. ")).toBe("open");
    expect(acpClassifyUnnamedTextBoundaryForTool("First, inspect bootstrap,")).toBe("open");
    expect(acpClassifyUnnamedTextBoundaryForTool("   ")).toBe("open");
  });

  it("closes unnamed text at clean sentence and block boundaries", () => {
    expect(acpClassifyUnnamedTextBoundaryForTool("Let me check the config file.")).toBe("close");
    expect(acpClassifyUnnamedTextBoundaryForTool("Inspecting the files:")).toBe("close");
    expect(acpClassifyUnnamedTextBoundaryForTool("Should I run the suite?")).toBe("close");
    expect(acpClassifyUnnamedTextBoundaryForTool("Running the tests!")).toBe("close");
    expect(acpClassifyUnnamedTextBoundaryForTool("Let me check `config.json`.")).toBe("close");
    expect(acpClassifyUnnamedTextBoundaryForTool("Checking (quick pass).")).toBe("close");
    expect(acpClassifyUnnamedTextBoundaryForTool("**Checking config.**")).toBe("close");
    expect(acpClassifyUnnamedTextBoundaryForTool("Use \\`escaped\\` ticks.")).toBe("close");
    expect(
      acpClassifyUnnamedTextBoundaryForTool("Here is the script:\n```bash\necho ok\n```\n"),
    ).toBe("close");
    expect(acpClassifyUnnamedTextBoundaryForTool("Summary:\n- item 1\n- item 2\n")).toBe("close");
  });

  it("defers ambiguous word or table boundaries until the next chunk arrives", () => {
    expect(acpClassifyUnnamedTextBoundaryForTool("Checking the conf")).toBe("defer");
    expect(acpClassifyUnnamedTextBoundaryForTool("Checking")).toBe("defer");
    expect(acpClassifyUnnamedTextBoundaryForTool("Check `config.json`")).toBe("defer");
    expect(acpClassifyUnnamedTextBoundaryForTool("| a | b |\n|---|---|\n| 1 | x |\n")).toBe(
      "defer",
    );
  });
});

describe("acpChunkContinuesUnnamedText", () => {
  it("recognizes mid-word, mid-sentence, and table continuations vs fresh replies", () => {
    expect(acpChunkContinuesUnnamedText("Checking the conf", "ig file.")).toBe(true);
    expect(acpChunkContinuesUnnamedText("The script sets umask", " 027.")).toBe(true);
    expect(acpChunkContinuesUnnamedText("Check `config.json`", ", then restart.")).toBe(true);
    expect(acpChunkContinuesUnnamedText("Check foo", "-bar")).toBe(true);
    expect(acpChunkContinuesUnnamedText("| a | b |\n|---|---|\n| 1 | x |\n", "| 2 | y |\n")).toBe(
      true,
    );
    expect(acpChunkContinuesUnnamedText("| a | b |\n|---|---|\n| 1 | x |", "\n| 2 | y |")).toBe(
      true,
    );

    expect(acpChunkContinuesUnnamedText("Checking", "Found the issue.")).toBe(false);
    expect(acpChunkContinuesUnnamedText("Checking", "- First finding")).toBe(false);
    expect(acpChunkContinuesUnnamedText("Checking", "## Summary")).toBe(false);
    expect(acpChunkContinuesUnnamedText("Checking", "\nDone.")).toBe(false);
    expect(acpChunkContinuesUnnamedText("| a | b |\n|---|---|\n| 1 | x |\n", "Next section.")).toBe(
      false,
    );
  });
});
