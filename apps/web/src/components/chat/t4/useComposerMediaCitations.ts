import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { useGT } from "gt-react";

import type { ComposerHandleRef } from "../../../composerHandleContext";
import { type ComposerThreadTarget, useComposerDraftStore } from "../../../composerDraftStore";
import { useStableCallback } from "../../../hooks/useStableCallback";
import type { AssistantCitationSourceAnchor } from "../../../lib/assistantTextSelection";
import { toastManager } from "../../ui/toast";
import {
  draftAssistantCitationsSignature,
  parseDraftAssistantCitationsSignature,
} from "../draftAssistantCitations";

export function useComposerMediaCitations(
  composerRef: ComposerHandleRef,
  composerDraftTarget: ComposerThreadTarget,
) {
  const gt = useGT();
  const draftCitationsSignature = useComposerDraftStore((store) =>
    draftAssistantCitationsSignature(store.getComposerDraft(composerDraftTarget)?.prompt ?? ""),
  );
  const warnComposerNotReady = (description: string) =>
    toastManager.add({ type: "warning", title: gt`The composer is not ready`, description });

  const citeAssistantImage = useStableCallback(
    async (input: {
      readonly file: File;
      readonly citation: AssistantCitation;
      readonly sourceAnchor: AssistantCitationSourceAnchor;
    }) => {
      const inserted = (await composerRef.current?.citeAssistantImage(input)) ?? false;
      if (!inserted) {
        warnComposerNotReady(
          gt`Try citing the image after the connection or pending input is resolved.`,
        );
      }
      return inserted;
    },
  );
  const openDraftCitationComment = useStableCallback(
    (ordinal: number, sourceAnchor: AssistantCitationSourceAnchor) =>
      composerRef.current?.openCitationCommentByIndex(ordinal, sourceAnchor) ?? false,
  );
  const quoteImage = useStableCallback(async (file: File) => {
    const accepted = (await composerRef.current?.quoteImage(file)) ?? false;
    if (!accepted) {
      warnComposerNotReady(
        gt`Try quoting the image after the connection or pending input is resolved.`,
      );
    }
    return accepted;
  });

  return {
    draftCitations: parseDraftAssistantCitationsSignature(draftCitationsSignature),
    citeAssistantImage,
    openDraftCitationComment,
    quoteImage,
  };
}
