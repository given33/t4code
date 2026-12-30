# T4 Code Customizations & Locked Features

> **Single source of truth for T4 Code (`imetn/t4code`) fork customizations.**
>
> Every module listed below has been designed, verified, and finalized (`Locked`) for T4 Code.
> Upstream (`pingdotgg/t3code`) fixes and features are welcome, while keeping locked behaviors intact across merges, cherry-picks, and refactors.
> **Targeted lookup:** Run `vp run check:t4-locks` or search by path / `<!-- t4-lock: <id> -->` to read only the sections relevant to your diff.

## Fork Merge & Release Protocol

1. **Protect locked behavior by default.**
   - Before merging or porting any upstream PR, run `vp run check:t4-locks` (or search this file for touched paths) to see if any locked module is affected.
   - When resolving conflicts in a locked module, preserve T4 Code's finalized UI, copy, layout, and semantics and graft only the orthogonal upstream fix/feature around them.
   - If an upstream change looks genuinely better and should replace a locked T4 customization, stop and present a side-by-side comparison to the user for approval first.
2. **Release from latest `main` only.**
   - Build every macOS Desktop (`v*-t4.*`) and iOS/Android Mobile release from the latest `main` branch after all user-confirmed changes (especially confirmed UI changes) have been landed and verified on `main`, rather than from an unmerged side branch or stale commit.
3. **Keep this manifest current.**
   - Whenever the user confirms and finalizes a new custom feature or UI redesign, append or update its entry here in the same commit.

---

## Locked Modules Registry

Each entry uses `<!-- t4-lock: <id> -->` and explicit path prefixes/files so `scripts/check-t4-locks.ts` can detect touches automatically without duplicating lists.

### 1. Model Selector Redesign (Web / Desktop & Mobile)

<!-- t4-lock: model-selector -->

- **Status**: `Locked` (finalized in `4ee8ae85e6`, toolbar refinement in `521aa66f91`; web picker lives in `apps/web/src/components/chat/t4/`, mobile half-sheet isolated in `apps/mobile/src/features/threads/t4/`)
- **Surfaces**: Web, Desktop, Mobile (iOS & Android)
- **Protected Paths**:
  - `apps/web/src/components/chat/ProviderModelPicker.tsx`
  - `apps/web/src/components/settings/FavoriteModelsSection.tsx`
  - `apps/web/src/t4-overrides.css`
  - `apps/mobile/src/features/threads/MobileReasoningPowerSlider.tsx`
  - `apps/mobile/src/features/threads/ThreadSettingsSheet.tsx`
  - `apps/mobile/src/features/threads/t4/T4ThreadSettingsSheet.tsx`
  - `apps/mobile/src/features/threads/t4/T4ModelRow.shared.tsx`
  - `apps/mobile/src/features/threads/t4/T4ModelRow.tsx`
  - `apps/mobile/src/features/threads/t4/T4ModelRow.android.tsx`
  - `apps/mobile/src/features/settings/FavoriteModelsSection.tsx`
  - `apps/mobile/src/components/ComposerModelControl.tsx`
  - `apps/mobile/src/components/ComposerToolbar.tsx`
  - `apps/web/src/components/chat/t4/ComposerModelEffort.tsx`
  - `apps/web/src/components/chat/t4/ModelPickerContent.tsx`
  - `apps/web/src/components/chat/t4/ModelPickerSidebar.tsx`
  - `apps/web/src/components/chat/t4/ModelListRow.tsx`
  - `apps/mobile/src/features/threads/t4/ThreadSettingsReasoningSlider.tsx`
  - `apps/mobile/src/features/threads/t4/favoriteCatalogOrder.ts`
  - `apps/web/src/components/chat/t4/promptCache.ts`
- **Non-Negotiable Invariants**:
  - **Web / Desktop**:
    - Grounded `h-12` top horizontal provider & favorites header (`bg-accent/55 dark:bg-foreground/4`) with a recessed segmented pill rail (`bg-foreground/6`), elevated active pill (`bg-popover shadow-xs`, `text-xs font-semibold`), and grounded circular search button visually bookending the matching bottom deck; provider tab order follows the user's custom order from **Settings → Agent Providers** (`ServerSettings.providerInstanceOrder`, falling back to `t3code:provider-instance-order:<envId>` on Web/Desktop and synced across devices including Mobile `buildModelOptions`).
    - Selected model rows show a crisp checkmark and semibold label with **NO persistent gray background fill** (`selectedFill={false}`); compact `min-h-8` / `13px` row density inside a content-adaptive list (fitting short lists tightly at their exact measured height with zero dead space, and capping overflowing 9+ model lists at `314px` so the bottom peeking row sits cleanly behind a progressive soft-blur fade veil signaling scrollability). When a provider's visible models all fall into a single available `subProvider` group (`shouldFlattenSingleSubProvider`), both Web (`t4/ModelPickerContent.tsx`) and Mobile (`ThreadSettingsSheet.tsx`) auto-flatten the list without a collapsible group heading and omit the redundant trailing group subtitle on provider tabs (keeping collapsible headings for multi-backend or unavailable groups, and keeping `subProvider` labels in Search & Favorites).
    - Favorite star toggle on every model row, plus cross-provider Favorites tab ordered by `ServerSettings.favorites` with **NO drag handles or reorder controls inside the model picker popup**; cross-provider favorite model reordering lives in **Settings → Providers** (`FavoriteModelsSection.tsx`, `@dnd-kit` drag handles + arrow buttons) and syncs across devices.
    - Unified quiet bottom control deck (`bg-accent/45 dark:bg-foreground/4`) housing the slim `24px` **Capsule Reasoning Power Slider** with `18px` circular dot thumb (NOT vertical bar), airy luminous cobalt gradient, pure circular drifting white starfield dots whose density & speed scale with reasoning level (no sparkle icon or scratch lines), and **NO sparkle/star AI-slop icon** in front of the Reasoning label (even on Ultra/Max).
    - No redundant text badge next to `Reasoning` when level labels are already shown beneath the slider.
    - Compact **Standard / Fast** mode toggle positioned inline with the Reasoning header (replacing depth text labels), and extra model options (such as `Cyber Access · Standard`) share the single bottom footer row alongside the right-aligned Permissions menu (`ComposerPickerFooter`).
  - **Mobile (iOS & Android)**: isolated T4 half-sheet (`apps/mobile/src/features/threads/t4/T4ThreadSettingsSheet.tsx` + `T4ModelRow*.tsx`, hooked into `apps/mobile/src/Stack.tsx` with `detent: 0.58, maxDetent: 0.9` and `apps/mobile/src/features/settings/ScheduledTaskPickerScreens.tsx`) keeps the sliding Liquid Glass horizontal provider & Favorites tab strip (remembering `modelPickerLastTab`, supporting multi-instance `ProviderInstanceIcon` badges), horizontal swipeable pager, compact `34pt` header with inline search and SF Symbol overflow menu (`Show legacy models`, `Manage hidden models`, `Refresh models`), compact `38pt` rows with amber `#f59e0b` favorite star and immediate tap-to-apply without `Done` ceremony, and permanently pinned thumb-zone bottom deck housing the Capsule Reasoning Power Slider (`MobileReasoningPowerSlider`), inline Standard / Fast pill switcher, extra model option pills, and right-aligned Runtime permissions menu (with managed & provider runtime mode limits). Cross-provider favorites follow `ServerSettings.favorites` order via `features/threads/t4/favoriteCatalogOrder.ts`; reordering lives in **Settings → Providers** (`apps/mobile/src/features/settings/FavoriteModelsSection.tsx`).
    - Composer model pill (`ThreadComposer` + `ComposerModelControl`) displays only the provider icon (`iconOnly={!compactEditor.isExpanded}`) while the composer is empty or fits on a single compact line so the input field maximizes horizontal writing width, and automatically reveals the full active model name and reasoning effort (matching the model label's `text-foreground` color) once expanded to multi-line mode (`compactEditor.isExpanded`), while preserving the simplified mobile composer toolbar (`521aa66f91`).

### 2. Project Todos Center (`/todos`), MCP Tools & Full-Screen Calendar / Timeline

<!-- t4-lock: project-todos -->

- **Status**: `Locked` (`adbde2be0d`, `1b2de0c332`)
- **Surfaces**: Server, Contracts, Client Runtime, Web, Desktop
- **Protected Paths**:
  - `packages/contracts/src/t4/projectTodo.ts`
  - `packages/client-runtime/src/t4/projectTodos.ts`
  - `apps/server/src/t4/todo/`
  - `apps/server/src/t4/mcp/`
  - `apps/server/src/t4/persistence/`
  - `apps/web/src/components/t4/todo/`
  - `apps/web/src/state/projectTodos.ts`
  - `apps/web/src/routes/_chat.todos.tsx`
  - `apps/server/src/t4/ws/T4WsRpc.ts`
  - `apps/web/src/components/t4/commandPalette.tsx`
  - `packages/contracts/src/t4/rpc.ts`
- **Non-Negotiable Invariants**:
  - Dated todos created by an on-duty Bot or its local isolated task default to the responsible Bot. A child linking its current thread uses that same owner and retains its own source ID. Explicit links, unlinking, rescheduling, completion and archival remain authoritative.
  - Isolated per-project todos & pinned notes with dedicated MCP tools (`project_todo_list`, `project_todo_read`, `project_todo_add`, `project_todo_update`), full-screen month calendar view, timeline view, and native header integration.

### 3. Task Board (`/board`) Split-Pane Chat, Utility Shortcuts & Citation Badges

<!-- t4-lock: task-board -->

- **Status**: `Locked` (`52017e3524`, `55f2e2fc28`, `1b2de0c332`)
- **Surfaces**: Web, Desktop, Contracts, Shared
- **Protected Paths**:
  - `apps/web/src/components/board/TaskBoardPage.tsx`
  - `apps/web/src/components/board/taskBoard.logic.ts`
  - `apps/web/src/components/board/TaskBoardThreadPane.tsx`
  - `apps/web/src/components/chat/draftAssistantCitations.ts`
  - `apps/web/src/components/sidebar/SidebarChrome.tsx`
  - `apps/web/src/t4-overrides.css`
  - `apps/web/src/components/sidebar/t4/sidebarUtilityItems.tsx`
  - `apps/web/src/components/chat/t4/useBoardChatPanels.ts`
- **Non-Negotiable Invariants**:
  - Left main sidebar stays untouched (never auto-collapsed) when opening a Task Board card.
  - Whole columns on the full Task Board can be dragged horizontally by their header handle (`@dnd-kit`) to reorder them, persisted in `localStorage` (`t4code:task-board-column-order`) and mirrored in the split-view docked column tabs while preserving card drag-and-drop between Active and Settled.
  - Clicking a Task Board card keeps 1 column docked on the left (~1/4 board width with status-tinted active column tabs) rendering session cards directly with each column's semantic status color tint (`info` blue / `warning` amber / `accent` neutral / `success` emerald) on card fills, borders, and selected rings—without an outer column card wrapper or duplicate column header (while the full 4-column board view preserves tinted column card containers with `bg-card` session cards)—and turns the right 3-column area into a pure-chat split view (`ThreadDetailsPanel` / `会话详情` and right-panel sheet hidden by default on open, toggleable on demand without mutating full-view state), with clicking the already-selected card again (or pressing `Enter`/`Space` on it, clicking `All columns` / `Back to board`, or pressing `Esc`) collapsing the split view back to the full 4-column board, plus "Expand to full thread", card corner clipping fix, persistent citation badges, and provider vendor icons + friendly model names via `ProviderInstanceIcon` on each card.
  - Bottom sidebar utility icons expose customizable toggle shortcuts (`settings.open` `⌘,`, `board.open` `⌘⌥K`, `todos.open` `⌘⌥T`, `pullRequests.open` `⌘⌥P`, `issues.open` `⌘⇧I` / `Ctrl+Alt+I`, `usage.open` `⌘U`) in tooltips and Command Palette, and pressing `Esc` from any utility/modal mode (`/board`, `/todos`, `/pull-requests`, `/issues`, `/workflows`, `/settings`, `/usage`) returns cleanly to the normal chat view.

### 4. Telegram-Style Cross-Device Composer Draft Sync

<!-- t4-lock: synced-drafts -->

- **Status**: `Locked` (`7cebf14129`, `d8568a32d7`)
- **Surfaces**: Server, Contracts, Client Runtime, Web, Mobile
- **Protected Paths**:
  - `apps/server/src/t4/drafts/`
  - `apps/mobile/src/state/syncedDrafts.ts`
  - `apps/mobile/src/state/use-composer-drafts.ts`
- **Non-Negotiable Invariants**:
  - Cross-device draft sync across Web/Desktop/Mobile, local draft highlight badges, and anti-jump draft promotion (`@t3tools/client-runtime/t4/synced-drafts`): typing/deleting inside a freshly opened thread keeps it in place until switching away or viewing from another device, then promotes eligible non-working drafts after pending requests and unread results in the top shelf. Re-entering a draft preserves its position until it is cleared or sent. Manual groups and pins stay intact.

### 5. Mobile Chat Filters, PR Tab Toggle, Centered Tab Dock & Nowdex iOS Widgets

<!-- t4-lock: mobile-navigation-widgets -->

- **Status**: `Locked` (`25fc8b6449`, `d8568a32d7`, `521aa66f91`, `d4684baffd`, `e66c166e8f`)
- **Surfaces**: Mobile (iOS & Android), Native Swift Widgets
- **Protected Paths**:
  - `apps/mobile/src/features/threads/thread-list-items.tsx`
  - `apps/mobile/src/features/home/ThreadListFilters.tsx`
  - `apps/mobile/src/features/home/home-list-filter-menu.ts`
  - `apps/mobile/src/features/layout/workspace/WorkspaceNativeTabs.ios.tsx`
  - `apps/mobile/src/features/layout/workspace/WorkspaceTabDock.ios.tsx`
  - `apps/mobile/src/features/layout/workspace/WorkspaceToolbar.tsx`
  - `apps/mobile/src/features/layout/workspace/navigation-tabs.ts`
  - `apps/mobile/src/features/layout/workspace/navigation-tab-order.ts`
  - `apps/mobile/src/features/layout/workspace/workspace-tab-navigation.ts`
  - `apps/mobile/modules/t3-composer-editor/ios/T3ComposerEditorView.swift`
  - `apps/mobile/modules/t3-native-controls/ios/T3FrostedCutoutView.swift`
  - `apps/mobile/modules/t3-native-controls/ios/T3KeyboardCommandsModule.swift`
  - `apps/mobile/modules/t3-native-controls/ios/T3NativeControlsModule.swift`
  - `apps/mobile/modules/t3-native-controls/ios/T3NativeImageViewer.swift`
  - `apps/mobile/modules/t3-native-controls/ios/T3SegmentedControlView.swift`
  - `apps/mobile/modules/t3-native-controls/ios/T3SidebarTabBarView.swift`
  - `apps/mobile/modules/t3-preview-tunnel/ios/T3TunnelWebView.swift`
  - `apps/mobile/modules/t3-source-text/ios/T3SourceText.mm`
  - `apps/mobile/modules/t3-terminal/ios/T3TerminalView.swift`
  - `apps/mobile/src/widgets/subscriptionUsageSnapshot.ts`
  - `apps/mobile/plugins/withWidgetLogoAsset.cjs`
  - `apps/mobile/plugins/withWidgetMultiProviderIntent.cjs`
  - `apps/mobile/src/features/settings/t4/ScheduledTaskReorder.tsx`
  - `apps/mobile/src/widgets/t4/SubscriptionUsage.tsx`
  - `apps/web/src/components/settings/t4/useT4SettingsRestore.ts`
  - `apps/mobile/src/widgets/t4/subscriptionUsageSnapshot.ts`
  - `packages/client-runtime/src/t4/topShelves.ts`
- **Non-Negotiable Invariants**:
  - **iOS CJK localization & native system typography**: `apps/mobile/app.config.ts` declares all 10 shipped languages in `ios.infoPlist.CFBundleLocalizations` (including `"zh-Hans"`) so CoreText never falls back to Japanese Hiragino Sans under an English-only bundle. Upstream `apps/mobile/global.css` and `apps/mobile/src/lib/fontFamilies.ts` natively default iOS `DEFAULT_MOBILE_FONT_ID` to `"system"` (SF Pro + PingFang SC), while `apps/mobile/modules/t3-composer-editor/ios/T3ComposerEditorView.swift` retains `"System"` as its initial pre-prop fallback and `EnrichedMarkdownText.tsx` keeps explicit bold weights for native markdown headings/strong runs.
  - Both the Chats home screen and tablet sidebar use T3's shared thread list for grouping, ordering, search and selection, enhanced with T4's `workingShelfPosition` (`"top"` default / `"bottom"`, exposed under Settings → General → Sidebar when Working section is enabled): in top mode (`@t3tools/client-runtime/t4/top-shelves`), sections order as `Pinned` → `Completed` (pending requests and errors first, then unread completions and wakes, then promoted unsent drafts; hidden when empty, default expanded, returning visited draft-free threads to Recent/folders) → `Working` (default expanded, excluded from bottom spacer anchoring) → `Recent` (or collapsible project folders) → bottom-anchored `Snoozed` / `Settled`; in bottom mode, list ordering follows upstream. Keep the T4 additions for multi-select environment and project filters (selecting all clears the filter), one-tap reset, contextual `Needs decision` counts, Bot actions, active waits, draft indicators and worktree checks before deletion.
  - Use upstream local storage for connections and preferences. Do not automatically import, overwrite or delete old T4 iCloud backups.
  - Keep the toggleable PR tab, permanently centered iOS bottom tab dock (`WorkspaceTabDock.ios.tsx` / `T3SidebarTabBarView.swift`) sized proportionally to visible tab count on compact phones regardless of `column`/`window` placement (`Math.min(windowWidth, tabs.length * 64 + 44)`, centered inside a full-width host with native `preferredWidth` width-constraint/intrinsic-size clamping across `didMoveToWindow` and `T3TabBarVisibilityGuardView` re-hiding `RNSTabBarController`'s system `UITabBar` via `isHidden`/`alpha = 0`/`isUserInteractionEnabled = false` across tab switches and detail stack push/pop returns so 3/4/5-tab docks never stretch edge-to-edge) with **no dynamic compose circle on the bottom bar**, compact phone bottom-tab switches back to `Chats` always landing on the chat list (`workspace-tab-navigation.ts` never hijacks single-column phones into a previously visited thread detail; iPad split-view columns still preserve the remembered detail pane), and top-right Chats header (`WorkspaceToolbar.tsx`) placing **Search (`magnifyingglass`) to the left of New Session (`square.and.pencil`, pinned in the far top-right corner)**.
  - Borderless Liquid Glass multi-provider pace-aware iOS widgets (`widgets/t4/SubscriptionUsage.tsx`): Medium 2×2 flagship uses symmetrical `15pt × 15pt` borderless spacing, crisp `11.5pt semibold` provider headers with authentic brand logos (`ProviderClaude` in lifted luminous terracotta `#e07855`/`#ee8e6b`, `ProviderAntigravity` color PNG in color modes and official LobeHub `ProviderAntigravityMono` template SVG in monochrome/Clear modes) and `hourglass` reset countdown chips (showing weekly reset by default, switching to 5h refill countdown only when 5h is exhausted while weekly > 0%, and hiding non-exhausted 5h countdowns), Swiss baseline-aligned `13pt semibold` Weekly hero percentage (`monospacedDigit`) + matching `8.5pt` `%` & calm right-side secondary labels (stripping `Weekly · ` prefixes cleanly, never warning-colored), 12 rounded square tiles (`cornerRadius: 2.5` at `8.6pt` for 2/3-line providers; `cornerRadius: 2.8` at `10.6pt` optically balanced for 1-line providers) overlaid by an exact 1%-precision `ZStack` continuous pace indicator needle (`10×10` decimal positioning with zero tile displacement) paired with pure uninterrupted `3.6pt` single-hue rounded capsule secondary lines (uniform `0.78` opacity in color mode / `0.54` in monoGlass across 2-line 5h and 3-line split extra weekly + 5h with exact 1% fill and opaque mini `1.4pt × 5.8pt` overlay pace needles), Antigravity quota lines following the Usage page’s per-account selections (prefer Gemini for the primary reading, label selected Claude & GPT periods separately and honor the widget period filter), and native iOS 17+ `AppIntent` configuration (`withWidgetMultiProviderIntent.cjs`) for ordered multi-select `Providers`, `Limit period`, and 5 `Appearance` modes (`Liquid Glass` default via `.thickMaterial`, softened `Monochrome Glass` at `0.84`/`0.68`/`0.54`/`0.38` opacities, `System (Light / Dark)`, `Soft Light` Soft Fog `#f2f2f6 → #ebebf0`, and `Graphite Dark` `#26282e → #1c1e23`).

### 6. Compact 2-Column Usage Limits, Pace Curve, Provider Order & Apple HIG T4 Tray

<!-- t4-lock: usage-and-tray -->

- **Status**: `Locked` (`356d25280e`, `e66c166e8f`, `bcb0a0ea21`, `dd28dfa4c7`, `6e52b043cb`)
- **Surfaces**: Web, Desktop, Mobile
- **Protected Paths**:
  - `apps/web/src/components/usage/UsageLimitCardDetailDialog.tsx`
  - `apps/web/src/components/usage/UsageBrandIcon.tsx`
  - `apps/web/src/components/usage/useSyncedUsageLimitsDisplay.ts`
  - `apps/web/src/components/usage/usageLimitHistory.ts`
  - `apps/web/src/components/usage/usagePagePreferences.ts`
  - `apps/web/src/components/settings/ProviderSettingsPanel.tsx`
  - `apps/web/src/components/settings/providerInstanceOrder.logic.ts`
  - `apps/mobile/src/features/usage/UsageLimitCardDetailScreen.tsx`
  - `apps/mobile/src/features/usage/UsageBrandIcon.tsx`
  - `apps/mobile/src/features/usage/useSyncedUsageLimitsDisplay.ts`
  - `packages/shared/src/usageLimitsDisplay.ts`
  - `packages/shared/src/providerBrandIcons.ts`
  - `apps/desktop/src/window/DesktopTray.ts`
  - `apps/desktop/src/t4/desktopMacTray.ts`
  - `apps/web/src/components/usage/t4/UsageLimitsPooled.tsx`
  - `apps/web/src/components/usage/t4/UsageLimitsViewMode.tsx`
  - `apps/web/src/components/settings/t4/ProviderInstanceOrdering.tsx`
  - `apps/web/src/components/settings/t4/ProviderUsageLimitSourceRow.tsx`
  - `apps/mobile/src/features/usage/t4/UsageLimitsPooled.tsx`
  - `packages/shared/src/t4/usageLimits.ts`
  - `packages/contracts/src/t4/fallbackOrigin.ts`
- **Non-Negotiable Invariants**:
  - Unified Account-First Usage Limits grid (`UsageLimitsPooled` lives in `components/usage/t4/` on Web/Desktop and `features/usage/t4/` on Mobile; shared math in `packages/shared/src/t4/usageLimits.ts`) combining native provider pools, Magpie extra quota groups, and balance cards into a single orderable grid across Web/Desktop (2-column Compact with pace curve + Standard) and Mobile (iPhone single-column + iPadOS 2-column Compact / Standard): multi-account cards group by **account** with **one full-width progress bar per metric row** (never side-by-side multi-account segments in one row), strict shortest-period-first (`5h / session → weekly → monthly → other`) window ordering, zero-network bundled LobeHub brand icons (`providerBrandIcons.ts`), custom device alias (`environmentLabel`) resolution, cross-machine Magpie account/balance deduplication, and `sanitizeUsageAccountLabel` cleanup.
  - **Upstream progress bar style (Locked across Web/Desktop & Mobile)**: Every quota bar (native & Magpie) keeps the upstream visual language with diagonal hatch refill indicator and cutout `PaceGap` vertical tick — Web/Desktop Compact (`h-2 rounded-full`, `opacity-80` fill + `opacity-25` hatch), Web/Desktop Standard (`h-5 rounded-md`, `opacity-35` fill + `opacity-25` hatch), and Mobile (`h-3.5 rounded-md`, `AccountSegment` `opacity: 0.35` fill + hatch) — never unhatched thin `h-1.5` flat bars. Balance split bars (e.g. DeepSeek) match each surface's bar geometry and always place **paid / topped-up balance on the left** (primary fill) and **granted / bonus balance on the right** (lighter fill) because granted credit is consumed first (draining right-to-left).
  - Clicking any card (or its `⋯` button on Web/Desktop) opens the Card Detail & Account Management dialog/screen (`UsageLimitCardDetailDialog` / `UsageLimitCardDetailScreen`) supporting card hide/restore, visible account count cap (`maxVisibleAccounts`), per-account `↑`/`↓` reordering, per-account visibility toggle, custom account remarks/aliases, and per-account individual quota-line toggles — synced across devices via `ServerSettings.usageLimitsDisplay` (with local fallback).
  - **Mobile Limits page minimalist card & interaction model**: Top-right of every Mobile Limits card shows **only the account remark/alias when present** (never `↑`, `↓`, `⋯`, or `All models`/`Gemini only` pill buttons); cards reorder via **long-press and vertical drag** (`DraggableUsageLimitCard` + `reorderUsageLimitCard`); inside `UsageLimitCardDetailScreen`, all provider quota windows (including Antigravity 3P windows by default) render as full-width tappable progress bars where **colored = shown** and **tapped dimmed light gray = hidden**.
  - Provider drag-reordering in Settings & Usage Limits, close-to-tray background agent continuity, Apple HIG T4 monochrome tray icon, and stacked provider area chart in `apps/web/src/components/usage/UsageProviderChart.tsx` (stacking active providers largest-first with Y-axis scaled to the stacked total, matching Mobile's stacked daily bar chart).

### 7. Configurable Agent Message Sender Note (`agentMessageSenderNote`)

<!-- t4-lock: agent-sender-note -->

- **Status**: `Locked` (`eb5c4b60e0`)
- **Surfaces**: Contracts, Server, Web, Mobile
- **Protected Paths**:
  - `apps/mobile/src/features/settings/components/AgentMessageSenderNoteSettings.tsx`
  - `apps/web/src/components/settings/AgentMessageSenderNoteSettings.tsx`
  - `packages/contracts/src/orchestrationV2.ts`
  - `packages/contracts/src/settings.ts`
  - `apps/server/src/t4/ws/clientSentFrom.ts`
  - `packages/contracts/src/t4/messageSenderNote.ts`
  - `apps/server/src/orchestration-v2/t4/messageFormatters.ts`
- **Non-Negotiable Invariants**:
  - `agentMessageSenderNote` defaults to `{ mode: "off" }` so **neither** user client/device `sentFrom` notices (`[T4 Code: User sent this message from ...]`) **nor** cross-thread / MCP / scheduled-task agent notices are prepended to prompts sent to any provider unless explicitly configured.
  - `mode: "default"` explicitly enables the built-in `[T4 Code: ...]` source notices for both user client/device `sentFrom` messages and cross-thread / MCP / scheduled-task messages.
  - `mode: "custom"` prepends the configured `customPrefix` only before cross-thread / MCP / scheduled-task messages while keeping normal user messages unprefixed (no `sentFrom` notice).

### 8. Sidebar Environment Filter Chips, Top Working Shelf & Custom Environment Label

<!-- t4-lock: sidebar-and-env-label -->

- **Status**: `Locked` (`9d5c798776`, `52017e3524`, `b8bf51abbc`, `fa9b4b08e9`, `cab4e6760d`)
- **Surfaces**: Web, Server
- **Protected Paths**:
  - `apps/web/src/components/Sidebar.tsx`
  - `apps/web/src/components/Sidebar.logic.ts`
  - `apps/web/src/components/sidebar/SidebarListMarkers.tsx`
  - `apps/web/src/components/sidebar/t4/SidebarEnvironmentFilter.tsx`
  - `apps/web/src/components/sidebar/t4/SidebarOutlineCardConnector.tsx`
  - `apps/web/src/components/sidebar/t4/useSidebarT4Extensions.ts`
- **Non-Negotiable Invariants**:
  - Pinned `All` tab, icon-labeled drag-to-reorder environment filter chips for enabled environments only (excluding turned-off/unsupported machines, matching Mobile, and falling back to `All` if a previously selected machine is disabled) with horizontal scroll fade (clicking an environment chip always selects that environment without toggling back to `All`; click `All` to reset or Shift-click to multi-select), per-thread-group `Show full cards` / `Use compact rows` toggle (persisted per `group.id` in Web `SidebarThreadGroup` `...` menu and Mobile group header button + context menu, rendering full customized Appearance card rows inside the indented group tree while keeping other groups compact), and top `Working` sidebar shelf.
  - Web/Desktop and Mobile share `@t3tools/client-runtime/t4/top-shelves` for top placement. Pinned threads come first. The existing Completed shelf lists pending input, approvals and errors before unread results, then promoted drafts. Unsent new desktop drafts follow this shelf. Working precedes manual groups and recent threads or project folders. Keep visible manual groups together, hide empty shelves and return visited, draft-free rows to their normal position. Snoozed and Settled remain at the bottom.

### 9. Quote Images from Chat Context Menu & Dashboard Project Icons

<!-- t4-lock: media-quote-and-dashboard-icons -->

- **Status**: `Locked` (`a6f0c3f3af`, `d9d16589aa`)
- **Surfaces**: Web, Mobile, Shared
- **Protected Paths**:
  - `apps/mobile/src/components/ProjectFavicon.tsx`
  - `apps/mobile/src/state/mediaActions.ts`
  - `apps/web/src/components/media/MediaActions.tsx`
  - `apps/web/src/components/settings/t4/ProjectIconLogosPane.tsx`
  - `packages/shared/src/dashboardIcons.ts`
- **Non-Negotiable Invariants**:
  - Right-click / long-press "Quote image" into composer across Web and Mobile.
  - `dashboard-icon` project icon rendering (`DashboardProjectFavicon`) preserved alongside upstream nested-project icon fallbacks.

### 10. T4 Code Branding, Zero Telemetry, Self-Hosted Relay, Tailscale & Release Pipeline

<!-- t4-lock: branding-relay-release -->

- **Status**: `Locked` (`6ffb6bf2bb`, `423d89db8d`, `45e2f0c3e3`, `636f49cf17`, `cab4e6760d`, `e494bd6756`, `a6f0c3f3af`, `81bc87bef3`, `f204780d7b`, `adffeac32f`)
- **Surfaces**: All surfaces, Server, Desktop, Mobile, Release Scripts
- **Protected Paths**:
  - `apps/web/src/branding.ts`
  - `apps/desktop/src/updates/DesktopUpdates.ts`
  - `apps/desktop/src/updates/DesktopRemoteUpdates.ts`
  - `apps/server/src/cloud/npmRelease.ts`
  - `scripts/release-t4.ts`
  - `.github/workflows/release-t4.yml`
  - `apps/mobile/app.config.ts`
  - `apps/server/src/environment/ServerEnvironment.ts`
  - `apps/server/src/peer/PeerTailnetTlsServer.ts`
  - `apps/server/src/peer/tailnetRoute.ts`
  - `apps/web/src/components/settings/TailscaleDirectRow.tsx`
  - `scripts/check-t4-branding.ts`
  - `packages/shared/src/t4RelayAuth.ts`
  - `packages/client-runtime/src/t4/auth/`
  - `infra/relay/src/t4/auth/`
  - `apps/desktop/src/t4/t4RelayAuth.ts`
  - `apps/desktop/src/t4/googleDirectory.ts`
  - `packages/contracts/src/t4/googleDirectory.ts`
  - `packages/client-runtime/src/t4/googleDirectory.ts`
  - `apps/web/src/t4/auth/`
  - `apps/web/src/components/clerk/t4/electronClerkRuntime.ts`
  - `apps/mobile/src/t4/auth/`
  - `apps/web/src/components/settings/t4/T4AboutVersionSection.tsx`
  - `apps/mobile/src/features/settings/t4/settingsListRows.ts`
  - `apps/mobile/src/features/settings/t4/RouteTailnetStatus.tsx`
  - `apps/server/src/cli/t4/upTailscale.ts`
  - `packages/client-runtime/src/connection/t4/tailnetDiagnosis.ts`
  - `apps/server/src/peer/t4/PeerTailnetRoutes.ts`
  - `apps/server/src/peer/t4/PeerTailnetMcpAuth.ts`
  - `packages/contracts/src/t4/settings.ts`
- **Non-Negotiable Invariants**:
  - **T4 Code / T4 Connect branding** (`com.frameflowtech.t4code`, `imetn/t4code` GitHub Releases auto-update feed, sticky update floor fix, unified `T4 Code` / `T4 Connect` copy across Web/Mobile/Desktop UI, i18n catalogs, and agent instructions guarded by `vp run check:t4-branding`, and default `t4` worktree branch/folder prefix in `packages/shared/src/git.ts` & `packages/contracts/src/settings.ts` with full backward compatibility for legacy `t3/` & `t3-` worktrees and `~/.t3` data dir).
  - **T4 Connect**: omit T3 Chat account linking and subscription prompts. Keep the shared Relay quota lookup for self-hosted tunnel limits and the legacy theme ID for saved preferences.
  - **Automatic Desktop Updates (`autoUpdateMode`, default `"auto"`)**: 30-minute poll + wake-from-sleep check, immediate background auto-download, fine-grained 1%/500ms download progress with live speed & byte totals, immediate connecting/restarting states (`installing: true`), idle direct restart + inline progress bar in Settings → About, active in-app & OS notifications with 1-minute countdown warning, seamless silent install on screen-lock or 10-minute idle, and 2-hour forced deadline fallback (guarded by `notAppliedVersion` loop prevention), configurable in Settings → About (`Automatic` / `Download & notify` / `Manual`). Auto-install waits while agents are working on this desktop.
  - **Zero telemetry / analytics** — never re-enable upstream OTLP/analytics/telemetry endpoints, dead `TelemetryExportSettings` UI, or PostHog/Sentry reporting.
  - **Google devices** uses each user's Google Drive app data for opt-in device discovery across Desktop, Web and Mobile. Keep it independent of Relay sessions, with explicit address publication and normal first-time pairing. Preserve `T4_GOOGLE_DIRECTORY_ONLY=1` for builds that omit bundled Relay and Clerk defaults. Existing builds keep their own configuration.
  - **Self-hosted Relay Google OAuth & Sliding Long-Lived Sessions**: isolated `infra/relay/src/t4/auth/` OAuth 2.0 + PKCE BFF (`/.well-known/t4-relay-auth`, `/v1/t4/auth/*`) signing Ed25519 `t4-relay-session+jwt` tokens (dispatched alongside Clerk JWTs in both `layerClientAuth` and `exchangeDpopAccessToken` with zero fallback between token types), 180-day idle / 365-day absolute sliding refresh tokens with rotation grace window & theft revocation, fail-closed `T4_AUTH_ALLOWED_EMAILS` / `T4_AUTH_IDENTITY_MAP` / opt-in `T4_AUTH_ALLOW_PUBLIC_SIGNUP`, RFC 8628 headless CLI device grant, and `RelayClerk` injected into real `@clerk/react/internal` `InternalClerkProvider` across Web, Electron Desktop (`safeStorage` + main-process loopback OAuth), and iOS/Android Mobile (`ASWebAuthenticationSession` / Custom Tabs + `expo-secure-store`) with zero modifications to upstream Clerk UI consumers or official Clerk relay compatibility.
  - **T4 distribution and sharing**: Use T4 releases, privacy policy and configured store listings. Share via a configured web host or the T4 native app and accept legacy T3 links. Keep Electron's internal origin unchanged. Set `EXPO_PUBLIC_T4_APP_STORE_ID` or `EXPO_PUBLIC_T4_PLAY_STORE_PACKAGE` only for builds with a published listing. Offer Nightly on stable builds only with `VITE_T4_ENABLE_NIGHTLY=1`.
  - **Standalone Relay capabilities**: Advertise offline webhook queues and remote push as unavailable. Reject attempts to enable offline queues and keep activity publishing independent of push.
  - **Standalone Relay deployment**: keep the Node bundle and Compose setup in `infra/relay/t4/` independent of Worker deployments. Preserve login keys and links on upgrade, use a separate persistent connector cache key, and verify the shipped SQL against real PostgreSQL.
  - **Self-hosted Relay & Reverse Proxy**: custom relay URL + custom Clerk publishable key / CLI OAuth client ID + live latency verification + `https` reverse-proxy issuer normalization + private-network HTTP peer linking + fail-closed relay allowlist + automatic in-place Clerk startup-failure recovery across Electron Desktop and iOS/Android Mobile (`createClerkLoadRecovery` on backoff, network recovery, foregrounding, and manual `Retry T4 Connect`) with distinct `session-load-failed` connection diagnosis + passive Clerk session-expiry device preservation (`createCloudAccountService` persists `lastCloudAccountId`, drops credentials & resets token cache on passive expiry without removing saved Relay environments, surfaces `signed_out` authentication-blocked diagnosis, automatically reconnects when re-authenticating the same account while skipping redundant mobile onboarding, and still performs full Relay environment cleanup on explicit `signOut()` or cross-account switch).
  - **Tailscale auto-discovery, sign-in & certificate-pinned IPv4 peer routing**: `tailnetSignIn` capability, independent opt-in Desktop `tailscaleDirectEnabled` toggle starting a dedicated ephemeral-cert TLS listener (`PeerTailnetTlsServer` guarded by `makeTailnetConnectionFilter` and a strict peer-link route allowlist without exposing the main loopback app or plain `http://100.x` in `DirectEndpoints`), authenticated peer-link route sync (`GET /api/peer-link/routes` with `{ renew: false }` + `T3-Link-Tailnet-Route` header carrying `<epoch> <nodeId> <https://100.x:port> <certSha256>` fenced by `secret_name` and monotonic `route_epoch` in `t4_peer_link_tailnet`), `PinnedTailnetHttpsAgent` verifying exact leaf SHA-256 + `localAddress` before writing any HTTP/Bearer bytes with seamless HTTPS fallback and short-lived failure backoff, and server-classified `activeUrl` / `activeTransport` channel badges across Web, Desktop, and Mobile.
  - **Signed & notarized macOS releases** via `scripts/release-t4.ts` (`Developer ID Application` + `xcrun stapler validate` + `spctl`), paired with adaptive host resource scheduling (`scripts/lib/t4-build-profile.ts`, wired into `scripts/release-t4.ts`, `scripts/package-t4-ios.ts`, and `T4_METRO_MAX_WORKERS` in `apps/mobile/metro.config.js`: throttles builds to macOS `taskpolicy -c background -d throttle` + `nice +15` + capped jobs/Metro workers during weekday 10:00–20:00 work hours unless idle ≥ 10m, runs full speed off-hours/weekends unless memory/CPU is strained, and supports `T4_BUILD_PROFILE=full|balanced|quiet` / `T4_BUILD_JOBS` overrides), plus **GitHub Actions cloud append builds** in `.github/workflows/release-t4.yml` (`mode=append-existing`, default `targets=linux-and-windows`) that resolve and check out the exact commit of an existing `v<version>` tag, build `linux-x64` + `linux-arm64` single-executable CLI archives (with `t3-resource-monitor`, smoke tests, and `SHA256SUMS`) plus unsigned Windows `x64` NSIS installers (`T4-Code-<version>-x64.exe` / `.blockmap` / `latest.yml` on `windows-2025` with `T3CODE_TELEMETRY_CHANNEL=dev`, `T3CODE_DESKTOP_UPDATE_REPOSITORY=imetn/t4code`, static-CRT `x86_64-pc-windows-msvc` resource monitor, and embedded Linux `x64` WSL runtime), and upload non-destructively via `gh release upload --clobber` without touching locally signed macOS assets or release notes. `release-t4.ts --publish` creates the tag and a **draft** Release, then dispatches this workflow, which publishes the draft as Latest only after the Linux/Windows assets land, so server and desktop updaters never see a Release with missing `SHA256SUMS` (`--mac-only` publishes macOS immediately; `--draft` stops at the draft).

### 11. Antigravity & ACP Stability Guards

<!-- t4-lock: antigravity-acp -->

- **Status**: `Locked` (`7bc53945ab`, `0ced2f8be8`, `8b77e00612`, `6cb37b532b`, `2a9e74993e`, `1925582ea7`, `fa22f7369b`)
- **Surfaces**: Server, `packages/provider-acp`
- **Protected Paths**:
  - `packages/provider-acp/src/server/adapter.ts`
  - `apps/server/src/provider/acp/AntigravityTurnOutcome.ts`
  - `apps/server/src/provider/Drivers/AntigravitySkills.ts`
  - `apps/server/src/provider/AntigravityProvider.ts`
- **Non-Negotiable Invariants**:
  - Flavor-gated, callback-permit-synchronized steer decline (`flavor.promptRefusedWhileAgentWaits`) in `packages/provider-acp/src/server/adapter.ts` — do not downgrade to an unsynchronized or unconditional check.
  - Per-failure outcome-resume retry controls (`maxResumeAttempts`, `resumeDelayMs`, `resumeAttemptKey`, `isOutcomeResume`, `previousOutcomeFailure`) and transient Antigravity GeoIP location-400 single-retry (8s backoff for recently connected profiles, blocked until a newer turn reaches the model, with protobuf length-varint status normalization) in `AntigravityTurnOutcome.ts` & `packages/provider-acp/src/server/adapter.ts`.
  - ToS-compliant opt-in `agy` CLI quota checks, keychain login visibility, wake latch stability, and session reopen after settings rebuild.

### 12. Right-Sidebar Context Breakdown & Connectors Management

<!-- t4-lock: thread-context-connectors -->

- **Status**: `Locked`
- **Surfaces**: Contracts, Client Runtime, Server, Providers (`Claude`, `Codex`, `Kiro`, `core`), Web, Desktop
- **Protected Paths**:
  - `apps/server/src/mcpApps/ThreadInspector.ts`
  - `apps/web/src/components/chat/ThreadDetailsContext.tsx`
  - `apps/web/src/components/chat/ThreadDetailsContext.logic.ts`
  - `apps/web/src/components/chat/ThreadDetailsConnectors.tsx`
  - `apps/web/src/components/chat/ThreadDetailsUsage.tsx`
  - `apps/web/src/components/chat/ThreadDetailsUsage.logic.ts`
  - `apps/web/src/components/chat/useThreadInspector.ts`
  - `apps/web/src/components/chat/ThreadDetailsPanel.tsx`
  - `apps/web/src/components/chat/t4/ThreadDetailsUsage.tsx`
  - `apps/web/src/components/chat/t4/ThreadDetailsUsage.logic.ts`
  - `apps/server/src/orchestration-v2/Adapters/t4/ClaudeThreadInspector.ts`
  - `apps/server/src/orchestration-v2/Adapters/t4/CodexThreadInspector.ts`
  - `apps/mobile/src/features/threads/t4/McpSignInNoticeRow.tsx`
- **Non-Negotiable Invariants**:
  - Right-sidebar `ThreadDetailsPanel` uses a strict 3-tier typography scale (`13px` primary rows across workspace/git/lineage/side-chats/servers/automations, `12px` meter labels & trailing status/counts/percentages across Usage limits, `Context`, diff totals, and side-chat statuses, and `11px` section eyebrow headings). The `Context` row aligns with official `ThreadDetailsControl` (`h-8`, `16px` rotating `>` → `v` disclosure chevron): providers with native breakdowns (`source === "provider"`, e.g. Claude / Kiro) show a multi-segment color-coded context bar even while collapsed (event-driven with server-side idle snapshot caching in `ThreadInspector`), and expand inline without duplicating the progress bar to display grouped active / space / deferred rows, expandable MCP tools / Memory files / Skills inventories, and `{tokens} until auto-compact` + `Compact session` actions; providers without native classification stay a clean non-expandable single row without fabricated categories or an expand chevron.
  - Right-sidebar `Connectors` row shares the identical `h-8` / `16px` `>` → `v` disclosure control and opens per-server status, reconnect (`provider.mcp.reconnect`), enable/disable toggle (`provider.mcp.toggle`), and OAuth sign-in actions.
  - Right-sidebar `Usage limits` (`t4/ThreadDetailsUsage.tsx`) collapses by default into a single 32px row keeping the `Limits` label on the left and displaying up to 2 equal-width inline `4px` bars with pace ticks (`H ━━|━ 96%  W ━━|━ 94%`, expanding to a single full-width bar when only one window is visible) using load-aligned warning thresholds (`<15%` amber, `<=5%` red), and expands on click to show the reset countdown + full monochrome bars with pace ticks, tooltips, and click-to-`/usage` navigation; automatically falls back to connected peer environments' readable limits when the local environment has none, filters Antigravity windows by the active model, orders windows consistently, and honors `hiddenLimitWindows` configured on `/usage`.

### 13. Mobile Stacked Multi-Photo Deck in Chat Feed

<!-- t4-lock: mobile-stacked-photo-deck -->

- **Status**: `Locked`
- **Surfaces**: Mobile
- **Protected Paths**:
  - `apps/mobile/src/features/threads/StackedPhotoDeck.tsx`
  - `apps/mobile/src/features/threads/stacked-photo-deck.ts`
  - `apps/mobile/src/features/threads/ThreadFeed.tsx`
  - `apps/mobile/src/features/threads/t4/UserMessagePhotoDeck.tsx`
- **Non-Negotiable Invariants**:
  - Multi-image user messages (`>= 2` images) render by default as an interactive stacked photo deck with up to 3 layered cards, horizontal swipe cycling with haptic feedback, single-tap full-screen gallery preview, and a left-side `Expand N` (`展开 N`) pill that toggles into an expanded 2/3-column photo grid with a `Collapse` (`收起`) button.

### 14. Global Hidden Scrollbars (Web / Desktop)

<!-- t4-lock: global-hidden-scrollbars -->

- **Status**: `Locked`
- **Surfaces**: Web, Desktop
- **Protected Paths**:
  - `apps/web/src/t4-overrides.css`
- **Non-Negotiable Invariants**:
  - Hiding is CSS-only in `t4-overrides.css` (`[data-slot="scroll-area-scrollbar"]`/`-corner` hidden); `components/ui/scroll-area.tsx` stays upstream.
  - Native scrollbars are hidden globally (`scrollbar-width: none`, `::-webkit-scrollbar { display: none; width: 0; height: 0 }`, `--app-scrollbar-width: 0px`) across all scrollable containers via `apps/web/src/t4-overrides.css` (imported by `apps/web/src/index.css`), and `ScrollArea`'s overlay `ScrollBar` stays invisible (`pointer-events-none opacity-0`) during idle, hover, and scroll while preserving full scrolling behavior and Base UI thumb geometry.

### 15. Mobile Environment Detail Redesign, Device Renaming & Responsive Connection Map

<!-- t4-lock: mobile-environments-map-rename -->

- **Status**: `Locked` (`5932010554`, `db8b283a56`, `2521f5a05d`, `76f7750877`)
- **Surfaces**: Mobile (iPhone & iPad), Web (price overrides label consistency)
- **Protected Paths**:
  - `apps/mobile/src/features/settings/SettingsEnvironmentsRouteScreen.tsx`
  - `apps/mobile/src/features/connection/UnifiedEnvironmentList.tsx`
  - `apps/mobile/src/features/connection/PullRequestRoutingSettings.tsx`
  - `apps/mobile/src/features/connection/ReorderableEnvironmentRows.tsx`
  - `apps/mobile/src/features/connection/map/`
  - `apps/mobile/src/state/environmentOrder.ts`
  - `apps/mobile/src/features/settings/t4/SettingsEnvironmentDetailRouteScreen.tsx`
  - `apps/mobile/src/features/cloud/t4/relayEnvironmentDisplayLabel.ts`
- **Non-Negotiable Invariants**:
  - Renaming writes upstream's `environmentName` (#49799); there is no separate T4 label setting.
  - **Unified device-first `Settings → Environments`**: Direct and T4 Connect saved devices live in ONE unified `Devices` list (`UnifiedEnvironmentList`) — never fragmented into separate Pinned / Direct / T4 Connect / duplicated PR Routing cards — with each row showing live active route + PR routing summary, enable switch, tap-to-detail chevron, long-press context menu (Reconnect, Pin/Unpin, Pull Request Routing submenu, Remove), and unified `Edit / Done` drag-to-reorder persisted in `mobilePreferences.environmentOrder` (ordering pickers across Sessions, Archived Threads, PRs, Usage, Settings scope, and `@` mentions). Unadded T4 Connect devices appear in a secondary section only when discovered.
  - **Environment Detail** (`features/settings/t4/SettingsEnvironmentDetailRouteScreen.tsx`): centered device hero (tappable icon picker, tappable rename title, live status & active transport pill), unified `Connection` section integrating Enabled switch, Rename, Pin switch, inline native `Pull request routing` menu picker, direct URL editor, and Reconnect, followed by `Routes`, `Linked machines`, `Tailscale devices`, `Server` updates, `Providers`, and `Remove environment`. Environment rows (`ConnectionEnvironmentRow`, `CloudEnvironmentRows`, `LocalEnvironmentList`) and the Settings home use upstream's styling; the Apple-style row tiles/status ring and colored settings tiles are retired.
  - **Apple-HIG Connection Map**: `List | Connection map` segmented control using native grouped surfaces and Apple system semantic colors (`systemBlue`, `systemGreen`, `systemIndigo`, `systemOrange`, `systemRed`); iPhone renders a calm centered client pill + curved hairline spine + full-width device cards with inline peer chips + Apple-grouped Device Inspector; iPad renders an auto-fit horizontal Bezier canvas + Apple-grouped Device Inspector (below in sheets `< 1040pt`, side-by-side in fullscreen `>= 1040pt`).

### 16. Unified Agent CLI Version Status & Update Checks (Web / Desktop & Mobile)

<!-- t4-lock: provider-cli-version-status -->

- **Status**: `Locked`
- **Surfaces**: Contracts, Server, Providers (`Antigravity`, `Managed Codex`, `Kiro`, `core`), Web, Desktop, Mobile
- **Protected Paths**:
  - `packages/provider-kiro/src/server/driver.ts`
  - `apps/server/src/provider/AntigravityInstallation.ts`
  - `apps/server/src/provider/CodexInstallation.ts`
  - `apps/server/src/provider/Drivers/AntigravityDriver.ts`
  - `apps/server/src/provider/Drivers/CodexManagedProvider.ts`
  - `apps/web/src/components/settings/ProviderSetupSection.tsx`
  - `apps/web/src/components/settings/ProviderInstanceDetail.tsx`
  - `apps/web/src/components/settings/ProviderInstanceParts.tsx`
  - `apps/mobile/src/features/settings/environment-maintenance.ts`
  - `apps/web/src/components/settings/t4/managedInstallUpdate.ts`
- **Non-Negotiable Invariants**:
  - Antigravity (managed and custom/PATH), Managed Codex, and Kiro CLI (via `https://prod.download.cli.kiro.dev/stable/latest/manifest.json` with copyable `kiro-cli update`) populate unified `ServerProvider.versionAdvisory`, and `server.refreshProviders` supports lightweight `refreshVersionChecks: true` to invalidate only latest-version caches without triggering model rediscovery or spawning `agy`.
  - Web/Desktop provider cards use upstream's update action; the former T4 card header (`vX.Y.Z · Up to date`, refresh button, `↑ vA.B.C` badge) is retired. Antigravity's Runtime row keeps inline `vX.Y.Z · Up to date` or `vX.Y.Z → vA.B.C` with `Update to vA.B.C` without duplicating an extra update button in the Status row, and Mobile supports triggering managed provider updates directly from Environment Detail (`environment-maintenance.ts`).

### 17. Agent Non-Interactive Runtime & Command Stall Watchdog

<!-- t4-lock: agent-noninteractive-watchdog -->

- **Status**: `Locked`
- **Surfaces**: Server, All Agent Providers (`Antigravity`, `Codex`, `Claude`, `Cursor`, `Muse`, `Kiro`, `Pi`, `OpenCode`, `Grok`, `fx`, `ACP Registry`)
- **Protected Paths**:
  - `packages/provider-core/src/server/nonInteractiveEnvironment.ts`
  - `apps/server/src/orchestration-v2/interactivePromptDetection.ts`
  - `apps/server/src/orchestration-v2/CommandStallWatchdog.ts`
  - `apps/server/src/orchestration-v2/t4/CommandStallSessionWatch.ts`
- **Non-Negotiable Invariants**:
  - Agent provider spawns (never interactive user terminals in `apps/server/src/terminal/Manager.ts`) receive fail-fast non-interactive environment defaults (overriding host pagers, setting `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`, `NONINTERACTIVE=1`, `HOMEBREW_NO_AUTO_UPDATE=1`, `DEBIAN_FRONTEND=noninteractive`, `GH_PROMPT_DISABLED=1`, `PIP_NO_INPUT=1`, plus POSIX `SUDO_ASKPASS` / `SSH_ASKPASS` + `SSH_ASKPASS_REQUIRE=force` when unset) and an opt-outable POSIX fail-fast `sudo` PATH shim (only when real `sudo` exists in `PATH`) that preserves `request_secret`'s `sudo -S -p ''` flow while injecting `-n` on bare `sudo` invocations.
  - `ProviderSessionManager` runs a universal two-tier monotonic `CommandStallWatchdog` (15s per-command silence on detected interactive prompt morphology, 3m total command + thread silence; paused whenever approvals, user questions, or `secret_request` cards are pending in `ProjectionStore`, and skipped for `monitor` commands) that deduplicates per active turn, gently steers only non-interrupting steer-capable providers without echoing raw argv/stdout or persisting fake user bubbles, and falls back to a user-visible warning `system_notice` when steering is unsafe, unsupported, or declined.

### 18. Categorized Configurable `@` Mention Menu (Desktop / Web & Mobile)

<!-- t4-lock: configurable-at-mention-menu -->

- **Status**: `Locked`
- **Surfaces**: Contracts, Client Runtime, Web, Desktop, Mobile
- **Protected Paths**:
  - `packages/client-runtime/src/composerThreadItems.ts`
  - `packages/client-runtime/src/t4/composerModelMentions.ts`
  - `apps/web/src/components/chat/ComposerCommandMenu.tsx`
  - `apps/web/src/components/chat/useComposerMenuItems.ts`
  - `apps/mobile/src/features/threads/ComposerCommandPopover.tsx`
  - `apps/mobile/src/features/threads/use-composer-command-menu.ts`
  - `apps/mobile/src/features/settings/SettingsFollowUpRouteScreen.tsx`
  - `apps/web/src/components/chat/t4/composerMentionSections.ts`
  - `apps/web/src/components/settings/t4/T4SettingsRows.tsx`
  - `apps/mobile/src/features/threads/t4/useComposerMentionPreferences.ts`
- **Non-Negotiable Invariants**:
  - Per-device `mentionMenu` preferences (`threads`, `machines`, `files` in `always | search-only | off`; `models` in `all | favorites | search-only | off`, ordered monotonically left-to-right) with Desktop/Web defaults (`threads: "always"`, `machines: "always"`, `models: "favorites"`, `files: "off"`) and Mobile defaults (`threads: "always"`, `machines: "always"`, `models: "search-only"`, `files: "off"`).
  - Bare `@` immediately renders categorized sections (`Recent threads`, `Machines`, `Favorite models` / `Models`, `Files`) skipping empty categories; typing a query searches the full model catalog (unless `off`) with favorited models ranked first and marked with a star; disabling `files` (or `search-only` on bare `@`) skips workspace file search RPCs entirely.
  - On Mobile, thread rows use a two-line layout while machine and model rows stay compact single-line (left icon + label, right metadata + optional favorite star).
  - `@` thread mentions (`matchComposerThreadItems`) always rank current-machine threads ahead of linked remote machines (for both bare `@` and searched queries within real title matches) and sort matches by most recent activity (`updated_at`) rather than letting historical `opens` frequency or `USE_BOOST_LIMIT` ties bury newer threads.

### 19. Upstream Pop-out (On by Default) & Usage Filter Refinements (Desktop / Web)

<!-- t4-lock: thread-popout-window-and-usage-filters -->

- **Status**: `Locked`
- **Surfaces**: Contracts, Desktop, Web, Mobile
- **Protected Paths**:
  - `apps/web/src/hooks/useThreadActionMenu.ts`
  - `apps/web/src/components/usage/usageFilterSelection.ts`
  - `apps/web/src/components/usage/UsagePage.tsx`
  - `apps/mobile/src/features/usage/UsageRouteScreen.tsx`
- **Non-Negotiable Invariants**:
  - Pop-out uses upstream's `threadPopoutStore` (window shares the main page's connection/state); `threadPopoutWindowsEnabled` defaults to on. Sidebar menu, chat-header thread menu and Command Palette offer it through upstream's menus.
  - Usage views omit the verbose shared-transcript-directory deduplication dump (`duplicateSources`, including `cursor-account:<hash>`) on both Web/Desktop (`UsagePage.tsx`) and Mobile (`UsageRouteScreen.tsx`) while preserving underlying merge deduplication and real error/source warnings; both environment & provider filter menus on Web/Desktop follow exclusive-from-All multi-select semantics: while `All` is checked, individual entries render unchecked; clicking an entry selects only that entry; clicking additional entries multi-selects them; unchecking the last entry (or selecting all) resets back to `All`.
  - Usage overview displays per-environment share (`Tokens by environment` / `Cost by environment` share bar with visible percentages when 2+ environments contribute, plus an `Environment` breakdown tab on both Web/Desktop and Mobile backed by deduplicated `MergedUsage.environments`).
  - Quoting an image via right-click (`Quote image`) or `ExpandedImageDialog` inserts the inline image chip AND immediately moves keyboard focus/caret into the composer without `ExpandedImageDialog`'s close handler pulling focus back to the timeline thumbnail.

### 20. Customizable Antigravity Quota Auto-Refresh Interval (Contracts, Server & Web/Desktop Settings)

<!-- t4-lock: antigravity-usage-probe-interval -->

- **Status**: `Locked`
- **Surfaces**: Contracts, Server, Web, Desktop
- **Protected Paths**:
  - `packages/contracts/src/settings.ts`
  - `apps/server/src/provider/antigravityCliUsage.ts`
  - `apps/server/src/provider/Drivers/AntigravityDriver.ts`
  - `apps/web/src/components/settings/ProviderSettingsForm.tsx`
- **Non-Negotiable Invariants**:
  - `AntigravitySettings.usageProbeIntervalMinutes` defaults to `"60"` (1 hour) and lets users choose safe auto-refresh intervals (`15`, `30`, `60`, `120`, `240`, `360`, `720`, `1440` minutes) to reduce Google account suspension risk.
  - The `Auto-refresh interval` selector in `ProviderSettingsForm` is shown only when `usageProbeMode === "auto"` (via `visibleWhen`) and preserves ascending option order with `defaultValue: "60"`.
  - Automatic failure backoff in `antigravityCliUsage.ts` never retries faster than the user's configured `usageProbeIntervalMinutes`.

### 21. Cross-Thread Automated Handoff & Wakeup (`T4 Thread Tasks`)

<!-- t4-lock: t4-thread-tasks -->

- **Status**: `Locked`
- **Surfaces**: Contracts, Server, MCP Tools, Orchestration V2, Provider Instructions, Evals, Web/Desktop, Mobile
- **Protected Paths**:
  - `packages/contracts/src/t4/threadTask.ts`
  - `packages/contracts/src/t4/threadTaskNotice.ts`
  - `packages/client-runtime/src/t4/threadTaskNotice.ts`
  - `packages/client-runtime/src/work-log/threadFeed.ts`
  - `apps/web/src/session-logic.ts`
  - `apps/mobile/src/features/threads/thread-work-log.tsx`
  - `apps/server/src/t4/threadTasks/`
  - `apps/server/src/t4/wakes/`
  - `apps/server/src/t4/mcp/ThreadTaskToolkit.ts`
- **Non-Negotiable Invariants**:
  - Show localized round outcomes on every client, including older system notices. A redirected round is a neutral update. New notices link to the target thread. Keep task IDs in the machine payload and never attribute output from the replacement request to the original round.
  - Isolated local peer-thread handoff toolkit (`t4_thread_dispatch`, `t4_thread_unwatch`, `t4_thread_watch_list`) using `McpToolAccess.writesThreads` + `callerLinkOrigin` local refusal + `isListedThreadLineage && !isDelegatedAppThread` on both caller and target (zero changes to upstream `t3_thread_send` wire contracts and zero remote-forwarding bypass risk).
  - Durable reserve-before-dispatch in `T4Sqlite` migration `003_ThreadTasks` (`t4_thread_tasks`, per-round `t4_thread_task_rounds` with `(subscriber_thread_id, request_key)` idempotency, request fingerprint & 3-consecutive-failure circuit breaker, `t4_thread_task_wakes` frozen-payload outbox, and `t4_thread_causal_budget` tracking both outbound sends & inbound wakes across hops with `MAX_CHAIN_DEPTH = 5` and active dependency graph cycle check).
  - Event-driven `ThreadTaskReactor` with O(1) in-memory active watch routing, strict per-run attribution (explicit `queue` mode, `redirected` detection, `latestRestartContinuation` + `awaitRestartContinuation`, delayed `run.output-submitted` with `>8KB` `outputOmitted`), owned live runtime-request & `queue_held` blocking wakes, and post-commit non-blocking `ThreadStopObserver` (exported via `Orchestrator.layer` `provideMerge`) covering both `thread.stop` and `run.interrupt({ holdQueue: true })` with lock-free stop fencing & `NotificationAdmission`.
  - Wake delivery status records what happened (shared with #22 via `t4/wakes/WakeCancellation.ts`): withdrawing a `pending` wake voids it at once; a `committed` wake is invalidated at once but stays `committed` with a durable `cancel_queued` / `interrupt_raced` marker until the drain settles it—cancelling a queued run or interrupting an `interrupt_raced` started run records `voided`, while an already-executed run (or an accepted non-raced delivery whose run is gone) stays `committed` with `error_reason='executed'` so subsequent cancels, polls, and rounds skip it. Cancel, supersede, the next round, and cold start all drain.
  - Preserves Locked #7 (`agentMessageSenderNote: "off"`) and Locked #17 (`CommandStallWatchdog`) untouched.

### 22. Bot-Extensible External Watch Kernel & Zero-Token CI Run Watch (`T4 External Watches`)

<!-- t4-lock: t4-external-watches -->

- **Status**: `Locked`
- **Surfaces**: Contracts, Source Control Core & GitHub Driver, Server, MCP Tools, Orchestration V2, Provider Instructions, Evals
- **Protected Paths**:
  - `packages/contracts/src/t4/externalWatch.ts`
  - `packages/source-control-github/src/server/gitHubWorkflowRuns.ts`
  - `apps/server/src/t4/externalWatches/`
  - `apps/server/src/t4/mcp/ExternalWatchToolkit.ts`
- **Non-Negotiable Invariants**:
  - Zero-token server-side external watch kernel in `T4Sqlite` migration `004_ExternalWatches` (`t4_external_watches`, `t4_external_watch_wakes` with foreign-key cascade and 7-day retention pruning) exposed via local-only MCP tools `t4_ci_watch`, `t4_ci_unwatch`, and `t4_ci_watch_list` (`McpToolAccess.actsAsCaller` / `readsAsCaller`, rejecting subagent, linked, non-live, and read-only callers).
  - Reuses the single shared `GitHubRest` quota reserve via `SourceControlDrivers` (`packages/source-control-github/src/server/driver.ts`), conditional `If-None-Match` HTTP 304 polling, and `PullRequestService.addressedProject` default repository resolution.
  - Strict failure and security policy: `rate-limited` (including local 10% reserve pauses) and transport/5xx errors are uncounted with backoff, while auth/404/forbidden/missing-tool failures transition to `unreadable` after 3 consecutive errors; workflow discovery enforces `headRepositoryFullName` matching (blocking fork PR hijacking) and excludes stale pre-registration completed runs when `headSha` is absent.
  - Approval-waiting wakes fire at most once per `(runId, runAttempt)` and, unless their run already executed, are voided/cancelled when terminal completes; TTL expiry performs one final non-ETag read; `thread.stop`, `run.interrupt({ holdQueue: true })`, `thread.archived`, and `thread.deleted` cancel active watches with lock-free Stop fencing and cold-start Stop recovery.
  - Active watches keep the 15s poll / 10m rehydrate cadence; with no active watch, pending wake, or due daily pruning, the background loop emits no trace spans, resumes the 15s cadence immediately on new work, and runs an untraced 2-minute database check to catch work or undrained markers the in-memory sets missed.
  - Interoperates cleanly with Phase 1 (`ThreadTaskReactor` checks `ExternalWatchReactor.hasActiveWatch` for `targetStillWaiting`, CI wakes never write `t4_thread_causal_budget` or reset Phase 1 `chainDepth`) and preserves Locked #7 (`agentMessageSenderNote: "off"`) and Locked #17 (`CommandStallWatchdog`).

### 23. Cross-Surface Active Waits & One-Click Unwatch (`T4 Active Waits`)

<!-- t4-lock: t4-active-waits -->

- **Status**: `Locked`
- **Surfaces**: Contracts, Server, Client Runtime, Web/Desktop (composer banner, sidebar badge, Task Board badge), Mobile (thread detail card, thread list pill), i18n
- **Protected Paths**:
  - `packages/contracts/src/t4/activeWait.ts`
  - `apps/server/src/t4/activeWaits/`
  - `apps/server/src/t4/T4Services.ts`
  - `packages/client-runtime/src/t4/activeWaits.ts`
  - `apps/web/src/state/activeWaits.ts`
  - `apps/web/src/components/chat/ActiveWaitsBanner.tsx`
  - `apps/mobile/src/state/activeWaits.ts`
  - `apps/mobile/src/features/threads/ActiveWaitsCard.tsx`
  - `apps/mobile/src/features/threads/ActiveWaitsRowPill.tsx`
  - `apps/web/src/components/sidebar/t4/SidebarThreadActiveWaitBadge.tsx`
- **Non-Negotiable Invariants**:
  - One read-only projection of Phase 1 peer-thread tasks (Locked #21) and Phase 2 CI watches (Locked #22) streamed over `t4.activeWaits.subscribe` (snapshot, then per-subscriber-thread `thread_updated` deltas) and gated by the optional `capabilities.activeWaits` flag, so older servers show nothing instead of erroring. `t4.activeWaits.unwatch` (single wait or `all`) requires `AuthOrchestrationOperateScope` in `CLIENT_GUARDED_RPC_SCOPES`, and clients hide Unwatch without it.
  - The locked Phase 1/2 services and reactors gain only additive `ActiveWaitBus.notify` calls after each committed state change, with no behavior change. Unwatch reuses their existing cancel paths, so stop fencing, wake outboxes and causal budgets stay untouched.
  - Per-thread derived atoms keep array identity for unchanged threads. Mobile list rows subscribe to their own primitive badge key (`threadActiveWaitsBadgeKeyAtom`) in a separate pill component and never pass the wait map through list data or `extraData`. The UI uses only static icons, with no continuous animation.
  - Unwatch all always asks for confirmation (web AlertDialog, mobile `Dialog.confirm`); mobile also confirms a single Unwatch. Failures are reported (web toast, mobile alert).

### 24. Non-Intrusive Magpie Usage Limit Source, Per-Provider Quota Source Selector & On-Demand Quota History

<!-- t4-lock: magpie-usage-limit-source -->

- **Status**: `Locked`
- **Surfaces**: Contracts, Server, Shared, Client Runtime, Web/Desktop, Mobile (including backward-compatible wire projection for un-updated mobile clients & iOS widgets)
- **Protected Paths**:
  - `apps/server/src/usage/magpieApi.ts`
  - `apps/server/src/usage/UsageLimitSources.ts`
  - `apps/web/src/components/settings/UsageProviderSettings.tsx`
  - `apps/web/src/components/settings/AddUsageLimitSourceDialog.tsx`
  - `apps/web/src/components/usage/usageLimitHistory.ts`
  - `apps/web/src/components/usage/t4/UsageLimitsPooled.tsx`
  - `apps/web/src/components/settings/t4/ProviderUsageLimitSourceRow.tsx`
  - `apps/mobile/src/features/usage/t4/UsageLimitsPooled.tsx`
- **Non-Negotiable Invariants**:
  - Opt-in external (Web/Desktop and Mobile `UsageLimitsPooled` live in `usage/t4/`; the per-provider source selector is `settings/t4/ProviderUsageLimitSourceRow.tsx`) `kind: "magpie"` usage limit source in `UsageLimitSources` (supporting `"auto"` local gateway discovery via `~/.config/magpie/gateway.json` + `/api/hello` with fallback to `127.0.0.1:3425`, or explicit remote URL + optional read-only Bearer key): periodic background polls strictly call `GET /v1/magpie/quotas?kept=1` (zero upstream vendor traffic), explicit manual refreshes call `GET /v1/magpie/quotas`, and Codex reset credits stay strictly read-only (`redeem: null`).
  - Per-provider `ProviderInstanceConfig.usageLimitSource` (`"auto" | "native" | "magpie"`, surfaced in `ProviderInstanceDetail` only when a Magpie source is enabled): `"auto"` prefers Magpie as SSOT within a 10-minute freshness grace window (falling back to fresher native/hub readings when Magpie is stale/offline, preserving Antigravity's safe low-frequency probe, merging non-overlapping window IDs across sources, and never letting Magpie's read-only reset credits clobber clickable native/hub credit redemption); `"magpie"` skips native upstream usage probing in `ProviderRegistry` and omits native `usageLimits` on the wire; `"native"` ignores Magpie for that provider. Magpie `"grok"` and `"xai"` entries map to the `"cursor"` (Grok Build) driver with `subscription` window IDs (aligned with upstream `#58073`), legacy `"grok"` display preferences alias to `"cursor"`, and cross-device warning banners (`collectLimitNotices` + Mobile `failedLabels`) suppress redundant transient failures when another environment holds a fresh healthy reading for every resolved account.
  - On-demand `t4.usageLimits.history` RPC (`capabilities.usageLimitHistory`) fetches `/v1/magpie/quotas/history` only when compact pace curves are rendered on `/usage`, filtering to each active reset cycle and downsampling to `<= 80` points per window (zero main WebSocket overhead), dual-keying Codex series by window kind and falling back to local samples for non-Magpie windows.
  - Backward compatibility via `magpieUsageLimitSources` client capability: `redactServerSettingsForClient` strips `kind: "magpie"` from `ServerSettings` for older clients, `serverUpdateSettings` preserves stored `usageLimitSource` pins when older clients edit provider instances, and `ws.ts` projects `kind: "magpie"` snapshots to `kind: "http"` when extra `quotaAccounts` are present (for `httpUsageLimitSources`-capable clients) or `kind: "cliproxy"` otherwise (never attaching `nextCreditId`) so un-updated Mobile clients and iOS Nowdex widgets immediately receive synced Magpie quotas without breaking schema decoding or showing broken redeem buttons.

### 25. Headless Background Server Auto-Update (`ServerAutoUpdater` & `t3 service auto-update`)

<!-- t4-lock: headless-server-auto-update -->

- **Status**: `Locked`
- **Surfaces**: Contracts, Server (`boot-service`), CLI (`t3 service auto-update`, `t3 service status`), Web/Desktop Settings, Mobile Settings, i18n
- **Protected Paths**:
  - `apps/server/src/cloud/ServerAutoUpdater.ts`
  - `apps/server/src/cloud/serverAutoUpdateConfig.ts`
  - `apps/web/src/components/t4/desktopUpdate.logic.ts`
- **Non-Negotiable Invariants**:
  - Runs exclusively when `capability === "boot-service"` (never on `desktop-managed` Electron servers or foreground `t3 serve`) and parks behind `ServerActivation` so trial startup and commit boundaries are never delayed.
  - Two-phase update flow: checks only the current release track (`cliReleaseChannelOf(currentVersion)`), stages via `ServerSelfUpdate.update({ stageOnly: true })` (SHA256 + preflight), and applies only after a continuous idle quiet window with zero active runs/tools/subagents, zero pending user-blocking requests (approvals, questions, link/secret requests), and (when `deferWhileTerminalsActive` is true) zero running terminal subprocesses. In `"auto"` mode, a 6-hour busy grace fallback applies only when `continueThreadsAfterServerUpdate` is enabled and neither blocking user requests nor active terminal subprocesses are present.
  - Rollback circuit-breaker persists failed `ServerSelfUpdateOutcome.targetVersion` in `runtime/auto-update-state.json` so a rolled-back version is never automatically retried until a strictly newer release is published.
  - Configurable live (zero-restart via `settings.json` watcher) from Web/Mobile Settings (`ServerSettings.serverAutoUpdate`), `t3 service auto-update [--mode|--interval|--idle-delay|--terminals|--reset]`, and environment overrides (`T3CODE_SERVER_AUTO_UPDATE_*`), while honoring `ManagedPolicy` update restrictions and mirrors.

### 26. Smart CJK Markdown Table Layout, Auto-Wide PNG Export & Expand Modal

<!-- t4-lock: smart-markdown-tables -->

- **Status**: `Locked`
- **Surfaces**: Web, Desktop, i18n
- **Protected Paths**:
  - `apps/web/src/components/chat/markdownTableLayout.ts`
  - `apps/web/src/components/chat/MarkdownTable.tsx`
  - `apps/web/src/t4-overrides.css`
  - `apps/web/src/components/chat/t4/smartMarkdownTable.tsx`
- **Non-Negotiable Invariants**:
  - Pure render-time table analysis (`analyzeMarkdownTable`) computes East Asian visual widths (`CJK = 2`, `Latin = 1`) and allocates `<colgroup>` widths using P75 + square-root density weights with CJK-safe minimum floors (`table-layout: fixed` for non-math smart tables) so short Chinese label columns never shatter into 2-character vertical strips.
  - Compact 1–2 column tables fit cleanly at 100% width with no extra toolbar clutter and keep their natural compact PNG export dimensions; wide/multi-column tables (`>= 3` columns or exceeding lane comfort width) expand to a balanced scrollable width, pin column 0 (`position: sticky`) on wide horizontal scroll, softly wrap inline `code`, and add a subtle header tint + row hover highlight.
  - Multi-column tables expose a wide **Expand table** dialog (`max-w-[min(94vw,80rem)]`); the Card view / Table view switch (`MarkdownTableCards`) is retired. Table layout, sticky column, Expand dialog and PNG export live in `chat/t4/smartMarkdownTable.tsx`.
  - `Copy as PNG` on multi-column/wide tables reflows offscreen (`smartMarkdownTable.tsx` wide PNG export) to a comfortable standalone width (up to 1200px) with sticky disabled and alternating row tinting so exported PNGs never inherit narrow chat-lane cramping or scrolled sticky overlays.

### 27. Composer Standalone-Line Citations with Inline Comment Preview

<!-- t4-lock: composer-citation-rows -->

- **Status**: `Locked`
- **Surfaces**: Web, Desktop, Mobile
- **Protected Paths**:
  - `apps/web/src/components/chat/AssistantCitationChip.tsx`
  - `apps/web/src/components/ComposerPromptEditorTiptap.tsx`
  - `apps/web/src/components/chat/ChatComposer.tsx`
  - `apps/web/src/t4-overrides.css`
  - `apps/mobile/src/lib/composerContext.ts`
  - `apps/mobile/src/features/threads/ThreadDetailScreen.tsx`
  - `apps/mobile/src/native/T3ComposerEditor.ios.tsx`
  - `apps/mobile/src/native/T3ComposerEditor.native.tsx`
  - `apps/mobile/modules/t3-composer-editor/ios/T3ComposerEditorView.swift`
  - `apps/mobile/modules/t3-composer-editor/android/src/main/java/expo/modules/t3composereditor/T3ContextChip.kt`
  - `apps/web/src/components/chat/t4/composerCitationInsertion.ts`
- **Non-Negotiable Invariants**:
  - Inserting an assistant citation via `citeAssistantText` (`ensureLeadingNewline: true` on Web/Desktop; `buildStandaloneAssistantCitationInsertion` in Mobile's `handleCiteAssistantText`, covering text, block, and image citations) places each new citation on its own line (`\n`) whenever preceding non-empty content exists on the current line (trimming trailing horizontal spaces before the caret), and on Web/Desktop canceling a newly inserted citation (`removeOnCancel.beforeNewline` / `replacedBefore`) cleanly undoes the paragraph break and restores the previous trailing whitespace.
  - Inside the composer (`AssistantCitationChip` on Web/Desktop; native `T3ComposerEditorView.swift` / `T3ContextChip.kt` on Mobile), each citation stays a single cohesive atomic node (no heavy card border/box) rendered on its own visual line with a circled 1-based ordinal badge (`①`, `②`, `③`), accent-colored quoted excerpt (`assistantCitationLabel` without duplicating/replacing with the comment), and normal foreground comment text flowing inline right beside it whenever a comment exists (including synced drafts from another device).

### 29. Remember Last Visited Settings Section

<!-- t4-lock: remember-last-settings-section -->

- **Status**: `Locked`
- **Surfaces**: Web, Desktop
- **Protected Paths**:
  - `apps/web/src/components/settings/lastSettingsSection.ts`
  - `apps/web/src/routes/_chat.settings.tsx`
  - `apps/web/src/components/settings/SettingsSidebarNav.tsx`
- **Non-Negotiable Invariants**:
  - Entering `/settings` (from sidebar icon, `⌘,`, macOS menu, or Command Palette) redirects via `readLastSettingsPath()` to the last visited valid Settings section persisted in `localStorage` (`t4code:last-settings-path`), falling back cleanly to `/settings/general` when unset, corrupted, or unsupported on the current surface, while following `movedSettingsPath` redirects and mapping detail subpages (`/settings/open-source-licenses` → `/settings/about`).
  - Only active committed/navigated Settings sections (`navPathname` in `SettingsContentLayout`) update the remembered path—hover/focus route preloads (`preloadRoute`) never overwrite it—and reopening Settings scrolls the active section into view in `SettingsSidebarNav` (`block: "nearest"`).

### 30. Mobile Markdown Block Long-Press Quote Menu & Resilient Live Activity Deep Links

<!-- t4-lock: mobile-markdown-block-quote-and-links -->

- **Status**: `Locked`
- **Surfaces**: Mobile (iOS & Android), Native `react-native-enriched-markdown` tarball
- **Protected Paths**:
  - `apps/mobile/deps/react-native-enriched-markdown-1.2.0-t3.19-t4quote1.tgz`
  - `apps/mobile/src/native/EnrichedMarkdownText.tsx`
  - `apps/mobile/src/native/HighlightedCodeBlock.tsx`
  - `apps/mobile/src/features/threads/UserMessageCitationCard.tsx`
  - `apps/mobile/src/features/threads/userMessageCitationSegments.ts`
  - `apps/mobile/src/lib/appLinking.ts`
  - `apps/mobile/src/widgets/AgentActivity.tsx`
  - `apps/mobile/src/widgets/AgentActivityWidget.tsx`
  - `apps/mobile/src/features/threads/t4/UserMessageCitationSegments.tsx`
  - `apps/mobile/src/features/threads/t4/workRowCopyCoordinator.ts`
- **Non-Negotiable Invariants**:
  - Long-pressing any assistant Markdown block on mobile—blockquotes & admonitions, native code blocks, fallback `HighlightedCodeBlock` fences, tables, display math (`$$`), and fenced `math` blocks—shows **Cite / 引用** (`quote.bubble`) as the **first** context-menu item ahead of `Copy` and `Copy as Markdown` whenever `onCiteText` is provided, cleanly mapping the whole block back into the composer citation selector without adding `Cite` to non-citable surfaces (user messages or file previews).
  - Sent user messages on mobile (`UserMessageMarkdownContent` + `UserMessageCitationCard`) render each assistant citation like Desktop's `AssistantCitationEmbed`—a compact tappable rounded quote card showing up to 2 lines of the quoted assistant passage (opening `AssistantCitationSheet` on tap) followed directly below by the user's full untruncated manual `comment` in normal selectable bubble typography—instead of collapsing citations into single-line truncated pills.
  - Live Activity (`AgentActivity` / `AgentActivityWidget`) and app link routing (`normalizeAppLinkPath` in `appLinking.ts`) guarantee canonical `t4code://threads/<environmentId>/<threadId>` URLs across all Dynamic Island / Lock Screen banner regions (including `bannerSmall` and `expandedLeading`), rewrite legacy `/<envUuid>/<threadId>` links to `/threads/<envUuid>/<threadId>`, and include the active `threadId` in initial local arming cards so tapping from Notification Center or Dynamic Island never lands on `NotFound`.

### 31. Side-Chat Lineage and Selection Actions

<!-- t4-lock: selection-side-chat -->

- **Status**: `Locked`
- **Surfaces**: Web, Desktop
- **Protected Paths**:
  - `apps/web/src/components/chat/ThreadRelationshipsControl.tsx`
  - `apps/web/src/components/chat/t4/sideChatQuoteContext.ts`
  - `apps/web/src/components/chat/t4/sideChatGrouping.ts`
- **Non-Negotiable Invariants**:
  - In `ThreadDetailsPanel`, side chats share the unified `Lineage` section, grouped by `t4/sideChatGrouping.ts`, and the single-item `...` (`Disconnect agent session`) overflow menu is hidden from the `Lineage` header so only `Open subagents in panel` renders when subagents exist.
  - Historical failed subagents in `Previous agents` (`isPreviousAgentFailureStale` in `t4/sideChatGrouping.ts`) stay red only while still actionable: they fade out of the red `N failed` header count and soften to calm muted row styling once the child thread is archived/deleted (or confirmed deleted on a connected remote environment), the parent thread is settled, the user sends a newer message in the parent thread after the failure, or 24 hours have elapsed.
  - Assistant text and HTML previews offer **Cite** in the current composer and **Ask in side chat** (新建侧聊) in a new tab. The main chat also offers **Add to side chat** (追加侧聊) for its active side chat. Keep the actions inline and preserve existing drafts.
  - A quote from a side chat keeps its source message. Only the main thread starts the new tab, so both side chats share the same parent. Neither action sends a message.

### 32. Remove Hosted `app.t3.codes` Prompt Link Copy Actions

<!-- t4-lock: hide-hosted-prompt-link-copy -->

- **Status**: `Locked`
- **Surfaces**: Web, Desktop, Mobile
- **Protected Paths**:
  - `apps/web/src/components/chat/TimelineUserMessageRow.tsx`
  - `apps/web/src/components/CommandPalette.tsx`
  - `apps/mobile/src/features/threads/ThreadFeed.tsx`
- **Non-Negotiable Invariants**:
  - T4 Code does not expose **Copy prompt link** (or **Copy prompt link with repo and model**) actions that generate `https://app.t3.codes/new?prompt=...` URLs pointing to upstream's hosted web app—neither as link buttons beside user/automation message copy buttons on Web/Desktop, nor in the Web Command Palette, nor in the Mobile user-message copy long-press menu.
  - Plain text message copying (`MessageCopyButton` / `CopyTextButton`) remains intact on all surfaces.

### 33. File, Diff & Terminal Selection Quotes

<!-- t4-lock: file-preview-selection-quote -->

- **Status**: `Locked`
- **Surfaces**: Web, Desktop, i18n
- **Protected Paths**:
  - `apps/web/src/components/SelectionActionCapsule.tsx`
  - `apps/web/src/components/files/fileSelectionQuote.ts`
  - `apps/web/src/components/files/t4/T4FileSelectionToolbar.tsx`
  - `apps/web/src/components/files/FilePreviewPanel.tsx`
  - `apps/web/src/components/diffs/DiffSelectionToolbar.tsx`
  - `apps/web/src/components/DiffPanel.tsx`
  - `apps/web/src/components/ThreadTerminalDrawer.tsx`
  - `apps/web/src/components/PersistentThreadTerminals.tsx`
  - `apps/web/src/components/chat/RightPanelSurfaceContent.tsx`
  - `apps/web/src/components/ChatView.tsx`
  - `apps/web/src/components/diffs/T4DiffSelectionQuote.tsx`
  - `apps/web/src/components/files/T4FileSelectionQuote.tsx`
  - `apps/web/src/components/chat/t4/sideChatSelection.ts`
  - `apps/web/src/components/chat/t4/useSideChatCitations.ts`
- **Non-Negotiable Invariants**:
  - `SelectionActionCapsule.tsx` owns its positioning helpers; capsules anchor at the selection end using upstream's selection watcher. Diff and file cite toolbars mount through `diffs/T4DiffSelectionQuote.tsx` and `files/T4FileSelectionQuote.tsx`; side-chat seeding lives in `chat/t4/sideChatSelection.ts` and `useSideChatCitations.ts`.
  - Selecting text in the right-panel file preview (rendered Markdown, editable code editor, read-only source preview, and other text/document previews), right-panel Diff view (`DiffPanel`), or bottom/right-panel Terminal (`ThreadTerminalDrawer`) uses the inline actions from #31 in `SelectionActionCapsule`.
  - Clicking **Cite** (`添加到对话`) inserts a compact `review-comment` chip (for files/diffs, with file path, line range, and selected excerpt) or `terminal` chip (for terminals, with terminal label, line range, and output) into the main chat composer draft and focuses the main composer—without changing wire contracts, stealing terminal focus while typing, or interfering with line-gutter inline review comments.
  - **Ask in side chat** always starts a new tab. **Add to side chat** inserts the same chip in the active side chat and focuses its composer. When a file, diff, or terminal occupies the panel, offer append only if exactly one eligible side chat is open under the same parent.

### 34. Antigravity Global User MCP Config Reuse with Isolated Helper Profile

<!-- t4-lock: antigravity-user-mcp-config -->

- **Status**: `Locked`
- **Surfaces**: Server (Antigravity provider & text generation)
- **Protected Paths**:
  - `apps/server/src/provider/antigravityAuthSupport.ts`
  - `apps/server/src/provider/Drivers/AntigravityDriver.ts`
  - `apps/server/src/textGeneration/AntigravityTextGeneration.ts`
- **Non-Negotiable Invariants**:
  - Antigravity's private `GEMINI_HOME` links (Unix/macOS) or copies (Windows) the user's global `~/.gemini/config/mcp_config.json` (falling back to `~/.gemini/antigravity/mcp_config.json`) into `<profileDirectory>/config/mcp_config.json`, smoothly replacing 0-byte or empty `{"mcpServers":{}}` placeholders created by the Agy CLI while preserving any non-empty profile-local override and keeping T4's injected `t3-code` ACP MCP server intact.
  - Lightweight Antigravity helpers (thread title generation and prompt suggestions) run inside a scoped isolated helper `GEMINI_HOME` (`prepareAntigravityHelperProfile`) that links only `antigravity-acp` credentials/sessions and writes an empty `{"mcpServers":{}}` `config/mcp_config.json`, so external user MCP servers never block or slow down helpers while `hooks.json` remains guarded.

### 36. Unified Assistant Image Citation (Numbered Badges, Inline Comment Popover & Mobile Chip Parity)

<!-- t4-lock: assistant-image-citation -->

- **Status**: `Locked`
- **Surfaces**: Contracts, Shared, Web, Desktop, Mobile, i18n
- **Protected Paths**:
  - `packages/contracts/src/assistantCitations.ts`
  - `packages/shared/src/assistantCitations.ts`
  - `apps/web/src/lib/assistantTextSelection.ts`
  - `apps/web/src/components/chat/AssistantCitationSource.tsx`
  - `apps/web/src/components/chat/AssistantCitationChip.tsx`
  - `apps/web/src/components/chat/AssistantCitationCommentEditor.tsx`
  - `apps/web/src/components/chat/ChatMarkdownMedia.tsx`
  - `apps/web/src/components/chat/ChatComposer.tsx`
  - `apps/web/src/t4-overrides.css`
  - `apps/mobile/src/state/mediaActions.ts`
  - `apps/mobile/src/features/threads/ThreadFeed.tsx`
  - `apps/mobile/src/features/threads/ThreadDetailScreen.tsx`
  - `apps/mobile/src/features/threads/UserMessageCitationCard.tsx`
  - `apps/mobile/src/components/AssistantCitationSheet.tsx`
  - `apps/web/src/components/chat/t4/assistantCitationChipParts.tsx`
  - `apps/web/src/components/chat/t4/assistantCitationImage.tsx`
  - `apps/web/src/components/chat/t4/assistantImageQuote.tsx`
  - `apps/mobile/src/features/threads/t4/assistantImageCitationSource.ts`
  - `apps/web/src/components/chat/t4/useComposerMediaCitations.ts`
- **Non-Negotiable Invariants**:
  - `AssistantCitation` (`t3-citation://v1/...`) carries optional `image: { name, index, ref? }` metadata so quoted assistant images share the exact same sequential numbering (`1, 2, 3...`), comment binding, provider expansion (`<assistant_citations>`), and cross-device synced drafts as text citations.
  - On **Web/Desktop**, quoting an image inside an assistant message (via the hover bottom-right quick-cite button or right-click **Quote image** / `引用图片`) attaches the image file for the multimodal model (`skipImageInlineChip: true`), inserts the unified citation chip, shows a sequential blue numbered badge + blue outline on the image, and immediately opens the inline comment popover anchored to the image; clicking the badge reopens the comment editor, and clicking a sent image citation card jumps back to and pulses the cited image.
  - On **Mobile**, quoting an image inside an assistant message attaches the image file (`appendReference: false`) and inserts the unified inline citation chip directly into the bottom composer with keyboard focus (matching Mobile's native text citation flow), with tap-to-edit via `AssistantCitationSheet` and unified image + comment cards in sent user messages (`UserMessageCitationCard`).

### 37. Usage Model Breakdown Redesign (Model vs Harness Separation & Bare Vendor Icons)

<!-- t4-lock: usage-model-breakdown -->

- **Status**: `Locked`
- **Surfaces**: Shared, Mobile (iPhone & iPad), Web, Desktop
- **Protected Paths**:
  - `packages/shared/src/usageModelPresentation.ts`
  - `apps/mobile/src/features/usage/UsageBrandIcon.tsx`
  - `apps/mobile/src/features/usage/UsageRouteScreen.tsx`
  - `apps/web/src/components/usage/UsageBrandIcon.tsx`
  - `apps/web/src/components/usage/UsagePage.tsx`
  - `apps/web/src/components/usage/UsageModelDialog.tsx`
  - `apps/web/src/components/usage/t4/UsageBreakdownT4.tsx`
  - `apps/mobile/src/features/usage/t4/UsageBreakdown.tsx`
- **Non-Negotiable Invariants**:
  - `parseUsageModelDisplay` formats raw model IDs into human-friendly display names (`gemini-4-neon` → `Gemini 4 Neon`, `claude-opus-5-5` → `Claude Opus 5.5`, `gpt-6.2-sol` → `GPT-6.2-Sol`, `group/auto-claude-haiku-5-5` → `Claude Haiku 5.5` with muted monospace `routePrefix: "group/auto"`) and matches the vendor brand icon against the **model family** first (so e.g. `gemini-4-neon` invoked via Claude Code still displays the Gemini logo).
  - Model vendor icons (`UsageModelVendorIcon`) render **bare** (no gray background tile/box), matching `ProviderIcon` across the rest of T4 Code, with monochrome icons inheriting `text-foreground` / `dark:invert` and falling back to the harness provider icon when unrecognized.
  - Usage → Breakdown → Model rows clearly separate the two concepts—**Model** (left bare vendor icon + top-line friendly name + optional monospace route prefix) vs **Harness** (second line `● <Harness Name> · <Share>` + slim relative progress bar tinted with the harness provider color)—with aligned model cell + dialog title presentation on Web/Desktop (`usage/t4/UsageBreakdownT4.tsx`).
  - Mobile Usage cards (`UsageRouteScreen.tsx` & `UsageBreakdown.tsx`) keep strict outer-over-inner spacing hierarchy (`intra-item 2–6px < inter-row/col 12–14px < card outer padding 16–18px < section gap 24px`) by owning outer padding on the card wrapper rather than doubling per-row `p-4` padding; both Web and Mobile place `(partial)` in the `Cache savings (partial)` label (`formatCacheSavingsLabel` / `formatCacheSavingsValue`) so the KPI amount never wraps mid-token.

### 38. Server-Atomic Safe Kill, ActiveWait Protection & Cross-Surface Needs Decision (`T4 Thread Lifecycle`)

<!-- t4-lock: t4-thread-lifecycle-safe-kill -->

- **Status**: `Locked`
- **Surfaces**: Contracts, Server (`ThreadLifecycleService`, `ThreadSettlementService` & `StorageCleanup` ActiveWait guards), Client Runtime, Web/Desktop (`/board` Safe Kill + Waiting age, `useThreadActions`), Mobile (`ThreadListFilters` Needs decision pill, `useThreadListActions` Safe Kill), i18n
- **Protected Paths**:
  - `packages/contracts/src/t4/threadLifecycle.ts`
  - `apps/server/src/t4/lifecycle/ThreadLifecycleService.ts`
  - `packages/client-runtime/src/t4/threadLifecycle.ts`
  - `apps/web/src/state/threadLifecycle.ts`
  - `apps/web/src/components/t4/lifecycle/SafeKillDialog.tsx`
  - `apps/mobile/src/state/threadLifecycle.ts`
  - `apps/mobile/src/features/home/t4/useNeedsDecisionFilter.ts`
- **Non-Negotiable Invariants**:
  - `ThreadSettlementService` and `StorageCleanup` both query `ActiveWaitService.hasActiveWait` (fail-closed) so threads with active T4 peer-thread or CI waits are never auto-settled or stripped of their worktrees while waiting.
  - `t4.lifecycle.inspectKill` (`AuthOrchestrationReadScope`) and `t4.lifecycle.safeKill` (`AuthOrchestrationOperateScope`, plus server-enforced `AuthSourceControlWriteScope` when removing worktrees), gated by `capabilities.threadSafeKill`, inspect dirty files, unmerged commits (`merge-base --is-ancestor`), detached HEAD, paused git operations, unpushed submodules, shared worktrees, project root checkouts, open terminals, live provider sessions, and active waits/dispatched peer targets, then execute atomic `Stop → drain active waits (+ optional interruptDispatchedTargets) → archive/delete → linked worktree removal` under `withWorkspaceLease` with server-side `confirmation_required` enforcement.
  - Web/Desktop `/board` (`TaskBoardPage.tsx`, preserving all Lock #3 invariants) surfaces waiting-age badges on `attention` cards and a hover Safe Kill button opening `SafeKillDialog`; `useThreadActions.deleteThread` upgrades worktree deletion to `inspectKill` + `safeKill` when `capabilities.threadSafeKill === true`.
  - Mobile (`ThreadListFilters.tsx` + `HomeScreen.tsx`, preserving Lock #5 bottom 5-tab dock untouched) adds a `Needs decision` Liquid Glass filter pill (with count badge and Reset `×` support), and `useThreadListActions.confirmDeleteThread` inspects and runs atomic `safeKill` for worktree-backed threads so deleting from Mobile cleanly removes linked worktrees instead of orphaning them.

### 39. T4 Plugin Center (`T4 Plugins`)

<!-- t4-lock: t4-plugin-center -->

- **Status**: `Locked`
- **Surfaces**: Contracts, Server (`T4PluginService`, `T4PluginRunner`, `T4PluginCacheStore`), Client Runtime (`T4PluginLinkBatcher`), Web/Desktop (`/plugins`, `/settings/plugins`, `PluginExternalLink`, `PluginCenterPage`), Mobile (`SettingsPluginsRouteScreen`, `useEnrichedLinkVariants` hook without touching locked `EnrichedMarkdownText.tsx`), i18n
- **Protected Paths**:
  - `packages/contracts/src/t4/plugin.ts`
  - `packages/client-runtime/src/t4/plugins.ts`
  - `apps/server/src/t4/plugins/`
  - `apps/web/src/state/plugins.ts`
  - `apps/web/src/components/t4/plugins/`
  - `apps/web/src/routes/_chat.plugins.tsx`
  - `apps/web/src/routes/_chat.settings.plugins.tsx`
  - `apps/mobile/src/state/plugins.ts`
  - `apps/mobile/src/features/settings/SettingsPluginsRouteScreen.tsx`
- **Non-Negotiable Invariants**:
  - Declarative contribution points (`t4-plugin.json`) + server-side isolated `exec` subprocess runtime (JSON-RPC 2.0 over stdio, process-group timeout cleanup, env whitelist excluding tokens, circuit breaker, `T4_PLUGINS_DISABLED=1` kill switch) + isolated external storage under `<stateDir>/plugins/` (`t4-registry.json`, `packages/`, `data/<id>/cache.sqlite`, `data/<id>/config.json`, `logs/<id>.log`) with zero mutation of chat messages or `statev2.sqlite` / `t4.sqlite`.
  - Standard T4 Code builds ship with an empty built-in plugin catalog (`getBuiltinPluginBundles() => []`); third-party or organization-specific plugins are installed externally via `inspectLocal` hash verification (`expectedPackageHash`) + explicit trust approval. Corrupted registries are backed up without resurrecting disabled or uninstalled plugins.
  - Link-resolver plugins resolve bare URLs in batches into native icons, titles, and hover metadata cards while preserving original URLs via `data-markdown-copy` on bare links and preserving custom markdown link labels.
  - Plugin Center is reachable from Settings (`/settings/plugins`, Mobile Settings → Plugins) and Command Palette (`Open Plugin Center` → `/settings/plugins`), gated by `capabilities.plugins` (the main Web/Desktop sidebar bottom utility bar intentionally omits the Plugins icon, while `/plugins` remains routed for backward compatibility).

### 40. Mobile Pending Q&A Redesign & Option + Supplement Coexistence

<!-- t4-lock: mobile-qa-redesign -->

- **Status**: `Locked`
- **Surfaces**: Mobile (iPhone & iPad), Server (Antigravity elicitation note routing)
- **Protected Paths**:
  - `apps/mobile/src/features/threads/mobilePendingUserInput.ts`
  - `apps/mobile/src/features/threads/PendingUserInputCard.tsx`
  - `apps/mobile/src/features/threads/QuestionAttachments.tsx`
  - `apps/mobile/src/features/threads/QuestionAnswerHistory.tsx`
  - `apps/mobile/src/features/threads/pendingUserInputLayout.ts`
- **Non-Negotiable Invariants**:
  - Selecting an offered option and typing in the input below **coexist** without clearing each other: tapping an option keeps any typed supplementary note (placeholder switches to `Add a note (optional)` / `补充说明（可选）`), tapping an active single-select option again deselects it, and submitting combines option(s) + supplementary text via `<option>\n\n<note>` (single-select) or appending `\n\n<note>` to the last selected value (multi-select), routed cleanly to `qN_other` in `AntigravityProtocol` and resolved cleanly by `getQuestionAnswerText`.
  - Pending questions use a restrained monochrome iOS layout: single-row header with quiet `answered / total` counter, hairline dividers + `1 · header` numbering between questions (no nested gray cards), grouped iOS option container (`rounded-2xl border border-border bg-card`) with monochrome ink checkmark circles/boxes, adaptive max height (`expandToFullAvailableHeight` for multi-question/long prompts), and a single-line `rounded-[22px]` composer pill with bare inline `+` attachment button on the left.
  - Chat timeline expanded Q&A (`QuestionAnswerHistory`) separates questions with hairline dividers and `1.`/`2.` numbering, keeps questions muted (`text-foreground-muted`), and highlights user answers with a left accent hairline (`border-l-2 border-border`) and primary-ink text (`font-t3-medium text-foreground`), splitting primary choice and supplementary note onto separate lines when present.

### 41. iOS Alternate App Icon Switcher (8 Liquid Glass Icons, Frosted Glass Blue Default)

<!-- t4-lock: ios-alternate-app-icons -->

- **Status**: `Locked`
- **Surfaces**: Mobile (iOS — iPhone & iPad)
- **Protected Paths**:
  - `apps/mobile/plugins/withIosAlternateAppIcons.cjs`
  - `apps/mobile/src/native/native-app-icon.ts`
  - `apps/mobile/src/features/settings/appearance/sections/AppIconAppearanceSection.tsx`
  - `assets/light/app-icon.icon/`
  - `assets/blueprint/`
- **Non-Negotiable Invariants**:
  - Production iOS builds default to the **Frosted Glass · Blue** (`assets/dev/app-icon.icon`) Liquid Glass app icon and bundle seven alternate native `.icon` sets (`AppIconBlack`, `AppIconNightly`, `AppIconLight`, `AppIconBlueprintBlue`, `AppIconBlueprintBlack`, `AppIconBlueprintNightly`, `AppIconBlueprintLight`) via `withIosAlternateAppIcons.cjs` (`ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES` + `ASSETCATALOG_COMPILER_INCLUDE_ALL_APPICON_ASSETS = YES`), covering two cohesive styles (4 Frosted Glass stacked-card icons + 4 minimalist Blueprint icons, with `AppIconBlueprintNightly` preserving the classic starry-night clouds artwork).
  - Settings → Appearance exposes a two-row 8-icon iOS switcher (`AppIconAppearanceSection`, Frosted Glass × 4 and Blueprint × 4) backed by `T3NativeControlsModule.getAlternateIconState` / `setAlternateIconName`, degrading gracefully (hidden without crashing) on older native binaries running an OTA before the native build is installed.

### 42. Native Desktop/Web UI Text Selection Guard (`user-select: none` Chrome + Content Allowlist)

<!-- t4-lock: native-ui-user-select -->

- **Status**: `Locked`
- **Surfaces**: Web, Desktop (Electron)
- **Protected Paths**:
  - `apps/web/src/t4-overrides.css`
  - `apps/web/src/t4-native-selection.browser.test.tsx`
  - `assets/themes/t4-soft.json`
- **Non-Negotiable Invariants**:
  - `apps/web/src/t4-overrides.css` sets `user-select: none` on `html, body` and interactive chrome (`button`, `[role="button"]`, `[role="tab"]`, `[role="menuitem"]`, `[role="option"]`, `kbd`) inside `@layer base` so app UI chrome feels native rather than web-selectable, while Tailwind utilities (`select-none`, `select-text`) and unlayered rules in `index.css` still take precedence without `!important`.
  - Keep Lock #42 and other theme-invariant structural overrides in `apps/web/src/t4-overrides.css` rather than switchable Theme JSON so switching themes never regresses copy/drag selection, scrollbar hiding, CJK tables, citations, or the Power Slider; user-switchable visual themes and `sidebarRowLayout` rely on upstream's official Theme system, and frontend T4 extensions use compile-time `*/t4/` modules rather than a runtime UI plugin platform.
  - Selectable content surfaces remain explicitly `user-select: text`: text inputs/textareas/`contenteditable`/`.composer-tiptap`/`.ProseMirror`, `.chat-markdown`, `[data-assistant-citation-source]`, `article`, `diffs-container` (so `@pierre/diffs` Shadow DOM inherits selectable text), `[data-preview-row]`, `pre`, non-control `code`, non-sidebar `[data-slot="alert-description"]`, interactive file-path tooltips (`MarkdownFileLink`, `ComposerPromptEditorTiptap`, `UserMessageContextChips`), revealed `RedactedSensitiveText`, command outputs, queued message previews, plain-text PR comments, file preview Select-All containers (`VirtualTablePreview`, `ChunkedMarkdown`, `BinaryViewer`), and Project Todo body previews.

### 43. iOS Low Power Mode Automatic Performance Degradation

<!-- t4-lock: ios-low-power-mode-degradation -->

- **Status**: `Locked`
- **Surfaces**: Mobile (iOS — iPhone & iPad)
- **Protected Paths**:
  - `apps/mobile/src/lib/lowPowerMode.ts`
  - `apps/mobile/src/lib/lowPowerMode.test.ts`
- **Non-Negotiable Invariants**:
  - `T3NativeControlsModule.swift` exposes synchronous `isLowPowerModeEnabled()` and `lowPowerModeChange` events (observing `NSProcessInfoPowerStateDidChange`), consumed via OTA-safe `useLowPowerModeEnabled()` in `apps/mobile/src/lib/lowPowerMode.ts` (falling back safely to `false` on Android or older native binaries).
  - Normal mode visuals remain 100% untouched; when iOS Low Power Mode is active (`lowPowerMode === true`), `GlassSurface`/`FloatingWorkingControl` fall back from live Liquid Glass & 28pt shadows, `GlassBackdrop`/`BrowserBar` skip `<BlurView>`, `ListSection` drops 8pt card shadows, `ShimmeringWorkContent` pauses shimmer timers & `<MaskedView>`/`<Svg>`, `MobileReasoningPowerSlider` pauses its starfield loop, work-log/thread-list/PR layout & enter/exit transitions snap immediately, and list offscreen `drawDistance` halves.

### 44. Collapsible Thread Details Machine Load & Dual-Mode History Graph

<!-- t4-lock: thread-details-machine-load -->

- **Status**: `Locked`
- **Surfaces**: Contracts, Server (`HostResources`), Web, Desktop, i18n
- **Protected Paths**:
  - `apps/web/src/components/chat/t4/ThreadDetailsMachineLoad.tsx`
  - `apps/web/src/components/chat/t4/ThreadDetailsMachineLoad.logic.ts`
- **Non-Negotiable Invariants**:
  - `ThreadDetailsMachineLoad` (`chat/t4/ThreadDetailsMachineLoad*`) renders as an independent `ThreadDetailsBlocks` section positioned **above** `Context` (default order: `... → Changes → divider → Machine load → divider → Connectors → Context`, with `Context` always anchored at the very bottom, and reorderable via drag) that starts collapsed as a single `h-8` clickable row with a flush-left `12px` `Load` (`负载`) label (no leading icon, matching `Usage` and `Context`) and right-aligned compact telemetry (`24% · 18/32G · 412G/1T`, muted denominators, single-metric warning/error tint under pressure) with no right disclosure chevron and zero vertical shift (`pt-2`) when toggled.
  - Clicking the header row switches the right subtitle to `Last 2m` (`近 2 分钟`, 24 samples at 5s interval) and expands 3 aligned detail rows (`CPU`, `Memory`, `Disk`): `CPU` shows `<1m load> / <cpu%>` (omitting load when unavailable, e.g. Windows/older servers) and `Memory` shows `used / total`; both rows render bare 24-slot inline SVG history graphs (**no box background, no shaded gradient fill**) backed by `HostResources`'s zero-subprocess in-memory 24-point ring buffer (`loadAverage`, `cpuHistory`, `memoryHistory` on `HostResourcesSnapshot`).
  - Clicking either the CPU or Memory history graph toggles **both graphs together** between 24-bar histogram (`"bars"`, default) and 1.35px stroke sparkline (`"line"`), persisted in `localStorage` (`t4code:machine-load-chart-mode`), while `Disk` keeps the 3px hairline progress bar and multi-disk `DiskTooltip` with `T4` storage badge.

### 45. Official Apple Product Bezels & Flagship Synthetic Device Frames

<!-- t4-lock: device-apple-bezels -->

- **Status**: `Locked`
- **Surfaces**: Web, Desktop
- **Protected Paths**:
  - `apps/web/src/components/device/t4/deviceBezels.ts`
  - `apps/web/src/components/device/t4/deviceBezels.test.ts`
  - `apps/web/src/components/device/t4/SyntheticDeviceBezel.tsx`
  - `apps/web/src/components/device/t4/bezels/`
- **Non-Negotiable Invariants**:
  - Bundles 12 trimmed, 1200px 2x WebP official Apple Product Bezels (`~115 KB` total across iPhone 17/17 Pro/17 Pro Max/Air, iPhone 18 Pro/18 Pro Max, iPad Pro 11"/13", iPad Air 11"/13", iPad mini, and iPad A16; older Dynamic Island iPhones reuse matching iPhone 17 series bezels) with pixel-measured transparent screen opening coordinates and inner squircle clip ratios.
  - Android phones render a zero-asset, aspect-ratio-adaptive Xiaomi 18 Pro–style flagship studio vector hardware frame (`SyntheticDeviceBezel`: ultra-slim four-equal-width bezel, tighter concentric screen/body corners, brushed flat-edge titanium rail, upper volume rocker + lower power key, subtle top-edge earpiece slit, and no in-screen camera cutout), while Android tablets and non-Dynamic-Island iOS devices keep matching studio frames instead of the chunky procedural 3D gray fallback.
  - In `DeviceStreamView` (when `allowPhoneView` is true; compact floating mini-player and raw flat tests remain bezel-free), all non-Duo / non-actively-folded devices default to this crisp 2D real-hardware bezel view (while keeping the 3D `<Box />` rail toggle available), rotating accurately across portrait, upside-down, `landscape_left`, and `landscape_right` orientations without breaking screen touch hit-testing, focus, or accessibility overlays.

### 46. Chinese / CJK-Friendly Composer Markdown & Direct `@` Mentions

<!-- t4-lock: cjk-composer-markdown-and-mentions -->

- **Status**: `Locked`
- **Surfaces**: Shared (`packages/shared`), Web, Desktop, Mobile (iOS & Android)
- **Protected Paths**:
  - `packages/shared/src/t4/cjkComposerTrigger.ts`
  - `packages/shared/src/t4/cjkMarkdownEdit.ts`
  - `apps/web/src/t4/composerCjkMarkdown.ts`
  - `apps/web/src/t4/composerCjkMarkdown.test.ts`
- **Non-Negotiable Invariants**:
  - Typing `@` or full-width `＠` directly after CJK characters without a preceding space (e.g. `帮我看看@` / `帮我看看＠Chat`) opens the mention picker across Web, Desktop, and Mobile while continuing to ignore ASCII email addresses (`alice@example.com`) and line references (`@app.ts:42`). Accepting a file, model, thread, or machine mention directly after a CJK character prepends an ASCII space (`withCjkTriggerLeadingSpace`) so every client and timeline parser renders the chip cleanly without mutating text while typing.
  - Web/Desktop (`ComposerCjkMarkdownExtension` + `convertCjkCodeFenceOnEnter` / `exitCjkCodeBlockOnClosingFence`) and Mobile (`normalizeCjkMarkdownEdit` wired into `ComposerEditor`) support Chinese/full-width IME Markdown shortcuts normalized into standard CommonMark: blockquotes (`》 `, `＞ `, `〉 `), headings (`＃ `..`＃＃＃＃＃＃ `), ordered lists (`1、 `, `1。 `, `1． `, `1） `), bullet lists (`· `, `• `, `・ `, `－ `, `＊ `, `＋ `), task lists (`- 【 】 `, `－ 【x】 `, bullet `【 】 `), horizontal rules (`－－－`, `＊＊＊ `, `＿＿＿ `), code fences on Enter (`···`, `···lang`, `｀｀｀`, `～～～`), full-width space (`\u3000`) normalization, and CJK-adjacent inline marks (`这是**重点**`, `这是*斜体*`, `这是~~删除~~`, `＊＊bold＊＊`, `＊italic＊`, `～～strike～～`, `｀code｀`) while leaving ordinary Chinese prose (`史蒂夫·乔布斯`, `——鲁迅`, `【需求】`, `价格～100`) untouched.

### 47. OpenAI `cyberPolicy` Recovery Banner & Subagent-Aware Handoff

<!-- t4-lock: cyber-policy-recovery -->

- **Status**: `Locked`
- **Surfaces**: Shared (`packages/shared`), Server (`packages/provider-core`), Web, Desktop, Mobile (iOS & Android)
- **Protected Paths**:
  - `packages/shared/src/t4/cyberPolicyRecovery.ts`
  - `packages/shared/src/t4/cyberPolicyRecovery.test.ts`
  - `packages/provider-core/src/server/handoffBudget.ts`
  - `apps/web/src/t4/CyberPolicyRecoveryBanner.tsx`
  - `apps/mobile/src/t4/CyberPolicyRecoveryCard.tsx`
- **Non-Negotiable Invariants**:
  - When a thread fails with OpenAI's `cyberPolicy` safety flag (`errorCode === "cyberPolicy"` or canonical cybersecurity-flag error message fallback), Web/Desktop (`useCyberPolicyRecovery` / `CyberPolicyRecoveryBanner` hooked minimally into `ChatView.tsx`, suppressing duplicate raw `ThreadErrorBanner` text) and Mobile (`CyberPolicyRecoveryCard` hooked minimally into `ThreadDetailScreen.tsx`) explain that follow-ups in the same poisoned Codex context will usually be blocked again and offer one-click recovery actions: **Switch model & continue** (offering only ready, installed, authenticated, thread-allowed cross-provider models such as Antigravity/Claude and continuing via handoff while keeping the composer's selected model in sync) and **Revert flagged turns** (`restoreFiles: false`, walking back across any contiguous trailing streak of `cyberPolicy`-blocked runs to the preceding active run's checkpoint without modifying working-tree files and restoring the first flagged user prompt only when the draft is empty).
  - `historicalMessage` in `packages/provider-core/src/server/handoffBudget.ts` (shared by cross-provider context handoffs, missed-history replay, and git PR digests) includes compact `subagent` summaries with `childThreadId` and bounded output so the receiving model after a switch does not lose track of recently completed delegated reviews.

---

### 48. Mobile Chat Input Controls & Quick Photo Sheet

<!-- t4-lock: mobile-chat-input-controls -->

- **Status**: `Locked`
- **Surfaces**: Mobile
- **Protected Paths**:
  - `apps/mobile/modules/t3-native-controls/ios/T3NativePhotoSheet.swift`
  - `apps/mobile/src/native/nativePhotoSheet.ts`
  - `apps/mobile/src/features/threads/t4/composerControls.ts`
  - `apps/mobile/src/features/threads/t4/composerControls.test.ts`
  - `apps/mobile/src/features/threads/ComposerAttachmentButton.tsx`
  - `apps/mobile/src/features/voice-input/ComposerDictationControl.tsx`
  - `apps/mobile/src/features/settings/SettingsFollowUpRouteScreen.tsx`
  - `apps/mobile/src/persistence/mobile-preferences.ts`
- **Non-Negotiable Invariants**:
  - Chat settings hide the voice input button by default without disabling dictation or removing stop and cancel controls during recording.
  - Photo library, files, camera, and add-secret actions default on and can be toggled independently in Settings → Chat → Plus menu (`showPhotoLibraryAction`, `showFilesAction`, `showCameraAction`, `showSecretAction`).
  - On iOS, when Photo Library is enabled, tapping `+` opens the Telegram-style half-sheet photo picker (`T3NativePhotoSheet.swift`, expandable to full-screen) directly for 2-tap instant single-photo attachment (tapping a photo body attaches immediately; tapping the top-right badge enters numbered multi-select with a floating confirm pill), with enabled & supported secondary actions (`files`, `camera`, `secret`) tucked into a top-right glass capsule on the same row as the close button and album dropdown (`Recents ⌄`). When Photo Library is disabled (or on Android), the plus button falls back to direct-launch for 1 action, menu for 2+ actions, and hidden for 0 actions.

---

### 49. Multi-Remote Cross-Environment Repository Matching & Company `RealmGate` Isolation

<!-- t4-lock: realm-gate-and-repo-set-matching -->

- **Status**: `Locked`
- **Surfaces**: Contracts, Server (`project`, `peer`, `scheduledTasks`, `t4/realm`), Web/Desktop, Mobile
- **Protected Paths**:
  - `packages/contracts/src/t4/realm.ts`
  - `apps/server/src/t4/realm/RealmGate.ts`
  - `apps/server/src/t4/realm/RealmGate.test.ts`
- **Non-Negotiable Invariants**:
  - `RepositoryIdentityResolver` populates optional `RepositoryIdentity.remoteKeys` for any extra configured non-local fetch remotes beyond `canonicalKey` and `origin`, and `matchProjectsByRepositoryIdentity` (shared across `RemoteDelegation`, `ThreadHandoff`, Web `useHandoffProject`, Mobile `useHandoffProject`, and Mobile `pullRequestEnvironmentFallback` via `repositoryIdentityKeysOf`) matches exact `repositoryGroupingKeyOf` first (preventing false ambiguity when a machine hosts both an upstream repo and its fork) before falling back to full remote-key set intersection across custom or renamed remotes.
  - `RealmGate` scans `[project.workspaceRoot, ...project.trackedFolders]` fail-closed so multi-repo umbrella folders containing any company git host (configured via `T4_COMPANY_GIT_HOSTS`, with explicit personal overrides via `T4_PERSONAL_GIT_HOSTS`; unknown non-public domains fail closed to `"company"` while private/local hosts stay separated) classify as `"company"`. Company-realm projects strip public Relay `webhook.url` exposure and reject Relay-forwarded webhook deliveries (`blocked_by_policy`), restrict outbound peer resolution (`PeerLinks.resolve({ directOnly: true })`) strictly to pinned-TLS direct Tailscale / RFC 1918 LAN / loopback routes (excluding relays), filter company entries out of relay `t3_project_list` / `t3_thread_search` / `listThreads`, and refuse cross-machine cloning, remote delegation, or thread handoffs into scratch or non-company destination projects.

---

### 50. Zero-Hook Proactive Bots Kernel & Cross-Device Decision Inbox (`006_ProactiveBots`)

<!-- t4-lock: proactive-bots-kernel -->

- **Status**: `Locked`
- **Surfaces**: Contracts (`t4/bot`, `t4/rpc`), Client Runtime (`t4/proactiveBots`), Provider Core (`orchestrationInstructions`), Server (`t4/bots`, `t4/mcp/BotToolkit`, `t4/persistence/T4Sqlite`, `mcp/McpToolAccess`, `orchestration-v2/ProviderTurnStartService`, `scheduledTasks/ScheduledTaskService`, `t4/ws/T4WsRpc`), Web/Desktop (`state/proactiveBots`, `components/t4/bots`, `ChatHeader`, `ChatView`, `TaskBoardPage`, `DesktopTrayCoordinator`), Mobile (`state/proactiveBots`, `features/threads/t4`, `HomeScreen`, `ThreadDetailScreen`, `ThreadRouteScreen`)
- **Protected Paths**:
  - `packages/provider-core/src/server/t4/botReporting.ts`
  - `apps/server/src/t4/bots/botQuietWake.ts`
  - `evals/mcp-tool-use/cases/t4-bot-reporting.ndjson`
  - `packages/contracts/src/t4/bot.ts`
  - `packages/shared/src/t4/botMentions.ts`
  - `packages/shared/src/t4/botMentions.test.ts`
  - `packages/client-runtime/src/t4/botAvatar.ts`
  - `packages/client-runtime/src/t4/botAvatar.test.ts`
  - `packages/client-runtime/src/t4/proactiveBotPlaybooks.ts`
  - `packages/client-runtime/src/t4/proactiveBots.ts`
  - `packages/client-runtime/src/t4/proactiveBots.test.ts`
  - `apps/server/src/t4/bots/BotBus.ts`
  - `apps/server/src/t4/bots/BotFollowUps.ts`
  - `apps/server/src/t4/bots/BotInboxDelivery.ts`
  - `apps/server/src/t4/bots/BotReceivedTasks.ts`
  - `apps/server/src/t4/bots/BotSentinelReactor.ts`
  - `apps/server/src/t4/bots/BotService.ts`
  - `apps/server/src/t4/bots/BotService.test.ts`
  - `apps/server/src/t4/bots/botAsk.ts`
  - `apps/server/src/t4/bots/botConsultation.ts`
  - `apps/server/src/t4/bots/BotTurnHooks.ts`
  - `apps/server/src/t4/bots/UntrustedIngressGuard.ts`
  - `apps/server/src/t4/mcp/BotToolkit.ts`
  - `apps/web/src/state/proactiveBots.ts`
  - `apps/web/src/components/t4/bots/BotAvatarBadge.tsx`
  - `apps/web/src/components/t4/bots/BotAvatarRichContent.tsx`
  - `apps/web/src/components/t4/bots/BotAvatarPicker.tsx`
  - `apps/web/src/components/t4/bots/botSheetStore.ts`
  - `apps/web/src/components/t4/bots/BotDutySheet.tsx`
  - `apps/web/src/components/t4/bots/BotInboxCard.tsx`
  - `apps/web/src/components/t4/bots/BotHome.tsx`
  - `apps/web/src/components/t4/bots/BotOperations.tsx`
  - `apps/web/src/components/t4/bots/BotActivityCard.tsx`
  - `apps/web/src/components/sidebar/t4/SidebarBotRow.tsx`
  - `apps/web/src/components/sidebar/t4/sidebarNavigation.tsx`
  - `apps/web/src/components/sidebar/t4/SidebarBotsRosterView.tsx`
  - `apps/web/src/components/sidebar/SidebarProjectScopeMenu.tsx`
  - `apps/web/src/components/ThreadContextChip.tsx`
  - `apps/web/src/components/chat/ThreadNameLink.tsx`
  - `apps/web/src/components/usage/t4/BotDailyReport.tsx`
  - `apps/mobile/src/features/usage/t4/BotDailyReport.tsx`
  - `apps/mobile/src/state/proactiveBots.ts`
  - `apps/mobile/src/state/entities.ts`
  - `apps/mobile/src/lib/botAvatar.ts`
  - `apps/mobile/src/lib/enrichedLinkPresentation.ts`
  - `apps/mobile/src/native/ProjectChipIconImages.tsx`
  - `apps/mobile/src/persistence/botRoster.ts`
  - `apps/mobile/src/features/home/useChatThreads.ts`
  - `apps/mobile/src/features/threads/thread-title-rename.ts`
  - `apps/mobile/src/features/home/HomeRouteScreen.tsx`
  - `apps/mobile/src/features/threads/ThreadNavigationSidebar.tsx`
  - `apps/mobile/src/features/bots/BotsScreen.tsx`
  - `apps/mobile/src/features/bots/MobileBotAvatar.tsx`
  - `apps/mobile/src/features/threads/t4/BotDutySheet.tsx`
  - `apps/mobile/src/features/threads/t4/BotInboxCard.tsx`
  - `apps/mobile/src/features/threads/t4/BotHome.tsx`
  - `apps/mobile/src/features/threads/t4/BotOperations.tsx`
  - `apps/mobile/src/features/threads/t4/BotActivityCard.tsx`
  - `apps/mobile/src/features/threads/t4/useThreadDetailBotFeed.tsx`
  - `apps/mobile/src/features/threads/t4/t4ThreadHeader.tsx`
- **Non-Negotiable Invariants**:
  - Resolve Bot mentions and links by environment and root thread ID. Use the specialist's configured avatar in the composer, sent messages and replies. A known Bot awaiting its profile keeps a neutral icon. Other threads retain their project icons.
  - Show the avatar dot only while the Bot is working, including an incoming isolated task even when a separate decision is pending. Keep the decision count and alert priority. A queued task or a task waiting on another thread shows as waiting on both the task card and the receiving Bot.
  - Show incoming isolated assignments in the receiving Bot’s main chat on web, desktop and mobile. Read the latest 40 requests per Bot from its task threads on demand, including follow-up rounds. Show the sender, task preview, time and run state, and open the original task locally. Keep private context, consultations and direct chat messages out of this feed. Never post a second prompt or wake the Bot for a receipt.
  - Health checks follow scheduled work, delegated runs, and dated commitments across the Bot’s assigned projects within its realm. Detect 15 minutes of stalled progress or backlog and three distinct failures. Waiting on a person exempts that run alone. Never resume held work, stop the original job, or replay it. Track skipped slots separately from the last execution result. Report each missed fixed slot once.
  - Observe mode posts a local digest. Autonomous mode may recheck an ongoing problem once after 15 minutes. After 30 minutes, unresolved work reaches the local inbox even when the coordinator is busy. A manual stop applies to the interrupted work. Honor wake quotas and reconcile T3 command receipts before retrying a rejected notification.
  - Renaming a Bot from its chat updates the Bot profile and preserves the underlying thread, its title, history, and the Bot handle. When the Bots tab is available, exclude its roots from ordinary chat lists and count them as already loaded. Web remembers only scoped root IDs within the tab. Attribute isolated tasks and descendants to the receiving parent in the same environment and show outgoing waits separately.
  - Mobile caches only roster contact fields per environment. Cached rows are read-only. Keep the live list stable on short reconnects. Replace it on the first authoritative snapshot, including an empty one. Discard cached contacts on access loss, environment disablement, or cache clear.
  - Zero host/repo hook pollution: never mutate `~/.claude/*`, `~/.codex/*`, `.git/hooks`, or business repo roots. All Bot memory, sentinel probes, dynamic alarms, inbox cards, and silent check footprints persist in `T4Sqlite` migrations `006_ProactiveBots`, `007_BotQuietChecks`, `008_BotAvatarSpec`, `009_BotSlugs`, `010_BotInboxResumeThread`, `011_BotInboxTaskOwnership`, and `012_BotDutyTimers` (`t4_bots`, `t4_bot_sentinels`, `t4_bot_inbox` including `resume_thread_id`, `origin_run_id`, `thread_task_id`, `thread_task_round`, and crash-safe `resume_status`, `t4_thread_task_rounds.output_schema_json`, `t4_bot_quiet_checks`), including unique `@slug` handles (`idx_t4_bots_slug`, deterministically backfilled, stable across renames, and editable in both Web and Mobile Bot Profile tabs), avatar identity (`avatar_text`, `avatar_color`, `avatar_spec` supporting all 8 `@winkfold/avatars@2.6.1` static SVG packs plus classic Monogram mode via `packages/client-runtime/src/t4/botAvatar.ts` with `#RRGGBB` color validation, Bloom grain-filter stripping, and `<use>` inlining for `react-native-svg` parity, and `role_subtitle`), `0 / 1 / N` governed repositories (`assigned_project_ids_json`, enforcing `RealmGate` same-realm isolation so company-isolated repositories cannot be mixed with personal repositories on the same Bot), and co-governed peer devices (`peer_environment_ids_json` + automatic same-repo `canonicalKey` cross-device linkage without dual-brain cron duplication). `t4_bot_list` exposes a compact `RealmGate`-filtered directory across this machine and reachable linked environments (never returning full Charter/PinBoard history). `t4_bot_consult` spawns an ephemeral `subagent` thread under the target Bot tagged `t4:bot-consult` (excluded from `collectBotDispatchedTasks` and parent badge rollups; `parentSubagent` and `tags` are stripped from client `thread.create` commands), enforcing a three-layer read-only fence: (1) `RuntimePolicyV2` and `ProviderTurnStartService` pin `runtimeMode: "approval-required"`, `interactionMode: "default"`, `approvalPolicy: "never"`, and `sandboxPolicy: { type: "readOnly" }` while injecting the target Bot's Charter/PinBoard snapshot and `<t4_bot_consult_guard>` without updating `t4_bots.delivered_*`; (2) `UntrustedIngressGuard.isReadOnlyConsultCaller`, `McpToolAccess`, and `PeerForwarding` deny mutations, thread starts, cross-machine forwarding, and recursive consults (allowing `t3_submit_output` and `t4_bot_list`); (3) the call races completion against pending `runtimeRequests` and a capped 45-second deadline (passing `untilOutput: true` when `outputSchema` is set), hard-stopping and settling the consultation thread on failure, timeout, approval request, or caller interrupt with logged cleanup failures. `t4_bot_ask` delegates stateful work locally via `ThreadTaskService.dispatchBotTask` (reusing `ThreadTaskReactor` zero-polling wakes, cycle/circuit-breaker checks, and `chain_depth <= 5`) and across linked environments via `PeerForwarding` + `RemoteDelegation.trackExternalTask` (with `sharedThread` run-scoped cancel safety and `expectsOutput` / open-inbox hold propagation through `BotTurnHooks` and `ThreadManagementService.waitForThread`), defaulting to `delivery: "isolated_task"` subthreads tagged `t4:bot-task` under the target Bot (appearing in its existing dispatched tasks drawer with clamped `min(caller, target)` modes and per-session in-memory `<t4_bot_duty>` injection without polluting `t4_bots.delivered_*` or the Bot's 1v1 chat). On `t4:bot-task` and shared `bot_thread` runs, `t4_bot_submit_inbox` records exact `(origin_run_id, thread_task_id, thread_task_round)` ownership, scopes `dedupeKey` per task round, and stores `resume_thread_id` so `ThreadTaskReactor` holds caller completion while a Decision/Question card is open or `resume_status = 'pending'`, settles cleanly on `wakeBot: false` or expiry, and `respondInbox` resumes with the exact round's `output_schema_json` (re-binding only that single round under lock via `dispatching` CAS and recovering pending resumes on `BotSentinelReactor.sweep`). Local task threads may update the owning Bot's PinBoard via `t4_bot_pin_update` and read its `t4_bot_sentinel_status`. Only the root Bot thread may change sentinel cursors, call `t4_bot_set_alarm` or use `t4_bot_no_update`; `delivery: "bot_thread"` enforces caller mode limits and requires a `full-access` link across machines. Quiet-wake folding enforces identical disqualifiers across `BotService.recordNoUpdateAsBot`, `ProjectionStore` (TS and SQL), and `foldQuietBotTimelineEntries` (`error`, failed `command_execution`, `t4_bot_submit_inbox`, `delegate_task`, `t4_bot_ask`, `t4_thread_dispatch`).
  - The lead reports verified outcomes in the user's language and preserves risks, uncertainties and decisions. A status question gets a direct answer. Isolated tasks and consultations always answer their caller. Task receipts do not justify polling alarms or a running commentary. Refresh cached duty instructions once on upgrade without editing user Charters, PinBoards or history. `prepareBotTurn` emits a lightweight `<t4_bot_task_return>` wake hint on already-delivered automated task returns (keeping subsequent user turns at 0 bytes), `setAlarmAsBot` returns an anti-polling note while active delegated/peer/CI tasks exist, starter Playbooks avoid routine digests and polling alarms, and `t4_bot_no_update` returns a stop-silently `next` cue.
  - A successful peer or delegated return can fold only with an explicit quiet acknowledgement and no visible reply tool, tolerating pre/post-tool harness narration once `t4_bot_no_update` succeeds (matching scheduled checks on both live and cold shells). Verify the originating server message and projected outcome. Leave unacknowledged task returns, questions, failures, steers, new dispatches and decisions visible. Preserve the previous unread result across quiet runs, including on restart. Keep folded entries recoverable on every client, recognize queued `message:t4-bot-wake:` / `message%3At4-bot-wake%3A` notifications past the 50-row `quietChecks` cap, and localize missing `sentinelKey` labels to `Task`.
  - Both Web/Desktop and Mobile display a single-line `BotActiveWorkBar` above the composer while background subagents/delegates are active (deduplicating local `peer_thread` active waits), opening single targets directly or routing multiple tasks and active header clicks to the `Tasks` tab.
  - Prefix-cache-friendly `<t4_bot_duty>` injection (`BotTurnHooks` + `ProviderTurnStartService` + `formatT4BotDutyInstructions` / `formatT4BotUntrustedTurnGuard`) delivers `Charter` (`<=2KB`, user-only), `<bot_scope>` (`0` global / `1..N` governed workspace paths + co-governed `peer_environments`), and `PinBoard` (`<=3KB`, Bot CAS `t4_bot_pin_update` + 10-entry Undo history) inline only on a fresh provider session, post-compaction turn (`isCompactionTurn` / `compaction` turn item), or revision bump—keeping subsequent turns 0-byte overhead (or a slim `<untrusted_ingress_guard>` on repeated external wakes) and preserving ordinary non-Bot system prompts untouched.
  - Zero-token `BotSentinelReactor` probes (`cwd` defaulting to `os.homedir()` for global stewards, with `interval * 2^min(failures,5)` failure backoff and reversible `archived_paused` pause/resume across `thread.archived` / `thread.unarchived`) and `ScheduledTaskService` gate heartbeats update `last_checked_at` without waking any model when fingerprints match (`SILENT:<state>` or unchanged `WAKE:<bucket>`), escalate probe errors only after 3 consecutive failures, overwrite named `t4_bot_set_alarm` entries in place (`UNIQUE(bot_thread_id, kind, sentinel_key)`), require `AuthTerminalOperateScope` when configuring shell `gateCommand`s, and defer wakes when `max_wakes_per_hour` is saturated. When an automated sentinel or alarm wake runs a model check that finds only benign noise (rejected on direct user turns), `t4_bot_no_update` records a capped 50-entry silent check footprint in `t4_bot_quiet_checks` (`UNIQUE(bot_thread_id, run_id)`), marks the run `latestRunQuiet = true` in both SQL and memory `ProjectionStore` via exact `$.toolName` matching (suppressing unread badges, chimes, and push notifications unless the user steered mid-run, while `BotTurnHooks.isOnDutyBot` protects enabled Bots from `ThreadSettlementService` auto-settlement), and folds verified quiet wake runs out of Web and Mobile 1v1 chat timelines (`foldQuietBotTimelineEntries`) with clickable inline seam dividers and reversible HUD toggles. Built-in starter Playbooks stay strictly universal (`custom-specialist` default blank, `repo-maintainer`, `inbox-ops-assistant`, and `monitor-alert-sentinel`), with zero hardcoded personal business logic or private probe paths.
  - Decision cards above the composer and their receipts must fully cover underlying messages and controls. Group the round avatar and name in one pill, with status and pagination outside it. Show one collapsible, pageable request per chat, keep drafts separate, require an explicit choice and confirmation, and only send a visible note. Copy just the request and options. Acknowledging push retries is independent of answering.
  - `t4_bot_submit_inbox` requires confirmed push/client delivery receipts (`pending` -> `delivered` | `failed_retrying` with exponential backoff and `RealmGate` company title/detail redaction across all governed projects) and `respondInbox` enforces TOCTOU `snapshotFingerprint` drift protection (`requiresDriftConfirmation: true` until the user explicitly confirms `acknowledgeDrift: true`).
  - `UntrustedIngressGuard` fail-closes external webhook and `untrusted_external` sentinel/alarm wakes (preserving `trustLevel: "untrusted_external"` on alarms scheduled during untrusted wakes and pinning subagent taint strictly along `relationshipToParent === "subagent"` `subagent_spawn` parent runs without affecting forks or side chats), clamping `runtimeMode` to `"approval-required"` and blocking persistent `PinBoard`/cursor poisoning, peer-thread dispatches, environment writes, and external forge mutations at `McpToolAccess` while keeping `t4_bot_submit_inbox` Decision Cards, `t4_bot_set_alarm` (with inherited untrusted taint), and `t4_bot_no_update` open.
  - The host persists timed pauses and deferred decisions, restores due work after restart, and clears obsolete timers on manual changes. Deferred decisions remain open holds without badges or delivery until due. Resolve decision receipts from the exact resume message and run in the target session. Retry and follow-up actions preserve the target draft and wait for explicit send.
  - Run a saved gate once only with both orchestration and terminal permissions and a matching sentinel revision. Execute the command without changing the production cursor, schedule, wake budget or daily counters. Keep the Bot daily report off the roster. Usage links to it only for Bots hosted on selected environments. Keep current workload separate from daily history and provider consumption. Recover interrupted reads without replaying mutations.
  - The single-row desktop and web Bot dock keeps 36px avatars and centered 10px labels in fixed-width slots. Optional short names are saved in T4 migration `014_BotShortNames` and appear only in narrow compact slots (such as the 48px desktop Bot dock, while full-width Mobile/iPad roster rows display full `bot.name` and keep `shortName` searchable). Clearing a short name restores the full name. Keep full names, thread titles and dispatch handles independent. Only hosts advertising `botShortNames` offer the field.
  - Bot avatars (`T4BotAvatar`, decoded forward-compatibly via `ReceivedT4BotAvatar`) support Winkfold packs, Monogram, live project-linked avatars (`kind: "project"`, following the project's `ProjectFavicon` with monogram fallback), and shared `ProjectIconOverride` icons (`kind: "icon"`), gated on write by `botRichAvatars`. Following upstream's project-icon pattern (`ProjectSettingsPanel` vs read-only `SettingsProjectOverviewRouteScreen`), Web/Desktop `BotAvatarPicker` provides full editing (Avatars / Project / upstream `ProjectIconPicker`), while both Web and Mobile render all avatar kinds as unified rounded rectangles (no `rounded-full` overrides, including `BotInboxCard` pills and inline composer/markdown chips via `renderBotWinkfoldSvg({ rounded: true })` squircle clip + native iOS/Android composer chip icon corner-radius clipping) sized to align optically with adjacent text edges across every surface (Mobile `MobileBotHeader` `28×28` `sm` alongside two-line `text-sm` + `text-2xs`, two-line list/card/drawer/`@` mention rows `32×32` `row`, single-line folder/mention rows `20×20` `xs`, inline pills `16×16` `inline`; Web `BotDutySheet` header `36×36` `lg`, `BotAvatarPicker` header and `BotActivityCard` rows `32×32` `md`), and mixed session list rows (`ThreadListRow` renders Bot roots with a leading `32×32` `MobileBotAvatar`, shared active/idle title brightness, and a calm neutral `Bot` pill when the dedicated `Bots` tab is hidden) without overwriting existing avatars on profile edits.
  - Older hosts can omit Bot handles on creation and subscription. Keep those Bots available in lists and chats, without offering handle editing or handle-based mentions.
  - Bot chat home uses existing environment-scoped tasks, quiet checks and sentinels. New Bot chats show duties, recent work and the next eligible check or reminder. The first page of a conversation keeps a compact summary in the scrollable history. Rows open the corresponding tab on that Bot, leaving the composer and decision cards in place. Ordinary chats and loading states keep their own placeholders.
  - Specialist UI and `@Bot` dispatch parity. Desktop/Web offers New Bot below Add project in the project filter menu for supported hosts with creation permission. The compose button still starts a thread. The horizontally scrolling avatar row below the device filter appears only when Bots are visible. It shares search, project and environment scope, and orders decisions ahead of working, on-duty and paused Bots. `⌘⇧B` focuses the row. Bot roots stay out of the project tree even when paused. Isolated tasks retain their own threads. On Mobile, `NAVIGATION_TAB_ORDER` places a dedicated `Bots` tab (`BotsScreen`) immediately right of `Chats` (`Chats / Bots / PRs / Usage`), auto-hidden when 0 bots exist (`mobileBotRootsAtom.size === 0` while not on the `bots` tab, with `Auto-hidden (no bots)` status in `Settings → Navigation tabs`), and toggleable/reorderable in `Settings → Navigation tabs` (hiding `Bots` routes Bot roots back into the mixed Chats list with a `32×32` `MobileBotAvatar` and neutral `Bot` badge), with native tab-bar icon/label registration in both `T3SidebarTabBarView.swift` (`person.2` / `person.2.fill`) and `T3WorkspaceNavigationModule.kt` (`t3_bots.xml`), matching Chats's native compact `T4 Code` header, top-right Liquid Glass Search (`magnifyingglass`) + New Bot (`plus`) toolbar buttons (`WorkspaceToolbar` / `useWorkspaceCompose`), horizontal Liquid Glass dropdown filter pills (`All environments` multi-select, `All scopes`, context-aware `Needs decision` chip, and circular `×` reset), and `MobileBotAvatar` across `BotsScreen`, `BotDutySheet`, and `@` mentions; `HomeScreen` does not pin a redundant Proactive Bots card above the Threads list (keeping only `actionableBotThreadKeys` wired into `useNeedsDecisionFilter`). Both clients keep one chat header, show decision cards above the composer and fold quiet checks in place. The Bot sheet separates memory, checks and alarms, tasks and profile. Pausing never saves drafts. Consultation and dispatch results link to the destination thread. Stop is restricted to the exact active run of a verified isolated Bot task. In both Web and Mobile composers, bare `@` pins on-duty Bots at the top (`matchComposerBotItems`, ranked by project/canonical-repo relevance -> global -> other and gated by `RealmGate`) and emits `ThreadContextRecord` (`isBot: true`) guiding the agent to dispatch work via `t4_thread_dispatch` or cross-machine delegation.

---

### 51. Local ACP Quick-Fill Presets (`DeepSeek Harness / dsh`)

<!-- t4-lock: local-acp-presets -->

- **Status**: `Locked`
- **Surfaces**: Web / Desktop (`AddProviderInstanceDialog`, `AcpRegistrySearchStep`, and all callers including Settings → Providers, Composer `+ Add provider`, and Welcome)
- **Protected Paths**:
  - `apps/web/src/components/settings/t4/localAcpPresets.ts`
  - `apps/web/src/components/settings/t4/LocalAcpPresetCards.tsx`
  - `apps/web/src/components/settings/t4/localAcpPresets.test.ts`
- **Non-Negotiable Invariants**:
  - Keep preset definitions and UI isolated under `apps/web/src/components/settings/t4/` with minimal hook points in `AddProviderInstanceDialog.tsx` and `AcpRegistrySearchStep.tsx`, maintained strictly as a general-purpose community ACP quick-fill preset with zero personal identifiers or machine-specific paths.
  - Provide a one-click **DeepSeek Harness (`dsh`)** quick-fill entry both beside `Show more` on Step 0 (when `acpRegistry` is allowed by managed policy) and inside `AcpRegistrySearchStep` (matched offline against `deepseek` / `dsh` queries so searching never falls into an empty-state dead end), pre-filling `{ source: "local", commandPath: "dsh", commandArgs: ["--profile", "acp"] }` and label `"DeepSeek Harness"`.
  - Render the bundled DeepSeek brand logo (`PROVIDER_BRAND_ICONS.deepseek` via `localAcpBrandIconUrlForCommandPath` / `resolveLocalAcpBrandIcon`) for `dsh` local ACP instances across the quick-fill button, preset card, Web/Desktop `ProviderInstanceIcon` / `ProviderInstanceCard`, server `acpRegistry` snapshots (`t4-brand:deepseek`), and Mobile `ProviderIcon` (without relaxing `resolveOfficialAcpRegistryIconUrl` or breaking native raster chip decoding in `contextChipIconSource.ts`).

---

### 52. One-Click Remembered Secrets (`SecretRequestCard` Web & Mobile)

<!-- t4-lock: remembered-secrets -->

- **Status**: `Locked`
- **Surfaces**: Web / Desktop, Mobile, Client-Runtime (`packages/client-runtime/src/t4/rememberedSecrets.ts`)
- **Protected Paths**:
  - `packages/client-runtime/src/t4/rememberedSecrets.ts`
  - `apps/web/src/components/chat/t4/T4RememberedSecretControls.tsx`
  - `apps/mobile/src/features/threads/t4/T4RememberedSecretControls.tsx`
- **Non-Negotiable Invariants**:
  - Preserve one-click approval with remembered machine secrets (`Approve with saved password`), `Remember on this machine for one-click approval next time`, `Enter manually`, `Forget`, `Use saved`, and automatic fallback to manual entry on `remembered_not_found`, while keeping host edits in Web and Mobile `SecretRequestCard.tsx` minimal.

---

## Retired Customizations

Reverted to upstream because upstream now covers the need (keep these out of future ports):

- 2026-12-11: T4 launch groups (`groupedUnderThreadId`, from unmerged upstream #15988) → upstream named Thread groups (Labs). Compact pill composer (former #28) → upstream collapsed mobile composer. Update Everything dialog redesign (former #35) → upstream dialog. T4 standalone popout window → upstream pop-out. Selection-toolbar `Add to side chat` → upstream `Ask in side chat`. Custom `environmentLabel` → upstream `environmentName` (one-time carry-over in `ServerEnvironment.ts`).
- 2026-12-11: Mobile model sheet redesign (half-sheet with tab strip, Std/Fast switcher, glass footer, 38pt rows) → upstream sheet; only the reasoning capsule slider and favorites order stay (#1). Mobile settings home colored tiles → upstream. Environment row tiles / status ring (`ConnectionEnvironmentRow`, `CloudEnvironmentRows`, `LocalEnvironmentList`) → upstream rows (#15). Mobile queued-messages Liquid Glass sheet (`ThreadQueueControl`) → upstream look. Web/desktop provider-card version header (`vX · Up to date`, refresh button, `↑` badge) → upstream update action (#16). Markdown table card view (`MarkdownTableCards`) → table view only (#26).
- 2026-12-28: Removed dead zero-telemetry orphan `TelemetryExportSettings.tsx` (and its test), retired obsolete mobile duplicate utility copies (`formatBytes`, `guestShareAvailability`, `messageTimestamp`) in favor of upstream `@t3tools/shared` and `@t3tools/client-runtime` exports, aligned `ThemeSettings.tsx` / `DiagnosticsSettings.tsx` / `SharedTooltip` web components and pruned `c4c0b716c2` upstream test suites back to `b663429d68`, and extracted inline host hooks from `ThreadDetailScreen.tsx`, `ThreadHeader.tsx`, and `Sidebar.tsx` into isolated `*/t4/` modules.
- 2026-12-28 (Round 2): Extracted inline T4 host blocks across Web, Mobile, Client-Runtime, and Server (`SecretRequestCard` remembered secrets, `ScheduledTasksSettings` sorting, `ThreadRouteScreen` Bot duty, `ThreadTimeline` Bot folding, `settingsSearch` entries, Web/Mobile safe-delete hooks, Mobile server auto-update settings, `ProjectionStore` silent-wake + fallback SQL, `ws.ts` Tailscale/usage helpers, `server.ts` Tailnet TLS wiring, `ThreadHandoff` project matching) into isolated `*/t4/` modules; aligned stale docs, pruned `#49319` upstream tests with standalone `*.t4.test.ts(x)` coverage, and aligned unlocked product drift (`RightPanelTabs` multi-select tabs, `PullRequestRouteScreen`, `ThreadGitControls`, `DesktopConnectionCatalogStore`, `threadRequests`, `HtmlRender`, `TaskFolders`, and server Top 7 import hygiene).
