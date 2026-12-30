// oxlint-disable effecttsgo/node-builtin-import -- Tests drive the plain Node CLI with temporary git repos.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  applyDeferredCommits,
  assertSafeSyncWorktree,
  buildBucketRelaySegments,
  compileExcludeFilters,
  computeCommitComplexityWeight,
  filterSyncCommitFiles,
  isCoordinatorFirstFile,
  missingImplementationFiles,
  packFilesByArea,
  matchExcludeFilters,
  parseSyncPrepArgs,
  partitionCommitsIntoDisjointBuckets,
  preExpandBucket,
  resolveConflictHunks,
  runSyncPrep,
  shouldHoldFromAutoApply,
  type BucketableCommit,
} from "./t4-upstream-sync-prep.ts";

function makeCommit(
  index: number,
  files: string[],
  options?: { readonly locks?: number[] },
): BucketableCommit {
  return {
    sha: `sha-${String(index).padStart(4, "0")}`,
    shortSha: `s${index}`,
    pr: 47000 + index,
    subject: `fix: commit ${index}`,
    bucket: options?.locks?.length ? "TOUCHES_LOCK" : "NEEDS_ADAPT_UNLOCKED",
    reason: null,
    locks: (options?.locks ?? []).map((n) => ({ number: n, id: `lock-${n}`, files })),
    files,
    hasI18n: false,
    hasBrandingCopy: false,
  };
}

function createTempSyncRepo() {
  const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t4-sync-prep-e2e-"));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const git = (args: string[]) =>
    NodeChildProcess.execFileSync("git", args, { cwd: tmpDir, env, encoding: "utf8" }).trim();
  const write = (rel: string, content: string) => {
    const abs = NodePath.join(tmpDir, rel);
    NodeFS.mkdirSync(NodePath.dirname(abs), { recursive: true });
    NodeFS.writeFileSync(abs, content, "utf8");
  };
  const commitAll = (message: string) => {
    git(["add", "-A"]);
    git(["commit", "-m", message]);
    return git(["rev-parse", "HEAD"]);
  };

  git(["init", "-b", "upstream-main"]);
  git(["config", "user.name", "Test"]);
  git(["config", "user.email", "test@example.com"]);

  write(
    "locked/widget.ts",
    [
      "// header",
      "export const a = 1;",
      "export const b = 2;",
      "export const c = 3;",
      "export const d = 4;",
      "export const e = 5;",
      "",
    ].join("\n"),
  );
  write(
    "src/hub.ts",
    [
      "export const h1 = 1;",
      "export const h2 = 2;",
      "export const h3 = 3;",
      "export const h4 = 4;",
      "export const h5 = 5;",
      "",
    ].join("\n"),
  );
  write("src/feature.ts", "export const feature = 0;\n");
  write("pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
  write("apps/mobile/deps/pkg.tgz", "base-tgz\n");
  const baseSha = commitAll("chore: initial upstream base");

  // Branch local T4 sync worktree from base and add T4-only customizations & sync manifests.
  git(["checkout", "-b", "t4/upstream-sync-test", baseSha]);
  write(
    "T4_CUSTOMIZATIONS.md",
    [
      "# T4 Customizations",
      "",
      "### 1. Custom Widget",
      "",
      "<!-- t4-lock: custom-widget -->",
      "",
      "- **Status**: `Locked`",
      "- **Protected Paths**:",
      "  - `locked/widget.ts`",
      "",
    ].join("\n"),
  );
  write(
    ".t4-upstream-sync.json",
    `${JSON.stringify(
      {
        upstreamRemote: "upstream",
        upstreamBranch: "main",
        lastSyncedUpstreamCommit: baseSha,
        lastSyncedAt: "2026-12-06",
        redlinePathPatterns: ["^apps/marketing/"],
        permanentlySkippedPrs: [],
      },
      null,
      2,
    )}\n`,
  );
  // Local T4 edit on lines 1 & 3 of locked/widget.ts: line 3 sits inside the 3-line diff context
  // of line 6 so exact `git apply` fails while `git apply --3way` merges cleanly without conflict.
  write(
    "locked/widget.ts",
    [
      "// T4 custom header",
      "export const a = 1;",
      "export const b = 222;",
      "export const c = 3;",
      "export const d = 4;",
      "export const e = 5;",
      "",
    ].join("\n"),
  );
  // Local T4 edit on line 1 of src/hub.ts (will conflict with an upstream edit on line 1).
  write(
    "src/hub.ts",
    [
      "export const h1 = 999;",
      "export const h2 = 2;",
      "export const h3 = 3;",
      "export const h4 = 4;",
      "export const h5 = 5;",
      "",
    ].join("\n"),
  );
  commitAll("feat(t4): local T4 customizations");

  // Switch back to upstream-main to add upstream commits.
  git(["checkout", "upstream-main"]);
  return {
    tmpDir,
    baseSha,
    git,
    write,
    commitAll,
    cleanup: () => NodeFS.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

describe("t4-upstream-sync-prep", () => {
  it("strips i18n catalogs, redline paths, and .repos while keeping regular source files", () => {
    const redlines = [
      /^apps\/marketing\//iu,
      /^apps\/docs\//iu,
      /^apps\/server\/src\/telemetry\//iu,
    ];
    const result = filterSyncCommitFiles(
      [
        "apps/web/src/components/ChatView.tsx",
        "apps/web/src/i18n/translations/zh.json",
        "apps/mobile/src/i18n/translations/en.json",
        "apps/marketing/src/page.tsx",
        "apps/docs/content/index.mdx",
        "apps/server/src/telemetry/PostHog.ts",
        ".repos/effect/README.md",
      ],
      redlines,
    );
    expect(result.kept).toEqual(["apps/web/src/components/ChatView.tsx"]);
    expect(result.skippedI18n).toEqual([
      "apps/web/src/i18n/translations/zh.json",
      "apps/mobile/src/i18n/translations/en.json",
    ]);
    expect(result.skippedRedline).toEqual([
      "apps/marketing/src/page.tsx",
      "apps/docs/content/index.mdx",
      "apps/server/src/telemetry/PostHog.ts",
    ]);
  });

  it("strips Jira-exclusive files from mixed Jira PRs while keeping shared issue files", () => {
    const redlines = [
      /^packages\/issue-tracker-jira\//iu,
      /(?:^|\/)tracker-jira\.svg$/iu,
      /^apps\/mobile-nitro\//iu,
    ];
    const result = filterSyncCommitFiles(
      [
        "packages/issue-tracker-jira/src/JiraIssueTracker.ts",
        "packages/issue-tracker-jira/src/adf.ts",
        "apps/mobile-nitro/src/features/settings/sourceControlIcons/tracker-jira.svg",
        "packages/contracts/src/issue.ts",
        "apps/server/src/issue/IssueService.ts",
        "apps/web/src/components/issue/IssueDetailPanel.tsx",
      ],
      redlines,
    );
    expect(result.kept).toEqual([
      "packages/contracts/src/issue.ts",
      "apps/server/src/issue/IssueService.ts",
      "apps/web/src/components/issue/IssueDetailPanel.tsx",
    ]);
    expect(result.skippedRedline).toEqual([
      "packages/issue-tracker-jira/src/JiraIssueTracker.ts",
      "packages/issue-tracker-jira/src/adf.ts",
      "apps/mobile-nitro/src/features/settings/sourceControlIcons/tracker-jira.svg",
    ]);
  });

  it("holds lockfile, patch, sync-manifest, and mobile deps tarball commits out of blind auto-apply", () => {
    expect(shouldHoldFromAutoApply(["pnpm-lock.yaml", "apps/web/src/a.ts"])).toBe(true);
    expect(shouldHoldFromAutoApply(["patches/effect@4.2.0.patch"])).toBe(true);
    expect(shouldHoldFromAutoApply(["T4_CUSTOMIZATIONS.md"])).toBe(true);
    expect(shouldHoldFromAutoApply([".t4-upstream-sync.json"])).toBe(true);
    expect(
      shouldHoldFromAutoApply(["apps/mobile/deps/react-native-enriched-markdown-1.2.0-t3.21.tgz"]),
    ).toBe(true);
    expect(
      shouldHoldFromAutoApply(["packages/shared/package.json", "packages/shared/src/a.ts"]),
    ).toBe(false);
  });

  it("parses --exclude-pr, --exclude-sha, --exclude-path, segment options, and --pre-expand CLI flags", () => {
    const prep = parseSyncPrepArgs([
      "abc123..def456",
      "--apply",
      "--include-clean-locked",
      "--commit",
      "--exclude-pr=35910,#49794",
      "--exclude-pr",
      "50025",
      "--exclude-sha=66ff3db82e,0c623088b1",
      "--exclude-path=^apps/mobile-nitro/",
      "--exclude-path",
      "packages/audio-cpp",
      "--buckets=3",
      "--segment-size=30",
      "--oversized-threshold=45",
      "--out=/tmp/plan",
    ]);
    expect(prep.mode).toBe("prep");
    expect(prep.rangeArg).toBe("abc123..def456");
    expect(prep.apply).toBe(true);
    expect(prep.includeCleanLocked).toBe(true);
    expect(prep.commit).toBe(true);
    expect(prep.exclude.prs).toEqual([35910, 49794, 50025]);
    expect(prep.exclude.shas).toEqual(["66ff3db82e", "0c623088b1"]);
    expect(prep.exclude.pathPatterns).toEqual(["^apps/mobile-nitro/", "packages/audio-cpp"]);
    expect(prep.maxBuckets).toBe(3);
    expect(prep.segmentSize).toBe(30);
    expect(prep.oversizedThreshold).toBe(45);
    expect(prep.outDir).toBe("/tmp/plan");

    const preExpand = parseSyncPrepArgs([
      "--pre-expand",
      "/tmp/plan/bucket-1-segment-1.json",
      "--no-write-conflicts",
      "--report=/tmp/plan/report.json",
      "--force",
    ]);
    expect(preExpand.mode).toBe("pre-expand");
    expect(preExpand.preExpandPath).toBe("/tmp/plan/bucket-1-segment-1.json");
    expect(preExpand.writeConflicts).toBe(false);
    expect(preExpand.reportPath).toBe("/tmp/plan/report.json");
    expect(preExpand.force).toBe(true);

    expect(() => parseSyncPrepArgs(["--exclude-pr=not-a-number"])).toThrow(/Invalid PR number/u);
  });

  it("matches commits against PR, SHA prefix, and path regex exclude filters", () => {
    const compiled = compileExcludeFilters({
      prs: [35910],
      shas: ["66ff3db"],
      pathPatterns: ["^apps/mobile-nitro/"],
    });
    expect(
      matchExcludeFilters(
        { sha: "66ff3db82ebf19d0d278", shortSha: "66ff3db82e", pr: 35910 },
        ["packages/audio-cpp/src/index.ts"],
        compiled,
      ),
    ).toEqual(["pr:#35910", "sha:66ff3db"]);
    expect(
      matchExcludeFilters(
        { sha: "153eef2b4e5a880e2168", shortSha: "153eef2b4e", pr: 49680 },
        ["apps/mobile-nitro/src/terminal.ts", "apps/mobile/src/shared.ts"],
        compiled,
      ),
    ).toEqual([]);
    expect(
      matchExcludeFilters(
        { sha: "153eef2b4e5a880e2168", shortSha: "153eef2b4e", pr: 49680 },
        ["apps/mobile-nitro/src/terminal.ts"],
        compiled,
      ),
    ).toEqual(["path:^apps/mobile-nitro/"]);
    expect(
      matchExcludeFilters(
        { sha: "abcdef1234567890", shortSha: "abcdef1234", pr: 50001 },
        ["apps/web/src/App.tsx"],
        compiled,
      ),
    ).toEqual([]);
  });

  it("weights locked and server git/vcs/orchestration commits higher for load balancing", () => {
    const simpleUi = computeCommitComplexityWeight({
      files: ["apps/web/src/a.ts"],
      locks: [],
    });
    const heavyServerGit = computeCommitComplexityWeight({
      files: ["apps/server/src/vcs/GitVcsDriverCore.ts"],
      locks: [],
    });
    const heavyLockedServer = computeCommitComplexityWeight({
      files: ["apps/server/src/git/GitManager.ts", "a.ts", "b.ts", "c.ts", "d.ts", "e.ts"],
      locks: [{ number: 1 }],
    });
    expect(heavyServerGit).toBeGreaterThan(simpleUi);
    expect(heavyLockedServer).toBeGreaterThan(heavyServerGit);
  });

  it("partitions commits into mathematically file-disjoint, complexity-balanced buckets in chronological order", () => {
    const commits = [
      makeCommit(1, ["apps/server/src/git/GitManager.ts"]),
      makeCommit(2, [
        "apps/server/src/vcs/GitVcsDriverCore.ts",
        "apps/server/src/git/GitManager.ts",
      ]),
      makeCommit(3, ["apps/server/src/orchestration-v2/Orchestrator.ts"]),
      makeCommit(4, ["apps/web/src/components/ChatView.tsx"], { locks: [31] }),
      makeCommit(
        5,
        ["apps/web/src/components/ChatView.tsx", "apps/web/src/components/chat/useSideChat.ts"],
        {
          locks: [31],
        },
      ),
      makeCommit(6, ["apps/mobile/src/features/threads/ThreadSettingsSheet.tsx"], { locks: [1] }),
      makeCommit(7, ["packages/shared/src/String.ts"]),
      makeCommit(8, ["packages/client-runtime/src/pullRequestQuery.ts"]),
    ];

    const plan = partitionCommitsIntoDisjointBuckets(commits, {
      maxBuckets: 4,
      targetCommitsPerBucket: 2,
    });

    expect(plan.totalCommits).toBe(8);
    expect(plan.buckets.length).toBe(4);

    // Every file appears in strictly one bucket.
    const seen = new Set<string>();
    for (const bucket of plan.buckets) {
      expect(bucket.oversized).toBe(false);
      expect(bucket.relaySegments).toEqual([]);
      for (const file of bucket.files) {
        expect(seen.has(file)).toBe(false);
        seen.add(file);
      }
      // Commits inside each bucket remain strictly chronological.
      const prs = bucket.commits.map((c) => c.pr!);
      expect(prs).toEqual([...prs].sort((a, b) => a - b));
    }

    // Commits sharing GitManager.ts MUST land in the same bucket; Orchestrator.ts separates into another bucket.
    const gitBucket = plan.buckets.find((b) =>
      b.files.includes("apps/server/src/git/GitManager.ts"),
    )!;
    expect(gitBucket.commits.map((c) => c.pr)).toContain(47001);
    expect(gitBucket.commits.map((c) => c.pr)).toContain(47002);
    expect(gitBucket.files).not.toContain("apps/server/src/orchestration-v2/Orchestrator.ts");
  });

  it("emits balanced chronological serial-relay segments for oversized connected buckets", () => {
    const commits = Array.from({ length: 92 }, (_, idx) =>
      makeCommit(idx + 1, ["shared/hub.ts", `feature/file-${idx + 1}.ts`], {
        locks: idx % 10 === 0 ? [8] : [],
      }),
    );

    const plan = partitionCommitsIntoDisjointBuckets(commits, {
      maxBuckets: 3,
      oversizedThreshold: 40,
      segmentSize: 35,
    });

    expect(plan.buckets).toHaveLength(1);
    const giant = plan.buckets[0]!;
    expect(giant.oversized).toBe(true);
    expect(giant.relaySegments).toHaveLength(3);
    expect(giant.relaySegments.map((s) => s.commitCount)).toEqual([31, 31, 30]);
    expect(giant.relaySegments.every((s) => s.mode === "serial-relay")).toBe(true);
    expect(giant.relaySegments.flatMap((s) => s.commits.map((c) => c.pr))).toEqual(
      commits.map((c) => c.pr),
    );

    const small = buildBucketRelaySegments(1, commits.slice(0, 40), {
      oversizedThreshold: 40,
      segmentSize: 35,
    });
    expect(small.oversized).toBe(false);
    expect(small.relaySegments).toEqual([]);
  });

  it("refuses mutations on main or overlapping dirty files while allowing disjoint dirty files on --pre-expand", () => {
    const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t4-sync-prep-guard-"));
    try {
      const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
      const run = (args: string[]) =>
        NodeChildProcess.execFileSync("git", args, { cwd: tmpDir, env, encoding: "utf8" });
      run(["init", "-b", "main"]);
      run(["config", "user.name", "Test"]);
      run(["config", "user.email", "test@example.com"]);
      NodeFS.writeFileSync(NodePath.join(tmpDir, "a.txt"), "a\n");
      NodeFS.writeFileSync(NodePath.join(tmpDir, "b.txt"), "b\n");
      run(["add", "."]);
      run(["commit", "-m", "init"]);

      expect(() => assertSafeSyncWorktree(tmpDir)).toThrow(/Refusing mutation on branch 'main'/u);

      run(["checkout", "-b", "t4/upstream-sync-test"]);
      expect(() => assertSafeSyncWorktree(tmpDir)).not.toThrow();

      NodeFS.writeFileSync(NodePath.join(tmpDir, "a.txt"), "dirty-a\n");
      expect(() => assertSafeSyncWorktree(tmpDir)).toThrow(/Refusing --apply in a dirty worktree/u);
      expect(() =>
        assertSafeSyncWorktree(tmpDir, { allowedDirtyDisjointFiles: ["b.txt"] }),
      ).not.toThrow();
      expect(() =>
        assertSafeSyncWorktree(tmpDir, { allowedDirtyDisjointFiles: ["a.txt"] }),
      ).toThrow(/owned bucket files already have uncommitted edits/u);
    } finally {
      NodeFS.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("excludes filtered PRs/SHAs/paths, auto-applies clean 3-way locked commits + cascaded unlocked commits, and holds risky/branding commits", () => {
    const repo = createTempSyncRepo();
    try {
      // 1) Excluded by --exclude-pr
      repo.write("src/read-aloud.ts", "export const readAloud = true;\n");
      repo.commitAll("feat(read-aloud): speech playback (#35910)");

      // 2) Excluded by --exclude-path
      repo.write("apps/mobile-nitro/index.ts", "export const nitro = 1;\n");
      repo.commitAll("fix(mobile-nitro): nitro tweak (#49680)");
      repo.write("apps/mobile-nitro/shared.ts", "export const nitroShared = 1;\n");
      repo.write("src/shared-fix.ts", "export const sharedFix = 1;\n");
      const mixedNitroSha = repo.commitAll("fix(mobile,mobile-nitro): shared fix (#49681)");

      // 3) Excluded by --exclude-sha
      repo.write("src/skip-by-sha.ts", "export const skip = 1;\n");
      const excludedBySha = repo.commitAll("fix: skip via sha (#49794)");

      // 4) Clean 3-way lock-adjacent commit (edits bottom of locked/widget.ts while T4 edited top; no T3 branding)
      //    AND creates src/from-locked.ts which a later unlocked commit builds on (cascades in Pass 2 fixpoint!).
      repo.write(
        "locked/widget.ts",
        [
          "// header",
          "export const a = 1;",
          "export const b = 2;",
          "export const c = 3;",
          "export const d = 4;",
          "export const e = 50;",
          "",
        ].join("\n"),
      );
      repo.write("src/from-locked.ts", "export const step = 1;\n");
      const cleanLockedSha = repo.commitAll("fix(widget): clean 3-way locked tweak (#50001)");

      // 5a) Clean unlocked commit (applied in Pass 1).
      repo.write("src/feature.ts", "export const feature = 1;\n");
      const unlockedSha = repo.commitAll("fix(feature): clean unlocked update (#50002)");

      // 5b) Unlocked commit depending on src/from-locked.ts from the clean locked commit:
      //     cannot apply in Pass 1, then cascades automatically inside Pass 2 fixpoint!
      repo.write("src/from-locked.ts", "export const step = 2;\n");
      const cascadedUnlockedSha = repo.commitAll("fix(feature): cascade after locked (#50006)");

      // 5c) Locked commit adding T3 Code brand copy (must NOT auto-apply!).
      repo.write(
        "locked/widget.ts",
        [
          "// header",
          "export const a = 1;",
          "export const b = 2;",
          "export const c = 3;",
          "export const d = 40;",
          "export const e = 50;",
          'export const brand = "T3 Code";',
          "",
        ].join("\n"),
      );
      const brandingLockedSha = repo.commitAll("feat(widget): add T3 Code label (#50003)");

      // 6) Held path commit (pnpm-lock.yaml + source) must NOT auto-apply.
      repo.write("pnpm-lock.yaml", "lockfileVersion: '9.1'\n");
      repo.write("src/held-companion.ts", "export const held = true;\n");
      const heldSha = repo.commitAll("chore(deps): bump lockfile (#50004)");

      // 7) Conflicting commit on src/hub.ts (line 1 differs from T4) -> stays in remaining bucket.
      repo.write(
        "src/hub.ts",
        [
          "export const h1 = 111;",
          "export const h2 = 2;",
          "export const h3 = 3;",
          "export const h4 = 4;",
          "export const h5 = 5;",
          "",
        ].join("\n"),
      );
      const conflictSha = repo.commitAll("fix(hub): edit line 1 (#50005)");

      const endSha = repo.git(["rev-parse", "upstream-main"]);
      repo.git(["checkout", "t4/upstream-sync-test"]);

      const outDir = NodePath.join(repo.tmpDir, ".out-plan");
      const result = runSyncPrep({
        repoRoot: repo.tmpDir,
        rangeArg: `${repo.baseSha}..${endSha}`,
        apply: true,
        includeCleanLocked: true,
        commit: true,
        outDir,
        exclude: {
          prs: [35910],
          shas: [excludedBySha.slice(0, 8)],
          pathPatterns: ["^apps/mobile-nitro/"],
        },
      });

      // Nitro-only commits skip as redline; mixed commits keep their non-nitro files.
      expect(result.excludedByFilter.map((e) => e.pr)).toEqual([35910, 49794]);
      expect(NodeFS.existsSync(NodePath.join(repo.tmpDir, "src/shared-fix.ts"))).toBe(true);
      expect(NodeFS.existsSync(NodePath.join(repo.tmpDir, "apps/mobile-nitro/shared.ts"))).toBe(
        false,
      );
      expect(NodeFS.existsSync(NodePath.join(outDir, "excluded.json"))).toBe(true);
      expect(NodeFS.existsSync(NodePath.join(repo.tmpDir, "src/read-aloud.ts"))).toBe(false);
      expect(NodeFS.existsSync(NodePath.join(repo.tmpDir, "apps/mobile-nitro/index.ts"))).toBe(
        false,
      );
      expect(NodeFS.existsSync(NodePath.join(repo.tmpDir, "src/skip-by-sha.ts"))).toBe(false);

      expect(result.appliedUnlocked.map((c) => c.sha)).toEqual([
        mixedNitroSha,
        unlockedSha,
        cascadedUnlockedSha,
      ]);
      expect(result.appliedCleanLocked.map((c) => c.sha)).toEqual([cleanLockedSha]);
      expect(result.appliedCleanLocked[0]!.mode).toBe("3way");
      expect(result.unlockedCommitSha).toBeTruthy();
      expect(result.cleanLockedCommitSha).toBeTruthy();
      expect(NodeFS.readFileSync(NodePath.join(repo.tmpDir, "src/from-locked.ts"), "utf8")).toBe(
        "export const step = 2;\n",
      );

      // Verify T4 local header on locked/widget.ts was preserved while upstream e = 50 merged cleanly!
      const widgetText = NodeFS.readFileSync(
        NodePath.join(repo.tmpDir, "locked/widget.ts"),
        "utf8",
      );
      expect(widgetText).toContain("// T4 custom header");
      expect(widgetText).toContain("export const e = 50;");
      expect(widgetText).not.toContain("T3 Code");

      // Branding locked commit, held pnpm-lock.yaml commit, and conflicting hub commit stay in buckets.
      const remainingShas = result.bucketPlan.buckets.flatMap((b) => b.commits.map((c) => c.sha));
      expect(remainingShas).toContain(brandingLockedSha);
      expect(remainingShas).toContain(heldSha);
      expect(remainingShas).toContain(conflictSha);
      expect(remainingShas).not.toContain(cleanLockedSha);
      expect(remainingShas).not.toContain(unlockedSha);
    } finally {
      repo.cleanup();
    }
  });

  it("pre-expands a bucket via index-free 3-way merge, writes diff3 conflict markers once, and defers subsequent commits on conflicted files", () => {
    const repo = createTempSyncRepo();
    try {
      // Upstream chain touching both a clean file (src/feature.ts) and a conflicting file (src/hub.ts) + a missing file.
      // Commit A: modifies src/hub.ts line 1 (conflicts with T4's 999) + cleanly modifies src/feature.ts + adds src/new-helper.ts
      repo.write(
        "src/hub.ts",
        [
          "export const h1 = 10;",
          "export const h2 = 2;",
          "export const h3 = 3;",
          "export const h4 = 4;",
          "export const h5 = 5;",
          "",
        ].join("\n"),
      );
      repo.write("src/feature.ts", "export const feature = 10;\n");
      repo.write("src/new-helper.ts", "export const helper = 'ok';\n");
      const shaA = repo.commitAll("fix: commit A (#51001)");

      // Commit B: modifies src/hub.ts line 5 (must be DEFERRED because src/hub.ts already conflicted in A!)
      //           AND cleanly updates src/feature.ts (must still merge cleanly!).
      repo.write(
        "src/hub.ts",
        [
          "export const h1 = 10;",
          "export const h2 = 2;",
          "export const h3 = 3;",
          "export const h4 = 4;",
          "export const h5 = 50;",
          "",
        ].join("\n"),
      );
      repo.write("src/feature.ts", "export const feature = 20;\n");
      const shaB = repo.commitAll("fix: commit B (#51002)");

      // Commit C: edits locked/widget.ts bottom cleanly (0 conflicts, reported in cleanLockedFiles)
      //           + edits pnpm-lock.yaml (held).
      repo.write(
        "locked/widget.ts",
        [
          "// header",
          "export const a = 1;",
          "export const b = 2;",
          "export const c = 3;",
          "export const d = 4;",
          "export const e = 99;",
          "",
        ].join("\n"),
      );
      repo.write("pnpm-lock.yaml", "lockfileVersion: '9.2'\n");
      const shaC = repo.commitAll("fix: commit C (#51003)");

      repo.git(["checkout", "t4/upstream-sync-test"]);
      const indexBefore = repo.git(["diff", "--cached", "--name-only"]);

      const reportPath = NodePath.join(repo.tmpDir, ".out-pre", "pre-expand.json");
      const res = preExpandBucket({
        repoRoot: repo.tmpDir,
        reportPath,
        bucket: {
          index: 1,
          files: [
            "src/hub.ts",
            "src/feature.ts",
            "src/new-helper.ts",
            "locked/widget.ts",
            "pnpm-lock.yaml",
          ],
          commits: [
            {
              sha: shaA,
              shortSha: shaA.slice(0, 10),
              pr: 51001,
              subject: "fix: commit A (#51001)",
              bucket: "NEEDS_ADAPT_UNLOCKED",
              reason: null,
              locks: [],
              files: ["src/hub.ts", "src/feature.ts", "src/new-helper.ts"],
              hasI18n: false,
              hasBrandingCopy: false,
            },
            {
              sha: shaB,
              shortSha: shaB.slice(0, 10),
              pr: 51002,
              subject: "fix: commit B (#51002)",
              bucket: "NEEDS_ADAPT_UNLOCKED",
              reason: null,
              locks: [],
              files: ["src/hub.ts", "src/feature.ts"],
              hasI18n: false,
              hasBrandingCopy: false,
            },
            {
              sha: shaC,
              shortSha: shaC.slice(0, 10),
              pr: 51003,
              subject: "fix: commit C (#51003)",
              bucket: "TOUCHES_LOCK",
              reason: null,
              locks: [{ number: 1, id: "custom-widget", files: ["locked/widget.ts"] }],
              files: ["locked/widget.ts", "pnpm-lock.yaml"],
              hasI18n: false,
              hasBrandingCopy: false,
            },
          ],
        },
      });

      // Index must remain untouched (index-free merge).
      expect(repo.git(["diff", "--cached", "--name-only"])).toBe(indexBefore);

      // Clean files applied across all commits.
      expect(NodeFS.readFileSync(NodePath.join(repo.tmpDir, "src/feature.ts"), "utf8")).toBe(
        "export const feature = 20;\n",
      );
      expect(NodeFS.readFileSync(NodePath.join(repo.tmpDir, "src/new-helper.ts"), "utf8")).toBe(
        "export const helper = 'ok';\n",
      );
      const widgetText = NodeFS.readFileSync(
        NodePath.join(repo.tmpDir, "locked/widget.ts"),
        "utf8",
      );
      expect(widgetText).toContain("// T4 custom header");
      expect(widgetText).toContain("export const e = 99;");
      expect(res.cleanLockedFiles.map((entry) => entry.file)).toEqual(["locked/widget.ts"]);
      expect(res.cleanLockedFiles[0]!.locks).toEqual([1]);

      // Held file stayed untouched.
      expect(NodeFS.readFileSync(NodePath.join(repo.tmpDir, "pnpm-lock.yaml"), "utf8")).toBe(
        "lockfileVersion: '9.0'\n",
      );
      expect(res.heldFiles.map((entry) => entry.file)).toEqual(["pnpm-lock.yaml"]);

      // Conflicted file got exactly 1-level diff3 markers from commit A, with commit B deferred cleanly.
      expect(res.conflicts).toHaveLength(1);
      expect(res.conflicts[0]!.file).toBe("src/hub.ts");
      expect(res.conflicts[0]!.reason).toBe("content-conflict");
      expect(res.conflicts[0]!.markersWritten).toBe(true);
      expect(res.conflicts[0]!.firstConflictCommit.pr).toBe(51001);
      expect(res.conflicts[0]!.deferredSubsequentCommits.map((c) => c.pr)).toEqual([51002]);
      const hubText = NodeFS.readFileSync(NodePath.join(repo.tmpDir, "src/hub.ts"), "utf8");
      expect(hubText).toContain("<<<<<<< T4 (ours)");
      expect(hubText).toContain("||||||| upstream-base");
      expect(hubText).toContain(">>>>>>> upstream");
      expect(hubText.match(/^<{7} /gmu)?.length).toBe(1);

      expect(NodeFS.existsSync(reportPath)).toBe(true);
    } finally {
      repo.cleanup();
    }
  });
});

describe("resolveConflictHunks", () => {
  const hunk = (ours: string, base: string, theirs: string) =>
    `<<<<<<< T4 (ours)\n${ours}||||||| upstream-base (abc^)\n${base}=======\n${theirs}>>>>>>> upstream (abc)\n`;
  it("accepts only a display-brand difference and keeps upstream placeholders", () => {
    const file = "apps/web/src/update.tsx";
    const base = "  msg`T3 Code is on ${{ current: APP_VERSION }}.`,\n";
    const ours = base.replace("T3", "T4");
    const theirs = base.replace("APP_VERSION", "state.currentVersion");
    const display = hunk(ours, base, theirs);
    const applied = theirs.replace("T3", "T4");
    expect(resolveConflictHunks(file, hunk(applied, base, theirs)).content).toBe(applied);
    const local = hunk(ours.replace("is on", "was on"), base, theirs);
    const marker = hunk(
      'legacy: "T4 Code"\n',
      'legacy: "T3 Code"\n',
      'legacy: "T3 Code (Alpha)"\n',
    );
    const expression = hunk(ours, base, '  msg`T3 Code ${getName("T3 Code")}`,\n');
    expect(resolveConflictHunks(file, display + local + marker + expression)).toEqual({
      content: theirs.replace("T3", "T4") + local + marker + expression,
      strategy: "brand-copy",
      hunks: 1,
    });
    expect(resolveConflictHunks("apps/server/src/runtime.ts", display).content).toBe(display);
    expect(
      resolveConflictHunks(
        "apps/web/src/components/settings/SnapShotSetupDialog.tsx",
        display.replaceAll("Code is on", "Code SnapShots is on"),
      ).hunks,
    ).toBe(0);
  });
  it("combines additions and leaves base modifications marked in the same file", () => {
    const a = hunk("old\nleft\n", "old\n", "old\nright\n");
    const b = hunk("replacement\n", "old\n", "old\nright\n");
    expect(resolveConflictHunks("a.browser.test.tsx", a + b)).toEqual({
      content: "old\nleft\nright\n" + b,
      strategy: "union-additions",
      hunks: 1,
    });
  });
  it("keeps base lines in order when both sides add around the same core", () => {
    expect(
      resolveConflictHunks("a.test.mjs", hunk("a\ncore\nb\n", "core\n", "c\ncore\nd\n")).content,
    ).toBe("a\nc\ncore\nb\nd\n");
  });
  it("leaves the hunk marked when a side's insertion repeats a base line", () => {
    const content = hunk("it(a, () => {\n});\n});\n", "});\n", "});\nit(b);\n");
    expect(resolveConflictHunks("a.test.ts", content).hunks).toBe(0);
  });
  it("holds workspace catalog versions without swallowing build-policy changes", () => {
    const marker = hunk("  foo: 1\n", "  foo: 0\n", "  foo: 2\n");
    expect(resolveConflictHunks("pnpm-workspace.yaml", "catalog:\n" + marker).content).toBe(
      "catalog:\n  foo: 1\n",
    );
    expect(resolveConflictHunks("pnpm-workspace.yaml", "allowBuilds:\n" + marker).hunks).toBe(0);
  });
  it("holds dependency entries but preserves conflicts under scripts and when disabled", () => {
    const versions = hunk('    "foo": "1"\n', '    "foo": "0"\n', '    "foo": "2"\n');
    for (const section of ["dependencies", "scripts"]) {
      const prefix = `{\n  "${section}": {\n`;
      const content = prefix + versions + "  }\n}\n";
      const result = resolveConflictHunks("apps/server/package.json", content);
      expect(result.content).toBe(
        section === "dependencies" ? prefix + '    "foo": "1"\n  }\n}\n' : content,
      );
      expect(resolveConflictHunks("package.json", content, [], true).content).toBe(content);
    }
  });
  it("never silently drops upstream hunks even when a legacy lockDecision specifies resolution: ours", () => {
    const content = hunk("t4\n", "base\n", "upstream\n");
    const rule = {
      lock: 1,
      pathPatterns: ["^sheet$"],
      resolution: "ours" as const,
      note: "Legacy T4 sheet decision",
    };
    expect(resolveConflictHunks("sheet", content, [rule])).toEqual({
      content,
      strategy: null,
      hunks: 0,
    });
  });

  it("refuses union-additions when upstream prunes base lines in a test file", () => {
    const pruned = hunk("old1\nold2\nkeep\n", "old1\nold2\n", "old1\n");
    expect(resolveConflictHunks("a.test.ts", pruned).hunks).toBe(0);
    expect(resolveConflictHunks("a.test.ts", pruned).content).toBe(pruned);
  });

  it("keeps machine health telemetry paths out of redline filtering", () => {
    const filtered = filterSyncCommitFiles(
      [
        "apps/server/src/resourceTelemetry/ResourceTelemetryService.ts",
        "packages/contracts/src/resourceTelemetry.ts",
        "apps/server/src/resourceTelemetry/HostResources.ts",
        "apps/server/src/telemetry/PostHog.ts",
      ],
      [/telemetry/iu],
    );
    expect(filtered.kept).toEqual([
      "apps/server/src/resourceTelemetry/ResourceTelemetryService.ts",
      "packages/contracts/src/resourceTelemetry.ts",
      "apps/server/src/resourceTelemetry/HostResources.ts",
    ]);
    expect(filtered.skippedRedline).toEqual(["apps/server/src/telemetry/PostHog.ts"]);
  });
});

it("packs linked files by unique remaining hunk weight", () => {
  const commits = [
    makeCommit(1, ["a", "b"]),
    makeCommit(2, ["b"]),
    makeCommit(3, ["c"]),
    makeCommit(4, ["d"]),
  ];
  const bins = partitionCommitsIntoDisjointBuckets(commits, {
    maxBuckets: 2,
    targetCommitsPerBucket: 1,
    fileWeights: new Map([
      ["a", 5],
      ["b", 2],
      ["c", 4],
      ["d", 3],
    ]),
  }).buckets;
  expect(bins.map((b) => [b.files, b.weight])).toEqual([
    [["a", "b"], 7],
    [["c", "d"], 7],
  ]);
});

it("routes root files and package manifests to the coordinator", () => {
  expect(
    ["package.json", "apps/web/package.json", "apps/web/vite.config.ts", "apps/web/src/a.ts"].map(
      isCoordinatorFirstFile,
      missingImplementationFiles,
    ),
  ).toEqual([true, true, true, false]);
});

it("splits a heavy directory deeper so one cross-cutting area does not become one giant worker", () => {
  const weights = new Map<string, number>([
    ...Array.from({ length: 6 }, (_, i) => [`apps/server/src/orchestration/f${i}.ts`, 4] as const),
    ...Array.from({ length: 6 }, (_, i) => [`apps/server/src/provider/f${i}.ts`, 4] as const),
    ["apps/web/src/a.tsx", 4],
    ["packages/shared/src/b.ts", 4],
  ]);
  const bins = packFilesByArea(weights, 3);
  expect(bins).toHaveLength(3);
  expect(Math.max(...bins.map((b) => b.weight))).toBeLessThanOrEqual(24);
  for (const bin of bins) {
    const dirs = new Set(bin.files.map((f) => f.split("/").slice(0, 4).join("/")));
    expect(dirs.size).toBeLessThanOrEqual(2);
  }
});

it.each([false, true])("combines only contiguous upstream blobs (excluded edit: %s)", (gap) => {
  const repo = createTempSyncRepo();
  try {
    const file = "src/hub.ts";
    const commit = (last: number) => {
      repo.write(
        file,
        [10, 2, 3, 4, last].map((v, i) => `export const h${i + 1} = ${v};\n`).join(""),
      );
      const sha = repo.commitAll("upstream " + last);
      return {
        sha,
        shortSha: sha.slice(0, 10),
        pr: null,
        subject: "edit",
        bucket: "NEEDS_ADAPT_UNLOCKED" as const,
        reason: null,
        locks: [],
        files: [file],
        hasI18n: false,
        hasBrandingCopy: false,
      };
    };
    const first = commit(5);
    if (gap) commit(7);
    const last = commit(50);
    repo.git(["checkout", "t4/upstream-sync-test"]);
    const result = preExpandBucket({
      repoRoot: repo.tmpDir,
      combineFollowups: true,
      bucket: { index: 1, files: [file], commits: [first, last] },
    });
    const [entry] = result.conflicts;
    expect(entry?.combinedCommits?.map((c) => c.sha) ?? []).toEqual(gap ? [] : [last.sha]);
    expect(entry?.deferredSubsequentCommits.map((c) => c.sha)).toEqual(gap ? [last.sha] : []);
    const text = NodeFS.readFileSync(NodePath.join(repo.tmpDir, file), "utf8");
    expect(text).toContain("h1 = 999;");
    expect(text).toContain(gap ? "h5 = 5;" : "h5 = 50;");
    expect(text.match(/^<<<<<<< /gmu)).toHaveLength(1);
    expect(repo.git(["diff", "--cached", "--name-only"])).toBe("");
  } finally {
    repo.cleanup();
  }
});

it("flags a missing implementation even when a companion test applies", () => {
  const commit = makeCommit(1, ["a.ts", "a.test.ts"]);
  const missing = new Map([["a.ts", { commits: [commit] }]]);
  expect(missingImplementationFiles(commit, missing)).toEqual(["a.ts"]);
  expect(missingImplementationFiles(makeCommit(2, ["a.ts"]), missing)).toEqual([]);
  expect(missingImplementationFiles({ ...commit, files: ["a.ts", "b.ts"] }, missing)).toEqual([]);
});

it("keeps client and server domains together on a balanced four-way split", () => {
  const bins = packFilesByArea(
    new Map([
      ["apps/web/src/a.ts", 2],
      ["apps/mobile/src/b.ts", 1],
      ["packages/client-runtime/src/c.ts", 1],
      ["apps/server/src/git/a.ts", 2],
      ["apps/server/src/provider/b.ts", 1],
      ["packages/contracts/src/c.ts", 1],
    ]),
    4,
  );
  expect(bins.map((b) => b.files.length)).toEqual([1, 2, 1, 2]);
  expect(bins[3]?.files).toContain("packages/contracts/src/c.ts");
});

it("replays deferred commits once markers are resolved, stopping at the first that does not apply", () => {
  const repo = createTempSyncRepo();
  try {
    repo.write("src/deferred.ts", "a\nb\nc\n");
    repo.commitAll("base");
    repo.write("src/deferred.ts", "a\nB\nc\n");
    const first = repo.commitAll("one");
    repo.write("src/deferred.ts", "a\nB\nC\n");
    const second = repo.commitAll("two");
    repo.write("src/deferred.ts", "x\nB\nC\n");
    const third = repo.commitAll("three");
    repo.git(["checkout", "-q", `${first}^`]);
    repo.write("src/blocked.ts", "<<<<<<< ours\na\n=======\nb\n>>>>>>> theirs\n");
    const ref = (sha: string) => ({ sha, shortSha: sha.slice(0, 10), pr: null, subject: "" });
    const results = applyDeferredCommits(repo.tmpDir, [
      {
        file: "src/deferred.ts",
        deferredSubsequentCommits: [ref(first), ref(first), ref(third), ref(second)],
      },
      { file: "src/blocked.ts", deferredSubsequentCommits: [ref(second)] },
    ]);
    expect(results.map((r) => r.outcome)).toEqual([
      "applied",
      "already-applied",
      "manual",
      "unresolved-markers",
    ]);
    expect(NodeFS.readFileSync(NodePath.join(repo.tmpDir, "src/deferred.ts"), "utf8")).toBe(
      "a\nB\nc\n",
    );
  } finally {
    repo.cleanup();
  }
});

it("maps an upstream append by name, preserves shipped IDs, and stops on divergent migration bodies", () => {
  const repo = createTempSyncRepo();
  try {
    const root = "apps/server/src/persistence/Migrations";
    const registry = root + ".ts";
    const tests = root + ".test.ts";
    const write = (previous: number, append: boolean) => {
      const row = (id: number, name: string) =>
        `  [${id}, "${name}", () => import("./Migrations/${id}_${name}.ts")],\n`;
      const last = append ? previous + 1 : previous;
      repo.write(
        registry,
        `const migrationEntries = [\n${row(previous, "Previous")}${append ? row(last, "NewIndex") : ""}] as const;\nconst LONG_MIGRATION_IDS: ReadonlySet<number> = new Set([\n  ${previous},${append ? " " + last + "," : ""}\n]);\n`,
      );
      repo.write(tests, `run({ toMigrationInclusive: ${last} });\n`);
      repo.write(`${root}/${previous}_Previous.ts`, "old\n");
      if (append) repo.write(`${root}/${last}_NewIndex.ts`, "new\n");
    };
    write(185, false);
    const base = repo.commitAll("base");
    write(185, true);
    const sha = repo.commitAll("add an index");
    repo.git(["checkout", "t4/upstream-sync-test"]);
    write(186, false);
    repo.commitAll("shipped T4 ids");
    const plan = runSyncPrep({
      repoRoot: repo.tmpDir,
      rangeArg: base + ".." + sha,
      apply: true,
      includeCleanLocked: true,
    });
    const bucket = plan.bucketPlan.buckets[0]!;
    const run = () => preExpandBucket({ repoRoot: repo.tmpDir, bucket });
    const read = (path: string) => NodeFS.readFileSync(NodePath.join(repo.tmpDir, path), "utf8");
    expect(run().migrationMappings).toEqual([{ upstreamId: 186, localId: 187, name: "NewIndex" }]);
    expect(read(registry)).toContain("186, 187,");
    expect(read(registry)).toContain("187_NewIndex.ts");
    expect(read(tests)).toContain("toMigrationInclusive: 187");
    expect(read(root + "/186_Previous.ts")).toBe("old\n");
    expect(read(root + "/187_NewIndex.ts")).toBe("new\n");
    repo.commitAll("ported");
    expect(run().conflicts).toEqual([]);
    expect(repo.git(["status", "--porcelain"])).toBe("");
    repo.write(root + "/187_NewIndex.ts", "fork\n");
    repo.commitAll("independent migration");
    expect(run().conflicts.map((c) => c.reason)).toEqual(Array(3).fill("migration-review"));
    expect(repo.git(["status", "--porcelain"])).toBe("");
  } finally {
    repo.cleanup();
  }
});

it("reports mixed and catalog-only changes without applying generated translations or losing branding alerts", () => {
  const repo = createTempSyncRepo();
  try {
    const web = "apps/web/src/i18n/translations/zh.json";
    const mobile = "apps/mobile/src/i18n/translations/fr.json";
    const file = "apps/web/src/update.ts";
    repo.write(web, "{}\n");
    repo.write(file, 'export const label = "T3 Code";\n');
    repo.commitAll("mixed");
    repo.write(mobile, "{}\n");
    repo.write("apps/mobile/src/i18n/translations/pl.json", "{}\n");
    repo.write("apps/marketing/ignored.ts", "external\n");
    repo.write("apps/marketing/src/i18n/translations/zh.json", "{}\n");
    const tip = repo.commitAll("catalogs");
    repo.git(["checkout", "t4/upstream-sync-test"]);
    repo.write("apps/web/gt.config.json", JSON.stringify({ defaultLocale: "en", locales: ["zh"] }));
    repo.write(
      "apps/mobile/gt.config.json",
      JSON.stringify({ defaultLocale: "en", locales: ["fr"] }),
    );
    repo.commitAll("configured languages");
    const plan = runSyncPrep({
      repoRoot: repo.tmpDir,
      rangeArg: repo.baseSha + ".." + tip,
      apply: true,
      includeCleanLocked: true,
    });
    expect(plan.translationFiles).toEqual([mobile, web]);
    expect(plan.appliedUnlocked).toEqual([]);
    const bucket = plan.bucketPlan.buckets[0]!;
    expect(bucket.files).toEqual([file]);
    const result = preExpandBucket({ repoRoot: repo.tmpDir, bucket });
    expect(result.brandingAlertFiles).toEqual([file]);
    expect(NodeFS.existsSync(NodePath.join(repo.tmpDir, web))).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(repo.tmpDir, mobile))).toBe(false);
  } finally {
    repo.cleanup();
  }
});
