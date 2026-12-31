#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- Plain Node CLI script with zero npm runtime deps so CI can run --no-lint without installing packages.
// Fast incremental pre-commit check for T4 Code docs, hygiene, tokens, and scoped lint.
// Usage: node scripts/check-t4-precommit.ts [--staged] [--base <ref>] [--no-lint]
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { matchesProtectedPath, parseT4LocksManifest, type LockEntry } from "./check-t4-locks.ts";

const DEFAULT_REPO_ROOT = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "..",
);

const MIDDLE_DOT_RE = /\u00b7/u;
const SPARKLES_RE = /\u2728/u;
const RAW_COLOR_RE = /(?:#[0-9a-fA-F]{3,8}\b|\b(?:rgb|hsl)a?\([^)]*\))/gu;
const NEUTRAL_ALPHA_RE =
  /^(?:rgba?\(\s*0\s*,\s*0\s*,\s*0\s*,|rgba?\(\s*255\s*,\s*255\s*,\s*255\s*,)/iu;
const PERSONAL_PATH_RE = /(?:~\/\.t3\/probes\/|\/Users\/Ethan\/)/u;
const STALE_DOC_TOKEN_RE = /\b(?:Bot Charters|t4_bot_|t4_thread_dispatch|gpt-6\.2-astra)\b/u;
const CONFLICT_MARKER_RE = /^(?:<{7} |>{7} |={7}$)/u;
const SECRET_FILE_RE =
  /(?:^|\/)(?:\.env(?:\.(?!example$)[^/]+)?|[^/]+\.(?:pem|p12|key|mobileprovision))$/iu;
const BACKUP_FILE_RE = /\.(?:orig|rej)$/iu;
const LINTABLE_EXT_RE = /\.(?:ts|tsx|mts|cts)$/u;
const SKIP_LINT_RE =
  /(?:\.d\.ts$|routeTree\.gen\.ts$|\.graphql\.ts$|^\.repos\/|\/node_modules\/|\/dist\/)/u;
const SKIP_ADDED_HYGIENE_RE =
  /(?:^pnpm-lock\.yaml$|^patches\/|^\.repos\/|^apps\/[^/]+\/src\/i18n\/translations\/[^/]+\.json$)/u;
const T4_TOKEN_PATH_RE =
  /(?:^apps\/web\/src\/t4-overrides\.css$|^apps\/web\/src\/.*\/t4\/.*\.(?:ts|tsx|css)$|^apps\/mobile\/src\/.*\/t4\/.*\.(?:ts|tsx)$)/u;

export interface Finding {
  readonly rule: string;
  readonly file: string;
  readonly line?: number;
  readonly message: string;
  readonly fix: string;
}

export interface ChangedLine {
  readonly line: number;
  readonly text: string;
}

export interface PrecommitResult {
  readonly errors: readonly Finding[];
  readonly advisories: readonly Finding[];
  readonly lintRan: boolean;
  readonly lintFileCount: number;
}

function gitRun(repoRoot: string, args: readonly string[]): string {
  return NodeChildProcess.execFileSync("git", ["-c", "core.quotePath=false", ...args], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

function countLines(text: string): number {
  if (!text) return 0;
  return text.replace(/\r?\n$/u, "").split(/\r?\n/u).length;
}

function stripFencedCodeBlocks(markdown: string): string {
  const out: string[] = [];
  let inFence = false;
  for (const line of markdown.split(/\r?\n/u)) {
    if (/^\s*(?:```|~~~)/u.test(line)) {
      inFence = !inFence;
      out.push("");
      continue;
    }
    out.push(inFence ? "" : line);
  }
  return out.join("\n");
}

function readCandidateText(
  repoRoot: string,
  relPath: string,
  mode: "staged" | "base" | "worktree",
): string | null {
  if (mode === "staged") {
    const res = NodeChildProcess.spawnSync("git", ["show", `:${relPath}`], {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
    return res.status === 0 ? res.stdout : null;
  }
  const abs = NodePath.join(repoRoot, relPath);
  if (!NodeFS.existsSync(abs) || !NodeFS.statSync(abs).isFile()) return null;
  return NodeFS.readFileSync(abs, "utf8");
}

function parseAddedLinesFromDiff(diffText: string): {
  readonly added: Map<string, ChangedLine[]>;
  readonly removedCount: Map<string, number>;
} {
  const added = new Map<string, ChangedLine[]>();
  const removedCount = new Map<string, number>();
  let currentFile: string | null = null;
  let newLineNo = 0;

  for (const line of diffText.split(/\r?\n/u)) {
    if (line.startsWith("+++ ")) {
      const target = line.slice(4);
      if (target === "/dev/null") {
        currentFile = null;
      } else {
        currentFile = target.startsWith("b/") ? target.slice(2) : target;
        if (!added.has(currentFile)) added.set(currentFile, []);
      }
      continue;
    }
    if (line.startsWith("@@ ")) {
      const match = line.match(/\+(\d+)/u);
      newLineNo = match ? Number(match[1]) : 1;
      continue;
    }
    if (!currentFile) continue;
    if (line.startsWith("+") && !line.startsWith("+++ ")) {
      added.get(currentFile)?.push({ line: newLineNo, text: line.slice(1) });
      newLineNo += 1;
    } else if (line.startsWith("-") && !line.startsWith("--- ")) {
      removedCount.set(currentFile, (removedCount.get(currentFile) ?? 0) + 1);
    } else if (line.startsWith(" ")) {
      newLineNo += 1;
    }
  }
  return { added, removedCount };
}

function loadProtectedLockEntries(repoRoot: string): LockEntry[] {
  const docPath = NodePath.join(repoRoot, "T4_CUSTOMIZATIONS.md");
  if (!NodeFS.existsSync(docPath)) return [];
  try {
    return parseT4LocksManifest(NodeFS.readFileSync(docPath, "utf8"));
  } catch {
    // Malformed lock manifests are reported by check:t4-locks.
    return [];
  }
}

function isProtectedPath(file: string, entries: readonly LockEntry[]): boolean {
  return entries.some((entry) =>
    entry.paths.some((pattern) => matchesProtectedPath(file, pattern)),
  );
}

/** Validates line budgets, When-to-read headers, and relative Markdown links for T4 core docs. */
export function checkDocBudgetsAndLinks(
  repoRoot: string,
  readText: (relPath: string) => string | null,
  docsT4Files: readonly string[],
): Finding[] {
  const findings: Finding[] = [];
  const checkedDocs: string[] = [];

  const agents = readText("AGENTS.md");
  if (agents !== null) {
    checkedDocs.push("AGENTS.md");
    const lines = countLines(agents);
    if (lines > 100) {
      findings.push({
        rule: "doc-budget",
        file: "AGENTS.md",
        message: `AGENTS.md has ${lines} lines (limit: 100).`,
        fix: "Move detailed rules into docs/t4/*.md and keep AGENTS.md <= 100 lines.",
      });
    }
  }

  const review = readText("REVIEW.md");
  if (review !== null) {
    checkedDocs.push("REVIEW.md");
    const lines = countLines(review);
    if (lines > 60) {
      findings.push({
        rule: "doc-budget",
        file: "REVIEW.md",
        message: `REVIEW.md has ${lines} lines (limit: 60).`,
        fix: "Keep REVIEW.md <= 60 lines focused on severity, evidence, and exclusions.",
      });
    }
  }

  for (const docFile of docsT4Files) {
    const content = readText(docFile);
    if (content === null) continue;
    checkedDocs.push(docFile);
    const firstTen = content.split(/\r?\n/u).slice(0, 10).join("\n");
    if (!firstTen.includes("When to read:")) {
      findings.push({
        rule: "doc-when-to-read",
        file: docFile,
        message: "Missing 'When to read:' trigger header in the first 10 lines.",
        fix: "Add '> **When to read:** <trigger>' near the top of the doc.",
      });
    }
  }

  for (const docFile of checkedDocs) {
    const raw = readText(docFile);
    if (raw === null) continue;
    const stripped = stripFencedCodeBlocks(raw);
    const dir = NodePath.dirname(NodePath.join(repoRoot, docFile));
    for (const match of stripped.matchAll(/\[[^\]]+\]\(([^)\s]+)\)/gu)) {
      const target = match[1]!;
      if (
        target.startsWith("http://") ||
        target.startsWith("https://") ||
        target.startsWith("mailto:") ||
        target.startsWith("file://") ||
        target.startsWith("t3-thread://") ||
        target.startsWith("#")
      ) {
        continue;
      }
      const cleanTarget = target.split("#")[0] ?? "";
      if (!cleanTarget) continue;
      const resolved = NodePath.resolve(dir, cleanTarget);
      if (!NodeFS.existsSync(resolved)) {
        findings.push({
          rule: "doc-broken-link",
          file: docFile,
          message: `Broken relative link '${target}'.`,
          fix: `Update relative link '${target}' to an existing repository path.`,
        });
      }
    }
  }

  return findings;
}

function hasDisallowedRawColor(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*")) {
    return false;
  }
  if (trimmed.includes("design-token-ok:")) return false;
  // Ignore CSS custom property token definitions like `--accent: #123456;`.
  if (/^--[a-z0-9-]+\s*:/iu.test(trimmed)) return false;

  const withoutUrls = trimmed.replace(/url\([^)]*\)|https?:\/\/\S+/giu, "");
  for (const match of withoutUrls.matchAll(RAW_COLOR_RE)) {
    const token = match[0];
    if (NEUTRAL_ALPHA_RE.test(token)) continue;
    return true;
  }
  return false;
}

/** Validates changed file paths and added lines against T4 hygiene, security, and token rules. */
export function checkAddedLineRules(
  changedFiles: readonly string[],
  addedLinesByFile: ReadonlyMap<string, readonly ChangedLine[]>,
): Finding[] {
  const findings: Finding[] = [];

  for (const file of changedFiles) {
    if (BACKUP_FILE_RE.test(file)) {
      findings.push({
        rule: "dirty-artifact",
        file,
        message: "Leftover merge backup file detected.",
        fix: `Delete '${file}' ('rm "${file}"').`,
      });
    }
    if (SECRET_FILE_RE.test(file) && !/\.env\.[^/]*\.example$/iu.test(file)) {
      findings.push({
        rule: "secret-file",
        file,
        message: "Potential secret or credential file should not be committed.",
        fix: `Unstage/remove '${file}' and keep credentials outside the repository.`,
      });
    }
  }

  for (const [file, lines] of addedLinesByFile) {
    if (SKIP_ADDED_HYGIENE_RE.test(file)) continue;
    const isTestFile = /\.(?:test|spec|story)\.[cm]?[jt]sx?$/u.test(file);
    const checkMiddleDot =
      file === "AGENTS.md" ||
      file === "REVIEW.md" ||
      file.startsWith("docs/t4/") ||
      file.startsWith(".agents/") ||
      file.includes("/t4/");
    const checkDocOrProduct =
      file === "AGENTS.md" ||
      file === "REVIEW.md" ||
      file.startsWith("docs/t4/") ||
      file.startsWith("apps/") ||
      file.startsWith("packages/");
    const checkStaleDocs =
      file === "AGENTS.md" ||
      file === "REVIEW.md" ||
      file.startsWith("docs/t4/") ||
      file.startsWith(".agents/");
    const checkTokens = !isTestFile && T4_TOKEN_PATH_RE.test(file);

    for (const entry of lines) {
      if (CONFLICT_MARKER_RE.test(entry.text)) {
        findings.push({
          rule: "conflict-marker",
          file,
          line: entry.line,
          message: "Unresolved Git merge conflict marker.",
          fix: `Resolve all conflict markers in '${file}' before committing.`,
        });
      }
      if (checkMiddleDot && MIDDLE_DOT_RE.test(entry.text)) {
        findings.push({
          rule: "no-middle-dot",
          file,
          line: entry.line,
          message: "Forbidden middle dot character (U+00B7).",
          fix: "Replace U+00B7 with '/', '|', comma, or space.",
        });
      }
      if (checkDocOrProduct && SPARKLES_RE.test(entry.text)) {
        findings.push({
          rule: "no-sparkles-symbol",
          file,
          line: entry.line,
          message: "Forbidden sparkles symbol (U+2728).",
          fix: "Remove sparkles symbol; use chat-bubble or non-star semantic icons.",
        });
      }
      if (checkDocOrProduct && !isTestFile && PERSONAL_PATH_RE.test(entry.text)) {
        findings.push({
          rule: "no-personal-path",
          file,
          line: entry.line,
          message: "Hardcoded personal or machine-specific path detected.",
          fix: "Remove machine-specific personal paths from repository source and docs.",
        });
      }
      if (checkStaleDocs && STALE_DOC_TOKEN_RE.test(entry.text)) {
        findings.push({
          rule: "stale-retired-ref",
          file,
          line: entry.line,
          message: "Retired Bot or outdated model reference detected.",
          fix: "Update to current conventions (native delegate_task and codex/gpt-6.3-astra).",
        });
      }
      if (checkTokens && hasDisallowedRawColor(entry.text)) {
        findings.push({
          rule: "t4-design-token",
          file,
          line: entry.line,
          message: "Raw color literal added in T4 styling code.",
          fix: "Use semantic theme tokens (Web: var(--background|--foreground|--muted|--card|--border|--accent|--radius) or Tailwind token classes; Mobile: Uniwind semantic classes / mobileTheme.ts), or add 'design-token-ok: <reason>'.",
        });
      }
    }
  }

  return findings;
}

function collectDocsT4Files(repoRoot: string, mode: "staged" | "base" | "worktree"): string[] {
  if (mode === "staged") {
    const out = gitRun(repoRoot, ["ls-files", "--cached", "--", "docs/t4/*.md"]);
    return out.split(/\r?\n/u).filter(Boolean);
  }
  const dir = NodePath.join(repoRoot, "docs/t4");
  if (!NodeFS.existsSync(dir)) return [];
  return NodeFS.readdirSync(dir)
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => `docs/t4/${name}`);
}

export function runPrecommitChecks(options: {
  readonly repoRoot?: string;
  readonly staged?: boolean;
  readonly base?: string;
  readonly noLint?: boolean;
}): PrecommitResult {
  const repoRoot = options.repoRoot ?? DEFAULT_REPO_ROOT;
  const mode: "staged" | "base" | "worktree" = options.staged
    ? "staged"
    : options.base
      ? "base"
      : "worktree";

  const changedSet = new Set<string>();
  let diffText = "";

  if (mode === "staged") {
    for (const file of gitRun(repoRoot, [
      "diff",
      "--cached",
      "--name-only",
      "--diff-filter=ACMR",
      "-z",
    ])
      .split("\0")
      .filter(Boolean)) {
      changedSet.add(file);
    }
    diffText = gitRun(repoRoot, ["diff", "--cached", "--no-color", "-U0", "--diff-filter=ACMR"]);
  } else if (mode === "base") {
    const baseRef = options.base!;
    for (const file of gitRun(repoRoot, [
      "diff",
      "--name-only",
      "--diff-filter=ACMR",
      "-z",
      `${baseRef}..HEAD`,
    ])
      .split("\0")
      .filter(Boolean)) {
      changedSet.add(file);
    }
    diffText = gitRun(repoRoot, [
      "diff",
      "--no-color",
      "-U0",
      "--diff-filter=ACMR",
      `${baseRef}..HEAD`,
    ]);
  } else {
    for (const file of gitRun(repoRoot, ["diff", "--name-only", "--diff-filter=ACMR", "-z", "HEAD"])
      .split("\0")
      .filter(Boolean)) {
      changedSet.add(file);
    }
    for (const file of gitRun(repoRoot, ["ls-files", "--others", "--exclude-standard", "-z"])
      .split("\0")
      .filter(Boolean)) {
      changedSet.add(file);
    }
    diffText = gitRun(repoRoot, ["diff", "--no-color", "-U0", "--diff-filter=ACMR", "HEAD"]);
  }

  const { added: addedLines, removedCount } = parseAddedLinesFromDiff(diffText);

  if (mode === "worktree") {
    const untracked = gitRun(repoRoot, ["ls-files", "--others", "--exclude-standard", "-z"])
      .split("\0")
      .filter(Boolean);
    for (const file of untracked) {
      const content = readCandidateText(repoRoot, file, "worktree");
      if (content === null || content.includes("\0")) continue;
      addedLines.set(
        file,
        content.split(/\r?\n/u).map((text, idx) => ({ line: idx + 1, text })),
      );
    }
  }

  const changedFiles = [...changedSet].sort();
  const docsT4Files = collectDocsT4Files(repoRoot, mode);
  const errors: Finding[] = [
    ...checkDocBudgetsAndLinks(
      repoRoot,
      (relPath) => readCandidateText(repoRoot, relPath, mode),
      docsT4Files,
    ),
    ...checkAddedLineRules(changedFiles, addedLines),
  ];

  const advisories: Finding[] = [];
  const lockEntries = loadProtectedLockEntries(repoRoot);
  for (const file of changedFiles) {
    if (!file.startsWith("apps/") && !file.startsWith("packages/")) continue;
    if (
      file.includes("/t4/") ||
      file.startsWith("apps/marketing/") ||
      /\.(?:test|spec|story)\.[cm]?[jt]sx?$/u.test(file) ||
      /\/i18n\/translations\//u.test(file) ||
      isProtectedPath(file, lockEntries)
    ) {
      continue;
    }
    const netAdded = (addedLines.get(file)?.length ?? 0) - (removedCount.get(file) ?? 0);
    if (netAdded > 30) {
      advisories.push({
        rule: "unlocked-host-growth",
        file,
        message: `Unlocked upstream file grew by +${netAdded} net lines in this change.`,
        fix: "If adding T4 feature code (>= 20 lines), consider extracting it to an isolated */t4/* module (ignore for upstream syncs).",
      });
    }
  }

  let lintRan = false;
  let lintFileCount = 0;
  const effectTsgo = NodePath.join(repoRoot, "node_modules/@effect/tsgo/dist/effect-tsgo.cjs");
  const lintStagedScript = NodePath.join(repoRoot, "scripts/lint-staged.ts");

  if (!options.noLint && NodeFS.existsSync(effectTsgo) && NodeFS.existsSync(lintStagedScript)) {
    const unstagedSet =
      mode === "staged"
        ? new Set(gitRun(repoRoot, ["diff", "--name-only", "-z"]).split("\0").filter(Boolean))
        : new Set<string>();

    const lintFiles = changedFiles.filter((file) => {
      if (!LINTABLE_EXT_RE.test(file) || SKIP_LINT_RE.test(file)) return false;
      if (mode === "staged" && unstagedSet.has(file)) {
        advisories.push({
          rule: "partial-stage-lint-skipped",
          file,
          message:
            "Skipped working-tree lint on partially staged file to avoid reading unstaged edits.",
          fix: "Stage the full file or run 'effect-tsgo vp lint <file>' manually.",
        });
        return false;
      }
      return NodeFS.existsSync(NodePath.join(repoRoot, file));
    });

    if (lintFiles.length > 0) {
      lintRan = true;
      lintFileCount = lintFiles.length;
      const res = NodeChildProcess.spawnSync(process.execPath, [lintStagedScript, ...lintFiles], {
        cwd: repoRoot,
        encoding: "utf8",
      });
      if (res.status !== 0) {
        const output = `${res.stdout ?? ""}${res.stderr ?? ""}`.trim();
        errors.push({
          rule: "incremental-lint",
          file: lintFiles.join(", "),
          message: output || `lint-staged exited with status ${res.status}.`,
          fix: "Fix the reported Oxlint/Effect diagnostics and re-run 'vp run check:t4-precommit'.",
        });
      }
    }
  }

  return { errors, advisories, lintRan, lintFileCount };
}

function formatFinding(prefix: string, finding: Finding): string {
  const loc = finding.line ? `${finding.file}:${finding.line}` : finding.file;
  return `${prefix} [${finding.rule}] ${loc}: ${finding.message}\n  Fix: ${finding.fix}`;
}

function main() {
  const argv = process.argv.slice(2);
  let staged = false;
  let noLint = false;
  let base: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--") continue;
    if (arg === "--staged") staged = true;
    else if (arg === "--no-lint") noLint = true;
    else if (arg === "--base" && argv[i + 1]) base = argv[++i]!;
    else if (arg.startsWith("--base=")) base = arg.slice("--base=".length);
  }

  const startedAt = process.hrtime.bigint();
  const result = runPrecommitChecks({ staged, ...(base ? { base } : {}), noLint });
  const elapsedSec = (Number(process.hrtime.bigint() - startedAt) / 1e9).toFixed(2);

  for (const advisory of result.advisories) {
    console.warn(formatFinding("ADVISORY", advisory));
  }
  if (result.errors.length > 0) {
    for (const error of result.errors) {
      console.error(formatFinding("ERROR", error));
    }
    console.error(
      `[check:t4-precommit] FAILED — ${result.errors.length} error(s), ${result.advisories.length} advisory (${elapsedSec}s).`,
    );
    process.exitCode = 1;
    return;
  }

  const lintNote = result.lintRan ? `linted ${result.lintFileCount} file(s)` : "lint skipped";
  console.log(
    `[check:t4-precommit] OK — 0 error(s), ${result.advisories.length} advisory, ${lintNote} (${elapsedSec}s).`,
  );
}

if (import.meta.main) {
  main();
}
