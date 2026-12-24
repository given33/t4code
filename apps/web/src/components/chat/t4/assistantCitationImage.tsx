import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import type { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { createContext, useEffect, useState, type ReactNode, type RefObject } from "react";
import {
  resolveAssistantCitationImageElement,
  resolveAssistantCitationRange,
  type AssistantCitationSourceAnchor,
} from "~/lib/assistantTextSelection";
import { observeResize } from "~/lib/observeResize";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import {
  computeDraftCitationBadgePositions,
  type DraftAssistantCitation,
  type DraftCitationBadgeAnchorInput,
  type DraftCitationBadgeLayout,
} from "../draftAssistantCitations";

const DRAFT_HIGHLIGHT_NAME = "t3-assistant-citation-draft";

export interface AssistantCitationImageHandlerInput {
  readonly file: File;
  readonly citation: AssistantCitation;
  readonly sourceAnchor: AssistantCitationSourceAnchor;
}

export type AssistantCitationImageHandler = (
  input: AssistantCitationImageHandlerInput,
) => boolean | Promise<boolean>;

export interface AssistantCitationImageSourceContextValue {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly onCiteImage?: AssistantCitationImageHandler | undefined;
}

export const AssistantCitationImageContext =
  createContext<AssistantCitationImageSourceContextValue | null>(null);

type ImageSourceAnchor = Extract<AssistantCitationSourceAnchor, { kind: "image" }>;

export function observeImageCitationCommentSource({
  anchor,
  citation,
  onUnavailable,
}: {
  anchor: ImageSourceAnchor;
  citation: AssistantCitation;
  onUnavailable: () => void;
}): () => void {
  const { source, viewport } = anchor;
  let currentElement: HTMLElement | null = anchor.element;
  let stopped = false;
  const clearElement = () => {
    if (currentElement) {
      delete currentElement.dataset.citationImageCommenting;
      currentElement = null;
    }
  };
  const dispose = () => {
    if (stopped) return;
    stopped = true;
    observer.disconnect();
    clearElement();
  };
  const unavailable = () => {
    if (stopped) return;
    dispose();
    onUnavailable();
  };
  const validate = (): boolean => {
    if (!source.isConnected || !viewport.contains(source)) {
      unavailable();
      return false;
    }
    if (!currentElement || !currentElement.isConnected || !source.contains(currentElement)) {
      clearElement();
      const repaired = resolveAssistantCitationImageElement(source, citation);
      if (!repaired) {
        unavailable();
        return false;
      }
      currentElement = repaired;
      anchor.element = repaired;
    }
    currentElement.dataset.citationImageCommenting = "true";
    return true;
  };
  const observer = new MutationObserver(() => {
    if (!stopped) validate();
  });
  if (!validate()) return dispose;
  observer.observe(viewport, { childList: true, subtree: true });
  return dispose;
}

function badgeLayoutsEqual(
  left: ReadonlyArray<DraftCitationBadgeLayout>,
  right: ReadonlyArray<DraftCitationBadgeLayout>,
): boolean {
  if (left.length !== right.length) return false;
  return left.every(
    (item, index) =>
      item.index === right[index]?.index &&
      item.x === right[index]?.x &&
      item.y === right[index]?.y &&
      item.citation.comment === right[index]?.citation.comment,
  );
}

export function DraftCitationBadgeLayer({
  sourceRef,
  citations,
  onOpenComment,
}: {
  sourceRef: RefObject<HTMLDivElement | null>;
  citations: ReadonlyArray<DraftAssistantCitation>;
  onOpenComment?:
    | ((ordinal: number, sourceAnchor: AssistantCitationSourceAnchor) => boolean)
    | undefined;
}) {
  const gt = useGT();
  const [badges, setBadges] = useState<ReadonlyArray<DraftCitationBadgeLayout>>([]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs CSS Custom Highlight ranges and overlay badge coordinates with the cited message DOM
  useEffect(() => {
    const source = sourceRef.current;
    if (!source || citations.length === 0) return;

    const registry = typeof CSS !== "undefined" ? CSS.highlights : undefined;
    const ownedRanges: Range[] = [];
    const ownedImages: HTMLElement[] = [];
    let frame: number | null = null;
    let stopped = false;

    const clearHighlights = () => {
      if (ownedRanges.length > 0) {
        const highlight = registry?.get(DRAFT_HIGHLIGHT_NAME);
        if (highlight) {
          for (const range of ownedRanges) highlight.delete(range);
          if (highlight.size === 0) registry?.delete(DRAFT_HIGHLIGHT_NAME);
        }
        ownedRanges.length = 0;
      }
      if (ownedImages.length > 0) {
        for (const image of ownedImages) {
          delete image.dataset.citationImageCited;
        }
        ownedImages.length = 0;
      }
    };

    const sync = () => {
      frame = null;
      if (stopped || !source.isConnected) {
        clearHighlights();
        return;
      }
      clearHighlights();

      const containerRect = source.getBoundingClientRect();
      if (containerRect.width <= 0) {
        setBadges((current) => (current.length === 0 ? current : []));
        return;
      }

      const anchors: DraftCitationBadgeAnchorInput[] = [];
      let highlight = registry?.get(DRAFT_HIGHLIGHT_NAME) ?? null;
      for (const entry of citations) {
        if (entry.citation.image) {
          const imageElement = resolveAssistantCitationImageElement(source, entry.citation);
          if (!imageElement) continue;
          imageElement.dataset.citationImageCited = "true";
          ownedImages.push(imageElement);
          anchors.push({
            index: entry.index,
            citation: entry.citation,
            rects: [imageElement.getBoundingClientRect()],
          });
          continue;
        }
        const range = resolveAssistantCitationRange(source, entry.citation);
        if (!range) continue;
        if (typeof Highlight !== "undefined" && registry) {
          if (!highlight) {
            highlight = new Highlight();
            registry.set(DRAFT_HIGHLIGHT_NAME, highlight);
          }
          highlight.add(range);
          ownedRanges.push(range);
        }
        const rects = Array.from(range.getClientRects());
        const fallbackRect = range.getBoundingClientRect();
        anchors.push({
          index: entry.index,
          citation: entry.citation,
          rects: rects.length > 0 ? rects : [fallbackRect],
        });
      }

      const nextBadges = computeDraftCitationBadgePositions({ containerRect, anchors });
      setBadges((current) => (badgeLayoutsEqual(current, nextBadges) ? current : nextBadges));
    };

    const schedule = () => {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(sync);
    };

    const observer = new MutationObserver(schedule);
    observer.observe(source, { childList: true, subtree: true, characterData: true });
    source.addEventListener("load", schedule, true);
    const stopObservingResize = observeResize([source], schedule);
    sync();

    return () => {
      stopped = true;
      if (frame !== null) cancelAnimationFrame(frame);
      observer.disconnect();
      source.removeEventListener("load", schedule, true);
      stopObservingResize();
      clearHighlights();
    };
  }, [citations, sourceRef]);

  if (badges.length === 0) return null;

  const openBadgeComment = (badge: DraftCitationBadgeLayout) => {
    const source = sourceRef.current;
    if (!source || !onOpenComment) return;
    const viewport = source.closest<HTMLElement>("[data-assistant-citation-viewport]");
    if (!viewport) return;
    if (badge.citation.image) {
      const element = resolveAssistantCitationImageElement(source, badge.citation);
      if (!element) return;
      onOpenComment(badge.index - 1, { kind: "image", source, element, viewport });
      return;
    }
    const range = resolveAssistantCitationRange(source, badge.citation);
    if (!range) return;
    onOpenComment(badge.index - 1, { source, range, viewport });
  };

  return (
    <div
      data-assistant-citation-badges="true"
      data-thread-find-ignore
      className="pointer-events-none absolute inset-0"
    >
      {badges.map((badge) => {
        const label = badge.citation.comment
          ? gt`Edit citation ${{ index: badge.index }} comment: ${{ comment: badge.citation.comment }}`
          : gt`Edit citation ${{ index: badge.index }} comment`;
        return (
          <Tooltip key={badge.index}>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  data-assistant-citation-badge={badge.index}
                  aria-label={label}
                  style={{ left: `${badge.x}px`, top: `${badge.y}px` }}
                  className="pointer-events-auto absolute z-10 inline-flex h-5 min-w-5 -translate-x-full cursor-pointer items-center justify-center rounded-full rounded-bl-xs bg-primary px-1.5 text-2xs font-semibold leading-none text-primary-foreground tabular-nums shadow-xs ring-2 ring-background transition-transform hover:scale-105 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none"
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => openBadgeComment(badge)}
                />
              }
            >
              {badge.index}
            </TooltipTrigger>
            <TooltipPopup side="top">{label}</TooltipPopup>
          </Tooltip>
        );
      })}
    </div>
  );
}

/** Lock 36: image citations read this context; drafted citations get numbered badges. */
export function AssistantCitationSourceFrame(props: {
  imageContext: AssistantCitationImageSourceContextValue | null;
  sourceRef: RefObject<HTMLDivElement | null>;
  draftCitations: ReadonlyArray<DraftAssistantCitation>;
  onOpenDraftCitationComment?:
    | ((ordinal: number, sourceAnchor: AssistantCitationSourceAnchor) => boolean)
    | undefined;
  children: ReactNode;
}) {
  return (
    <AssistantCitationImageContext value={props.imageContext}>
      <div className="relative">
        {props.children}
        {props.draftCitations.length > 0 ? (
          <DraftCitationBadgeLayer
            sourceRef={props.sourceRef}
            citations={props.draftCitations}
            onOpenComment={props.onOpenDraftCitationComment}
          />
        ) : null}
      </div>
    </AssistantCitationImageContext>
  );
}
