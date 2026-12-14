#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- Plain Node CLI script that runs outside any Effect runtime.
// Guards T4 upstream syncs against leftover merge backups (*.orig/*.rej), partial multi-file PR ports,
// untouched locked partner files, and silent unlocked drift.
// Usage:
//   vp run check:t4-sync-hygiene [--range <start>..<end>] [--base <ref>] [--exclude-pr=<n,...>] [--exclude-path=<re>] [--drift <upstreamRef>] [--strict]
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { matchesProtectedPath, parseT4LocksManifest, type LockEntry } from "./check-t4-locks.ts";
import {
  extractPrNumber,
  isI18nTranslationFile,
  listCommitFiles,
  type SyncConfig,
} from "./check-t4-upstream-audit.ts";

const defaultRepoRoot = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "..",
);

function gitExec(repoRoot: string, args: readonly string[]): string {
  return NodeChildProcess.execFileSync("git", ["--no-pager", ...args], {
    cwd: repoRoot,
    timeout: 60000,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
  });
}

function splitLines(raw: string): string[] {
  return raw
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
}

function isEligibleProdFile(file: string): boolean {
  if (!file.startsWith("apps/") && !file.startsWith("packages/")) return false;
  if (
    file.startsWith("apps/mobile-nitro/") ||
    file.startsWith("apps/marketing/") ||
    file.startsWith("apps/docs/") ||
    file.startsWith("packages/audio-cpp/") ||
    file.startsWith("packages/issue-tracker-jira/")
  ) {
    return false;
  }
  if (isI18nTranslationFile(file) || file.includes("/t4/")) return false;
  if (!/\.(?:ts|tsx|mts|cts|js|mjs|cjs|swift|kt|c|h|rs)$/u.test(file)) return false;
  if (/(?:\.test|\.spec|\.browser\.test|\.testkit|\.d)\.[cm]?[jt]sx?$/u.test(file)) return false;
  return true;
}

function patchAlreadyInHead(repoRoot: string, sha: string, file: string): boolean {
  const patch = gitExec(repoRoot, ["diff", "--binary", "--full-index", `${sha}^`, sha, "--", file]);
  if (!patch.trim()) return true;
  const reverse = NodeChildProcess.spawnSync("git", ["apply", "--check", "--reverse", "-"], {
    cwd: repoRoot,
    input: patch,
    encoding: "utf8",
    timeout: 30000,
  });
  return reverse.status === 0;
}

export interface PartialPrFinding {
  readonly sha: string;
  readonly pr: number | null;
  readonly subject: string;
  readonly landedFiles: readonly string[];
  readonly missingUnlockedFiles: readonly string[];
  readonly untouchedLockedFiles: readonly {
    readonly file: string;
    readonly locks: readonly number[];
  }[];
}

export function findTrackedBackupFiles(repoRoot: string): string[] {
  const out = gitExec(repoRoot, ["ls-files", "--", "*.orig", "*.rej"]);
  return splitLines(out).sort();
}

export function checkPrAtomicity(options: {
  readonly repoRoot: string;
  readonly range: string;
  readonly baseRef: string;
  readonly excludePrs: ReadonlySet<number>;
  readonly excludePathPatterns: readonly RegExp[];
}): PartialPrFinding[] {
  const { repoRoot, range, baseRef, excludePrs, excludePathPatterns } = options;
  const syncConfig = JSON.parse(
    NodeFS.readFileSync(NodePath.join(repoRoot, ".t4-upstream-sync.json"), "utf8"),
  ) as SyncConfig;
  const locks: readonly LockEntry[] = parseT4LocksManifest(
    NodeFS.readFileSync(NodePath.join(repoRoot, "T4_CUSTOMIZATIONS.md"), "utf8"),
  );
  const redlines = syncConfig.redlinePathPatterns.map((p) => new RegExp(p, "i"));
  const skippedPrs = new Set<number>([
    ...syncConfig.permanentlySkippedPrs.map((e) => e.pr),
    ...(syncConfig.deferredPrs ?? [])
      .map((e) => e.pr)
      .filter((pr): pr is number => typeof pr === "number"),
    ...excludePrs,
  ]);
  const deferredShas = new Set<string>(
    (syncConfig.deferredPrs ?? []).map((e) => e.sha.slice(0, 10)),
  );

  const touchedInSync = new Set<string>([
    ...splitLines(gitExec(repoRoot, ["diff", "--name-only", `${baseRef}..HEAD`])),
    ...splitLines(gitExec(repoRoot, ["diff", "--name-only"])),
    ...splitLines(gitExec(repoRoot, ["diff", "--cached", "--name-only"])),
  ]);

  const commits = splitLines(
    gitExec(repoRoot, ["log", "--no-merges", "--format=%H\t%s", range]),
  ).map((line) => {
    const tab = line.indexOf("\t");
    const sha = line.slice(0, tab);
    const subject = line.slice(tab + 1);
    return { sha, subject, pr: extractPrNumber(subject) };
  });

  const findings: PartialPrFinding[] = [];
  for (const commit of commits) {
    if (commit.pr !== null && skippedPrs.has(commit.pr)) continue;
    if (deferredShas.has(commit.sha.slice(0, 10))) continue;
    const files = listCommitFiles(repoRoot, commit.sha).filter(
      (f) =>
        isEligibleProdFile(f) &&
        !redlines.some((r) => r.test(f)) &&
        !excludePathPatterns.some((r) => r.test(f)),
    );
    if (files.length < 2) continue;

    const landedFiles: string[] = [];
    const missingUnlockedFiles: string[] = [];
    const untouchedLockedFiles: { file: string; locks: number[] }[] = [];

    for (const file of files) {
      const fileLocks = locks
        .filter((lock) => lock.paths.some((pattern) => matchesProtectedPath(file, pattern)))
        .map((lock) => lock.number);
      const changedLocally = touchedInSync.has(file);
      if (changedLocally) {
        landedFiles.push(file);
        continue;
      }
      if (patchAlreadyInHead(repoRoot, commit.sha, file)) {
        landedFiles.push(file);
        continue;
      }
      if (fileLocks.length > 0) {
        untouchedLockedFiles.push({ file, locks: fileLocks });
      } else {
        missingUnlockedFiles.push(file);
      }
    }

    if (
      landedFiles.length > 0 &&
      (missingUnlockedFiles.length > 0 || untouchedLockedFiles.length > 0)
    ) {
      findings.push({
        sha: commit.sha,
        pr: commit.pr,
        subject: commit.subject,
        landedFiles,
        missingUnlockedFiles,
        untouchedLockedFiles,
      });
    }
  }

  return findings;
}

export interface DriftEntry {
  readonly file: string;
  readonly added: number;
  readonly deleted: number;
  readonly pureLag: boolean;
}

export function scanUnlockedDrift(repoRoot: string, upstreamRef: string): DriftEntry[] {
  const syncConfig = JSON.parse(
    NodeFS.readFileSync(NodePath.join(repoRoot, ".t4-upstream-sync.json"), "utf8"),
  ) as SyncConfig;
  const locks = parseT4LocksManifest(
    NodeFS.readFileSync(NodePath.join(repoRoot, "T4_CUSTOMIZATIONS.md"), "utf8"),
  );
  const redlines = syncConfig.redlinePathPatterns.map((p) => new RegExp(p, "i"));

  const t4Touched = new Set<string>();
  const logLines = splitLines(
    gitExec(repoRoot, ["log", "--format=COMMIT:%s", "--name-only", "HEAD"]),
  );
  let isT4Commit = false;
  for (const line of logLines) {
    if (line.startsWith("COMMIT:")) {
      const subject = line.slice(7);
      isT4Commit =
        !/^(?:chore\(sync\)|chore\(upstream\)|feat\(sync\)|test\(sync\)|chore\(i18n\)|fix\(sync\)|refactor: use upstream|⬆️ deps:)/u.test(
          subject,
        ) && !/\(#\d+\)\s*$/u.test(subject);
    } else if (isT4Commit) {
      t4Touched.add(line);
    }
  }

  const numstatLines = splitLines(
    gitExec(repoRoot, [
      "diff",
      "--diff-filter=M",
      "--numstat",
      upstreamRef,
      "HEAD",
      "--",
      "apps/",
      "packages/",
    ]),
  );

  const entries: DriftEntry[] = [];
  for (const line of numstatLines) {
    const parts = line.split("\t");
    if (parts.length !== 3) continue;
    const [aRaw, dRaw, file] = parts as [string, string, string];
    if (aRaw === "-" || !isEligibleProdFile(file)) continue;
    if (redlines.some((r) => r.test(file))) continue;
    if (locks.some((lock) => lock.paths.some((pattern) => matchesProtectedPath(file, pattern)))) {
      continue;
    }
    if (t4Touched.has(file)) continue;
    const added = Number(aRaw);
    const deleted = Number(dRaw);
    entries.push({ file, added, deleted, pureLag: added === 0 && deleted > 0 });
  }

  return entries.toSorted((a, b) => b.added + b.deleted - (a.added + a.deleted));
}

function main(): void {
  const args = process.argv.slice(2);
  let range: string | undefined;
  let baseRef = "main";
  let driftRef: string | undefined;
  let strict = false;
  const excludePrs = new Set<number>();
  const excludePathPatterns: RegExp[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--strict") {
      strict = true;
    } else if (arg === "--range" || arg.startsWith("--range=")) {
      range = arg.startsWith("--range=") ? arg.slice(8) : args[++i];
    } else if (arg === "--base" || arg.startsWith("--base=")) {
      baseRef = (arg.startsWith("--base=") ? arg.slice(7) : args[++i]) ?? "main";
    } else if (arg === "--drift" || arg.startsWith("--drift=")) {
      driftRef = arg.startsWith("--drift=") ? arg.slice(8) : args[++i];
    } else if (arg === "--exclude-pr" || arg.startsWith("--exclude-pr=")) {
      const raw = (arg.startsWith("--exclude-pr=") ? arg.slice(13) : args[++i]) ?? "";
      for (const part of raw.split(",")) {
        const n = Number(part.trim());
        if (Number.isSafeInteger(n) && n > 0) excludePrs.add(n);
      }
    } else if (arg === "--exclude-path" || arg.startsWith("--exclude-path=")) {
      const raw = (arg.startsWith("--exclude-path=") ? arg.slice(15) : args[++i]) ?? "";
      if (raw.trim()) excludePathPatterns.push(new RegExp(raw.trim()));
    } else {
      throw new Error(`[check:t4-sync-hygiene] Unknown argument: ${arg}`);
    }
  }

  let failed = false;

  const backups = findTrackedBackupFiles(defaultRepoRoot);
  if (backups.length > 0) {
    failed = true;
    console.error(
      `[check:t4-sync-hygiene] FAIL — found ${backups.length} tracked conflict backup file(s):`,
    );
    for (const file of backups) console.error(`  - ${file}`);
  } else {
    console.log("[check:t4-sync-hygiene] OK — 0 tracked *.orig / *.rej files.");
  }

  if (range) {
    const findings = checkPrAtomicity({
      repoRoot: defaultRepoRoot,
      range,
      baseRef,
      excludePrs,
      excludePathPatterns,
    });
    const partialUnlocked = findings.filter((f) => f.missingUnlockedFiles.length > 0);
    const lockedPartners = findings.filter((f) => f.untouchedLockedFiles.length > 0);
    if (findings.length === 0) {
      console.log(`[check:t4-sync-hygiene] OK — PR atomicity clean across ${range}.`);
    } else {
      if (partialUnlocked.length > 0) {
        if (strict) failed = true;
        console.warn(
          `[check:t4-sync-hygiene] WARNING — ${partialUnlocked.length} multi-file PR(s) have unlocked production files not landed:`,
        );
        for (const f of partialUnlocked) {
          const prLabel = f.pr ? ` #${f.pr}` : "";
          console.warn(`  • ${f.sha.slice(0, 10)}${prLabel} ${f.subject}`);
          for (const missing of f.missingUnlockedFiles) {
            console.warn(`      missing unlocked: ${missing}`);
          }
        }
      }
      if (lockedPartners.length > 0) {
        console.warn(
          `[check:t4-sync-hygiene] CHECK — ${lockedPartners.length} multi-file PR(s) touched unlocked files while locked partner file(s) stayed unchanged (verify optional params / wiring):`,
        );
        for (const f of lockedPartners) {
          const prLabel = f.pr ? ` #${f.pr}` : "";
          console.warn(`  • ${f.sha.slice(0, 10)}${prLabel} ${f.subject}`);
          for (const entry of f.untouchedLockedFiles) {
            console.warn(`      locked partner [locks #${entry.locks.join(", #")}]: ${entry.file}`);
          }
        }
      }
    }
  }

  if (driftRef) {
    const entries = scanUnlockedDrift(defaultRepoRoot, driftRef);
    const pureLag = entries.filter((e) => e.pureLag);
    console.log(
      `[check:t4-sync-hygiene] DRIFT vs ${driftRef} — ${entries.length} unlocked zero-T4-commit prod file(s) differ (${pureLag.length} pure-lag):`,
    );
    for (const e of entries.slice(0, 30)) {
      const tag = e.pureLag ? "[pure-lag]" : "[diverged]";
      console.log(
        `  ${tag.padEnd(10)} +${String(e.added).padEnd(4)} -${String(e.deleted).padEnd(4)} ${e.file}`,
      );
    }
  }

  if (failed) process.exit(1);
}

if (NodeURL.pathToFileURL(process.argv[1] ?? "").href === import.meta.url) {
  main();
}
