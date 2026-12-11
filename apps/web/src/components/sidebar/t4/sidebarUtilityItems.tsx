import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { KanbanIcon, ListTodoIcon } from "lucide-react";
import type { ReactNode } from "react";

import { shortcutLabelForCommand } from "../../../keybindings";
import { useProjectTodosSupported } from "../../../state/environments";
import { primaryServerKeybindingsAtom } from "../../../state/server";

/** Task board and project todos utility buttons, plus every utility button's shortcut label. */
export function useT4SidebarUtility(closeMobileSidebar: () => void) {
  const gt = useGT();
  const navigate = useNavigate();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const projectTodosSupported = useProjectTodosSupported();
  const items: Array<{
    readonly key: string;
    readonly icon: ReactNode;
    readonly label: string;
    readonly shortcutLabel: string | null;
    readonly onClick: () => void;
  }> = [
    {
      key: "board",
      icon: <KanbanIcon />,
      label: gt`Task board`,
      shortcutLabel: shortcutLabelForCommand(keybindings, "board.open"),
      onClick: () => {
        closeMobileSidebar();
        void navigate({ to: "/board" });
      },
    },
  ];
  if (projectTodosSupported) {
    items.push({
      key: "todos",
      icon: <ListTodoIcon />,
      label: gt`Project todos`,
      shortcutLabel: shortcutLabelForCommand(keybindings, "todos.open"),
      onClick: () => {
        closeMobileSidebar();
        void navigate({ to: "/todos" });
      },
    });
  }
  return {
    items,
    shortcuts: {
      settings: shortcutLabelForCommand(keybindings, "settings.open"),
      pullRequests: shortcutLabelForCommand(keybindings, "pullRequests.open"),
      issues: shortcutLabelForCommand(keybindings, "issues.open"),
      usage: shortcutLabelForCommand(keybindings, "usage.open"),
    },
  };
}
