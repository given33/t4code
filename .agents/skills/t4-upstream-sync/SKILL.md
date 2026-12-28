---
name: t4-upstream-sync
description: Port upstream/main into T4 Code using isolated worktrees, lock-aware auto-resolution and conflict-weighted worker manifests.
---

# T4 upstream sync

| Phase                                     | Target    |
| ----------------------------------------- | --------- |
| 1. Prepare and apply clean commits        | 3–4 min   |
| 2. Expand and resolve remaining conflicts | 7–9 min   |
| 3. Verify and build                       | 4–5 min   |
| 4. Land                                   | 1–2 min   |
| Total                                     | 15–20 min |

A large range (100+ remaining commits) takes about an hour; most of it is workers adapting upstream code to T4. Do not let anything else (waiting on shared files, serial fix passes, duplicate builds) add to that.

Never wait more than 2 minutes on a silent script. Check its PID, children and elapsed time with `ps`; stop your own stalled invocation and diagnose before retrying.

## 1. Prepare

1. Fetch `upstream main`, run `vp run check:t4-worktrees`, capture the pre-sync diff baseline with `node scripts/check-t4-upstream-audit.ts --footprint`, and check relevant lock sections in `T4_CUSTOMIZATIONS.md` (via `check:t4-locks` or path search) as conflicts arise. Pin start and end SHAs. Check pre-range prerequisites for large features, especially native dependencies or lock changes. Surface expansions over 20 files before porting.
2. Create a clean sibling worktree branched from main. Run `vp i` there once. Use a fresh absolute plan directory outside the checkout. If vp is missing from PATH, use `node_modules/.bin/vp`.
3. In the sync worktree, apply clean changes and checkpoint them:

   ```bash
   node scripts/t4-upstream-sync-prep.ts "$start..$end" --apply --include-clean-locked --commit --out "$plan"
   ```

   Add approved exclusions via repeatable `--exclude-path`, `--exclude-pr`, or `--exclude-sha` on this invocation. Inspect summary.json and excluded.json (if present). Omit apply and commit for a dry run.

   Permanent exclusions live in `redlinePathPatterns` in `.t4-upstream-sync.json`: telemetry/analytics, upstream release and signing workflows, `apps/mobile-nitro/`, and Jira-exclusive paths (`packages/issue-tracker-jira/` and `tracker-jira.svg`).
   Revisitable engineering deferrals live separately in `deferredFeatures` (currently `read-aloud`, `status: "deferred-revisitable"`), keeping evidence-backed deferrals distinct from user-mandated permanent exclusions.
   Both sets strip only their own files from mixed commits; shared issue-tracker, voice-dictation/STT, and other non-excluded files inside mixed PRs must still be ported, and `auditSingleCommit` evaluates `effectiveFiles` so already-ported mixed PRs classify as `ALREADY_ABSORBED`.

### Early upstream PRs

When porting a PR before it lands on T3 main, register its number and the T4 port commit (`pr`, `sha`) in `earlyPorts` in `.t4-upstream-sync.json` before pushing. A PR closed without merging leaves no deletion commit on main.

The initial sync plan and the regular upstream audit check these PRs through the authenticated GitHub CLI even for an empty range. Inspect `earlyPorts` in `summary.json` or audit `--json`. The offline `--footprint` command only measures file changes.

- `WATCH` keeps open PRs on the list. For `REVIEW_CLOSED`, compare the T4 commit and current behavior with the pinned upstream tree. Check for replacement fixes and locked features. Never delete code based on PR state alone. After the decision, record `closedDecision` with `action` (`keep` or `removed`) and a concrete `reason`. `REVIEWED` only applies while closed.
- For `COMPARE_MERGE`, verify the final upstream change reached the pinned version and compare the actual T4 implementation before retiring the entry. A merge alone does not prove parity.
- Report `UNVERIFIED` separately and retry after restoring GitHub access. Leave unresolved entries in the ledger and report them independently of the mainline commit count.

## 2. Resolve

1. Run once from the same worktree:

   ```bash
   node scripts/t4-upstream-sync-prep.ts --pre-expand-all --workers=3 --out "$plan"
   ```

   This processes each whole bucket once, including oversized buckets. Do not replay relay segments. Each pre-expand report identifies clean locked files, held paths, branding alerts and auto-resolutions. Recorded lock decisions keep T4 hunks. Dependency bumps stay held by default. Pass `--deps=take-theirs` only for a dedicated dependency pass; it leaves dependency conflicts for manual resolution.

2. Before dispatching anyone:
   - Resolve every file in `coordinator.json` yourself (root files, `package.json`, tsconfig and vite configs). While those hold markers, no worker can lint or test.
   - If `coordinator.json` lists `reinstallDependencies` (pre-expand also prints `DEPENDENCIES CHANGED`), run `vp i` (not frozen) once those files are resolved and commit the checkpoint with the updated lockfile. Workers linting or testing against stale `node_modules` report false failures and redo work.
   - Triage `coordinator.json` → `missingImplementations` before dispatch. For each entry, search T4 for the changed symbols, assign the equivalent paths to one owner, or record why the feature is absent. A clean companion test alone cannot prove a port.
   - List the upstream `feat` commits whose files carry locks and decide forks that change direction with the user now. A worker that stops halfway to ask has to re-read its whole context to continue.
3. Start `node scripts/t4-typecheck-diff.ts --baseline-only` on a clean main while workers resolve files. The coordinator owns the shared diagnostics. Read the summary weights and worker manifests. For small plans (roughly ≤15 remaining commits), resolving inline avoids coordinator overhead; otherwise give each nonempty manifest to one worker with [worker-brief.md](worker-brief.md) (copy it next to the plan and fill in the range). Use `--workers=4` for 100+ remaining commits. If balanced, the four manifests cover Web, Mobile with client-runtime/shared, server services, and core (providers, persistence, orchestration and contracts). The coordinator can take core and dispatch the other three in parallel. If a domain is too heavy, the script falls back to directory packing. Inspect actual paths before assigning. Resolve shared contracts and exports first so workers can test against them.
4. Workers edit assigned conflict and missing files only. Review one file at a time. `combinedCommits` are already represented in a single diff3 merge from the first conflict's parent to the last contiguous upstream blob. Check the combined intent and lock-sensitive call sites together. Never replay those commits. Excluded edits, mode changes, deletions and costly rewrites fall back to sequential handling. Then run `node scripts/t4-upstream-sync-prep.ts --apply-deferred <manifest>`: it replays each file's deferred commits in order on the working tree and prints `applied`, `already-applied`, `manual` or `unresolved-markers` per commit. Hand-port only the `manual` ones (and every later deferred commit for that file). Adapt or explicitly account for missing files. Apply lockDecisions without re-deriving them. Report new lock decisions with path, lock number and rationale for the coordinator to append.
5. Workers must not mutate Git, install packages, edit translations, lockfiles, patches, mobile deps, marketing/docs, mobile-nitro or sync metadata. Preserve T4 branding.
6. Lint touched files only, with `PATH=$PWD/node_modules/.bin:$PATH effect-tsgo vp lint <files>` (plain `vp lint` fails on the `effecttsgo` plugin). Keep worker test runs fast and targeted (a handful of the most complex hand-merged files rather than large suites), and let the coordinator handle any baseline comparisons against `main`.
7. Coordinator reviews held files, clean locked changes and branding alerts from every report. Verify worker handoffs, run `node scripts/t4-upstream-sync-prep.ts --verify-deferred "$plan"` to confirm zero unresolved markers and zero forgotten `still-applicable` deferred commits, and record newly decided lock conflicts and deferred/excluded commits in `.t4-upstream-sync.json`. Never batch-restore lag-only files per-file; align historical drift by complete PR so multi-file features are never torn in half.

### Drift, test-bloat and `t4/` isolation rules

- **Upstream test deletions and pruning**: When upstream deletes or heavily prunes an upstream test file (for example bulk pruning like `c4c0b716c2` / PR #49319 or Story test rewrites), take `upstream` (`theirs`) by default—never resolve test pruning conflicts with `ours` (which resurrects tens of thousands of dead upstream test lines). Preserve only verified T4-specific assertions, and place new or extracted T4 regression tests in standalone `*.t4.test.ts(x)` or `t4/*.test.ts(x)` files so they never collide with upstream test maintenance.
- **Horizontal upstream refactors**: When upstream rolls out a repo-wide UI or utility sweep (such as `Tooltip` -> `SharedTooltipTrigger` or promoting helpers into `@t3tools/shared` / `@t3tools/client-runtime`), adopt upstream's refactor cleanly and delete obsolete local duplicate helpers instead of leaving drifted copies behind.
- **Mandatory `*/t4/` ownership**: Keep cohesive T4 features and helpers (`>= ~20` lines) in isolated `*/t4/` modules behind minimal 1–3 line compile-time hooks in upstream host files. Never grow inline T4 blocks inside high-churn upstream hosts (`Sidebar.tsx`, `ChatView.tsx`, `ChatComposer.tsx`, `ThreadDetailScreen.tsx`, `ThreadRouteScreen.tsx`, `ThreadFeed.tsx`, `ThreadHeader.tsx`, `UsageRouteScreen.tsx`, `server.ts`, `ws.ts`, `Orchestrator.ts`) during conflict resolution.

## 3. Verify

1. Run `node scripts/sync-t4-i18n.ts --ref "$end" --base "$start"`. Format changed files, stage and commit. Run `i18n:check`, `check:t4-branding`, `check:t4-locks main..HEAD`, `check:t4-upstream-audit "$end..upstream/main"`, `node scripts/check-t4-upstream-audit.ts --footprint` (compare against Step 1 baseline to ensure unlocked drift and upstream test lines did not regress), and `node scripts/check-t4-sync-hygiene.ts --range "$start..$end" --base main --drift "$end"` (blocks tracked `*.orig`/`*.rej` files and surfaces partial multi-file PRs, untouched locked partner files, resurrected upstream tests, and zero-T4 test bloat). Lint changed TypeScript files.
2. Run `node scripts/t4-typecheck-diff.ts` as soon as the shared sources are marker-free, while targeted tests are running. Repeat after the last fixes. It typechecks every workspace changed vs main and prints only errors main lacks (main's baseline is cached per SHA). Group the new errors by the worker manifest that owns each file and send each group back to that worker (resume it) so they fix in parallel; fix the few in coordinator files yourself. Re-run until it reports 0 new.
3. Run only `vp run --filter @t3tools/desktop build` (it builds web and server together; never also run the `t3` build). Run it sequentially rather than alongside another build to avoid shared `dist/` write races.
4. Verify the built locale chunks against `apps/web/gt.config.json` and Vite's manifest so missing or stale locale chunks (e.g. an old removed locale) are caught:

   ```bash
   python3 - <<'PYCODE'
   import json
   from pathlib import Path
   gt = json.loads(Path("apps/web/gt.config.json").read_text())
   expected = {gt["defaultLocale"], *gt["locales"]}
   client = Path("apps/server/dist/client")
   entries = json.loads((client / ".vite/manifest.json").read_text())
   locales = {Path(k).stem: client / v["file"] for k, v in entries.items()
              if k.startswith("src/i18n/translations/") and k.endswith(".json")}
   assert set(locales) == expected, (sorted(locales), sorted(expected))
   for lang, path in locales.items():
       assert list((client / "assets").glob(f"{lang}-*.js")) == [path], path
   assert not list((client / "assets").glob("pl-*.js"))
   PYCODE
   ```

5. Verify adapted features with focused tests. External AI reviews require an explicit request.

## 4. Land

1. Preserve pre-existing main worktree edits before landing. If main advanced, rebase the sync branch onto the new main, resolve conflicts and rerun affected gates. From main, merge with `git merge --ff-only <sync-branch>`. Restore preserved edits and verify parity before dropping any stash.
2. Remove the landed worktree and branch, and run `vp run check:t4-worktrees`. Run frozen install if the lockfile changed. Only re-run `i18n:check`, `check:t4-branding`, and `check:t4-upstream-audit` on `main` if `main` advanced (requiring a rebase) or preserved edits were restored—a clean `--ff-only` merge is bit-identical to the verified sync branch. Push only when requested.
3. Report the range, skipped/deferred work, verification, wall time, worker/reviewer counts and any expanded prerequisites. If release was requested, hand off to the user or `vp run release:t4`.
