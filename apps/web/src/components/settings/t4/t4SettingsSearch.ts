import { msg } from "gt-react";
import type { SettingsSearchItem } from "../settingsSearch";

export const T4_EXCLUDED_SETTINGS_ROW_IDS: ReadonlySet<string> = new Set([
  "navigation-entries",
  "read-aloud",
  "telemetry-export",
  "mcp-url",
]);

export const T4_SETTINGS_ROWS = [
  {
    id: "fallback-available-accounts",
    title: msg("Switch to an account with usage left"),
    to: "/settings/threads",
    scope: "environment-defaults",
    searchTerms: [msg("automatic account provider out of usage limit new threads")],
    environmentOnly: true,
  },
  {
    id: "agent-usage-limits",
    title: msg("Agents see usage limits"),
    to: "/settings/threads",
    searchTerms: [msg("usage quota rate limit remaining delegate subagent mcp")],
  },
  {
    id: "switch-to-fallback-on-usage-limits",
    title: msg("Switch to fallback model on usage limits"),
    to: "/settings/threads",
    searchTerms: [msg("usage quota rate limit fallback switch provider agent auto restore reset")],
  },
  {
    id: "working-shelf-position",
    title: msg("Working section position"),
    to: "/settings/general",
    searchTerms: [msg("top bottom running working threads sidebar position order")],
  },
  {
    id: "remember-project-model-and-mode",
    title: msg("Remember model & mode per project"),
    to: "/settings/general",
    searchTerms: [msg("remember last model provider mode plan full access per project new thread")],
  },
  {
    id: "menu-bar-icon",
    title: msg("Menu bar icon"),
    to: "/settings/general",
    desktopOnly: true,
    macOnly: true,
    searchTerms: [msg("macOS tray status bar top menu bar icon working count")],
  },
  {
    id: "mention-menu-threads",
    title: msg("@ mention threads"),
    to: "/settings/chat",
    searchTerms: [msg("at mention @ menu threads sessions recent search composer")],
  },
  {
    id: "mention-menu-machines",
    title: msg("@ mention machines"),
    to: "/settings/chat",
    searchTerms: [msg("at mention @ menu machines environments linked search composer")],
  },
  {
    id: "mention-menu-models",
    title: msg("@ mention models"),
    to: "/settings/chat",
    searchTerms: [msg("at mention @ menu models favorites search all composer")],
  },
  {
    id: "mention-menu-files",
    title: msg("@ mention workspace files"),
    to: "/settings/chat",
    searchTerms: [msg("at mention @ menu files folders workspace search composer")],
  },
  {
    id: "server-auto-update",
    title: msg("Background server auto-update"),
    to: "/settings/maintenance",
    scope: "environment-defaults",
    searchTerms: [
      msg("headless linux service auto update idle interval frequency terminal boot-service"),
    ],
  },
  {
    id: "history-swipe-navigation",
    title: msg("Swipe to navigate"),
    to: "/settings/general",
    searchTerms: [
      msg(
        "two-finger horizontal trackpad gesture mouse wheel back forward thread history navigation",
      ),
    ],
    desktopOnly: true,
    macOnly: true,
  },
  {
    id: "wheel-zoom",
    title: msg("Scroll-wheel zoom"),
    to: "/settings/general",
    searchTerms: [
      msg("zoom mouse wheel scroll command cmd ctrl pinch trackpad accidental magnification"),
    ],
  },
  {
    id: "agent-message-sender-note",
    title: msg("Agent message sender note"),
    to: "/settings/threads",
    scope: "environment-defaults",
    searchTerms: [
      msg(
        "mcp tool cross thread scheduled prompt prefix sender notice treat as user custom device client remote source",
      ),
    ],
  },
  {
    id: "auto-update-mode",
    title: msg("Automatic updates"),
    to: "/settings/about",
    searchTerms: [msg("auto download install silent idle schedule notify manual upgrade")],
    desktopOnly: true,
  },
  {
    id: "custom-relay-url",
    title: msg("Self-hosted relay"),
    to: "/settings/connections",
    searchTerms: [
      msg(
        "custom relay url clerk oauth latency ping self hosted server t3 connect tunnel origin https",
      ),
    ],
  },
  {
    id: "tailscale-direct",
    title: msg("Tailscale direct access"),
    to: "/settings/access",
    targetId: "connections-environment",
    searchTerms: [msg("tailnet direct ipv4 low latency linked environments peer fallback")],
    desktopOnly: true,
    localBackendManagementOnly: true,
  },
  {
    id: "tailscale-sign-in",
    title: msg("Tailscale sign-in"),
    to: "/settings/access",
    targetId: "connections-environment",
    searchTerms: ["tailnet no pairing code own devices phone port 3773 block"],
    desktopOnly: true,
    localBackendManagementOnly: true,
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;
