import { useAtomValue } from "@effect/atom-react";
import type { PendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import type {
  EnvironmentThreadStructure,
  ThreadStructure,
  ThreadStructureVisibleTurnItem,
} from "@t3tools/client-runtime/state/models";
import type { EnvironmentThread } from "@t3tools/client-runtime/state/shell";
import {
  EMPTY_ENVIRONMENT_THREAD_STATE,
  type EnvironmentThreadState,
  type EnvironmentThreadStatus,
  type ThreadSyncError,
} from "@t3tools/client-runtime/state/threads";
import type {
  EnvironmentId,
  OrchestrationV2ThreadProjection,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { environmentThreadDetails, useEnvironmentThread } from "./threads";
import { useThreadSelection } from "./use-thread-selection";

const EMPTY_THREAD_PROJECTION_ATOM = Atom.make<EnvironmentThread | null>(null).pipe(
  Atom.withLabel("mobile-thread-projection:empty"),
);
const EMPTY_THREAD_STRUCTURE_ATOM = Atom.make<EnvironmentThreadStructure | null>(null).pipe(
  Atom.withLabel("mobile-thread-structure:empty"),
);
const EMPTY_VISIBLE_TURN_ITEMS_ATOM = Atom.make<
  OrchestrationV2ThreadProjection["visibleTurnItems"]
>(Object.freeze([])).pipe(Atom.withLabel("mobile-thread-visible-turn-items:empty"));
const EMPTY_QUIET_VISIBLE_TURN_ITEMS_ATOM = Atom.make<
  ReadonlyArray<ThreadStructureVisibleTurnItem>
>(Object.freeze([])).pipe(Atom.withLabel("mobile-thread-quiet-visible-turn-items:empty"));
const EMPTY_THREAD_STATUS_ATOM = Atom.make<EnvironmentThreadStatus>(
  EMPTY_ENVIRONMENT_THREAD_STATE.status,
).pipe(Atom.withLabel("mobile-thread-status:empty"));
const EMPTY_THREAD_ERROR_ATOM = Atom.make<ThreadSyncError | null>(null).pipe(
  Atom.withLabel("mobile-thread-error:empty"),
);
const EMPTY_THREAD_ERROR_OPTION_ATOM = Atom.make<Option.Option<ThreadSyncError>>(
  Option.none(),
).pipe(Atom.withLabel("mobile-thread-error-option:empty"));
const EMPTY_THREAD_HISTORY_ATOM = Atom.make<EnvironmentThreadState["history"]>(
  EMPTY_ENVIRONMENT_THREAD_STATE.history,
).pipe(Atom.withLabel("mobile-thread-history:empty"));
const EMPTY_ASSISTANT_TEXT_ATOM = Atom.make<string | null>(null).pipe(
  Atom.withLabel("mobile-thread-assistant-text:empty"),
);

export interface SelectedThreadQuietDetailState {
  readonly status: EnvironmentThreadStatus;
  readonly error: Option.Option<ThreadSyncError>;
  readonly history: EnvironmentThreadState["history"];
  readonly data: Option.Option<ThreadStructure>;
  readonly isEmpty: boolean;
}

export interface ThreadDetailTarget {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
}

export function useSelectedThreadDetailState() {
  const { selectedThreadDetailRef } = useThreadSelection();
  return useEnvironmentThread(
    selectedThreadDetailRef?.environmentId ?? null,
    selectedThreadDetailRef?.threadId ?? null,
  );
}

/** Subscribes to thread status, error, history, and structure without re-rendering on streamed text deltas. */
export function useSelectedThreadQuietDetailState(): SelectedThreadQuietDetailState {
  const { selectedThreadDetailRef } = useThreadSelection();
  const structure = useQuietThreadStructure(selectedThreadDetailRef);
  const status = useAtomValue(
    selectedThreadDetailRef === null
      ? EMPTY_THREAD_STATUS_ATOM
      : environmentThreadDetails.statusAtom(selectedThreadDetailRef),
  );
  const errorText = useAtomValue(
    selectedThreadDetailRef === null
      ? EMPTY_THREAD_ERROR_ATOM
      : environmentThreadDetails.errorAtom(selectedThreadDetailRef),
  );
  const history = useAtomValue(
    selectedThreadDetailRef === null
      ? EMPTY_THREAD_HISTORY_ATOM
      : environmentThreadDetails.historyAtom(selectedThreadDetailRef),
  );
  return {
    status,
    error: Option.fromNullishOr(errorText),
    history,
    data: Option.fromNullishOr(structure?.projection),
    isEmpty: selectedThreadDetailRef === null,
  };
}

export function useSelectedThreadTimelineVisibleTurnItems(): OrchestrationV2ThreadProjection["visibleTurnItems"] {
  const { selectedThreadDetailRef } = useThreadSelection();
  return useAtomValue(
    selectedThreadDetailRef === null
      ? EMPTY_VISIBLE_TURN_ITEMS_ATOM
      : environmentThreadDetails.timelineVisibleTurnItemsAtom(selectedThreadDetailRef),
  );
}

export function useAssistantMessageText(
  ref: ScopedThreadRef | null,
  itemId: string | null | undefined,
): string | null {
  return useAtomValue(
    ref !== null && itemId
      ? environmentThreadDetails.assistantMessageTextAtom(ref, itemId)
      : EMPTY_ASSISTANT_TEXT_ATOM,
  );
}

export function useSelectedThreadDetailStatus(): EnvironmentThreadState["status"] {
  const { selectedThreadDetailRef } = useThreadSelection();
  return useAtomValue(
    selectedThreadDetailRef === null
      ? EMPTY_THREAD_STATUS_ATOM
      : environmentThreadDetails.statusAtom(selectedThreadDetailRef),
  );
}

export function useSelectedThreadDetailError(): Option.Option<ThreadSyncError> {
  const { selectedThreadDetailRef } = useThreadSelection();
  return useAtomValue(
    selectedThreadDetailRef === null
      ? EMPTY_THREAD_ERROR_OPTION_ATOM
      : environmentThreadDetails.errorOptionAtom(selectedThreadDetailRef),
  );
}

export function useSelectedThreadDetailHistory(): EnvironmentThreadState["history"] {
  const { selectedThreadDetailRef } = useThreadSelection();
  return useAtomValue(
    selectedThreadDetailRef === null
      ? EMPTY_THREAD_HISTORY_ATOM
      : environmentThreadDetails.historyAtom(selectedThreadDetailRef),
  );
}
function useThreadProjection(target: ThreadDetailTarget): EnvironmentThread | null {
  return useAtomValue(
    target.environmentId === null || target.threadId === null
      ? EMPTY_THREAD_PROJECTION_ATOM
      : environmentThreadDetails.threadAtom({
          environmentId: target.environmentId,
          threadId: target.threadId,
        }),
  );
}

/** Keeps its value through streamed text; runs, sessions, and item status still update. */
export function useQuietThreadStructure(
  ref: ScopedThreadRef | null,
): EnvironmentThreadStructure | null {
  return useAtomValue(
    ref === null ? EMPTY_THREAD_STRUCTURE_ATOM : environmentThreadDetails.quietThreadAtom(ref),
  );
}

export function useSelectedQuietThreadStructure(): EnvironmentThreadStructure | null {
  const { selectedThreadDetailRef } = useThreadSelection();
  return useQuietThreadStructure(selectedThreadDetailRef);
}

export function useSelectedThreadProjection(): EnvironmentThread | null {
  const { selectedThreadDetailRef } = useThreadSelection();
  return useThreadProjection({
    environmentId: selectedThreadDetailRef?.environmentId ?? null,
    threadId: selectedThreadDetailRef?.threadId ?? null,
  });
}

function useThreadVisibleTurnItems(
  target: ThreadDetailTarget,
): OrchestrationV2ThreadProjection["visibleTurnItems"] {
  return useAtomValue(
    target.environmentId === null || target.threadId === null
      ? EMPTY_VISIBLE_TURN_ITEMS_ATOM
      : environmentThreadDetails.visibleTurnItemsAtom({
          environmentId: target.environmentId,
          threadId: target.threadId,
        }),
  );
}

export function useSelectedThreadVisibleTurnItems(): OrchestrationV2ThreadProjection["visibleTurnItems"] {
  const { selectedThreadDetailRef } = useThreadSelection();
  return useThreadVisibleTurnItems({
    environmentId: selectedThreadDetailRef?.environmentId ?? null,
    threadId: selectedThreadDetailRef?.threadId ?? null,
  });
}

/** Keeps its value through streamed assistant text and reasoning deltas. */
export function useQuietVisibleTurnItems(
  ref: ScopedThreadRef | null,
): ReadonlyArray<ThreadStructureVisibleTurnItem> {
  return useAtomValue(
    ref === null
      ? EMPTY_QUIET_VISIBLE_TURN_ITEMS_ATOM
      : environmentThreadDetails.quietVisibleTurnItemsAtom(ref),
  );
}

export function useSelectedQuietVisibleTurnItems(): ReadonlyArray<ThreadStructureVisibleTurnItem> {
  const { selectedThreadDetailRef } = useThreadSelection();
  return useQuietVisibleTurnItems(selectedThreadDetailRef);
}

/**
 * Keeps its value through streamed assistant and reasoning text; each streaming row reads
 * `assistantMessageTextAtom` or `reasoningTextAtom` directly.
 */
export function useTimelineVisibleTurnItems(
  ref: ScopedThreadRef | null,
): OrchestrationV2ThreadProjection["visibleTurnItems"] {
  return useAtomValue(
    ref === null
      ? EMPTY_VISIBLE_TURN_ITEMS_ATOM
      : environmentThreadDetails.isolatedTimelineVisibleTurnItemsAtom(ref),
  );
}

const EMPTY_WORKTREE_PATH_ATOM = Atom.make<string | null>(null);
const EMPTY_PENDING_REQUESTS_ATOM = Atom.make<PendingThreadRequests | null>(null);

export function useThreadWorktreePath(ref: ScopedThreadRef | null) {
  return useAtomValue(
    ref === null ? EMPTY_WORKTREE_PATH_ATOM : environmentThreadDetails.worktreePathAtom(ref),
  );
}

export function useSelectedThreadWorktreePath() {
  const { selectedThreadDetailRef } = useThreadSelection();
  return useThreadWorktreePath(selectedThreadDetailRef);
}

export function useSelectedThreadPendingRequests() {
  const { selectedThreadDetailRef } = useThreadSelection();
  return useAtomValue(
    selectedThreadDetailRef === null
      ? EMPTY_PENDING_REQUESTS_ATOM
      : environmentThreadDetails.pendingRequestsAtom(selectedThreadDetailRef),
  );
}
