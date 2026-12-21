import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { BotIcon, KanbanIcon, ListTodoIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useBotSheetStore } from "~/components/t4/bots/botSheetStore";
import { isMacPlatform } from "~/lib/utils";
import { useScopedBotsIndex } from "~/state/proactiveBots";
import { shortcutLabelForCommand } from "../../../keybindings";
import { useProjectTodosSupported } from "../../../state/environments";
import { primaryServerKeybindingsAtom } from "../../../state/server";

/** Bots filter toggle (placed immediately right of Settings), task board, project todos, and shortcuts. */
export function useT4SidebarUtility(closeMobileSidebar: () => void) {
  const gt = useGT();
  const navigate = useNavigate();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const projectTodosSupported = useProjectTodosSupported();
  const sidebarBotsOnlyFilter = useBotSheetStore((state) => state.sidebarBotsOnlyFilter);
  const toggleSidebarBotsOnlyFilter = useBotSheetStore(
    (state) => state.toggleSidebarBotsOnlyFilter,
  );
  const { actionableCount } = useScopedBotsIndex();
  const botsShortcut = isMacPlatform(typeof navigator === "undefined" ? "" : navigator.platform)
    ? "⌘⇧B"
    : "Ctrl+Shift+B";

  const items: Array<{
    readonly key: string;
    readonly icon: ReactNode;
    readonly label: string;
    readonly shortcutLabel: string | null;
    readonly isActive?: boolean;
    readonly onClick: () => void;
  }> = [
    {
      key: "bots",
      icon: (
        <>
          <BotIcon />
          {actionableCount > 0 ? (
            <span
              aria-hidden
              className="absolute right-1 top-1 size-2 rounded-full bg-warning ring-2 ring-sidebar"
            />
          ) : null}
        </>
      ),
      label: sidebarBotsOnlyFilter ? gt`Show all sessions & Bots` : gt`Filter specialists (Bots)`,
      shortcutLabel: botsShortcut,
      isActive: sidebarBotsOnlyFilter,
      onClick: () => {
        toggleSidebarBotsOnlyFilter();
      },
    },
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
