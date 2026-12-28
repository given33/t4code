import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { AnyRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { isCommandPaletteOpen } from "../../../commandPaletteBus";
import { isElectron } from "../../../env";
import { useClientSettings, useClientSettingsHydrated } from "../../../hooks/useSettings";
import { isModelPickerOpen } from "../../../modelPickerVisibility";
import { registerCommands, registerMenuAction } from "../../../shortcuts/dispatcher";
import { HistorySwipeNavigation } from "../../HistorySwipeNavigation";
import { useBotSheetStore } from "../../t4/bots/botSheetStore";
import { closeAppModalWithRouter, getMainAppHref, isSidebarUtilityPage } from "../mainAppLocation";

function isUtilityEscapeBlockedTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (
    target.closest(
      '[role="dialog"], [role="alertdialog"], [role="menu"], [data-slot="popover-popup"], [data-slot="sheet-popup"], [data-keybinding-capture]',
    ) !== null
  ) {
    return true;
  }
  if (target.closest('textarea, select, [contenteditable="true"]') !== null) return true;
  const input = target.closest("input");
  if (
    input !== null &&
    input.type !== "button" &&
    input.type !== "submit" &&
    input.type !== "checkbox" &&
    input.type !== "radio"
  ) {
    return input.value.length > 0;
  }
  return false;
}

// Escape leaves any sidebar utility page back to the main chat view when no inner
// dialog, sheet, split view, sweep, or non-empty input claimed it.
function registerUtilityPageEscapeCommand(router: AnyRouter): () => void {
  return registerCommands(
    {},
    {
      observe: (event, consumed) => {
        if (
          consumed ||
          event.defaultPrevented ||
          event.repeat ||
          event.isComposing ||
          event.keyCode === 229 ||
          event.key !== "Escape"
        ) {
          return;
        }
        if (isCommandPaletteOpen() || isModelPickerOpen()) return;
        if (!isSidebarUtilityPage(router.state.location.pathname)) return;
        if (isUtilityEscapeBlockedTarget(event.target)) return;
        event.preventDefault();
        const activeElement = document.activeElement;
        if (activeElement instanceof HTMLElement) activeElement.blur();
        void router.navigate({ href: getMainAppHref() });
      },
    },
  );
}

export function registerSidebarNavigationCommands(router: AnyRouter) {
  return [
    registerUtilityPageEscapeCommand(router),
    registerMenuAction("open-settings", () => {
      if (/^\/settings(\/|$)/.test(router.state.location.pathname)) {
        void closeAppModalWithRouter(router);
        return;
      }
      void router.navigate({ to: "/settings" });
    }),
    registerMenuAction("open-board", () => {
      if (router.state.location.pathname !== "/board") void router.navigate({ to: "/board" });
    }),
    registerMenuAction("open-usage", () => {
      if (router.state.location.pathname !== "/usage") void router.navigate({ to: "/usage" });
    }),
    registerMenuAction("new-thread", () => {
      void router.navigate({ to: "/new" });
    }),
    ...(typeof window !== "undefined" && typeof window.desktopBridge?.onMenuAction === "function"
      ? [
          window.desktopBridge.onMenuAction((action) => {
            if (!action.startsWith("tray:open-thread:")) return;
            const parts = action.slice("tray:open-thread:".length).split(":");
            if (parts.length !== 2) return;
            const environmentId = decodeURIComponent(parts[0] ?? "");
            const threadId = decodeURIComponent(parts[1] ?? "");
            if (!environmentId || !threadId) return;
            void router.navigate({
              to: "/$environmentId/$threadId",
              params: { environmentId, threadId },
            });
          }),
        ]
      : []),
  ];
}

export function handleSidebarBotShortcut(
  event: KeyboardEvent,
  isSidebarVisible: boolean,
  toggleSidebar: () => void,
) {
  if (
    (event.metaKey || event.ctrlKey) &&
    event.shiftKey &&
    !event.altKey &&
    event.key.toLowerCase() === "b"
  ) {
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return true;
    if (!isSidebarVisible) toggleSidebar();
    window.requestAnimationFrame(() => {
      const dock = document.querySelector<HTMLElement>("[data-bot-dock]");
      const target =
        dock?.querySelector<HTMLElement>("[aria-current=true]") ??
        dock?.querySelector<HTMLElement>("button:not(:disabled)");
      if (target) {
        target.focus();
        return;
      }
      const host = document.querySelector<HTMLElement>("[data-bot-hire-environment]")?.dataset
        .botHireEnvironment;
      if (host) useBotSheetStore.getState().openHireDialog(EnvironmentId.make(host));
    });
    return true;
  }
  return false;
}

function BrowserWheelZoomGuard() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers and cleans up the window wheel listener while scroll-wheel zoom is disabled
  useEffect(() => {
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey || event.defaultPrevented) return;
      event.preventDefault();
    };
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => window.removeEventListener("wheel", onWheel);
  }, []);
  return null;
}

export function SidebarNavigationGestures() {
  const historySwipeNavigation = useClientSettings((settings) => settings.historySwipeNavigation);
  const wheelZoomEnabled = useClientSettings((settings) => settings.wheelZoomEnabled);
  const settingsHydrated = useClientSettingsHydrated();
  if (isElectron)
    return settingsHydrated && historySwipeNavigation ? <HistorySwipeNavigation /> : null;
  return wheelZoomEnabled ? null : <BrowserWheelZoomGuard />;
}
