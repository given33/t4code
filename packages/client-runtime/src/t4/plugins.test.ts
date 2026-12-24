import { T4PluginId, type T4PluginInspectLocalResult } from "@t3tools/contracts/t4/plugin";
import { describe, expect, it } from "vite-plus/test";

import { canAutoApprovePluginSourceUpdate } from "./plugins.ts";

function makeInspection(
  overrides?: Partial<{
    id: string;
    execution: "data" | "exec";
    permissions: T4PluginInspectLocalResult["manifest"]["permissions"];
  }>,
): T4PluginInspectLocalResult {
  return {
    manifest: {
      manifestVersion: 1,
      id: T4PluginId.make(overrides?.id ?? "acme.doc-links"),
      name: "Acme Doc Links",
      version: "1.0.2",
      description: "Test plugin",
      execution: overrides?.execution ?? "exec",
      main: "dist/index.mjs",
      permissions: overrides?.permissions ?? {
        exec: ["doc-cli"],
        network: ["docs.example.com"],
        storage: ["cache"],
      },
      icons: { doc: "icons/doc.png" },
      contributes: {},
    },
    packageHash: "abcdef0123456789",
    sourcePath: "/tmp/acme-doc-links",
    alreadyInstalled: true,
    installedVersion: "1.0.1",
  };
}

describe("canAutoApprovePluginSourceUpdate", () => {
  const installed = {
    id: T4PluginId.make("acme.doc-links"),
    execution: "exec" as const,
    permissions: {
      exec: ["doc-cli"],
      network: ["docs.example.com"],
      storage: ["cache" as const],
    },
  };

  it("allows 1-click update when id, execution kind, and permissions match regardless of order", () => {
    expect(
      canAutoApprovePluginSourceUpdate(
        installed,
        makeInspection({
          permissions: {
            exec: ["doc-cli"],
            network: ["docs.example.com"],
            storage: ["cache"],
          },
        }),
      ),
    ).toBe(true);
  });

  it("requires re-approval when permissions expand or change", () => {
    expect(
      canAutoApprovePluginSourceUpdate(
        installed,
        makeInspection({
          permissions: {
            exec: ["doc-cli", "curl"],
            network: ["docs.example.com"],
            storage: ["cache"],
          },
        }),
      ),
    ).toBe(false);
  });

  it("requires re-approval when execution escalates from data to exec", () => {
    expect(
      canAutoApprovePluginSourceUpdate(
        { ...installed, execution: "data" },
        makeInspection({ execution: "exec" }),
      ),
    ).toBe(false);
  });

  it("requires re-approval when plugin id changes", () => {
    expect(
      canAutoApprovePluginSourceUpdate(installed, makeInspection({ id: "acme.other-plugin" })),
    ).toBe(false);
  });
});
