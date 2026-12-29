import { useGT } from "gt-react";
import { MessageSquarePlusIcon, MessagesSquareIcon, QuoteIcon } from "lucide-react";
import { useLayoutEffect, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";

import type { SideChatDestination } from "./chat/t4/sideChatSelection";
import { Button } from "./ui/button";

export type SelectionActionPoint = {
  x: number;
  y: number;
  /** Keep the floating action vertically clear of the click point (e.g. double/triple-click). */
  avoidPointer?: boolean;
  /** Optional y ceiling for the toolbar's bottom edge when placing below would overflow the viewport. */
  flipAboveY?: number;
};

const POINTER_VERTICAL_CLEARANCE_PX = 8;

export function resolveSelectionActionPosition(options: {
  bounds: { left: number; top: number; width: number; height: number };
  selectionRect: { top?: number; right: number; bottom: number } | null;
  pointer: SelectionActionPoint | null;
  viewport: { width: number; height: number };
}): SelectionActionPoint {
  const { bounds, selectionRect, pointer, viewport } = options;
  const avoidPointer = pointer?.avoidPointer === true;
  const preferred =
    pointer === null
      ? {
          x: selectionRect?.right ?? bounds.left + bounds.width - 140,
          y: selectionRect ? selectionRect.bottom + 4 : bounds.top + 12,
        }
      : avoidPointer
        ? {
            x: pointer.x,
            y: Math.max(
              selectionRect ? selectionRect.bottom + 4 : pointer.y + POINTER_VERTICAL_CLEARANCE_PX,
              pointer.y + POINTER_VERTICAL_CLEARANCE_PX,
            ),
          }
        : pointer;
  let flipAboveY: number | undefined;
  if (pointer === null || avoidPointer) {
    const candidates: number[] = [];
    if (selectionRect?.top !== undefined) candidates.push(selectionRect.top - 4);
    if (avoidPointer) candidates.push(pointer.y - POINTER_VERTICAL_CLEARANCE_PX);
    if (candidates.length > 0) {
      flipAboveY = Math.max(8, Math.min(...candidates));
    }
  }
  return {
    x: Math.max(
      8,
      Math.min(Math.max(bounds.left, preferred.x), bounds.left + bounds.width, viewport.width - 8),
    ),
    y: Math.max(
      8,
      Math.min(Math.max(bounds.top, preferred.y), bounds.top + bounds.height, viewport.height - 8),
    ),
    ...(flipAboveY !== undefined ? { flipAboveY } : {}),
  };
}

function clampSelectionActionPosition(
  position: SelectionActionPoint,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 8,
): { left: number; top: number } {
  const left = Math.max(margin, Math.min(position.x, viewport.width - size.width - margin));
  const maxTop = viewport.height - size.height - margin;
  const targetTop =
    position.flipAboveY !== undefined && position.y > maxTop
      ? position.flipAboveY - size.height
      : position.y;
  const top = Math.max(margin, Math.min(targetTop, maxTop));
  return { left, top };
}

export function SideChatSelectionButtons({
  onAppend,
  onNew,
  disabled,
  capsule = false,
}: {
  onAppend: (() => void) | undefined;
  onNew: () => void;
  disabled?: boolean;
  capsule?: boolean;
}) {
  const gt = useGT();
  const appendLabel = gt`Add to side chat`;
  const newLabel = gt`Ask in side chat`;
  const size = capsule ? "xs-pill" : "sm";
  return (
    <>
      {onAppend && (
        <Button
          type="button"
          variant="ghost"
          size={size}
          disabled={disabled}
          aria-label={capsule ? gt`Add selection to open side chat` : undefined}
          onClick={onAppend}
        >
          <MessagesSquareIcon aria-hidden="true" />
          {appendLabel}
        </Button>
      )}
      <Button
        type="button"
        variant="ghost"
        size={size}
        disabled={disabled}
        aria-label={capsule ? gt`Ask about selection in a new side chat` : undefined}
        onClick={onNew}
      >
        <MessageSquarePlusIcon aria-hidden="true" />
        {newLabel}
      </Button>
    </>
  );
}

export interface SelectionActionCapsuleProps {
  readonly position: SelectionActionPoint;
  readonly tooLong?: boolean;
  readonly sideChatBusy?: boolean;
  readonly hasOpenSideChat?: boolean;
  readonly showSideChat?: boolean;
  readonly dataAttr:
    | "data-file-selection-toolbar"
    | "data-diff-selection-toolbar"
    | "data-terminal-selection-toolbar";
  readonly toolbarRef?: RefObject<HTMLDivElement | HTMLButtonElement | null>;
  readonly primaryButtonRef?: RefObject<HTMLButtonElement | null>;
  readonly onCite: () => void;
  readonly onCiteToSideChat?: (destination: SideChatDestination) => void;
  readonly onDismiss: () => void;
}

export function SelectionActionCapsule({
  position,
  tooLong = false,
  sideChatBusy = false,
  hasOpenSideChat = false,
  showSideChat = false,
  dataAttr,
  toolbarRef: externalToolbarRef,
  primaryButtonRef,
  onCite,
  onCiteToSideChat,
  onDismiss,
}: SelectionActionCapsuleProps) {
  const internalToolbarRef = useRef<HTMLDivElement | HTMLButtonElement | null>(null);
  const toolbarRef = externalToolbarRef ?? internalToolbarRef;
  const gt = useGT();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the toolbar DOM node and clamps its position inside the window before paint
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar) return;
    const rect = toolbar.getBoundingClientRect();
    const clamped = clampSelectionActionPosition(position, rect, {
      width: window.innerWidth,
      height: window.innerHeight,
    });
    toolbar.style.left = `${clamped.left}px`;
    toolbar.style.top = `${clamped.top}px`;
  }, [position, toolbarRef]);

  const dataProps = { [dataAttr]: "true" };

  if (showSideChat && onCiteToSideChat && !tooLong) {
    return createPortal(
      <div
        ref={(node) => {
          toolbarRef.current = node;
        }}
        role="toolbar"
        aria-label={gt`Selection actions`}
        {...dataProps}
        className="surface-glass fixed z-50 inline-flex w-max max-w-[calc(100vw-1rem)] items-center rounded-full border border-border/60 p-0.5 whitespace-nowrap text-foreground shadow-sm before:rounded-full"
        style={{ left: position.x, top: position.y }}
        onPointerDown={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            onDismiss();
          }
        }}
      >
        <button
          ref={primaryButtonRef}
          type="button"
          aria-label={gt`Cite selection in composer`}
          className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-xs font-medium whitespace-nowrap text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          onClick={onCite}
        >
          <QuoteIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          <span>{gt({ context: "verb, button that quotes the selected text" })`Cite`}</span>
        </button>
        <span aria-hidden="true" className="mx-0.5 h-3.5 w-px shrink-0 bg-border/70" />
        <SideChatSelectionButtons
          capsule
          disabled={sideChatBusy}
          onAppend={hasOpenSideChat ? () => onCiteToSideChat("append") : undefined}
          onNew={() => onCiteToSideChat("new")}
        />
      </div>,
      document.body,
    );
  }

  return createPortal(
    <Button
      ref={(node) => {
        toolbarRef.current = node;
      }}
      type="button"
      size="xs"
      variant="glass"
      disabled={tooLong}
      aria-label={tooLong ? gt`Selection is too long to cite` : gt`Cite selection in composer`}
      {...dataProps}
      className="fixed z-50 w-max max-w-[calc(100vw-1rem)] whitespace-nowrap"
      style={{ left: position.x, top: position.y }}
      onPointerDown={(event) => event.preventDefault()}
      onClick={onCite}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          onDismiss();
        }
      }}
    >
      <QuoteIcon aria-hidden="true" className="size-3.5" />
      {tooLong
        ? gt`Shorten selection`
        : gt({ context: "verb, button that quotes the selected text" })`Cite`}
    </Button>,
    document.body,
  );
}
