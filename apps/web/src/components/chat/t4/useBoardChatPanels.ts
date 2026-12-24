import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useState } from "react";

import { requestWorkspaceContentFocus, requestWorkspaceFocus } from "../../../lib/workspaceFocus";
import type { ThreadPanelPresentation } from "../../../rightPanelLayout";
import { useRightPanelStore } from "../../../rightPanelStore";
import type { ThreadDetailsPanelOverride } from "../ThreadDetailsCard";

interface BoardThreadPanelState {
  readonly threadKey: string | null;
  readonly inlineOpen: boolean;
  readonly popoverOpen: boolean;
}

// A task-board pane keeps its own thread-details visibility and only shows the
// thread's right panel after the user toggles it from inside the pane.
export function useBoardChatPanels(input: {
  readonly enabled: boolean;
  readonly activeThreadRef: ScopedThreadRef | null;
  readonly activeThreadKey: string | null;
}) {
  const { enabled, activeThreadRef, activeThreadKey } = input;
  const revision = useRightPanelStore((state) =>
    activeThreadRef
      ? (state.userActionRevisionByThreadKey[scopedThreadKey(activeThreadRef)] ?? 0)
      : 0,
  );
  const [baseline] = useState(() => (enabled ? { threadKey: activeThreadKey, revision } : null));
  const rightPanelSuppressed =
    enabled &&
    (baseline === null || baseline.threadKey !== activeThreadKey || revision <= baseline.revision);

  const [panelState, setPanelState] = useState<BoardThreadPanelState | null>(null);
  const current = panelState?.threadKey === activeThreadKey ? panelState : null;
  const inlineOpen = current?.inlineOpen ?? false;
  const popoverOpen = current?.popoverOpen ?? false;
  const setOpen = (presentation: ThreadPanelPresentation, open: boolean) => {
    setPanelState((previous) => {
      const base =
        previous?.threadKey === activeThreadKey
          ? previous
          : { threadKey: activeThreadKey, inlineOpen: false, popoverOpen: false };
      return presentation === "inline"
        ? { ...base, inlineOpen: open }
        : { ...base, popoverOpen: open };
    });
  };
  const threadPanelOverride: ThreadDetailsPanelOverride | null = enabled
    ? { inlineOpen, popoverOpen, onSetOpen: setOpen }
    : null;

  return {
    rightPanelSuppressed,
    threadPanelOverride,
    threadPanelOpen: (presentation: ThreadPanelPresentation) =>
      enabled ? (presentation === "inline" ? inlineOpen : popoverOpen) : null,
    toggleThreadPanel: (presentation: ThreadPanelPresentation, fallback: () => void) => {
      if (!enabled) return fallback();
      if (presentation !== "inline") return setOpen("popover", !popoverOpen);
      const next = !inlineOpen;
      if (next) requestWorkspaceFocus({ area: "details" });
      else if (document.activeElement?.closest('[data-workspace-area="details"]'))
        requestWorkspaceContentFocus();
      setOpen("inline", next);
    },
    toggleRightPanel: (rightPanelIsOpen: boolean, fallback: () => void) => {
      if (rightPanelSuppressed && rightPanelIsOpen && activeThreadRef) {
        useRightPanelStore.getState().markUserAction(activeThreadRef);
        return;
      }
      fallback();
    },
  };
}
