// oxlint-disable effecttsgo/node-builtin-import -- Unit test covering standalone plain-Node CLI script.
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";
import {
  classifyVerifyTier,
  collectVerifyPlan,
  detectCheckChangedCache,
  formatEvidenceBlock,
  parseVitestPassedCount,
} from "./t4-verify.ts";

const repoRoot = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");

describe("t4-verify", () => {
  it("classifies docs-only, server-layer, ui-surface, and standard tiers", () => {
    expect(classifyVerifyTier(["AGENTS.md", "docs/t4/README.md"])).toBe("docs-only");
    expect(classifyVerifyTier(["apps/server/src/t4/T4Services.ts"])).toBe("server-layer");
    expect(classifyVerifyTier(["apps/web/src/components/Chat.tsx"])).toBe("ui-surface");
    expect(classifyVerifyTier(["packages/shared/src/path.ts"])).toBe("standard");
  });

  it("plans governance tests and manual surface reminders cleanly", () => {
    const docsPlan = collectVerifyPlan(repoRoot, ["docs/t4/README.md"]);
    expect(docsPlan.runCheckChanged).toBe(false);
    expect(docsPlan.runPrecommitLint).toBe(true);
    expect(docsPlan.manualSurfaceReminder).toBe("None");

    const uiPlan = collectVerifyPlan(repoRoot, [
      "apps/web/src/t4-overrides.css",
      "apps/mobile/src/features/threads/ThreadDetailScreen.tsx",
    ]);
    expect(uiPlan.tier).toBe("ui-surface");
    expect(uiPlan.runCheckChanged).toBe(true);
    expect(uiPlan.manualSurfaceReminder).toContain("Web/Desktop via test-t3-app");
    expect(uiPlan.manualSurfaceReminder).toContain("Mobile via test-t3-mobile");

    const layerPlan = collectVerifyPlan(repoRoot, ["apps/server/src/server.ts"]);
    expect(layerPlan.runServerLayerProbe).toBe(true);
  });

  it("detects cached check:changed output and formats verification evidence distinctly", () => {
    expect(
      detectCheckChangedCache("Nothing changed since the last passing run.\n  cache: hit"),
    ).toBe(true);
    expect(detectCheckChangedCache("> vp format  pass  0.3s")).toBe(false);
    expect(parseVitestPassedCount("Tests  12 passed (12)")).toBe("12 passed");

    const plan = collectVerifyPlan(repoRoot, ["docs/t4/README.md"]);
    const block = formatEvidenceBlock({
      headSha: "abcdef1234",
      dirty: true,
      plan,
      steps: [
        { name: "check:t4-precommit", status: "EXECUTED", exitCode: 0, durationSec: 0.4 },
        { name: "check:changed --compact", status: "CACHED", exitCode: 0, durationSec: 0.2 },
      ],
    });
    expect(block).toContain("### T4 Verification Evidence");
    expect(block).toContain("`EXECUTED`");
    expect(block).toContain("`CACHED`");
    expect(block).toContain("`abcdef1234`");
  });
});
