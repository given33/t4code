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
import {
  moveScheduledTask,
  orderScheduledTasks,
  ScheduledTaskOrder,
} from "@t3tools/client-runtime/scheduled-task-order";
import type { EnvironmentId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { useGT } from "gt-react";
import { GripVerticalIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useLocalStorage } from "../../../hooks/useLocalStorage";

export function T4SortableScheduledTaskList({
  environmentId,
  allTasks,
  visibleTasks,
  renderRow,
}: {
  readonly environmentId: EnvironmentId;
  readonly allTasks: readonly ScheduledTask[];
  readonly visibleTasks: readonly ScheduledTask[];
  readonly renderRow: (
    task: ScheduledTask,
    dragHandle: ReactNode,
  ) => ReactNode;
}) {
  const gt = useGT();
  const [keyboardAnnouncement, setKeyboardAnnouncement] = useState("");
  const [savedOrder, setSavedOrder] = useLocalStorage(
    `t3code:scheduled-task-order:${environmentId}`,
    [],
    ScheduledTaskOrder,
  );
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const visibleIds = new Set(visibleTasks.map((task) => task.id));
  const tasks = orderScheduledTasks(visibleTasks, savedOrder);
  const announcePosition = (title: string, index: number) =>
    gt`${{ title }}, position ${{ position: index + 1 }} of ${{ count: tasks.length }}.`;
  const move = (from: ScheduledTaskId, to: ScheduledTaskId) => {
    setSavedOrder(
      (current) =>
        moveScheduledTask(orderScheduledTasks(allTasks, current), visibleIds, from, to) ?? current,
    );
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const from = tasks.find((task) => task.id === active.id);
    const to = tasks.find((task) => task.id === over?.id);
    if (from && to && from !== to) move(from.id, to.id);
  };
  const reorderable = tasks.length > 1;
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToVerticalAxis, restrictToParentElement]}
      onDragEnd={onDragEnd}
      accessibility={{
        announcements: {
          onDragStart: ({ active }) => {
            const index = tasks.findIndex((task) => task.id === active.id);
            const task = tasks[index];
            return task ? announcePosition(task.title, index) : undefined;
          },
          onDragOver: ({ active, over }) => {
            const task = tasks.find((task) => task.id === active.id);
            const index = tasks.findIndex((task) => task.id === over?.id);
            return task && index >= 0 ? announcePosition(task.title, index) : undefined;
          },
          onDragEnd: ({ over }) => (over ? undefined : gt`Reorder canceled.`),
          onDragCancel: () => gt`Reorder canceled.`,
        },
        screenReaderInstructions: {
          draggable: gt`Use the Up and Down arrow keys to move this task.`,
        },
      }}
    >
      <SortableContext items={tasks.map((task) => task.id)} strategy={verticalListSortingStrategy}>
        <div className="divide-y divide-border/50">
          {tasks.map((task, index) => (
            <T4SortableScheduledTaskItem
              key={task.id}
              task={task}
              reorderable={reorderable}
              onStep={(step) => {
                const target = tasks[index + step];
                if (!target) return;
                move(task.id, target.id);
                setKeyboardAnnouncement(announcePosition(task.title, index + step));
              }}
              renderRow={renderRow}
            />
          ))}
        </div>
      </SortableContext>
      <div role="status" aria-atomic="true" className="sr-only">
        {keyboardAnnouncement}
      </div>
    </DndContext>
  );
}

function T4SortableScheduledTaskItem({
  task,
  reorderable,
  onStep,
  renderRow,
}: {
  readonly task: ScheduledTask;
  readonly reorderable: boolean;
  readonly onStep: (step: -1 | 1) => void;
  readonly renderRow: (task: ScheduledTask, dragHandle: ReactNode) => ReactNode;
}) {
  const gt = useGT();
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: task.id, disabled: !reorderable });

  const dragHandle = reorderable ? (
    <button
      type="button"
      ref={setActivatorNodeRef}
      {...attributes}
      {...listeners}
      aria-roledescription={undefined}
      aria-label={gt`Reorder ${{ item: task.title }}`}
      aria-keyshortcuts="ArrowUp ArrowDown"
      onKeyDown={(event) => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        const handle = event.currentTarget;
        flushSync(() => onStep(event.key === "ArrowUp" ? -1 : 1));
        handle.focus();
      }}
      className="flex size-8 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground/70 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:cursor-grabbing"
    >
      <GripVerticalIcon className="size-4" />
    </button>
  ) : null;

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={isDragging ? "relative z-10 rounded-xl bg-card shadow-md" : undefined}
    >
      {renderRow(task, dragHandle)}
    </div>
  );
}
