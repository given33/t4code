<p align="center">
  <img src="./assets/prod/t3-black-web-icon-192x192.png" width="80" height="80" alt="T4 Code logo" />
</p>

<h1 align="center">T4 Code</h1>

<p align="center">
  Everything in <a href="https://github.com/pingdotgg/t3code">T3 Code</a>, plus UI refinements, workflow automation, self-hosted Google Relay auth, and zero telemetry.
</p>

<p align="center">
  <a href="https://github.com/imetn/t4code/releases"><strong>Releases</strong></a> ·
  <a href="./docs/t4-relay-and-auth.md"><strong>Relay &amp; Auth</strong></a> ·
  <a href="./T4_CUSTOMIZATIONS.md">Customizations</a> ·
  <a href="./docs/README.md">Docs</a> ·
  <a href="https://github.com/pingdotgg/t3code">Upstream</a>
</p>

<p align="center">
  <em>Unofficial fork based on the MIT-licensed T3 Code source code. Not affiliated with, endorsed by, or maintained by T3 Tools, Inc.</em>
</p>

---

T4 Code tracks upstream [T3 Code](https://github.com/pingdotgg/t3code) and shares `~/.t3` userdata, so existing projects, threads, and provider logins carry over directly.

## What's different in T4 Code

### Interface and workflow

- Reworked model picker across web, desktop, and mobile with provider tabs, synced favorites, and a capsule reasoning slider.
- Task Board (`/board`) with draggable columns and split-pane chat, standalone popout thread windows, and a per-project Todos view (`/todos`) with calendar, timeline, and MCP tools.
- Sidebar environment filter chips, a top Working section, customizable utility shortcuts, and configurable `@` mention menus.
- Right-sidebar context breakdown (token budget, MCP tools, memory, skills), unified Lineage & Side Chats section (surfacing active or unread side chats while folding read history), inline connector controls, and real-time 5-second non-blocking Machine Load telemetry (CPU, memory, disk).
- Mobile improvements including an Apple-HIG Environments view with live hardware telemetry, responsive connection map, native `libghostty-vt` iOS terminal, custom thread rows, stacked multi-photo decks, and iOS usage widgets.

### Agent orchestration and reliability

- Cross-thread handoffs (`t4_thread_dispatch`) and zero-token GitHub Actions CI watches (`t4_ci_watch`) that wake the waiting thread when work finishes or blocks, with live wait indicators and one-click unwatch across desktop and mobile.
- Non-interactive runtime defaults and a command stall watchdog that catches hung interactive prompts before runs get stuck.
- Cross-device composer draft sync, image and file-preview quoting (with smart side-chat actions), unified agent CLI update checks, and agent sender notices disabled by default.

### Accounts, remote access, and privacy

- **No account required for local or direct remote use**: local workspaces, LAN connections, and Tailscale / HTTPS direct access work out of the box with zero sign-in.
- **Self-hosted Relay with built-in Google OAuth (no Clerk required)**: deploy [`infra/relay/src/standalone.ts`](./infra/relay/src/standalone.ts) on your own server and switch Desktop, Web, Mobile, or CLI to your Relay URL at runtime.
- Compact two-column Usage Limits with pace curves, custom provider ordering, per-window filtering, and optional Magpie quota source support.
- Zero telemetry or analytics, close-to-tray background runs on desktop, and automatic updates for both the desktop app and headless boot services.

See [T4_CUSTOMIZATIONS.md](./T4_CUSTOMIZATIONS.md) for the full manifest of fork changes.

## Install

Prebuilt desktop installers (signed & notarized macOS Apple Silicon `.dmg`, Windows `x64` `.exe`) and standalone Linux (`x64`, `arm64`) CLI archives are published on [GitHub Releases](https://github.com/imetn/t4code/releases).

## Accounts & Self-Hosted Relay (T4 Connect)

[Docker Compose setup](./docs/t4-relay-and-auth.md#docker-compose-on-a-small-vps) / [中文自建指南](./docs/t4-relay-and-auth.zh.md)

- **Local / LAN / Tailscale direct**: No account or Relay server is required. Pair remote machines directly in **Settings → Environments**.
- **[Google devices](./docs/t4-relay-and-auth.md#google-devices)** lets you find computers you added to your Google account, without a Relay. Builds with this option still require a reachable address and normal pairing.
- **T4 Connect** provides cloud linking and managed tunnel fallback. Some prebuilt binaries use an allowlisted private Relay. To use T4 Connect with your own account, deploy your own Relay and set its URL at runtime in **Settings → Environments** (Desktop/Web), **Settings → T4 Account → Relay server URL** (Mobile), or via `T3CODE_RELAY_URL` (CLI) — no rebuild needed.

For the complete setup guide — including Google OAuth configuration, PostgreSQL environment variables, multi-email / Clerk migration via `T4_AUTH_IDENTITY_MAP`, and headless CLI login (`t3 connect login`) — see **[docs/t4-relay-and-auth.md](./docs/t4-relay-and-auth.md)**.

## Build from source

Requires [Vite+](https://viteplus.dev/guide/) (`vp`), which manages the pinned Node.js version.

```bash
vp i
vp run dev
```

Common build tasks:

```bash
vp run dist:desktop:dmg:arm64   # macOS desktop app (.dmg)
vp run dist:desktop:win:x64     # Windows installer (.exe)
vp run icons:check              # Verify brand icons
```

To pin a custom source build to your own self-hosted Relay with Clerk disabled:

```bash
T3CODE_RELAY_URL="https://relay.example.com" T4_AUTH_DISABLE_CLERK=1 vp run dist:desktop:dmg:arm64
```

See [docs/operations/00_development.md](./docs/operations/00_development.md) for dev server options, mobile builds, and tests.

## Attribution and license

T4 Code is an unofficial derivative project based on the [T3 Code](https://github.com/pingdotgg/t3code) open-source codebase. Source code remains under the [MIT License](./LICENSE). All T3 Tools trademarks, logos, and official branding have been replaced with independent T4 Code assets (see [TRADEMARK.md](./TRADEMARK.md)).
