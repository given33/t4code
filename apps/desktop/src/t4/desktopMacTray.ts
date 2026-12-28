import type { DesktopTrayState } from "@t3tools/contracts/ipc";
import * as Electron from "electron";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";

// macOS Menu Bar HIG template image: 22x18 pt (12.6 pt optical cap height, optically kerned T4, lifted 0.5pt to match macOS menu bar baseline).
const T4_TRAY_TEMPLATE_1X_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAABYAAAASCAYAAABfJS4tAAAAAXNSR0IArs4c6QAAADhlWElmTU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAAqACAAQAAAABAAAAFqADAAQAAAABAAAAEgAAAADKabegAAABEklEQVQ4EWNgGGqAEehgSSDeTKTD9wHVlSGp7QGyHaD8C0A6BcoGUwpA8j+ReA1YB4QoRdNzGEmOgQXI+QTEU5AERYDsCCj/CZDegCQHchUIBANxJ5hFAqEHVAvzwW4s+syAYt+gav4iqUVxMRMWjfiE5IGSm4CYE4j/AXE5EGMFpBjMDzRhKxCLQ00qANI4I51Yg0FxAYo4baihk4E0COMEIA3EgH6gIheowntAejsQuwGxLFQMRAkAMUgMBA5BKFQSW+SdASqBRSgxtAKxQYFqNRE8YoPCA2gWKxbzVIBiMG+fArIDoGpeEWvwGyyGgoT4kMR/AdnPYXxsBn8HSp6FKrgNU4iD/oGk9iYONSNdGACbT0Vf3zdWxAAAAABJRU5ErkJggg==";

const T4_TRAY_TEMPLATE_2X_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAACwAAAAkCAYAAADy19hsAAAAAXNSR0IArs4c6QAAADhlWElmTU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAAqACAAQAAAABAAAALKADAAQAAAABAAAAJAAAAADv1o5YAAAB3UlEQVRYCe1XTSuFQRS+5GOpKBtLX//ARj7K1sIOSX6DZHmVBWVhQyxE/AOE/AYkd4vugoSyxsrHc/LObZp7Zsa878yrmzl1mjPPOXPOc0/z8d5CIUrsQG13oC6h34NxLsBP2UbOC03eRuBL0BbGfwrsgMEr0DCsrwA6WalQbewZ6i1Xh/8g9TpHYLyI/DNpavwFYer6YhqytCZvwv2ouQsVZ4c4OElDEn2Gsdewcgy+Fca/CmyLwQX0JAyMXdBDaLOEOZuC8DtW3hhWy4XlsBfLOhHbCuME2iaAtGMeW6IJ5PahdHWq8qYCtnkehOkuHmSIPAKbZ3AjFJrwAqpPMwxegY1CHxifEQpJeAqVuevrE/gE9MrITOMMRXgA9XY0NWeBH2t8VjgE4W5UpUPGXV/rwNesrAwBvgnTtaW7vqir1N1M4pOwuL6ow6rQfqUn+UN1uM7Fw+G6josvAqS9ywk9StwB7OSCgY1A6RWVZROTsk/C7XJ2xR5X5rZpHwJIZTnCpOxzS8jJg9mRcLDWJol97mH6f2b61OR+yxBA9XBRHH0zb5AhyTXZPgnfIx+pi3Rogp+BX3K+uIe5rvjEaq7Dv93Dt+gSd6BKGbt3p8l7njFvXB47EDvwbzvwDZThU34taYsxAAAAAElFTkSuQmCC";

const T4_TRAY_TEMPLATE_3X_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAEIAAAA2CAYAAABz508/AAAAAXNSR0IArs4c6QAAADhlWElmTU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAAqACAAQAAAABAAAAQqADAAQAAAABAAAANgAAAADHN+UiAAACnklEQVRoBe2Yu0skQRDGfT+iU/ARqol4FxqIYqJiImii+IwWuX/ASEQTETExEA0UMfCRaqB4t6LpcSAId4KRoa/A7O40O+/8SmfdWZjZKnd7Z3qgGort6f6m++vf9mz1bF6eFiWgBJSAElACUgL5LmEj6h2u6zCqG5j0n3DiKuj6Bdo4NNcC3Zskhtr/kKPkzU36Sim6vwm99qQf6rW3QCKyTEO7eBPRbtJXFEHMAcCISQg0VtRAxOB5moybLlEC0YnFr5sGkBgvKiCaYHgPUZwwbvqzyDXgLeonrmuuSum2jhGdov83o3F3e6XOagi+ICrdQpvqizDDpdvmLA2X4f7vgnnS+Yh8+qQ0uYVoQ+S82PwbMY/VD+WcgDOBrSDG4W9KAOFeoBFJbATRBedrAvdfoVkS6EQS20B8hGtJmjyHbhjxV7RKgcgmEDXwS2mygvF9h/5exAOje1e3LSAoTe4jGhj3j+gnCDeM7t3dNoCgNLmNaGXc02GLXrZ+MLqMum0AsQDngwL3E9AcCnQZScIG8RmuJwXOV6BZFugyloQJohuuVwXOaRfQbshpCQvEJ6xqF+F+6fNa6E80jiKevDpNtoUBohYLoDT5gVkIvQ0bT5N+cwYNohxGDhD1foacdjojEASCEUjhtqZpE2MYsEUwKJ0YdwS6aoGGfof++Ohm0E7nF/YZ9bk/4+ZC4Z10uuROmMKh0v55VJkYJOhHIzGvdZ8KwvlKFISCSH06dUc4PIJOn0eYty/1u8jqagB3x5gRZtF/5qOhk+tLCRrEFWalMFXoHy2unEIQ50T6aDiEFISCSH1YdEfojtAdkUrAucomfdI/TJeeoyYbTabK5KjJ2jGqv5KXnrULz1ZtVAJKQAkoASWgBJSAEjBL4BmD0oM38AUkCwAAAABJRU5ErkJggg==";

export const DEFAULT_T4_TRAY_STATE: DesktopTrayState = {
  enabled: true,
  workingCount: 0,
  attentionCount: 0,
  activeCount: 0,
  threads: [],
};

export function createT4MacTrayTemplateImage(): Electron.NativeImage {
  const image = Electron.nativeImage.createEmpty();
  image.addRepresentation({
    scaleFactor: 1,
    width: 22,
    height: 18,
    buffer: Buffer.from(T4_TRAY_TEMPLATE_1X_BASE64, "base64"),
  });
  image.addRepresentation({
    scaleFactor: 2,
    width: 44,
    height: 36,
    buffer: Buffer.from(T4_TRAY_TEMPLATE_2X_BASE64, "base64"),
  });
  image.addRepresentation({
    scaleFactor: 3,
    width: 66,
    height: 54,
    buffer: Buffer.from(T4_TRAY_TEMPLATE_3X_BASE64, "base64"),
  });
  image.setTemplateImage(true);
  return image;
}

export function formatT4TrayTitle(state: DesktopTrayState): string {
  if (state.workingCount === 0 && state.attentionCount === 0) return "";
  if (state.workingCount > 0 && state.attentionCount > 0) {
    return ` ${state.workingCount} / !${state.attentionCount}`;
  }
  if (state.attentionCount > 0) {
    return ` !${state.attentionCount}`;
  }
  return ` ${state.workingCount}`;
}

function truncateMenuLabel(value: string, maxLength = 52): string {
  const normalized = value.replace(/\s+/gu, " ").trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength - 1)}…`;
}

export function isTrayAlive(target: Electron.Tray | null): target is Electron.Tray {
  return target !== null && (typeof target.isDestroyed !== "function" || !target.isDestroyed());
}

export function buildT4TrayMenuTemplate(input: {
  readonly state: DesktopTrayState;
  readonly displayName: string;
  readonly dispatchAction: (action: string) => void;
  readonly activateApp: () => void;
  readonly quitApp: () => void;
}): Electron.MenuItemConstructorOptions[] {
  const { state, displayName, dispatchAction, activateApp, quitApp } = input;
  const statusSummary =
    state.workingCount === 0 && state.attentionCount === 0
      ? m(msg`${{ appName: displayName }}: Idle`)
      : [
          state.workingCount > 0
            ? m(msg`${{ count: String(state.workingCount) }} working`)
            : null,
          state.attentionCount > 0
            ? m(msg`${{ count: String(state.attentionCount) }} waiting`)
            : null,
        ]
          .filter((part): part is string => part !== null)
          .join(" / ");

  const menuTemplate: Electron.MenuItemConstructorOptions[] = [
    {
      label: statusSummary,
      enabled: false,
    },
  ];

  if (state.threads.length > 0) {
    menuTemplate.push({ type: "separator" });
    for (const thread of state.threads) {
      const prefix =
        thread.status === "attention" ? "!" : thread.status === "working" ? "●" : "○";
      const meta = [thread.projectName, thread.environmentLabel].filter(Boolean).join(" / ");
      const title = truncateMenuLabel(thread.title || m(msg("Untitled thread")), 42);
      const label = meta
        ? `${prefix} ${title}  (${truncateMenuLabel(meta, 24)})`
        : `${prefix} ${title}`;
      menuTemplate.push({
        label,
        click: () =>
          dispatchAction(
            `tray:open-thread:${encodeURIComponent(thread.environmentId)}:${encodeURIComponent(thread.threadId)}`,
          ),
      });
    }
  }

  menuTemplate.push(
    { type: "separator" },
    {
      label: m(msg`Open ${{ appName: displayName }}`),
      click: activateApp,
    },
    {
      label: m(msg("Task board")),
      click: () => dispatchAction("open-board"),
    },
    {
      label: m(msg("New thread")),
      click: () => dispatchAction("new-thread"),
    },
    {
      label: m(msg("Usage")),
      click: () => dispatchAction("open-usage"),
    },
    {
      label: m(msg("Settings...")),
      click: () => dispatchAction("open-settings"),
    },
    { type: "separator" },
    {
      label: m(msg`Quit ${{ appName: displayName }}`),
      click: quitApp,
    },
  );

  return menuTemplate;
}
