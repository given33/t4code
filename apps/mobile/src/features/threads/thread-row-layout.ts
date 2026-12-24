import { useAtomValue } from "@effect/atom-react";
import {
  MOBILE_DEFAULT_STORED_LAYOUT,
  resolveSidebarRowLayout,
  withoutSidebarRowItem,
} from "@t3tools/client-runtime/thread-row-layout";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useCallback, useMemo } from "react";

import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { DEFAULT_THREAD_SWIPES, type ThreadSwipePreferences } from "./thread-swipe-config";

const EMPTY_LAYOUT = {};
const EMPTY_DETAILED_GROUPS: ReadonlyArray<string> = [];
const MAX_DETAILED_THREAD_GROUPS = 200;

/** The thread list card layout saved on this device, resolved against mobile's defaults. */
export function useThreadRowLayout() {
  const stored = useAtomValue(mobilePreferencesAtom, (preferences) =>
    AsyncResult.isSuccess(preferences)
      ? (preferences.value.threadRowLayout ?? EMPTY_LAYOUT)
      : EMPTY_LAYOUT,
  );
  // The thread list does not track terminals, so the item never takes a line here.
  return useMemo(
    () =>
      withoutSidebarRowItem(
        resolveSidebarRowLayout(stored, MOBILE_DEFAULT_STORED_LAYOUT),
        "terminals",
      ),
    [stored],
  );
}

export function useThreadSwipes(): ThreadSwipePreferences {
  return useAtomValue(mobilePreferencesAtom, (preferences) =>
    AsyncResult.isSuccess(preferences)
      ? (preferences.value.threadSwipes ?? DEFAULT_THREAD_SWIPES)
      : DEFAULT_THREAD_SWIPES,
  );
}

/** Whether a thread group opts into full Appearance card rows instead of compact diff rows. */
export function useDetailedThreadGroup(groupId: string | null): boolean {
  return useAtomValue(mobilePreferencesAtom, (preferences) =>
    groupId !== null && AsyncResult.isSuccess(preferences)
      ? (preferences.value.detailedThreadGroups ?? EMPTY_DETAILED_GROUPS).includes(groupId)
      : false,
  );
}

export function useToggleDetailedThreadGroup() {
  const savePreferences = useAtomCommand(saveMobilePreferences);
  return useCallback(
    (groupId: string) => {
      const current = appAtomRegistry.get(mobilePreferencesAtom);
      const existing = AsyncResult.isSuccess(current)
        ? (current.value.detailedThreadGroups ?? EMPTY_DETAILED_GROUPS)
        : EMPTY_DETAILED_GROUPS;
      const next = existing.includes(groupId)
        ? existing.filter((id) => id !== groupId)
        : [...existing, groupId].slice(-MAX_DETAILED_THREAD_GROUPS);
      void savePreferences({ detailedThreadGroups: next });
    },
    [savePreferences],
  );
}
