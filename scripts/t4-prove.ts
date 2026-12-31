#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- Plain Node CLI script that runs outside any Effect runtime.
// Proves a bug fix in two passes: Green on current code, Red (assertion failure) on base production code.
// Usage: node scripts/t4-prove.ts <test-file...> [--base <ref>]
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const DEFAULT_REPO_ROOT = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "..",
);

export type TestRunClassification = "PASSED" | "ASSERTION_FAILED" | "BROKEN_COMPILE" | "NO_TESTS";

export interface ProveRunOutput {
  readonly exitCode: number;
  readonly output: string;
}

export interface ProveOptions {
  readonly repoRoot?: string;
  readonly testFiles: readonly string[];
  readonly base?: string;
  readonly runner?: (cwd: string, testFiles: readonly string[]) => ProveRunOutput;
  readonly prepareWorktree?: (worktreeDir: string, repoRoot: string) => void;
}

export interface ProveResult {
  readonly status: "PROVEN" | "NOT_PROVEN" | "INVALID_PROOF";
  readonly baseSha: string;
  readonly green: TestRunClassification;
  readonly red: TestRunClassification | null;
  readonly message: string;
}

const TEST_OR_HELPER_RE =
  /(?:\.(?:test|spec|story|testkit|test-support|test-fixtures)\.[cm]?[jt]sx?$|\/(?:test|tests|testkit|fixtures|__tests__)\/)/u;
const DOC_RE = /(?:^docs\/|\.mdx?$)/u;
const COMPILE_ERROR_RE =
  /(?:SyntaxError:|Cannot find (?:module|package)|ERR_MODULE_NOT_FOUND|ERR_UNSUPPORTED_DIR_IMPORT|Failed to (?:resolve import|load url)|Transform failed|error TS\d+:)/u;
const ASSERTION_FAIL_RE =
  /(?:AssertionError|^\s*FAIL\b|^\s*\u00d7\s|^\s*\u2715\s|^\s*\u2716\s|Tests?\s+[1-9]\d*\s+failed|^not ok\s+\d+|(?:#|\u2139)\s*fail\s+[1-9]\d*)/mu;
const NO_TESTS_RE =
  /(?:No test files found|0 passed|no tests executed|(?:#|\u2139)\s*tests\s+0\b)/iu;
const PASSED_COUNT_RE = /(?:\b[1-9]\d*\s+passed\b|(?:#|\u2139)\s*pass\s+[1-9]\d*)/iu;

const REAL_ASSERTION_RE = /AssertionError/u;

/** Distinguishes real assertion failures from syntax/import errors and empty test runs. */
export function classifyTestRun(exitCode: number, output: string): TestRunClassification {
  if (COMPILE_ERROR_RE.test(output) && !REAL_ASSERTION_RE.test(output)) {
    return "BROKEN_COMPILE";
  }
  if (exitCode === 0) {
    if (NO_TESTS_RE.test(output) && !PASSED_COUNT_RE.test(output)) return "NO_TESTS";
    return PASSED_COUNT_RE.test(output) ? "PASSED" : "NO_TESTS";
  }
  if (ASSERTION_FAIL_RE.test(output)) return "ASSERTION_FAILED";
  if (NO_TESTS_RE.test(output)) return "NO_TESTS";
  return "BROKEN_COMPILE";
}

function gitRun(cwd: string, args: readonly string[]): string {
  return NodeChildProcess.execFileSync("git", ["-c", "core.quotePath=false", ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

function isTestOrHelper(relPath: string): boolean {
  return TEST_OR_HELPER_RE.test(relPath);
}

function defaultRunner(cwd: string, testFiles: readonly string[]): ProveRunOutput {
  const vpBin = NodePath.join(cwd, "node_modules", ".bin", "vp");
  const useNodeTest = !NodeFS.existsSync(vpBin);
  const cmd = useNodeTest ? process.execPath : vpBin;
  const args = useNodeTest ? ["--test", ...testFiles] : ["test", "run", ...testFiles];
  const res = NodeChildProcess.spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    exitCode: res.status ?? 1,
    output: `${res.stdout ?? ""}${res.stderr ?? ""}`,
  };
}

function defaultPrepareWorktree(worktreeDir: string, repoRoot: string): void {
  const vpBin = NodePath.join(repoRoot, "node_modules", ".bin", "vp");
  if (!NodeFS.existsSync(vpBin)) return;
  const res = NodeChildProcess.spawnSync(vpBin, ["i", "--frozen-lockfile", "--prefer-offline"], {
    cwd: worktreeDir,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) {
    const fallback = NodeChildProcess.spawnSync(vpBin, ["i", "--prefer-offline"], {
      cwd: worktreeDir,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    if (fallback.status !== 0) {
      throw new Error(
        `Failed to install deps in prove worktree: ${fallback.stderr || fallback.stdout}`,
      );
    }
  }
}

function collectChangedFiles(repoRoot: string, baseSha: string): string[] {
  const tracked = gitRun(repoRoot, ["diff", "--name-only", "-z", baseSha])
    .split("\0")
    .filter(Boolean);
  const untracked = gitRun(repoRoot, ["ls-files", "--others", "--exclude-standard", "-z"])
    .split("\0")
    .filter(Boolean);
  return [...new Set([...tracked, ...untracked])].sort();
}

function resolveDefaultBase(repoRoot: string): string {
  const dirty = [
    ...gitRun(repoRoot, ["diff", "--name-only", "-z", "HEAD"]).split("\0").filter(Boolean),
    ...gitRun(repoRoot, ["ls-files", "--others", "--exclude-standard", "-z"])
      .split("\0")
      .filter(Boolean),
  ];
  const hasProdEdits = dirty.some((file) => !isTestOrHelper(file) && !DOC_RE.test(file));
  return hasProdEdits ? "HEAD" : "HEAD~1";
}

export function proveBugFix(options: ProveOptions): ProveResult {
  const repoRoot = options.repoRoot ?? DEFAULT_REPO_ROOT;
  const runner = options.runner ?? defaultRunner;
  const prepareWorktree = options.prepareWorktree ?? defaultPrepareWorktree;
  const normalizedTests = options.testFiles.map((file) =>
    NodePath.relative(repoRoot, NodePath.resolve(repoRoot, file)).replaceAll("\\", "/"),
  );

  if (normalizedTests.length === 0) {
    return {
      status: "INVALID_PROOF",
      baseSha: "",
      green: "NO_TESTS",
      red: null,
      message:
        "No test files provided. Fix: pass one or more test file paths to 'vp run t4:prove'.",
    };
  }

  const baseRef = options.base ?? resolveDefaultBase(repoRoot);
  const baseSha = gitRun(repoRoot, ["rev-parse", "--verify", `${baseRef}^{commit}`]).trim();
  const shortBase = baseSha.slice(0, 10);
  const changedFiles = collectChangedFiles(repoRoot, baseSha);
  const changedProd = changedFiles.filter((file) => !isTestOrHelper(file) && !DOC_RE.test(file));

  if (changedProd.length === 0) {
    return {
      status: "INVALID_PROOF",
      baseSha,
      green: "NO_TESTS",
      red: null,
      message: `No non-test production files changed against base ${shortBase}. Fix: pass '--base <commit-before-fix>' or record 'Prove: N/A: <reason>'.`,
    };
  }

  // Pass 1: verify tests pass on the current checkout (with fix).
  const greenRun = runner(repoRoot, normalizedTests);
  const greenClass = classifyTestRun(greenRun.exitCode, greenRun.output);
  if (greenClass !== "PASSED") {
    return {
      status: "INVALID_PROOF",
      baseSha,
      green: greenClass,
      red: null,
      message: `Green check failed (${greenClass}) on current code:\n${greenRun.output.trim().slice(-1500)}`,
    };
  }

  // Pass 2: run the same tests and changed helpers inside a detached worktree at baseSha.
  const worktreeDir = `${repoRoot}-prove-${process.pid}`;
  const cleanup = () => {
    NodeChildProcess.spawnSync("git", ["worktree", "remove", "--force", worktreeDir], {
      cwd: repoRoot,
      stdio: "ignore",
    });
    NodeChildProcess.spawnSync("git", ["worktree", "prune"], {
      cwd: repoRoot,
      stdio: "ignore",
    });
    NodeFS.rmSync(worktreeDir, { recursive: true, force: true });
  };

  cleanup();
  try {
    gitRun(repoRoot, ["worktree", "add", "--quiet", "--detach", "--force", worktreeDir, baseSha]);
    prepareWorktree(worktreeDir, repoRoot);

    const filesToOverlay = new Set<string>(normalizedTests);
    for (const file of changedFiles) {
      if (isTestOrHelper(file)) filesToOverlay.add(file);
    }

    for (const relPath of filesToOverlay) {
      const src = NodePath.join(repoRoot, relPath);
      const dst = NodePath.join(worktreeDir, relPath);
      if (NodeFS.existsSync(src)) {
        NodeFS.mkdirSync(NodePath.dirname(dst), { recursive: true });
        NodeFS.copyFileSync(src, dst);
      } else {
        NodeFS.rmSync(dst, { force: true });
      }
    }

    const redRun = runner(worktreeDir, normalizedTests);
    const redClass = classifyTestRun(redRun.exitCode, redRun.output);

    if (redClass === "ASSERTION_FAILED") {
      return {
        status: "PROVEN",
        baseSha,
        green: greenClass,
        red: redClass,
        message: `Proven: ${normalizedTests.join(", ")} passed on current code (Green) and failed by assertion on base ${shortBase} without the fix (Red).`,
      };
    }

    if (redClass === "PASSED") {
      return {
        status: "NOT_PROVEN",
        baseSha,
        green: greenClass,
        red: redClass,
        message: `Not proven: ${normalizedTests.join(", ")} also passed on base ${shortBase} without the fix. Tighten the test so it reproduces the bug.`,
      };
    }

    return {
      status: "INVALID_PROOF",
      baseSha,
      green: greenClass,
      red: redClass,
      message: `Not proven (${redClass}): ${normalizedTests.join(", ")} did not reach a valid assertion failure on base ${shortBase}:\n${redRun.output.trim().slice(-1500)}`,
    };
  } finally {
    cleanup();
  }
}

function main() {
  const argv = process.argv.slice(2);
  let base: string | undefined;
  const testFiles: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--") continue;
    if (arg === "--base" && argv[i + 1]) base = argv[++i]!;
    else if (arg.startsWith("--base=")) base = arg.slice("--base=".length);
    else testFiles.push(arg);
  }

  const result = proveBugFix({ testFiles, ...(base ? { base } : {}) });
  if (result.status === "PROVEN") {
    console.log(result.message);
    process.exitCode = 0;
  } else if (result.status === "NOT_PROVEN") {
    console.error(result.message);
    process.exitCode = 1;
  } else {
    console.error(result.message);
    process.exitCode = 2;
  }
}

if (import.meta.main) {
  main();
}
