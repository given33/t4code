import { describe, expect, it } from "vite-plus/test";

import { effectiveHiddenNavigationTabs, enabledNavigationTabs } from "./navigation-tab-order";

describe("effectiveHiddenNavigationTabs (auto-hide bots)", () => {
  it("auto-hides bots when no bots exist and user is not viewing the bots tab", () => {
    const hidden = effectiveHiddenNavigationTabs([], "threads", undefined, { hasBots: false });
    expect(hidden).toContain("bots");
    expect(enabledNavigationTabs(undefined, hidden)).not.toContain("bots");
  });

  it("keeps bots visible while the user is currently on the bots tab even if 0 bots exist", () => {
    const hidden = effectiveHiddenNavigationTabs([], "bots", undefined, { hasBots: false });
    expect(hidden).not.toContain("bots");
    expect(enabledNavigationTabs(undefined, hidden)).toContain("bots");
  });

  it("shows bots automatically once at least one bot exists unless user explicitly hid it", () => {
    const visibleHidden = effectiveHiddenNavigationTabs([], "threads", undefined, {
      hasBots: true,
    });
    expect(visibleHidden).not.toContain("bots");
    expect(enabledNavigationTabs(undefined, visibleHidden)).toContain("bots");

    const userHidden = effectiveHiddenNavigationTabs(["bots"], "threads", undefined, {
      hasBots: true,
    });
    expect(userHidden).toContain("bots");
    expect(enabledNavigationTabs(undefined, userHidden)).not.toContain("bots");
  });
});
