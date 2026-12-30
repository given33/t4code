#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- Plain Node CLI script that runs outside any Effect runtime.
// Audits git changes against T4_CUSTOMIZATIONS.md, validates locked paths exist, and checks t4-overrides.css.
// Usage: vp run check:t4-locks [range] [--summary] [--strict]
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export interface LockEntry {
  readonly number: number;
  readonly id: string;
  readonly title: string;
  readonly paths: string[];
}

const defaultRepoRoot = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "..",
);

function gitExec(repoRoot: string, args: readonly string[]): string {
  return NodeChildProcess.execFileSync("git", [...args], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

function splitNullTerminated(raw: string): string[] {
  return raw
    .split("\0")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && !entry.startsWith(".repos/"));
}

/**
 * Parses numbered lock entries (`### N. Title`) from T4_CUSTOMIZATIONS.md.
 * Throws if any numbered lock heading is malformed (missing `t4-lock` ID, duplicate ID,
 * malformed protected-path bullet, or empty protected-paths list) instead of dropping it silently.
 */
export function parseT4LocksManifest(markdown: string): LockEntry[] {
  const entries: Array<{ number: number; id: string; title: string; paths: string[] }> = [];
  const errors: string[] = [];
  let current: { number: number; id: string; title: string; paths: string[] } | null = null;
  let inPaths = false;

  const lines = markdown.split(/\r?\n/u);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    const headingMatch = /^###\s+(\d+)\.\s+(.+)$/u.exec(line);
    if (headingMatch) {
      current = {
        number: Number(headingMatch[1]!),
        id: "",
        title: headingMatch[2]!.trim(),
        paths: [],
      };
      entries.push(current);
      inPaths = false;
      continue;
    }

    const idMatch = /^<!--\s*t4-lock:\s*([a-z0-9-]+)\s*-->$/u.exec(line);
    if (idMatch && current) {
      if (current.id.length > 0) {
        errors.push(`Lock #${current.number} (${current.title}) defines multiple t4-lock IDs`);
      }
      current.id = idMatch[1]!;
      continue;
    }

    if (line.startsWith("- **Protected Paths**:")) {
      inPaths = true;
      continue;
    }

    if (inPaths) {
      if (line.length === 0) continue;
      if (
        line.startsWith("- **") ||
        line.startsWith("### ") ||
        line.startsWith("## ") ||
        line === "---"
      ) {
        inPaths = false;
        continue;
      }
      const pathMatch = /^-\s+`([^`]+)`$/u.exec(line);
      if (pathMatch && current) {
        current.paths.push(pathMatch[1]!);
      } else if (line.startsWith("-") && current) {
        errors.push(
          `Lock #${current.number} (${current.title}) has malformed Protected Paths line ${i + 1}: ${line}`,
        );
      }
    }
  }

  const seenIds = new Set<string>();
  for (const entry of entries) {
    if (entry.id.length === 0) {
      errors.push(`Lock #${entry.number} (${entry.title}) is missing <!-- t4-lock: <id> -->`);
    } else if (seenIds.has(entry.id)) {
      errors.push(`Duplicate t4-lock ID '${entry.id}' in lock #${entry.number}`);
    } else {
      seenIds.add(entry.id);
    }
    if (entry.paths.length === 0) {
      errors.push(`Lock #${entry.number} [${entry.id || "missing-id"}] has no Protected Paths`);
    }
  }

  if (errors.length > 0) {
    throw new Error(`Malformed T4_CUSTOMIZATIONS.md lock manifest:\n  - ${errors.join("\n  - ")}`);
  }

  return entries;
}

export function stripCssBlockComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//gu, "");
}

export function matchesProtectedPath(changedFile: string, protectedPath: string): boolean {
  const normalized = changedFile.split(NodePath.sep).join("/");
  if (protectedPath.endsWith("/")) {
    return normalized.startsWith(protectedPath);
  }
  return normalized === protectedPath;
}

export function getTrackedFiles(repoRoot: string): string[] {
  return splitNullTerminated(gitExec(repoRoot, ["ls-files", "-z"]));
}

function getUpstreamFiles(repoRoot: string): Set<string> | null {
  try {
    return new Set(
      splitNullTerminated(
        gitExec(repoRoot, ["ls-tree", "-r", "--name-only", "-z", "upstream/main"]),
      ),
    );
  } catch {
    return null;
  }
}

export function getChangedFiles(repoRoot: string, rangeArg: string | undefined): string[] {
  if (rangeArg) {
    return splitNullTerminated(
      gitExec(repoRoot, ["diff", "--name-only", "--no-renames", "-z", rangeArg]),
    );
  }

  const staged = splitNullTerminated(
    gitExec(repoRoot, ["diff", "--cached", "--name-only", "--no-renames", "-z"]),
  );
  const unstaged = splitNullTerminated(
    gitExec(repoRoot, ["diff", "--name-only", "--no-renames", "-z"]),
  );
  const untracked = splitNullTerminated(
    gitExec(repoRoot, ["ls-files", "--others", "--exclude-standard", "-z"]),
  );
  return [...new Set([...staged, ...unstaged, ...untracked])];
}

export function validateLockInvariants(
  repoRoot: string,
  locks: readonly LockEntry[],
  trackedFiles: readonly string[],
): string[] {
  const errors: string[] = [];

  for (const lock of locks) {
    for (const protectedPath of lock.paths) {
      if (protectedPath.endsWith("/")) {
        const hasMatch = trackedFiles.some((file) => file.startsWith(protectedPath));
        const dirExists = NodeFS.existsSync(NodePath.join(repoRoot, protectedPath));
        if (!hasMatch && !dirExists) {
          errors.push(`Stale directory lock in #${lock.number} [${lock.id}]: ${protectedPath}`);
        }
      } else if (!NodeFS.existsSync(NodePath.join(repoRoot, protectedPath))) {
        errors.push(`Stale file lock in #${lock.number} [${lock.id}]: ${protectedPath}`);
      }
    }
  }

  const indexCssPath = NodePath.join(repoRoot, "apps/web/src/index.css");
  if (NodeFS.existsSync(indexCssPath)) {
    const indexCss = stripCssBlockComments(NodeFS.readFileSync(indexCssPath, "utf8"));
    if (!/@import\s+["']\.\/t4-overrides\.css["'];/u.test(indexCss)) {
      errors.push(
        `Missing T4 CSS override entry: apps/web/src/index.css must contain an uncommented '@import "./t4-overrides.css";'`,
      );
    }
  }

  const githubStarPath = NodePath.join(repoRoot, "apps/web/src/components/GitHubStarPrompt.tsx");
  if (NodeFS.existsSync(githubStarPath)) {
    const starSource = NodeFS.readFileSync(githubStarPath, "utf8");
    if (!starSource.includes("imetn/t4code")) {
      errors.push(
        `GitHubStarPrompt.tsx regression: expected repository 'imetn/t4code' to be preserved`,
      );
    }
  }

  for (const gtConfigRel of ["apps/web/gt.config.json", "apps/mobile/gt.config.json"]) {
    const gtConfigPath = NodePath.join(repoRoot, gtConfigRel);
    if (!NodeFS.existsSync(gtConfigPath)) continue;
    try {
      const parsed = JSON.parse(NodeFS.readFileSync(gtConfigPath, "utf8")) as {
        locales?: unknown;
      };
      if (Array.isArray(parsed.locales) && parsed.locales.includes("pl")) {
        errors.push(`Excluded Polish ('pl') locale leaked into ${gtConfigRel}`);
      }
    } catch (error) {
      errors.push(`Invalid JSON in ${gtConfigRel}: ${String(error)}`);
    }
  }

  for (const tracked of trackedFiles) {
    if (/(?:^|\/)i18n\/translations\/pl\.json$/u.test(tracked)) {
      errors.push(`Excluded Polish translation catalog tracked in repo: ${tracked}`);
    }
  }

  const syncConfigPath = NodePath.join(repoRoot, ".t4-upstream-sync.json");
  if (NodeFS.existsSync(syncConfigPath)) {
    errors.push(...validateSyncMetadata(syncConfigPath, locks));
  }

  return errors;
}

export function extractCitedLockNumbers(text: string): number[] {
  const nums: number[] = [];
  for (const match of text.matchAll(/\bLocks?\s+#(\d+(?:\/#\d+)*)/gu)) {
    for (const part of match[1]!.split("/#")) {
      const parsed = Number(part);
      if (Number.isInteger(parsed)) nums.push(parsed);
    }
  }
  return nums;
}

export function validateSyncMetadata(
  syncConfigPath: string,
  locks: readonly LockEntry[],
): string[] {
  const errors: string[] = [];
  let raw: unknown;
  try {
    raw = JSON.parse(NodeFS.readFileSync(syncConfigPath, "utf8"));
  } catch (error) {
    return [`Invalid JSON in .t4-upstream-sync.json: ${String(error)}`];
  }
  if (typeof raw !== "object" || raw === null) {
    return [`.t4-upstream-sync.json must contain a JSON object`];
  }

  const cfg = raw as {
    permanentlySkippedPrs?: Array<{ pr?: unknown; reason?: unknown }>;
    deferredPrs?: Array<{ sha?: unknown; pr?: unknown; reason?: unknown }>;
    deferredFeatures?: Array<{
      id?: unknown;
      status?: unknown;
      pathPatterns?: unknown;
      rationale?: unknown;
      revisitTriggers?: unknown;
    }>;
    history?: Array<{ date?: unknown; range?: unknown; notes?: unknown }>;
  };
  const validLockNumbers = new Set(locks.map((lock) => lock.number));
  const checkLockRefs = (context: string, text: unknown) => {
    if (typeof text !== "string" || validLockNumbers.size === 0) return;
    for (const num of extractCitedLockNumbers(text)) {
      if (!validLockNumbers.has(num)) {
        errors.push(`.t4-upstream-sync.json ${context} cites unknown Lock #${num}`);
      }
    }
  };

  const seenSkippedPrs = new Set<number>();
  for (const entry of cfg.permanentlySkippedPrs ?? []) {
    if (typeof entry.pr === "number") {
      if (seenSkippedPrs.has(entry.pr)) {
        errors.push(
          `.t4-upstream-sync.json permanentlySkippedPrs contains duplicate PR #${entry.pr}`,
        );
      }
      seenSkippedPrs.add(entry.pr);
    }
    checkLockRefs(`permanentlySkippedPrs[#${String(entry.pr)}]`, entry.reason);
  }

  const seenDeferredShas = new Set<string>();
  const seenDeferredPrs = new Set<number>();
  for (const entry of cfg.deferredPrs ?? []) {
    if (typeof entry.sha === "string") {
      const normalizedSha = entry.sha.toLowerCase();
      if (seenDeferredShas.has(normalizedSha)) {
        errors.push(`.t4-upstream-sync.json deferredPrs contains duplicate SHA ${entry.sha}`);
      }
      seenDeferredShas.add(normalizedSha);
    }
    if (typeof entry.pr === "number") {
      if (seenDeferredPrs.has(entry.pr)) {
        errors.push(`.t4-upstream-sync.json deferredPrs contains duplicate PR #${entry.pr}`);
      }
      seenDeferredPrs.add(entry.pr);
    }
    checkLockRefs(`deferredPrs[${String(entry.pr ?? entry.sha)}]`, entry.reason);
  }

  const seenDeferredFeatureIds = new Set<string>();
  for (const feature of cfg.deferredFeatures ?? []) {
    const id = typeof feature.id === "string" ? feature.id.trim() : "";
    if (!id) {
      errors.push(`.t4-upstream-sync.json deferredFeatures contains an entry without a valid id`);
      continue;
    }
    if (seenDeferredFeatureIds.has(id)) {
      errors.push(`.t4-upstream-sync.json deferredFeatures contains duplicate id '${id}'`);
    }
    seenDeferredFeatureIds.add(id);
    if (feature.status !== "deferred-revisitable") {
      errors.push(
        `.t4-upstream-sync.json deferredFeatures[${id}] must set status to 'deferred-revisitable'`,
      );
    }
    if (!Array.isArray(feature.pathPatterns) || feature.pathPatterns.length === 0) {
      errors.push(
        `.t4-upstream-sync.json deferredFeatures[${id}] must declare at least one pathPattern`,
      );
    } else {
      for (const pattern of feature.pathPatterns) {
        if (typeof pattern !== "string") {
          errors.push(
            `.t4-upstream-sync.json deferredFeatures[${id}] contains a non-string pathPattern`,
          );
          continue;
        }
        try {
          if (!new RegExp(pattern, "iu").source) continue;
        } catch (error) {
          errors.push(
            `.t4-upstream-sync.json deferredFeatures[${id}] invalid regex '${pattern}': ${String(error)}`,
          );
        }
      }
    }
    checkLockRefs(`deferredFeatures[${id}].rationale`, feature.rationale);
    if (Array.isArray(feature.revisitTriggers)) {
      for (const trigger of feature.revisitTriggers) {
        checkLockRefs(`deferredFeatures[${id}].revisitTriggers`, trigger);
      }
    }
  }

  for (const entry of cfg.history ?? []) {
    checkLockRefs(`history[${String(entry.range ?? entry.date)}]`, entry.notes);
  }

  return errors;
}

function redlinePatterns(raw: string): RegExp[] {
  const patterns: RegExp[] = [/(?:^|\/)i18n\/translations\/pl\.json$/u];
  if (raw) {
    try {
      const cfg = JSON.parse(raw) as {
        redlinePathPatterns?: unknown;
        deferredFeatures?: Array<{ pathPatterns?: unknown }>;
      };
      if (Array.isArray(cfg.redlinePathPatterns)) {
        for (const pattern of cfg.redlinePathPatterns) {
          if (typeof pattern === "string") patterns.push(new RegExp(pattern, "iu"));
        }
      }
      if (Array.isArray(cfg.deferredFeatures)) {
        for (const feature of cfg.deferredFeatures) {
          if (Array.isArray(feature?.pathPatterns)) {
            for (const pattern of feature.pathPatterns) {
              if (typeof pattern === "string") patterns.push(new RegExp(pattern, "iu"));
            }
          }
        }
      }
    } catch {
      // Reported by validateSyncMetadata.
    }
  }
  return patterns;
}

export function collectRedlineHits(
  repoRoot: string,
  changedFiles: readonly string[],
  rangeArg?: string,
): string[] {
  const config = ".t4-upstream-sync.json";
  const path = NodePath.join(repoRoot, config);
  const patterns = redlinePatterns(
    NodeFS.existsSync(path) ? NodeFS.readFileSync(path, "utf8") : "",
  );
  const hits = changedFiles.filter((file) =>
    patterns.some((re) => re.test(file.split(NodePath.sep).join("/"))),
  );
  if (!hits.length || !changedFiles.includes(config)) return hits;

  // A newly excluded file can be retired in the same change. Existing redlines still protect deletions.
  const diff = ["diff", "--no-renames", rangeArg ?? "HEAD"];
  const deleted = new Set(
    splitNullTerminated(
      gitExec(repoRoot, [...diff, "--name-only", "--diff-filter=D", "-z", "--", ...hits]),
    ),
  );
  if (!deleted.size) return hits;
  const before = gitExec(repoRoot, [
    ...diff,
    "--raw",
    "--no-abbrev",
    "--diff-filter=M",
    "--",
    config,
  ]).split(" ")[2];
  if (!before) return hits;
  const previous = redlinePatterns(gitExec(repoRoot, ["cat-file", "blob", before]));
  return hits.filter(
    (file) =>
      !deleted.has(file) ||
      (!rangeArg && NodeFS.existsSync(NodePath.join(repoRoot, file))) ||
      previous.some((re) => re.test(file)),
  );
}

export function collectLockHits(
  locks: readonly LockEntry[],
  changedFiles: readonly string[],
): Map<LockEntry, string[]> {
  const hits = new Map<LockEntry, string[]>();
  for (const file of changedFiles) {
    for (const lock of locks) {
      if (lock.paths.some((protectedPath) => matchesProtectedPath(file, protectedPath))) {
        const list = hits.get(lock) ?? [];
        list.push(file);
        hits.set(lock, list);
      }
    }
  }
  return hits;
}

function printSummary(
  repoRoot: string,
  locks: readonly LockEntry[],
  trackedFiles: readonly string[],
): void {
  const upstreamFiles = getUpstreamFiles(repoRoot);
  const uniqueFiles = new Map<string, number[]>();
  let totalRules = 0;

  for (const lock of locks) {
    for (const p of lock.paths) {
      totalRules++;
      const matched = p.endsWith("/")
        ? trackedFiles.filter((file) => file.startsWith(p))
        : NodeFS.existsSync(NodePath.join(repoRoot, p))
          ? [p]
          : [];
      for (const file of matched) {
        const nums = uniqueFiles.get(file) ?? [];
        if (!nums.includes(lock.number)) nums.push(lock.number);
        uniqueFiles.set(file, nums);
      }
    }
  }

  let t4Only = 0;
  let shared = 0;
  if (upstreamFiles) {
    for (const file of uniqueFiles.keys()) {
      if (upstreamFiles.has(file)) shared++;
      else t4Only++;
    }
  }

  console.log(
    `[check:t4-locks] Summary — ${locks.length} locked module(s), ${totalRules} path rule(s), ${uniqueFiles.size} unique file(s)` +
      (upstreamFiles
        ? ` (${t4Only} T4-only / zero-conflict, ${shared} upstream-shared / ${((shared / Math.max(1, trackedFiles.length)) * 100).toFixed(2)}% of repo)`
        : ""),
  );
}

function main(): void {
  const repoRoot = defaultRepoRoot;
  const manifestPath = NodePath.join(repoRoot, "T4_CUSTOMIZATIONS.md");
  const manifest = NodeFS.readFileSync(manifestPath, "utf8");
  const locks = parseT4LocksManifest(manifest);

  const args = process.argv.slice(2);
  const showSummary = args.includes("--summary");
  const strict = args.includes("--strict");
  const rangeArg = args.find((arg) => !arg.startsWith("-"));
  const trackedFiles = getTrackedFiles(repoRoot);

  const invariantErrors = validateLockInvariants(repoRoot, locks, trackedFiles);
  if (invariantErrors.length > 0) {
    console.error(
      `[check:t4-locks] FAILED — ${invariantErrors.length} manifest invariant error(s):`,
    );
    for (const error of invariantErrors) {
      console.error(`  - ${error}`);
    }
    process.exit(1);
  }

  if (showSummary) {
    printSummary(repoRoot, locks, trackedFiles);
    if (!rangeArg) process.exit(0);
  }

  const changedFiles = getChangedFiles(repoRoot, rangeArg);
  const redlineHits = collectRedlineHits(repoRoot, changedFiles, rangeArg);
  if (redlineHits.length > 0) {
    console.error(
      `[check:t4-locks] FAILED — ${redlineHits.length} redline/excluded file(s) touched:`,
    );
    for (const file of redlineHits) {
      console.error(`  - ${file}`);
    }
    process.exit(1);
  }

  const hits = collectLockHits(locks, changedFiles);

  if (hits.size === 0) {
    console.log(
      `[check:t4-locks] OK — ${changedFiles.length} changed file(s), 0 locked T4 modules touched.`,
    );
    process.exit(0);
  }

  const header = strict ? "FAILED (--strict)" : "WARNING";
  const output = strict ? console.error : console.log;
  output(
    `[check:t4-locks] ${header} — ${hits.size} locked T4 module(s) touched across ${changedFiles.length} changed file(s):`,
  );
  for (const [lock, files] of hits) {
    output(`\n  • #${lock.number} [${lock.id}] ${lock.title}`);
    for (const file of files) {
      output(`      - ${file}`);
    }
  }
  output(
    `\nReview T4_CUSTOMIZATIONS.md invariants before merging/releasing. Never silently overwrite locked T4 features.`,
  );
  if (strict) {
    process.exit(1);
  }
}

const isMain =
  process.argv[1] !== undefined &&
  NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);

if (isMain) {
  main();
}
