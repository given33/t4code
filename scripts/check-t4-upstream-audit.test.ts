// oxlint-disable effecttsgo/node-builtin-import -- Tests drive the plain Node CLI with temporary git repos.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  auditUpstreamFootprint,
  auditUpstreamRange,
  parseAndResolveRange,
  type SyncConfig,
} from "./check-t4-upstream-audit.ts";
import type { LockEntry } from "./check-t4-locks.ts";

function setupTempRepo() {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t4-audit-test-"));
  const git = (args: string[]) =>
    NodeChildProcess.execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  const write = (rel: string, content: string) => {
    const full = NodePath.join(dir, rel);
    NodeFS.mkdirSync(NodePath.dirname(full), { recursive: true });
    NodeFS.writeFileSync(full, content, "utf8");
  };
  const commit = (message: string) => {
    git(["add", "-A"]);
    git(["commit", "-m", message]);
    return git(["rev-parse", "HEAD"]);
  };

  git(["init", "-b", "main"]);
  git(["config", "user.email", "test@example.com"]);
  git(["config", "user.name", "Test"]);

  write("apps/server/src/resourceTelemetry/HostResources.ts", "export const cpu = 1;\n");
  write("apps/server/src/telemetry/AnalyticsService.ts", "export const send = () => {};\n");
  write("apps/web/src/locked/Board.tsx", "export const Board = () => null;\n");
  write("apps/web/src/i18n/translations/zh.json", '{"a": "旧"}\n');
  write("apps/web/src/normal.ts", "export const x = 1;\n");
  const baseSha = commit("chore: base");

  return { dir, git, write, commit, baseSha };
}

describe("check-t4-upstream-audit", () => {
  it("skips lock parsing, index setup and historical deferred audits for an empty range", () => {
    const { dir, baseSha } = setupTempRepo();
    try {
      const report = auditUpstreamRange({
        repoRoot: dir,
        rangeArg: "HEAD..HEAD",
        syncConfig: {
          upstreamRemote: "origin",
          upstreamBranch: "main",
          lastSyncedUpstreamCommit: baseSha,
          lastSyncedAt: "",
          redlinePathPatterns: [],
          permanentlySkippedPrs: [],
          deferredPrs: [{ sha: baseSha, reason: "old" }],
        },
      });
      expect(report.counts.total).toBe(0);
      expect(report.deferredAudits).toEqual([]);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects malformed ranges including symmetric three-dot, open-ended, and flag-like args", () => {
    const { dir, baseSha } = setupTempRepo();
    const cfg: SyncConfig = {
      upstreamRemote: "origin",
      upstreamBranch: "main",
      lastSyncedUpstreamCommit: baseSha,
      lastSyncedAt: "2026-12-02",
      redlinePathPatterns: [],
      permanentlySkippedPrs: [],
    };
    try {
      expect(() => parseAndResolveRange(dir, "-3", cfg)).toThrow(/cannot start with '-'/i);
      expect(() => parseAndResolveRange(dir, `${baseSha}...HEAD`, cfg)).toThrow(/symmetric range/i);
      expect(() => parseAndResolveRange(dir, `${baseSha}..`, cfg)).toThrow(
        /both endpoints required/i,
      );
      expect(() => parseAndResolveRange(dir, `..HEAD`, cfg)).toThrow(/both endpoints required/i);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("classifies I18N_ONLY, resourceTelemetry vs analytics redlines, locks-before-redline, merge commits, dirty-tree isolation, and deferredPrs", () => {
    const { dir, git, write, commit, baseSha } = setupTempRepo();
    try {
      // Create upstream branch with diverse commits
      git(["checkout", "-b", "upstream"]);

      write("apps/web/src/i18n/translations/zh.json", '{"a": "新"}\n');
      const i18nSha = commit("fix(i18n): update zh copy (#1001)");

      write("apps/server/src/resourceTelemetry/HostResources.ts", "export const cpu = 2;\n");
      const hostResSha = commit("fix(server): host cpu overload fix (#1002)");

      write("apps/server/src/telemetry/AnalyticsService.ts", "export const send = () => 1;\n");
      const analyticsSha = commit("chore(telemetry): add analytics event (#1003)");

      // Commit touching BOTH a locked file and a redline file must be TOUCHES_LOCK, not AUTO_SKIP_REDLINE.
      write("apps/web/src/locked/Board.tsx", "export const Board = () => 1;\n");
      write("apps/server/src/telemetry/AnalyticsService.ts", "export const send = () => 2;\n");
      const lockAndRedlineSha = commit("feat: board telemetry (#1004)");

      write("apps/web/src/normal.ts", "export const x = 2;\n");
      const cleanSha = commit("fix(web): clean non-locked fix (#1005)");

      // Side branch merged into upstream to test MERGE_COMMIT handling
      git(["checkout", "-b", "side", baseSha]);
      write("apps/web/src/side.ts", "export const side = true;\n");
      commit("feat: side branch");
      git(["checkout", "upstream"]);
      git(["merge", "--no-ff", "side", "-m", "Merge side (#1006)"]);
      const mergeSha = git(["rev-parse", "HEAD"]);

      // Return to main and introduce a DIRTY working tree edit on normal.ts — must NOT break CLEAN_DIRECT!
      git(["checkout", "main"]);
      write("apps/web/src/normal.ts", "export const x = 999999; // dirty local edit\n");

      const locks: LockEntry[] = [
        { number: 3, id: "task-board", title: "Task Board", paths: ["apps/web/src/locked/"] },
      ];
      const syncConfig: SyncConfig = {
        upstreamRemote: "upstream",
        upstreamBranch: "main",
        lastSyncedUpstreamCommit: baseSha,
        lastSyncedAt: "2026-12-02",
        redlinePathPatterns: ["^apps/server/src/telemetry/"],
        permanentlySkippedPrs: [],
        deferredPrs: [
          { sha: baseSha, pr: 999, reason: "Root commit deferred test" },
          { sha: hostResSha, pr: 1002, reason: "Deferred host resources" },
        ],
      };

      const report = auditUpstreamRange({
        repoRoot: dir,
        rangeArg: `${baseSha}..${mergeSha}`,
        syncConfig,
        locks,
      });

      const bySha = new Map(report.audits.map((a) => [a.sha, a]));
      expect(bySha.get(i18nSha)?.bucket).toBe("I18N_ONLY");
      expect(bySha.get(hostResSha)?.bucket).toBe("CLEAN_DIRECT");
      expect(bySha.get(analyticsSha)?.bucket).toBe("AUTO_SKIP_REDLINE");
      expect(bySha.get(lockAndRedlineSha)?.bucket).toBe("TOUCHES_LOCK");
      expect(bySha.get(cleanSha)?.bucket).toBe("CLEAN_DIRECT");
      expect(bySha.get(mergeSha)?.bucket).toBe("MERGE_COMMIT");

      // Root commit (baseSha) is already in HEAD, hostResSha is still deferred.
      expect(report.deferredAudits).toHaveLength(2);
      expect(report.deferredAudits[0]?.status).toBe("ALREADY_ABSORBED");
      expect(report.deferredAudits[1]?.status).toBe("STILL_DEFERRED");
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("classifies pure-Jira commits as redline skips and audits only the shared subset of mixed Jira PRs", () => {
    const { dir, git, write, commit } = setupTempRepo();
    try {
      // Shared issue module that the mixed Jira PR also touches.
      write("packages/shared/src/issue.ts", "export const issueVersion = 1;\n");
      const sharedBaseSha = commit("chore: shared issue module base");

      git(["checkout", "-b", "upstream"]);

      write("packages/issue-tracker-jira/src/JiraApi.ts", "export const jira = true;\n");
      const pureJiraSha = commit("feat(issues): add Jira tracker package (#2001)");

      const sharedV2 = "export const issueVersion = 2;\n";
      write("packages/shared/src/issue.ts", sharedV2);
      write("packages/issue-tracker-jira/src/adf.ts", "export const adf = true;\n");
      write(
        "apps/mobile-nitro/src/features/settings/sourceControlIcons/tracker-jira.svg",
        "<svg />",
      );
      const mixedSha = commit("feat(issues): Jira candidates plus shared filters (#2002)");

      git(["checkout", "main"]);

      const syncConfig: SyncConfig = {
        upstreamRemote: "upstream",
        upstreamBranch: "main",
        lastSyncedUpstreamCommit: sharedBaseSha,
        lastSyncedAt: "2026-12-26",
        redlinePathPatterns: [
          "^packages/issue-tracker-jira/",
          "(?:^|/)tracker-jira\\.svg$",
          "^apps/mobile-nitro/",
        ],
        permanentlySkippedPrs: [],
      };

      // Unported HEAD: the mixed commit's shared subset must apply cleanly and the commit must
      // not be swallowed as a pure redline skip.
      const unported = auditUpstreamRange({
        repoRoot: dir,
        rangeArg: `${sharedBaseSha}..${mixedSha}`,
        syncConfig,
        locks: [],
      });
      const unportedBySha = new Map(unported.audits.map((a) => [a.sha, a]));
      expect(unportedBySha.get(pureJiraSha)?.bucket).toBe("AUTO_SKIP_REDLINE");
      expect(unportedBySha.get(mixedSha)?.bucket).toBe("CLEAN_DIRECT");
      expect(unportedBySha.get(mixedSha)?.nonI18nFileCount).toBe(3);
      expect(unported.topDriftFiles).toEqual([]);

      // T4 ports ONLY the shared file (sync prep strips the Jira package and nitro svg).
      write("packages/shared/src/issue.ts", sharedV2);
      commit("feat(issues): port shared issue filters");

      const absorbed = auditUpstreamRange({
        repoRoot: dir,
        rangeArg: `${sharedBaseSha}..${mixedSha}`,
        syncConfig,
        locks: [],
      });
      const absorbedBySha = new Map(absorbed.audits.map((a) => [a.sha, a]));
      expect(absorbedBySha.get(pureJiraSha)?.bucket).toBe("AUTO_SKIP_REDLINE");
      expect(absorbedBySha.get(pureJiraSha)?.reason).toMatch(/^redline paths only/u);
      expect(absorbedBySha.get(mixedSha)?.bucket).toBe("ALREADY_ABSORBED");
      expect(absorbedBySha.get(mixedSha)?.applyCleanWithoutI18n).toBe(false);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("distinguishes revisitable deferredFeatures (Read Aloud) from permanent redlinePathPatterns while still porting shared/dictation files in mixed commits", () => {
    const { dir, git, write, commit } = setupTempRepo();
    try {
      write("apps/server/src/speech/SpeechService.ts", "export const stt = 1;\n");
      const baseSha = commit("chore: dictation base");

      git(["checkout", "-b", "upstream"]);

      write("packages/shared/src/readAloud.ts", "export const tts = true;\n");
      write("packages/audio-cpp/src/index.ts", "export const audioCpp = true;\n");
      const pureReadAloudSha = commit("feat(read-aloud): sentence timing (#3001)");

      const sttV2 = "export const stt = 2;\n";
      write("apps/server/src/speech/SpeechService.ts", sttV2);
      write("apps/web/src/components/chat/ReadAloudButton.tsx", "export const Btn = () => null;\n");
      const mixedReadAloudSha = commit(
        "fix(speech): dictation language search and read aloud button (#3002)",
      );

      git(["checkout", "main"]);

      const syncConfig: SyncConfig = {
        upstreamRemote: "upstream",
        upstreamBranch: "main",
        lastSyncedUpstreamCommit: baseSha,
        lastSyncedAt: "2026-12-26",
        redlinePathPatterns: ["^packages/issue-tracker-jira/"],
        deferredFeatures: [
          {
            id: "read-aloud",
            status: "deferred-revisitable",
            pathPatterns: [
              "^packages/audio-cpp/",
              "^packages/(?:contracts|shared|client-runtime)/src/readAloud",
              "^apps/web/src/components/chat/ReadAloud",
            ],
            rationale: "Deferred revisitable engineering trade-off",
          },
        ],
        permanentlySkippedPrs: [],
      };

      const unported = auditUpstreamRange({
        repoRoot: dir,
        rangeArg: `${baseSha}..${mixedReadAloudSha}`,
        syncConfig,
        locks: [],
      });
      const unportedBySha = new Map(unported.audits.map((a) => [a.sha, a]));
      expect(unportedBySha.get(pureReadAloudSha)?.bucket).toBe("AUTO_SKIP_REDLINE");
      expect(unportedBySha.get(pureReadAloudSha)?.reason).toBe(
        "deferredFeature(read-aloud): deferred paths only (packages/audio-cpp/src/index.ts, packages/shared/src/readAloud.ts)",
      );
      expect(unportedBySha.get(mixedReadAloudSha)?.bucket).toBe("CLEAN_DIRECT");

      // Port ONLY the dictation file; the mixed commit must now classify as ALREADY_ABSORBED.
      write("apps/server/src/speech/SpeechService.ts", sttV2);
      commit("fix(speech): port dictation language search");

      const absorbed = auditUpstreamRange({
        repoRoot: dir,
        rangeArg: `${baseSha}..${mixedReadAloudSha}`,
        syncConfig,
        locks: [],
      });
      const absorbedBySha = new Map(absorbed.audits.map((a) => [a.sha, a]));
      expect(absorbedBySha.get(mixedReadAloudSha)?.bucket).toBe("ALREADY_ABSORBED");
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("computes upstream diff footprint separating locked, unlocked, mobile, new T4, and test drift while excluding redline/i18n paths", () => {
    const { dir, write, commit, baseSha } = setupTempRepo();
    try {
      // Modify locked product file, unlocked product file, unlocked mobile file, redline telemetry, i18n, and add new T4 files + test.
      write("apps/web/src/locked/Board.tsx", "export const Board = () => 1;\nexport const B2 = 2;\n");
      write("apps/web/src/normal.ts", "export const x = 2;\nexport const y = 3;\nexport const z = 4;\n");
      write("apps/mobile/src/Home.tsx", "export const Home = () => 1;\n");
      write("apps/server/src/telemetry/AnalyticsService.ts", "export const send = () => 0;\n");
      write("apps/web/src/i18n/translations/zh.json", '{"a": "更新"}\n');
      write("apps/web/src/t4/NewFeature.tsx", "export const NewFeature = () => null;\n");
      write("apps/web/src/normal.test.ts", "export const t = 1;\n");
      write("apps/web/src/brand.ts", 'export const APP = "T3 Code";\n');
      write("docs/user/guide.md", "# T3 Code guide\n");
      write("scripts/helper.ts", "export const h = 1;\n");
      const baseWithMobileSha = commit("chore: seed upstream mobile & test baseline");

      // Now simulate T4 diverging from baseWithMobileSha
      write("apps/web/src/locked/Board.tsx", "export const Board = () => 99;\nexport const B2 = 2;\n");
      write(
        "apps/web/src/normal.ts",
        "export const x = 10;\nexport const y = 20;\nexport const z = 30;\nexport const extra = 40;\n",
      );
      write("apps/mobile/src/Home.tsx", "export const Home = () => 2;\nexport const m = 3;\n");
      write("apps/web/src/brand.ts", 'export const APP = "T4 Code";\n');
      write("docs/user/guide.md", "# T4 Code guide\nExtra line\n");
      write("scripts/helper.ts", "export const h = 2;\n");
      write("apps/web/src/t4/Another.tsx", "export const Another = () => 1;\n");
      write("apps/web/src/normal.test.ts", "export const t = 1;\nexport const t2 = 2;\n");
      write("apps/web/src/t4/Another.test.ts", "export const at = 1;\n");
      // Redline and i18n edits must be ignored
      write("apps/server/src/telemetry/AnalyticsService.ts", "export const send = () => 42;\n");
      write("apps/web/src/i18n/translations/zh.json", '{"a": "再更新"}\n');
      const divSha = commit("feat: t4 divergence");

      const locks: LockEntry[] = [
        { number: 3, id: "task-board", title: "Task Board", paths: ["apps/web/src/locked/"] },
      ];
      const syncConfig: SyncConfig = {
        upstreamRemote: "upstream",
        upstreamBranch: "main",
        lastSyncedUpstreamCommit: baseWithMobileSha,
        lastSyncedAt: "2026-12-28",
        redlinePathPatterns: ["^apps/server/src/telemetry/"],
        permanentlySkippedPrs: [],
      };

      const fp = auditUpstreamFootprint({ repoRoot: dir, headRef: divSha, syncConfig, locks });
      expect(fp.baseSha).toBe(baseWithMobileSha);
      expect(fp.headSha).toBe(divSha);
      expect(fp.productModifiedUpstream.files).toBe(6);
      expect(fp.productModifiedLocked.files).toBe(1);
      expect(fp.productModifiedUnlocked.files).toBe(5);
      expect(fp.unlockedBrandingOnly.files).toBe(1);
      expect(fp.unlockedTiny.files).toBe(1);
      expect(fp.unlockedDocs.files).toBe(1);
      expect(fp.unlockedScripts.files).toBe(1);
      expect(fp.unlockedCoreDrift.files).toBe(1);
      expect(fp.mobileModifiedUpstream.files).toBe(1);
      expect(fp.productNewT4.files).toBe(1);
      expect(fp.testModifiedUpstream.files).toBe(1);
      expect(fp.testNewT4.files).toBe(1);
      expect(fp.topUnlockedDriftFiles[0]?.file).toBe("apps/web/src/normal.ts");
      expect(fp.topHotOverlapFiles.length).toBeGreaterThan(0);
      expect(baseSha).not.toBe(baseWithMobileSha);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
});
