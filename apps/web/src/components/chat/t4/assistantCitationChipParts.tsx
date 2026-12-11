import { ImageIcon, QuoteIcon } from "lucide-react";

import type { AssistantCitationSourceAnchor } from "../../../lib/assistantTextSelection";

/** Where the cited text ends, or the cited image's box. */
export function citationAnchorEndRect(anchor: AssistantCitationSourceAnchor): DOMRect {
  if (anchor.kind === "image") return anchor.element.getBoundingClientRect();
  const rects = anchor.range.getClientRects();
  return rects.item(rects.length - 1) ?? anchor.range.getBoundingClientRect();
}

/** The composer chip's numbered badge, then an image or quote glyph. */
export function CitationChipLeading(props: { index: number | undefined; image: boolean }) {
  if (props.index === undefined) {
    return props.image ? <ImageIcon aria-hidden="true" /> : <QuoteIcon aria-hidden="true" />;
  }
  return (
    <>
      <span
        data-citation-chip-index={props.index}
        aria-hidden="true"
        className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-primary px-1 text-2xs font-semibold leading-none text-primary-foreground tabular-nums"
      >
        {props.index}
      </span>
      {props.image ? <ImageIcon aria-hidden="true" /> : null}
    </>
  );
}

export function CitationImagePreview(props: { name: string }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 align-middle">
      <ImageIcon aria-hidden="true" className="size-3.5 shrink-0 text-foreground/75" />
      <span className="truncate font-medium text-foreground">{props.name}</span>
    </span>
  );
}
