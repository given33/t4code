#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- Plain Node CLI script that runs outside any Effect runtime.
// Deterministic verification gate for T4 Code upstream syncs.
// Usage: node scripts/t4-upstream-sync-verify.ts [--range <start..end>] [--base <ref>] [--plan <dir>] [--skip-build]
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const repoRoot = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const binDir = NodePath.join(repoRoot, "node_modules", ".bin");
const childEnv: NodeJS.ProcessEnv = {
  ...process.env,
  PATH: `${binDir}:${process.env.PATH ?? ""}`,
};

function parseArgs(argv: readonly string[]) {
  let range: string | undefined;
  let base = "main";
  let planDir: string | undefined;
  let skipBuild = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--") continue;
    if (arg === "--skip-build") {
      skipBuild = true;
    } else if (arg === "--range" && argv[i + 1]) {
      range = argv[++i]!;
    } else if (arg.startsWith("--range=")) {
      range = arg.slice("--range=".length);
    } else if (arg === "--base" && argv[i + 1]) {
      base = argv[++i]!;
    } else if (arg.startsWith("--base=")) {
      base = arg.slice("--base=".length);
    } else if (arg === "--plan" && argv[i + 1]) {
      planDir = argv[++i]!;
    } else if (arg.startsWith("--plan=")) {
      planDir = arg.slice("--plan=".length);
    } else {
      throw new Error(`[t4:sync-verify] Unknown argument: ${arg}`);
    }
  }

  if (!range) {
    const config = JSON.parse(
      NodeFS.readFileSync(NodePath.join(repoRoot, ".t4-upstream-sync.json"), "utf8"),
    ) as {
      lastSyncedUpstreamCommit: string;
      upstreamRemote: string;
      upstreamBranch: string;
    };
    range = `${config.lastSyncedUpstreamCommit}..${config.upstreamRemote}/${config.upstreamBranch}`;
  }

  return { range, base, planDir, skipBuild };
}

function runStep(label: string, fn: () => void): void {
  console.log(`\n[t4:sync-verify] ==> ${label}`);
  fn();
  console.log(`[t4:sync-verify] PASS: ${label}`);
}

function execStep(cmd: string, args: readonly string[]): void {
  const result = NodeChildProcess.spawnSync(cmd, [...args], {
    cwd: repoRoot,
    env: childEnv,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Command failed (${result.status}): ${cmd} ${args.join(" ")}`);
  }
}

function checkNoMarkersOrBackups(): void {
  const status = NodeChildProcess.execFileSync("git", ["status", "--porcelain", "-z"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  const backupFiles: string[] = [];
  const entries = status.split("\0");
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if (entry.length < 4) continue;
    const code = entry.slice(0, 2);
    const file = entry.slice(3);
    if (/\.(?:orig|rej)$/u.test(file)) backupFiles.push(file);
    if (code.includes("R") || code.includes("C")) i += 1;
  }
  if (backupFiles.length > 0) {
    throw new Error(`Found leftover backup files: ${backupFiles.join(", ")}`);
  }

  const grepRes = NodeChildProcess.spawnSync("git", ["grep", "-n", "-E", "^(<{7}|>{7}) "], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (grepRes.status === 0 && grepRes.stdout.trim().length > 0) {
    throw new Error(`Unresolved conflict markers found:\n${grepRes.stdout.trim()}`);
  }
  if (grepRes.status !== 0 && grepRes.status !== 1) {
    throw new Error(`git grep failed: ${grepRes.stderr}`);
  }
}

function verifyLocaleManifest(): void {
  const gt = JSON.parse(
    NodeFS.readFileSync(NodePath.join(repoRoot, "apps/web/gt.config.json"), "utf8"),
  ) as { defaultLocale: string; locales: string[] };
  const expected = new Set([gt.defaultLocale, ...gt.locales]);
  const clientDir = NodePath.join(repoRoot, "apps/server/dist/client");
  const manifest = JSON.parse(
    NodeFS.readFileSync(NodePath.join(clientDir, ".vite/manifest.json"), "utf8"),
  ) as Record<string, { file: string }>;

  const found = new Map<string, string>();
  for (const [key, value] of Object.entries(manifest)) {
    if (key.startsWith("src/i18n/translations/") && key.endsWith(".json")) {
      const lang = NodePath.basename(key, ".json");
      found.set(lang, NodePath.join(clientDir, value.file));
    }
  }
  const missing = [...expected].filter((l) => !found.has(l));
  const extra = [...found.keys()].filter((l) => !expected.has(l));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `Locale manifest mismatch: missing=[${missing.join(",")}] extra=[${extra.join(",")}]`,
    );
  }
  const assetsDir = NodePath.join(clientDir, "assets");
  const assets = NodeFS.existsSync(assetsDir) ? NodeFS.readdirSync(assetsDir) : [];
  const stalePl = assets.filter((f) => /^pl-.*\.js$/u.test(f));
  if (stalePl.length > 0) {
    throw new Error(`Found stale Polish locale chunks: ${stalePl.join(", ")}`);
  }
}

function main(): void {
  const { range, base, planDir, skipBuild } = parseArgs(process.argv.slice(2));
  const [, endRef] = range.split("..");
  if (!endRef) {
    throw new Error(`[t4:sync-verify] Invalid --range '${range}'. Expected '<start>..<end>'.`);
  }

  runStep("Conflict markers and *.orig/*.rej backup check", checkNoMarkersOrBackups);

  if (planDir) {
    if (!NodeFS.existsSync(planDir)) {
      throw new Error(`[t4:sync-verify] --plan directory does not exist: ${planDir}`);
    }
    runStep("Verify deferred upstream commits", () =>
      execStep("node", ["scripts/t4-upstream-sync-prep.ts", "--verify-deferred", planDir]),
    );
  }

  runStep("i18n catalog check", () => execStep("node", ["scripts/i18n-check.ts"]));
  runStep("T4 branding check", () => execStep("node", ["scripts/check-t4-branding.ts"]));
  runStep("T4 locks diff check", () =>
    execStep("node", ["scripts/check-t4-locks.ts", `${base}..HEAD`]),
  );
  runStep("Sync hygiene check", () =>
    execStep("node", [
      "scripts/check-t4-sync-hygiene.ts",
      "--range",
      range,
      "--base",
      base,
      "--drift",
      endRef,
    ]),
  );
  runStep("Incremental typecheck diff", () => execStep("node", ["scripts/t4-typecheck-diff.ts"]));

  if (!skipBuild) {
    runStep("Desktop build (@t3tools/desktop)", () =>
      execStep("vp", ["run", "--filter", "@t3tools/desktop", "build"]),
    );
    runStep("Web locale manifest check", verifyLocaleManifest);
  }

  runStep("Upstream diff footprint summary", () =>
    execStep("node", ["scripts/check-t4-upstream-audit.ts", "--footprint"]),
  );

  console.log(`\n[t4:sync-verify] ALL CHECKS PASSED (${range}, base=${base})`);
}

main();
