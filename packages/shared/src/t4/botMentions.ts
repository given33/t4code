export const T4_BOT_SLUG_MAX_LENGTH = 32;
export const T4_BOT_SLUG_REGEX = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export function isValidBotSlug(value: string): boolean {
  return T4_BOT_SLUG_REGEX.test(value);
}

export function sanitizeBotSlugInput(raw: string): string {
  const normalized = raw
    .normalize("NFKC")
    .trim()
    .replace(/^[@＠]+/u, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[^a-z0-9]+/g, "")
    .replace(/[-_]+$/g, "");
  return normalized.slice(0, T4_BOT_SLUG_MAX_LENGTH).replace(/[-_]+$/g, "");
}

function fnv1a32Hex(input: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36).padStart(6, "0").slice(-6);
}

export function deriveDefaultBotSlug(name: string, fallbackSeed: string): string {
  const sanitized = sanitizeBotSlugInput(name);
  if (sanitized.length >= 2 && isValidBotSlug(sanitized)) {
    return sanitized;
  }
  return `bot-${fnv1a32Hex(`${fallbackSeed}:${name}`)}`;
}

export function allocateUniqueBotSlug(
  desiredBase: string,
  takenSlugs: ReadonlySet<string>,
): string {
  const base = isValidBotSlug(desiredBase)
    ? desiredBase
    : deriveDefaultBotSlug(desiredBase, desiredBase);
  if (!takenSlugs.has(base)) {
    return base;
  }
  for (let suffixNumber = 2; suffixNumber < 10_000; suffixNumber += 1) {
    const suffix = `-${suffixNumber}`;
    const trimmedBase = base
      .slice(0, Math.max(1, T4_BOT_SLUG_MAX_LENGTH - suffix.length))
      .replace(/[-_]+$/g, "");
    const candidate = `${trimmedBase || "b"}${suffix}`;
    if (!takenSlugs.has(candidate)) {
      return candidate;
    }
  }
  return `bot-${fnv1a32Hex(`${base}:${takenSlugs.size}`)}`;
}

export function normalizeBotLookupToken(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/＠/g, "@")
    .trim()
    .replace(/^@+/g, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export interface BotTargetCandidate {
  readonly environmentId: string;
  readonly threadId: string;
  readonly slug: string;
  readonly name: string;
  readonly enabled: boolean;
}

export type BotTargetResolution<T extends BotTargetCandidate> =
  | { readonly _tag: "not_found" }
  | { readonly _tag: "resolved"; readonly candidate: T }
  | { readonly _tag: "ambiguous"; readonly candidates: ReadonlyArray<T> };

export function resolveBotTarget<T extends BotTargetCandidate>(
  candidates: ReadonlyArray<T>,
  rawTarget: string,
  options?: {
    readonly environmentId?: string | undefined;
    readonly includePaused?: boolean | undefined;
  },
): BotTargetResolution<T> {
  const trimmed = rawTarget.trim();
  if (trimmed.length === 0) {
    return { _tag: "not_found" };
  }
  const eligible = candidates.filter(
    (candidate) =>
      (options?.includePaused === true || candidate.enabled) &&
      (options?.environmentId === undefined || candidate.environmentId === options.environmentId),
  );
  if (eligible.length === 0) {
    return { _tag: "not_found" };
  }

  const byThreadId = eligible.filter((candidate) => candidate.threadId === trimmed);
  if (byThreadId.length === 1) return { _tag: "resolved", candidate: byThreadId[0]! };
  if (byThreadId.length > 1) return { _tag: "ambiguous", candidates: byThreadId };

  const token = normalizeBotLookupToken(trimmed);
  if (token.length === 0) {
    return { _tag: "not_found" };
  }

  const bySlug = eligible.filter((candidate) => candidate.slug.toLowerCase() === token);
  if (bySlug.length === 1) return { _tag: "resolved", candidate: bySlug[0]! };
  if (bySlug.length > 1) return { _tag: "ambiguous", candidates: bySlug };

  const byName = eligible.filter((candidate) => normalizeBotLookupToken(candidate.name) === token);
  if (byName.length === 1) return { _tag: "resolved", candidate: byName[0]! };
  if (byName.length > 1) return { _tag: "ambiguous", candidates: byName };

  return { _tag: "not_found" };
}
