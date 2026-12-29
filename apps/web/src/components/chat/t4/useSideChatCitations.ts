import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { sideThreadKindOf } from "@t3tools/client-runtime/side-thread";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { use, useEffect } from "react";

import { formatAssistantCitationForComposer } from "../../../composer-logic";
import type { ComposerHandleRef } from "../../../composerHandleContext";
import { type ComposerThreadTarget, useComposerDraftStore } from "../../../composerDraftStore";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { focusSideChatComposerAtEnd, registerSideChatComposer } from "../../../lib/sideChatPane";
import type { TerminalContextSelection } from "../../../lib/terminalContext";
import type { ReviewCommentContext } from "../../../reviewCommentContext";
import { type RightPanelSurface, useRightPanelStore } from "../../../rightPanelStore";
import { readThreadShell, useQuietThreadShell } from "../../../state/entities";
import type { useSideChat } from "../useSideChat";
import {
  seedSideChatSelection,
  type SideChatDestination,
  type SideChatSelection,
} from "./sideChatSelection";
import { SideChatQuoteContext } from "./sideChatQuoteContext";

function belongsToHost(
  candidate: ReturnType<typeof readThreadShell>,
  host: ScopedThreadRef | null,
) {
  return (
    host !== null &&
    candidate != null &&
    sideThreadKindOf(candidate) === "side-chat" &&
    candidate.lineage.parentThreadId === host.threadId &&
    candidate.archivedAt === null &&
    candidate.deletedAt === null
  );
}

export function useSideChatCitations(input: {
  readonly environmentId: EnvironmentId;
  readonly activeThreadRef: ScopedThreadRef | null;
  readonly composerRef: ComposerHandleRef;
  readonly composerDraftTarget: ComposerThreadTarget;
  readonly embeddedInSidePane: boolean;
  readonly sideChatParentId: ThreadId | null;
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
  const parent = use(SideChatQuoteContext);
  const canStart = sideChat.available && input.sideChatDisabledReason === null;
  const activeTab =
    input.rightPanelOpen && input.activeSurface?.kind === "thread"
      ? scopeThreadRef(environmentId, input.activeSurface.threadId)
      : null;
  const activeShell = useQuietThreadShell(activeTab);
  const current = belongsToHost(activeShell, activeThreadRef) ? activeTab : null;
  // A file or diff occupies the active tab. Only reuse a background chat if it is unambiguous.
  const panelTarget = (() => {
    if (activeTab || !input.rightPanelOpen || !canStart) return current;
    let only: ScopedThreadRef | null = null;
    for (const surface of input.surfaces) {
      if (surface.kind !== "thread") continue;
      const ref = scopeThreadRef(environmentId, surface.threadId);
      if (!belongsToHost(readThreadShell(ref), activeThreadRef)) continue;
      if (only) return null;
      only = ref;
    }
    return only;
  })();
  const start = useStableCallback(
    (citation: AssistantCitation) =>
      canStart && sideChat.openDraft(formatAssistantCitationForComposer(citation)),
  );
  // Only the host can fork. The source citation keeps its own thread and message ids.
  const sibling =
    embeddedInSidePane &&
    parent &&
    parent.host.environmentId === environmentId &&
    parent.host.threadId === input.sideChatParentId
      ? parent.start
      : undefined;
  const append = useStableCallback((citation: AssistantCitation) => {
    if (!canStart || !current || !belongsToHost(readThreadShell(current), activeThreadRef))
      return false;
    const drafts = useComposerDraftStore.getState();
    const prompt = drafts.getComposerDraft(current)?.prompt ?? "";
    drafts.setPrompt(
      current,
      prompt +
        (prompt && !prompt.endsWith("\n") ? "\n" : "") +
        formatAssistantCitationForComposer(citation),
    );
    focusSideChatComposerAtEnd(current);
    return true;
  });
  const citePanelSelection = (selection: SideChatSelection, destination: SideChatDestination) => {
    if (!canStart) return false;
    if (destination === "new") return sideChat.openWithSelection(selection);
    if (
      !panelTarget ||
      !activeThreadRef ||
      !belongsToHost(readThreadShell(panelTarget), activeThreadRef)
    )
      return false;
    seedSideChatSelection(panelTarget, panelTarget.threadId, selection);
    useRightPanelStore.getState().openThread(activeThreadRef, panelTarget.threadId);
    focusSideChatComposerAtEnd(panelTarget);
    return true;
  };
  const citeFileExcerptToChat = useStableCallback((excerpt: ReviewCommentContext) => {
    useComposerDraftStore.getState().addReviewComment(input.composerDraftTarget, excerpt);
    composerRef.current?.focusAtEnd();
    return true;
  });
  const citeFileExcerptToSideChat = useStableCallback(
    (reviewComment: ReviewCommentContext, destination: SideChatDestination) =>
      citePanelSelection({ reviewComment }, destination),
  );
  const citeTerminalSelectionToSideChat = useStableCallback(
    (terminalContext: TerminalContextSelection, destination: SideChatDestination) =>
      citePanelSelection({ terminalContext }, destination),
  );
  const hasOpenSideChat = panelTarget !== null;
  return {
    host:
      canStart && activeThreadRef
        ? { host: activeThreadRef, start, append: current ? append : undefined }
        : null,
    ask: canStart ? start : sibling,
    terminalProps: canStart
      ? { onAddTerminalContextToSideChat: citeTerminalSelectionToSideChat, hasOpenSideChat }
      : {},
    fileProps: {
      onCiteExcerpt: citeFileExcerptToChat,
      ...(canStart ? { onCiteExcerptToSideChat: citeFileExcerptToSideChat, hasOpenSideChat } : {}),
    },
  };
}
