import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  advanceDraftPromotionRouteState,
  INITIAL_DRAFT_PROMOTION_ROUTE_STATE,
  resolvePromotedDraftThreadKeys,
} from "@t3tools/client-runtime/t4/synced-drafts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type RefObject, useEffect, useEffectEvent, useState } from "react";

import { useComposerDraftThreadKeysSignature } from "../../../composerDraftStore";

const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

export function useSidebarSearchDismiss(
  active: boolean,
  inputRef: RefObject<HTMLInputElement | null>,
  clearHistoryRef: RefObject<HTMLButtonElement | null>,
  dismiss: () => void,
) {
  const onClick = useEffectEvent((event: MouseEvent) => {
    const target = event.target;
    const input = inputRef.current;
    if (
      !(target instanceof Element) ||
      !input ||
      input.closest('[role="search"]')?.contains(target) ||
      target.closest('#sidebar-thread-search-results [role="option"]') ||
      clearHistoryRef.current?.contains(target)
    )
      return;
    input.blur();
    dismiss();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listen for document clicks only during search so drags and scrolling keep the query
  useEffect(() => {
    if (!active) return;
    const doc = inputRef.current?.ownerDocument;
    if (!doc) return;
    doc.addEventListener("click", onClick, true);
    return () => doc.removeEventListener("click", onClick, true);
  }, [active, inputRef]);
}

// Only remember scoped root IDs in this tab. They suppress duplicates while the
// registry connects, never supply a name, a badge, or permission to act.
const ROOTS_KEY = "t4.sidebar.bot-roots";

export function useSidebarBotRoots(
  active: ReadonlyMap<string, unknown>,
  pending: ReadonlySet<EnvironmentId>,
  initialized: boolean,
): ReadonlySet<string> {
  const [saved, setSaved] = useState(() => {
    try {
      return sessionStorage.getItem(ROOTS_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const roots = new Set(active.keys());
  for (const key of saved.split("\n")) {
    const ref = key && parseScopedThreadKey(key);
    if (ref && pending.has(ref.environmentId)) roots.add(key);
  }
  const next = initialized ? [...roots].sort().join("\n") : saved;
  if (next !== saved) setSaved(next);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persist the list's exclusions across a tab reload
  useEffect(() => {
    try {
      if (next) sessionStorage.setItem(ROOTS_KEY, next);
      else sessionStorage.removeItem(ROOTS_KEY);
    } catch {
      /* Tab storage may be disabled. */
    }
  }, [next]);
  return roots;
}

export function useSidebarDraftPromotion(routeRowThreadKey: string | null): ReadonlySet<string> {
  const draftThreadKeysSignature = useComposerDraftThreadKeysSignature();
  const draftThreadKeys: ReadonlySet<string> =
    draftThreadKeysSignature.length === 0
      ? EMPTY_STRING_SET
      : new Set(draftThreadKeysSignature.split("\n"));
  const [draftPromotionState, setDraftPromotionState] = useState(
    INITIAL_DRAFT_PROMOTION_ROUTE_STATE,
  );
  const nextDraftPromotionState = advanceDraftPromotionRouteState(
    draftPromotionState,
    routeRowThreadKey,
    draftThreadKeys,
  );
  if (nextDraftPromotionState !== draftPromotionState) {
    setDraftPromotionState(nextDraftPromotionState);
  }
  return resolvePromotedDraftThreadKeys(draftThreadKeys, nextDraftPromotionState);
}
