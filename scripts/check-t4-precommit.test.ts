// oxlint-disable effecttsgo/node-builtin-import -- Unit test covering standalone plain-Node CLI script.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  checkAddedLineRules,
  checkDocBudgetsAndLinks,
  runPrecommitChecks,
} from "./check-t4-precommit.ts";

function withTempRepo(fn: (dir: string) => void): void {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t4-precommit-test-"));
  try {
    NodeChildProcess.execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
    NodeChildProcess.execFileSync("git", ["config", "user.email", "test@example.invalid"], {
      cwd: dir,
    });
    NodeChildProcess.execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
    fn(dir);
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
}

describe("check-t4-precommit", () => {
  it("enforces AGENTS.md/REVIEW.md line budgets, When-to-read headers, and relative links", () => {
    withTempRepo((dir) => {
      NodeFS.mkdirSync(NodePath.join(dir, "docs/t4"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(dir, "AGENTS.md"), "line\n".repeat(101), "utf8");
      NodeFS.writeFileSync(NodePath.join(dir, "REVIEW.md"), "line\n".repeat(61), "utf8");
      NodeFS.writeFileSync(
        NodePath.join(dir, "docs/t4/guide.md"),
        "# Guide\n\nSee [missing](./nope.md).\n",
        "utf8",
      );

      const findings = checkDocBudgetsAndLinks(
        dir,
        (rel) => NodeFS.readFileSync(NodePath.join(dir, rel), "utf8"),
        ["docs/t4/guide.md"],
      );
      const rules = findings.map((f) => f.rule);
      expect(rules).toContain("doc-budget");
      expect(rules).toContain("doc-when-to-read");
      expect(rules).toContain("doc-broken-link");
      expect(findings.every((f) => f.fix.length > 0)).toBe(true);
    });
  });

  it("catches forbidden chars, raw colors, secrets, backups, and retired refs while allowing exemptions", () => {
    const middleDot = String.fromCharCode(0x00b7);
    const sparkles = String.fromCharCode(0x2728);
    const findings = checkAddedLineRules(
      ["leftover.orig", ".env.local", "apps/web/src/t4-overrides.css"],
      new Map([
        [
          "AGENTS.md",
          [
            { line: 2, text: `A ${middleDot} B` },
            { line: 3, text: `Old Bot Charters and gpt-6.2-astra` },
          ],
        ],
        ["apps/web/src/t4/Card.tsx", [{ line: 5, text: `const icon = "${sparkles}";` }]],
        [
          "apps/web/src/t4-overrides.css",
          [
            { line: 1, text: "  color: #ff00aa;" },
            { line: 2, text: "  color: #123456; /* design-token-ok: brand swatch */" },
            { line: 3, text: "  --custom-swatch: #abcdef;" },
            { line: 4, text: "  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.2);" },
          ],
        ],
      ]),
    );

    const rules = findings.map((f) => f.rule);
    expect(rules).toContain("dirty-artifact");
    expect(rules).toContain("secret-file");
    expect(rules).toContain("no-middle-dot");
    expect(rules).toContain("stale-retired-ref");
    expect(rules).toContain("no-sparkles-symbol");
    expect(findings.filter((f) => f.rule === "t4-design-token")).toHaveLength(1);
    expect(findings.filter((f) => f.rule === "t4-design-token")[0]?.line).toBe(1);
  });

  it("reads git index content in --staged mode so unstaged edits do not leak into staged checks", () => {
    withTempRepo((dir) => {
      NodeFS.writeFileSync(NodePath.join(dir, "AGENTS.md"), "# Clean\n", "utf8");
      NodeFS.writeFileSync(NodePath.join(dir, "REVIEW.md"), "# Review\n", "utf8");
      NodeChildProcess.execFileSync("git", ["add", "AGENTS.md", "REVIEW.md"], { cwd: dir });
      NodeChildProcess.execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });

      // Stage a clean AGENTS.md, then dirty the working tree with > 100 lines.
      NodeFS.writeFileSync(NodePath.join(dir, "AGENTS.md"), "# Clean updated\n", "utf8");
      NodeChildProcess.execFileSync("git", ["add", "AGENTS.md"], { cwd: dir });
      NodeFS.writeFileSync(NodePath.join(dir, "AGENTS.md"), "x\n".repeat(120), "utf8");

      const stagedResult = runPrecommitChecks({ repoRoot: dir, staged: true, noLint: true });
      expect(stagedResult.errors).toHaveLength(0);

      const worktreeResult = runPrecommitChecks({ repoRoot: dir, noLint: true });
      expect(worktreeResult.errors.some((e) => e.rule === "doc-budget")).toBe(true);
    });
  });
});
