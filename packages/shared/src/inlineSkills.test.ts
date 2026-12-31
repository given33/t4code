import { describe, expect, it } from "vite-plus/test";

import {
  findSkillForFilePath,
  isSkillMarkdownPath,
  matchInlineSkills,
  parseSkillFrontmatter,
  skillFolderNameFromPath,
} from "./inlineSkills.ts";

describe("skill file link helpers", () => {
  it("identifies SKILL.md paths and extracts enclosing skill folder names", () => {
    expect(isSkillMarkdownPath("/Users/Ethan/.agents/skills/ethan-server-ops/SKILL.md")).toBe(true);
    expect(isSkillMarkdownPath("skills/custom/skill.md")).toBe(true);
    expect(isSkillMarkdownPath("/Users/Ethan/README.md")).toBe(false);

    expect(skillFolderNameFromPath("/Users/Ethan/.agents/skills/ethan-server-ops/SKILL.md")).toBe(
      "ethan-server-ops",
    );
    expect(
      skillFolderNameFromPath(String.raw`C:\Users\Ethan\.agents\skills\roamrun\SKILL.md`),
    ).toBe("roamrun");
    expect(skillFolderNameFromPath("SKILL.md")).toBeNull();
    expect(skillFolderNameFromPath("./SKILL.md")).toBeNull();
    expect(skillFolderNameFromPath("C:\\SKILL.md")).toBeNull();
  });

  it("matches SKILL.md paths against provider skills by exact path or symlinked folder name", () => {
    const skills = [
      {
        name: "ethan-server-ops",
        path: "/Users/Ethan/.t3/userdata/skills/ethan-server-ops/SKILL.md",
      },
      {
        name: "check",
        path: "/repo-a/.agents/skills/check/SKILL.md",
      },
      {
        name: "check",
        path: "/repo-b/.agents/skills/check/SKILL.md",
      },
    ];
    // Exact path disambiguates duplicate skill names across repos.
    expect(findSkillForFilePath("/repo-b/.agents/skills/check/SKILL.md", skills)?.path).toBe(
      "/repo-b/.agents/skills/check/SKILL.md",
    );
    // Alternate/symlinked skills directory falls back cleanly by enclosing folder name.
    expect(
      findSkillForFilePath("/Users/Ethan/.agents/skills/ethan-server-ops/SKILL.md", skills)?.name,
    ).toBe("ethan-server-ops");
    // Non-SKILL.md files never match.
    expect(findSkillForFilePath("/repo-a/.agents/skills/check/README.md", skills)).toBeUndefined();
  });

  it("parses single-line, quoted, and multi-line YAML frontmatter from SKILL.md", () => {
    expect(
      parseSkillFrontmatter(`---
name: ethan-server-ops
description: "Server operations and Tailscale/DNS guardrails for Ethan's cloud hosts."
---

# Body`),
    ).toEqual({
      name: "ethan-server-ops",
      description: "Server operations and Tailscale/DNS guardrails for Ethan's cloud hosts.",
    });

    expect(
      parseSkillFrontmatter(`---
name: 'roamrun'
description: >-
  Reach a physical iPhone or iPad
  over Tailscale with RoamRun.
---
`),
    ).toEqual({
      name: "roamrun",
      description: "Reach a physical iPhone or iPad over Tailscale with RoamRun.",
    });

    expect(parseSkillFrontmatter("# No frontmatter")).toEqual({});
  });
});

describe("matchInlineSkills", () => {
  it("preserves offsets, skill identity, first-name precedence, and unknown tokens", () => {
    const first = { name: "design", displayName: "Design" };
    const duplicate = { name: "design", displayName: "Other design" };
    const namespaced = { name: "pdf:pdf" };
    const matches = [
      ...matchInlineSkills("Use $design then $missing and $pdf:pdf, $pdf:pdf $design", [
        first,
        duplicate,
        namespaced,
      ]),
    ];
    expect(matches).toEqual([
      { start: 4, end: 11, skill: first, rawText: "$design" },
      { start: 30, end: 38, skill: namespaced, rawText: "$pdf:pdf" },
      { start: 40, end: 48, skill: namespaced, rawText: "$pdf:pdf" },
      { start: 49, end: 56, skill: first, rawText: "$design" },
    ]);
    expect(matches[0]?.skill).toBe(first);
    expect(matches[1]?.skill).toBe(namespaced);
    expect(matches[2]?.skill).toBe(namespaced);
    expect(matches[3]?.skill).toBe(first);
  });

  it("reads backticks in rendered text as literal, not as code", () => {
    expect([...matchInlineSkills("`use $design now`", [{ name: "design" }])]).toHaveLength(1);
  });
});
