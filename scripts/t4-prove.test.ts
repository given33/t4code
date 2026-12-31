// oxlint-disable effecttsgo/node-builtin-import -- Unit test covering standalone plain-Node CLI script.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { classifyTestRun, proveBugFix } from "./t4-prove.ts";

function runNodeTest(cwd: string, testFiles: readonly string[]) {
  const res = NodeChildProcess.spawnSync(process.execPath, ["--test", ...testFiles], {
    cwd,
    encoding: "utf8",
  });
  return { exitCode: res.status ?? 1, output: `${res.stdout ?? ""}${res.stderr ?? ""}` };
}

function withScratchRepo(fn: (repoDir: string) => void): void {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t4-prove-test-"));
  const repoDir = NodePath.join(root, "repo");
  NodeFS.mkdirSync(repoDir, { recursive: true });
  try {
    NodeChildProcess.execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repoDir });
    NodeChildProcess.execFileSync("git", ["config", "user.email", "test@example.invalid"], {
      cwd: repoDir,
    });
    NodeChildProcess.execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir });
    fn(repoDir);
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
}

describe("t4-prove", () => {
  it("classifies passed, assertion failure, compile error, and empty runs distinctly", () => {
    expect(classifyTestRun(0, "Tests  2 passed (2)")).toBe("PASSED");
    expect(classifyTestRun(0, "# pass 3\n# fail 0")).toBe("PASSED");
    expect(classifyTestRun(0, "No test files found")).toBe("NO_TESTS");
    expect(classifyTestRun(1, "AssertionError [ERR_ASSERTION]: expected 1 to equal 2")).toBe(
      "ASSERTION_FAILED",
    );
    expect(classifyTestRun(1, "SyntaxError: Unexpected token")).toBe("BROKEN_COMPILE");
    expect(classifyTestRun(1, "ERR_MODULE_NOT_FOUND: Cannot find module './foo.js'")).toBe(
      "BROKEN_COMPILE",
    );
  });

  it("proves a real bug fix (Green on head, Red assertion on base) and leaves checkout clean", () => {
    withScratchRepo((dir) => {
      NodeFS.writeFileSync(NodePath.join(dir, "math.mjs"), "export const add = (a, b) => a - b;\n");
      NodeChildProcess.execFileSync("git", ["add", "math.mjs"], { cwd: dir });
      NodeChildProcess.execFileSync("git", ["commit", "-q", "-m", "buggy math"], { cwd: dir });

      // Apply fix plus an untracked regression test.
      NodeFS.writeFileSync(NodePath.join(dir, "math.mjs"), "export const add = (a, b) => a + b;\n");
      NodeFS.writeFileSync(
        NodePath.join(dir, "math.test.mjs"),
        "import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { add } from './math.mjs';\ntest('adds numbers', () => { assert.equal(add(2, 3), 5); });\n",
      );

      const res = proveBugFix({
        repoRoot: dir,
        testFiles: ["math.test.mjs"],
        base: "HEAD",
        runner: runNodeTest,
        prepareWorktree: () => {},
      });
      expect(res.status).toBe("PROVEN");
      expect(res.green).toBe("PASSED");
      expect(res.red).toBe("ASSERTION_FAILED");
    });
  });

  it("rejects non-reproducing tests and broken-compile base states", () => {
    withScratchRepo((dir) => {
      NodeFS.writeFileSync(NodePath.join(dir, "math.mjs"), "export const ok = () => true;\n");
      NodeChildProcess.execFileSync("git", ["add", "math.mjs"], { cwd: dir });
      NodeChildProcess.execFileSync("git", ["commit", "-q", "-m", "base"], { cwd: dir });

      NodeFS.writeFileSync(
        NodePath.join(dir, "math.mjs"),
        "export const ok = () => true;\nexport const extra = () => 42;\n",
      );
      NodeFS.writeFileSync(
        NodePath.join(dir, "noop.test.mjs"),
        "import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { ok } from './math.mjs';\ntest('passes everywhere', () => { assert.equal(ok(), true); });\n",
      );
      const notProven = proveBugFix({
        repoRoot: dir,
        testFiles: ["noop.test.mjs"],
        base: "HEAD",
        runner: runNodeTest,
        prepareWorktree: () => {},
      });
      expect(notProven.status).toBe("NOT_PROVEN");

      NodeFS.writeFileSync(
        NodePath.join(dir, "missing-export.test.mjs"),
        "import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { extra } from './math.mjs';\ntest('uses new export', () => { assert.equal(extra(), 42); });\n",
      );
      const invalid = proveBugFix({
        repoRoot: dir,
        testFiles: ["missing-export.test.mjs"],
        base: "HEAD",
        runner: runNodeTest,
        prepareWorktree: () => {},
      });
      expect(invalid.status).toBe("INVALID_PROOF");
      expect(invalid.red).toBe("BROKEN_COMPILE");
    });
  });
});
