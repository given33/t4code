#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import -- Plain Node CLI script that runs outside any Effect runtime.
// Typechecks workspaces touched since main and prints only errors main does not have.
// main's diagnostics are cached per main SHA, so a sync pays for that baseline once.
//
//   node scripts/t4-typecheck-diff.ts [workspace ...]   (default: workspaces changed vs main)
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const git = (cwd: string, args: readonly string[]) =>
  NodeChildProcess.execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const root = git(process.cwd(), ["rev-parse", "--show-toplevel"]);
const commonDir = git(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
const mainSha = git(root, ["rev-parse", "main"]);
const mainCheckout = git(root, ["worktree", "list", "--porcelain"])
  .split("\n\n")
  .find((block) => block.includes("\nbranch refs/heads/main"))
  ?.match(/^worktree (.+)$/mu)?.[1];

const changed = git(root, ["diff", "--name-only", "main"]).split("\n").filter(Boolean);
const baselineOnly = process.argv[2] === "--baseline-only";
const requested = process.argv.slice(baselineOnly ? 3 : 2);
const workspaces =
  requested.length > 0
    ? requested
    : [
        ...new Set(
          changed
            .map((file) => /^(apps|packages|infra)\/[^/]+/u.exec(file)?.[0])
            .filter(
              (ws): ws is string =>
                ws !== undefined && NodeFS.existsSync(NodePath.join(root, ws, "tsconfig.json")),
            ),
        ),
      ].sort();

const diagnostics = (checkout: string, workspace: string) => {
  const result = NodeChildProcess.spawnSync(
    NodePath.join(checkout, "node_modules/.bin/effect-tsgo"),
    ["tsrs", "--noEmit"],
    { cwd: NodePath.join(checkout, workspace), encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  );
  if (result.error) throw result.error;
  if (result.status !== 0 && !/error TS[0-9]+/u.test(result.stdout + result.stderr)) {
    throw new Error(
      `Typecheck failed in ${workspace}: ${result.signal ?? result.stderr ?? result.status}`,
    );
  }
  // Line/column shift with unrelated edits, so errors compare by file + message.
  return [
    ...new Set(
      `${result.stdout}${result.stderr}`
        .split("\n")
        .filter((line) => line.includes("error TS"))
        .map((line) => line.replace(/\(\d+,\d+\)/u, "")),
    ),
  ];
};

const cacheDir = NodePath.join(commonDir, "t4-typecheck-cache", mainSha);
const baseline = (workspace: string) => {
  const cacheFile = NodePath.join(cacheDir, `${workspace.replaceAll("/", "_")}.txt`);
  if (NodeFS.existsSync(cacheFile)) return NodeFS.readFileSync(cacheFile, "utf8").split("\n");
  if (!mainCheckout || git(mainCheckout, ["rev-parse", "HEAD"]) !== mainSha) {
    throw new Error("No checkout of main at its tip to take the baseline from.");
  }
  if (git(mainCheckout, ["status", "--porcelain", "--", workspace])) {
    throw new Error(`Cannot cache uncommitted changes on main in ${workspace}`);
  }
  const lines = diagnostics(mainCheckout, workspace);
  NodeFS.mkdirSync(cacheDir, { recursive: true });
  NodeFS.writeFileSync(cacheFile, lines.join("\n"));
  return lines;
};

let failed = false;
for (const workspace of workspaces) {
  const known = new Set(baseline(workspace));
  if (baselineOnly) {
    process.stdout.write(`${workspace}: baseline ready\n`);
    continue;
  }
  const fresh = diagnostics(root, workspace).filter((line) => !known.has(line));
  process.stdout.write(`${workspace}: ${fresh.length} new\n`);
  for (const line of fresh) process.stdout.write(`  ${line}\n`);
  failed ||= fresh.length > 0;
}
process.exitCode = failed ? 1 : 0;
