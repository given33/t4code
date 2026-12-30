import {
  advanceDraftPromotionRouteState,
  INITIAL_DRAFT_PROMOTION_ROUTE_STATE,
  resolvePromotedDraftThreadKeys,
} from "@t3tools/client-runtime/t4/synced-drafts";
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
