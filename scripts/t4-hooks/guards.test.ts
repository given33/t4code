import { describe, expect, it } from "vite-plus/test";
import { inspectBashCommand } from "./bash-guard.mjs";
import { inspectEditPath } from "./edit-guard.mjs";

describe("t4 PreToolUse bash-guard", () => {
  it("blocks unscoped vp check, vp lint, and vp test with actionable fix", () => {
    expect(inspectBashCommand("vp check")).toContain("Fix:");
    expect(inspectBashCommand("effect-tsgo vp check --no-fmt")).toContain("Fix:");
    expect(inspectBashCommand("vp lint")).toContain("Fix:");
    expect(inspectBashCommand("vp test")).toContain("Fix:");
    expect(inspectBashCommand("vp test run")).toContain("Fix:");
    expect(inspectBashCommand("node_modules/.bin/vp check")).toContain("Fix:");
  });

  it("allows scoped vp commands, vp run scripts, and help flags", () => {
    expect(inspectBashCommand("vp check scripts/t4-verify.ts")).toBeNull();
    expect(inspectBashCommand("effect-tsgo vp check apps/server/src/t4")).toBeNull();
    expect(inspectBashCommand("vp test run scripts/t4-hooks/guards.test.ts")).toBeNull();
    expect(inspectBashCommand("vp run t4:verify")).toBeNull();
    expect(inspectBashCommand("vp check --help")).toBeNull();
  });

  it("blocks killall and unbracketed pkill -f while allowing bracketed patterns and kill <pid>", () => {
    expect(inspectBashCommand("killall node")).toContain("Fix:");
    expect(inspectBashCommand('pkill -f "serve --port 3773"')).toContain("Fix:");
    expect(inspectBashCommand('pkill -f "[s]erve --port 3773"')).toBeNull();
    expect(inspectBashCommand("pkill -x my-helper")).toBeNull();
    expect(inspectBashCommand("kill 12345")).toBeNull();
  });

  it("protects ~/.t3/userdata from mutation and state flags while permitting read-only inspection", () => {
    expect(inspectBashCommand("rm -rf ~/.t3/userdata/statev2.sqlite")).toContain("Fix:");
    expect(inspectBashCommand("vp run dev --home-dir ~/.t3/userdata")).toContain("Fix:");
    expect(inspectBashCommand("T3CODE_HOME=/Users/dev/.t3/userdata node app.mjs")).toContain(
      "Fix:",
    );
    expect(inspectBashCommand("echo hi > ~/.t3/userdata/test.txt")).toContain("Fix:");
    expect(inspectBashCommand("cp ./local.json ~/.t3/userdata/settings.json")).toContain("Fix:");
    expect(inspectBashCommand("ls -la ~/.t3/userdata")).toBeNull();
    expect(inspectBashCommand("cp ~/.t3/userdata/settings.json /tmp/copy.json")).toBeNull();
  });

  it("blocks unauthorized release mutations, hook bypasses, and CI polling while allowing safe reads", () => {
    expect(inspectBashCommand("node scripts/release-t4.ts")).toContain("Fix:");
    expect(inspectBashCommand("vp run release:t4")).toContain("Fix:");
    expect(inspectBashCommand("gh release create v1.0.0")).toContain("Fix:");
    expect(inspectBashCommand("gh release view v1.0.0")).toBeNull();
    expect(inspectBashCommand("gh release list")).toBeNull();
    expect(inspectBashCommand('git commit --no-verify -m "wip"')).toContain("Fix:");
    expect(inspectBashCommand('git commit -nm "wip"')).toContain("Fix:");
    expect(inspectBashCommand("git -c core.hooksPath=/tmp/h commit")).toContain("Fix:");
    expect(inspectBashCommand("git config core.hooksPath .githooks")).toContain("Fix:");
    expect(inspectBashCommand("git config --get core.hooksPath")).toBeNull();
    expect(inspectBashCommand("gh pr checks 42 --watch")).toContain("Fix:");
    expect(inspectBashCommand("gh run watch 12345")).toContain("Fix:");
  });

  it("does not false-positive on commit messages, quoted text, or heredocs", () => {
    expect(
      inspectBashCommand('git commit -m "docs: mention vp check, pkill -f, and --no-verify"'),
    ).toBeNull();
    expect(inspectBashCommand("cat <<'EOF'\nvp check\nrm -rf ~/.t3/userdata\nEOF")).toBeNull();
  });
});

describe("t4 PreToolUse edit-guard", () => {
  it("blocks generated files, .repos, and ~/.t3/userdata across relative and absolute paths", () => {
    expect(inspectEditPath("apps/web/src/i18n/translations/zh.json", "/repo")).toContain("Fix:");
    expect(inspectEditPath("/repo/apps/web/src/routeTree.gen.ts", "/repo")).toContain("Fix:");
    expect(inspectEditPath("apps/server/src/queries.graphql.ts", "/repo")).toContain("Fix:");
    expect(inspectEditPath("apps/mobile/uniwind-types.d.ts", "/repo")).toContain("Fix:");
    expect(inspectEditPath(".repos/effect/LLMS.md", "/repo")).toContain("Fix:");
    expect(inspectEditPath("~/.t3/userdata/settings.json", "/repo")).toContain("Fix:");
  });

  it("allows editing normal source files and docs", () => {
    expect(inspectEditPath("apps/web/src/t4-overrides.css", "/repo")).toBeNull();
    expect(inspectEditPath("docs/t4/README.md", "/repo")).toBeNull();
    expect(inspectEditPath("apps/web/src/routes/index.tsx", "/repo")).toBeNull();
  });
});
