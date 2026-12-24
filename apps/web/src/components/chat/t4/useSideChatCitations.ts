import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { sideThreadKindOf } from "@t3tools/client-runtime/side-thread";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect } from "react";

import type { ComposerHandleRef } from "../../../composerHandleContext";
import { type ComposerThreadTarget, useComposerDraftStore } from "../../../composerDraftStore";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { focusSideChatComposerAtEnd, registerSideChatComposer } from "../../../lib/sideChatPane";
import type { TerminalContextSelection } from "../../../lib/terminalContext";
import { randomUUID } from "../../../lib/utils";
import type { ReviewCommentContext } from "../../../reviewCommentContext";
import { type RightPanelSurface, useRightPanelStore } from "../../../rightPanelStore";
import { readThreadShell, useQuietThreadShell } from "../../../state/entities";
import type { useSideChat } from "../useSideChat";

/** Lock 33: file, diff and terminal selections cite into the main composer or a side chat. */
export function useSideChatCitations(input: {
  readonly environmentId: EnvironmentId;
  readonly activeThreadRef: ScopedThreadRef | null;
  readonly composerRef: ComposerHandleRef;
  readonly composerDraftTarget: ComposerThreadTarget;
  readonly embeddedInSidePane: boolean;
  readonly rightPanelOpen: boolean;
  readonly activeSurface: RightPanelSurface | null | undefined;
  readonly surfaces: ReadonlyArray<RightPanelSurface>;
  readonly sideChat: ReturnType<typeof useSideChat>;
  readonly sideChatDisabledReason: string | null;
}) {
  const { activeThreadRef, composerRef, embeddedInSidePane, environmentId, sideChat } = input;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers an embedded side chat's composer handle so citations from the parent thread can focus it
  useEffect(() => {
    if (!embeddedInSidePane || !activeThreadRef) return;
    return registerSideChatComposer(activeThreadRef, composerRef);
  }, [activeThreadRef, composerRef, embeddedInSidePane]);
  const activeRightPanelThreadRef =
    input.rightPanelOpen && input.activeSurface?.kind === "thread"
      ? scopeThreadRef(environmentId, input.activeSurface.threadId)
      : null;
  const activeRightPanelThreadShell = useQuietThreadShell(activeRightPanelThreadRef);
  const openSideChatTabRef = (() => {
    if (
      activeRightPanelThreadRef &&
      sideThreadKindOf(activeRightPanelThreadShell) === "side-chat"
    ) {
      return activeRightPanelThreadRef;
    }
    if (!input.rightPanelOpen) return null;
    for (let index = input.surfaces.length - 1; index >= 0; index -= 1) {
      const surface = input.surfaces[index];
      if (!surface || surface.kind !== "thread") continue;
      const candidateRef = scopeThreadRef(environmentId, surface.threadId);
      const shell = readThreadShell(candidateRef);
      if (shell !== null && sideThreadKindOf(shell) === "side-chat") return candidateRef;
    }
    return null;
  })();
  const canCiteToSideChat = sideChat.available && input.sideChatDisabledReason === null;
  const revealSideChat = (target: ScopedThreadRef) => {
    if (!activeThreadRef) return;
    useRightPanelStore.getState().openThread(activeThreadRef, target.threadId);
    focusSideChatComposerAtEnd(target);
  };
  const citeFileExcerptToChat = useStableCallback((excerpt: ReviewCommentContext) => {
    useComposerDraftStore.getState().addReviewComment(input.composerDraftTarget, excerpt);
    composerRef.current?.focusAtEnd();
    return true;
  });
  const citeFileExcerptToSideChat = useStableCallback(
    async (excerpt: ReviewCommentContext): Promise<boolean> => {
      if (openSideChatTabRef && activeThreadRef) {
        useComposerDraftStore.getState().addReviewComment(openSideChatTabRef, excerpt);
        revealSideChat(openSideChatTabRef);
        return true;
      }
      return sideChat.openWithSelection({ reviewComment: excerpt });
    },
  );
  const citeTerminalSelectionToSideChat = useStableCallback(
    async (selection: TerminalContextSelection): Promise<boolean> => {
      if (openSideChatTabRef && activeThreadRef) {
        useComposerDraftStore.getState().addTerminalContexts(openSideChatTabRef, [
          {
            id: randomUUID(),
            threadId: openSideChatTabRef.threadId,
            createdAt: new Date().toISOString(),
            ...selection,
          },
        ]);
        revealSideChat(openSideChatTabRef);
        return true;
      }
      return sideChat.openWithSelection({ terminalContext: selection });
    },
  );
  const hasOpenSideChat = openSideChatTabRef !== null;
  return {
    terminalProps: canCiteToSideChat
      ? { onAddTerminalContextToSideChat: citeTerminalSelectionToSideChat, hasOpenSideChat }
      : {},
    fileProps: {
      onCiteExcerpt: citeFileExcerptToChat,
      ...(canCiteToSideChat
        ? { onCiteExcerptToSideChat: citeFileExcerptToSideChat, hasOpenSideChat }
        : {}),
    },
  };
}
