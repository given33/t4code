import type {
  OrchestrationV2GetTurnItemInput,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { turnItemDetailRevision } from "@t3tools/client-runtime/work-log/item-detail";

import {
  formatItemFullDetail,
  type ThreadFeedActivity,
} from "@t3tools/client-runtime/work-log/thread-feed";

const COPY_DETAIL_FETCH_TIMEOUT_MS = 3_000;

export type WorkRowTurnItemFetcher = (
  request: OrchestrationV2GetTurnItemInput,
  signal: AbortSignal,
) => Promise<OrchestrationV2TurnItem | null>;

export interface WorkRowCopyRequest {
  readonly row: ThreadFeedActivity;
  readonly fetchedItem: OrchestrationV2TurnItem | null;
  readonly isRead: boolean;
  readonly fetchTurnItem: WorkRowTurnItemFetcher;
}

export interface WorkRowCopyCoordinator {
  copy(
    input: WorkRowCopyRequest & {
      readonly onCopy: (rowId: string, value: string) => void;
      readonly timeoutMs?: number;
    },
  ): Promise<void>;
  cancel(): void;
}

export interface WorkRowCopyCoordinatorOptions {
  readonly onCopyStart?: () => void;
}

function formatFetchedWorkRowCopyText(
  row: ThreadFeedActivity,
  item: OrchestrationV2TurnItem,
  isRead: boolean,
): string {
  if (item.type === "proposed_plan") {
    return `${item.markdown.trimEnd()}\n`;
  }
  const fullDetail =
    item.type === "dynamic_tool" && isRead
      ? null
      : item.type === "notification"
        ? item.detail?.trim() || null
        : formatItemFullDetail(row.projectedItem, item);
  if (!fullDetail) return row.getCopyText();
  const detail = item.type === "notification" ? null : row.workEntry.detail;
  return [row.workEntry.label, detail, fullDetail]
    .filter(
      (value, index, values): value is string => Boolean(value) && values.indexOf(value) === index,
    )
    .join("\n");
}

async function resolveWorkRowCopyText(input: {
  readonly row: ThreadFeedActivity;
  readonly fetchedItem: OrchestrationV2TurnItem | null;
  readonly isRead: boolean;
  readonly fetchTurnItem: WorkRowTurnItemFetcher;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}): Promise<string | null> {
  if (input.fetchedItem !== null) {
    return formatFetchedWorkRowCopyText(input.row, input.fetchedItem, input.isRead);
  }
  if (!input.row.fetchesDetail) {
    return input.row.getCopyText();
  }
  if (input.signal?.aborted) {
    return null;
  }
  const fetchController = new AbortController();
  const abortFetch = () => fetchController.abort();
  input.signal?.addEventListener("abort", abortFetch, { once: true });
  const timeoutMs = input.timeoutMs ?? COPY_DETAIL_FETCH_TIMEOUT_MS;
  const timer = timeoutMs > 0 ? setTimeout(() => fetchController.abort(), timeoutMs) : undefined;
  try {
    const item = await input.fetchTurnItem(
      {
        threadId: input.row.projectedItem.sourceThreadId,
        itemId: input.row.projectedItem.sourceItemId,
        revision: turnItemDetailRevision(input.row.projectedItem.item),
      },
      fetchController.signal,
    );
    if (input.signal?.aborted) {
      return null;
    }
    return item !== null
      ? formatFetchedWorkRowCopyText(input.row, item, input.isRead)
      : input.row.getCopyText();
  } catch {
    return input.signal?.aborted ? null : input.row.getCopyText();
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    input.signal?.removeEventListener("abort", abortFetch);
  }
}

export function createWorkRowCopyCoordinator(
  options?: WorkRowCopyCoordinatorOptions,
): WorkRowCopyCoordinator {
  let generation = 0;
  let activeController: AbortController | null = null;

  const cancel = () => {
    generation += 1;
    activeController?.abort();
    activeController = null;
  };

  const copy: WorkRowCopyCoordinator["copy"] = (input) => {
    options?.onCopyStart?.();
    generation += 1;
    const requestGeneration = generation;
    activeController?.abort();
    activeController = null;

    if (input.fetchedItem !== null) {
      input.onCopy(
        input.row.id,
        formatFetchedWorkRowCopyText(input.row, input.fetchedItem, input.isRead),
      );
      return Promise.resolve();
    }
    if (!input.row.fetchesDetail) {
      input.onCopy(input.row.id, input.row.getCopyText());
      return Promise.resolve();
    }

    const controller = new AbortController();
    activeController = controller;
    return resolveWorkRowCopyText({
      row: input.row,
      fetchedItem: null,
      isRead: input.isRead,
      signal: controller.signal,
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      fetchTurnItem: input.fetchTurnItem,
    })
      .then((text) => {
        if (activeController === controller) {
          activeController = null;
        }
        if (text !== null && requestGeneration === generation && !controller.signal.aborted) {
          input.onCopy(input.row.id, text);
        }
      })
      .finally(() => {
        if (activeController === controller) {
          activeController = null;
        }
      });
  };

  return { copy, cancel };
}
