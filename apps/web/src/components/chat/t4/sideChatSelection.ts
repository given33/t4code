import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";

import { randomUUID } from "~/lib/utils";
import type { TerminalContextSelection } from "~/lib/terminalContext";
import type { ReviewCommentContext } from "~/reviewCommentContext";
import { useComposerDraftStore } from "../../../composerDraftStore";
import { focusSideChatComposerAtEnd } from "../../../lib/sideChatPane";

/** File, diff and terminal selections start a side chat with a quote chip. */
export type SideChatSelection =
  | { readonly reviewComment: ReviewCommentContext }
  | { readonly terminalContext: TerminalContextSelection };

export function seedSideChatSelection(
  targetRef: ScopedThreadRef,
  targetThreadId: ThreadId,
  selection: SideChatSelection | undefined,
): void {
  if (!selection) return;
  const drafts = useComposerDraftStore.getState();
  if ("reviewComment" in selection) {
    drafts.addReviewComment(targetRef, selection.reviewComment);
    return;
  }
  drafts.addTerminalContexts(targetRef, [
    {
      id: randomUUID(),
      threadId: targetThreadId,
      createdAt: new Date().toISOString(),
      ...selection.terminalContext,
    },
  ]);
}

export function focusSeededSideChat(
  targetRef: ScopedThreadRef,
  selection: SideChatSelection | undefined,
): void {
  if (selection) focusSideChatComposerAtEnd(targetRef);
}
