#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date, effecttsgo/global-timers -- Plain Node CLI script that runs outside any Effect runtime.
// Thin T4 verification wrapper over scripts/check-changed.ts with real evidence output
// and automatic isolated server startup probing for Effect Layer wiring changes.
// Usage: node scripts/t4-verify.ts [--plan] [--no-cache] [--base <ref>] [ref]
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { decide, readWorkspace } from "../.github/scripts/ci-changes.cjs";

const DEFAULT_REPO_ROOT = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "..",
);

const SERVER_LAYER_FILES = new Set([
  "apps/server/src/server.ts",
  "apps/server/src/bin.ts",
  "apps/server/src/binMain.ts",
  "apps/server/src/t4/T4Services.ts",
]);

const GOVERNANCE_TESTS = [
  "scripts/t4-hooks/guards.test.ts",
  "scripts/check-t4-precommit.test.ts",
  "scripts/t4-verify.test.ts",
  "scripts/t4-prove.test.ts",
  "scripts/check-t4-locks.test.ts",
  "scripts/check-t4-branding.test.ts",
  "scripts/check-t4-sync-hygiene.test.ts",
];

export type VerifyTier = "docs-only" | "server-layer" | "ui-surface" | "standard";
export type StepStatus = "EXECUTED" | "CACHED" | "SKIPPED" | "FAILED";

export interface StepEvidence {
  readonly name: string;
  readonly status: StepStatus;
  readonly exitCode: number | null;
  readonly durationSec: number;
  readonly detail?: string;
}

export interface VerifyPlan {
  readonly tier: VerifyTier;
  readonly changedFiles: readonly string[];
  readonly affectedPackages: readonly string[];
  readonly runPrecommitLint: boolean;
  readonly runBrandingAndLocks: boolean;
  readonly governanceTests: readonly string[];
  readonly runCheckChanged: boolean;
  readonly runServerLayerProbe: boolean;
  readonly manualSurfaceReminder: string;
}

function gitRun(repoRoot: string, args: readonly string[]): string {
  return NodeChildProcess.execFileSync("git", ["-c", "core.quotePath=false", ...args], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

function isDocPath(file: string): boolean {
  return file.startsWith("docs/") || file.endsWith(".md");
}

function isGovernancePath(file: string): boolean {
  return (
    file.startsWith("scripts/") ||
    file.startsWith(".claude/") ||
    file.startsWith(".github/workflows/t4-") ||
    file === "AGENTS.md" ||
    file === "REVIEW.md" ||
    file === "T4_CUSTOMIZATIONS.md" ||
    file === ".t4-upstream-sync.json" ||
    file === "knip.jsonc" ||
    file === "package.json"
  );
}

function isUiSurfacePath(file: string): boolean {
  return (
    /^apps\/web\/src\/.*\.(?:tsx|css)$/u.test(file) ||
    file.startsWith("apps/desktop/src/") ||
    /^apps\/mobile\/src\/.*\.tsx$/u.test(file)
  );
}

export function classifyVerifyTier(changedFiles: readonly string[]): VerifyTier {
  if (changedFiles.length > 0 && changedFiles.every(isDocPath)) return "docs-only";
  if (changedFiles.some((file) => SERVER_LAYER_FILES.has(file))) return "server-layer";
  if (changedFiles.some(isUiSurfacePath)) return "ui-surface";
  return "standard";
}

export function parseVitestPassedCount(output: string): string | undefined {
  const match = output.match(/Tests\s+(\d+)\s+passed/u);
  if (match) return `${match[1]} passed`;
  const failed = output.match(/Tests\s+(\d+)\s+failed/u);
  if (failed) return `${failed[1]} failed`;
  return undefined;
}

export function detectCheckChangedCache(output: string): boolean {
  return (
    /cache:\s*hit/iu.test(output) || /Nothing changed since the last passing run/iu.test(output)
  );
}

export function collectVerifyPlan(repoRoot: string, changedFiles: readonly string[]): VerifyPlan {
  const tier = classifyVerifyTier(changedFiles);
  const docsOnly = tier === "docs-only";
  const touchesGovernance = changedFiles.some(isGovernancePath);
  const workspace = readWorkspace();
  const { affected } = decide([...changedFiles], workspace, false);

  const governanceTests = touchesGovernance
    ? GOVERNANCE_TESTS.filter((file) => NodeFS.existsSync(NodePath.join(repoRoot, file)))
    : [];

  const needsCheckChanged = !docsOnly && changedFiles.some((file) => !isDocPath(file));

  const touchedWeb = changedFiles.some(
    (file) => file.startsWith("apps/web/src/") || file.startsWith("apps/desktop/src/"),
  );
  const touchedMobile = changedFiles.some((file) => file.startsWith("apps/mobile/src/"));
  const manualParts: string[] = [];
  if (touchedWeb) manualParts.push("Web/Desktop via test-t3-app");
  if (touchedMobile) manualParts.push("Mobile via test-t3-mobile");

  return {
    tier,
    changedFiles,
    affectedPackages: affected,
    runPrecommitLint: docsOnly,
    runBrandingAndLocks: !docsOnly && changedFiles.length > 0,
    governanceTests,
    runCheckChanged: needsCheckChanged,
    runServerLayerProbe: tier === "server-layer",
    manualSurfaceReminder: manualParts.length > 0 ? manualParts.join("; ") : "None",
  };
}

export function formatEvidenceBlock(input: {
  readonly headSha: string;
  readonly dirty: boolean;
  readonly plan: VerifyPlan;
  readonly steps: readonly StepEvidence[];
}): string {
  const lines = [
    "### T4 Verification Evidence",
    `- HEAD: \`${input.headSha}\` (${input.dirty ? "dirty" : "clean"}, ${input.plan.changedFiles.length} changed file(s), tier: \`${input.plan.tier}\`)`,
    "- Steps:",
  ];
  for (const step of input.steps) {
    const exit = step.exitCode === null ? "n/a" : String(step.exitCode);
    const detail = step.detail ? `, ${step.detail}` : "";
    lines.push(
      `  - \`${step.name}\`: \`${step.status}\` (exit \`${exit}\`, ${step.durationSec.toFixed(1)}s${detail})`,
    );
  }
  lines.push(`- Manual Surface Proof Required: ${input.plan.manualSurfaceReminder}`);
  return lines.join("\n");
}

function runCommandStep(
  name: string,
  cmd: string,
  args: readonly string[],
  repoRoot: string,
  extra?: {
    readonly detectCache?: (output: string) => boolean;
    readonly parseDetail?: (output: string) => string | undefined;
  },
): { readonly evidence: StepEvidence; readonly ok: boolean; readonly output: string } {
  const started = process.hrtime.bigint();
  const res = NodeChildProcess.spawnSync(cmd, args, {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const durationSec = Number(process.hrtime.bigint() - started) / 1e9;
  const output = `${res.stdout ?? ""}${res.stderr ?? ""}`;
  const exitCode = res.status ?? 1;
  const ok = exitCode === 0;
  const cached = ok && (extra?.detectCache?.(output) ?? false);
  const status: StepStatus = ok ? (cached ? "CACHED" : "EXECUTED") : "FAILED";
  const detail = extra?.parseDetail?.(output);
  if (output.trim()) {
    console.log(`\n> ${name} [${status}] (${durationSec.toFixed(1)}s)\n${output.trim()}`);
  }
  return {
    ok,
    output,
    evidence: { name, status, exitCode, durationSec, ...(detail !== undefined ? { detail } : {}) },
  };
}

async function getFreePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = NodeNet.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Could not determine free port.")));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

async function probeHttpOnce(port: number): Promise<boolean> {
  return await new Promise<boolean>((resolve) => {
    const req = NodeHttp.get({ host: "127.0.0.1", port, path: "/", timeout: 1000 }, (res) => {
      res.resume();
      resolve((res.statusCode ?? 0) > 0);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function runServerLayerStartupProbe(repoRoot: string): Promise<StepEvidence> {
  const started = process.hrtime.bigint();
  const tempHome = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t4-layer-probe-"));
  let child: NodeChildProcess.ChildProcess | undefined;
  let stderrTail = "";

  try {
    const port = await getFreePort();
    child = NodeChildProcess.spawn(
      process.execPath,
      [
        "apps/server/src/bin.ts",
        "serve",
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--base-dir",
        tempHome,
        "--no-browser",
      ],
      {
        cwd: repoRoot,
        env: { ...process.env, T3CODE_HOME: tempHome },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrTail = `${stderrTail}${chunk.toString("utf8")}`.slice(-2000);
    });

    const deadline = Date.now() + 25_000;
    let ready = false;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) break;
      if (await probeHttpOnce(port)) {
        ready = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    const durationSec = Number(process.hrtime.bigint() - started) / 1e9;
    if (!ready) {
      console.error(
        `[server-layer-probe] FAILED: server did not answer on 127.0.0.1:${port}.\n${stderrTail}`,
      );
      return {
        name: "server-layer startup probe",
        status: "FAILED",
        exitCode: child.exitCode ?? 1,
        durationSec,
        detail: "no HTTP readiness response",
      };
    }

    return {
      name: "server-layer startup probe",
      status: "EXECUTED",
      exitCode: 0,
      durationSec,
      detail: `isolated port ${port} ready`,
    };
  } finally {
    if (child && child.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          if (child && child.exitCode === null) child.kill("SIGKILL");
          resolve();
        }, 3000);
        child?.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    NodeFS.rmSync(tempHome, { recursive: true, force: true });
  }
}

function listChangedFiles(
  repoRoot: string,
  baseRef: string | undefined,
): {
  readonly files: string[];
  readonly dirty: boolean;
  readonly compareRef: string | undefined;
} {
  const dirtyOutput = gitRun(repoRoot, ["status", "--porcelain", "-z"]);
  const dirty = dirtyOutput.trim().length > 0;
  const compareRef = baseRef ?? (dirty ? "HEAD" : undefined);

  const set = new Set<string>();
  if (compareRef) {
    for (const file of gitRun(repoRoot, ["diff", "--name-only", "-z", compareRef])
      .split("\0")
      .filter(Boolean)) {
      set.add(file);
    }
  } else {
    const mergeBase = NodeChildProcess.spawnSync("git", ["merge-base", "origin/main", "HEAD"], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    const resolved = mergeBase.status === 0 ? mergeBase.stdout.trim() : "HEAD~1";
    for (const file of gitRun(repoRoot, ["diff", "--name-only", "-z", resolved, "HEAD"])
      .split("\0")
      .filter(Boolean)) {
      set.add(file);
    }
    return {
      files: [...set].sort(),
      dirty,
      compareRef: resolved,
    };
  }

  if (dirty) {
    for (const file of gitRun(repoRoot, ["ls-files", "--others", "--exclude-standard", "-z"])
      .split("\0")
      .filter(Boolean)) {
      set.add(file);
    }
  }
  return { files: [...set].sort(), dirty, compareRef };
}

async function main() {
  const argv = process.argv.slice(2);
  let planOnly = false;
  let noCache = false;
  let baseRef: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--") continue;
    if (arg === "--plan") planOnly = true;
    else if (arg === "--no-cache") noCache = true;
    else if (arg === "--base" && argv[i + 1]) baseRef = argv[++i]!;
    else if (arg.startsWith("--base=")) baseRef = arg.slice("--base=".length);
    else if (!arg.startsWith("-")) baseRef = arg;
  }

  const headSha = gitRun(DEFAULT_REPO_ROOT, ["rev-parse", "--short=10", "HEAD"]).trim();
  const { files, dirty, compareRef } = listChangedFiles(DEFAULT_REPO_ROOT, baseRef);
  const plan = collectVerifyPlan(DEFAULT_REPO_ROOT, files);

  if (planOnly) {
    console.log(JSON.stringify({ headSha, dirty, compareRef, ...plan }, null, 2));
    return;
  }

  const steps: StepEvidence[] = [];
  let failed = false;

  const precommitArgs = ["scripts/check-t4-precommit.ts"];
  if (!plan.runPrecommitLint && plan.runCheckChanged) precommitArgs.push("--no-lint");
  const precommitRes = runCommandStep(
    "check:t4-precommit",
    process.execPath,
    precommitArgs,
    DEFAULT_REPO_ROOT,
  );
  steps.push(precommitRes.evidence);
  if (!precommitRes.ok) failed = true;

  if (plan.runBrandingAndLocks) {
    const brandingRes = runCommandStep(
      "check:t4-branding",
      process.execPath,
      ["scripts/check-t4-branding.ts"],
      DEFAULT_REPO_ROOT,
    );
    steps.push(brandingRes.evidence);
    if (!brandingRes.ok) failed = true;

    const lockArgs =
      !dirty && compareRef
        ? ["scripts/check-t4-locks.ts", `${compareRef}..HEAD`]
        : ["scripts/check-t4-locks.ts"];
    const locksRes = runCommandStep(
      "check:t4-locks",
      process.execPath,
      lockArgs,
      DEFAULT_REPO_ROOT,
    );
    steps.push(locksRes.evidence);
    if (!locksRes.ok) failed = true;
  } else {
    steps.push({
      name: "check:t4-branding / check:t4-locks",
      status: "SKIPPED",
      exitCode: null,
      durationSec: 0,
      detail: "docs-only or no changes",
    });
  }

  if (plan.governanceTests.length > 0) {
    const vpBin = NodePath.join(DEFAULT_REPO_ROOT, "node_modules", ".bin", "vp");
    const govRes = runCommandStep(
      `governance tests (${plan.governanceTests.length} files)`,
      vpBin,
      ["test", "run", ...plan.governanceTests],
      DEFAULT_REPO_ROOT,
      { parseDetail: parseVitestPassedCount },
    );
    steps.push(govRes.evidence);
    if (!govRes.ok) failed = true;
  }

  if (plan.runCheckChanged) {
    if (noCache) {
      const cacheFile = NodePath.join(DEFAULT_REPO_ROOT, "node_modules/.cache/check-changed.json");
      NodeFS.rmSync(cacheFile, { force: true });
    }
    const ccArgs = ["scripts/check-changed.ts", "--compact"];
    if (compareRef && compareRef !== "HEAD") ccArgs.push(compareRef);
    const ccRes = runCommandStep(
      "check:changed --compact",
      process.execPath,
      ccArgs,
      DEFAULT_REPO_ROOT,
      {
        detectCache: detectCheckChangedCache,
        parseDetail: parseVitestPassedCount,
      },
    );
    steps.push(ccRes.evidence);
    if (!ccRes.ok) failed = true;
  } else {
    steps.push({
      name: "check:changed --compact",
      status: "SKIPPED",
      exitCode: null,
      durationSec: 0,
      detail: "no workspace code changes",
    });
  }

  if (plan.runServerLayerProbe) {
    const probeEvidence = await runServerLayerStartupProbe(DEFAULT_REPO_ROOT);
    steps.push(probeEvidence);
    if (probeEvidence.status === "FAILED") failed = true;
  }

  console.log(`\n${formatEvidenceBlock({ headSha, dirty, plan, steps })}`);
  if (failed) process.exitCode = 1;
}

if (import.meta.main) {
  await main();
}
