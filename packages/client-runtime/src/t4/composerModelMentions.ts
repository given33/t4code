import type { MentionModelMode } from "@t3tools/contracts/settings";
import { rankComposerModelMentions } from "../composerModelMentions.ts";
import type { ModelPickerSearchableModel } from "../modelSearch.ts";

const COMPOSER_BARE_FAVORITE_MODEL_LIMIT = 16;
const COMPOSER_BARE_ALL_MODEL_LIMIT = 24;

/**
 * Selects models for the `@` mention menu according to the configured visibility mode.
 * Bare `@` respects `all` / `favorites` / `search-only` / `off`; non-empty queries always
 * search the full model catalog (unless `off`) with favorites prioritized first.
 */
export function selectComposerModelMentions<T>(
  candidates: ReadonlyArray<T>,
  query: string,
  toSearchable: (candidate: T) => ModelPickerSearchableModel,
  options?: {
    readonly mode?: MentionModelMode;
    readonly isFavorite?: (candidate: T) => boolean;
    readonly favoriteOrder?: (candidate: T) => number;
  },
): T[] {
  const mode = options?.mode ?? "search-only";
  if (mode === "off") return [];
  const isFavorite = options?.isFavorite;
  const favoriteOrder = options?.favoriteOrder;
  const sortByFavoriteOrder = (items: T[]) =>
    favoriteOrder
      ? [...items].sort((left, right) => favoriteOrder(left) - favoriteOrder(right))
      : items;

  if (query.trim().length === 0) {
    if (mode === "search-only") return [];
    if (mode === "favorites") {
      if (!isFavorite) return [];
      return sortByFavoriteOrder(candidates.filter(isFavorite)).slice(
        0,
        COMPOSER_BARE_FAVORITE_MODEL_LIMIT,
      );
    }
    if (!isFavorite) return candidates.slice(0, COMPOSER_BARE_ALL_MODEL_LIMIT);
    const favorites = sortByFavoriteOrder(candidates.filter(isFavorite));
    const rest = candidates.filter((candidate) => !isFavorite(candidate));
    return [...favorites, ...rest].slice(0, COMPOSER_BARE_ALL_MODEL_LIMIT);
  }

  const ranked = rankComposerModelMentions(candidates, query, toSearchable).map(
    ({ candidate }) => candidate,
  );
  if (!isFavorite) return ranked;
  const matchedFavorites = ranked.filter(isFavorite);
  const matchedRest = ranked.filter((candidate) => !isFavorite(candidate));
  return [...matchedFavorites, ...matchedRest];
}
