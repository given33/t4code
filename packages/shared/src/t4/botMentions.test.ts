import { describe, expect, it } from "vite-plus/test";

import {
  allocateUniqueBotSlug,
  deriveDefaultBotSlug,
  isValidBotSlug,
  normalizeBotLookupToken,
  resolveBotTarget,
  sanitizeBotSlugInput,
  type BotTargetCandidate,
} from "./botMentions.ts";

describe("botMentions", () => {
  it("sanitizes ASCII handles and strips leading @ or fullwidth ＠", () => {
    expect(sanitizeBotSlugInput("＠Release Bot!")).toBe("release-bot");
    expect(sanitizeBotSlugInput("  @ops_main  ")).toBe("ops_main");
    expect(sanitizeBotSlugInput("---Foo  Bar---")).toBe("foo-bar");
    expect(sanitizeBotSlugInput("a".repeat(50))).toHaveLength(32);
    expect(isValidBotSlug("ops-2")).toBe(true);
    expect(isValidBotSlug("-bad")).toBe(false);
  });

  it("derives deterministic fallback slugs for CJK and emoji names", () => {
    const slug = deriveDefaultBotSlug("代码仓维护", "thread-1");
    expect(isValidBotSlug(slug)).toBe(true);
    expect(slug).toMatch(/^bot-[0-9a-z]{6}$/);
    expect(slug).toBe(deriveDefaultBotSlug("代码仓维护", "thread-1"));
    expect(slug).not.toBe(deriveDefaultBotSlug("代码仓维护", "thread-2"));
    expect(deriveDefaultBotSlug("Release Guard", "thread-3")).toBe("release-guard");
    expect(isValidBotSlug(deriveDefaultBotSlug("磐石 🪨", "thread-4"))).toBe(true);
  });

  it("allocates unique slugs with suffixes respecting the 32-char limit", () => {
    const maxBase = "a".repeat(32);
    const taken = new Set<string>(["ops", maxBase, `${"a".repeat(30)}-2`]);
    expect(allocateUniqueBotSlug("ops", taken)).toBe("ops-2");
    const nextMax = allocateUniqueBotSlug(maxBase, taken);
    expect(nextMax).toBe(`${"a".repeat(30)}-3`);
    expect(nextMax.length).toBeLessThanOrEqual(32);
    expect(isValidBotSlug(nextMax)).toBe(true);
  });

  it("normalizes fullwidth at-signs and resolves with cross-environment ambiguity checks", () => {
    expect(normalizeBotLookupToken("  ＠＠Ops   Main  ")).toBe("ops main");

    const bots: ReadonlyArray<BotTargetCandidate> = [
      {
        environmentId: "env-work",
        threadId: "t-work-ops",
        slug: "ops",
        name: "Work Ops",
        enabled: true,
      },
      {
        environmentId: "env-home",
        threadId: "t-home-ops",
        slug: "ops",
        name: "Home Ops",
        enabled: true,
      },
      {
        environmentId: "env-home",
        threadId: "t-home-mail",
        slug: "mail",
        name: "邮件助理",
        enabled: true,
      },
      {
        environmentId: "env-home",
        threadId: "t-paused",
        slug: "paused-bot",
        name: "Paused",
        enabled: false,
      },
    ];

    expect(resolveBotTarget(bots, "＠ops")).toEqual({
      _tag: "ambiguous",
      candidates: [bots[0], bots[1]],
    });
    expect(resolveBotTarget(bots, "@ops", { environmentId: "env-home" })).toEqual({
      _tag: "resolved",
      candidate: bots[1],
    });
    expect(resolveBotTarget(bots, "t-work-ops")).toEqual({
      _tag: "resolved",
      candidate: bots[0],
    });
    expect(resolveBotTarget(bots, "＠邮件助理")).toEqual({
      _tag: "resolved",
      candidate: bots[2],
    });
    expect(resolveBotTarget(bots, "paused-bot")).toEqual({ _tag: "not_found" });
    expect(resolveBotTarget(bots, "paused-bot", { includePaused: true })).toEqual({
      _tag: "resolved",
      candidate: bots[3],
    });
  });
});
