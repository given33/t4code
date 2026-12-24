import type { OlderSettledScope } from "@t3tools/client-runtime/state/threads";
import {
  advanceDraftPromotionRouteState,
  INITIAL_DRAFT_PROMOTION_ROUTE_STATE,
  resolvePromotedDraftThreadKeys,
} from "@t3tools/client-runtime/t4/synced-drafts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SnoozePresetSetting } from "@t3tools/contracts/settings";
import { useLocale, useMessages } from "gt-react-native";
import { useMemo, useState, useSyncExternalStore } from "react";

import { scopedProjectKey } from "../../lib/scopedEntities";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../../state/olderSettledShelf";
import { useComposerDraftThreadKeys } from "../../state/use-composer-drafts";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import {
  buildThreadListV2Items,
  buildThreadListV2ListItems,
  getThreadListV2OrderedSection,
  resolveThreadListV2SnoozePresetsByEnvironment,
  threadListInboxReturns,
  threadListV2LayoutTime,
  type ThreadListV2Item,
} from "./threadListV2";
import {
  DEFAULT_THREAD_LIST_SECTION_ORDER,
  DEFAULT_THREAD_LIST_SORT_ORDER,
  type ThreadListSection,
  type ThreadListSortOrder,
} from "./threadListSort";
import { computeThreadMoveAvailability } from "./threadOrder";

/**
 * Screens' select handlers read the content-only key set; a fresh one per list rebuild gave
 * every row a new handler whenever any thread shell changed. Keyed by a string, the set keeps
 * its identity until its keys change.
 */
function useKeySet(newlineSeparatedKeys: string): ReadonlySet<string> {
  return useMemo(
    () => new Set(newlineSeparatedKeys.length === 0 ? [] : newlineSeparatedKeys.split("\n")),
    [newlineSeparatedKeys],
  );
}

export function useThreadListV2SnoozePresets(
  settings: ReadonlyMap<EnvironmentId, ReadonlyArray<SnoozePresetSetting> | undefined>,
  now: string,
) {
  const resolve = useMessages();
  const locale = useLocale();
  const minute = threadListMinute(now);
  const presetsByEnvironment = useMemo(
    () => resolveThreadListV2SnoozePresetsByEnvironment(settings, minute, resolve, locale),
    [settings, minute, resolve, locale],
  );
  return { locale, presetsByEnvironment };
}

function threadListMinute(now: string) {
  return `${now.slice(0, 16)}:00.000Z`;
}

type LayoutInput = Parameters<typeof buildThreadListV2Items>[0];

const EMPTY_ENVIRONMENT_IDS: ReadonlySet<EnvironmentId> = new Set();

function reorderableSectionMask(
  ordered: ReadonlyArray<LayoutInput["threads"][number]>,
  reorderableEnvironmentIds: ReadonlySet<EnvironmentId>,
): string {
  if (ordered.length < 2) return "";
  let mask = "";
  let hasReorderable = false;
  for (const thread of ordered) {
    if (reorderableEnvironmentIds.has(thread.environmentId)) {
      mask += "1";
      hasReorderable = true;
    } else {
      mask += "0";
    }
  }
  return hasReorderable ? mask : "";
}

function reorderableEnvironmentIdsForMask(
  ordered: ReadonlyArray<LayoutInput["threads"][number]>,
  mask: string,
): ReadonlySet<EnvironmentId> {
  if (mask.length === 0) return EMPTY_ENVIRONMENT_IDS;
  const ids = new Set<EnvironmentId>();
  for (let index = 0; index < ordered.length; index += 1) {
    const thread = ordered[index];
    if (thread !== undefined && mask[index] === "1") {
      ids.add(thread.environmentId);
    }
  }
  return ids;
}

function visibleReorderSupportMask(
  items: ReadonlyArray<ThreadListV2Item>,
  pinReorderEnvironmentIds: ReadonlySet<EnvironmentId>,
  activeReorderEnvironmentIds: ReadonlySet<EnvironmentId>,
  workingShelfEnabled: boolean,
): string {
  let mask = "";
  let hasReorderable = false;
  for (const item of items) {
    const supported =
      !item.snoozed &&
      (item.pinned
        ? pinReorderEnvironmentIds.has(item.thread.environmentId)
        : !workingShelfEnabled && activeReorderEnvironmentIds.has(item.thread.environmentId));
    if (supported) {
      mask += "1";
      hasReorderable = true;
    } else {
      mask += "0";
    }
  }
  return hasReorderable ? mask : "";
}

function visibleReorderEnvironmentIdsForMask(
  items: ReadonlyArray<ThreadListV2Item>,
  mask: string,
): {
  readonly pinReorderEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly activeReorderEnvironmentIds: ReadonlySet<EnvironmentId>;
} {
  if (mask.length === 0) {
    return {
      pinReorderEnvironmentIds: EMPTY_ENVIRONMENT_IDS,
      activeReorderEnvironmentIds: EMPTY_ENVIRONMENT_IDS,
    };
  }
  const pinReorderEnvironmentIds = new Set<EnvironmentId>();
  const activeReorderEnvironmentIds = new Set<EnvironmentId>();
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item === undefined || mask[index] !== "1") continue;
    if (item.pinned) {
      pinReorderEnvironmentIds.add(item.thread.environmentId);
    } else {
      activeReorderEnvironmentIds.add(item.thread.environmentId);
    }
  }
  return { pinReorderEnvironmentIds, activeReorderEnvironmentIds };
}

/**
 * The React Compiler drops unread dependencies, so pass the expired-grace version through
 * this call to keep inbox updates tied to its subscription.
 */
function observeInbox(
  threads: Parameters<typeof threadListInboxReturns.observe>[0],
  _expiredGraceVersion: number,
) {
  return threadListInboxReturns.observe(threads);
}

/**
 * Shelf callbacks prevent compiler caching across the whole derivation, so each stage keeps
 * its own memo boundary to preserve the list's identity during unrelated navigation renders.
 */
export function useThreadListV2(input: {
  readonly threads: LayoutInput["threads"];
  readonly pendingTasks: ReadonlyArray<PendingNewTask>;
  readonly environmentId: EnvironmentId | null;
  readonly environmentIds?: ReadonlySet<EnvironmentId> | null;
  readonly projectRefs: LayoutInput["projectRefs"];
  readonly searchQuery: string;
  /** Threads that match the search by content, keyed like `threadSearchMatchKey`. */
  readonly searchMatches: ReadonlyMap<string, unknown>;
  readonly projectTitleByKey?: LayoutInput["projectTitleByKey"];
  readonly environmentLabelById?: LayoutInput["environmentLabelById"];
  readonly settlementEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly snoozeEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly pinReorderEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly activeReorderEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly queuedThreadKeys: ReadonlySet<string>;
  readonly settledLimit: number;
  readonly now: string;
  readonly pendingOrder: LayoutInput["pendingOrder"];
  readonly shelfPreferencesLoaded: boolean;
  readonly workingShelfEnabled: boolean;
  readonly workingShelfExpanded: boolean;
  readonly completedShelfExpanded?: boolean;
  readonly idleShelfExpanded?: boolean;
  readonly sortOrder?: ThreadListSortOrder;
  readonly sectionOrder?: readonly ThreadListSection[];
  readonly snoozedShelfExpanded: boolean;
  readonly settledShelfExpanded: boolean;
  readonly selectedThreadKey: string | null;
}) {
  // Rows hold resolved text, so two builds of an unchanged row compare equal; a language switch rebuilds them.
  const messages = useMessages();
  const { threads, workingShelfEnabled } = input;
  const sortOrder = input.sortOrder ?? DEFAULT_THREAD_LIST_SORT_ORDER;
  const sectionOrder = input.sectionOrder ?? DEFAULT_THREAD_LIST_SECTION_ORDER;
  const statusGroupingEnabled = workingShelfEnabled && sortOrder !== "manual";
  const activeManualReorder =
    input.sortOrder === undefined ? !workingShelfEnabled : sortOrder === "manual";
  const layoutTime = useMemo(
    () => threadListV2LayoutTime({ threads, now: input.now, searchQuery: input.searchQuery }),
    [threads, input.now, input.searchQuery],
  );
  // A thread can stop working when the threads change, or when its exit grace expires.
  const inboxVersion = useSyncExternalStore(
    threadListInboxReturns.subscribe,
    threadListInboxReturns.getSnapshot,
  );
  const inbox = useMemo(
    () => observeInbox(statusGroupingEnabled ? threads : null, inboxVersion),
    [threads, statusGroupingEnabled, inboxVersion],
  );
  // Section order does not depend on reorder permissions, so host readiness updates skip re-sorting.
  const orderedReorderSections = useMemo(
    () => ({
      pinned: getThreadListV2OrderedSection({
        threads,
        section: "pinned",
        pendingOrder: input.pendingOrder,
        now: layoutTime,
        settlementEnvironmentIds: input.settlementEnvironmentIds,
        snoozeEnvironmentIds: input.snoozeEnvironmentIds,
        queuedThreadKeys: input.queuedThreadKeys,
      }),
      active: !activeManualReorder
        ? []
        : getThreadListV2OrderedSection({
            threads,
            section: "active",
            pendingOrder: input.pendingOrder,
            now: layoutTime,
            settlementEnvironmentIds: input.settlementEnvironmentIds,
            snoozeEnvironmentIds: input.snoozeEnvironmentIds,
            queuedThreadKeys: input.queuedThreadKeys,
          }),
    }),
    [
      threads,
      input.pendingOrder,
      layoutTime,
      input.settlementEnvironmentIds,
      input.snoozeEnvironmentIds,
      input.queuedThreadKeys,
      activeManualReorder,
    ],
  );
  const pinnedReorderMask =
    input.pendingOrder != null
      ? ""
      : reorderableSectionMask(orderedReorderSections.pinned, input.pinReorderEnvironmentIds);
  const activeReorderMask =
    input.pendingOrder != null || !activeManualReorder
      ? ""
      : reorderableSectionMask(orderedReorderSections.active, input.activeReorderEnvironmentIds);
  // Compute move availability per section; per-row planning is quadratic.
  const moveAvailability = useMemo(() => {
    const sectionAvailability = (
      section: "pinned" | "active",
      ordered: ReadonlyArray<LayoutInput["threads"][number]>,
      reorderMask: string,
    ) =>
      ordered.length === 0
        ? []
        : computeThreadMoveAvailability({
            allThreads: threads,
            section,
            pendingOrder: input.pendingOrder,
            reorderableEnvironmentIds: reorderableEnvironmentIdsForMask(ordered, reorderMask),
            ordered,
          });
    return new Map([
      ...sectionAvailability("pinned", orderedReorderSections.pinned, pinnedReorderMask),
      ...(activeManualReorder
        ? sectionAvailability("active", orderedReorderSections.active, activeReorderMask)
        : []),
    ]);
  }, [
    threads,
    input.pendingOrder,
    orderedReorderSections,
    pinnedReorderMask,
    activeReorderMask,
    activeManualReorder,
  ]);
  // Older settled threads load in pages; the shelf lists them only as far as they are loaded.
  const scopes = useMemo(
    () =>
      olderSettledScopes({
        environmentId: input.environmentId,
        environmentIds: input.environmentIds,
        projectRefs: input.projectRefs,
        settlementEnvironmentIds: input.settlementEnvironmentIds,
      }),
    [input.environmentId, input.environmentIds, input.projectRefs, input.settlementEnvironmentIds],
  );
  const olderSettledShelf = useOlderSettledShelf({
    scopes,
    expanded: input.settledShelfExpanded,
    // A search lists only matches, so the shelf would page forever; loaded pages stay.
    visibleCount: input.searchQuery.trim().length === 0 ? input.settledLimit : 0,
  });
  const { isListed, unloadedCount } = olderSettledShelf;
  const draftThreadKeys = useComposerDraftThreadKeys();
  const [draftPromotionState, setDraftPromotionState] = useState(
    INITIAL_DRAFT_PROMOTION_ROUTE_STATE,
  );
  const nextDraftPromotionState = advanceDraftPromotionRouteState(
    draftPromotionState,
    input.selectedThreadKey,
    draftThreadKeys,
  );
  if (nextDraftPromotionState !== draftPromotionState) {
    setDraftPromotionState(nextDraftPromotionState);
  }
  const promotedDraftThreadKeys = useMemo(
    () => resolvePromotedDraftThreadKeys(draftThreadKeys, nextDraftPromotionState),
    [draftThreadKeys, nextDraftPromotionState],
  );
  const layout = useMemo(
    () =>
      buildThreadListV2Items({
        pendingOrder: input.pendingOrder,
        threads: threads.filter((thread) => thread.archivedAt === null),
        environmentId: input.environmentId,
        environmentIds: input.environmentIds,
        projectRefs: input.projectRefs,
        searchQuery: input.searchQuery,
        matchedThreadKeys: new Set(input.searchMatches.keys()),
        ...(input.projectTitleByKey === undefined
          ? {}
          : { projectTitleByKey: input.projectTitleByKey }),
        ...(input.environmentLabelById === undefined
          ? {}
          : { environmentLabelById: input.environmentLabelById }),
        settlementEnvironmentIds: input.settlementEnvironmentIds,
        snoozeEnvironmentIds: input.snoozeEnvironmentIds,
        queuedThreadKeys: input.queuedThreadKeys,
        promotedDraftThreadKeys,
        settledLimit: input.settledLimit,
        now: layoutTime,
        workingShelfEnabled,
        workingShelfExpanded: input.workingShelfExpanded,
        completedShelfExpanded: input.completedShelfExpanded,
        idleShelfExpanded: input.idleShelfExpanded,
        sortOrder,
        sectionOrder,
        inboxReturnAt: inbox.returnedAt,
        isWorking: inbox.isWorking,
        snoozedShelfExpanded: input.snoozedShelfExpanded,
        settledShelfExpanded: input.settledShelfExpanded,
        selectedThreadKey: input.selectedThreadKey,
        isListedSettled: isListed,
        unloadedSettledCount: unloadedCount(
          threads.filter(
            (thread) =>
              thread.archivedAt === null &&
              scopes.some(
                (scope) =>
                  scope.environmentId === thread.environmentId &&
                  (scope.projectIds === null || scope.projectIds.includes(thread.projectId)),
              ),
          ),
        ),
      }),
    [
      input.pendingOrder,
      threads,
      input.environmentId,
      input.environmentIds,
      input.projectRefs,
      input.searchQuery,
      input.searchMatches,
      input.projectTitleByKey,
      input.environmentLabelById,
      input.settlementEnvironmentIds,
      input.snoozeEnvironmentIds,
      input.queuedThreadKeys,
      promotedDraftThreadKeys,
      input.settledLimit,
      layoutTime,
      workingShelfEnabled,
      input.workingShelfExpanded,
      input.completedShelfExpanded,
      input.idleShelfExpanded,
      sortOrder,
      sectionOrder,
      inbox.returnedAt,
      inbox.isWorking,
      input.snoozedShelfExpanded,
      input.settledShelfExpanded,
      input.selectedThreadKey,
      isListed,
      unloadedCount,
      scopes,
    ],
  );
  const olderSettledFailed = useOlderSettledShelfGrowth(
    olderSettledShelf,
    layout.listedSettledThreads,
  );
  const contentOnlyThreadKeys = useKeySet([...layout.contentOnlyThreadKeys].sort().join("\n"));
  const pendingTasks = useMemo(() => {
    const scopedProjectKeys =
      input.projectRefs == null
        ? null
        : new Set(
            input.projectRefs.map((ref) => scopedProjectKey(ref.environmentId, ref.projectId)),
          );
    const scopedEnvIds =
      input.environmentIds !== undefined &&
      input.environmentIds !== null &&
      input.environmentIds.size > 0
        ? input.environmentIds
        : input.environmentId !== null
          ? new Set([input.environmentId])
          : null;
    const searchQuery = input.searchQuery.trim().toLocaleLowerCase();
    return input.pendingTasks.filter(
      (pendingTask) =>
        (scopedEnvIds === null || scopedEnvIds.has(pendingTask.environmentId)) &&
        (scopedProjectKeys === null ||
          scopedProjectKeys.has(
            scopedProjectKey(pendingTask.environmentId, pendingTask.projectId),
          )) &&
        (searchQuery.length === 0 || pendingTask.title.toLocaleLowerCase().includes(searchQuery)),
    );
  }, [
    input.projectRefs,
    input.searchQuery,
    input.pendingTasks,
    input.environmentId,
    input.environmentIds,
  ]);
  const visibleReorderMask = visibleReorderSupportMask(
    layout.items,
    input.pinReorderEnvironmentIds,
    input.activeReorderEnvironmentIds,
    !activeManualReorder,
  );
  const items = useMemo(() => {
    const visibleReorderEnvironmentIds = visibleReorderEnvironmentIdsForMask(
      layout.items,
      visibleReorderMask,
    );
    return buildThreadListV2ListItems({
      items: layout.items,
      sectionHeaders: layout.sectionHeaders,
      pendingTasks,
      workingCount: layout.workingCount,
      workingShelfExpanded: input.workingShelfExpanded,
      workingShelfHeaderIndex: layout.workingShelfHeaderIndex,
      completedCount: layout.completedCount,
      completedShelfExpanded: input.completedShelfExpanded,
      idleCount: layout.idleCount,
      idleShelfExpanded: input.idleShelfExpanded,
      snoozedCount: layout.snoozedCount,
      snoozedShelfExpanded: input.snoozedShelfExpanded,
      snoozedShelfHeaderIndex: layout.snoozedShelfHeaderIndex,
      settledCount: layout.settledCount,
      settledShelfExpanded: input.settledShelfExpanded,
      settledShelfHeaderIndex: layout.settledShelfHeaderIndex,
      snoozeLabelNow: threadListMinute(input.now),
      snoozeEnvironmentIds: input.snoozeEnvironmentIds,
      pinReorderEnvironmentIds: visibleReorderEnvironmentIds.pinReorderEnvironmentIds,
      activeReorderEnvironmentIds: visibleReorderEnvironmentIds.activeReorderEnvironmentIds,
      workingShelfEnabled: !activeManualReorder,
      queuedThreadKeys: input.queuedThreadKeys,
      moveAvailability,
      shelfPreferencesLoading: !input.shelfPreferencesLoaded,
      resolve: messages,
    });
  }, [
    layout,
    pendingTasks,
    input.workingShelfExpanded,
    input.completedShelfExpanded,
    input.idleShelfExpanded,
    input.snoozedShelfExpanded,
    input.settledShelfExpanded,
    input.now,
    input.snoozeEnvironmentIds,
    visibleReorderMask,
    activeManualReorder,
    input.queuedThreadKeys,
    moveAvailability,
    input.shelfPreferencesLoaded,
    messages,
  ]);
  return { layout, items, contentOnlyThreadKeys, olderSettledShelf, olderSettledFailed };
}

/** The list's scope per environment: its projects there, or every project. */
function olderSettledScopes(input: {
  readonly environmentId: EnvironmentId | null;
  readonly environmentIds?: ReadonlySet<EnvironmentId> | null;
  readonly projectRefs: LayoutInput["projectRefs"];
  readonly settlementEnvironmentIds: ReadonlySet<EnvironmentId>;
}): ReadonlyArray<OlderSettledScope> {
  const environmentIds =
    input.environmentIds !== undefined &&
    input.environmentIds !== null &&
    input.environmentIds.size > 0
      ? [...input.environmentIds].filter((id) => input.settlementEnvironmentIds.has(id))
      : input.environmentId === null
        ? [...input.settlementEnvironmentIds]
        : [input.environmentId];
  return environmentIds.flatMap((environmentId): ReadonlyArray<OlderSettledScope> => {
    if (input.projectRefs == null) return [{ environmentId, projectIds: null }];
    const projectIds = input.projectRefs.flatMap((ref) =>
      ref.environmentId === environmentId ? [ref.projectId] : [],
    );
    return projectIds.length === 0 ? [] : [{ environmentId, projectIds }];
  });
}
