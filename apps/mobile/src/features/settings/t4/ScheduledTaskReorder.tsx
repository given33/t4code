import { useAtomValue } from "@effect/atom-react";
import {
  moveScheduledTask,
  orderScheduledTasks,
} from "@t3tools/client-runtime/scheduled-task-order";
import type { EnvironmentId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { useState } from "react";
import type { LayoutChangeEvent } from "react-native";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../../state/preferences";
import { useAtomCommand } from "../../../state/use-atom-command";
import { SettingsDragHandle } from "../components/SettingsDragHandle";

/** Orders an environment's scheduled tasks by the order saved on this device. */
export function useOrderedScheduledTasks(
  environmentId: EnvironmentId,
  tasks: ReadonlyArray<ScheduledTask> | undefined,
): ReadonlyArray<ScheduledTask> | undefined {
  const preferences = useAtomValue(mobilePreferencesAtom);
  if (tasks === undefined) return undefined;
  const savedOrder =
    preferences._tag === "Success"
      ? preferences.value.scheduledTaskOrders?.[environmentId]
      : undefined;
  return orderScheduledTasks(tasks, savedOrder);
}

/** Drag-to-reorder for the visible scheduled task rows of one environment. */
export function useScheduledTaskReorder(
  environmentId: EnvironmentId,
  allTasks: ReadonlyArray<ScheduledTask> | undefined,
  visibleTasks: ReadonlyArray<ScheduledTask> | undefined,
) {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const save = useAtomCommand(saveMobilePreferences);
  const [drag, setDrag] = useState<{ id: ScheduledTaskId; translation: number } | null>(null);
  const [heights, setHeights] = useState<ReadonlyMap<ScheduledTaskId, number>>(() => new Map());
  const visible = visibleTasks ?? [];
  const reorderable = visible.length > 1 && preferences._tag === "Success";

  const move = (from: ScheduledTaskId, to: ScheduledTaskId) => {
    if (from === to) return;
    const visibleIds = new Set(visible.map((task) => task.id));
    void save({
      transform: (current) => {
        const order = moveScheduledTask(
          orderScheduledTasks(allTasks ?? [], current.scheduledTaskOrders?.[environmentId]),
          visibleIds,
          from,
          to,
        );
        return order
          ? { scheduledTaskOrders: { ...current.scheduledTaskOrders, [environmentId]: order } }
          : {};
      },
    });
  };
  const dropIndex = (from: number, translation: number) => {
    const step = translation > 0 ? 1 : -1;
    let to = from;
    let remaining = Math.abs(translation);
    while (to + step >= 0 && to + step < visible.length) {
      const height = heights.get(visible[to + step]!.id) ?? 0;
      if (height === 0 || remaining < height / 2) break;
      remaining -= height;
      to += step;
    }
    return to;
  };
  const dragFrom = drag === null ? -1 : visible.findIndex((task) => task.id === drag.id);
  const dragTo = drag && dragFrom >= 0 ? dropIndex(dragFrom, drag.translation) : -1;
  const liftedHeight = drag === null ? 0 : (heights.get(drag.id) ?? 0);
  const rowOffset = (index: number) => {
    if (index === dragFrom) return drag?.translation ?? 0;
    if (dragFrom < index && index <= dragTo) return -liftedHeight;
    if (dragFrom > index && index >= dragTo) return liftedHeight;
    return 0;
  };

  return {
    rowProps: (task: ScheduledTask, index: number) => ({
      onLayout: (event: LayoutChangeEvent) => {
        const height = event.nativeEvent.layout.height;
        setHeights((current) =>
          current.get(task.id) === height ? current : new Map(current).set(task.id, height),
        );
      },
      ...(index === dragFrom
        ? { className: "flex-row items-start gap-1 bg-grouped-card px-4 py-3 shadow-md" }
        : {}),
      style:
        dragFrom >= 0
          ? { transform: [{ translateY: rowOffset(index) }], zIndex: index === dragFrom ? 1 : 0 }
          : undefined,
    }),
    handle: (task: ScheduledTask, index: number) =>
      reorderable ? (
        <SettingsDragHandle
          title={task.title}
          canMoveUp={index > 0}
          canMoveDown={index + 1 < visible.length}
          onStart={() => setDrag({ id: task.id, translation: 0 })}
          onMove={(translation) => setDrag({ id: task.id, translation })}
          onEnd={(translation, cancelled) => {
            setDrag(null);
            const target = visible[dropIndex(index, translation)];
            if (!cancelled && target) move(task.id, target.id);
          }}
          onStep={(direction) => {
            const target = visible[index + (direction === "up" ? -1 : 1)];
            if (target) move(task.id, target.id);
          }}
        />
      ) : null,
  };
}
