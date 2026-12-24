import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import {
  closestCenter,
  DndContext,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  horizontalListSortingStrategy,
  SortableContext,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { restrictToFirstScrollableAncestor, restrictToHorizontalAxis } from "@dnd-kit/modifiers";
import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { environmentCatalog } from "../../../connection/catalog";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { observeResize } from "../../../lib/observeResize";
import { cn } from "../../../lib/utils";
import { useUiStateStore } from "../../../uiStateStore";
import { EnvironmentMachineIcon } from "../../EnvironmentMachineIcon";
import { orderItemsByPreferredIds } from "../../Sidebar.logic";
import { Button } from "../../ui/button";

/** Excludes environments turned off or marked unsupported in the connection catalog. */
export function filterEnabledEnvironmentLabels(
  environmentLabelById: ReadonlyMap<EnvironmentId, string>,
  catalog: EnvironmentCatalogState,
): ReadonlyMap<EnvironmentId, string> {
  let droppedAny = false;
  for (const environmentId of environmentLabelById.keys()) {
    const entry = catalog.entries.get(environmentId);
    if (entry !== undefined && (!entry.enabled || entry.unsupportedReason !== undefined)) {
      droppedAny = true;
      break;
    }
  }
  if (!droppedAny) return environmentLabelById;
  const enabled = new Map<EnvironmentId, string>();
  for (const [environmentId, label] of environmentLabelById) {
    const entry = catalog.entries.get(environmentId);
    if (entry !== undefined && (!entry.enabled || entry.unsupportedReason !== undefined)) continue;
    enabled.set(environmentId, label);
  }
  return enabled;
}

export function useEnabledEnvironmentLabelById(
  environmentLabelById: ReadonlyMap<EnvironmentId, string>,
): ReadonlyMap<EnvironmentId, string> {
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  return filterEnabledEnvironmentLabels(environmentLabelById, catalog);
}

/** Pinned `All` tab plus drag-to-reorder environment chips; renders nothing for one environment. */
export function SidebarEnvironmentFilter(props: {
  environmentLabelById: ReadonlyMap<EnvironmentId, string>;
  environmentMachineById: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>;
  environmentScopeIds: readonly EnvironmentId[];
  threads: readonly EnvironmentThreadShell[];
  onScopeChange: (environmentIds: readonly EnvironmentId[]) => void;
}) {
  const { environmentLabelById, environmentScopeIds, threads, onScopeChange } = props;
  const persistedOrder = useUiStateStore((store) => store.sidebarEnvironmentOrder);
  const setPersistedOrder = useUiStateStore((store) => store.setSidebarEnvironmentOrder);
  if (environmentLabelById.size <= 1) return null;
  const environments = orderItemsByPreferredIds({
    items: [...environmentLabelById.entries()].map(([id, label]) => ({ id, label })),
    preferredIds: persistedOrder,
    getId: (environment) => environment.id,
  });
  const workingCountByEnvironmentId = new Map<EnvironmentId, number>();
  for (const thread of threads) {
    if (thread.archivedAt !== null || !isThreadWorking(thread)) continue;
    workingCountByEnvironmentId.set(
      thread.environmentId,
      (workingCountByEnvironmentId.get(thread.environmentId) ?? 0) + 1,
    );
  }
  return (
    <EnvironmentFilterChips
      environments={environments}
      environmentScopeIds={environmentScopeIds}
      environmentMachineById={props.environmentMachineById}
      workingCountByEnvironmentId={workingCountByEnvironmentId}
      onSelectAll={() => onScopeChange([])}
      onToggleEnvironment={(environmentId, multiSelect) => {
        if (multiSelect) {
          onScopeChange(
            environmentScopeIds.includes(environmentId)
              ? environmentScopeIds.filter((candidate) => candidate !== environmentId)
              : [...environmentScopeIds, environmentId],
          );
          return;
        }
        if (environmentScopeIds.length === 1 && environmentScopeIds[0] === environmentId) return;
        onScopeChange([environmentId]);
      }}
      onReorderEnvironments={(orderedVisibleIds) => {
        const visibleIdSet = new Set<string>(orderedVisibleIds);
        setPersistedOrder([
          ...orderedVisibleIds,
          ...persistedOrder.filter((id) => !visibleIdSet.has(id)),
        ]);
      }}
    />
  );
}

const ENVIRONMENT_FILTER_SCROLL_EDGE_TOLERANCE = 2;
const ENVIRONMENT_FILTER_MOUSE_SENSOR_OPTIONS = {
  activationConstraint: { distance: 5 },
};
const ENVIRONMENT_FILTER_TOUCH_SENSOR_OPTIONS = {
  activationConstraint: { delay: 250, tolerance: 5 },
};
const ENVIRONMENT_FILTER_DRAG_MODIFIERS = [
  restrictToHorizontalAxis,
  restrictToFirstScrollableAncestor,
];

function SortableEnvironmentChip(props: {
  environment: { readonly id: EnvironmentId; readonly label: string };
  machineKind: EnvironmentMachineKind;
  isSelected: boolean;
  workingCount: number;
  onToggle: (environmentId: EnvironmentId, multiSelect: boolean) => void;
}) {
  const { environment, machineKind, isSelected, workingCount, onToggle } = props;
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: environment.id,
  });

  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Translate.toString(transform),
        transition,
      }}
      className={cn(
        "shrink-0 touch-pan-x",
        isDragging
          ? "relative z-10 opacity-75 [&>button]:cursor-grabbing"
          : "[&>button]:cursor-grab [&>button]:active:cursor-grabbing",
      )}
      {...listeners}
    >
      <Button
        type="button"
        size="compact"
        variant={isSelected ? "outline" : "ghost-muted"}
        aria-pressed={isSelected}
        className="shrink-0"
        onClick={(event) => onToggle(environment.id, event.shiftKey)}
      >
        <EnvironmentMachineIcon kind={machineKind} className="size-3.5 shrink-0" />
        <span className="max-w-28 truncate">{environment.label}</span>
        {workingCount > 0 ? (
          <span className="inline-flex size-4 items-center justify-center rounded-full bg-info/15 text-3xs font-semibold text-info tabular-nums">
            {workingCount}
          </span>
        ) : null}
      </Button>
    </div>
  );
}

function EnvironmentFilterChips(props: {
  environments: readonly { readonly id: EnvironmentId; readonly label: string }[];
  environmentScopeIds: readonly EnvironmentId[];
  environmentMachineById: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>;
  workingCountByEnvironmentId: ReadonlyMap<EnvironmentId, number>;
  onSelectAll: () => void;
  onToggleEnvironment: (environmentId: EnvironmentId, multiSelect: boolean) => void;
  onReorderEnvironments: (orderedIds: readonly EnvironmentId[]) => void;
}) {
  const gt = useGT();
  const {
    environments,
    environmentScopeIds,
    environmentMachineById,
    workingCountByEnvironmentId,
    onSelectAll,
    onToggleEnvironment,
    onReorderEnvironments,
  } = props;
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const suppressNextClickRef = useRef(false);
  const resetSuppressTimerRef = useRef<number | null>(null);
  const [scrollEdges, setScrollEdges] = useState({
    canScrollLeft: false,
    canScrollRight: false,
  });

  const sensors = useSensors(
    useSensor(MouseSensor, ENVIRONMENT_FILTER_MOUSE_SENSOR_OPTIONS),
    useSensor(TouchSensor, ENVIRONMENT_FILTER_TOUCH_SENSOR_OPTIONS),
  );
  const environmentIds = environments.map((environment) => environment.id);

  const updateScrollEdges = () => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const hasOverflow =
      scroller.scrollWidth - scroller.clientWidth > ENVIRONMENT_FILTER_SCROLL_EDGE_TOLERANCE;
    const canScrollLeft =
      hasOverflow && scroller.scrollLeft > ENVIRONMENT_FILTER_SCROLL_EDGE_TOLERANCE;
    const canScrollRight =
      hasOverflow &&
      scroller.scrollLeft + scroller.clientWidth <
        scroller.scrollWidth - ENVIRONMENT_FILTER_SCROLL_EDGE_TOLERANCE;
    setScrollEdges((current) =>
      current.canScrollLeft === canScrollLeft && current.canScrollRight === canScrollRight
        ? current
        : { canScrollLeft, canScrollRight },
    );
  };

  const handleResize = useStableCallback(() => {
    updateScrollEdges();
  });

  const handleWheel = useStableCallback((event: WheelEvent) => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    if (scroller.scrollWidth <= scroller.clientWidth) return;
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    if (event.deltaY === 0) return;
    const deltaPx =
      event.deltaMode === 1
        ? event.deltaY * 16
        : event.deltaMode === 2
          ? event.deltaY * scroller.clientWidth
          : event.deltaY;
    scroller.scrollLeft += deltaPx;
    event.preventDefault();
    updateScrollEdges();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks horizontal overflow via ResizeObserver and binds a non-passive wheel listener to scroll horizontally
  useEffect(() => {
    const scroller = scrollerRef.current;
    const content = contentRef.current;
    if (!scroller) return;
    const stopObserving = observeResize(content ? [scroller, content] : scroller, handleResize);
    scroller.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      stopObserving();
      scroller.removeEventListener("wheel", handleWheel);
      if (resetSuppressTimerRef.current !== null) {
        window.clearTimeout(resetSuppressTimerRef.current);
        resetSuppressTimerRef.current = null;
      }
    };
  }, [handleResize, handleWheel]);

  const scheduleResetSuppressClick = () => {
    if (resetSuppressTimerRef.current !== null) {
      window.clearTimeout(resetSuppressTimerRef.current);
    }
    resetSuppressTimerRef.current = window.setTimeout(() => {
      suppressNextClickRef.current = false;
      resetSuppressTimerRef.current = null;
    }, 0);
  };

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    scheduleResetSuppressClick();
    if (!over || active.id === over.id) return;
    const oldIndex = environmentIds.indexOf(active.id as EnvironmentId);
    const newIndex = environmentIds.indexOf(over.id as EnvironmentId);
    if (oldIndex < 0 || newIndex < 0 || oldIndex === newIndex) return;
    onReorderEnvironments(arrayMove(environmentIds, oldIndex, newIndex));
  };

  return (
    <div
      role="group"
      aria-label={gt`Filter by environment`}
      className="mt-2 flex items-center gap-1.5"
    >
      <Button
        type="button"
        size="compact"
        variant={environmentScopeIds.length === 0 ? "outline" : "ghost-muted"}
        aria-pressed={environmentScopeIds.length === 0}
        className="mb-0.5 shrink-0"
        onClick={onSelectAll}
      >
        <T>All</T>
      </Button>
      <div className="relative min-w-0 flex-1">
        <div
          ref={scrollerRef}
          onScroll={updateScrollEdges}
          onClickCapture={(event) => {
            if (!suppressNextClickRef.current) return;
            suppressNextClickRef.current = false;
            event.preventDefault();
            event.stopPropagation();
          }}
          className="flex flex-nowrap items-center overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          <div ref={contentRef} className="flex w-max flex-nowrap items-center gap-1.5">
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              modifiers={ENVIRONMENT_FILTER_DRAG_MODIFIERS}
              onDragStart={() => {
                if (resetSuppressTimerRef.current !== null) {
                  window.clearTimeout(resetSuppressTimerRef.current);
                  resetSuppressTimerRef.current = null;
                }
                suppressNextClickRef.current = true;
              }}
              onDragEnd={handleDragEnd}
              onDragCancel={scheduleResetSuppressClick}
            >
              <SortableContext items={environmentIds} strategy={horizontalListSortingStrategy}>
                {environments.map((environment) => (
                  <SortableEnvironmentChip
                    key={environment.id}
                    environment={environment}
                    machineKind={environmentMachineById.get(environment.id) ?? "desktop"}
                    isSelected={environmentScopeIds.includes(environment.id)}
                    workingCount={workingCountByEnvironmentId.get(environment.id) ?? 0}
                    onToggle={onToggleEnvironment}
                  />
                ))}
              </SortableContext>
            </DndContext>
          </div>
        </div>
        {scrollEdges.canScrollLeft ? (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-y-0 left-0 z-20 w-6 bg-linear-to-r from-sidebar to-transparent"
          />
        ) : null}
        {scrollEdges.canScrollRight ? (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-y-0 right-0 z-20 w-6 bg-linear-to-l from-sidebar to-transparent"
          />
        ) : null}
      </div>
    </div>
  );
}
