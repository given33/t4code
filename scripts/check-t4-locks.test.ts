// oxlint-disable effecttsgo/node-builtin-import -- Tests drive the plain Node CLI with temporary git repos.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  collectLockHits,
  collectRedlineHits,
  extractCitedLockNumbers,
  getChangedFiles,
  parseT4LocksManifest,
  validateLockInvariants,
  validateSyncMetadata,
} from "./check-t4-locks.ts";

describe("check-t4-locks", () => {
  it("fails loudly on malformed lock headings instead of silently dropping them", () => {
    expect(() =>
      parseT4LocksManifest(`
### 1. Missing ID Lock

- **Protected Paths**:
  - \`apps/web/src/a.ts\`
`),
    ).toThrow(/missing <!-- t4-lock:/i);

    expect(() =>
      parseT4LocksManifest(`
### 1. Duplicate One
<!-- t4-lock: dup -->
- **Protected Paths**:
  - \`apps/web/src/a.ts\`

### 2. Duplicate Two
<!-- t4-lock: dup -->
- **Protected Paths**:
  - \`apps/web/src/b.ts\`
`),
    ).toThrow(/Duplicate t4-lock ID/i);

    expect(() =>
      parseT4LocksManifest(`
### 1. Empty Paths
<!-- t4-lock: empty-one -->
- **Protected Paths**:
- **Non-Negotiable Invariants**:
  - Keep it.
`),
    ).toThrow(/has no Protected Paths/i);
  });

  it("rejects commented-out @import for t4-overrides.css in index.css", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t4-locks-css-"));
    try {
      NodeFS.mkdirSync(NodePath.join(dir, "apps/web/src"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(dir, "apps/web/src/index.css"),
        '/* @import "./t4-overrides.css"; */\nbody { color: red; }\n',
        "utf8",
      );
      const errors = validateLockInvariants(dir, [], []);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(/Missing T4 CSS override entry/i);

      NodeFS.writeFileSync(
        NodePath.join(dir, "apps/web/src/index.css"),
        'body { color: red; }\n@import "./t4-overrides.css";\n',
        "utf8",
      );
      expect(validateLockInvariants(dir, [], [])).toEqual([]);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("catches renames out of locked directories and untracked files inside locked directories", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t4-locks-git-"));
    try {
      const git = (args: string[]) =>
        NodeChildProcess.execFileSync("git", args, { cwd: dir, encoding: "utf8" });
      git(["init"]);
      git(["config", "user.email", "test@example.com"]);
      git(["config", "user.name", "Test"]);
      NodeFS.mkdirSync(NodePath.join(dir, "apps/web/src/board"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(dir, "apps/web/src/board/Task.tsx"),
        "export const a = 1;\n",
      );
      git(["add", "."]);
      git(["commit", "-m", "init"]);

      // Rename file OUT of locked directory
      git(["mv", "apps/web/src/board/Task.tsx", "apps/web/src/TaskMoved.tsx"]);
      // Add an untracked file INSIDE locked directory
      NodeFS.writeFileSync(
        NodePath.join(dir, "apps/web/src/board/NewUntracked.tsx"),
        "export const b = 2;\n",
      );

      const locks = parseT4LocksManifest(`
### 3. Task Board
<!-- t4-lock: task-board -->
- **Protected Paths**:
  - \`apps/web/src/board/\`
`);
      const changed = getChangedFiles(dir, undefined);
      const hits = collectLockHits(locks, changed);
      const boardHits = hits.get(locks[0]!) ?? [];
      expect(boardHits).toContain("apps/web/src/board/Task.tsx");
      expect(boardHits).toContain("apps/web/src/board/NewUntracked.tsx");
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("only allows deleting a file when it first becomes excluded", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t4-locks-retire-"));
    try {
      const git = (...args: string[]) => NodeChildProcess.execFileSync("git", args, { cwd: dir });
      const write = (file: string, text: string) =>
        NodeFS.writeFileSync(NodePath.join(dir, file), text);
      const config = ".t4-upstream-sync.json";
      git("init", "-q");
      write(config, JSON.stringify({ redlinePathPatterns: ["^protected/"] }));
      NodeFS.mkdirSync(NodePath.join(dir, "protected"));
      write("protected/old.ts", "old");
      write("retired.ts", "old");
      git("add", ".");
      git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "base");
      write(config, JSON.stringify({ redlinePathPatterns: ["^protected/", "^retired"] }));
      git("rm", "-q", "protected/old.ts", "retired.ts");
      write("retired-new.ts", "new");
      const hits = () => collectRedlineHits(dir, getChangedFiles(dir, undefined));
      expect(hits().sort()).toEqual(["protected/old.ts", "retired-new.ts"]);
      write("retired.ts", "restored");
      expect(hits()).toContain("retired.ts");
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("validates .t4-upstream-sync.json duplicates, lock references, GitHubStarPrompt, Polish locale, and redlines", () => {
    expect(extractCitedLockNumbers("Preserving Lock #10 and Locks #8/#28/#33")).toEqual([
      10, 8, 28, 33,
    ]);

    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t4-locks-meta-"));
    try {
      NodeFS.mkdirSync(NodePath.join(dir, "apps/web/src/components"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(dir, "apps/web/src/components/GitHubStarPrompt.tsx"),
        'const REPOSITORY = "pingdotgg/t3code";\n',
        "utf8",
      );
      NodeFS.writeFileSync(
        NodePath.join(dir, "apps/web/gt.config.json"),
        JSON.stringify({ defaultLocale: "en", locales: ["zh", "pl"] }),
        "utf8",
      );
      const syncPath = NodePath.join(dir, ".t4-upstream-sync.json");
      NodeFS.writeFileSync(
        syncPath,
        JSON.stringify({
          redlinePathPatterns: ["^apps/marketing/", "posthog"],
          permanentlySkippedPrs: [
            { pr: 100, reason: "Lock #999 unknown" },
            { pr: 100, reason: "duplicate pr" },
          ],
          deferredPrs: [
            { sha: "abc123", pr: 200, reason: "deferred" },
            { sha: "abc123", pr: 200, reason: "duplicate sha & pr" },
          ],
          history: [{ date: "2026-12-05", range: "a..b", notes: "preserving Locks #1/#777" }],
        }),
        "utf8",
      );

      const locks = parseT4LocksManifest(`
### 1. Model Selector
<!-- t4-lock: model-selector -->
- **Protected Paths**:
  - \`apps/web/src/components/GitHubStarPrompt.tsx\`
`);
      const metaErrors = validateSyncMetadata(syncPath, locks);
      expect(metaErrors).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/unknown Lock #999/),
          expect.stringMatching(/duplicate PR #100/),
          expect.stringMatching(/duplicate SHA abc123/),
          expect.stringMatching(/duplicate PR #200/),
          expect.stringMatching(/unknown Lock #777/),
        ]),
      );

      const invErrors = validateLockInvariants(dir, locks, [
        "apps/web/src/i18n/translations/pl.json",
      ]);
      expect(invErrors).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/GitHubStarPrompt\.tsx regression/),
          expect.stringMatching(/Polish \('pl'\) locale leaked/),
          expect.stringMatching(/Polish translation catalog tracked/),
        ]),
      );

      expect(
        collectRedlineHits(dir, [
          "apps/web/src/App.tsx",
          "apps/marketing/src/index.tsx",
          "apps/server/src/posthog.ts",
          "apps/mobile/src/i18n/translations/pl.json",
        ]),
      ).toEqual([
        "apps/marketing/src/index.tsx",
        "apps/server/src/posthog.ts",
        "apps/mobile/src/i18n/translations/pl.json",
      ]);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
});
