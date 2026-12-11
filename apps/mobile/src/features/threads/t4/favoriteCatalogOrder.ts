import type { ProviderGroup } from "../../../lib/modelOptions";
import { favoriteCatalogModels } from "../thread-settings-sheet-state";

/** Favorites follow the user's saved `ServerSettings.favorites` order, which `favoriteKeys` keeps. */
export function orderedFavoriteCatalogModels(
  providerGroups: ReadonlyArray<ProviderGroup>,
  favoriteKeys: ReadonlySet<string>,
) {
  const rank = new Map([...favoriteKeys].map((key, index) => [key, index] as const));
  return [...favoriteCatalogModels(providerGroups, favoriteKeys)].sort(
    (left, right) =>
      (rank.get(left.key) ?? Number.POSITIVE_INFINITY) -
      (rank.get(right.key) ?? Number.POSITIVE_INFINITY),
  );
}
