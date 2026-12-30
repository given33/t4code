import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useState } from "react";

import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import type { ReviewCommentContext } from "~/reviewCommentContext";
import type { T4DiffCiteProps } from "../diffs/T4DiffSelectionQuote";
import {
  type FileSelectionEditorHandle,
  T4FileSelectionToolbar,
} from "./t4/T4FileSelectionToolbar";

// Must render as a direct child of the preview viewport; the parent element is the selection scope.
export function T4FileSelectionQuote({
  composerDraftTarget,
  filePath,
  fileContents,
  editorRef,
  onCiteExcerpt,
  onCiteExcerptToSideChat,
  hasOpenSideChat = false,
}: T4DiffCiteProps & {
  composerDraftTarget: ScopedThreadRef | DraftId;
  filePath: string;
  fileContents: string | null;
  editorRef: { readonly current: FileSelectionEditorHandle | null };
}) {
  const [viewport, setViewport] = useState<HTMLElement | null>(null);
  const cite = (excerpt: ReviewCommentContext) => {
    if (onCiteExcerpt) return onCiteExcerpt(excerpt);
    useComposerDraftStore.getState().addReviewComment(composerDraftTarget, excerpt);
    return true;
  };
  return (
    <>
      <span hidden ref={(node) => setViewport(node?.parentElement ?? null)} />
      <T4FileSelectionToolbar
        viewport={viewport}
        filePath={filePath}
        fileContents={fileContents}
        editorRef={editorRef}
        onCite={cite}
        {...(onCiteExcerptToSideChat
          ? { onCiteToSideChat: onCiteExcerptToSideChat, hasOpenSideChat }
          : {})}
      />
    </>
  );
}
