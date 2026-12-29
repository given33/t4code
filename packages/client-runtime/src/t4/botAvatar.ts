import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProjectIconOverride } from "@t3tools/contracts/project";
import {
  T4_BOT_WINKFOLD_PACKS,
  type T4BotAvatar,
  type T4BotWinkfoldPack,
} from "@t3tools/contracts/t4/bot";
import {
  ALL_AVATAR_ART,
  BAUHAUS_ART,
  BLOCKS_ART,
  BLOOM_ART,
  BLOTS_ART,
  DOODLES_ART,
  PIXELS_ART,
  PROFILES_ART,
  STAMPS_ART,
  buildAvatarSvg,
  type CompiledAvatar,
} from "@winkfold/avatars/art";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

export { T4_BOT_WINKFOLD_PACKS, type T4BotAvatar, type T4BotWinkfoldPack };

export interface BotWinkfoldAvatarEntry {
  readonly id: string;
  readonly pack: T4BotWinkfoldPack;
  readonly slug: string;
  readonly name: string;
  readonly defaultBg: string;
}

export interface BotWinkfoldBgSwatch {
  readonly value: string | null;
  readonly previewHex: string;
}

const ART_BY_PACK: Record<T4BotWinkfoldPack, readonly CompiledAvatar[]> = {
  bloom: BLOOM_ART,
  pixels: PIXELS_ART,
  blots: BLOTS_ART,
  blocks: BLOCKS_ART,
  profiles: PROFILES_ART,
  doodles: DOODLES_ART,
  stamps: STAMPS_ART,
  bauhaus: BAUHAUS_ART,
};

const ART_BY_ID = new Map<string, CompiledAvatar>(ALL_AVATAR_ART.map((item) => [item.id, item]));

export const BOT_WINKFOLD_ENTRIES_BY_PACK: Record<
  T4BotWinkfoldPack,
  ReadonlyArray<BotWinkfoldAvatarEntry>
> = {
  bloom: BLOOM_ART.map(toEntry),
  pixels: PIXELS_ART.map(toEntry),
  blots: BLOTS_ART.map(toEntry),
  blocks: BLOCKS_ART.map(toEntry),
  profiles: PROFILES_ART.map(toEntry),
  doodles: DOODLES_ART.map(toEntry),
  stamps: STAMPS_ART.map(toEntry),
  bauhaus: BAUHAUS_ART.map(toEntry),
};

export const ALL_BOT_WINKFOLD_ENTRIES: ReadonlyArray<BotWinkfoldAvatarEntry> =
  T4_BOT_WINKFOLD_PACKS.flatMap((pack) => BOT_WINKFOLD_ENTRIES_BY_PACK[pack]);

// Soft pastel backdrops keep Pixels' dark accessories readable on dark surfaces.
const PIXEL_SOFT_BACKGROUNDS: ReadonlyArray<string> = [
  "#EDE9FE",
  "#DBEAFE",
  "#DCFCE7",
  "#FEF3C7",
  "#FCE7F3",
  "#CCFBF1",
  "#FEE2E2",
  "#E2E8F0",
];

const PASTEL_SWATCHES: ReadonlyArray<BotWinkfoldBgSwatch> = [
  { value: null, previewHex: "auto" },
  { value: "#EDE9FE", previewHex: "#EDE9FE" },
  { value: "#DBEAFE", previewHex: "#DBEAFE" },
  { value: "#CCFBF1", previewHex: "#CCFBF1" },
  { value: "#DCFCE7", previewHex: "#DCFCE7" },
  { value: "#FEF3C7", previewHex: "#FEF3C7" },
  { value: "#FCE7F3", previewHex: "#FCE7F3" },
  { value: "#FEE2E2", previewHex: "#FEE2E2" },
  { value: "#E2E8F0", previewHex: "#E2E8F0" },
];

const VIVID_SWATCHES: ReadonlyArray<BotWinkfoldBgSwatch> = [
  { value: null, previewHex: "auto" },
  { value: "#3B82F6", previewHex: "#3B82F6" },
  { value: "#8B5CF6", previewHex: "#8B5CF6" },
  { value: "#EC4899", previewHex: "#EC4899" },
  { value: "#F97316", previewHex: "#F97316" },
  { value: "#EAB308", previewHex: "#EAB308" },
  { value: "#10B981", previewHex: "#10B981" },
  { value: "#06B6D4", previewHex: "#06B6D4" },
  { value: "#64748B", previewHex: "#64748B" },
];

const DEFAULT_WINKFOLD_POOL: ReadonlyArray<string> = [
  ...BLOOM_ART.map((item) => item.id),
  ...PIXELS_ART.map((item) => item.id),
  ...BLOTS_ART.map((item) => item.id),
  ...BLOCKS_ART.map((item) => item.id),
];

function toEntry(item: CompiledAvatar): BotWinkfoldAvatarEntry {
  return {
    id: item.id,
    pack: item.pack as T4BotWinkfoldPack,
    slug: item.slug,
    name: item.name,
    defaultBg: item.defaultBg,
  };
}

function hashAvatarSeed(seed: string): number {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function isValidBotWinkfoldAvatarId(avatarId: string | null | undefined): boolean {
  return typeof avatarId === "string" && ART_BY_ID.has(avatarId);
}

const BOT_AVATAR_HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

function normalizeSafeBotBgColor(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return BOT_AVATAR_HEX_COLOR_RE.test(trimmed) ? trimmed : null;
}

function packOfBotWinkfoldAvatarId(avatarId: string | null | undefined): T4BotWinkfoldPack {
  if (avatarId) {
    const item = ART_BY_ID.get(avatarId);
    if (item) return item.pack as T4BotWinkfoldPack;
  }
  return "bloom";
}

export function getBotWinkfoldBgSwatches(
  pack: T4BotWinkfoldPack,
): ReadonlyArray<BotWinkfoldBgSwatch> {
  if (pack === "pixels" || pack === "profiles") {
    return PASTEL_SWATCHES;
  }
  return VIVID_SWATCHES;
}

function defaultPixelBackdropForAvatarId(avatarId: string): string {
  const index = hashAvatarSeed(avatarId) % PIXEL_SOFT_BACKGROUNDS.length;
  return PIXEL_SOFT_BACKGROUNDS[index] ?? "#EDE9FE";
}

export function formatBotWinkfoldPackLabel(pack: T4BotWinkfoldPack, resolve: M = mSource): string {
  switch (pack) {
    case "bloom":
      return resolve(msg("Bloom"));
    case "pixels":
      return resolve(msg("Pixels"));
    case "blots":
      return resolve(msg("Blots"));
    case "blocks":
      return resolve(msg("Blocks"));
    case "profiles":
      return resolve(msg("Profiles"));
    case "doodles":
      return resolve(msg("Doodles"));
    case "stamps":
      return resolve(msg("Stamps"));
    case "bauhaus":
      return resolve(msg("Bauhaus"));
  }
}

export function pickDefaultBotWinkfoldAvatar(
  seed: string,
  usedAvatarIds?: ReadonlySet<string>,
): Extract<T4BotAvatar, { kind: "winkfold" }> {
  const normalizedSeed = seed.trim() || "proactive-bot";
  const start = hashAvatarSeed(normalizedSeed) % DEFAULT_WINKFOLD_POOL.length;
  let chosen = DEFAULT_WINKFOLD_POOL[start] ?? "bloom/wink";
  if (usedAvatarIds && usedAvatarIds.size > 0) {
    for (let offset = 0; offset < DEFAULT_WINKFOLD_POOL.length; offset += 1) {
      const candidate = DEFAULT_WINKFOLD_POOL[(start + offset) % DEFAULT_WINKFOLD_POOL.length]!;
      if (!usedAvatarIds.has(candidate)) {
        chosen = candidate;
        break;
      }
    }
  }
  const pack = packOfBotWinkfoldAvatarId(chosen);
  return {
    kind: "winkfold",
    avatarId: chosen,
    bgColor: pack === "pixels" ? defaultPixelBackdropForAvatarId(chosen) : null,
  };
}

let shuffleState = 0x9e3779b9;

function nextShuffleIndex(length: number): number {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
    const buf = new Uint32Array(1);
    cryptoObj.getRandomValues(buf);
    return buf[0]! % length;
  }
  shuffleState ^= shuffleState << 13;
  shuffleState ^= shuffleState >>> 17;
  shuffleState ^= shuffleState << 5;
  return (shuffleState >>> 0) % length;
}

export function pickRandomBotWinkfoldAvatar(options?: {
  readonly pack?: T4BotWinkfoldPack | undefined;
  readonly excludeAvatarId?: string | null | undefined;
}): Extract<T4BotAvatar, { kind: "winkfold" }> {
  const pool = options?.pack ? ART_BY_PACK[options.pack] : ALL_AVATAR_ART;
  const filtered =
    options?.excludeAvatarId && pool.length > 1
      ? pool.filter((item) => item.id !== options.excludeAvatarId)
      : pool;
  const picked = filtered[nextShuffleIndex(filtered.length)] ?? pool[0]!;
  const pack = picked.pack as T4BotWinkfoldPack;
  return {
    kind: "winkfold",
    avatarId: picked.id,
    bgColor: pack === "pixels" ? defaultPixelBackdropForAvatarId(picked.id) : null,
  };
}

export type ResolvedBotAvatarDisplay =
  | {
      readonly kind: "winkfold";
      readonly avatarId: string;
      readonly pack: T4BotWinkfoldPack;
      readonly bgColor: string | null;
    }
  | {
      readonly kind: "project";
      readonly projectId: ProjectId;
    }
  | {
      readonly kind: "icon";
      readonly icon: ProjectIconOverride;
    }
  | {
      readonly kind: "monogram";
    };

/**
 * Resolves what avatar to render for a Bot.
 * Explicit Project, Icon, Winkfold, or Monogram choices always win; legacy Bots without an explicit
 * avatar keep custom monogram text if set, otherwise receive a deterministic Winkfold face.
 */
export function resolveBotAvatarDisplay(input: {
  readonly name: string;
  readonly seed?: string | null | undefined;
  readonly avatar?: T4BotAvatar | null | undefined;
  readonly avatarText?: string | null | undefined;
}): ResolvedBotAvatarDisplay {
  if (input.avatar?.kind === "monogram") {
    return { kind: "monogram" };
  }
  if (input.avatar?.kind === "project") {
    return { kind: "project", projectId: input.avatar.projectId };
  }
  if (input.avatar?.kind === "icon") {
    return { kind: "icon", icon: input.avatar.icon };
  }
  if (input.avatar?.kind === "winkfold" && isValidBotWinkfoldAvatarId(input.avatar.avatarId)) {
    return {
      kind: "winkfold",
      avatarId: input.avatar.avatarId,
      pack: packOfBotWinkfoldAvatarId(input.avatar.avatarId),
      bgColor: normalizeSafeBotBgColor(input.avatar.bgColor),
    };
  }
  if (input.avatarText && input.avatarText.trim().length > 0) {
    return { kind: "monogram" };
  }
  const fallback = pickDefaultBotWinkfoldAvatar(input.seed || input.name);
  return {
    kind: "winkfold",
    avatarId: fallback.avatarId,
    pack: packOfBotWinkfoldAvatarId(fallback.avatarId),
    bgColor: fallback.bgColor ?? null,
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractElementById(markup: string, id: string): string | null {
  const openRe = new RegExp(`<([a-zA-Z0-9:_-]+)\\b[^>]*\\bid="${escapeRegExp(id)}"[^>]*>`, "u");
  const match = openRe.exec(markup);
  if (!match) return null;
  const tagName = match[1]!;
  const startIndex = match.index;
  const openTag = match[0];
  if (openTag.endsWith("/>")) {
    return openTag;
  }
  const tokenRe = new RegExp(`<(/?)${escapeRegExp(tagName)}\\b[^>]*>`, "gu");
  tokenRe.lastIndex = startIndex + openTag.length;
  let depth = 1;
  let tokenMatch = tokenRe.exec(markup);
  while (tokenMatch) {
    const full = tokenMatch[0];
    const isClosing = tokenMatch[1] === "/";
    const isSelfClosing = !isClosing && full.endsWith("/>");
    if (isClosing) {
      depth -= 1;
      if (depth === 0) {
        return markup.slice(startIndex, tokenMatch.index + full.length);
      }
    } else if (!isSelfClosing) {
      depth += 1;
    }
    tokenMatch = tokenRe.exec(markup);
  }
  return null;
}

/**
 * Strips Bloom's feTurbulence grain filter and inlines <use href="#..."/> references
 * (used by Stamps clipPaths and Bauhaus forward-referenced cut groups) so react-native-svg
 * and browser <img> data URIs render all 163 avatars identically without filter glitches.
 */
function sanitizeWinkfoldSvgMarkup(markup: string): string {
  let result = markup
    .replace(/<filter\b[^>]*>[\s\S]*?<\/filter>/gu, "")
    .replace(/<rect\b[^>]*\bfilter="url\([^"]*\)"[^>]*\/?>/gu, "");

  if (result.includes("<use")) {
    const elementCache = new Map<string, string | null>();
    result = result.replace(
      /<use\b[^>]*\b(?:xlink:)?href="#([^"]+)"[^>]*\/?>(?:<\/use>)?/gu,
      (fullMatch, refId: string) => {
        let resolved = elementCache.get(refId);
        if (resolved === undefined) {
          const found = extractElementById(result, refId);
          resolved = found ? found.replace(/\s+id="[^"]*"/u, "") : null;
          elementCache.set(refId, resolved);
        }
        return resolved ?? fullMatch;
      },
    );
  }
  return result;
}

const SVG_CACHE_LIMIT = 320;
const svgCache = new Map<string, string>();
const dataUriCache = new Map<string, string>();

function setBoundedCache(cache: Map<string, string>, key: string, value: string): void {
  if (cache.size >= SVG_CACHE_LIMIT) {
    const firstKey = cache.keys().next().value;
    if (firstKey !== undefined) cache.delete(firstKey);
  }
  cache.set(key, value);
}

export function renderBotWinkfoldSvg(options: {
  readonly avatarId: string;
  readonly bgColor?: string | null | undefined;
  readonly size?: number | undefined;
  readonly rounded?: boolean | undefined;
}): string {
  const size = options.size ?? 44;
  const item = ART_BY_ID.get(options.avatarId) ?? ART_BY_ID.get("bloom/wink") ?? ALL_AVATAR_ART[0]!;
  const pack = item.pack as T4BotWinkfoldPack;
  const explicitBg = normalizeSafeBotBgColor(options.bgColor);
  const effectiveBg =
    explicitBg ?? (pack === "pixels" ? defaultPixelBackdropForAvatarId(item.id) : null);
  const rounded = options.rounded === true && pack !== "stamps";
  const cacheKey = `${item.id}|${effectiveBg ?? ""}|${size}|${rounded ? "squircle" : "square"}`;
  const cached = svgCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const shape = pack === "stamps" ? "auto" : rounded ? "squircle" : "square";
  const colorProps =
    effectiveBg === null
      ? {}
      : pack === "pixels" || pack === "profiles"
        ? { background: effectiveBg }
        : { colors: [effectiveBg] };

  const built = buildAvatarSvg(
    [item],
    {
      avatar: item.id,
      motion: "off",
      shape,
      ...colorProps,
    },
    undefined,
    false,
  );
  const cleanMarkup = sanitizeWinkfoldSvgMarkup(built.innerMarkup);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${built.viewBox}" width="${size}" height="${size}" fill="none" aria-hidden="true">${cleanMarkup}</svg>`;
  setBoundedCache(svgCache, cacheKey, svg);
  return svg;
}

export function renderBotWinkfoldDataUri(options: {
  readonly avatarId: string;
  readonly bgColor?: string | null | undefined;
  readonly size?: number | undefined;
  readonly rounded?: boolean | undefined;
}): string {
  const size = options.size ?? 44;
  const rounded = options.rounded === true;
  const cacheKey = `${options.avatarId}|${normalizeSafeBotBgColor(options.bgColor) ?? ""}|${size}|${rounded ? "1" : "0"}`;
  const cached = dataUriCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const svg = renderBotWinkfoldSvg(options);
  const uri = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  setBoundedCache(dataUriCache, cacheKey, uri);
  return uri;
}
