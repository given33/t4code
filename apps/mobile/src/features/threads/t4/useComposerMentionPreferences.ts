import { useAtomValue } from "@effect/atom-react";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import type { ServerConfig as T3ServerConfig } from "@t3tools/contracts/server";
import { DEFAULT_MOBILE_MENTION_MENU_SETTINGS } from "@t3tools/contracts/settings";
import { resolveModelPreferences } from "@t3tools/shared/serverSettings";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { mobilePreferencesAtom } from "../../../state/preferences";
import { modelFavoriteKey } from "../thread-settings-sheet-state";

export function useComposerMentionPreferences(serverConfig: T3ServerConfig | null | undefined) {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const value = AsyncResult.isSuccess(preferences) ? preferences.value : null;
  const mentionMenu = value?.mentionMenu ?? DEFAULT_MOBILE_MENTION_MENU_SETTINGS;
  const favoriteModelOrderKeys = resolveModelPreferences(
    serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS,
    { favorites: value?.modelFavorites ?? [] },
  ).favorites.map((favorite) => modelFavoriteKey(favorite.provider, favorite.model));
  return { mentionMenu, favoriteModelOrderKeys };
}
