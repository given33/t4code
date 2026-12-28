// oxlint-disable effecttsgo/node-builtin-import -- Tests drive the sync-hygiene helpers against temporary git repos.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  findResurrectedUpstreamTests,
  scanUpstreamTestBloat,
} from "./check-t4-sync-hygiene.ts";

function setupRepo() {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t4-hygiene-test-"));
  const git = (args: string[]) =>
    NodeChildProcess.execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  const write = (rel: string, content: string) => {
    const full = NodePath.join(dir, rel);
    NodeFS.mkdirSync(NodePath.dirname(full), { recursive: true });
    NodeFS.writeFileSync(full, content, "utf8");
  };
  const remove = (rel: string) => {
    NodeFS.rmSync(NodePath.join(dir, rel), { force: true });
  };
  const commit = (message: string) => {
    git(["add", "-A"]);
    git(["commit", "-m", message]);
    return git(["rev-parse", "HEAD"]);
  };

  git(["init", "-b", "main"]);
  git(["config", "user.email", "test@example.com"]);
  git(["config", "user.name", "Test"]);

  write(
    ".t4-upstream-sync.json",
    JSON.stringify({
      upstreamRemote: "upstream",
      upstreamBranch: "main",
      lastSyncedUpstreamCommit: "0000000",
      lastSyncedAt: "2026-12-28",
      redlinePathPatterns: ["^apps/server/src/telemetry/"],
      permanentlySkippedPrs: [],
    }),
  );
  write("T4_CUSTOMIZATIONS.md", "# T4\n");

  const longSuite = Array.from(
    { length: 140 },
    (_, i) => `it("upstream case number ${i}", () => { expect(${i}).toBe(${i}); });`,
  ).join("\n");

  write("apps/web/src/foo.test.ts", `// base\n${longSuite}\n`);
  write("apps/web/src/bar.test.ts", `// bar suite\n${longSuite}\n`);
  write("apps/web/src/t4-guarded.test.ts", `// kept for T4\n${longSuite}\n`);
  const baseSha = commit("chore: base");

  return { dir, git, write, remove, commit, baseSha, longSuite };
}

describe("check-t4-sync-hygiene test-bloat guards", () => {
  it("flags deleted and heavily pruned upstream test files retained in HEAD without T4 markers", () => {
    const { dir, git, write, remove, commit, baseSha, longSuite } = setupRepo();
    try {
      git(["checkout", "-b", "upstream"]);
      remove("apps/web/src/foo.test.ts");
      write("apps/web/src/bar.test.ts", "// pruned upstream suite\nexport const ok = true;\n");
      remove("apps/web/src/t4-guarded.test.ts");
      const prunedSha = commit("test: delete low-value upstream tests (#49319)");

      git(["checkout", "main"]);
      // Simulate T4 keeping t4-guarded.test.ts with a genuine T4 test, while accidentally keeping
      // deleted foo.test.ts and unpruned bar.test.ts via ours-resolution.
      write("apps/web/src/t4-guarded.test.ts", `// T4 Code custom invariant\n${longSuite}\n`);
      commit("feat: keep T4 invariant test");

      const findings = findResurrectedUpstreamTests({
        repoRoot: dir,
        range: `${baseSha}..${prunedSha}`,
        excludePrs: new Set(),
        excludePathPatterns: [],
      });

      const byFile = new Map(findings.map((f) => [f.file, f]));
      expect(byFile.get("apps/web/src/foo.test.ts")?.kind).toBe("deleted-still-present");
      expect(byFile.get("apps/web/src/bar.test.ts")?.kind).toBe("pruned-lines-retained");
      expect(byFile.has("apps/web/src/t4-guarded.test.ts")).toBe(false);

      const bloat = scanUpstreamTestBloat(dir, prunedSha, 100);
      expect(bloat.map((e) => e.file)).toEqual(["apps/web/src/bar.test.ts"]);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
});
