#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- Plain Node CLI script that runs outside any Effect runtime.
// Upstream sync prep: audit/filter commits, batch-apply clean commits, partition into disjoint
// buckets + serial relay segments, and optionally `--pre-expand` via index-free 3-way merge.
// See `.agents/skills/t4-upstream-sync/SKILL.md` for full CLI flags and workflow.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { I18N_DIRS, scanSourceText } from "./check-t4-branding.ts";
import {
  auditUpstreamRange,
  buildCommitPatch,
  compileExcludedSyncPathRegexes,
  isI18nTranslationFile,
  isNeverRedlineHealthPath,
  listCommitFiles,
  type AuditBucket,
  type CommitAudit,
  type SyncConfig,
} from "./check-t4-upstream-audit.ts";

import {
  isMigrationSource,
  migrationDirectory,
  migrationRegistry,
  migrationTests,
  planMigrationAppend,
  type MigrationMapping,
} from "./t4-upstream-migrations.ts";

export interface BucketableCommit {
  readonly sha: string;
  readonly shortSha: string;
  readonly pr: number | null;
  readonly subject: string;
  readonly bucket: AuditBucket;
  readonly reason: string | null;
  readonly locks: readonly {
    readonly number: number;
    readonly id: string;
    readonly files: string[];
  }[];
  readonly files: readonly string[];
  readonly hasI18n: boolean;
  readonly hasBrandingCopy: boolean;
}

export interface SyncExcludeFilters {
  readonly prs?: readonly number[];
  readonly shas?: readonly string[];
  readonly pathPatterns?: readonly string[];
}

export interface ExcludedCommitEntry {
  readonly sha: string;
  readonly shortSha: string;
  readonly pr: number | null;
  readonly subject: string;
  readonly bucket: AuditBucket;
  readonly matchedBy: readonly string[];
  readonly files: readonly string[];
  readonly locks: readonly number[];
}

export interface BucketRelaySegment<T extends BucketableCommit = BucketableCommit> {
  readonly bucketIndex: number;
  readonly segmentIndex: number;
  readonly totalSegments: number;
  readonly mode: "serial-relay";
  readonly commitCount: number;
  readonly fileCount: number;
  readonly lockNumbers: readonly number[];
  readonly startSha: string;
  readonly endSha: string;
  readonly files: readonly string[];
  readonly commits: readonly T[];
}

export interface DisjointBucket<T extends BucketableCommit = BucketableCommit> {
  readonly index: number;
  readonly commitCount: number;
  readonly fileCount: number;
  readonly weight: number;
  readonly lockedCommitCount: number;
  readonly lockNumbers: readonly number[];
  readonly oversized: boolean;
  readonly relaySegments: readonly BucketRelaySegment<T>[];
  readonly files: readonly string[];
  readonly commits: readonly T[];
}

export interface DisjointBucketPlan<T extends BucketableCommit = BucketableCommit> {
  readonly totalCommits: number;
  readonly totalFiles: number;
  readonly componentCount: number;
  readonly oversizedThreshold: number;
  readonly segmentSize: number;
  readonly buckets: readonly DisjointBucket<T>[];
}

export interface AppliedUnlockedCommit {
  readonly sha: string;
  readonly shortSha: string;
  readonly pr: number | null;
  readonly subject: string;
  readonly mode: "exact" | "3way";
  readonly pass: number;
}

export interface AppliedCleanLockedCommit {
  readonly sha: string;
  readonly shortSha: string;
  readonly pr: number | null;
  readonly subject: string;
  readonly locks: readonly number[];
  readonly mode: "exact" | "3way";
  readonly pass: number;
}

export interface SyncPrepResult {
  readonly range: string;
  readonly startSha: string;
  readonly endSha: string;
  readonly endDate: string;
  readonly totalUpstreamCommits: number;
  readonly alreadyAbsorbed: readonly CommitAudit[];
  readonly autoSkippedRedline: readonly CommitAudit[];
  readonly excludedByFilter: readonly ExcludedCommitEntry[];
  readonly i18nOnly: readonly CommitAudit[];
  readonly translationFiles: readonly string[];
  readonly appliedUnlocked: readonly AppliedUnlockedCommit[];
  readonly appliedCleanLocked: readonly AppliedCleanLockedCommit[];
  readonly unlockedCommitSha: string | null;
  readonly cleanLockedCommitSha: string | null;
  readonly bucketPlan: DisjointBucketPlan<BucketableCommit>;
}

export interface CommitRefSummary {
  readonly sha: string;
  readonly shortSha: string;
  readonly pr: number | null;
  readonly subject: string;
}

export type PreExpandConflictReason =
  | "migration-review"
  | "content-conflict"
  | "add-add"
  | "modify-delete"
  | "binary-conflict"
  | "special-mode";

export interface PreExpandConflictEntry {
  readonly file: string;
  readonly reason: PreExpandConflictReason;
  readonly conflictCount: number;
  readonly markersWritten: boolean;
  readonly locks: readonly number[];
  readonly firstConflictCommit: CommitRefSummary;
  readonly combinedCommits?: readonly CommitRefSummary[];
  readonly deferredSubsequentCommits: readonly CommitRefSummary[];
}

export interface PreExpandMissingFileEntry {
  readonly file: string;
  readonly locks: readonly number[];
  readonly commits: readonly CommitRefSummary[];
}

export interface PreExpandHeldFileEntry {
  readonly file: string;
  readonly commits: readonly CommitRefSummary[];
}

export interface PreExpandCleanLockedFileEntry {
  readonly file: string;
  readonly locks: readonly number[];
  readonly commits: readonly CommitRefSummary[];
}

export interface BucketPreExpandInput {
  readonly index?: number;
  readonly bucketIndex?: number;
  readonly segmentIndex?: number;
  readonly totalSegments?: number;
  readonly files: readonly string[];
  readonly commits: readonly BucketableCommit[];
}

export interface SupersedeCandidate {
  readonly file: string;
  readonly kind: "unlocked-drift-align" | "locked-host-supersede-check";
  readonly locks: readonly number[];
  readonly conflictCount: number;
  readonly upstreamCommits: readonly CommitRefSummary[];
}

export interface BucketPreExpandResult {
  readonly sourcePath: string | null;
  readonly label: string;
  readonly totalCommits: number;
  readonly totalFiles: number;
  readonly cleanCommitCount: number;
  readonly partialOrConflictedCommitCount: number;
  readonly cleanCommits: readonly CommitRefSummary[];
  readonly partialOrConflictedCommits: readonly CommitRefSummary[];
  readonly cleanFilesCount: number;
  readonly cleanLockedFiles: readonly PreExpandCleanLockedFileEntry[];
  readonly autoResolved: readonly { path: string; strategy: string; hunks: number }[];
  readonly conflicts: readonly PreExpandConflictEntry[];
  readonly supersedeCandidates: readonly SupersedeCandidate[];
  readonly missingFiles: readonly PreExpandMissingFileEntry[];
  readonly heldFiles: readonly PreExpandHeldFileEntry[];
  readonly migrationMappings: readonly MigrationMapping[];
  readonly brandingAlertFiles: readonly string[];
}

export interface ParsedSyncPrepArgs {
  readonly mode: "prep" | "pre-expand" | "pre-expand-all" | "apply-deferred" | "verify-deferred";
  readonly applyDeferredPath?: string;
  readonly verifyDeferredPath?: string;
  readonly workers?: number;
  readonly takeTheirsDeps?: boolean;
  readonly rangeArg?: string;
  readonly apply: boolean;
  readonly includeCleanLocked: boolean;
  readonly commit: boolean;
  readonly asJson: boolean;
  readonly maxBuckets?: number;
  readonly segmentSize?: number;
  readonly oversizedThreshold?: number;
  readonly outDir?: string;
  readonly exclude: SyncExcludeFilters;
  readonly preExpandPath?: string;
  readonly reportPath?: string;
  readonly writeConflicts: boolean;
  readonly force: boolean;
}

const defaultRepoRoot = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "..",
);

const DEFAULT_OVERSIZED_BUCKET_THRESHOLD = 40;
const DEFAULT_RELAY_SEGMENT_SIZE = 35;
const MAX_FIXPOINT_PASSES = 6;
const CONFLICT_MARKER_LINE = /^<{7} /mu;
const BRAND_ADDED_LINE = /^\+.*\bT3(?:[\s-]|%20)(?:Code|Connect)s?\b/mu;

const AUTO_APPLY_HOLD_PATTERNS: readonly RegExp[] = [
  /^pnpm-lock\.yaml$/u,
  /^patches\//u,
  /^\.t4-upstream-sync\.json$/u,
  /^T4_CUSTOMIZATIONS\.md$/u,
  /^apps\/mobile\/deps\//u,
];

const HEAVY_PATH_PATTERNS: readonly RegExp[] = [
  /^apps\/server\/src\/git\//u,
  /^apps\/server\/src\/vcs\//u,
  /^apps\/server\/src\/orchestration-v2\//u,
  /^apps\/server\/src\/workspace\//u,
  /^apps\/server\/src\/persistence\/Migrations/u,
];

function gitExec(repoRoot: string, args: readonly string[]): string {
  return NodeChildProcess.execFileSync("git", [...args], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
  });
}

function readCommitBlobs(repoRoot: string, changes: Map<string, RawCommitFileChange>) {
  const ids = new Set<string>();
  for (const change of changes.values()) {
    if (change.oldMode.startsWith("100")) ids.add(change.oldId);
    if (change.newMode.startsWith("100")) ids.add(change.newId);
  }
  const blobs = new Map<string, Buffer>();
  if (ids.size === 0) return blobs;
  const idList = [...ids];
  const CHUNK_SIZE = 500;
  // Batch output is binary. Read the byte count so newlines and embedded NULs stay intact.
  for (let start = 0; start < idList.length; start += CHUNK_SIZE) {
    const chunk = idList.slice(start, start + CHUNK_SIZE);
    const data = NodeChildProcess.execFileSync("git", ["cat-file", "--batch"], {
      cwd: repoRoot,
      input: chunk.join("\n") + "\n",
      maxBuffer: 128 * 1024 * 1024,
    });
    let offset = 0;
    for (const id of chunk) {
      const end = data.indexOf(10, offset);
      const [oid, type, length] = data.toString("ascii", offset, end).split(" ");
      const size = Number(length);
      offset = end + 1;
      if (
        oid !== id ||
        type !== "blob" ||
        !Number.isSafeInteger(size) ||
        data[offset + size] !== 10
      ) {
        throw new Error(`Invalid cat-file response for ${id}`);
      }
      blobs.set(id, data.subarray(offset, offset + size));
      offset += size + 1;
    }
  }
  return blobs;
}

function isBinaryBuffer(buf: Buffer): boolean {
  const limit = Math.min(buf.length, 8192);
  for (let i = 0; i < limit; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function toCommitRef(commit: {
  readonly sha: string;
  readonly shortSha: string;
  readonly pr: number | null;
  readonly subject: string;
}): CommitRefSummary {
  return {
    sha: commit.sha,
    shortSha: commit.shortSha,
    pr: commit.pr,
    subject: commit.subject,
  };
}

export function filterSyncCommitFiles(
  files: readonly string[],
  redlineRegexes: readonly RegExp[],
): {
  readonly kept: string[];
  readonly skippedI18n: string[];
  readonly skippedRedline: string[];
} {
  const kept: string[] = [];
  const skippedI18n: string[] = [];
  const skippedRedline: string[] = [];
  for (const file of files) {
    if (file.startsWith(".repos/")) continue;
    if (isI18nTranslationFile(file)) {
      skippedI18n.push(file);
      continue;
    }
    if (!isNeverRedlineHealthPath(file) && redlineRegexes.some((rx) => rx.test(file))) {
      skippedRedline.push(file);
      continue;
    }
    kept.push(file);
  }
  return { kept, skippedI18n, skippedRedline };
}

export function shouldHoldFromAutoApply(files: readonly string[]): boolean {
  return files.some((file) => AUTO_APPLY_HOLD_PATTERNS.some((rx) => rx.test(file)));
}

export interface CompiledExcludeFilters {
  readonly prs: ReadonlySet<number>;
  readonly shas: readonly string[];
  readonly pathRegexes: readonly { readonly pattern: string; readonly regex: RegExp }[];
}

export function compileExcludeFilters(filters?: SyncExcludeFilters): CompiledExcludeFilters {
  const prs = new Set<number>((filters?.prs ?? []).filter((n) => Number.isInteger(n) && n > 0));
  const shas = [
    ...new Set(
      (filters?.shas ?? []).map((s) => s.trim().toLowerCase()).filter((s) => s.length > 0),
    ),
  ];
  const pathRegexes = [
    ...new Set((filters?.pathPatterns ?? []).map((p) => p.trim()).filter((p) => p.length > 0)),
  ].map((pattern) => ({ pattern, regex: new RegExp(pattern, "iu") }));
  return { prs, shas, pathRegexes };
}

export function matchExcludeFilters(
  commit: {
    readonly sha: string;
    readonly shortSha: string;
    readonly pr: number | null;
  },
  rawFiles: readonly string[],
  compiled: CompiledExcludeFilters,
): string[] {
  const matches: string[] = [];
  if (commit.pr !== null && compiled.prs.has(commit.pr)) {
    matches.push(`pr:#${commit.pr}`);
  }
  const shaLower = commit.sha.toLowerCase();
  const shortLower = commit.shortSha.toLowerCase();
  for (const shaFilter of compiled.shas) {
    if (
      shaLower === shaFilter ||
      shortLower === shaFilter ||
      (shaFilter.length >= 4 && shaLower.startsWith(shaFilter))
    ) {
      matches.push(`sha:${shaFilter}`);
      break;
    }
  }
  // A path filter drops a commit only when every file matches; mixed commits keep their other
  // files (the matching ones are stripped like redline paths).
  for (const { pattern, regex } of compiled.pathRegexes) {
    if (rawFiles.length > 0 && rawFiles.every((file) => regex.test(file))) {
      matches.push(`path:${pattern}`);
    }
  }
  return matches;
}

export function computeCommitComplexityWeight(item: {
  readonly files: readonly string[];
  readonly locks: readonly unknown[];
}): number {
  let weight = 1;
  if (item.locks.length > 0) weight += 2;
  if (item.files.some((file) => HEAVY_PATH_PATTERNS.some((rx) => rx.test(file)))) {
    weight += 1.5;
  }
  if (item.files.length >= 6) weight += 0.5;
  return weight;
}

export function buildBucketRelaySegments<T extends BucketableCommit>(
  bucketIndex: number,
  commits: readonly T[],
  options?: {
    readonly oversizedThreshold?: number;
    readonly segmentSize?: number;
  },
): {
  readonly oversized: boolean;
  readonly relaySegments: readonly BucketRelaySegment<T>[];
} {
  const oversizedThreshold = Math.max(
    1,
    options?.oversizedThreshold ?? DEFAULT_OVERSIZED_BUCKET_THRESHOLD,
  );
  const segmentSize = Math.max(1, options?.segmentSize ?? DEFAULT_RELAY_SEGMENT_SIZE);

  if (commits.length <= oversizedThreshold) {
    return { oversized: false, relaySegments: [] };
  }

  const totalSegments = Math.ceil(commits.length / segmentSize);
  // Spread commits evenly across totalSegments (still strictly <= segmentSize and chronological)
  // so the last relay segment is never a tiny 2-commit stub.
  const baseSize = Math.floor(commits.length / totalSegments);
  const remainder = commits.length % totalSegments;

  const relaySegments: BucketRelaySegment<T>[] = [];
  let cursor = 0;
  for (let segIdx = 0; segIdx < totalSegments; segIdx += 1) {
    const size = baseSize + (segIdx < remainder ? 1 : 0);
    const slice = commits.slice(cursor, cursor + size);
    cursor += size;
    const files = [...new Set(slice.flatMap((c) => c.files))].sort();
    const lockNumbers = [...new Set(slice.flatMap((c) => c.locks.map((l) => l.number)))].sort(
      (a, b) => a - b,
    );
    relaySegments.push({
      bucketIndex,
      segmentIndex: segIdx + 1,
      totalSegments,
      mode: "serial-relay",
      commitCount: slice.length,
      fileCount: files.length,
      lockNumbers,
      startSha: slice[0]!.shortSha,
      endSha: slice[slice.length - 1]!.shortSha,
      files,
      commits: slice,
    });
  }

  return { oversized: true, relaySegments };
}

export function partitionCommitsIntoDisjointBuckets<T extends BucketableCommit>(
  commits: readonly T[],
  options?: {
    readonly maxBuckets?: number;
    readonly targetCommitsPerBucket?: number;
    readonly fileWeights?: ReadonlyMap<string, number>;
    readonly oversizedThreshold?: number;
    readonly segmentSize?: number;
  },
): DisjointBucketPlan<T> {
  const oversizedThreshold = Math.max(
    1,
    options?.oversizedThreshold ?? DEFAULT_OVERSIZED_BUCKET_THRESHOLD,
  );
  const segmentSize = Math.max(1, options?.segmentSize ?? DEFAULT_RELAY_SEGMENT_SIZE);

  if (commits.length === 0) {
    return {
      totalCommits: 0,
      totalFiles: 0,
      componentCount: 0,
      oversizedThreshold,
      segmentSize,
      buckets: [],
    };
  }

  const maxBuckets = Math.max(1, options?.maxBuckets ?? 5);
  const targetCommitsPerBucket = Math.max(1, options?.targetCommitsPerBucket ?? 15);

  const parent = commits.map((_, idx) => idx);
  const find = (x: number): number => {
    let cur = x;
    while (parent[cur] !== cur) {
      parent[cur] = parent[parent[cur]!]!;
      cur = parent[cur]!;
    }
    return cur;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const fileOwner = new Map<string, number>();
  for (let i = 0; i < commits.length; i += 1) {
    for (const file of commits[i]!.files) {
      const prev = fileOwner.get(file);
      if (prev === undefined) fileOwner.set(file, i);
      else union(prev, i);
    }
  }

  const componentMap = new Map<number, number[]>();
  for (let i = 0; i < commits.length; i += 1) {
    const root = find(i);
    const list = componentMap.get(root);
    if (list) list.push(i);
    else componentMap.set(root, [i]);
  }

  const components = [...componentMap.values()].map((indices) => {
    const fileSet = new Set<string>();
    let weight = 0;
    for (const idx of indices) {
      const commit = commits[idx]!;
      if (!options?.fileWeights) weight += computeCommitComplexityWeight(commit);
      for (const file of commit.files) fileSet.add(file);
    }
    if (options?.fileWeights)
      for (const file of fileSet) weight += options.fileWeights.get(file) ?? 0;
    return { indices, fileSet, weight };
  });

  // Longest Processing Time (LPT) packing by descending complexity weight keeps buckets balanced.
  components.sort((a, b) => b.weight - a.weight || b.indices.length - a.indices.length);

  const desiredBuckets = Math.min(
    maxBuckets,
    Math.max(1, Math.ceil(commits.length / targetCommitsPerBucket)),
    components.length,
  );

  const bins = Array.from({ length: desiredBuckets }, () => ({
    indices: [] as number[],
    weight: 0,
  }));

  for (const component of components) {
    let best = bins[0]!;
    for (const bin of bins) {
      if (
        bin.weight < best.weight ||
        (bin.weight === best.weight && bin.indices.length < best.indices.length)
      ) {
        best = bin;
      }
    }
    best.indices.push(...component.indices);
    best.weight += component.weight;
  }

  const seenFiles = new Map<string, number>();
  const buckets: DisjointBucket<T>[] = bins
    .filter((bin) => bin.indices.length > 0)
    .map((bin, idx) => {
      // Preserve chronological commit order inside each bucket so stacked upstream chains apply cleanly.
      const ordered = [...bin.indices].sort((a, b) => a - b).map((i) => commits[i]!);
      const files = [...new Set(ordered.flatMap((c) => c.files))].sort();
      const lockNumbers = [...new Set(ordered.flatMap((c) => c.locks.map((l) => l.number)))].sort(
        (a, b) => a - b,
      );

      for (const file of files) {
        const existingBucket = seenFiles.get(file);
        if (existingBucket !== undefined) {
          throw new Error(
            `[t4:sync-prep] Disjointness invariant violated: '${file}' appeared in both bucket ${existingBucket} and bucket ${idx + 1}`,
          );
        }
        seenFiles.set(file, idx + 1);
      }

      const bucketIndex = idx + 1;
      const { oversized, relaySegments } = buildBucketRelaySegments(bucketIndex, ordered, {
        oversizedThreshold,
        segmentSize,
      });

      return {
        index: bucketIndex,
        commitCount: ordered.length,
        fileCount: files.length,
        weight: Math.round(bin.weight * 10) / 10,
        lockedCommitCount: ordered.filter((c) => c.locks.length > 0).length,
        lockNumbers,
        oversized,
        relaySegments,
        files,
        commits: ordered,
      };
    });

  return {
    totalCommits: commits.length,
    totalFiles: seenFiles.size,
    componentCount: components.length,
    oversizedThreshold,
    segmentSize,
    buckets,
  };
}

export function assertSafeSyncWorktree(
  repoRoot: string,
  options?: { readonly allowedDirtyDisjointFiles?: readonly string[]; readonly force?: boolean },
): void {
  const branch = gitExec(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  if (branch === "main" || branch === "master" || branch === "HEAD") {
    throw new Error(
      `[t4:sync-prep] Refusing mutation on branch '${branch}'. Create an isolated sync worktree branch first (e.g. git worktree add ../t4code-sync-YYYYMMDD -b t4/upstream-sync-YYYYMMDD main).`,
    );
  }
  if (options?.force) return;
  const dirtyRaw = gitExec(repoRoot, ["status", "--porcelain", "-z"]);
  if (dirtyRaw.length === 0) return;

  if (!options?.allowedDirtyDisjointFiles) {
    throw new Error(
      `[t4:sync-prep] Refusing --apply in a dirty worktree. Commit or clean pending edits first.`,
    );
  }

  const owned = new Set(options.allowedDirtyDisjointFiles);
  const overlapping: string[] = [];
  const entries = dirtyRaw.split("\0");
  for (let idx = 0; idx < entries.length; idx += 1) {
    const entry = entries[idx]!;
    if (entry.length < 4) continue;
    const status = entry.slice(0, 2);
    const filePath = entry.slice(3);
    if (owned.has(filePath)) overlapping.push(filePath);
    if (status.includes("R") || status.includes("C")) {
      idx += 1;
      const origPath = entries[idx];
      if (origPath && owned.has(origPath)) overlapping.push(origPath);
    }
  }
  if (overlapping.length > 0) {
    throw new Error(
      `[t4:sync-prep] Refusing --pre-expand because owned bucket files already have uncommitted edits (${overlapping.slice(0, 5).join(", ")}${overlapping.length > 5 ? ", ..." : ""}). Commit, revert, or pass --force.`,
    );
  }
}

function hasWorktreeConflictMarkers(repoRoot: string, files: readonly string[]): boolean {
  for (const file of files) {
    const absPath = NodePath.join(repoRoot, file);
    if (!NodeFS.existsSync(absPath)) continue;
    const stat = NodeFS.lstatSync(absPath);
    if (!stat.isFile()) continue;
    const buf = NodeFS.readFileSync(absPath);
    if (isBinaryBuffer(buf)) continue;
    if (CONFLICT_MARKER_LINE.test(buf.toString("utf8"))) return true;
  }
  return false;
}

function rollbackToSavedTree(
  repoRoot: string,
  savedTree: string,
  files: readonly string[],
  preexistingFiles: ReadonlySet<string>,
): void {
  gitExec(repoRoot, ["read-tree", "--reset", "-u", savedTree]);
  for (const file of files) {
    if (preexistingFiles.has(file)) continue;
    const absPath = NodePath.join(repoRoot, file);
    if (NodeFS.existsSync(absPath)) {
      NodeFS.rmSync(absPath, { force: true });
    }
  }
}

function tryApplyPatchToIndexAndWorktree(params: {
  readonly repoRoot: string;
  readonly patch: string;
  readonly files: readonly string[];
  readonly allowThreeWay: boolean;
}): "exact" | "3way" | null {
  const { repoRoot, patch, files, allowThreeWay } = params;
  if (!patch.trim()) return null;

  const exactCheck = NodeChildProcess.spawnSync("git", ["apply", "--index", "--check", "-"], {
    cwd: repoRoot,
    input: patch,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (exactCheck.status === 0) {
    const exactApply = NodeChildProcess.spawnSync("git", ["apply", "--index", "-"], {
      cwd: repoRoot,
      input: patch,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    if (exactApply.status === 0) return "exact";
  }

  if (!allowThreeWay) return null;

  // Snapshot the staged tree before attempting --3way so any failed merge rolls back atomically
  // without discarding earlier commits staged in the same pass.
  const savedTree = gitExec(repoRoot, ["write-tree"]).trim();
  const preexistingFiles = new Set(
    files.filter((file) => NodeFS.existsSync(NodePath.join(repoRoot, file))),
  );
  const threeWay = NodeChildProcess.spawnSync("git", ["apply", "--3way", "--index", "-"], {
    cwd: repoRoot,
    input: patch,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (threeWay.status === 0) {
    if (!hasWorktreeConflictMarkers(repoRoot, files)) return "3way";
    rollbackToSavedTree(repoRoot, savedTree, files, preexistingFiles);
    return null;
  }

  rollbackToSavedTree(repoRoot, savedTree, files, preexistingFiles);
  return null;
}

interface RawCommitFileChange {
  readonly file: string;
  readonly status: "A" | "M" | "D" | "T" | string;
  readonly oldId: string;
  readonly newId: string;
  readonly oldMode: string;
  readonly newMode: string;
}

function readCommitFileChanges(
  repoRoot: string,
  sha: string,
  files: readonly string[],
): Map<string, RawCommitFileChange> {
  const map = new Map<string, RawCommitFileChange>();
  if (files.length === 0) return map;
  const raw = gitExec(repoRoot, [
    "diff-tree",
    "--no-commit-id",
    "--raw",
    "--no-abbrev",
    "--no-renames",
    "--root",
    "-r",
    "-z",
    sha,
    "--",
    ...files,
  ]);
  const tokens = raw.split("\0");
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const meta = tokens[i]!;
    const file = tokens[i + 1]!;
    if (!meta.startsWith(":") || !file) continue;
    const parts = meta.slice(1).trim().split(/\s+/u);
    if (parts.length < 5) continue;
    const oldMode = parts[0]!;
    const newMode = parts[1]!;
    const status = parts[4]!.slice(0, 1);
    map.set(file, { file, status, oldMode, newMode, oldId: parts[2]!, newId: parts[3]! });
  }
  return map;
}

// A clean git apply can still reuse a shipped ID. Validate the entire migration append
// before writing any part of the commit, including companion tests and the long-step list.
function prepareMigrationFiles(
  repoRoot: string,
  sha: string,
  changes: ReadonlyMap<string, RawCommitFileChange>,
  blobs: ReadonlyMap<string, Buffer>,
) {
  const registry = changes.get(migrationRegistry);
  if (registry?.status !== "M" || registry.oldMode !== "100644" || registry.newMode !== "100644")
    return null;
  const current = NodePath.join(repoRoot, migrationRegistry);
  if (!NodeFS.lstatSync(current, { throwIfNoEntry: false })?.isFile()) return null;
  const local = NodeFS.readFileSync(current);
  const plan = planMigrationAppend(
    blobs.get(registry.oldId)!.toString("utf8"),
    blobs.get(registry.newId)!.toString("utf8"),
    local.toString("utf8"),
  );
  if (!plan) return null;
  const directory = NodePath.join(repoRoot, migrationDirectory);
  if (!NodeFS.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) return null;
  const path = (id: number, name: string) =>
    migrationDirectory + String(id).padStart(3, "0") + "_" + name + ".ts";
  const { previous } = plan;
  const last = NodePath.join(repoRoot, path(previous.localId, previous.name));
  const upstream = NodeChildProcess.spawnSync(
    "git",
    ["cat-file", "blob", sha + "^:" + path(previous.upstreamId, previous.name)],
    { cwd: repoRoot, timeout: 15000 },
  );
  if (
    upstream.status !== 0 ||
    !NodeFS.lstatSync(last, { throwIfNoEntry: false })?.isFile() ||
    !NodeFS.readFileSync(last).equals(upstream.stdout)
  )
    return null;
  const filenames = NodeFS.readdirSync(directory);
  const targets = new Map<string, string>();
  for (const { upstreamId, localId, name } of plan.mappings) {
    const file = path(upstreamId, name);
    const target = path(localId, name);
    const change = changes.get(file);
    if (change?.status !== "A" || change.newMode !== "100644") return null;
    const source = blobs.get(change.newId)!;
    if (isBinaryBuffer(source) || CONFLICT_MARKER_LINE.test(source.toString("utf8"))) return null;
    const matches = filenames.filter((f) => {
      const row = /^(\d+)_(\w+)\.ts$/u.exec(f);
      return row && (Number(row[1]) === localId || row[2] === name);
    });
    if (plan.installed.has(name)) {
      const abs = NodePath.join(repoRoot, target);
      if (
        matches.length !== 1 ||
        !NodeFS.lstatSync(abs, { throwIfNoEntry: false })?.isFile() ||
        !NodeFS.readFileSync(abs).equals(source)
      )
        return null;
    } else if (
      matches.length ||
      NodeFS.lstatSync(NodePath.join(repoRoot, target), { throwIfNoEntry: false })
    )
      return null;
    targets.set(file, target);
  }
  for (const file of changes.keys()) {
    if (isMigrationSource(file) && file !== migrationRegistry && !targets.has(file)) return null;
  }
  return { ...plan, local, targets };
}

function countConflictBlocks(content: string): number {
  const matches = content.match(/^<{7} /gmu);
  return matches ? matches.length : 0;
}

const depSections = new Set([
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
  "overrides",
  "patchedDependencies",
  "catalog",
]);

const diff3Hunk =
  /^<<<<<<< T4 \(ours\)\r?\n([\s\S]*?)^\|{7} upstream-base [^\n]*\n([\s\S]*?)^=======\r?\n([\s\S]*?)^>>>>>>> upstream [^\n]*(?:\n|$)/gmu;

function dependencyEntries(file: string, prefix: string, section: string, suffix: string): boolean {
  const lines = section.split("\n").filter((line) => line.trim());
  if (!lines.length) return true;
  if (file === "pnpm-workspace.yaml") {
    const context = prefix
      .split("\n")
      .filter((line) => line.trim() && !line.trimStart().startsWith("#"));
    const parent = context.findLast((line) => /^\S/u.test(line))?.trim();
    if (parent === "catalogs:") {
      if (!/^  [\w-]+:\s*$/u.test(context.findLast((line) => /^ {2}\S/u.test(line)) ?? ""))
        return false;
      return lines.every((line) => /^ {4}\S/u.test(line) && yamlDependency.test(line.trim()));
    }
    return (
      !!parent &&
      depSections.has(parent.slice(0, -1)) &&
      parent.endsWith(":") &&
      lines.every((line) => /^ {2}\S/u.test(line) && yamlDependency.test(line.trim()))
    );
  }

  // Tag the edited values, then verify their actual JSON paths (scripts and arbitrary metadata can look like dependency maps).
  const marker = "__t4_sync_dep_probe__";
  if ((prefix + suffix + section).includes(marker)) return false;
  const entry = /^(\s*"(?:[^"\\]|\\.)+"\s*:\s*)"(?:[^"\\]|\\.)*"(\s*,?\s*)$/u;
  if (!lines.every((line) => entry.test(line))) return false;
  const tagged = lines.map((line) => line.replace(entry, `$1"${marker}"$2`)).join("\n");
  try {
    const json = JSON.parse(prefix + tagged + suffix);
    const values = [json.version, json.packageManager];
    for (const key of depSections) {
      values.push(...Object.values(json[key] ?? {}));
      if (key === "overrides" || key === "patchedDependencies")
        values.push(...Object.values(json.pnpm?.[key] ?? {}));
    }
    return values.filter((value) => value === marker).length === lines.length;
  } catch {
    return false;
  }
}
const yamlDependency = /^(?:"[^"]+"|'[^']+'|[\w@./-]+):\s+(?:"[^"]*"|'[^']*'|[\w@^~./:+*-]+)\s*$/u;

function unionAdditions(base: string, ours: string, theirs: string): string | null {
  if (!base) return ours + theirs;
  // Base must survive as one contiguous block, exactly once, on each side; otherwise a repeated
  // line such as `});` could anchor one side's insertion inside the other's new block.
  const split = (side: string) => {
    const at = side.indexOf(base);
    return at < 0 || (at > 0 && side[at - 1] !== "\n") || side.indexOf(base, at + 1) >= 0
      ? null
      : [side.slice(0, at), side.slice(at + base.length)];
  };
  const left = split(ours);
  const right = split(theirs);
  if (!left || !right) return null;
  return left[0]! + right[0]! + base + left[1]! + right[1]!;
}

// Only a complete translated message with simple GT placeholders can be proven to be
// display copy. Paths, compatibility markers and expressions stay with the reviewer.
function brandMessage(file: string, line: string) {
  if (
    !/^[ \t]*msg`(?:[^`$\\\n]|\$\{\{ *(?:\w+: *)?\w+(?:\.\w+)* *\}\})+`,?\n$/u.test(line) ||
    !/\bT3 (?:Code|Connect)s?\b/u.test(line) ||
    line.includes("/") ||
    scanSourceText(file, line).length === 0
  )
    return null;
  return line.replace(/\bT3 (?=(?:Code|Connect)s?\b)/gu, "T4 ");
}

function buildSupersedeCandidates(
  conflicts: readonly PreExpandConflictEntry[],
): SupersedeCandidate[] {
  const candidates: SupersedeCandidate[] = [];
  for (const entry of conflicts) {
    const upstreamCommits = [
      entry.firstConflictCommit,
      ...(entry.combinedCommits ?? []),
      ...entry.deferredSubsequentCommits,
    ];
    if (entry.locks.length === 0) {
      candidates.push({
        file: entry.file,
        kind: "unlocked-drift-align",
        locks: [],
        conflictCount: entry.conflictCount,
        upstreamCommits,
      });
    } else if (
      upstreamCommits.some((c) => /^(?:feat|perf|refactor)\b/iu.test(c.subject)) ||
      entry.conflictCount >= 3
    ) {
      candidates.push({
        file: entry.file,
        kind: "locked-host-supersede-check",
        locks: entry.locks,
        conflictCount: entry.conflictCount,
        upstreamCommits,
      });
    }
  }
  return candidates;
}

export function resolveConflictHunks(
  file: string,
  content: string,
  _decisions: NonNullable<SyncConfig["lockDecisions"]> = [],
  takeTheirsDeps = false,
) {
  // Never silently drop upstream hunks via legacy "ours" lock decisions; keep diff3 markers
  // visible so coordinators/workers evaluate whether upstream supersedes or improves T4 code.
  const strategy = /\.test\.(?:tsx?|mjs)$/u.test(file)
    ? "union-additions"
    : !takeTheirsDeps &&
        (NodePath.basename(file) === "package.json" || file === "pnpm-workspace.yaml")
      ? "ours-deps"
      : /^apps\/(?:web|desktop|mobile)\/src\/.*\.tsx?$/u.test(file)
        ? "brand-copy"
        : null;
  let hunks = 0;
  if (!strategy) return { content, strategy, hunks };
  const merged = content.replace(
    diff3Hunk,
    (whole: string, ours: string, base: string, theirs: string, offset: number) => {
      if ([ours, base, theirs].some((s) => /^(?:<{7}|>{7}|\|{7}|={7})(?: |$)/mu.test(s)))
        return whole;
      let result = ours;
      if (strategy === "brand-copy") {
        const translated = brandMessage(file, theirs);
        if (translated === null || (ours !== translated && ours !== brandMessage(file, base)))
          return whole;
        result = translated;
      } else if (strategy === "ours-deps") {
        const prefix = content.slice(0, offset).replace(diff3Hunk, "$1");
        const suffix = content.slice(offset + whole.length).replace(diff3Hunk, "$1");
        if (![ours, base, theirs].every((s) => dependencyEntries(file, prefix, s, suffix)))
          return whole;
      } else if (strategy === "union-additions") {
        if (theirs.split("\n").length < base.split("\n").length) return whole;
        const union = unionAdditions(base, ours, theirs);
        if (union === null) return whole;
        result = union;
      }
      hunks++;
      return result;
    },
  );
  return { content: merged, strategy, hunks };
}

function writeBufferWithMode(absPath: string, content: Buffer, mode: string): void {
  NodeFS.mkdirSync(NodePath.dirname(absPath), { recursive: true });
  NodeFS.writeFileSync(absPath, content);
  if (mode === "100755") {
    NodeFS.chmodSync(absPath, 0o755);
  }
}

export function preExpandBucket(options: {
  readonly repoRoot?: string;
  readonly takeTheirsDeps?: boolean;
  readonly combineFollowups?: boolean;
  readonly bucket: BucketPreExpandInput;
  readonly sourcePath?: string;
  readonly writeConflicts?: boolean;
  readonly force?: boolean;
  readonly reportPath?: string;
  readonly outDir?: string;
}): BucketPreExpandResult {
  const repoRoot = options.repoRoot ?? defaultRepoRoot;
  const writeConflicts = options.writeConflicts ?? true;
  const { bucket } = options;
  const configPath = NodePath.join(repoRoot, ".t4-upstream-sync.json");
  const decisions = NodeFS.existsSync(configPath)
    ? (JSON.parse(NodeFS.readFileSync(configPath, "utf8")) as SyncConfig).lockDecisions
    : [];
  const resolved = new Map<string, { path: string; strategy: string; hunks: number }>();

  assertSafeSyncWorktree(repoRoot, {
    allowedDirtyDisjointFiles: bucket.files,
    ...(options.force ? { force: true } : {}),
  });

  const label =
    bucket.segmentIndex !== undefined
      ? `bucket-${bucket.bucketIndex ?? bucket.index ?? 1}-segment-${bucket.segmentIndex}`
      : `bucket-${bucket.index ?? bucket.bucketIndex ?? 1}`;

  const locksByFile = new Map<string, Set<number>>();
  for (const commit of bucket.commits) {
    for (const lock of commit.locks) {
      for (const file of lock.files) {
        let set = locksByFile.get(file);
        if (!set) {
          set = new Set<number>();
          locksByFile.set(file, set);
        }
        set.add(lock.number);
      }
    }
  }
  const locksForFile = (file: string): number[] =>
    [...(locksByFile.get(file) ?? [])].sort((a, b) => a - b);

  const conflictsByFile = new Map<
    string,
    {
      readonly file: string;
      readonly reason: PreExpandConflictReason;
      readonly conflictCount: number;
      readonly markersWritten: boolean;
      readonly locks: readonly number[];
      readonly firstConflictCommit: CommitRefSummary;
      readonly combinedCommits?: readonly CommitRefSummary[];
      readonly deferredSubsequentCommits: CommitRefSummary[];
    }
  >();
  const missingByFile = new Map<string, CommitRefSummary[]>();
  const heldByFile = new Map<string, CommitRefSummary[]>();
  const cleanCommitsByFile = new Map<string, CommitRefSummary[]>();
  const migrationMappings: MigrationMapping[] = [];
  const brandingAlertFiles = new Set<string>();
  const cleanCommits: CommitRefSummary[] = [];
  const partialOrConflictedCommits: CommitRefSummary[] = [];

  const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t4-pre-expand-"));
  const oursTmp = NodePath.join(tmpDir, "ours");
  const baseTmp = NodePath.join(tmpDir, "base");
  const theirsTmp = NodePath.join(tmpDir, "theirs");

  const mergeText = (
    ours: Buffer,
    base: Buffer,
    theirs: Buffer,
    first: CommitRefSummary,
    last: CommitRefSummary,
  ) => {
    NodeFS.writeFileSync(oursTmp, ours);
    NodeFS.writeFileSync(baseTmp, base);
    NodeFS.writeFileSync(theirsTmp, theirs);

    return NodeChildProcess.spawnSync(
      "git",
      [
        "merge-file",
        "-p",
        "--diff3",
        "-L",
        "T4 (ours)",
        "-L",
        `upstream-base (${first.shortSha}^)`,
        "-L",
        `upstream (${last.shortSha})`,
        oursTmp,
        baseTmp,
        theirsTmp,
      ],
      {
        cwd: repoRoot,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      },
    );
  };

  // Keep the pre-conflict T4 text. A gap in the upstream blob chain can be an excluded PR.
  const chains = new Map<string, { ours: Buffer; base: Buffer; tip: string; theirs: Buffer }>();

  const recordClean = (file: string, ref: CommitRefSummary): void => {
    const list = cleanCommitsByFile.get(file);
    if (list) list.push(ref);
    else cleanCommitsByFile.set(file, [ref]);
  };
  const recordMissing = (file: string, ref: CommitRefSummary): void => {
    const list = missingByFile.get(file);
    if (list) list.push(ref);
    else missingByFile.set(file, [ref]);
  };
  const recordHeld = (file: string, ref: CommitRefSummary): void => {
    const list = heldByFile.get(file);
    if (list) list.push(ref);
    else heldByFile.set(file, [ref]);
  };

  try {
    for (const commit of bucket.commits) {
      const ref = toCommitRef(commit);
      const changes = readCommitFileChanges(repoRoot, commit.sha, commit.files);
      const blobs = readCommitBlobs(repoRoot, changes);
      let commitClean = true;

      const migration = !commit.files.some(isMigrationSource)
        ? undefined
        : commit.files.some((f) => conflictsByFile.has(f) || missingByFile.has(f))
          ? null
          : prepareMigrationFiles(repoRoot, commit.sha, changes, blobs);
      if (migration) migrationMappings.push(...migration.mappings);
      for (const original of commit.files) {
        const file = migration?.targets.get(original) ?? original;
        if (isI18nTranslationFile(file) || shouldHoldFromAutoApply([file])) {
          recordHeld(file, ref);
          commitClean = false;
          continue;
        }

        const change = changes.get(original);
        const existingConflict = conflictsByFile.get(file);
        if (existingConflict) {
          existingConflict.deferredSubsequentCommits.push(ref);
          const chain = chains.get(file);
          if (chain) {
            const next = change && blobs.get(change.newId);
            if (
              change?.status === "M" &&
              change.oldId === chain.tip &&
              change.oldMode === "100644" &&
              change.newMode === "100644" &&
              next &&
              !isBinaryBuffer(next) &&
              !CONFLICT_MARKER_LINE.test(next.toString("utf8"))
            ) {
              chain.tip = change.newId;
              chain.theirs = Buffer.from(next);
            } else {
              chains.delete(file);
            }
          }
          commitClean = false;
          continue;
        }

        if (migration === null) {
          conflictsByFile.set(file, {
            file,
            reason: "migration-review",
            conflictCount: 1,
            markersWritten: false,
            locks: locksForFile(file),
            firstConflictCommit: ref,
            deferredSubsequentCommits: [],
          });
          commitClean = false;
          continue;
        }
        if (!change) continue;

        if (
          change.oldMode === "120000" ||
          change.newMode === "120000" ||
          change.oldMode === "160000" ||
          change.newMode === "160000"
        ) {
          conflictsByFile.set(file, {
            file,
            reason: "special-mode",
            conflictCount: 1,
            markersWritten: false,
            locks: locksForFile(file),
            firstConflictCommit: ref,
            deferredSubsequentCommits: [],
          });
          commitClean = false;
          continue;
        }

        const absPath = NodePath.join(repoRoot, file);
        const exists = NodeFS.existsSync(absPath);

        if (change.status === "A") {
          let theirs = blobs.get(change.newId) ?? null;
          if (
            theirs &&
            migration &&
            !isMigrationSource(file) &&
            file.endsWith(".ts") &&
            !isBinaryBuffer(theirs)
          ) {
            const text = theirs
              .toString("utf8")
              .replace(/^(\s*\/.*?\bMigration )(\d+)\b/gmu, (line, prefix: string, id: string) => {
                const step = migration.mappings.find((m) => m.upstreamId === Number(id));
                return step ? prefix + step.localId : line;
              });
            theirs = Buffer.from(text);
          }
          if (theirs === null) {
            recordMissing(file, ref);
            commitClean = false;
            continue;
          }
          if (!exists) {
            writeBufferWithMode(absPath, theirs, change.newMode);
            recordClean(file, ref);
            if (commit.hasBrandingCopy && !isBinaryBuffer(theirs)) {
              if (/\bT3(?:[\s-]|%20)(?:Code|Connect)s?\b/u.test(theirs.toString("utf8"))) {
                brandingAlertFiles.add(file);
              }
            }
            continue;
          }
          const ours = NodeFS.readFileSync(absPath);
          if (ours.equals(theirs)) {
            recordClean(file, ref);
            continue;
          }
          conflictsByFile.set(file, {
            file,
            reason: "add-add",
            conflictCount: 1,
            markersWritten: false,
            locks: locksForFile(file),
            firstConflictCommit: ref,
            deferredSubsequentCommits: [],
          });
          commitClean = false;
          continue;
        }

        if (change.status === "D") {
          if (!exists) {
            recordClean(file, ref);
            continue;
          }
          const base = blobs.get(change.oldId) ?? null;
          const ours = NodeFS.readFileSync(absPath);
          if (base !== null && ours.equals(base)) {
            NodeFS.rmSync(absPath, { force: true });
            recordClean(file, ref);
            continue;
          }
          conflictsByFile.set(file, {
            file,
            reason: "modify-delete",
            conflictCount: 1,
            markersWritten: false,
            locks: locksForFile(file),
            firstConflictCommit: ref,
            deferredSubsequentCommits: [],
          });
          commitClean = false;
          continue;
        }

        // Modified file
        if (!exists) {
          recordMissing(file, ref);
          commitClean = false;
          continue;
        }

        const ours = NodeFS.readFileSync(absPath);
        let base = blobs.get(change.oldId) ?? null;
        let theirs = blobs.get(change.newId) ?? null;
        if (migration && file === migrationRegistry) {
          base = migration.local;
          theirs = Buffer.from(migration.registry);
        } else if (migration && file === migrationTests && base && theirs) {
          base = Buffer.from(migration.translateTest(base.toString("utf8")));
          theirs = Buffer.from(migration.translateTest(theirs.toString("utf8")));
        }
        if (base === null || theirs === null) {
          recordMissing(file, ref);
          commitClean = false;
          continue;
        }

        if (ours.equals(theirs)) {
          recordClean(file, ref);
          continue;
        }
        if (ours.equals(base)) {
          writeBufferWithMode(absPath, theirs, change.newMode);
          recordClean(file, ref);
          if (commit.hasBrandingCopy) {
            const filePatch = buildCommitPatch(repoRoot, commit.sha, false, [file]);
            if (BRAND_ADDED_LINE.test(filePatch)) brandingAlertFiles.add(file);
          }
          continue;
        }

        if (isBinaryBuffer(ours) || isBinaryBuffer(base) || isBinaryBuffer(theirs)) {
          conflictsByFile.set(file, {
            file,
            reason: "binary-conflict",
            conflictCount: 1,
            markersWritten: false,
            locks: locksForFile(file),
            firstConflictCommit: ref,
            deferredSubsequentCommits: [],
          });
          commitClean = false;
          continue;
        }

        if (CONFLICT_MARKER_LINE.test(ours.toString("utf8"))) {
          conflictsByFile.set(file, {
            file,
            reason: "content-conflict",
            conflictCount: countConflictBlocks(ours.toString("utf8")),
            markersWritten: true,
            locks: locksForFile(file),
            firstConflictCommit: ref,
            deferredSubsequentCommits: [],
          });
          commitClean = false;
          continue;
        }

        const mergeRes = mergeText(ours, base, theirs, ref, ref);
        if (mergeRes.status === 0) {
          writeBufferWithMode(absPath, Buffer.from(mergeRes.stdout, "utf8"), change.newMode);
          recordClean(file, ref);
          if (commit.hasBrandingCopy) {
            const filePatch = buildCommitPatch(repoRoot, commit.sha, false, [file]);
            if (BRAND_ADDED_LINE.test(filePatch)) brandingAlertFiles.add(file);
          }
          continue;
        }

        // Exit status 1..127 from git merge-file reports the number of conflict regions; <0 / >=128 is fatal.
        if (
          mergeRes.error ||
          mergeRes.status === null ||
          mergeRes.status >= 128 ||
          !countConflictBlocks(mergeRes.stdout)
        ) {
          throw (
            mergeRes.error ?? new Error(`git merge-file failed for ${file}: ${mergeRes.stderr}`)
          );
        }
        const merged = resolveConflictHunks(
          file,
          mergeRes.stdout,
          decisions,
          options.takeTheirsDeps,
        );
        const conflictCount = countConflictBlocks(merged.content);
        const canWriteMarkers = writeConflicts && conflictCount > 0;
        if (!conflictCount || canWriteMarkers) {
          writeBufferWithMode(absPath, Buffer.from(merged.content), change.newMode);
        }
        if (!conflictCount && merged.strategy) {
          resolved.set(file, {
            path: file,
            strategy: merged.strategy,
            hunks: (resolved.get(file)?.hunks ?? 0) + merged.hunks,
          });
          recordClean(file, ref);
          if (
            commit.hasBrandingCopy &&
            /\bT3(?:[\s-]|%20)(?:Code|Connect)s?\b/u.test(merged.content)
          )
            brandingAlertFiles.add(file);
          continue;
        }
        if (
          options.combineFollowups &&
          canWriteMarkers &&
          change.status === "M" &&
          change.oldMode === "100644" &&
          change.newMode === "100644"
        ) {
          chains.set(file, {
            ours,
            base: Buffer.from(base),
            tip: change.newId,
            theirs: Buffer.alloc(0),
          });
        }
        conflictsByFile.set(file, {
          file,
          reason: "content-conflict",
          conflictCount,
          markersWritten: canWriteMarkers,
          locks: locksForFile(file),
          firstConflictCommit: ref,
          deferredSubsequentCommits: [],
        });
        commitClean = false;
      }

      if (commitClean) cleanCommits.push(ref);
      else partialOrConflictedCommits.push(ref);
    }

    // Merge a continuous series once against the original T4 file. Keep the individual
    // refs for review and verification. Fall back to sequential replay on any uncertainty.
    for (const [file, chain] of chains) {
      const entry = conflictsByFile.get(file)!;
      const last = entry.deferredSubsequentCommits.at(-1);
      if (!last) continue;
      const result = mergeText(
        chain.ours,
        chain.base,
        chain.theirs,
        entry.firstConflictCommit,
        last,
      );
      if (result.error || result.status === null || result.status < 0 || result.status >= 128)
        continue;
      if (result.status > 0 && !countConflictBlocks(result.stdout)) continue;
      const { content } = resolveConflictHunks(
        file,
        result.stdout,
        decisions,
        options.takeTheirsDeps,
      );
      const conflictCount = countConflictBlocks(content);
      // A follow-up should cost at most one new decision. Keep larger rewrites separate.
      if (
        conflictCount === 0 ||
        conflictCount > entry.conflictCount + entry.deferredSubsequentCommits.length
      )
        continue;
      writeBufferWithMode(NodePath.join(repoRoot, file), Buffer.from(content), "100644");
      if (/\bT3(?:[\s-]|%20)(?:Code|Connect)s?\b/u.test(content)) brandingAlertFiles.add(file);
      conflictsByFile.set(file, {
        ...entry,
        conflictCount,
        combinedCommits: entry.deferredSubsequentCommits,
        deferredSubsequentCommits: [],
      });
    }
  } finally {
    NodeFS.rmSync(tmpDir, { recursive: true, force: true });
  }

  const conflicts: PreExpandConflictEntry[] = [...conflictsByFile.values()].sort((a, b) =>
    a.file.localeCompare(b.file),
  );
  const missingFiles: PreExpandMissingFileEntry[] = [...missingByFile.entries()]
    .map(([file, commits]) => ({ file, locks: locksForFile(file), commits }))
    .sort((a, b) => a.file.localeCompare(b.file));
  const heldFiles: PreExpandHeldFileEntry[] = [...heldByFile.entries()]
    .map(([file, commits]) => ({ file, commits }))
    .sort((a, b) => a.file.localeCompare(b.file));

  const cleanOnlyFiles = [...cleanCommitsByFile.entries()].filter(
    ([file]) => !conflictsByFile.has(file) && !missingByFile.has(file) && !heldByFile.has(file),
  );
  const cleanLockedFiles: PreExpandCleanLockedFileEntry[] = cleanOnlyFiles
    .map(([file, commits]) => ({ file, locks: locksForFile(file), commits }))
    .filter((entry) => entry.locks.length > 0)
    .sort((a, b) => a.file.localeCompare(b.file));

  const result: BucketPreExpandResult = {
    sourcePath: options.sourcePath ?? null,
    label,
    totalCommits: bucket.commits.length,
    totalFiles: bucket.files.length,
    cleanCommitCount: cleanCommits.length,
    partialOrConflictedCommitCount: partialOrConflictedCommits.length,
    cleanCommits,
    partialOrConflictedCommits,
    cleanFilesCount: cleanOnlyFiles.length,
    cleanLockedFiles,
    autoResolved: [...resolved.values()].filter(
      (entry) => !conflictsByFile.has(entry.path) && !missingByFile.has(entry.path),
    ),
    conflicts,
    supersedeCandidates: buildSupersedeCandidates(conflicts),
    missingFiles,
    heldFiles,
    migrationMappings,
    brandingAlertFiles: [...brandingAlertFiles].sort(),
  };

  const targetReportPath =
    options.reportPath ??
    (options.outDir ? NodePath.join(options.outDir, `pre-expand-${label}.json`) : undefined);
  if (targetReportPath) {
    NodeFS.mkdirSync(NodePath.dirname(targetReportPath), { recursive: true });
    NodeFS.writeFileSync(targetReportPath, `${JSON.stringify(result, null, 2)}\n`, "utf8");
  }

  return result;
}

export function runSyncPrep(options: {
  readonly repoRoot?: string;
  readonly rangeArg?: string;
  readonly apply?: boolean;
  readonly includeCleanLocked?: boolean;
  readonly commit?: boolean;
  readonly maxBuckets?: number;
  readonly segmentSize?: number;
  readonly oversizedThreshold?: number;
  readonly outDir?: string;
  readonly exclude?: SyncExcludeFilters;
}): SyncPrepResult {
  const repoRoot = options.repoRoot ?? defaultRepoRoot;
  const rawSyncConfig = JSON.parse(
    NodeFS.readFileSync(NodePath.join(repoRoot, ".t4-upstream-sync.json"), "utf8"),
  ) as SyncConfig;
  const compiledExclude = compileExcludeFilters(options.exclude);
  const excludedPathPatterns = compiledExclude.pathRegexes.map((entry) => entry.pattern);
  const syncConfig = {
    ...rawSyncConfig,
    redlinePathPatterns: [...rawSyncConfig.redlinePathPatterns, ...excludedPathPatterns],
  };
  const redlineRegexes = compileExcludedSyncPathRegexes(syncConfig);
  const hasExcludes =
    compiledExclude.prs.size > 0 ||
    compiledExclude.shas.length > 0 ||
    compiledExclude.pathRegexes.length > 0;

  const report = auditUpstreamRange({
    repoRoot,
    ...(options.rangeArg ? { rangeArg: options.rangeArg } : {}),
    syncConfig,
  });

  if (options.apply) {
    assertSafeSyncWorktree(repoRoot);
  }

  const alreadyAbsorbed = report.audits.filter((a) => a.bucket === "ALREADY_ABSORBED");
  const autoSkippedRedline = report.audits.filter((a) => a.bucket === "AUTO_SKIP_REDLINE");

  const rawFilesBySha = new Map<string, string[]>();
  const getRawFiles = (sha: string): string[] => {
    let files = rawFilesBySha.get(sha);
    if (!files) {
      files = listCommitFiles(repoRoot, sha);
      rawFilesBySha.set(sha, files);
    }
    return files;
  };

  const excludedByFilter: ExcludedCommitEntry[] = [];
  const excludedShas = new Set<string>();
  const activeAudits: CommitAudit[] = [];

  for (const audit of report.audits) {
    if (audit.bucket === "ALREADY_ABSORBED" || audit.bucket === "AUTO_SKIP_REDLINE") {
      continue;
    }
    if (hasExcludes) {
      const rawFiles = getRawFiles(audit.sha);
      const matchedBy = matchExcludeFilters(audit, rawFiles, compiledExclude);
      if (matchedBy.length > 0) {
        excludedShas.add(audit.sha);
        excludedByFilter.push({
          sha: audit.sha,
          shortSha: audit.shortSha,
          pr: audit.pr,
          subject: audit.subject,
          bucket: audit.bucket,
          matchedBy,
          files: filterSyncCommitFiles(rawFiles, redlineRegexes).kept,
          locks: audit.locks.map((l) => l.number),
        });
        continue;
      }
    }
    activeAudits.push(audit);
  }

  const i18nOnly = activeAudits.filter((a) => a.bucket === "I18N_ONLY");
  // A catalog can accompany only excluded source paths (e.g. mobile-nitro tests).
  // Derive the generator's input list independently of the code bucket.
  const supported = new Set<string>();
  for (const dir of I18N_DIRS) {
    const config = NodePath.join(repoRoot, dir, "../../../gt.config.json");
    if (!NodeFS.existsSync(config)) continue;
    const { defaultLocale, locales } = JSON.parse(NodeFS.readFileSync(config, "utf8")) as {
      defaultLocale: string;
      locales: string[];
    };
    for (const locale of [defaultLocale, ...locales]) supported.add(dir + "/" + locale + ".json");
  }
  const catalogs = new Set<string>();
  for (const audit of report.audits) {
    if (!audit.hasI18n) continue;
    const files = getRawFiles(audit.sha);
    if (hasExcludes && matchExcludeFilters(audit, files, compiledExclude).length) continue;
    for (const file of files) {
      if (supported.has(file) && !redlineRegexes.some((rx) => rx.test(file))) catalogs.add(file);
    }
  }
  const translationFiles = [...catalogs].sort();

  const candidateAudits = activeAudits.filter(
    (a) =>
      a.bucket === "CLEAN_DIRECT" ||
      a.bucket === "NEEDS_ADAPT_UNLOCKED" ||
      a.bucket === "TOUCHES_LOCK" ||
      a.bucket === "MERGE_COMMIT",
  );

  const enriched = new Map<string, BucketableCommit>();
  for (const audit of candidateAudits) {
    const rawFiles = getRawFiles(audit.sha);
    const { kept } = filterSyncCommitFiles(rawFiles, redlineRegexes);
    enriched.set(audit.sha, {
      sha: audit.sha,
      shortSha: audit.shortSha,
      pr: audit.pr,
      subject: audit.subject,
      bucket: audit.bucket,
      reason: audit.reason,
      locks: audit.locks,
      files: kept,
      hasI18n: audit.hasI18n,
      hasBrandingCopy: audit.hasBrandingCopy,
    });
  }

  const appliedUnlocked: AppliedUnlockedCommit[] = [];
  const appliedCleanLocked: AppliedCleanLockedCommit[] = [];
  let unlockedCommitSha: string | null = null;
  let cleanLockedCommitSha: string | null = null;

  const appliedShas = new Set<string>();

  if (options.apply) {
    // Pass 1: iterative fixpoint over unlocked commits (exact first, then clean --3way).
    let pendingUnlocked = candidateAudits.filter(
      (a) =>
        (a.bucket === "CLEAN_DIRECT" || a.bucket === "NEEDS_ADAPT_UNLOCKED") &&
        !a.hasBrandingCopy &&
        !shouldHoldFromAutoApply(enriched.get(a.sha)!.files) &&
        !enriched.get(a.sha)!.files.some(isMigrationSource),
    );
    let pass = 1;
    while (pendingUnlocked.length > 0 && pass <= MAX_FIXPOINT_PASSES) {
      let appliedInPass = 0;
      const nextPending: CommitAudit[] = [];
      for (const audit of pendingUnlocked) {
        const item = enriched.get(audit.sha)!;
        if (item.files.length === 0) continue;
        const patch = buildCommitPatch(repoRoot, audit.sha, false, item.files);
        const mode = tryApplyPatchToIndexAndWorktree({
          repoRoot,
          patch,
          files: item.files,
          allowThreeWay: true,
        });
        if (mode !== null) {
          appliedShas.add(audit.sha);
          appliedUnlocked.push({
            sha: audit.sha,
            shortSha: audit.shortSha,
            pr: audit.pr,
            subject: audit.subject,
            mode,
            pass,
          });
          appliedInPass += 1;
        } else {
          nextPending.push(audit);
        }
      }
      pendingUnlocked = nextPending;
      if (appliedInPass === 0) break;
      pass += 1;
    }

    if (
      options.commit &&
      appliedUnlocked.length > 0 &&
      gitExec(repoRoot, ["diff", "--cached", "--name-only"]).trim().length > 0
    ) {
      gitExec(repoRoot, [
        "commit",
        "-m",
        `chore(sync): batch-apply ${appliedUnlocked.length} clean unlocked upstream commits (${report.range})`,
      ]);
      unlockedCommitSha = gitExec(repoRoot, ["rev-parse", "--short=10", "HEAD"]).trim();
    }

    // Pass 2 (optional): combined fixpoint over clean 3-way lock-adjacent commits (no added T3
    // branding copy, no held manual paths) + any remaining unlocked commits unblocked by them.
    if (options.includeCleanLocked) {
      let pendingCombined = candidateAudits.filter((a) => {
        if (appliedShas.has(a.sha)) return false;
        const item = enriched.get(a.sha)!;
        if (
          item.files.length === 0 ||
          a.hasBrandingCopy ||
          shouldHoldFromAutoApply(item.files) ||
          item.files.some(isMigrationSource)
        )
          return false;
        if (a.bucket === "TOUCHES_LOCK") return true;
        return a.bucket === "CLEAN_DIRECT" || a.bucket === "NEEDS_ADAPT_UNLOCKED";
      });
      let pass2AppliedCount = 0;
      let pass2CascadedUnlockedCount = 0;
      let lockedPass = 1;
      while (pendingCombined.length > 0 && lockedPass <= MAX_FIXPOINT_PASSES) {
        let appliedInPass = 0;
        const nextPending: CommitAudit[] = [];
        for (const audit of pendingCombined) {
          const item = enriched.get(audit.sha)!;
          const patch = buildCommitPatch(repoRoot, audit.sha, false, item.files);
          const mode = tryApplyPatchToIndexAndWorktree({
            repoRoot,
            patch,
            files: item.files,
            allowThreeWay: true,
          });
          if (mode !== null) {
            appliedShas.add(audit.sha);
            pass2AppliedCount += 1;
            if (audit.bucket === "TOUCHES_LOCK") {
              appliedCleanLocked.push({
                sha: audit.sha,
                shortSha: audit.shortSha,
                pr: audit.pr,
                subject: audit.subject,
                locks: item.locks.map((l) => l.number),
                mode,
                pass: lockedPass,
              });
            } else {
              pass2CascadedUnlockedCount += 1;
              appliedUnlocked.push({
                sha: audit.sha,
                shortSha: audit.shortSha,
                pr: audit.pr,
                subject: audit.subject,
                mode,
                pass: pass + lockedPass,
              });
            }
            appliedInPass += 1;
          } else {
            nextPending.push(audit);
          }
        }
        pendingCombined = nextPending;
        if (appliedInPass === 0) break;
        lockedPass += 1;
      }

      if (
        options.commit &&
        pass2AppliedCount > 0 &&
        gitExec(repoRoot, ["diff", "--cached", "--name-only"]).trim().length > 0
      ) {
        const cascadeSuffix =
          pass2CascadedUnlockedCount > 0
            ? ` + ${pass2CascadedUnlockedCount} cascaded unlocked`
            : "";
        gitExec(repoRoot, [
          "commit",
          "-m",
          `chore(sync): port ${appliedCleanLocked.length} clean lock-adjacent${cascadeSuffix} upstream commits (${report.range})`,
        ]);
        cleanLockedCommitSha = gitExec(repoRoot, ["rev-parse", "--short=10", "HEAD"]).trim();
      }
    }
  }

  const remaining = candidateAudits
    .filter((a) => !appliedShas.has(a.sha) && !excludedShas.has(a.sha))
    .map((a) => enriched.get(a.sha)!)
    .filter((item) => item.files.length > 0);

  const bucketPlan = partitionCommitsIntoDisjointBuckets(remaining, {
    ...(options.maxBuckets !== undefined ? { maxBuckets: options.maxBuckets } : {}),
    ...(options.segmentSize !== undefined ? { segmentSize: options.segmentSize } : {}),
    ...(options.oversizedThreshold !== undefined
      ? { oversizedThreshold: options.oversizedThreshold }
      : {}),
  });

  const result: SyncPrepResult = {
    range: report.range,
    startSha: report.startSha,
    endSha: report.endSha,
    endDate: report.endDate,
    totalUpstreamCommits: report.counts.total,
    alreadyAbsorbed,
    autoSkippedRedline,
    excludedByFilter,
    i18nOnly,
    translationFiles,
    appliedUnlocked,
    appliedCleanLocked,
    unlockedCommitSha,
    cleanLockedCommitSha,
    bucketPlan,
  };

  if (options.outDir) {
    NodeFS.mkdirSync(options.outDir, { recursive: true });
    NodeFS.writeFileSync(
      NodePath.join(options.outDir, "summary.json"),
      `${JSON.stringify(result, null, 2)}\n`,
      "utf8",
    );
    if (excludedByFilter.length > 0) {
      NodeFS.writeFileSync(
        NodePath.join(options.outDir, "excluded.json"),
        `${JSON.stringify(excludedByFilter, null, 2)}\n`,
        "utf8",
      );
    }
    for (const bucket of bucketPlan.buckets) {
      NodeFS.writeFileSync(
        NodePath.join(options.outDir, `bucket-${bucket.index}.json`),
        `${JSON.stringify(bucket, null, 2)}\n`,
        "utf8",
      );
      for (const segment of bucket.relaySegments) {
        NodeFS.writeFileSync(
          NodePath.join(
            options.outDir,
            `bucket-${bucket.index}-segment-${segment.segmentIndex}.json`,
          ),
          `${JSON.stringify(segment, null, 2)}\n`,
          "utf8",
        );
      }
    }
  }

  return result;
}

function parsePrList(raw: string): number[] {
  const prs: number[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim().replace(/^#/u, "");
    if (!trimmed) continue;
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isInteger(parsed) || parsed <= 0 || String(parsed) !== trimmed) {
      throw new Error(`[t4:sync-prep] Invalid PR number in --exclude-pr: '${part}'`);
    }
    prs.push(parsed);
  }
  return prs;
}

function parseShaList(raw: string): string[] {
  return raw
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part.length > 0);
}

export function parseSyncPrepArgs(argv: readonly string[]): ParsedSyncPrepArgs {
  const args = argv.filter((a) => a !== "--");
  let apply = false;
  let includeCleanLocked = false;
  let commit = false;
  let asJson = false;
  let maxBuckets: number | undefined;
  let segmentSize: number | undefined;
  let oversizedThreshold: number | undefined;
  let outDir: string | undefined;
  let preExpandAll = false;
  let takeTheirsDeps = false;
  let workers = 3;
  let preExpandPath: string | undefined;
  let applyDeferredPath: string | undefined;
  let verifyDeferredPath: string | undefined;
  let reportPath: string | undefined;
  let writeConflicts = true;
  let force = false;
  const excludePrs: number[] = [];
  const excludeShas: string[] = [];
  const excludePaths: string[] = [];
  const positional: string[] = [];

  const readValue = (flag: string, arg: string, index: number): [string, number] => {
    const prefix = `${flag}=`;
    if (arg.startsWith(prefix)) return [arg.slice(prefix.length), index];
    const next = args[index + 1];
    if (!next) {
      throw new Error(`[t4:sync-prep] Missing value for ${flag}`);
    }
    return [next, index + 1];
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--apply") apply = true;
    else if (arg === "--include-clean-locked") includeCleanLocked = true;
    else if (arg === "--commit") commit = true;
    else if (arg === "--json") asJson = true;
    else if (arg === "--no-write-conflicts") writeConflicts = false;
    else if (arg === "--pre-expand-all") preExpandAll = true;
    else if (arg === "--deps=take-theirs") takeTheirsDeps = true;
    else if (arg.startsWith("--workers=")) {
      workers = Number(arg.slice(10));
      if (!Number.isSafeInteger(workers) || workers < 1) throw new Error("Invalid --workers");
    } else if (arg === "--force") force = true;
    else if (arg === "--buckets" || arg.startsWith("--buckets=")) {
      const [val, nextI] = readValue("--buckets", arg, i);
      i = nextI;
      maxBuckets = Number.parseInt(val, 10);
    } else if (arg === "--segment-size" || arg.startsWith("--segment-size=")) {
      const [val, nextI] = readValue("--segment-size", arg, i);
      i = nextI;
      segmentSize = Number.parseInt(val, 10);
    } else if (arg === "--oversized-threshold" || arg.startsWith("--oversized-threshold=")) {
      const [val, nextI] = readValue("--oversized-threshold", arg, i);
      i = nextI;
      oversizedThreshold = Number.parseInt(val, 10);
    } else if (arg === "--out" || arg.startsWith("--out=")) {
      const [val, nextI] = readValue("--out", arg, i);
      i = nextI;
      outDir = val;
    } else if (arg === "--exclude-pr" || arg.startsWith("--exclude-pr=")) {
      const [val, nextI] = readValue("--exclude-pr", arg, i);
      i = nextI;
      excludePrs.push(...parsePrList(val));
    } else if (arg === "--exclude-sha" || arg.startsWith("--exclude-sha=")) {
      const [val, nextI] = readValue("--exclude-sha", arg, i);
      i = nextI;
      excludeShas.push(...parseShaList(val));
    } else if (arg === "--exclude-path" || arg.startsWith("--exclude-path=")) {
      const [val, nextI] = readValue("--exclude-path", arg, i);
      i = nextI;
      if (val.trim()) excludePaths.push(val.trim());
    } else if (arg === "--pre-expand" || arg.startsWith("--pre-expand=")) {
      const [val, nextI] = readValue("--pre-expand", arg, i);
      i = nextI;
      preExpandPath = val;
    } else if (arg === "--apply-deferred" || arg.startsWith("--apply-deferred=")) {
      const [val, nextI] = readValue("--apply-deferred", arg, i);
      i = nextI;
      applyDeferredPath = val;
    } else if (arg === "--verify-deferred" || arg.startsWith("--verify-deferred=")) {
      const [val, nextI] = readValue("--verify-deferred", arg, i);
      i = nextI;
      verifyDeferredPath = val;
    } else if (arg === "--report" || arg.startsWith("--report=")) {
      const [val, nextI] = readValue("--report", arg, i);
      i = nextI;
      reportPath = val;
    } else if (arg.startsWith("-")) {
      throw new Error(`[t4:sync-prep] Unknown flag: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  if (verifyDeferredPath !== undefined) {
    return {
      mode: "verify-deferred",
      verifyDeferredPath,
      apply: false,
      includeCleanLocked: false,
      commit: false,
      asJson,
      exclude: {},
      writeConflicts,
      force,
    };
  }
  if (applyDeferredPath !== undefined) {
    return {
      mode: "apply-deferred",
      applyDeferredPath,
      apply: false,
      includeCleanLocked: false,
      commit: false,
      asJson,
      exclude: {},
      writeConflicts,
      force,
    };
  }
  if (preExpandAll && (!outDir || preExpandPath))
    throw new Error("--pre-expand-all requires --out and no --pre-expand");
  if (preExpandPath !== undefined || preExpandAll) {
    if (positional.length > 0) {
      throw new Error(
        `[t4:sync-prep] Unexpected positional args with --pre-expand: ${positional.join(" ")}`,
      );
    }
    return {
      mode: preExpandAll ? "pre-expand-all" : "pre-expand",
      ...(preExpandAll ? { workers } : {}),
      ...(takeTheirsDeps ? { takeTheirsDeps } : {}),
      apply: false,
      includeCleanLocked: false,
      commit: false,
      asJson,
      ...(outDir ? { outDir } : {}),
      exclude: {},
      ...(preExpandPath ? { preExpandPath } : {}),
      ...(reportPath ? { reportPath } : {}),
      writeConflicts,
      force,
    };
  }

  if (positional.length > 1) {
    throw new Error(`[t4:sync-prep] Unexpected extra positional args: ${positional.join(" ")}`);
  }

  return {
    mode: "prep",
    ...(positional[0] ? { rangeArg: positional[0] } : {}),
    apply,
    includeCleanLocked,
    commit,
    asJson,
    ...(maxBuckets !== undefined && Number.isFinite(maxBuckets) ? { maxBuckets } : {}),
    ...(segmentSize !== undefined && Number.isFinite(segmentSize) ? { segmentSize } : {}),
    ...(oversizedThreshold !== undefined && Number.isFinite(oversizedThreshold)
      ? { oversizedThreshold }
      : {}),
    ...(outDir ? { outDir } : {}),
    exclude: {
      ...(excludePrs.length > 0 ? { prs: excludePrs } : {}),
      ...(excludeShas.length > 0 ? { shas: excludeShas } : {}),
      ...(excludePaths.length > 0 ? { pathPatterns: excludePaths } : {}),
    },
    writeConflicts,
    force,
  };
}

// Root-level files and package manifests break every worker's lint/test runs while they hold
// markers, so the coordinator resolves them before dispatching workers.
const COORDINATOR_FIRST_PATTERN =
  /^[^/]+$|(?:^|\/)(?:package\.json|tsconfig[^/]*\.json|vite(?:st)?\.config\.[^/]+)$/u;

export function isCoordinatorFirstFile(file: string): boolean {
  return COORDINATOR_FIRST_PATTERN.test(file);
}

// Conflicts are resolved and deferred commits replayed per file, so one upstream commit's files
// may go to different workers. Packing by directory keeps related files together, and splitting
// heavy directories deeper keeps one cross-cutting commit from making a single giant worker.
export function packFilesByArea(
  weights: ReadonlyMap<string, number>,
  workers: number,
): { files: string[]; weight: number }[] {
  const fileWeight = (file: string) => Math.max(weights.get(file) ?? 0, 0.25);
  const group = (files: readonly string[], depth: number) => {
    const units = new Map<string, string[]>();
    for (const file of files) {
      const key = file.split("/").slice(0, depth).join("/");
      units.set(key, [...(units.get(key) ?? []), file]);
    }
    return [...units.values()].map((unitFiles) => ({
      files: unitFiles.sort(),
      weight: unitFiles.reduce((sum, file) => sum + fileWeight(file), 0),
      depth,
    }));
  };
  const files = [...weights.keys()];
  const target = files.reduce((sum, file) => sum + fileWeight(file), 0) / Math.max(workers, 1);
  // A large cross-client sync fits three workers plus the coordinator. Keep shared
  // contracts with providers and keep each client in one context when the loads allow it.
  if (workers === 4) {
    const areas = Array.from({ length: 4 }, () => ({ files: [] as string[], weight: 0 }));
    for (const file of files) {
      const index = file.startsWith("apps/web/")
        ? 0
        : /^(?:apps\/mobile|packages\/(?:client-runtime|shared))\//u.test(file)
          ? 1
          : file.startsWith("apps/server/") &&
              !/^apps\/server\/(?:src\/(?:orchestration-v2|provider|persistence|testUtils)|testkit|stories|integration|replays)\//u.test(
                file,
              )
            ? 2
            : 3;
      const area = areas[index]!;
      area.files.push(file);
      area.weight += fileWeight(file);
    }
    if (
      areas.every(
        (area) =>
          area.weight >= target * 0.65 && area.weight <= target * 1.35 && area.files.length > 0,
      )
    ) {
      for (const area of areas) area.files.sort();
      return areas;
    }
  }
  let units = group(files, 2);
  for (let depth = 3; depth <= 6; depth++) {
    units = units.flatMap((unit) => {
      if (unit.weight <= target || unit.depth !== depth - 1) return [unit];
      const children = group(unit.files, depth);
      // Stop at single files: per-file fragments scatter one directory across every worker.
      const hasDirectory = children.some((child) => child.files.length > 1);
      return children.length === 1 || hasDirectory ? children : [unit];
    });
  }
  units.sort((a, b) => b.weight - a.weight || a.files[0]!.localeCompare(b.files[0]!));
  const bins = Array.from({ length: workers }, () => ({ files: [] as string[], weight: 0 }));
  for (const unit of units) {
    const lightest = bins.reduce((best, bin) => (bin.weight < best.weight ? bin : best));
    lightest.files.push(...unit.files);
    lightest.weight += unit.weight;
  }
  return bins.filter((bin) => bin.files.length > 0).sort((a, b) => b.weight - a.weight);
}

const DEPENDENCY_MANIFEST_PATTERN = /(?:^|\/)package\.json$|^pnpm-workspace\.yaml$/u;

// Workers can't lint or test against stale node_modules, so a range that bumps dependencies
// needs one install by the coordinator before anyone is dispatched.
export function changedDependencyManifests(repoRoot: string, base = "main"): string[] {
  const result = NodeChildProcess.spawnSync("git", ["diff", "--name-only", base, "--"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (result.status !== 0) return [];
  return result.stdout
    .split("\n")
    .filter(
      (file) => DEPENDENCY_MANIFEST_PATTERN.test(file) && !file.startsWith("apps/mobile-nitro/"),
    );
}

// A new test can apply even though the entire implementation lives under different paths in T4.
export function missingImplementationFiles(
  commit: Pick<BucketableCommit, "sha" | "files">,
  missing: ReadonlyMap<string, Pick<PreExpandMissingFileEntry, "commits">>,
): readonly string[] {
  const files = commit.files.filter((file) => !/\.(?:test|spec|story)\./u.test(file));
  return files.every((file) => missing.get(file)?.commits.some((ref) => ref.sha === commit.sha))
    ? files
    : [];
}

export function preExpandAll(
  outDir: string,
  workers: number,
  options: Pick<ParsedSyncPrepArgs, "force" | "writeConflicts" | "takeTheirsDeps">,
) {
  const plan = JSON.parse(
    NodeFS.readFileSync(NodePath.join(outDir, "summary.json"), "utf8"),
  ) as SyncPrepResult;
  const migrationMappings: MigrationMapping[] = [];
  const brandingAlertFiles = new Set<string>();
  const conflicts = new Map<string, PreExpandConflictEntry>();
  const missing = new Map<string, PreExpandMissingFileEntry>();
  const weights = new Map<string, number>();
  const relevant: BucketableCommit[] = [];
  const missingImplementations: (CommitRefSummary & { files: readonly string[] })[] = [];
  for (const { index } of plan.bucketPlan.buckets) {
    const sourcePath = NodePath.join(outDir, `bucket-${index}.json`);
    const bucket = JSON.parse(NodeFS.readFileSync(sourcePath, "utf8")) as BucketPreExpandInput;
    const report = preExpandBucket({
      bucket,
      sourcePath,
      outDir,
      combineFollowups: true,
      ...options,
    });
    migrationMappings.push(...report.migrationMappings);
    for (const file of report.brandingAlertFiles) brandingAlertFiles.add(file);
    for (const entry of report.missingFiles) {
      missing.set(entry.file, entry);
      weights.set(entry.file, 0);
    }
    for (const entry of report.conflicts) {
      conflicts.set(entry.file, entry);
      weights.set(entry.file, entry.conflictCount * (entry.locks.length ? 2 : 1));
    }
    for (const commit of bucket.commits) {
      const absent = missingImplementationFiles(commit, missing);
      if (absent.length) missingImplementations.push({ ...toCommitRef(commit), files: absent });
      const files = commit.files.filter((file) => weights.has(file));
      if (files.length) relevant.push({ ...commit, files });
    }
  }
  const coordinatorFiles = [...weights.keys()]
    .filter((f) => isCoordinatorFirstFile(f) || conflicts.get(f)?.reason === "migration-review")
    .sort();
  for (const file of coordinatorFiles) weights.delete(file);
  const coordinatorConflicts = coordinatorFiles.flatMap((f) => conflicts.get(f) ?? []);
  const allSupersedeCandidates = buildSupersedeCandidates([...conflicts.values()]);
  NodeFS.writeFileSync(
    NodePath.join(outDir, "coordinator.json"),
    JSON.stringify(
      {
        migrationMappings,
        translationFiles: plan.translationFiles,
        brandingAlertFiles: [...brandingAlertFiles].sort(),
        reinstallDependencies: changedDependencyManifests(defaultRepoRoot),
        missingImplementations,
        conflicts: coordinatorConflicts,
        supersedeCandidates: allSupersedeCandidates,
        missingFiles: coordinatorFiles.flatMap((f) => missing.get(f) ?? []),
      },
      null,
      2,
    ) + "\n",
  );
  const bins = packFilesByArea(weights, workers);
  return Array.from({ length: workers }, (_, i) => {
    const bin = bins[i];
    const files = bin?.files ?? [];
    const fileSet = new Set(files);
    const workerConflicts = files.flatMap((f) => conflicts.get(f) ?? []);
    const manifest = {
      weight: Math.round((bin?.weight ?? 0) * 10) / 10,
      files,
      conflicts: workerConflicts,
      supersedeCandidates: buildSupersedeCandidates(workerConflicts),
      missingFiles: files.flatMap((f) => missing.get(f) ?? []),
      commits: relevant.filter((c) => c.files.some((f) => fileSet.has(f))).map((c) => c.sha),
    };
    NodeFS.writeFileSync(
      NodePath.join(outDir, `worker-${i + 1}.json`),
      JSON.stringify(manifest, null, 2) + "\n",
    );
    return manifest.weight;
  });
}

export type DeferredApplyOutcome = "applied" | "already-applied" | "manual" | "unresolved-markers";

/**
 * After a file's markers are resolved, replays its deferred upstream commits in order on the
 * working tree only. Stops at the first one that does not apply cleanly; later ones usually
 * build on it.
 */
export function applyDeferredCommits(
  repoRoot: string,
  conflicts: readonly Pick<PreExpandConflictEntry, "file" | "deferredSubsequentCommits">[],
): { readonly file: string; readonly sha: string; readonly outcome: DeferredApplyOutcome }[] {
  const results: { file: string; sha: string; outcome: DeferredApplyOutcome }[] = [];
  const applies = (patch: string, extra: readonly string[]) =>
    NodeChildProcess.spawnSync("git", ["apply", ...extra, "-"], {
      cwd: repoRoot,
      input: patch,
      encoding: "utf8",
      timeout: 60000,
    }).status === 0;
  for (const { file, deferredSubsequentCommits } of conflicts) {
    if (deferredSubsequentCommits.length === 0) continue;
    if (isMigrationSource(file) || file === migrationTests || isI18nTranslationFile(file)) {
      results.push({ file, sha: deferredSubsequentCommits[0]!.sha, outcome: "manual" });
      continue;
    }
    const absPath = NodePath.join(repoRoot, file);
    if (
      NodeFS.existsSync(absPath) &&
      /^(?:<{7}|>{7})(?: |$)/mu.test(NodeFS.readFileSync(absPath, "utf8"))
    ) {
      results.push({ file, sha: deferredSubsequentCommits[0]!.sha, outcome: "unresolved-markers" });
      continue;
    }
    for (const { sha } of deferredSubsequentCommits) {
      const patch = gitExec(repoRoot, [
        "diff",
        "--binary",
        "--full-index",
        `${sha}^`,
        sha,
        "--",
        file,
      ]);
      if (!patch.trim() || applies(patch, ["--check", "--reverse"])) {
        results.push({ file, sha, outcome: "already-applied" });
      } else if (applies(patch, ["--check"]) && applies(patch, [])) {
        results.push({ file, sha, outcome: "applied" });
      } else {
        results.push({ file, sha, outcome: "manual" });
        break;
      }
    }
  }
  return results;
}

export type DeferredVerifyOutcome =
  | "verified"
  | "deferred-recorded"
  | "still-applicable"
  | "needs-manual-check"
  | "unresolved-markers";

export function verifyDeferredCommits(
  repoRoot: string,
  targetPath: string,
): {
  readonly manifest: string;
  readonly file: string;
  readonly sha: string;
  readonly pr: number | null;
  readonly subject: string;
  readonly outcome: DeferredVerifyOutcome;
}[] {
  const absTarget = NodePath.resolve(targetPath);
  const manifestPaths = NodeFS.statSync(absTarget).isDirectory()
    ? NodeFS.readdirSync(absTarget)
        .filter((name) => /^(?:coordinator|worker-\d+)\.json$/u.test(name))
        .sort()
        .map((name) => NodePath.join(absTarget, name))
    : [absTarget];

  const syncConfig = JSON.parse(
    NodeFS.readFileSync(NodePath.join(repoRoot, ".t4-upstream-sync.json"), "utf8"),
  ) as SyncConfig;
  const recordedPrs = new Set<number>([
    ...syncConfig.permanentlySkippedPrs.map((e) => e.pr),
    ...(syncConfig.deferredPrs ?? [])
      .map((e) => e.pr)
      .filter((pr): pr is number => typeof pr === "number"),
  ]);
  const recordedShas = new Set<string>(
    (syncConfig.deferredPrs ?? []).map((e) => e.sha.slice(0, 10)),
  );

  const applies = (patch: string, extra: readonly string[]) =>
    NodeChildProcess.spawnSync("git", ["apply", ...extra, "-"], {
      cwd: repoRoot,
      input: patch,
      encoding: "utf8",
      timeout: 30000,
    }).status === 0;

  const results: {
    manifest: string;
    file: string;
    sha: string;
    pr: number | null;
    subject: string;
    outcome: DeferredVerifyOutcome;
  }[] = [];

  for (const manifestPath of manifestPaths) {
    const manifestName = NodePath.basename(manifestPath);
    const data = JSON.parse(NodeFS.readFileSync(manifestPath, "utf8")) as {
      readonly conflicts?: readonly PreExpandConflictEntry[];
    };
    for (const conflict of data.conflicts ?? []) {
      const absPath = NodePath.join(repoRoot, conflict.file);
      if (
        NodeFS.existsSync(absPath) &&
        /^(?:<{7}|>{7})(?: |$)/mu.test(NodeFS.readFileSync(absPath, "utf8"))
      ) {
        results.push({
          manifest: manifestName,
          file: conflict.file,
          sha: conflict.firstConflictCommit.sha,
          pr: conflict.firstConflictCommit.pr,
          subject: conflict.firstConflictCommit.subject,
          outcome: "unresolved-markers",
        });
        continue;
      }
      for (const commit of [
        ...(conflict.combinedCommits ?? []),
        ...conflict.deferredSubsequentCommits,
      ]) {
        if (
          (commit.pr !== null && recordedPrs.has(commit.pr)) ||
          recordedShas.has(commit.sha.slice(0, 10))
        ) {
          results.push({
            manifest: manifestName,
            file: conflict.file,
            sha: commit.sha,
            pr: commit.pr,
            subject: commit.subject,
            outcome: "deferred-recorded",
          });
          continue;
        }
        const patch = gitExec(repoRoot, [
          "diff",
          "--binary",
          "--full-index",
          `${commit.sha}^`,
          commit.sha,
          "--",
          conflict.file,
        ]);
        if (!patch.trim() || applies(patch, ["--check", "--reverse"])) {
          results.push({
            manifest: manifestName,
            file: conflict.file,
            sha: commit.sha,
            pr: commit.pr,
            subject: commit.subject,
            outcome: "verified",
          });
        } else if (applies(patch, ["--check"])) {
          results.push({
            manifest: manifestName,
            file: conflict.file,
            sha: commit.sha,
            pr: commit.pr,
            subject: commit.subject,
            outcome: "still-applicable",
          });
        } else {
          results.push({
            manifest: manifestName,
            file: conflict.file,
            sha: commit.sha,
            pr: commit.pr,
            subject: commit.subject,
            outcome: "needs-manual-check",
          });
        }
      }
    }
  }
  return results;
}

function main(): void {
  const parsed = parseSyncPrepArgs(process.argv.slice(2));

  if (parsed.mode === "verify-deferred" && parsed.verifyDeferredPath) {
    const results = verifyDeferredCommits(defaultRepoRoot, parsed.verifyDeferredPath);
    const unresolved = results.filter((r) => r.outcome === "unresolved-markers");
    const forgotten = results.filter((r) => r.outcome === "still-applicable");
    const manualCheck = results.filter((r) => r.outcome === "needs-manual-check");
    const verified = results.filter(
      (r) => r.outcome === "verified" || r.outcome === "deferred-recorded",
    );
    console.log(
      `[t4:sync-prep] verify-deferred: ${verified.length} verified/recorded, ${forgotten.length} still-applicable (forgotten), ${manualCheck.length} diverged (confirm manual port), ${unresolved.length} unresolved-markers`,
    );
    for (const r of [...unresolved, ...forgotten, ...manualCheck]) {
      const prLabel = r.pr ? ` #${r.pr}` : "";
      console.log(
        `  ${r.outcome}\t${r.manifest}\t${r.sha.slice(0, 10)}${prLabel}\t${r.file}\t${r.subject}`,
      );
    }
    if (unresolved.length > 0 || forgotten.length > 0) process.exit(1);
    return;
  }

  if (parsed.mode === "apply-deferred" && parsed.applyDeferredPath) {
    const manifest = JSON.parse(NodeFS.readFileSync(parsed.applyDeferredPath, "utf8")) as {
      readonly conflicts: readonly PreExpandConflictEntry[];
    };
    const results = applyDeferredCommits(defaultRepoRoot, manifest.conflicts);
    for (const r of results) console.log(`${r.outcome}\t${r.sha.slice(0, 10)}\t${r.file}`);
    if (results.length === 0) console.log("no deferred commits in this manifest");
    return;
  }

  if (parsed.mode === "pre-expand-all" && parsed.outDir) {
    const weights = preExpandAll(parsed.outDir, parsed.workers ?? 3, parsed);
    process.stdout.write(`summary: ${weights.map((w, i) => `worker-${i + 1}=${w}`).join(" ")}\n`);
    const manifests = changedDependencyManifests(defaultRepoRoot);
    if (manifests.length > 0) {
      process.stdout.write(
        `DEPENDENCIES CHANGED (${manifests.join(", ")}): resolve coordinator.json, then run \`vp i\` before dispatching workers.\n`,
      );
    }
    return;
  }

  if (parsed.mode === "pre-expand" && parsed.preExpandPath) {
    const absManifest = NodePath.resolve(parsed.preExpandPath);
    const bucket = JSON.parse(NodeFS.readFileSync(absManifest, "utf8")) as BucketPreExpandInput;
    const result = preExpandBucket({
      bucket,
      sourcePath: absManifest,
      writeConflicts: parsed.writeConflicts,
      force: parsed.force,
      takeTheirsDeps: parsed.takeTheirsDeps ?? false,
      ...(parsed.outDir ? { outDir: parsed.outDir } : {}),
      ...(parsed.reportPath ? { reportPath: parsed.reportPath } : {}),
    });

    if (parsed.asJson) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }

    console.log(
      `[t4:sync-prep] Pre-expanded ${result.label}: ${result.cleanCommitCount}/${result.totalCommits} commits fully clean | ${result.cleanFilesCount} clean files (${result.cleanLockedFiles.length} locked)`,
    );
    console.log(
      `  • Conflicts: ${result.conflicts.length} | Missing in T4: ${result.missingFiles.length} | Held manual: ${result.heldFiles.length} | Branding alerts: ${result.brandingAlertFiles.length}`,
    );
    for (const step of result.migrationMappings) {
      console.log(`  Migration ${step.name}: upstream ${step.upstreamId} -> T4 ${step.localId}`);
    }
    for (const conflict of result.conflicts) {
      const lockNote = conflict.locks.length > 0 ? ` [locks: #${conflict.locks.join(", #")}]` : "";
      const deferredNote =
        conflict.deferredSubsequentCommits.length > 0
          ? ` (+${conflict.deferredSubsequentCommits.length} deferred commits)`
          : "";
      const prNote = conflict.firstConflictCommit.pr ? ` #${conflict.firstConflictCommit.pr}` : "";
      console.log(
        `    - ${conflict.file} (${conflict.reason}, ${conflict.conflictCount} hunk(s)) @ ${conflict.firstConflictCommit.shortSha}${prNote}${lockNote}${deferredNote}`,
      );
    }
    for (const missing of result.missingFiles) {
      console.log(`    - [missing] ${missing.file} (${missing.commits.length} commit(s))`);
    }
    for (const held of result.heldFiles) {
      console.log(`    - [held] ${held.file} (${held.commits.length} commit(s))`);
    }
    return;
  }

  const result = runSyncPrep({
    ...(parsed.rangeArg ? { rangeArg: parsed.rangeArg } : {}),
    apply: parsed.apply,
    includeCleanLocked: parsed.includeCleanLocked,
    commit: parsed.commit,
    ...(parsed.maxBuckets !== undefined ? { maxBuckets: parsed.maxBuckets } : {}),
    ...(parsed.segmentSize !== undefined ? { segmentSize: parsed.segmentSize } : {}),
    ...(parsed.oversizedThreshold !== undefined
      ? { oversizedThreshold: parsed.oversizedThreshold }
      : {}),
    ...(parsed.outDir ? { outDir: parsed.outDir } : {}),
    exclude: parsed.exclude,
  });

  if (parsed.asJson) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log(
    `[t4:sync-prep] Range: ${result.range} (${result.totalUpstreamCommits} commits; target ${result.endSha.slice(0, 10)} @ ${result.endDate})`,
  );
  if (result.translationFiles.length) {
    console.log(
      `  Regenerate ${result.translationFiles.length} catalogs via sync:t4-i18n (see translationFiles in summary.json)`,
    );
  }
  console.log(
    `  • Already absorbed: ${result.alreadyAbsorbed.length} | Redline skipped: ${result.autoSkippedRedline.length} | Excluded by filter: ${result.excludedByFilter.length} | i18n-only: ${result.i18nOnly.length}`,
  );
  if (parsed.apply) {
    console.log(
      `  • Auto-applied unlocked: ${result.appliedUnlocked.length}${result.unlockedCommitSha ? ` (commit ${result.unlockedCommitSha})` : ""}`,
    );
    if (parsed.includeCleanLocked) {
      const threeWayLocked = result.appliedCleanLocked.filter((c) => c.mode === "3way").length;
      console.log(
        `  • Auto-applied clean lock-adjacent: ${result.appliedCleanLocked.length} (${threeWayLocked} via 3-way)${result.cleanLockedCommitSha ? ` (commit ${result.cleanLockedCommitSha})` : ""}`,
      );
    }
  }
  console.log(
    `  • Remaining for parallel porting: ${result.bucketPlan.totalCommits} commits across ${result.bucketPlan.totalFiles} files (${result.bucketPlan.componentCount} connected components -> ${result.bucketPlan.buckets.length} disjoint buckets):`,
  );
  for (const bucket of result.bucketPlan.buckets) {
    const lockNote =
      bucket.lockNumbers.length > 0 ? ` | locks: #${bucket.lockNumbers.join(", #")}` : "";
    const relayNote = bucket.oversized
      ? ` | OVERSIZED -> ${bucket.relaySegments.length} serial relay segments (<= ${result.bucketPlan.segmentSize} commits each; pre-expand with --pre-expand)`
      : "";
    console.log(
      `    - Bucket ${bucket.index}: ${bucket.commitCount} commits, ${bucket.fileCount} files, weight ${bucket.weight}${lockNote}${relayNote}`,
    );
  }
  if (parsed.outDir) {
    console.log(`  • Wrote bucket plan JSONs to ${parsed.outDir}`);
  }
}

const isMain =
  process.argv[1] !== undefined &&
  NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url);

if (isMain) {
  main();
}
