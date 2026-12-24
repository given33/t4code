import {
  DndContext,
  type DragEndEvent,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind, ProviderInstanceConfig, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { resolveProviderInstanceEnabled } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import { useLocalStorage } from "../../../hooks/useLocalStorage";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../../hooks/useSettings";
import { providerClients } from "../providerDriverMeta";
import {
  moveProviderInstance,
  orderProviderInstances,
  ProviderInstanceOrder,
  providerInstanceOrderStorageKey,
  resolveEffectiveProviderInstanceOrder,
} from "../providerInstanceOrder.logic";

interface OrderableRow {
  readonly instanceId: ProviderInstanceId;
  readonly explicitInstance?: ProviderInstanceConfig | undefined;
  readonly driver: ProviderDriverKind;
}

/** Orders provider rows by the synced (or local fallback) order, enabled instances first. */
export function useOrderedProviderRows<Row extends OrderableRow>(
  environmentId: EnvironmentId,
  unorderedRows: readonly Row[],
  canWriteSettings: boolean,
) {
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const [savedOrder, setSavedOrder] = useLocalStorage(
    providerInstanceOrderStorageKey(environmentId),
    [],
    ProviderInstanceOrder,
  );
  const rows = orderProviderInstances(
    unorderedRows.map((row) => ({
      ...row,
      enabled: resolveProviderInstanceEnabled(row.explicitInstance ?? { driver: row.driver }),
    })),
    resolveEffectiveProviderInstanceOrder(settings.providerInstanceOrder, savedOrder),
  );
  const moveRow = (from: ProviderInstanceId, to: ProviderInstanceId) => {
    const next = moveProviderInstance(rows, from, to);
    if (next === undefined) return;
    setSavedOrder(next);
    if (canWriteSettings) updateSettings({ providerInstanceOrder: next });
  };
  return { rows, moveRow };
}

function rowName(row: OrderableRow): string {
  const instance = row.explicitInstance;
  return (
    instance?.displayName?.trim() || providerClients.get(row.driver)?.label || String(row.driver)
  );
}

export function SortableProviderInstanceList<Row extends OrderableRow & { enabled: boolean }>({
  rows,
  readOnly,
  moveRow,
  renderRow,
}: {
  readonly rows: readonly Row[];
  readonly readOnly: boolean;
  readonly moveRow: (from: ProviderInstanceId, to: ProviderInstanceId) => void;
  readonly renderRow: (row: Row) => ReactNode;
}) {
  const gt = useGT();
  const reorderable = !readOnly && rows.length > 1;
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const [draggingEnabled, setDraggingEnabled] = useState<boolean>();
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setDraggingEnabled(undefined);
    if (over) moveRow(active.id as ProviderInstanceId, over.id as ProviderInstanceId);
  };
  const announcePosition = (instanceId: unknown, overId: unknown) => {
    const row = rows.find((candidate) => candidate.instanceId === instanceId);
    const index = rows.findIndex((candidate) => candidate.instanceId === overId);
    if (!row || index === -1) return undefined;
    return gt`${{ title: rowName(row) }}, position ${{ position: index + 1 }} of ${{ count: rows.length }}.`;
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToVerticalAxis, restrictToParentElement]}
      onDragStart={({ active }) =>
        setDraggingEnabled(rows.find((row) => row.instanceId === active.id)?.enabled)
      }
      onDragEnd={onDragEnd}
      onDragCancel={() => setDraggingEnabled(undefined)}
      accessibility={{
        announcements: {
          onDragStart: ({ active }) => announcePosition(active.id, active.id),
          onDragOver: ({ active, over }) => announcePosition(active.id, over?.id),
          onDragEnd: ({ active, over }) => announcePosition(active.id, over?.id),
          onDragCancel: () => gt`Reorder canceled.`,
        },
      }}
    >
      <SortableContext
        items={rows.map((row) => row.instanceId)}
        strategy={verticalListSortingStrategy}
      >
        {rows.map((row, index) => (
          <SortableProviderRow
            key={row.instanceId}
            instanceId={row.instanceId}
            disabled={!reorderable}
            droppable={draggingEnabled === undefined || draggingEnabled === row.enabled}
            onStep={(step) => {
              const target = rows[index + step];
              if (target) moveRow(row.instanceId, target.instanceId);
            }}
          >
            {renderRow(row)}
          </SortableProviderRow>
        ))}
      </SortableContext>
    </DndContext>
  );
}

/** Pointer drags anywhere on the row; Alt+Arrow moves it from the keyboard. */
function SortableProviderRow({
  instanceId,
  disabled,
  droppable,
  onStep,
  children,
}: {
  readonly instanceId: ProviderInstanceId;
  readonly disabled: boolean;
  readonly droppable: boolean;
  readonly onStep: (step: -1 | 1) => void;
  readonly children: ReactNode;
}) {
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({
    id: instanceId,
    disabled: { draggable: disabled, droppable: disabled || !droppable },
  });
  return (
    <div
      ref={setNodeRef}
      {...listeners}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      // The drop animation runs after isDragging clears, so every row keeps an opaque background.
      className={isDragging ? "relative z-10 bg-card shadow-md" : "relative bg-card"}
      onKeyDown={(event) => {
        if (disabled || !event.altKey) return;
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        onStep(event.key === "ArrowUp" ? -1 : 1);
      }}
    >
      {children}
    </div>
  );
}
