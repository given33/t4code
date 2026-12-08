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

Never wait more than 2 minutes on a silent script. Check its PID, children and elapsed time with `ps`; stop your own stalled invocation and diagnose before retrying.

## 1. Prepare

1. Fetch `upstream main`, run `vp run check:t4-worktrees`, and read T4_CUSTOMIZATIONS.md. Pin start and end SHAs. Check pre-range prerequisites for large features, especially native dependencies or lock changes. Surface expansions over 20 files before porting.
2. Create a clean sibling worktree branched from main. Run `vp i` there once. Use a fresh absolute plan directory outside the checkout. If vp is missing from PATH, use `node_modules/.bin/vp`.
3. In the sync worktree, apply clean changes and checkpoint them:

   ```bash
   node scripts/t4-upstream-sync-prep.ts "$start..$end" --apply --include-clean-locked --commit --out "$plan"
   ```

   Add approved exclusions via repeatable `--exclude-path`, `--exclude-pr`, or `--exclude-sha` on this invocation. Inspect summary.json and excluded.json (if present). Omit apply and commit for a dry run.

## 2. Resolve

1. Run once from the same worktree:

   ```bash
   node scripts/t4-upstream-sync-prep.ts --pre-expand-all --workers=3 --out "$plan"
   ```

   This processes each whole bucket once, including oversized buckets. Do not replay relay segments. Each pre-expand report identifies clean locked files, held paths, branding alerts and auto-resolutions. Recorded lock decisions keep T4 hunks. Dependency bumps stay held by default. Pass `--deps=take-theirs` only for a dedicated dependency pass; it leaves dependency conflicts for manual resolution.

2. Read the summary weights and worker manifests. For small plans (≤15 remaining commits), handle them yourself. Otherwise assign one nonempty manifest per worker, at most three. Shared-commit files stay together. Handle independent manifests concurrently.
3. Workers edit assigned conflict and missing files only. Inspect the first conflict, resolve remaining markers, then replay each deferred change for that file in order. Adapt or explicitly account for missing files. Apply lockDecisions without re-deriving them. Report new lock decisions with path, lock number and rationale for the coordinator to append.
4. Workers must never mutate Git, install packages, edit translations, lockfiles, patches, mobile deps, marketing/docs, mobile-nitro or sync metadata. Preserve T4 branding. Use Effect.undefined and recursive directory removal where applicable.
5. Lint touched files only. Test at most **three files with the most complex hand-merges**, using targeted test names. Never run a suite over roughly 200 tests. Never compare against main to establish a baseline; the coordinator owns that check.
6. Coordinator reviews held files, clean locked changes and branding alerts from every report. Verify worker handoffs, record newly decided lock conflicts and deferred/excluded commits in .t4-upstream-sync.json. Scan for remaining markers.

## 3. Verify

1. Run `node scripts/sync-t4-i18n.ts --ref "$end" --base "$start"`. Format changed files, stage and commit. Run i18n:check, check:t4-branding, check:t4-locks main..HEAD and check:t4-upstream-audit "$end..upstream/main". Lint changed TypeScript files.
2. Typecheck affected packages. Collect full diagnostics, then filter to files changed in `main..HEAD` (normalize workspace-relative paths first). Known scripts baseline includes check-t4-*.ts nodeBuiltinImport/globalConsole, build-npm-launcher.test.ts and metrics/wire/wire-metrics.ts. Coordinator verifies any matching touched-file diagnostic against main before discounting it.
3. Run **only** `vp run --filter @t3tools/desktop build`. It builds web and server. Run it sequentially, never alongside another build.
4. Verify the built locale chunks using Vite's manifest. This checks the actual JS files and catches a stale Polish chunk even if it disappeared from the manifest.

   ```bash
   python3 - <<'PYCODE'
   import json
   from pathlib import Path
   client = Path("apps/server/dist/client")
   entries = json.loads((client / ".vite/manifest.json").read_text())
   locales = {Path(k).stem: client / v["file"] for k, v in entries.items()
              if k.startswith("src/i18n/translations/") and k.endswith(".json")}
   assert set(locales) == set("de en es fr ja ko pt-BR ru sv zh".split()), sorted(locales)
   for lang, path in locales.items():
       assert list((client / "assets").glob(f"{lang}-*.js")) == [path], path
   assert not list((client / "assets").glob("pl-*.js"))
   PYCODE
   ```

5. Verify adapted features with focused tests. External AI reviews require an explicit request.

## 4. Land

1. Preserve pre-existing main worktree edits before landing. If main advanced, rebase the sync branch onto the new main, resolve conflicts and rerun affected gates. From main, merge with `git merge --ff-only <sync-branch>`. Restore preserved edits and verify parity before dropping any stash.
2. Remove the landed worktree and branch. Run frozen install if the lockfile changed. Recheck i18n, branding, upstream audit and worktrees on main. Push only when requested.
3. Report the range, skipped/deferred work, verification, wall time, worker/reviewer counts and any expanded prerequisites. If release was requested, hand off to the release administrator.
