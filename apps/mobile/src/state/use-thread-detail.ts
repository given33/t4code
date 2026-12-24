import { useAtomValue } from "@effect/atom-react";
import type { PendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import type {
  EnvironmentThreadOutline,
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
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";

import { environmentThreadDetails } from "./threads";
import { useThreadSelection } from "./use-thread-selection";

const EMPTY_THREAD_PROJECTION_ATOM = Atom.make<EnvironmentThread | null>(null).pipe(
  Atom.withLabel("mobile-thread-projection:empty"),
);
const EMPTY_THREAD_STRUCTURE_ATOM = Atom.make<EnvironmentThreadStructure | null>(null).pipe(
  Atom.withLabel("mobile-thread-structure:empty"),
);
const EMPTY_THREAD_OUTLINE_ATOM = Atom.make<EnvironmentThreadOutline | null>(null).pipe(
  Atom.withLabel("mobile-thread-outline:empty"),
);
const EMPTY_VISIBLE_TURN_ITEMS_ATOM = Atom.make<
  OrchestrationV2ThreadProjection["visibleTurnItems"]
>(Object.freeze([])).pipe(Atom.withLabel("mobile-thread-visible-turn-items:empty"));
const EMPTY_QUIET_VISIBLE_TURN_ITEMS: ReadonlyArray<ThreadStructureVisibleTurnItem> = Object.freeze(
  [],
);
const EMPTY_VALUE_ATOM = Atom.make(null).pipe(Atom.withLabel("mobile-thread-value:empty"));
const EMPTY_QUIET_VISIBLE_TURN_ITEMS_ATOM = Atom.make(EMPTY_QUIET_VISIBLE_TURN_ITEMS).pipe(
  Atom.withLabel("mobile-thread-quiet-visible-turn-items:empty"),
);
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

/** Keeps its value through streamed text; runs, sessions, and item status still update. */
export function useQuietThreadStructure(
  ref: ScopedThreadRef | null,
): EnvironmentThreadStructure | null {
  return useAtomValue(
    ref === null ? EMPTY_THREAD_STRUCTURE_ATOM : environmentThreadDetails.quietThreadAtom(ref),
  );
}

/** The structure without rows and nodes, held through tool starts and finishes; see ThreadOutline. */
export function useThreadOutline(ref: ScopedThreadRef | null): EnvironmentThreadOutline | null {
  return useAtomValue(
    ref === null ? EMPTY_THREAD_OUTLINE_ATOM : environmentThreadDetails.threadOutlineAtom(ref),
  );
}

export function useSelectedThreadOutline(): EnvironmentThreadOutline | null {
  const { selectedThreadDetailRef } = useThreadSelection();
  return useThreadOutline(selectedThreadDetailRef);
}

/** One value of the structure, held while equal. `select` must keep its identity between renders. */
export function useThreadStructureValue<A>(
  ref: ScopedThreadRef | null,
  select: (structure: ThreadStructure | null) => A,
): A {
  const value = useAtomValue<A | null>(
    ref === null ? EMPTY_VALUE_ATOM : environmentThreadDetails.structureValueAtom(ref, select),
  );
  return ref === null ? select(null) : (value as A);
}

/** As `useThreadStructureValue`, over the rows `useQuietVisibleTurnItems` returns. */
export function useQuietVisibleTurnItemsValue<A>(
  ref: ScopedThreadRef | null,
  select: (rows: ReadonlyArray<ThreadStructureVisibleTurnItem>) => A,
): A {
  const value = useAtomValue<A | null>(
    ref === null
      ? EMPTY_VALUE_ATOM
      : environmentThreadDetails.quietVisibleTurnItemsValueAtom(ref, select),
  );
  return ref === null ? select(EMPTY_QUIET_VISIBLE_TURN_ITEMS) : (value as A);
}

export function useSelectedThreadProjection(): EnvironmentThread | null {
  const { selectedThreadDetailRef } = useThreadSelection();
  return useAtomValue(
    selectedThreadDetailRef === null
      ? EMPTY_THREAD_PROJECTION_ATOM
      : environmentThreadDetails.threadAtom(selectedThreadDetailRef),
  );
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
