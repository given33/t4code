import { useGT } from "gt-react";
import { Maximize2Icon } from "lucide-react";
import { useState, type ComponentProps, type CSSProperties, type ReactNode } from "react";

import { Button } from "../../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../../ui/dialog";
import { ScrollArea } from "../../ui/scroll-area";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { analyzeMarkdownTable, type MarkdownTableAnalysis } from "../markdownTableLayout";

/** Lock 26: CJK-aware column widths, a sticky first column on wide tables, and a wide expand view. */
export function smartMarkdownTable(children: ReactNode, style: CSSProperties | undefined) {
  const analysis = analyzeMarkdownTable(children);
  const tableProps = {
    style:
      analysis.tableMinWidthPx !== undefined
        ? { ...style, minWidth: `${analysis.tableMinWidthPx}px` }
        : style,
    "data-smart-layout": analysis.columns.length > 0 ? "true" : undefined,
    "data-sticky-first-col": analysis.stickyFirstColumn ? "true" : undefined,
  };
  const colgroup =
    analysis.columns.length > 0 ? (
      <colgroup>
        {analysis.columns.map((column) => (
          <col key={column.key} style={{ width: `${column.widthPercent}%` }} />
        ))}
      </colgroup>
    ) : null;
  return { analysis, tableProps, colgroup };
}

/** Wide tables are drawn offscreen at a standalone width, so the PNG skips lane cramping and sticky overlays. */
export async function renderSmartTablePng(
  table: HTMLTableElement,
  analysis: MarkdownTableAnalysis,
): Promise<Blob> {
  const { renderTablePng } = await import("../tablePng");
  const container = table.closest<HTMLElement>(".chat-markdown-table-container");
  if (!container || (analysis.pngExportWidthPx === undefined && !analysis.stickyFirstColumn)) {
    return renderTablePng(table);
  }
  const host = container.ownerDocument.createElement("div");
  host.setAttribute("data-table-export", "true");
  host.setAttribute("aria-hidden", "true");
  const width =
    analysis.pngExportWidthPx ?? Math.max(Math.ceil(table.getBoundingClientRect().width), 640);
  host.style.cssText = `position: fixed; top: 0; left: -12000px; width: ${width}px; max-width: none; pointer-events: none; z-index: -1`;
  const clone = table.cloneNode(true) as HTMLTableElement;
  clone.style.width = "100%";
  clone.style.minWidth = `${width}px`;
  host.append(clone);
  container.append(host);
  try {
    return await renderTablePng(clone);
  } finally {
    host.remove();
  }
}

export function SmartTableExpand(props: {
  readonly smart: ReturnType<typeof smartMarkdownTable>;
  readonly tableProps: ComponentProps<"table">;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const { analysis, tableProps, colgroup } = props.smart;
  if (!analysis.canExpand) return null;
  const expandLabel = gt`Expand table`;
  return (
    <>
      <SharedTooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            aria-label={expandLabel}
            onClick={() => setExpanded(true)}
          />
        }
        label={expandLabel}
      >
        <Maximize2Icon className="size-3" />
      </SharedTooltipTrigger>
      <Dialog open={expanded} onOpenChange={setExpanded}>
        <DialogPopup className="max-h-[88dvh] max-w-[min(94vw,80rem)]">
          <DialogHeader>
            <div className="flex min-w-0 items-baseline gap-2.5 pr-8">
              <DialogTitle>{gt`Table`}</DialogTitle>
              {analysis.model.rows.length > 0 && analysis.model.columnCount > 0 ? (
                <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
                  {analysis.model.rows.length} × {analysis.model.columnCount}
                </span>
              ) : null}
            </div>
          </DialogHeader>
          <DialogPanel>
            <div className="chat-markdown">
              <ScrollArea
                radius="none"
                chainVerticalScroll
                scrollFade
                className="w-full max-w-full"
              >
                <table
                  {...props.tableProps}
                  {...tableProps}
                  data-sticky-first-col={undefined}
                  data-expanded-table="true"
                >
                  {colgroup}
                  {props.children}
                </table>
              </ScrollArea>
            </div>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </>
  );
}
