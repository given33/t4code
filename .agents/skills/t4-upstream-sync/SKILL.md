---
name: t4-upstream-sync
description: Ultra-lightweight, low-token, lock-safe workflow for syncing upstream/main commits into T4 Code (a personal single-user fork where fast iteration & easy git rollback beat heavy enterprise review gates). Uses 0-token prerequisite/lock/branding/i18n static gates, minimal subagent fan-out (0–2 workers max), and 0 extra AI review threads by default unless explicitly requested. Use whenever asked to sync, merge, or port upstream commits into T4 Code.
---

# T4 Upstream Sync Playbook (Personal-Use Low-Token Mode)

T4 Code is a **single-user personal fork** — optimize aggressively for **low token spend, fast turnaround (~10–25 min), and clean rollbackability**, never enterprise-grade multi-model review ceremonies. If something breaks at runtime, rolling back a commit on `main` is trivial.

## Phase 1 — Pre-Flight Dependency Check & Isolated Worktree (~2 min, 0 AI tokens)

1. Fetch upstream and inspect worktrees:
   ```bash
   git fetch upstream main
   vp run check:t4-worktrees
   ```
2. **Pre-check hidden prerequisites BEFORE porting big features (0 tokens)**:
   - Before proposing or starting any large feature PR (e.g. MCP, Workflows, Read Aloud, Disk Images), check with `git log` / imports whether it depends on unported pre-range foundation PRs, lockfile/native deps, or T4 locks. If pulling it requires >20 extra files or pre-range prerequisites, state the real scope/token cost up front before executing.
3. Create an isolated sibling worktree (never edit `main` directly during a sync) and install deps once:
   ```bash
   git worktree add ../t4code-sync-$(date +%Y%m%d) -b t4/upstream-sync-$(date +%Y%m%d) main
   cd ../t4code-sync-$(date +%Y%m%d) && vp i
   ```
4. **One-shot 0-token exclusion + clean auto-apply + disjoint bucketing**:
   - Pass explicit exclusions up front via `--exclude-pr`, `--exclude-sha`, and repeatable `--exclude-path` so unwanted features (e.g. `apps/mobile-nitro`, deferred feature chains, lock-conflicting PRs) are stripped BEFORE Pass 1, Pass 2, and bucketing — never abandon `t4:sync-prep` just because some PRs are skipped!
   - Always pass `--include-clean-locked`: Pass 1 auto-applies clean unlocked commits in an iterative fixpoint, and Pass 2 runs a combined 3-way zero-conflict fixpoint over lock-adjacent commits (excluding any commit that adds `T3 Code` / `T3 Connect` brand copy or touches held paths like `pnpm-lock.yaml`, `patches/`, `apps/mobile/deps/`, `.t4-upstream-sync.json`, `T4_CUSTOMIZATIONS.md`) PLUS any newly unblocked unlocked commits that depended on them.
   ```bash
   vp run t4:sync-prep -- --apply --include-clean-locked --commit \
     --exclude-pr=35910,49794 \
     --exclude-path='^apps/mobile-nitro/' \
     --buckets=2 \
     --out <scratch>/sync-plan
   ```
   - Inspect `<scratch>/sync-plan/summary.json` and `excluded.json` (useful when recording deferred/skipped commits in `.t4-upstream-sync.json` later).
   - Dry-run first (omit `--apply --commit`) if you are unsure which PRs or paths should be excluded.

## Phase 2 — Minimal-Token Porting, 0-Token Pre-Expansion & Oversized-Bucket Relay (0–2 Subagents Max)

- **Cap subagent fan-out to save input tokens**:
  - **≤15 remaining commits**: port directly in the coordinator (0 subagents).
  - **16–50 remaining commits**: spawn **at most 2** strictly file-disjoint `self` subagents.
  - **>50 remaining commits**: cap at **3** disjoint subagents max — and for any **oversized bucket (`>40` commits)**, use **0-token pre-expansion + serial relay segments** instead of stuffing 60–100 commits into a single bloated subagent context!
- **Large-bucket 0-token pre-expansion (`--pre-expand`) & serial relay rule**:
  - When `summary.json` marks a bucket `oversized: true` (`>40` commits by default, tunable via `--oversized-threshold=N` and `--segment-size=35`), `t4:sync-prep` automatically writes chronological serial relay manifests: `bucket-<N>-segment-1.json`, `bucket-<N>-segment-2.json`, … (each `≤35` commits).
  - **Relay segments of the same bucket share files and MUST run serially** (Segment 1 → commit checkpoint → fresh subagent for Segment 2 → …), while other disjoint buckets can still run in parallel.
  - **Before handing a large bucket or segment to an AI worker**, run 0-token index-free 3-way pre-expansion:
    ```bash
    vp run t4:sync-prep -- --pre-expand <scratch>/sync-plan/bucket-1-segment-1.json --out <scratch>/sync-plan
    ```
    - It never touches `.git/index` (safe alongside parallel disjoint buckets), applies all clean files automatically, writes readable 1-level `--diff3` conflict markers ONLY on true conflicts, halts further mutations on any already-conflicted file so subsequent commits never double-mark it, leaves held files (`pnpm-lock.yaml`, `patches/`, `apps/mobile/deps/`, etc.) untouched, and writes `pre-expand-<label>.json` listing exact conflicted files, lock numbers, deferred subsequent commits, missing T4 files, clean-applied locked files (for quick invariant spot-check), and branding alerts.
    - Give the AI worker `pre-expand-<label>.json` so it spends **100% of its tokens resolving real conflicts, deferred subsequent commits, missing-file adaptations, branding alerts, and Lock invariants** rather than replaying clean hunks one commit at a time.
- Mandatory guardrails for any worker:
  1. **Zero git mutations** (`add`/`commit`/`reset`/`checkout`/`clean`/`vp i` forbidden).
  2. **Strict file ownership**: only edit assigned files; never edit `*/i18n/translations/*.json`, `pnpm-lock.yaml`, `patches/`, `apps/marketing/`, `apps/docs/`, `apps/mobile-nitro/`, or `.t4-upstream-sync.json`.
  3. **Protect all locks** in `T4_CUSTOMIZATIONS.md` and normalize user-facing `T3 Code` / `T3 Connect` copy to `T4 Code` / `T4 Connect`.
  4. **Effect 4.1.5**: use `Effect.undefined` (not `Effect.succeed(undefined)`) and `{ recursive: true }` on directory `fs.remove`.
  5. **Minimal test runs**: run `vp lint` on touched files + ONLY targeted `-t` tests for newly adapted complex code. Never run mega-suites inside buckets.

## Phase 3 — Metadata, i18n & 0-Token Static Gates (~4–6 min, 0 extra AI tokens)

1. Verify zero conflict markers, update `.t4-upstream-sync.json`, and commit ported changes.
2. Sync i18n catalogs and format changed files:
   ```bash
   node scripts/sync-t4-i18n.ts --ref <endSha> --base <startSha>
   git diff --name-only --diff-filter=d -z main | xargs -0 ./node_modules/.bin/vp fmt
   ```
3. Run 0-token deterministic gates + production builds in parallel:
   - **Static gates**: `vp run i18n:check`, `vp run check:t4-branding`, `node scripts/check-t4-locks.ts main..HEAD`, `node scripts/check-t4-upstream-audit.ts <endSha>..upstream/main`, and `vp lint` on changed `.ts`/`.tsx` files.
   - **Typechecks**: verify 0 new TS errors in touched files across affected workspaces (`contracts`, `shared`, `client-runtime`, `provider-*`, `desktop`, `mobile`, `t3` via `effect-tsgo`, `web`).
   - **Builds**: `vp run --filter t3 build` (verify strictly 10 locale chunks, **no `pl-*.js`**) + `vp run --filter @t3tools/desktop build`.
   - **Lean tests**: run ONLY fast targeted tests covering major adapted features (skip broad regression suites and slow mega-suites unless a core adapter/orchestrator state machine was hand-rewritten; remember zsh `xargs` and `TMPDIR=/private/tmp`).
   - **Known pre-existing `main` / macOS baseline failures** (ignore unless our sync touched that path): `environment.test.ts`, `invocation.test.ts`, `ManagedProjectFolders.test.ts`, `externalLauncher.test.ts`, `ProjectionStore.test.ts` & `Orchestrator.control-reads.test.ts` (Node 26 `vmStep`), `GitVcsDriver.test.ts` (Git 2.55), `DesktopLinuxUrlHandler.test.ts`, `shell.test.ts`, `usageFormat.test.ts`, `ZipArchiveView.test.tsx`, `fileContextMenu.test.ts`, `MessagesTimeline.browser.test.tsx`, `ExpandedImageDialog.browser.test.tsx`.

## Phase 4 — Optional Review (SKIP BY DEFAULT — 0 Extra Review Tokens)

- **Default: SKIP ALL external AI review threads** (no Opus 5.5, no GPT-6.2-Astra, no GPT-6.2-Sol). Phase 3's 0-token static gates (`check:t4-locks`, `check:t4-branding`, `i18n:check`, `vp lint`, typechecks, production builds, and targeted tests) are the full quality bar for routine personal syncs.
- **Only spawn a reviewer if the user explicitly asks for a review** (e.g. a single `gpt-6.2-sol` or `gpt-6.2-astra` pass).

## Phase 5 — Land on `main`, Clean Up & Optional Release Handoff (~2 min)

1. In `/Users/Ethan/Projects/t4code`:
   - If `main` has pre-existing uncommitted dirty files: back up `git diff > <scratch>/main-dirty-backup.patch`, verify `git apply --check` in the sync worktree, then `git stash push -m "t4-sync-preserve-dirty"` → `git merge --ff-only` → `git stash apply` → verify parity → `git stash drop`.
   - If `main` is clean: `git merge --ff-only t4/upstream-sync-YYYYMMDD`.
   - Remove worktree & temp branch, run `vp i --frozen-lockfile` if `pnpm-lock.yaml` changed, and run final `main` gates:
     ```bash
     git worktree remove ../t4code-sync-YYYYMMDD
     git branch -d t4/upstream-sync-YYYYMMDD
     vp run i18n:check && vp run check:t4-branding && vp run check:t4-upstream-audit && vp run check:t4-worktrees
     ```
2. Do **not** `git push` unless asked. Always include a dedicated **"耗时与 Token/子代理开销"** line in the final summary (total wall-clock duration, number of subagents / external review threads spawned, and whether any pre-range prerequisite expanded scope). If the user asked to release immediately, dispatch `T4 Code｜发布管理员` (`0539c9ed-8ec6-4cc4-a2a3-cb86ff6c7d22`) via `t4_thread_dispatch` and immediately call `t4_thread_unwatch(threadTaskId=...)`.
