import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { KanbanIcon, ListTodoIcon, PuzzleIcon } from "lucide-react";
import { create } from "zustand";

import { useEnvironments, usePluginsSupported } from "../../state/environments";
import { type CommandPaletteActionItem, ITEM_ICON_CLASS } from "../CommandPalette.logic";
import { QuickTodoCaptureDialog } from "./todo/ProjectTodosSheet";

interface QuickTodoTarget {
  readonly environmentId: EnvironmentId | null;
  readonly projectId: ProjectId | null;
  readonly sourceThreadId: ThreadId | null;
}

const useQuickTodoCaptureStore = create<{
  readonly open: boolean;
  readonly target: QuickTodoTarget;
}>(() => ({
  open: false,
  target: { environmentId: null, projectId: null, sourceThreadId: null },
}));

export function QuickTodoCaptureHost() {
  const { open, target } = useQuickTodoCaptureStore();
  return (
    <QuickTodoCaptureDialog
      open={open}
      onOpenChange={(next) => useQuickTodoCaptureStore.setState({ open: next })}
      defaultEnvironmentId={target.environmentId}
      defaultProjectId={target.projectId}
      sourceThreadId={target.sourceThreadId}
    />
  );
}

export function useT4CommandPaletteActions(input: {
  readonly quickTodoTarget: QuickTodoTarget;
  readonly closePalette: () => void;
}): CommandPaletteActionItem[] {
  const gt = useGT();
  const navigate = useNavigate();
  const pluginsSupported = usePluginsSupported();
  const { environments } = useEnvironments();
  const items: CommandPaletteActionItem[] = [
    {
      kind: "action",
      value: "action:task-board",
      searchTerms: ["board", "kanban", "tasks", "task board", "orca", "overview", "status"],
      title: gt`Open task board`,
      icon: <KanbanIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "board.open",
      run: async () => {
        await navigate({ to: "/board" });
      },
    },
  ];
  const projectTodosSupported = environments.some(
    (environment) => environment.serverConfig?.environment.capabilities.projectTodos === true,
  );
  if (!projectTodosSupported) return items;
  items.push({
    kind: "action",
    value: "action:open-project-todos",
    searchTerms: [
      "todo",
      "todos",
      "daily review",
      "review",
      "memory",
      "backlog",
      "待办",
      "每日回顾",
      "复盘",
    ],
    title: gt`Open project todos`,
    icon: <ListTodoIcon className={ITEM_ICON_CLASS} />,
    shortcutCommand: "todos.open",
    run: async () => {
      await navigate({ to: "/todos" });
    },
  });
  if (pluginsSupported) {
    items.push({
      kind: "action",
      value: "action:open-plugin-center",
      searchTerms: [
        "plugin",
        "plugins",
        "extension",
        "extensions",
        "feishu",
        "lark",
        "插件",
        "插件中心",
      ],
      title: gt`Open Plugin Center`,
      icon: <PuzzleIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await navigate({ to: "/settings/plugins" });
      },
    });
  }
  items.push({
    kind: "action",
    value: "action:quick-project-todo",
    searchTerms: ["todo", "todos", "memory", "note", "idea", "backlog", "capture", "待办", "备忘"],
    title: gt`Quick capture project todo`,
    icon: <ListTodoIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      input.closePalette();
      useQuickTodoCaptureStore.setState({ open: true, target: input.quickTodoTarget });
    },
  });
  return items;
}
