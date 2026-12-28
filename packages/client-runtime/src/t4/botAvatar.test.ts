import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ReceivedT4BotAvatar } from "@t3tools/contracts/t4/bot";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  ALL_BOT_WINKFOLD_ENTRIES,
  BOT_WINKFOLD_ENTRIES_BY_PACK,
  T4_BOT_WINKFOLD_PACKS,
  getBotWinkfoldBgSwatches,
  pickDefaultBotWinkfoldAvatar,
  renderBotWinkfoldDataUri,
  renderBotWinkfoldSvg,
  resolveBotAvatarDisplay,
} from "./botAvatar.ts";

describe("botAvatar", () => {
  it("exposes all 8 Winkfold 2.6.1 packs and renders all 163 avatars as clean cross-platform SVG", () => {
    expect(T4_BOT_WINKFOLD_PACKS).toHaveLength(8);
    expect(ALL_BOT_WINKFOLD_ENTRIES.length).toBe(163);

    for (const entry of ALL_BOT_WINKFOLD_ENTRIES) {
      const svg = renderBotWinkfoldSvg({ avatarId: entry.id, size: 48 });
      expect(svg.startsWith("<svg ")).toBe(true);
      expect(svg.endsWith("</svg>")).toBe(true);
      expect(svg).not.toContain("<filter");
      expect(svg).not.toContain("<fe");
      expect(svg).not.toContain("<use");
      expect(svg).not.toContain("<style");
      expect(svg).not.toContain("@keyframes");
    }
  });

  it("applies custom backdrop and accent swatches cleanly for every pack", () => {
    for (const pack of T4_BOT_WINKFOLD_PACKS) {
      const first = BOT_WINKFOLD_ENTRIES_BY_PACK[pack][0]!;
      const customSwatch = getBotWinkfoldBgSwatches(pack).find((swatch) => swatch.value !== null)!;
      const defaultSvg = renderBotWinkfoldSvg({ avatarId: first.id, size: 44 });
      const tintedSvg = renderBotWinkfoldSvg({
        avatarId: first.id,
        bgColor: customSwatch.value,
        size: 44,
      });
      expect(tintedSvg).not.toBe(defaultSvg);
      expect(tintedSvg).not.toContain("<use");
      expect(tintedSvg).not.toContain("<filter");
    }
  });

  it("resolves explicit Winkfold, explicit Monogram, and legacy Bots deterministically", () => {
    expect(
      resolveBotAvatarDisplay({
        name: "Release Bot",
        avatar: { kind: "winkfold", avatarId: "pixels/headphones", bgColor: "#EDE9FE" },
        avatarText: "RB",
      }),
    ).toEqual({
      kind: "winkfold",
      avatarId: "pixels/headphones",
      pack: "pixels",
      bgColor: "#EDE9FE",
    });

    expect(
      resolveBotAvatarDisplay({
        name: "Release Bot",
        avatar: { kind: "monogram" },
        avatarText: "RB",
      }),
    ).toEqual({ kind: "monogram" });

    expect(
      resolveBotAvatarDisplay({
        name: "Release Bot",
        avatar: { kind: "project", projectId: ProjectId.make("proj-calends") },
      }),
    ).toEqual({ kind: "project", projectId: ProjectId.make("proj-calends") });

    expect(
      resolveBotAvatarDisplay({
        name: "Release Bot",
        avatar: { kind: "icon", icon: { kind: "lucide", name: "rocket", color: "blue" } },
      }),
    ).toEqual({
      kind: "icon",
      icon: { kind: "lucide", name: "rocket", color: "blue" },
    });

    // Forward-compatible decoding degrades unknown future avatar kinds to null instead of failing.
    const decodeAvatar = Schema.decodeUnknownSync(ReceivedT4BotAvatar);
    expect(decodeAvatar({ kind: "future-kind", value: 1 })).toBeNull();
    expect(decodeAvatar({ kind: "icon", icon: { kind: "future-icon" } })).toBeNull();
    expect(decodeAvatar({ kind: "project", projectId: "proj-calends" })).toEqual({
      kind: "project",
      projectId: "proj-calends",
    });

    // Legacy Bot with custom monogram text keeps monogram.
    expect(
      resolveBotAvatarDisplay({
        name: "Release Bot",
        avatar: null,
        avatarText: "RB",
      }),
    ).toEqual({ kind: "monogram" });

    // Legacy Bot with no custom monogram text gets a deterministic Winkfold avatar.
    const autoA = resolveBotAvatarDisplay({ name: "Deploy Bot", seed: "thread-1" });
    const autoB = resolveBotAvatarDisplay({ name: "Deploy Bot", seed: "thread-1" });
    expect(autoA.kind).toBe("winkfold");
    expect(autoA).toEqual(autoB);
  });

  it("avoids collisions when assigning default avatars and produces valid data URIs", () => {
    const first = pickDefaultBotWinkfoldAvatar("same-seed");
    const second = pickDefaultBotWinkfoldAvatar("same-seed", new Set([first.avatarId]));
    expect(second.avatarId).not.toBe(first.avatarId);

    const uri = renderBotWinkfoldDataUri({ avatarId: "stamps/wink", size: 32 });
    expect(uri.startsWith("data:image/svg+xml;utf8,")).toBe(true);
  });

  it("renders native squircle rounded corners when rounded is true", () => {
    for (const pack of T4_BOT_WINKFOLD_PACKS) {
      const first = BOT_WINKFOLD_ENTRIES_BY_PACK[pack][0]!;
      const roundedSvg = renderBotWinkfoldSvg({ avatarId: first.id, size: 48, rounded: true });
      expect(roundedSvg).not.toContain("<filter");
      expect(roundedSvg).not.toContain("<use");
      if (pack !== "stamps") {
        expect(roundedSvg).toMatch(/\brx="\d+(?:\.\d+)?"/u);
      }
    }
  });

  it("ignores non-hex bgColor values so malformed XML or attribute injection cannot enter SVG", () => {
    for (const pack of ["pixels", "profiles", "bloom"] as const) {
      const avatarId = BOT_WINKFOLD_ENTRIES_BY_PACK[pack][0]!.id;
      const baseline = renderBotWinkfoldSvg({ avatarId, bgColor: null, size: 44 });
      for (const unsafeColor of ["rgb(R&D)", '" onclick="alert(1)', "#12345", "red"]) {
        expect(renderBotWinkfoldSvg({ avatarId, bgColor: unsafeColor, size: 44 })).toBe(baseline);
        expect(
          resolveBotAvatarDisplay({
            name: "Safety Bot",
            avatar: { kind: "winkfold", avatarId, bgColor: unsafeColor },
          }),
        ).toMatchObject({ kind: "winkfold", avatarId, bgColor: null });
      }
    }
  });
});
