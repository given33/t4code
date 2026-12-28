import { describe, expect, it } from "vite-plus/test";

import { buildFileLinkParentSuffixByPath, fileLinkLabel } from "./fileLinks.ts";

describe("fileLinkLabel SKILL.md (T4)", () => {
  it("includes the enclosing skill directory name for SKILL.md links across single, multi, Windows, and edge paths", () => {
    expect(
      fileLinkLabel(
        { path: "/Users/dev/.agents/skills/server-ops/SKILL.md", line: 132 },
        new Map(),
      ),
    ).toBe("server-ops/SKILL.md \u00b7 L132");

    expect(
      fileLinkLabel(
        { path: "/Users/dev/.agents/skills/server-ops/SKILL.md", line: 239, endLine: 244 },
        new Map(),
      ),
    ).toBe("server-ops/SKILL.md \u00b7 L239\u2013244");

    expect(
      fileLinkLabel(
        { path: String.raw`C:\Users\dev\.agents\skills\server-ops\SKILL.md`, line: 10 },
        new Map(),
      ),
    ).toBe("server-ops/SKILL.md \u00b7 L10");

    expect(fileLinkLabel({ path: "/repo/.agents/skills/custom/skill.md" }, new Map())).toBe(
      "custom/skill.md",
    );

    for (const edgePath of ["SKILL.md", "/SKILL.md", "./SKILL.md", "../SKILL.md", "C:\\SKILL.md"]) {
      expect(fileLinkLabel({ path: edgePath }, new Map())).toBe("SKILL.md");
    }

    const opsPath = "/Users/dev/.agents/skills/server-ops/SKILL.md";
    const roamPath = "/Users/dev/.agents/skills/roamrun/SKILL.md";
    const distinctSuffixes = buildFileLinkParentSuffixByPath([opsPath, roamPath]);
    expect(fileLinkLabel({ path: opsPath, line: 132 }, distinctSuffixes)).toBe(
      "server-ops/SKILL.md \u00b7 L132",
    );
    expect(fileLinkLabel({ path: roamPath, line: 5 }, distinctSuffixes)).toBe(
      "roamrun/SKILL.md \u00b7 L5",
    );

    const repoA = "/repo-a/.agents/skills/check/SKILL.md";
    const repoB = "/repo-b/.agents/skills/check/SKILL.md";
    const duplicateSuffixes = buildFileLinkParentSuffixByPath([repoA, repoB]);
    expect(fileLinkLabel({ path: repoA, line: 12 }, duplicateSuffixes)).toBe(
      "check/SKILL.md \u00b7 repo-a/.agents/skills \u00b7 L12",
    );
    expect(fileLinkLabel({ path: repoB, line: 12 }, duplicateSuffixes)).toBe(
      "check/SKILL.md \u00b7 repo-b/.agents/skills \u00b7 L12",
    );
  });
});
