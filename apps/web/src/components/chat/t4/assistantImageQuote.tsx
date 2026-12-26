import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { createAssistantImageCitation } from "@t3tools/shared/assistantCitations";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useGT, useMessages } from "gt-react";
import { QuoteIcon } from "lucide-react";
import { use, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";

import { assistantCitationImageIndex } from "../../../lib/assistantTextSelection";
import {
  useMediaActions,
  type MediaActionSource,
  type QuoteMediaHandler,
} from "../../media/MediaActions";
import { stackedThreadToast, toastManager } from "../../ui/toast";
import { AssistantCitationImageContext } from "./assistantCitationImage";

function AssistantImageQuickCiteButton(props: {
  readonly actionsSource: MediaActionSource;
  readonly onQuote: QuoteMediaHandler;
}) {
  const gt = useGT();
  const m = useMessages();
  const { readImageFile, canReadMedia } = useMediaActions(props.actionsSource);
  const [busy, setBusy] = useState(false);
  const unavailable =
    !canReadMedia || (props.actionsSource.src === null && props.actionsSource.asset === undefined);

  const handleClick = async (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (busy || unavailable) return;
    setBusy(true);
    const result = await settlePromise(async () => {
      const file = await readImageFile();
      return await props.onQuote(file);
    });
    setBusy(false);
    if (AsyncResult.isFailure(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: m(msg("Could not quote image")),
          description: thrownErrorMessage(error, m) ?? m(msg("The media action failed.")),
        }),
      );
    }
  };

  return (
    <button
      type="button"
      data-assistant-image-cite-button="true"
      data-thread-find-ignore
      disabled={busy || unavailable}
      aria-label={gt({
        context: "verb, context menu item that quotes an image in the composer",
      })`Quote image`}
      className="surface-glass pointer-events-auto absolute right-2 bottom-2 z-10 inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border border-border/60 px-2 text-xs font-medium text-foreground opacity-0 shadow-sm transition-opacity duration-120 group-hover/assistant-image:opacity-100 group-focus-within/assistant-image:opacity-100 hover:bg-accent focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 before:rounded-full"
      onPointerDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onClick={(event) => void handleClick(event)}
    >
      <QuoteIcon aria-hidden="true" className="size-3 text-muted-foreground" />
      <span>{gt({ context: "verb, button that quotes the selected text" })`Cite`}</span>
    </button>
  );
}

/** Lock 36: an image in an assistant message can be quoted into the composer as a citation. */
export function useAssistantImageQuote(input: {
  readonly actionsSource: MediaActionSource;
  readonly alt: string;
  readonly originalUrl?: string | undefined;
}) {
  const context = use(AssistantCitationImageContext);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const reference = input.actionsSource.reference;
  const stableImageRef =
    reference?.kind === "file"
      ? (reference.relativePath ?? reference.path)
      : reference?.kind === "url"
        ? reference.url
        : input.originalUrl;
  const onCiteImage = context?.onCiteImage;
  const canCite = Boolean(context && onCiteImage && input.actionsSource.kind === "image");
  const quote: QuoteMediaHandler = async (file: File) => {
    if (!context || !onCiteImage) return false;
    const imageElement = imageRef.current;
    const source = imageElement?.closest<HTMLElement>("[data-assistant-citation-source]");
    const viewport = source?.closest<HTMLElement>("[data-assistant-citation-viewport]");
    if (!imageElement || !source || !viewport) return false;
    const citation = createAssistantImageCitation({
      environmentId: context.environmentId,
      threadId: context.threadId,
      messageId: context.messageId,
      name: input.alt.trim() || file.name.trim() || input.actionsSource.name.trim() || "Image",
      index: assistantCitationImageIndex(source, imageElement),
      ref: stableImageRef,
    });
    return await onCiteImage({
      file,
      citation,
      sourceAnchor: { kind: "image", source, element: imageElement, viewport },
    });
  };
  const actionsSource: MediaActionSource = canCite
    ? { ...input.actionsSource, onQuoteImage: quote }
    : input.actionsSource;
  return {
    setImageElement: (image: HTMLImageElement | null) => {
      imageRef.current = image;
    },
    actionsSource,
    imageAttrs: {
      "data-assistant-citation-image": context ? "true" : undefined,
      "data-assistant-citation-image-ref": context ? stableImageRef : undefined,
    },
    wrap: (image: ReactNode, standalone: boolean | undefined) =>
      standalone && canCite ? (
        <span className="group/assistant-image relative inline-block max-w-full align-top">
          {image}
          <AssistantImageQuickCiteButton actionsSource={actionsSource} onQuote={quote} />
        </span>
      ) : (
        image
      ),
  };
}
