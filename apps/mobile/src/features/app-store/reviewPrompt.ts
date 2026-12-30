import { createReviewPrompt } from "@t3tools/client-runtime/app-store";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { requireOptionalNativeModule } from "expo";

import { storePage } from "./storeUpdate";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";

export const reviewPrompt = createReviewPrompt({
  load: () => {
    if (!storePage) return undefined;
    const preferences = appAtomRegistry.get(mobilePreferencesAtom);
    return AsyncResult.isSuccess(preferences)
      ? (preferences.value.reviewPrompt ?? null)
      : undefined;
  },
  save: (history) => {
    void runAtomCommand(appAtomRegistry, saveMobilePreferences, { reviewPrompt: history });
  },
  requestReview: async () => {
    if (!requireOptionalNativeModule("ExpoStoreReview")) return;
    const StoreReview = await import("expo-store-review");
    if (await StoreReview.isAvailableAsync()) await StoreReview.requestReview();
  },
});
