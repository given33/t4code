---
name: t4-upstream-sync
description: High-speed, lock-safe workflow for syncing upstream/main commits into T4 Code (~15-25 min for daily syncs, ~30-45 min for 200+ commits), using deterministic static gates + tiered single-reviewer verification (gpt-6.2-sol / gpt-6.2-astra, escalating to dual review with Opus 5.5 only for high-risk core refactors), landing on main, and handing off to T4 Code｜发布管理员. Use whenever asked to sync, merge, or port upstream commits into T4 Code.
---

# T4 Upstream Sync Playbook

Target wall-clock budget: **15–25 minutes** for daily syncs (30–120 commits) and **30–45 minutes** for large syncs (150–300 commits), with **zero regressions** to all locked T4 customizations in `T4_CUSTOMIZATIONS.md` and minimal review token spend.

## Phase 1 — Isolated Worktree & One-Command Prep (~3 min, 0 AI tokens)

1. Fetch upstream and inspect worktrees:
   ```bash
   git fetch upstream main
   vp run check:t4-worktrees
   ```
2. Create an isolated sibling worktree (never edit `main` directly during a sync) and install deps once:
   ```bash
   git worktree add ../t4code-sync-$(date +%Y%m%d) -b t4/upstream-sync-$(date +%Y%m%d) main
   cd ../t4code-sync-$(date +%Y%m%d) && vp i
   ```
3. Run the deterministic prep script to audit, multi-pass batch-apply clean commits (stripping `*/i18n/translations/*.json` and redlines), commit Passes 1–2, and emit complexity-balanced, **mathematically file-disjoint** buckets:
   ```bash
   vp run t4:sync-prep -- --apply --include-clean-locked --commit --out <scratch>/sync-plan
   ```
   - `t4:sync-prep` refuses to run `--apply` on `main` or a dirty worktree.
   - Review `summary.json` carefully:
     - **Never blindly trust `ALREADY_ABSORBED` or local T4 fixes** — spot-check every claimed overlap against `git show <sha>` (avoid partial-absorption gaps like `#47417`).
     - Any commit touching `pnpm-lock.yaml`, `patches/`, or major dependency upgrades (e.g. Effect minor bumps) is held in the bucket plan for an explicit port-vs-defer decision.

## Phase 2 — Balanced Parallel Disjoint Porting (~10–12 min)

- Spawn **1 `self` subagent per `bucket-k.json`** in parallel (up to 5 buckets; `t4:sync-prep` guarantees 0 overlapping files across buckets and balances heavy Server/Git/Worktree chains).
- Give every subagent these mandatory speed + safety guardrails:
  1. **Zero git mutations** (`add`/`commit`/`reset`/`checkout`/`clean` forbidden).
  2. **Strict file ownership**: only edit/create files listed in its `bucket-k.json`; never edit `*/i18n/translations/*.json`, `pnpm-lock.yaml`, `patches/`, `apps/marketing/`, `apps/docs/`, or `.t4-upstream-sync.json`.
  3. **Protect all locks** in `T4_CUSTOMIZATIONS.md` (especially Locks #1, #7, #8, #10, #13, #18, #19, #20, #27, #28, #30–#37).
  4. **Fast verification inside buckets**: run ONLY `vp lint` on touched `.ts`/`.tsx` files + **targeted `-t` tests** for the exact behaviors adapted. **Do NOT run full mega-suites** (`GitVcsDriverCore.test.ts`, `ClaudeAdapterV2.test.ts`, `storageCleanup.test.ts`, etc.) inside individual buckets.
  5. Report a concise table: `SHA | PR | Ported / Partial / Deferred | Lock preservation notes`.

## Phase 3 — Metadata, i18n, Formatting, Builds & Sharded Tests (~6–8 min)

1. Verify zero conflict markers across the worktree, update `.t4-upstream-sync.json` (`lastSyncedUpstreamCommit`, `lastSyncedAt`, `permanentlySkippedPrs`, `deferredPrs`, `history`), and commit the bucket work.
2. Sync i18n catalogs and **immediately run `vp fmt` on changed files** (collapses 290k pretty-printed JSON lines back to only real key diffs):
   ```bash
   node scripts/sync-t4-i18n.ts --ref <endSha> --base <startSha>
   git diff --name-only --diff-filter=d -z main | xargs -0 ./node_modules/.bin/vp fmt
   ```
3. Run fast static & build gates in parallel (replaces slow manual static blind reviews with <30s deterministic checks):
   - **Gates**: `vp run i18n:check`, `vp run check:t4-branding`, `vp run check:t4-locks main..HEAD` (validates lock manifest, `.t4-upstream-sync.json` duplicates & cited lock numbers, redline/Polish exclusions, `t4-overrides.css`, and `GitHubStarPrompt.tsx` `imetn/t4code`), `vp run check:t4-upstream-audit <endSha>..upstream/main` (must report 0 remaining), `vp lint` on all changed `.ts`/`.tsx` files, and `vp test run apps/server/src/mcp/AgentContextBudget.test.ts` (whenever prompts/MCP changed).
   - **Typechecks**: run per workspace (`@t3tools/contracts`, `@t3tools/shared`, `@t3tools/client-runtime`, `@t3tools/provider-core`, `@t3tools/provider-acp`, `@t3tools/desktop`, `@t3tools/mobile`, `t3`, `@t3tools/web`) and confirm **0 new TS errors** in touched files vs `main`.
   - **Builds**: `vp run --filter t3 build` (verify strictly 10 locale chunks and **no `pl-*.js`**) + `vp run --filter @t3tools/desktop build`.
4. **Sharded & targeted test verification**:
   - Server tests automatically isolate host `~/.gitconfig` (skipping slow global `core.hooksPath`) via `apps/server/src/testUtils/gitConfig.setup.ts`.
   - Split modified fast/medium test files across **2–3 concurrent `vp test run` invocations** (remember in zsh: pipe file lists into `xargs ./node_modules/.bin/vp test run` rather than unquoted `$FILES`; pass `TMPDIR=/private/tmp` for `UsageService.test.ts`).
   - **Smart mega-suite policy (saves 5–8 min/sync)**: for slow mega-suites (`storageCleanup.test.ts` ~5 min / 256 tests, `GitVcsDriverCore.test.ts`, `GitManager.test.ts`, `ClaudeAdapterV2.test.ts`, `AcpAdapterV2.test.ts`), run targeted `-t "<affected describe/test>"` when the sync only touched a narrow helper or added a small test case; run the full mega-suite only when core cleanup/VCS/adapter state-machine internals actually changed.
   - **Known pre-existing `main` / macOS baseline failures** (do NOT waste time cross-checking `main` unless our sync changed that exact failure path):
     - `apps/server/src/cli/environment.test.ts` (`links a file of environments` — 120s timeout under host proxy)
     - `apps/server/src/cli/invocation.test.ts` (2 macOS `/var/folders` vs `/private/var/folders` symlink assertions)
     - `apps/server/src/project/ManagedProjectFolders.test.ts` (`symlinked Scratch` macOS `/var/folders`)
     - `apps/server/src/process/externalLauncher.test.ts` (`keeps the macOS VS Code Insiders bundle out of stable VS Code` — detects real `/Applications/Visual Studio Code.app` on host Mac)
     - `apps/server/src/orchestration-v2/ProjectionStore.test.ts` & `Orchestrator.control-reads.test.ts` (`statement.stat("vmStep")` requires Node 26)
     - `apps/server/src/vcs/GitVcsDriver.test.ts` (3 `tmp_objdir-t3-checkpoint-.../pack` tests on Homebrew Git 2.55)
     - `apps/server/src/usage/UsageService.test.ts` (needs `TMPDIR=/private/tmp` on macOS `/var` symlink)
     - `apps/desktop/src/app/DesktopLinuxUrlHandler.test.ts` (case-sensitive FS expectation on macOS APFS)
     - `packages/shared/src/shell.test.ts` (`~/.bashrc` `.cargo/env`) & `usageFormat.test.ts` (`formatHourShort` macOS ICU)
     - `apps/mobile/src/features/files/ZipArchiveView.test.tsx` (`uniwind` ESM subpath issue)
     - `apps/web/src/fileContextMenu.test.ts` (Lock #19 `icon: "external-link"` expectation)
     - `apps/web/src/components/chat/MessagesTimeline.browser.test.tsx` (3 pre-existing failures on `main`)
     - `apps/web/src/components/chat/ExpandedImageDialog.browser.test.tsx` (`scrolling pans` macOS wheel)

## Phase 4 — Tiered Single-Reviewer Verification (~2–5 min, low token cost)

All deterministic static checks (locks, `.t4-upstream-sync.json`, redlines, branding, 10 locales, lint, typecheck, builds) already ran in Phase 3 at **0 AI tokens**. Choose the review tier by sync risk instead of unconditionally launching Opus 5.5 on every daily sync:

- **Tier 1 — Light Daily Sync** (`<40` hand-adapted commits AND no edits to core ACP adapter, connection supervisor, orchestration state machine, or SQLite migrations):
  - Dispatch **1 reviewer**: **`gpt-6.2-sol`** (`providerInstanceId: "codex"`, `model: "gpt-6.2-sol"`, `options: { reasoningEffort: "medium" }`).
  - Scope: read-only review of ONLY hand-adapted & lock-touched diffs (~2–3 min).
- **Tier 2 — Standard Sync (DEFAULT)**:
  - Dispatch **1 reviewer**: **`gpt-6.2-astra`** (`providerInstanceId: "codex"`, `model: "gpt-6.2-astra"`, `options: { reasoningEffort: "medium" }`; bump to `"high"` if core ACP/connection/storage logic changed).
  - Scope: read-only focused adversarial verification of high-risk adapted paths and touched lock boundaries, running targeted tests ONLY where needed to prove concrete hypotheses (~4–5 min).
  - **Skip Opus 5.5**: do NOT spawn Opus 5.5 for routine syncs.
- **Tier 3 — High-Risk / Major Refactor Sync** (major ACP/orchestration state-machine overhaul, Effect/GT/React dependency upgrade, `>15` heavily-adapted locked modules, or explicitly requested by the user):
  - Escalate to split dual review in parallel: **`gpt-6.2-astra` (`high`)** for adversarial runtime verification + **`claude/claude-opus-5-5[1m]` (`medium`, strictly static, no vitest/builds)** for deep cross-lock static audit.

Distinguish real porting regressions / omissions (fix immediately!) from pre-existing upstream edge cases identical to `upstream/main` (avoid introducing unnecessary drift on unlocked upstream files).

## Phase 5 — Land on `main`, Clean Up & Release Handoff (~3 min)

1. In `/Users/Ethan/Projects/t4code`:
   - Check `git status --short` and `git rev-parse --short main` first.
   - If `main` has pre-existing uncommitted dirty files (e.g., an in-progress feature): back up `git diff > <scratch>/main-dirty-backup.patch`, verify clean compatibility with `git apply --check` in the sync worktree, then run `git stash push -m "t4-sync-preserve-dirty"` → `git merge --ff-only t4/upstream-sync-YYYYMMDD` → `git stash apply` → verify exact dirty file & diff line parity → `git stash drop`.
   - If `main` is clean, simply run `git merge --ff-only t4/upstream-sync-YYYYMMDD`.
   - Remove the sync worktree and branch, then run final `main` gates:
     ```bash
     git worktree remove ../t4code-sync-YYYYMMDD
     git branch -d t4/upstream-sync-YYYYMMDD
     vp run i18n:check && vp run check:t4-branding && vp run check:t4-upstream-audit && vp run check:t4-worktrees
     ```
2. If the user asked to release immediately after syncing:
   - Do **not** `git push` (Release Manager owns push/tag/build/notarize/TestFlight).
   - Dispatch `T4 Code｜发布管理员` (`0539c9ed-8ec6-4cc4-a2a3-cb86ff6c7d22`) via `t4_thread_dispatch` with `main` HEAD SHA, summary of changes since the previous tag, `check:t4-worktrees` audit, and verification/review results.
   - **Immediately call `t4_thread_unwatch(threadTaskId=...)`** — per Ethan's rule, once handed off to `T4 Code｜发布管理员`, the upstream sync task is **complete** (the release manager continues autonomously without re-waking this thread).
